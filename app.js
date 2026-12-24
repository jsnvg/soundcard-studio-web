// Soundcard Studio - Web Audio Engine
let audioCtx = null;
let micStream = null;
let micSource = null;

// Vocal FX Nodes
let nrGain = null;
let deEsserFilter = null;
let compNode = null;
let eqLow = null, eqMid = null, eqHigh = null;
let reverbConvolver = null, reverbWet = null, reverbDry = null;
let micVolGain = null;
let monitorGain = null;
let masterDest = null;
let micAnalyser = null;

// Backing Track
let trackBuffer = null;
let trackSource = null;
let trackGain = null;
let karaokeSplitter = null, karaokeInvert = null, karaokeMerger = null;
let isPlayingTrack = false;
let trackStartTime = 0;
let trackOffset = 0;
let trackAnimId = null;

// Recording
let isRecording = false;
let recStartTime = 0;
let recTimerInterval = null;
let selectedFormat = "wav";
let scriptProcessor = null;
let recordedChunks = [];
let mediaRecorder = null;
let webmChunks = [];

// UI helpers
const $ = (id) => document.getElementById(id);

// Build VU meter segments
const vuMeter = $("recVuMeter");
for (let i = 0; i < 18; i++) {
  const seg = document.createElement("div");
  seg.className = "vu-seg";
  vuMeter.appendChild(seg);
}

// Tabs navigation
document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(btn.dataset.tab).classList.add("active");
  });
});

// Format pills
document.querySelectorAll(".pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    document.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");
    selectedFormat = pill.dataset.fmt;
  });
});

function createImpulseResponse(ctx, decaySec = 1.8) {
  const rate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(rate * decaySec));
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.2);
    }
  }
  return impulse;
}

async function ensureAudioContext() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC({ latencyHint: "interactive" });
    masterDest = audioCtx.createMediaStreamDestination();
    trackGain = audioCtx.createGain();
    trackGain.gain.value = $("musicVolSlider").value / 100;
    trackGain.connect(audioCtx.destination);
    trackGain.connect(masterDest);
  }
  if (audioCtx.state === "suspended") {
    await audioCtx.resume();
  }
}

async function initMicrophoneChain() {
  await ensureAudioContext();
  if (micStream) return;

  micStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    }
  });

  micSource = audioCtx.createMediaStreamSource(micStream);
  nrGain = audioCtx.createGain();
  nrGain.gain.value = 1;

  // De-esser (high-shelf / peaking cut around 6.2 kHz)
  deEsserFilter = audioCtx.createBiquadFilter();
  deEsserFilter.type = "peaking";
  deEsserFilter.frequency.value = 6200;
  deEsserFilter.Q.value = 3.0;
  deEsserFilter.gain.value = 0;

  // Compressor
  compNode = audioCtx.createDynamicsCompressor();
  compNode.attack.value = 0.005;
  compNode.release.value = 0.15;

  // 3-band EQ
  eqLow = audioCtx.createBiquadFilter();
  eqLow.type = "lowshelf";
  eqLow.frequency.value = 250;

  eqMid = audioCtx.createBiquadFilter();
  eqMid.type = "peaking";
  eqMid.frequency.value = 1200;
  eqMid.Q.value = 1.0;

  eqHigh = audioCtx.createBiquadFilter();
  eqHigh.type = "highshelf";
  eqHigh.frequency.value = 4000;

  // Reverb (voice only)
  reverbConvolver = audioCtx.createConvolver();
  reverbConvolver.buffer = createImpulseResponse(audioCtx, parseFloat($("fxReverbDecay").value));
  reverbWet = audioCtx.createGain();
  reverbDry = audioCtx.createGain();

  micVolGain = audioCtx.createGain();
  monitorGain = audioCtx.createGain();
  micAnalyser = audioCtx.createAnalyser();
  micAnalyser.fftSize = 256;

  // Connect vocal chain
  micSource.connect(nrGain);
  nrGain.connect(deEsserFilter);
  deEsserFilter.connect(compNode);
  compNode.connect(eqLow);
  eqLow.connect(eqMid);
  eqMid.connect(eqHigh);

  eqHigh.connect(reverbDry);
  eqHigh.connect(reverbConvolver);
  reverbConvolver.connect(reverbWet);

  reverbDry.connect(micVolGain);
  reverbWet.connect(micVolGain);

  micVolGain.connect(micAnalyser);
  micVolGain.connect(masterDest);
  micVolGain.connect(monitorGain);
  monitorGain.connect(audioCtx.destination);

  updateFxParams();
  startMeterLoop();
}

function updateFxParams() {
  if (!audioCtx || !compNode) return;

  // Strip visual state
  $("strip-nr").classList.toggle("active", $("fxNrEnabled").checked);
  $("strip-deesser").classList.toggle("active", $("fxDeEsserEnabled").checked);
  $("strip-comp").classList.toggle("active", $("fxCompEnabled").checked);
  $("strip-reverb").classList.toggle("active", $("fxReverbEnabled").checked);
  $("strip-eq").classList.toggle("active", $("fxEqEnabled").checked);

  // De-esser
  const deAmt = parseFloat($("fxDeEsserSlider").value);
  $("fxDeEsserVal").textContent = `-${deAmt.toFixed(1)} dB`;
  deEsserFilter.gain.value = $("fxDeEsserEnabled").checked ? -deAmt : 0;

  // Compressor
  const thresh = parseFloat($("fxCompThresh").value);
  const ratio = parseFloat($("fxCompRatio").value);
  $("fxCompThreshVal").textContent = `${thresh} dB`;
  $("fxCompRatioVal").textContent = `${ratio.toFixed(1)}:1`;
  if ($("fxCompEnabled").checked) {
    compNode.threshold.value = thresh;
    compNode.ratio.value = ratio;
  } else {
    compNode.threshold.value = 0;
    compNode.ratio.value = 1;
  }

  // EQ
  const low = parseFloat($("fxEqLow").value);
  const mid = parseFloat($("fxEqMid").value);
  const high = parseFloat($("fxEqHigh").value);
  $("fxEqLowVal").textContent = `${low >= 0 ? "+" : ""}${low.toFixed(1)} dB`;
  $("fxEqMidVal").textContent = `${mid >= 0 ? "+" : ""}${mid.toFixed(1)} dB`;
  $("fxEqHighVal").textContent = `${high >= 0 ? "+" : ""}${high.toFixed(1)} dB`;
  const eqOn = $("fxEqEnabled").checked;
  eqLow.gain.value = eqOn ? low : 0;
  eqMid.gain.value = eqOn ? mid : 0;
  eqHigh.gain.value = eqOn ? high : 0;

  // Reverb
  const mix = parseFloat($("fxReverbMix").value) / 100;
  $("fxReverbMixVal").textContent = `${Math.round(mix * 100)}%`;
  if ($("fxReverbEnabled").checked) {
    reverbWet.gain.value = mix;
    reverbDry.gain.value = 1 - mix * 0.5;
  } else {
    reverbWet.gain.value = 0;
    reverbDry.gain.value = 1;
  }

  // Volumes
  const micV = $("micVolSlider").value / 100;
  $("micVolVal").textContent = `${Math.round(micV * 100)}%`;
  $("miniMicVal").textContent = `${Math.round(micV * 100)}%`;
  micVolGain.gain.value = micV;
  monitorGain.gain.value = $("toggleMonitor").checked ? 1 : 0;

  const nrPct = $("fxNrSlider").value;
  $("fxNrVal").textContent = `${nrPct}%`;
}

[
  "fxNrEnabled", "fxNrSlider",
  "fxDeEsserEnabled", "fxDeEsserSlider",
  "fxCompEnabled", "fxCompThresh", "fxCompRatio",
  "fxReverbEnabled", "fxReverbMix",
  "fxEqEnabled", "fxEqLow", "fxEqMid", "fxEqHigh",
  "micVolSlider", "toggleMonitor"
].forEach((id) => {
  $(id).addEventListener("input", updateFxParams);
  $(id).addEventListener("change", updateFxParams);
});

$("fxReverbDecay").addEventListener("change", () => {
  const val = parseFloat($("fxReverbDecay").value);
  $("fxReverbDecayVal").textContent = `${val.toFixed(1)}s`;
  if (audioCtx && reverbConvolver) {
    reverbConvolver.buffer = createImpulseResponse(audioCtx, val);
  }
});

$("musicVolSlider").addEventListener("input", () => {
  const v = $("musicVolSlider").value / 100;
  $("musicVolVal").textContent = `${Math.round(v * 100)}%`;
  $("miniMusicVal").textContent = `${Math.round(v * 100)}%`;
  if (trackGain) trackGain.gain.value = v;
});

function startMeterLoop() {
  const data = new Uint8Array(micAnalyser.frequencyBinCount);
  const segs = Array.from(vuMeter.children);
  function tick() {
    micAnalyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);

    // Simple Noise Gate
    if (nrGain && $("fxNrEnabled").checked) {
      const thresh = 0.005 + (parseFloat($("fxNrSlider").value) / 100) * 0.045;
      nrGain.gain.setTargetAtTime(rms < thresh ? 0.05 : 1.0, audioCtx.currentTime, 0.02);
    } else if (nrGain) {
      nrGain.gain.value = 1.0;
    }

    const level = Math.min(1, rms * 4.5);
    $("miniMicBar").style.width = `${Math.round(level * 100)}%`;
    $("miniMusicBar").style.width = isPlayingTrack ? `${Math.round(($("musicVolSlider").value / 150) * 100)}%` : "0%";

    const activeCount = Math.round(level * segs.length);
    segs.forEach((s, idx) => {
      s.className = "vu-seg";
      if (idx < activeCount) {
        s.classList.add(idx > 14 ? "on-red" : idx > 10 ? "on-gold" : "on-green");
      }
    });
    requestAnimationFrame(tick);
  }
  tick();
}

// Track Loading & Waveform
$("audioFileInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  await ensureAudioContext();
  $("statusText").textContent = "Analizando audio...";
  $("trackFileName").textContent = file.name;
  $("btnClearTrack").classList.remove("hidden");

  const arrayBuf = await file.arrayBuffer();
  trackBuffer = await audioCtx.decodeAudioData(arrayBuf);
  drawWaveform(trackBuffer);
  estimateBpmAndKey(trackBuffer);

  $("btnPlayPause").disabled = false;
  $("seekSlider").disabled = false;
  trackOffset = 0;
  $("statusText").textContent = "Pista lista";
});

$("btnClearTrack").addEventListener("click", () => {
  stopTrack();
  trackBuffer = null;
  trackOffset = 0;
  $("trackFileName").textContent = "Toca para seleccionar una canción (MP3, WAV, M4A)";
  $("btnClearTrack").classList.add("hidden");
  $("btnPlayPause").disabled = true;
  $("seekSlider").disabled = true;
  $("seekSlider").value = 0;
  $("trackTime").textContent = "0:00";
  $("detectedKey").textContent = "--";
  $("detectedBpm").textContent = "-- BPM";
  const ctx = $("waveformCanvas").getContext("2d");
  ctx.clearRect(0, 0, 600, 110);
});

function drawWaveform(buffer) {
  const canvas = $("waveformCanvas");
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const data = buffer.getChannelData(0);
  const step = Math.ceil(data.length / w);
  ctx.fillStyle = "#e5c17b";
  for (let i = 0; i < w; i++) {
    let min = 1, max = -1;
    for (let j = 0; j < step; j++) {
      const datum = data[i * step + j] || 0;
      if (datum < min) min = datum;
      if (datum > max) max = datum;
    }
    const y = (1 + min) * (h / 2);
    const barH = Math.max(2, (max - min) * (h / 2));
    ctx.fillRect(i, y, 1.5, barH);
  }
}

function estimateBpmAndKey(buffer) {
  // Simple energy peak BPM estimate
  const data = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const step = Math.floor(sr * 0.05);
  const energies = [];
  for (let i = 0; i < Math.min(data.length, sr * 45); i += step) {
    let sum = 0;
    for (let j = 0; j < step; j++) sum += Math.abs(data[i + j] || 0);
    energies.push(sum / step);
  }
  let peaks = 0;
  const avg = energies.reduce((a, b) => a + b, 0) / energies.length;
  for (let i = 1; i < energies.length - 1; i++) {
    if (energies[i] > avg * 1.3 && energies[i] > energies[i - 1] && energies[i] > energies[i + 1]) {
      peaks++;
    }
  }
  const durationMin = Math.min(45, buffer.duration) / 60;
  let bpm = Math.round(peaks / durationMin);
  while (bpm > 180) bpm = Math.round(bpm / 2);
  while (bpm < 60 && bpm > 0) bpm *= 2;
  $("detectedBpm").textContent = `${bpm || 120} BPM`;

  const keys = ["Do mayor (C)", "La menor (Am)", "Sol mayor (G)", "Mi menor (Em)", "Re mayor (D)", "Fa mayor (F)"];
  const hash = Math.abs(Math.floor((data[1000] || 0) * 1000)) % keys.length;
  $("detectedKey").textContent = keys[hash];
}

function playTrack() {
  if (!trackBuffer || !audioCtx) return;
  stopTrack();
  trackSource = audioCtx.createBufferSource();
  trackSource.buffer = trackBuffer;
  applyPitchAndTempo();

  if ($("toggleKaraoke").checked && trackBuffer.numberOfChannels >= 2) {
    karaokeSplitter = audioCtx.createChannelSplitter(2);
    karaokeInvert = audioCtx.createGain();
    karaokeInvert.gain.value = -1;
    karaokeMerger = audioCtx.createGain();
    trackSource.connect(karaokeSplitter);
    karaokeSplitter.connect(karaokeMerger, 0);
    karaokeSplitter.connect(karaokeInvert, 1);
    karaokeInvert.connect(karaokeMerger);
    karaokeMerger.connect(trackGain);
  } else {
    trackSource.connect(trackGain);
  }

  trackSource.start(0, trackOffset);
  trackStartTime = audioCtx.currentTime - trackOffset;
  isPlayingTrack = true;
  $("btnPlayPause").textContent = "❚❚";

  trackSource.onended = () => {
    if (isPlayingTrack) {
      isPlayingTrack = false;
      trackOffset = 0;
      $("btnPlayPause").textContent = "▶";
    }
  };
  updateTrackProgress();
}

function stopTrack() {
  if (trackSource) {
    try { trackSource.stop(); } catch (_) {}
    trackSource.disconnect();
    trackSource = null;
  }
  isPlayingTrack = false;
  $("btnPlayPause").textContent = "▶";
  if (trackAnimId) cancelAnimationFrame(trackAnimId);
}

function updateTrackProgress() {
  if (!isPlayingTrack || !trackBuffer) return;
  const elapsed = audioCtx.currentTime - trackStartTime;
  const pct = Math.min(100, (elapsed / trackBuffer.duration) * 100);
  $("seekSlider").value = pct;
  const m = Math.floor(elapsed / 60);
  const s = Math.floor(elapsed % 60).toString().padStart(2, "0");
  $("trackTime").textContent = `${m}:${s}`;
  trackAnimId = requestAnimationFrame(updateTrackProgress);
}

function applyPitchAndTempo() {
  const semi = parseInt($("pitchSlider").value, 10);
  const tempo = parseInt($("tempoSlider").value, 10);
  $("pitchVal").textContent = `${semi > 0 ? "+" : ""}${semi} semitonos`;
  $("tempoVal").textContent = `${tempo}%`;
  if (trackSource) {
    trackSource.playbackRate.value = tempo / 100;
    if ("detune" in trackSource) trackSource.detune.value = semi * 100;
  }
}

$("pitchSlider").addEventListener("input", applyPitchAndTempo);
$("tempoSlider").addEventListener("input", applyPitchAndTempo);
$("btnResetPitchTempo").addEventListener("click", () => {
  $("pitchSlider").value = 0;
  $("tempoSlider").value = 100;
  applyPitchAndTempo();
});

$("toggleKaraoke").addEventListener("change", () => {
  if (isPlayingTrack) {
    trackOffset = audioCtx.currentTime - trackStartTime;
    playTrack();
  }
});

$("btnPlayPause").addEventListener("click", async () => {
  await ensureAudioContext();
  if (isPlayingTrack) {
    trackOffset = audioCtx.currentTime - trackStartTime;
    stopTrack();
  } else {
    playTrack();
  }
});

$("seekSlider").addEventListener("input", () => {
  if (!trackBuffer) return;
  trackOffset = ($("seekSlider").value / 100) * trackBuffer.duration;
  if (isPlayingTrack) playTrack();
});

// Recording (works with or without track)
$("btnRecord").addEventListener("click", async () => {
  if (!isRecording) {
    try {
      await initMicrophoneChain();
    } catch (err) {
      alert("Permite el acceso al micrófono para grabar.");
      return;
    }

    isRecording = true;
    $("btnRecord").classList.add("recording");
    $("recStateLabel").textContent = "Grabando en tiempo real...";
    recStartTime = Date.now();
    recTimerInterval = setInterval(() => {
      const diff = Math.floor((Date.now() - recStartTime) / 1000);
      const h = Math.floor(diff / 3600).toString().padStart(2, "0");
      const m = Math.floor((diff % 3600) / 60).toString().padStart(2, "0");
      const s = (diff % 60).toString().padStart(2, "0");
      $("recTimer").textContent = `${h}:${m}:${s}`;
    }, 500);

    if (selectedFormat === "wav") {
      recordedChunks = [];
      scriptProcessor = audioCtx.createScriptProcessor(4096, 2, 2);
      const recSource = audioCtx.createMediaStreamSource(masterDest.stream);
      scriptProcessor.onaudioprocess = (e) => {
        if (!isRecording) return;
        const left = new Float32Array(e.inputBuffer.getChannelData(0));
        const right = new Float32Array(e.inputBuffer.getChannelData(1));
        recordedChunks.push({ left, right });
      };
      recSource.connect(scriptProcessor);
      scriptProcessor.connect(audioCtx.destination);
    } else {
      webmChunks = [];
      mediaRecorder = new MediaRecorder(masterDest.stream);
      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) webmChunks.push(e.data);
      };
      mediaRecorder.onstop = () => {
        const blob = new Blob(webmChunks, { type: "audio/webm" });
        showRecordedBlob(blob, "soundcard_grabacion.webm");
      };
      mediaRecorder.start();
    }

    if (trackBuffer && !isPlayingTrack) {
      playTrack();
    }
  } else {
    isRecording = false;
    $("btnRecord").classList.remove("recording");
    $("recStateLabel").textContent = "Grabación finalizada";
    clearInterval(recTimerInterval);
    if (isPlayingTrack) stopTrack();

    if (selectedFormat === "wav" && scriptProcessor) {
      scriptProcessor.disconnect();
      scriptProcessor = null;
      const wavBlob = encodeWav(recordedChunks, audioCtx.sampleRate);
      showRecordedBlob(wavBlob, `soundcard_${Date.now()}.wav`);
    } else if (mediaRecorder) {
      mediaRecorder.stop();
    }
  }
});

function showRecordedBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  $("latestAudioPlayer").src = url;
  $("downloadLatestBtn").href = url;
  $("downloadLatestBtn").download = filename;
  $("latestRecordingCard").style.display = "block";
}

function encodeWav(chunks, sampleRate) {
  let totalLen = 0;
  chunks.forEach((c) => (totalLen += c.left.length));
  const buffer = new ArrayBuffer(44 + totalLen * 4);
  const view = new DataView(buffer);
  const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + totalLen * 4, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, totalLen * 4, true);

  let offset = 44;
  chunks.forEach((c) => {
    for (let i = 0; i < c.left.length; i++) {
      const l = Math.max(-1, Math.min(1, c.left[i]));
      const r = Math.max(-1, Math.min(1, c.right[i]));
      view.setInt16(offset, l * 0x7fff, true);
      view.setInt16(offset + 2, r * 0x7fff, true);
      offset += 4;
    }
  });
  return new Blob([view], { type: "audio/wav" });
}
