// DSP Worker Interface
import { initDSPWorker, getDSPWorker } from './workers/worker-interface.js';

// DSP modules
import {
  MASTERING_DEFAULTS,
  measureLUFS,
  findTruePeak,
  normalizeToLUFS,
  detectDCOffsetBuffer,
  removeDCOffset,
  getDCOffsetSeverity
} from './lib/dsp/index.js';

// Presets
import { eqPresets, outputPresets } from './lib/presets/index.js';

// UI modules
import {
  // Controls
  targetLufsDb,
  getCurrentSettings,
  getExportSettings,
  applyDefaultSettings,
  initFaders,
  faders,
  setupEQPresets,
  setupOutputPresets,
  updateOutputPresetButtons,
  setTargetLufs,
  // Meters & Transport
  meterState,
  startMeter,
  stopMeter,
  playerState,
  formatTime,
  updatePlayPauseIcon,
  // Encoder & Renderer
  encodeWAVAsync,
  renderOffline,
  renderToAudioBuffer,
  resampleAudioBuffer,
  // Waveform
  initWaveSurfer,
  destroyWaveSurfer,
  updateWaveSurferProgress,
  updateWaveformBuffer,
  showOriginalWaveform,
  showMasteredWaveform
} from './ui/index.js';
import { spectrogram } from './ui/spectrogram.js';
import { initBatchMastering } from './ui/batch.js';

// ============================================================================
// Application State
// ============================================================================

let currentFile = null;

const audioNodes = {
  context: null,
  masterSource: null,
  originalSource: null,
  masterGain: null,
  originalGain: null,
  buffer: null,
  analyser: null,
  analyserL: null,
  analyserR: null,
  meterSplitter: null,
  directMeterUpmix: null,
  gain: null
};

const AB_CROSSFADE_SEC = 0.015; // 15 ms click-free lockstep crossfade

const fileState = {
  selectedFilePath: null,
  originalBuffer: null,          // Decoded input audio (DC offset removed)
  originalLufs: null,
  originalTruePeak: null,
  originalSampleRate: null,
  normalizedBuffer: null,        // Lazy LUFS-normalized copy (only built when Lvl Match is ON)
  normalizedTargetLufs: null,
  dcOffset: null,                // { percent, severity, removed }
  cachedRenderBuffer: null,      // Full-chain mastered preview/export buffer
  cachedRenderLufs: null,
  cachedRenderSettingsKey: null, // DSP settings fingerprint for instant export reuse
  isRenderingCache: false,
  cacheRenderVersion: 0
};

let isProcessing = false;
let processingCancelled = false;
let processingPromise = null;

// ============================================================================
// DOM Elements
// ============================================================================

const fileInput = document.getElementById('fileInput');
const selectFileBtn = document.getElementById('selectFile');
const changeFileBtn = document.getElementById('changeFile');
const fileZoneContent = document.getElementById('fileZoneContent');
const fileLoaded = document.getElementById('fileLoaded');
const fileName = document.getElementById('fileName');
const fileMeta = document.getElementById('fileMeta');
const dcOffsetBadge = document.getElementById('dcOffsetBadge');
const dropZone = document.getElementById('dropZone');
const runBtn = document.getElementById('runBtn');
const processBtn = document.getElementById('processBtn');
const statusMessage = document.getElementById('statusMessage');
const seekBar = document.getElementById('seekBar');
const miniFormat = document.getElementById('mini-format');

// Transport elements
const playBtn = document.getElementById('playBtn');
const stopBtn = document.getElementById('stopBtn');
const abSwitcher = document.getElementById('abSwitcher');
const abOriginalBtn = document.getElementById('abOriginalBtn');
const abMasteredBtn = document.getElementById('abMasteredBtn');
const levelMatchBtn = document.getElementById('levelMatchBtn');
const currentTimeEl = document.getElementById('currentTime');
const durationEl = document.getElementById('duration');

// Settings elements
const normalizeLoudness = document.getElementById('normalizeLoudness');
const truePeakLimit = document.getElementById('truePeakLimit');
const cleanLowEnd = document.getElementById('cleanLowEnd');
const glueCompression = document.getElementById('glueCompression');
const deharsh = document.getElementById('deharsh');
const deharshIntensitySlider = document.getElementById('deharshIntensity');
const deharshIntensityValue = document.getElementById('deharshIntensityValue');
const deharshIntensityRow = document.getElementById('deharshIntensityRow');
const centerBass = document.getElementById('centerBass');
const cutMud = document.getElementById('cutMud');
const addAir = document.getElementById('addAir');
const tapeWarmth = document.getElementById('tapeWarmth');
const addPunch = document.getElementById('addPunch');
const sampleRate = document.getElementById('sampleRate');
const bitDepth = document.getElementById('bitDepth');
const ditherNoiseShaping = document.getElementById('ditherNoiseShaping');
const ditherNoiseShapingRow = document.getElementById('ditherNoiseShapingRow');
const targetLufsSlider = document.getElementById('targetLufs');
const targetLufsValue = document.getElementById('targetLufsValue');
const stereoWidthSlider = document.getElementById('stereoWidth');
const stereoWidthValue = document.getElementById('stereoWidthValue');
const outputLufsDisplay = document.getElementById('outputLufs');

// Loading modal elements
const loadingModal = document.getElementById('loadingModal');
const loadingText = document.getElementById('loadingText');
const loadingProgressBar = document.getElementById('loadingProgressBar');
const loadingPercent = document.getElementById('loadingPercent');
const modalCancelBtn = document.getElementById('modalCancelBtn');

// Spectrogram elements
const spectroBtn = document.getElementById('spectroBtn');
const spectrogramContainer = document.getElementById('spectrogramContainer');

// ============================================================================
// Helpers
// ============================================================================

let toastTimeout = null;
function showToast(message, type = '', duration = 5000) {
  if (toastTimeout) clearTimeout(toastTimeout);
  statusMessage.textContent = message;
  statusMessage.className = 'status-message' + (type ? ' ' + type : '');
  if (duration > 0) {
    toastTimeout = setTimeout(() => {
      statusMessage.textContent = '';
      statusMessage.className = 'status-message';
    }, duration);
  }
}

function showLoadingModal(text, percent, showCancel = false) {
  const numericPercent = Number(percent);
  const clamped = Number.isFinite(numericPercent) ? Math.max(0, Math.min(100, numericPercent)) : 0;
  const displayPercent = Math.round(clamped);

  loadingModal.classList.remove('hidden');
  loadingText.textContent = text;
  loadingProgressBar.style.width = `${displayPercent}%`;
  loadingPercent.textContent = `${displayPercent}%`;
  modalCancelBtn.classList.toggle('hidden', !showCancel);
}

function hideLoadingModal() {
  loadingModal.classList.add('hidden');
  modalCancelBtn.classList.add('hidden');
}

function updateDitherControlState() {
  if (!bitDepth || !ditherNoiseShaping || !ditherNoiseShapingRow) return;
  const is16Bit = (parseInt(bitDepth.value, 10) || MASTERING_DEFAULTS.bitDepth) === 16;
  ditherNoiseShaping.disabled = !is16Bit;
  ditherNoiseShapingRow.classList.toggle('disabled', !is16Bit);
}

function updateDeharshControlState() {
  if (!deharsh || !deharshIntensitySlider || !deharshIntensityRow) return;
  const enabled = deharsh.checked;
  deharshIntensitySlider.disabled = !enabled;
  deharshIntensityRow.classList.toggle('disabled', !enabled);
}

function updateChecklist() {
  miniFormat.classList.toggle('active', fileState.selectedFilePath !== null);
}

/**
 * Deterministic fingerprint of DSP-affecting settings (excludes output format options)
 * so Export WAV can reuse cachedRenderBuffer directly when settings haven't changed.
 */
function getDspSettingsKey(settings) {
  return JSON.stringify({
    inputGain: Number(settings.inputGain) || 0,
    deharsh: !!settings.deharsh,
    deharshIntensity: Number.isFinite(Number(settings.deharshIntensity))
      ? Number(settings.deharshIntensity)
      : MASTERING_DEFAULTS.deharshIntensity,
    addAir: !!settings.addAir,
    tapeWarmth: !!settings.tapeWarmth,
    addPunch: !!settings.addPunch,
    cleanLowEnd: !!settings.cleanLowEnd,
    cutMud: !!settings.cutMud,
    glueCompression: !!settings.glueCompression,
    centerBass: !!settings.centerBass,
    monoBassFreq: Number.isFinite(Number(settings.monoBassFreq))
      ? Number(settings.monoBassFreq)
      : MASTERING_DEFAULTS.monoBassFreq,
    stereoWidth: Number.isFinite(Number(settings.stereoWidth)) ? Number(settings.stereoWidth) : 100,
    eqLow: Number(settings.eqLow) || 0,
    eqLowMid: Number(settings.eqLowMid) || 0,
    eqMid: Number(settings.eqMid) || 0,
    eqHighMid: Number(settings.eqHighMid) || 0,
    eqHigh: Number(settings.eqHigh) || 0,
    normalizeLoudness: !!settings.normalizeLoudness,
    targetLufs: Number(settings.targetLufs),
    truePeakLimit: !!settings.truePeakLimit,
    truePeakCeiling: Number(settings.truePeakCeiling)
  });
}

// ============================================================================
// Spectrogram Setup
// ============================================================================

if (spectroBtn && spectrogramContainer) {
  spectrogram.mount('spectrogramContainer');

  spectroBtn.addEventListener('click', () => {
    spectrogramContainer.classList.toggle('hidden');
    spectroBtn.classList.toggle('active');

    if (!spectrogramContainer.classList.contains('hidden')) {
      spectrogram.start();
    } else {
      spectrogram.stop();
    }
  });
}

// ============================================================================
// Web Audio Playback Graph (Direct Output + Stereo Metering + Spectrogram)
// ============================================================================

function initAudioContext() {
  if (!audioNodes.context) {
    audioNodes.context = new (window.AudioContext || window.webkitAudioContext)();
  }
  return audioNodes.context;
}

async function cleanupAudioContext() {
  spectrogram.stop();
  spectrogram.analyser = null;
  destroyWaveSurfer();

  if (playerState.isPlaying) {
    stopAudio();
  }

  if (audioNodes.context && audioNodes.context.state !== 'closed') {
    try {
      await audioNodes.context.close();
    } catch (e) {
      console.error('Failed to close AudioContext:', e);
      if (audioNodes.context.state !== 'closed') {
        showToast('Warning: Audio system may be unstable. Reload recommended.', 'error', 10000);
      }
    }
    Object.keys(audioNodes).forEach(key => {
      audioNodes[key] = null;
    });
  }
}

function createAudioChain() {
  const ctx = initAudioContext();

  // Main analyser for spectrogram + output path
  audioNodes.analyser = ctx.createAnalyser();
  audioNodes.analyser.fftSize = 2048;
  spectrogram.connect(audioNodes.analyser);
  if (spectrogramContainer && !spectrogramContainer.classList.contains('hidden')) {
    spectrogram.start();
  }

  // Stereo peak metering analysers
  audioNodes.analyserL = ctx.createAnalyser();
  audioNodes.analyserL.fftSize = 2048;
  audioNodes.analyserR = ctx.createAnalyser();
  audioNodes.analyserR.fftSize = 2048;
  audioNodes.meterSplitter = ctx.createChannelSplitter(2);
  audioNodes.meterSplitter.connect(audioNodes.analyserL, 0);
  audioNodes.meterSplitter.connect(audioNodes.analyserR, 1);

  // Explicit 2-channel up-mix into meterSplitter so mono files still drive both L & R meters
  audioNodes.directMeterUpmix = ctx.createGain();
  audioNodes.directMeterUpmix.gain.value = 1.0;
  audioNodes.directMeterUpmix.channelCount = 2;
  audioNodes.directMeterUpmix.channelCountMode = 'explicit';
  audioNodes.directMeterUpmix.channelInterpretation = 'speakers';
  audioNodes.directMeterUpmix.connect(audioNodes.meterSplitter);

  audioNodes.gain = ctx.createGain();
  audioNodes.analyser.connect(audioNodes.gain);
  audioNodes.gain.connect(ctx.destination);

  // Dual lockstep A/B gain buses feeding both spectrogram analyser and stereo meters
  audioNodes.masterGain = ctx.createGain();
  audioNodes.originalGain = ctx.createGain();
  audioNodes.masterGain.gain.value = playerState.isBypassed ? 0 : 1;
  audioNodes.originalGain.gain.value = playerState.isBypassed ? 1 : 0;

  audioNodes.masterGain.connect(audioNodes.analyser);
  audioNodes.originalGain.connect(audioNodes.analyser);
  if (audioNodes.directMeterUpmix) {
    audioNodes.masterGain.connect(audioNodes.directMeterUpmix);
    audioNodes.originalGain.connect(audioNodes.directMeterUpmix);
  }
}

function getCurrentPlaybackTime() {
  if (playerState.isPlaying && audioNodes.context) {
    const duration = getActivePlaybackBuffer()?.duration || fileState.originalBuffer?.duration || 0;
    const raw = audioNodes.context.currentTime - playerState.startTime;
    return Math.max(0, duration > 0 ? Math.min(raw, duration) : raw);
  }
  return playerState.pauseTime;
}

function getCurrentProgress() {
  const duration = getActivePlaybackBuffer()?.duration || fileState.originalBuffer?.duration || 0;
  return duration > 0 ? Math.min(1, Math.max(0, getCurrentPlaybackTime() / duration)) : 0;
}

function applyABGains(toOriginal, immediate = false) {
  if (!audioNodes.context || !audioNodes.masterGain || !audioNodes.originalGain) return;
  const now = audioNodes.context.currentTime;
  const targetMaster = toOriginal ? 0 : 1;
  const targetOriginal = toOriginal ? 1 : 0;

  audioNodes.masterGain.gain.cancelScheduledValues(now);
  audioNodes.originalGain.gain.cancelScheduledValues(now);

  if (immediate) {
    audioNodes.masterGain.gain.setValueAtTime(targetMaster, now);
    audioNodes.originalGain.gain.setValueAtTime(targetOriginal, now);
  } else {
    audioNodes.masterGain.gain.setValueAtTime(audioNodes.masterGain.gain.value, now);
    audioNodes.originalGain.gain.setValueAtTime(audioNodes.originalGain.gain.value, now);
    audioNodes.masterGain.gain.linearRampToValueAtTime(targetMaster, now + AB_CROSSFADE_SEC);
    audioNodes.originalGain.gain.linearRampToValueAtTime(targetOriginal, now + AB_CROSSFADE_SEC);
  }
}

function updateABSwitcherUI() {
  const masterReady = Boolean(fileState.cachedRenderBuffer);
  if (abOriginalBtn) {
    abOriginalBtn.disabled = !masterReady;
    abOriginalBtn.classList.toggle('active', playerState.isBypassed);
    abOriginalBtn.setAttribute('aria-pressed', String(playerState.isBypassed));
  }
  if (abMasteredBtn) {
    abMasteredBtn.disabled = !masterReady;
    abMasteredBtn.classList.toggle('active', !playerState.isBypassed);
    abMasteredBtn.setAttribute('aria-pressed', String(!playerState.isBypassed));
  }
  if (abSwitcher) {
    abSwitcher.title = masterReady
      ? 'Seamless A/B compare at the same timestamp (A = Original, B = Toggle A/B)'
      : 'Click Run to process the mastering chain and unlock A/B compare';
  }
}

function updateRunButtonState() {
  if (!runBtn) return;
  const hasFile = Boolean(fileState.originalBuffer);
  runBtn.disabled = !hasFile || isProcessing;

  if (!hasFile) {
    runBtn.classList.remove('needs-run');
    return;
  }

  const currentKey = getDspSettingsKey(getCurrentSettings());
  const isUpToDate = Boolean(
    fileState.cachedRenderBuffer &&
    fileState.cachedRenderSettingsKey === currentKey
  );
  runBtn.classList.toggle('needs-run', !isUpToDate);
  runBtn.title = isUpToDate
    ? 'Mastered preview matches current settings (click to re-run)'
    : 'Run the mastering chain without downloading so you can A/B compare Original vs Mastered';
}

function getOriginalPlaybackBuffer() {
  if (levelMatchBtn?.checked && fileState.normalizedBuffer) {
    return fileState.normalizedBuffer;
  }
  return fileState.originalBuffer;
}

function stopSourceNode(source) {
  if (!source) return;
  try { source.onended = null; } catch (e) { /* ignore */ }
  try { source.stop(); } catch (e) { /* ignore */ }
  try { source.disconnect(); } catch (e) { /* ignore */ }
}

/**
 * Hot-swap a single A or B source while playing without disturbing the other stream
 * or losing timestamp alignment.
 * @param {'master'|'original'} which
 * @param {AudioBuffer} nextBuffer
 */
function hotSwapSource(which, nextBuffer) {
  if (!playerState.isPlaying || !audioNodes.context || !nextBuffer) return;

  const ctx = audioNodes.context;
  const swapAt = ctx.currentTime + 0.008;
  const offset = swapAt - playerState.startTime;
  if (offset < 0 || offset >= nextBuffer.duration - 0.001) return;

  const newSource = ctx.createBufferSource();
  newSource.buffer = nextBuffer;

  if (which === 'master') {
    const oldMaster = audioNodes.masterSource;
    newSource.connect(audioNodes.masterGain);
    audioNodes.masterSource = newSource;
    newSource.start(swapAt, offset);
    if (oldMaster) {
      try { oldMaster.onended = null; } catch (e) { /* ignore */ }
      try { oldMaster.stop(swapAt); } catch (e) { /* ignore */ }
      setTimeout(() => { try { oldMaster.disconnect(); } catch (e) { /* ignore */ } }, 50);
    }
  } else {
    const oldOriginal = audioNodes.originalSource;
    newSource.connect(audioNodes.originalGain);
    newSource.onended = () => {
      if (playerState.isPlaying && audioNodes.originalSource === newSource) {
        playerState.isPlaying = false;
        updatePlayPauseIcon(false);
        clearInterval(playerState.seekUpdateInterval);
        stopMeterAnimation();
      }
    };
    audioNodes.originalSource = newSource;
    newSource.start(swapAt, offset);
    if (oldOriginal) {
      try { oldOriginal.onended = null; } catch (e) { /* ignore */ }
      try { oldOriginal.stop(swapAt); } catch (e) { /* ignore */ }
      setTimeout(() => { try { oldOriginal.disconnect(); } catch (e) { /* ignore */ } }, 50);
    }
  }
}

// ============================================================================
// On-Demand Full-Chain Render (Export-Parity Preview for Run & Run & Export)
// ============================================================================

function markSettingsChanged() {
  updateRunButtonState();
}

/**
 * Commit a freshly rendered master buffer to cache, waveform, metering, and A/B playback.
 * @param {AudioBuffer} buffer
 * @param {number} lufs
 * @param {string} settingsKey
 * @param {{ switchToMastered?: boolean }} [opts]
 */
function applyRenderedMasterBuffer(buffer, lufs, settingsKey, { switchToMastered = true } = {}) {
  fileState.cachedRenderBuffer = buffer;
  fileState.cachedRenderLufs = lufs;
  fileState.cachedRenderSettingsKey = settingsKey;

  if (outputLufsDisplay && Number.isFinite(lufs)) {
    outputLufsDisplay.textContent = `${lufs.toFixed(1)} LUFS`;
  }

  if (switchToMastered) {
    playerState.isBypassed = false;
  }

  if (!playerState.isPlaying) {
    audioNodes.buffer = playerState.isBypassed ? getOriginalPlaybackBuffer() : buffer;
  }

  // Update cached mastered waveform peaks (show immediately if on Mastered)
  updateWaveformBuffer(buffer, !playerState.isBypassed, getCurrentProgress());
  updateABSwitcherUI();
  updateRunButtonState();

  // Seamlessly lockstep hot-swap the mastered stream and crossfade if playing
  if (playerState.isPlaying && audioNodes.context) {
    hotSwapSource('master', buffer);
    if (switchToMastered) {
      applyABGains(false, false);
    }
  }
}

/**
 * Run the canonical mastering chain once (Worker with main-thread fallback) and cache it.
 * @param {Object} settings
 * @param {(percent: number, text: string) => void} updateProgress
 * @param {{ progressStart?: number, progressSpan?: number, switchToMastered?: boolean }} [opts]
 * @returns {Promise<{ buffer: AudioBuffer, lufs: number }>}
 */
async function renderMasterForSession(settings, updateProgress, opts = {}) {
  const { progressStart = 5, progressSpan = 90, switchToMastered = true } = opts;
  const settingsKey = getDspSettingsKey(settings);
  const dspWorker = getDSPWorker();
  let buffer;
  let lufs;

  if (dspWorker && dspWorker.isReady) {
    try {
      const result = await dspWorker.renderFullChain(
        fileState.originalBuffer,
        settings,
        'export',
        (progress, status) => updateProgress(Math.round(progressStart + progress * progressSpan), status)
      );
      if (processingCancelled) throw new Error('Cancelled');
      buffer = result.audioBuffer;
      lufs = result.lufs;
    } catch (workerErr) {
      if (processingCancelled || workerErr?.message === 'Cancelled') throw workerErr;
      console.warn('[Master] Worker render failed, falling back to main thread:', workerErr);
      updateProgress(progressStart + 5, 'Rendering audio...');
      await new Promise(resolve => setTimeout(resolve, 0));
      if (processingCancelled) throw new Error('Cancelled');
      const result = await renderToAudioBuffer(fileState.originalBuffer, settings, 'export');
      buffer = result.buffer;
      lufs = result.lufs;
    }
  } else {
    updateProgress(progressStart + 5, 'Rendering audio...');
    await new Promise(resolve => setTimeout(resolve, 0));
    if (processingCancelled) throw new Error('Cancelled');
    const result = await renderToAudioBuffer(fileState.originalBuffer, settings, 'export');
    buffer = result.buffer;
    lufs = result.lufs;
  }

  if (processingCancelled) throw new Error('Cancelled');
  applyRenderedMasterBuffer(buffer, lufs, settingsKey, { switchToMastered });
  return { buffer, lufs };
}

/**
 * Lazily build the loudness-normalized bypass buffer only when Lvl Match is enabled.
 * Keeps file loading fast and avoids blocking the main thread when Lvl Match is OFF.
 */
let normalizingPromise = null;
async function ensureNormalizedBuffer() {
  if (!fileState.originalBuffer) return null;
  if (fileState.normalizedBuffer && fileState.normalizedTargetLufs === targetLufsDb) {
    return fileState.normalizedBuffer;
  }
  if (normalizingPromise) return normalizingPromise;

  const target = targetLufsDb;
  normalizingPromise = (async () => {
    try {
      const dspWorker = getDSPWorker();
      if (dspWorker && dspWorker.isReady) {
        const res = await dspWorker.normalize(fileState.originalBuffer, target, -1);
        fileState.normalizedBuffer = res.audioBuffer;
      } else {
        fileState.normalizedBuffer = normalizeToLUFS(fileState.originalBuffer, target);
      }
      fileState.normalizedTargetLufs = target;
      return fileState.normalizedBuffer;
    } catch (err) {
      console.warn('[Level Match] Normalization failed, using original buffer:', err);
      return fileState.originalBuffer;
    } finally {
      normalizingPromise = null;
    }
  })();

  return normalizingPromise;
}

// ============================================================================
// Audio Playback & Seeking
// ============================================================================

function getActivePlaybackBuffer() {
  if (playerState.isBypassed) {
    if (levelMatchBtn?.checked && fileState.normalizedBuffer) {
      return fileState.normalizedBuffer;
    }
    return fileState.originalBuffer;
  }
  return fileState.cachedRenderBuffer || fileState.originalBuffer;
}

function startMeterAnimation() {
  startMeter(audioNodes.analyserL, audioNodes.analyserR, () => playerState.isPlaying);
}

function stopMeterAnimation() {
  stopMeter();
}

function startSeekTimer(playbackBuffer) {
  clearInterval(playerState.seekUpdateInterval);
  playerState.seekUpdateInterval = setInterval(() => {
    if (playerState.isPlaying && playbackBuffer && !playerState.isSeeking) {
      const currentTime = Math.max(0, audioNodes.context.currentTime - playerState.startTime);
      if (currentTime >= playbackBuffer.duration) {
        stopAudio();
        stopMeterAnimation();
        playerState.pauseTime = 0;
        seekBar.value = 0;
        currentTimeEl.textContent = '0:00';
      } else {
        seekBar.value = currentTime;
        currentTimeEl.textContent = formatTime(currentTime);
        updateWaveSurferProgress(currentTime, playbackBuffer.duration);
      }
    }
  }, 100);
}

function playAudio() {
  if (!audioNodes.context) return;

  const masterBuf = fileState.cachedRenderBuffer;
  const originalBuf = getOriginalPlaybackBuffer();
  const referenceBuf = getActivePlaybackBuffer() || originalBuf || masterBuf;
  if (!referenceBuf) return;

  try {
    if (audioNodes.context.state === 'suspended') {
      audioNodes.context.resume();
    }

    stopAudio();

    const ctx = audioNodes.context;
    const duration = referenceBuf.duration;
    const offset = Math.max(0, Math.min(playerState.pauseTime, duration - 0.001));
    const startAt = ctx.currentTime + 0.005;

    // Start Original (always present) and Mastered (once Run) in sample-accurate lockstep
    if (masterBuf && audioNodes.masterGain) {
      const mSrc = ctx.createBufferSource();
      mSrc.buffer = masterBuf;
      mSrc.connect(audioNodes.masterGain);
      audioNodes.masterSource = mSrc;
    }

    if (originalBuf && audioNodes.originalGain) {
      const oSrc = ctx.createBufferSource();
      oSrc.buffer = originalBuf;
      oSrc.connect(audioNodes.originalGain);
      oSrc.onended = () => {
        if (playerState.isPlaying && audioNodes.originalSource === oSrc) {
          playerState.isPlaying = false;
          updatePlayPauseIcon(false);
          clearInterval(playerState.seekUpdateInterval);
          stopMeterAnimation();
        }
      };
      audioNodes.originalSource = oSrc;
    }

    const listenOriginal = playerState.isBypassed || !masterBuf;
    applyABGains(listenOriginal, true);

    playerState.startTime = startAt - offset;
    if (audioNodes.masterSource && offset < masterBuf.duration - 0.001) {
      audioNodes.masterSource.start(startAt, offset);
    }
    if (audioNodes.originalSource && offset < originalBuf.duration - 0.001) {
      audioNodes.originalSource.start(startAt, offset);
    }

    playerState.isPlaying = true;
    updatePlayPauseIcon(true);
    startMeterAnimation();
    startSeekTimer(referenceBuf);
  } catch (err) {
    console.error('[Playback] Error in playAudio:', err);
    showToast(`Playback error: ${err.message}`, 'error');
    stopAudio();
  }
}

function pauseAudio() {
  if (!playerState.isPlaying) return;
  playerState.pauseTime = getCurrentPlaybackTime();
  stopAudio();
  stopMeterAnimation();
}

function stopAudio() {
  const oldMaster = audioNodes.masterSource;
  const oldOriginal = audioNodes.originalSource;
  audioNodes.masterSource = null;
  audioNodes.originalSource = null;
  stopSourceNode(oldMaster);
  stopSourceNode(oldOriginal);

  playerState.isPlaying = false;
  updatePlayPauseIcon(false);
  clearInterval(playerState.seekUpdateInterval);
}

function stopAndResetPlayback() {
  stopAudio();
  stopMeterAnimation();
  playerState.pauseTime = 0;
  seekBar.value = 0;
  currentTimeEl.textContent = '0:00';
  if (audioNodes.buffer?.duration) {
    updateWaveSurferProgress(0, audioNodes.buffer.duration);
  }
}

function seekTo(time) {
  if (playerState.isSeeking) return;
  playerState.isSeeking = true;
  playerState.pauseTime = time;

  if (playerState.isPlaying) {
    playAudio();
  } else {
    currentTimeEl.textContent = formatTime(time);
    updateWaveSurferProgress(time, audioNodes.buffer?.duration);
  }

  if (playerState.seekTimeout) clearTimeout(playerState.seekTimeout);
  playerState.seekTimeout = setTimeout(() => {
    playerState.isSeeking = false;
    playerState.seekTimeout = null;
  }, 50);
}

// ============================================================================
// Audio File Loading
// ============================================================================

async function loadAudioFile(file) {
  const ctx = initAudioContext();
  showLoadingModal('Loading audio...', 10);

  try {
    const arrayBuffer = await file.arrayBuffer();
    const originalBlob = new Blob([arrayBuffer], { type: file.type || 'audio/mpeg' });

    showLoadingModal('Decoding audio...', 35);
    let decodedBuffer;
    try {
      decodedBuffer = await ctx.decodeAudioData(arrayBuffer);
    } catch (decodeError) {
      throw new Error('Cannot decode audio file. Format may be unsupported or file is corrupted.');
    }

    // Detect and remove DC offset
    showLoadingModal('Checking DC offset...', 55);
    const dcInfo = detectDCOffsetBuffer(decodedBuffer);
    const dcSeverity = getDCOffsetSeverity(dcInfo.average.percent);

    if (dcInfo.significant) {
      for (let ch = 0; ch < decodedBuffer.numberOfChannels; ch++) {
        removeDCOffset(decodedBuffer.getChannelData(ch));
      }
      fileState.dcOffset = { percent: dcInfo.average.percent, severity: dcSeverity, removed: true };
    } else {
      fileState.dcOffset = { percent: dcInfo.average.percent, severity: dcSeverity, removed: false };
    }

    fileState.originalBuffer = decodedBuffer;
    fileState.normalizedBuffer = null;
    fileState.normalizedTargetLufs = null;
    fileState.cachedRenderBuffer = null;
    fileState.cachedRenderLufs = null;
    fileState.cachedRenderSettingsKey = null;
    fileState.cacheRenderVersion++;
    audioNodes.buffer = decodedBuffer;

    showLoadingModal('Analyzing levels...', 75);
    await new Promise(resolve => setTimeout(resolve, 10));

    fileState.originalLufs = measureLUFS(decodedBuffer);
    fileState.originalTruePeak = findTruePeak(decodedBuffer);
    fileState.originalSampleRate = decodedBuffer.sampleRate;

    createAudioChain();

    // Update duration display
    const duration = decodedBuffer.duration;
    durationEl.textContent = formatTime(duration);
    seekBar.max = duration;

    // Initialize waveform with original file blob (auto-updates once cache render completes)
    initWaveSurfer(decodedBuffer, originalBlob, {
      onSeek: (time) => {
        seekBar.value = time;
        currentTimeEl.textContent = formatTime(time);
        seekTo(time);
      },
      getBuffer: () => getActivePlaybackBuffer() || audioNodes.buffer
    });

    // Start on Original until the user clicks Run (or Run & Export) to process the chain
    playerState.isBypassed = true;
    if (outputLufsDisplay) {
      outputLufsDisplay.textContent = '-- LUFS';
    }
    updateABSwitcherUI();

    // Unlock playback of Original, Run, and Run & Export immediately
    playBtn.disabled = false;
    stopBtn.disabled = false;
    processBtn.disabled = false;
    updateRunButtonState();
    document.body.classList.add('audio-loaded');

    if (levelMatchBtn?.checked) {
      ensureNormalizedBuffer();
    }

    hideLoadingModal();
    return true;
  } catch (error) {
    console.error('Error loading audio:', error);
    hideLoadingModal();
    showToast(`Error: ${error.message}`, 'error');
    return false;
  }
}

async function loadFile(file) {
  if (isProcessing) {
    showToast('Cannot load file while processing', 'error');
    return false;
  }

  try {
    await cleanupAudioContext();

    currentFile = file;
    fileState.selectedFilePath = file.name;

    const loaded = await loadAudioFile(file);
    if (loaded && fileState.originalBuffer) {
      const name = file.name.substring(0, 100);
      const ext = name.split('.').pop().toUpperCase();
      const sampleRateKHz = (fileState.originalSampleRate / 1000).toFixed(1);
      const duration = formatTime(fileState.originalBuffer.duration);
      const lufs = Number.isFinite(fileState.originalLufs) ? fileState.originalLufs.toFixed(1) : '--';
      const truePeak = Number.isFinite(fileState.originalTruePeak) ? fileState.originalTruePeak.toFixed(1) : '--';
      const estimatedBitrate = Math.round((file.size * 8) / (fileState.originalBuffer.duration * 1000));

      fileName.textContent = name;
      fileMeta.textContent = `${ext} • ${estimatedBitrate}kbps • ${sampleRateKHz}kHz • ${lufs} LUFS • ${truePeak} dBTP • ${duration}`;

      if (dcOffsetBadge) {
        if (fileState.dcOffset?.removed) {
          dcOffsetBadge.classList.remove('hidden');
          dcOffsetBadge.title = `DC offset of ${fileState.dcOffset.percent.toFixed(3)}% was detected and removed`;
        } else {
          dcOffsetBadge.classList.add('hidden');
        }
      }

      fileZoneContent.classList.add('hidden');
      fileLoaded.classList.remove('hidden');
      updateChecklist();
      return true;
    }
    return false;
  } catch (error) {
    console.error('Error in loadFile:', error);
    showToast(`Failed to load file: ${error.message}`, 'error');
    return false;
  }
}

// File selection & Drag-and-drop
selectFileBtn.addEventListener('click', () => fileInput.click());

changeFileBtn.addEventListener('click', () => {
  stopAudio();
  stopMeterAnimation();
  playerState.pauseTime = 0;
  fileInput.click();
});

fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (file) await loadFile(file);
  fileInput.value = '';
});

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});

dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('drag-over');
});

dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file && /\.(mp3|wav|flac|aac|m4a|mp4)$/i.test(file.name)) {
    stopAudio();
    stopMeterAnimation();
    playerState.pauseTime = 0;
    await loadFile(file);
  }
});

// ============================================================================
// Transport Controls & Keyboard Shortcuts
// ============================================================================

playBtn.addEventListener('click', () => {
  if (playerState.isPlaying) {
    pauseAudio();
  } else {
    playAudio();
  }
});

stopBtn.addEventListener('click', stopAndResetPlayback);

seekBar.addEventListener('input', () => {
  currentTimeEl.textContent = formatTime(parseFloat(seekBar.value));
});

async function setABMode(mode) {
  if (!fileState.cachedRenderBuffer) return;

  const toOriginal = mode === 'original';
  if (playerState.isBypassed === toOriginal) return;

  playerState.isBypassed = toOriginal;
  updateABSwitcherUI();

  // Instant 15 ms lockstep crossfade — zero stop/restart, exact same timestamp!
  applyABGains(toOriginal, false);

  const progress = getCurrentProgress();
  if (toOriginal) {
    showOriginalWaveform(progress);
    if (levelMatchBtn?.checked && !fileState.normalizedBuffer) {
      const normalized = await ensureNormalizedBuffer();
      if (normalized && playerState.isPlaying && levelMatchBtn?.checked) {
        hotSwapSource('original', normalized);
      }
    }
  } else {
    showMasteredWaveform(progress);
  }
}

if (abOriginalBtn) {
  abOriginalBtn.addEventListener('click', () => setABMode('original'));
}
if (abMasteredBtn) {
  abMasteredBtn.addEventListener('click', () => setABMode('mastered'));
}

levelMatchBtn.addEventListener('change', async () => {
  if (!fileState.originalBuffer) return;
  if (levelMatchBtn.checked) {
    const normalized = await ensureNormalizedBuffer();
    if (normalized && playerState.isPlaying) {
      hotSwapSource('original', normalized);
    }
  } else if (playerState.isPlaying) {
    hotSwapSource('original', fileState.originalBuffer);
  }
});

// Keyboard shortcuts: Space (Play/Pause), S (Stop), A (Original), B (Toggle A/B)
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (!fileState.originalBuffer || isProcessing) return;

  const target = e.target;
  const tag = target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
    return;
  }

  if (e.code === 'Space') {
    // Let focused buttons handle Space natively without double-firing
    if (tag === 'BUTTON') return;
    if (playBtn.disabled) return;
    e.preventDefault();
    if (playerState.isPlaying) {
      pauseAudio();
    } else {
      playAudio();
    }
  } else if (e.code === 'KeyS') {
    if (stopBtn.disabled) return;
    e.preventDefault();
    stopAndResetPlayback();
  } else if (e.code === 'KeyA') {
    if (!fileState.cachedRenderBuffer) return;
    e.preventDefault();
    setABMode('original');
  } else if (e.code === 'KeyB') {
    if (!fileState.cachedRenderBuffer) return;
    e.preventDefault();
    setABMode(playerState.isBypassed ? 'mastered' : 'original');
  }
});

// ============================================================================
// Export / WAV Download (Reuses Fresh Cached Master When Available)
// ============================================================================

async function cancelProcessing() {
  if (!isProcessing || processingCancelled) return;
  processingCancelled = true;
  modalCancelBtn.disabled = true;
  showLoadingModal('Cancelling...', 0, false);

  if (processingPromise) {
    try {
      await processingPromise;
    } catch (e) {
      // Expected on cancel
    }
  }
}

modalCancelBtn.addEventListener('click', cancelProcessing);

if (runBtn) {
  runBtn.addEventListener('click', async () => {
    if (!fileState.originalBuffer) {
      showToast('✗ No audio loaded', 'error');
      return;
    }
    if (isProcessing) return;

    isProcessing = true;
    processingCancelled = false;
    runBtn.disabled = true;
    processBtn.disabled = true;
    modalCancelBtn.disabled = false;

    processingPromise = runMasteringOnly();
    await processingPromise;
    processingPromise = null;
  });
}

async function runMasteringOnly() {
  const settings = getCurrentSettings();
  const updateProgress = (percent, text) => {
    showLoadingModal(text || 'Mastering...', percent, true);
  };

  try {
    showLoadingModal('Preparing audio...', 2, true);
    if (processingCancelled) throw new Error('Cancelled');
    if (!fileState.originalBuffer) throw new Error('Audio buffer was unloaded during processing');

    await renderMasterForSession(settings, updateProgress, {
      progressStart: 5,
      progressSpan: 92,
      switchToMastered: true
    });

    if (processingCancelled) throw new Error('Cancelled');

    showLoadingModal('Complete!', 100, false);
    setTimeout(() => {
      hideLoadingModal();
      showToast('✓ Mastering complete! Use A / B to compare Original vs Mastered.', 'success');
    }, 220);
  } catch (error) {
    hideLoadingModal();
    if (processingCancelled || error.message === 'Cancelled') {
      showToast('Mastering cancelled.');
    } else {
      console.error('Mastering error:', error);
      showToast(`✗ Error: ${error.message || error}`, 'error');
    }
  }

  isProcessing = false;
  processBtn.disabled = !fileState.originalBuffer;
  updateRunButtonState();
}

processBtn.addEventListener('click', async () => {
  if (!fileState.originalBuffer) {
    showToast('✗ No audio loaded', 'error');
    return;
  }
  if (isProcessing) return;

  isProcessing = true;
  processingCancelled = false;
  if (runBtn) runBtn.disabled = true;
  processBtn.disabled = true;
  modalCancelBtn.disabled = false;

  processingPromise = processAudio();
  await processingPromise;
  processingPromise = null;
});

async function processAudio() {
  const parsedSampleRate = parseInt(sampleRate.value, 10) || MASTERING_DEFAULTS.sampleRate;
  const parsedBitDepth = parseInt(bitDepth.value, 10) || MASTERING_DEFAULTS.bitDepth;
  const rawStereoWidth = parseInt(stereoWidthSlider.value, 10);
  const parsedStereoWidth = Number.isFinite(rawStereoWidth) ? rawStereoWidth : MASTERING_DEFAULTS.stereoWidth;

  if (![44100, 48000].includes(parsedSampleRate)) {
    showToast('Invalid sample rate', 'error');
    isProcessing = false;
    processBtn.disabled = false;
    updateRunButtonState();
    return;
  }
  if (![16, 24].includes(parsedBitDepth)) {
    showToast('Invalid bit depth', 'error');
    isProcessing = false;
    processBtn.disabled = false;
    updateRunButtonState();
    return;
  }
  if (parsedStereoWidth < 0 || parsedStereoWidth > 200) {
    showToast('Invalid stereo width', 'error');
    isProcessing = false;
    processBtn.disabled = false;
    updateRunButtonState();
    return;
  }

  const settings = getExportSettings();
  settings.sampleRate = parsedSampleRate;
  settings.bitDepth = parsedBitDepth;
  settings.stereoWidth = parsedStereoWidth;

  const updateProgress = (percent, text) => {
    showLoadingModal(text || 'Rendering...', percent, true);
  };

  try {
    showLoadingModal('Preparing audio...', 2, true);
    if (processingCancelled) throw new Error('Cancelled');
    if (!fileState.originalBuffer) throw new Error('Audio buffer was unloaded during processing');

    const exportDspKey = getDspSettingsKey(settings);
    const canReuseCache = Boolean(
      fileState.cachedRenderBuffer &&
      fileState.cachedRenderSettingsKey === exportDspKey
    );

    let outputData;
    let masteredBuffer = null;

    if (canReuseCache) {
      // Cache is already an exact export-parity full-chain render — skip re-running DSP!
      masteredBuffer = fileState.cachedRenderBuffer;
      updateProgress(50, 'Using mastered buffer...');
    } else {
      showLoadingModal('Rendering audio...', 5, true);
      try {
        const rendered = await renderMasterForSession(settings, updateProgress, {
          progressStart: 5,
          progressSpan: 75,
          switchToMastered: true
        });
        masteredBuffer = rendered.buffer;
      } catch (renderErr) {
        if (processingCancelled || renderErr?.message === 'Cancelled') throw renderErr;
        console.warn('[Export] Falling back to offline renderer:', renderErr);
        outputData = await renderOffline(fileState.originalBuffer, settings, updateProgress, {
          shouldCancel: () => processingCancelled
        });
      }
    }

    if (!outputData && masteredBuffer) {
      let exportBuffer = masteredBuffer;
      const needsResample = exportBuffer.sampleRate !== parsedSampleRate;

      if (needsResample) {
        updateProgress(canReuseCache ? 60 : 82, `Resampling to ${parsedSampleRate / 1000}kHz...`);
        exportBuffer = await resampleAudioBuffer(exportBuffer, parsedSampleRate);
      }
      if (processingCancelled) throw new Error('Cancelled');

      const encodeStart = canReuseCache ? (needsResample ? 70 : 55) : 85;
      const encodeSpan = 95 - encodeStart;
      updateProgress(encodeStart, 'Encoding WAV...');
      await new Promise(resolve => setTimeout(resolve, 0));

      outputData = await encodeWAVAsync(exportBuffer, parsedSampleRate, parsedBitDepth, {
        onProgress: (p) => updateProgress(Math.round(encodeStart + p * encodeSpan), 'Encoding WAV...'),
        shouldCancel: () => processingCancelled,
        ditherMode: settings.ditherMode
      });
    }

    if (processingCancelled) throw new Error('Cancelled');

    showLoadingModal('Preparing download...', 96, true);
    const blob = new Blob([outputData], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);

    const inputName = currentFile?.name || 'audio';
    const baseName = inputName.replace(/\.[^.]+$/, '');
    const outputName = `${baseName}_mastered.wav`;

    const a = document.createElement('a');
    a.href = url;
    a.download = outputName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    showLoadingModal('Complete!', 100, false);
    setTimeout(() => {
      hideLoadingModal();
      showToast('✓ Export complete! Your mastered file is downloading.', 'success');
    }, 300);
  } catch (error) {
    hideLoadingModal();
    if (processingCancelled || error.message === 'Cancelled') {
      showToast('Export cancelled.');
    } else {
      console.error('Processing error:', error);
      showToast(`✗ Error: ${error.message || error}`, 'error');
    }
  }

  isProcessing = false;
  processBtn.disabled = !fileState.originalBuffer;
  updateRunButtonState();
}

// ============================================================================
// Settings Event Listeners
// ============================================================================

[
  normalizeLoudness,
  truePeakLimit,
  cleanLowEnd,
  glueCompression,
  centerBass,
  cutMud,
  deharsh,
  addAir,
  tapeWarmth,
  addPunch
].forEach(el => {
  el.addEventListener('change', () => {
    if (el === deharsh) {
      updateDeharshControlState();
    }
    markSettingsChanged();
    updateChecklist();
  });
});

if (deharshIntensitySlider) {
  deharshIntensitySlider.addEventListener('input', () => {
    if (deharshIntensityValue) {
      deharshIntensityValue.textContent = `${deharshIntensitySlider.value}%`;
    }
  });

  deharshIntensitySlider.addEventListener('change', () => {
    if (deharsh.checked) {
      markSettingsChanged();
    }
  });
}

stereoWidthSlider.addEventListener('input', () => {
  stereoWidthValue.textContent = `${stereoWidthSlider.value}%`;
});

stereoWidthSlider.addEventListener('change', () => {
  markSettingsChanged();
});

targetLufsSlider.addEventListener('input', () => {
  const newValue = parseFloat(targetLufsSlider.value);
  setTargetLufs(newValue);
  targetLufsValue.textContent = `${newValue} LUFS`;

  // Invalidate cached level-match buffer; rebuild lazily only if Lvl Match is ON
  fileState.normalizedBuffer = null;
  fileState.normalizedTargetLufs = null;

  if (normalizeLoudness.checked) {
    markSettingsChanged();
  }
  if (levelMatchBtn?.checked && fileState.originalBuffer) {
    ensureNormalizedBuffer().then((normalized) => {
      if (normalized && playerState.isPlaying && levelMatchBtn?.checked) {
        hotSwapSource('original', normalized);
      }
    });
  }
});

[sampleRate, bitDepth].forEach(el => {
  el.addEventListener('change', () => {
    updateDitherControlState();
    updateOutputPresetButtons(outputPresets);
  });
});

// ============================================================================
// Tooltip System
// ============================================================================

const tooltip = document.getElementById('tooltip');
const showTipsCheckbox = document.getElementById('showTips');
let tooltipTimeout = null;

const savedTipsPref = localStorage.getItem('showTips');
if (savedTipsPref !== null) {
  showTipsCheckbox.checked = savedTipsPref === 'true';
}

showTipsCheckbox.addEventListener('change', () => {
  localStorage.setItem('showTips', showTipsCheckbox.checked);
  if (!showTipsCheckbox.checked) {
    tooltip.classList.remove('visible');
  }
});

document.querySelectorAll('[data-tip]').forEach(el => {
  el.addEventListener('mouseenter', () => {
    if (!showTipsCheckbox.checked) return;
    const tipText = el.getAttribute('data-tip');
    if (!tipText) return;

    clearTimeout(tooltipTimeout);
    tooltipTimeout = setTimeout(() => {
      tooltip.textContent = tipText;
      const rect = el.getBoundingClientRect();
      let left = rect.left;
      let top = rect.bottom + 8;

      tooltip.style.left = '0px';
      tooltip.style.top = '0px';
      tooltip.classList.add('visible');

      const tooltipRect = tooltip.getBoundingClientRect();
      if (left + tooltipRect.width > window.innerWidth - 20) {
        left = window.innerWidth - tooltipRect.width - 20;
      }
      if (top + tooltipRect.height > window.innerHeight - 20) {
        top = rect.top - tooltipRect.height - 8;
      }

      tooltip.style.left = `${Math.max(10, left)}px`;
      tooltip.style.top = `${top}px`;
    }, 400);
  });

  el.addEventListener('mouseleave', () => {
    clearTimeout(tooltipTimeout);
    tooltip.classList.remove('visible');
  });
});

// ============================================================================
// Window Cleanup
// ============================================================================

window.addEventListener('beforeunload', () => {
  if (meterState.animationId) {
    cancelAnimationFrame(meterState.animationId);
    meterState.animationId = null;
  }
  if (playerState.seekUpdateInterval) {
    clearInterval(playerState.seekUpdateInterval);
    playerState.seekUpdateInterval = null;
  }
  stopSourceNode(audioNodes.masterSource);
  stopSourceNode(audioNodes.originalSource);
  audioNodes.masterSource = null;
  audioNodes.originalSource = null;
  destroyWaveSurfer();

  Object.keys(faders).forEach(key => {
    if (faders[key] && typeof faders[key].destroy === 'function') {
      try { faders[key].destroy(); } catch (e) { /* ignore */ }
    }
    faders[key] = null;
  });

  if (audioNodes.context && audioNodes.context.state !== 'closed') {
    try { audioNodes.context.close(); } catch (e) { /* ignore */ }
  }
});

// ============================================================================
// Initialize
// ============================================================================

initFaders({
  onInputGainChangeEnd: () => markSettingsChanged(),
  onCeilingChangeEnd: () => markSettingsChanged(),
  onEQChangeEnd: () => markSettingsChanged()
});

setupEQPresets(eqPresets, () => markSettingsChanged());

setupOutputPresets(outputPresets, () => {
  updateDitherControlState();
  updateOutputPresetButtons(outputPresets);
});
updateDitherControlState();
updateDeharshControlState();
updateOutputPresetButtons(outputPresets);
updateChecklist();
window.__pieApplyDefaultSettings = applyDefaultSettings;
initBatchMastering();

initDSPWorker().then(() => {
  console.log('[App] DSP Worker initialized');
}).catch(err => {
  console.warn('[App] DSP Worker initialization failed, falling back to main thread:', err);
});
