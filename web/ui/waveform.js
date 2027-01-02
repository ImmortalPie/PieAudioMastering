/**
 * Waveform Module
 * WaveSurfer.js integration for waveform visualization and seeking
 */

import WaveSurfer from 'wavesurfer.js';

// ============================================================================
// Module State
// ============================================================================

let wavesurfer = null;
let originalBlobUrl = null;
let originalPeaks = null;
let originalDuration = 0;
let masteredPeaks = null;
let masteredDuration = 0;
let hoverContainer = null;
let hoverElements = null;
let hoverListeners = null;

/**
 * Extract true unnormalized min/max waveform peaks directly from an AudioBuffer.
 * Fast (~1-2ms) and avoids WAV re-encoding / audio re-decoding when switching A/B.
 * @param {AudioBuffer} audioBuffer
 * @param {number} [numBuckets=1600]
 * @returns {Float32Array[]}
 */
function extractWaveformPeaks(audioBuffer, numBuckets = 1600) {
  const length = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;
  const buckets = Math.max(64, Math.min(numBuckets, length));
  const peaks = new Float32Array(buckets * 2);

  const channels = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  const samplesPerBucket = length / buckets;
  const invChannels = 1 / Math.max(1, numChannels);

  for (let b = 0; b < buckets; b++) {
    const start = Math.floor(b * samplesPerBucket);
    const end = Math.min(length, Math.max(start + 1, Math.floor((b + 1) * samplesPerBucket)));
    let minVal = 0;
    let maxVal = 0;

    // Stride large buckets so even long tracks extract in ~1ms
    const step = Math.max(1, Math.floor((end - start) / 256));
    for (let i = start; i < end; i += step) {
      let sample = 0;
      for (let ch = 0; ch < numChannels; ch++) {
        sample += channels[ch][i];
      }
      sample *= invChannels;
      if (sample > maxVal) maxVal = sample;
      if (sample < minVal) minVal = sample;
    }

    peaks[b * 2] = maxVal;
    peaks[b * 2 + 1] = minVal;
  }

  return [peaks];
}

// ============================================================================
// Waveform Initialization
// ============================================================================

/**
 * Initialize WaveSurfer waveform display
 * @param {AudioBuffer} audioBuffer - Audio buffer to display
 * @param {Blob} originalBlob - Original file blob for WaveSurfer
 * @param {Object} callbacks - Callback functions { onSeek, getBuffer }
 */
export function initWaveSurfer(audioBuffer, originalBlob, callbacks = {}) {
  // Cleanup previous instance
  if (wavesurfer) {
    wavesurfer.destroy();
    wavesurfer = null;
  }

  // Revoke previous blob URL to prevent memory leak
  if (originalBlobUrl) {
    URL.revokeObjectURL(originalBlobUrl);
    originalBlobUrl = null;
  }
  originalPeaks = null;
  originalDuration = 0;
  masteredPeaks = null;
  masteredDuration = 0;

  try {
    // Create gradient
    const ctx = document.createElement('canvas').getContext('2d');
    const waveGradient = ctx.createLinearGradient(0, 0, 0, 80);
    waveGradient.addColorStop(0, 'rgba(188, 177, 231, 0.8)');
    waveGradient.addColorStop(0.5, 'rgba(154, 143, 209, 0.6)');
    waveGradient.addColorStop(1, 'rgba(100, 90, 160, 0.3)');

    const progressGradient = ctx.createLinearGradient(0, 0, 0, 80);
    progressGradient.addColorStop(0, '#BCB1E7');
    progressGradient.addColorStop(0.5, '#9A8FD1');
    progressGradient.addColorStop(1, '#7A6FB1');

    // Pre-extract original peaks for instant A/B waveform switching without re-decoding
    originalBlobUrl = URL.createObjectURL(originalBlob);
    originalPeaks = extractWaveformPeaks(audioBuffer);
    originalDuration = audioBuffer.duration;

    wavesurfer = WaveSurfer.create({
      container: '#waveform',
      waveColor: waveGradient,
      progressColor: progressGradient,
      cursorColor: '#ffffff',
      cursorWidth: 2,
      height: 80,
      // Avoid misleading A/B comparisons: keep waveform amplitude true to the actual audio level.
      normalize: false,
      interact: true,
      dragToSeek: true,
      url: originalBlobUrl,
      peaks: originalPeaks,
      duration: originalDuration,
    });

    // Custom hover handler (uses our known duration, not WaveSurfer's state)
    setupWaveformHover(audioBuffer.duration);

    // Mute wavesurfer - we use our own Web Audio chain
    wavesurfer.setVolume(0);

    // Log when audio is ready
    wavesurfer.on('ready', () => {
      console.log('WaveSurfer ready, duration:', wavesurfer.getDuration());
    });

    // Handle click for seeking
    wavesurfer.on('click', (relativeX) => {
      const duration = callbacks.getBuffer?.()?.duration || wavesurfer.getDuration();
      const time = relativeX * duration;
      console.log('WaveSurfer click:', relativeX, 'time:', time);
      if (callbacks.onSeek) callbacks.onSeek(time);
    });

    // Handle drag for seeking
    wavesurfer.on('drag', (relativeX) => {
      const duration = callbacks.getBuffer?.()?.duration || wavesurfer.getDuration();
      const time = relativeX * duration;
      if (callbacks.onSeek) callbacks.onSeek(time);
    });

    return wavesurfer;
  } catch (error) {
    console.error('WaveSurfer initialization failed:', error);
    wavesurfer = null;
    return null;
  }
}

/**
 * Destroy WaveSurfer instance and cleanup
 */
export function destroyWaveSurfer() {
  if (wavesurfer) {
    wavesurfer.destroy();
    wavesurfer = null;
  }

  if (originalBlobUrl) {
    URL.revokeObjectURL(originalBlobUrl);
    originalBlobUrl = null;
  }

  originalPeaks = null;
  originalDuration = 0;
  masteredPeaks = null;
  masteredDuration = 0;

  cleanupHover();
}

/**
 * Render cached waveform peaks immediately while preserving exact playhead progress.
 * @param {Float32Array[]} peaks
 * @param {number} duration
 * @param {number|null} [progressOverride=null]
 */
function renderCachedPeaks(peaks, duration, progressOverride = null) {
  if (!wavesurfer || !peaks || !originalBlobUrl || !duration) return;

  const currentDur = wavesurfer.getDuration() || duration;
  const currentProgress = Number.isFinite(progressOverride)
    ? Math.min(1, Math.max(0, progressOverride))
    : (currentDur > 0 ? Math.min(1, Math.max(0, wavesurfer.getCurrentTime() / currentDur)) : 0);

  wavesurfer.load(originalBlobUrl, peaks, duration).then(() => {
    if (wavesurfer && currentProgress > 0) {
      wavesurfer.seekTo(currentProgress);
    }
  }).catch(() => {
    // Ignore aborted loads if user switches A/B rapidly
  });
}

/**
 * Switch waveform to Original peaks instantaneously (for seamless A/B compare)
 * @param {number|null} [progressOverride=null] - Normalized 0..1 playhead position
 */
export function showOriginalWaveform(progressOverride = null) {
  if (!wavesurfer || !originalPeaks) return;
  renderCachedPeaks(originalPeaks, originalDuration, progressOverride);
}

/**
 * Switch waveform to Mastered peaks instantaneously (for seamless A/B compare)
 * @param {number|null} [progressOverride=null] - Normalized 0..1 playhead position
 */
export function showMasteredWaveform(progressOverride = null) {
  if (!wavesurfer || !masteredPeaks) return;
  renderCachedPeaks(masteredPeaks, masteredDuration, progressOverride);
}

// ============================================================================
// Hover Functionality
// ============================================================================

/**
 * Setup waveform hover time display
 * @param {number} duration - Audio duration in seconds
 */
function setupWaveformHover(duration) {
  const container = document.querySelector('#waveform');
  if (!container) return;

  // Clean up existing hover elements
  cleanupHover();

  // Store new container reference
  hoverContainer = container;

  // Create hover line
  const line = document.createElement('div');
  line.style.cssText = `
    position: absolute;
    top: 0;
    height: 100%;
    width: 1px;
    background: rgba(255, 255, 255, 0.5);
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.1s;
    z-index: 10;
  `;
  container.style.position = 'relative';
  container.appendChild(line);

  // Create hover label
  const label = document.createElement('div');
  label.style.cssText = `
    position: absolute;
    top: 2px;
    background: #1a1a1a;
    color: #BCB1E7;
    font-size: 11px;
    padding: 2px 4px;
    border-radius: 2px;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.1s;
    z-index: 11;
    white-space: nowrap;
  `;
  container.appendChild(label);

  hoverElements = { line, label };

  // Mouse move handler
  const moveHandler = (e) => {
    const rect = container.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const relX = Math.max(0, Math.min(1, x / rect.width));
    const time = relX * duration;

    // Format time
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    label.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;

    // Position elements
    line.style.left = `${x}px`;
    line.style.opacity = '1';

    // Position label (flip to left side if near right edge)
    const labelWidth = label.offsetWidth;
    if (x + labelWidth + 5 > rect.width) {
      label.style.left = `${x - labelWidth - 2}px`;
    } else {
      label.style.left = `${x + 2}px`;
    }
    label.style.opacity = '1';
  };

  // Mouse leave handler
  const leaveHandler = () => {
    line.style.opacity = '0';
    label.style.opacity = '0';
  };

  container.addEventListener('mousemove', moveHandler);
  container.addEventListener('mouseleave', leaveHandler);

  // Store references for cleanup
  hoverListeners = { move: moveHandler, leave: leaveHandler };
}

/**
 * Cleanup hover elements and listeners
 */
function cleanupHover() {
  if (hoverElements) {
    hoverElements.line.remove();
    hoverElements.label.remove();
    hoverElements = null;
  }

  if (hoverContainer && hoverListeners) {
    hoverContainer.removeEventListener('mousemove', hoverListeners.move);
    hoverContainer.removeEventListener('mouseleave', hoverListeners.leave);
    hoverListeners = null;
  }
}

// ============================================================================
// Progress Updates
// ============================================================================

/**
 * Update WaveSurfer progress cursor position
 * @param {number} time - Current time in seconds
 * @param {number} duration - Total duration in seconds
 */
export function updateWaveSurferProgress(time, duration) {
  if (!wavesurfer || !duration) return;
  const progress = time / duration;
  wavesurfer.seekTo(Math.min(1, Math.max(0, progress)));
}

/**
 * Update cached mastered waveform peaks from a rendered AudioBuffer
 * @param {AudioBuffer} audioBuffer - Mastered audio buffer
 * @param {boolean} [showImmediately=true] - Immediately display the mastered waveform
 * @param {number|null} [progressOverride=null] - Optional normalized 0..1 playhead position
 */
export function updateWaveformBuffer(audioBuffer, showImmediately = true, progressOverride = null) {
  if (!wavesurfer || !audioBuffer) return;

  masteredPeaks = extractWaveformPeaks(audioBuffer);
  masteredDuration = audioBuffer.duration;

  if (showImmediately) {
    renderCachedPeaks(masteredPeaks, masteredDuration, progressOverride);
  }
}
