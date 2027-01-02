/**
 * Hybrid Dynamic Spectral Processor
 * Combines Dynamic EQ, Multiband Compression, and De-esser processing
 * 
 * Designed for AI-generated audio artifact reduction with musical transparency
 * 
 * Features:
 * - Per-band envelope followers with independent attack/release
 * - Resonance detection for surgical peak cutting
 * - Soft-knee compression curves
 * - Frequency-weighted sidechain for intelligent detection
 */

import { FFTProcessor } from './fft.js';
import { DEHARSH_DEFAULTS } from './constants.js';
import { linearToDb, dbToLinear } from './utils.js';

/**
 * Envelope follower with configurable attack/release
 */
class EnvelopeFollower {
  constructor(sampleRate, attackMs = 5, releaseMs = 50) {
    this.sampleRate = sampleRate;
    this.envelope = 0;
    this.setTimes(attackMs, releaseMs);
  }

  setTimes(attackMs, releaseMs) {
    // Convert ms to coefficient (exponential smoothing)
    this.attackCoef = Math.exp(-1 / (this.sampleRate * attackMs / 1000));
    this.releaseCoef = Math.exp(-1 / (this.sampleRate * releaseMs / 1000));
  }

  process(input) {
    const abs = Math.abs(input);
    if (abs > this.envelope) {
      // Attack - rising
      this.envelope = this.attackCoef * this.envelope + (1 - this.attackCoef) * abs;
    } else {
      // Release - falling
      this.envelope = this.releaseCoef * this.envelope + (1 - this.releaseCoef) * abs;
    }
    return this.envelope;
  }

  reset() {
    this.envelope = 0;
  }
}

/**
 * Soft-knee compressor gain computer
 */
class GainComputer {
  constructor(thresholdDb = -20, ratio = 4, kneeDb = 6) {
    this.thresholdDb = thresholdDb;
    this.ratio = ratio;
    this.kneeDb = kneeDb;
    this.kneeStart = thresholdDb - kneeDb / 2;
    this.kneeEnd = thresholdDb + kneeDb / 2;
  }

  setParams(thresholdDb, ratio, kneeDb) {
    this.thresholdDb = thresholdDb;
    this.ratio = ratio;
    this.kneeDb = kneeDb;
    this.kneeStart = thresholdDb - kneeDb / 2;
    this.kneeEnd = thresholdDb + kneeDb / 2;
  }

  /**
   * Compute gain reduction in dB for input level in dB
   * @param {number} inputDb - Input level in dB
   * @returns {number} Gain reduction in dB (negative or zero)
   */
  computeGainDb(inputDb) {
    if (inputDb <= this.kneeStart) {
      // Below knee - no reduction
      return 0;
    } else if (inputDb >= this.kneeEnd) {
      // Above knee - full compression
      const excess = inputDb - this.thresholdDb;
      const compressed = excess / this.ratio;
      return compressed - excess; // This is negative (reduction)
    } else {
      // In knee - soft transition (quadratic interpolation)
      const kneeProgress = (inputDb - this.kneeStart) / this.kneeDb;
      const fullReduction = (inputDb - this.thresholdDb) * (1 - 1 / this.ratio);
      return -fullReduction * kneeProgress * kneeProgress;
    }
  }
}

/**
 * Band configuration for the multiband processor
 */
const DEFAULT_BANDS = [
  {
    name: 'sub',
    freqLow: 0,
    freqHigh: 80,
    attackMs: 30,
    releaseMs: 200,
    thresholdDb: -12,
    ratio: 2,
    kneeDb: 10,
    enabled: true
  },
  {
    name: 'bass',
    freqLow: 80,
    freqHigh: 250,
    attackMs: 20,
    releaseMs: 150,
    thresholdDb: -15,
    ratio: 2.5,
    kneeDb: 8,
    enabled: true
  },
  {
    name: 'lowMid',
    freqLow: 250,
    freqHigh: 1000,
    attackMs: 10,
    releaseMs: 100,
    thresholdDb: -18,
    ratio: 3,
    kneeDb: 6,
    enabled: true
  },
  {
    name: 'mid',
    freqLow: 1000,
    freqHigh: 3000,
    attackMs: 8,
    releaseMs: 80,
    thresholdDb: -20,
    ratio: 3.5,
    kneeDb: 6,
    enabled: true
  },
  {
    name: 'presence',
    freqLow: 3000,
    freqHigh: 6000,
    attackMs: 2,        // Faster attack for harsh transients
    releaseMs: 40,
    thresholdDb: -26,   // Lower threshold for Suno harshness (Was -24)
    ratio: 5,           // Higher ratio
    kneeDb: 4,
    enabled: true
  },
  {
    name: 'brilliance',
    freqLow: 6000,
    freqHigh: 12000,
    attackMs: 2,        // Very fast
    releaseMs: 30,
    thresholdDb: -28,   // Aggressive on the "swirl" (Was -26)
    ratio: 6,
    kneeDb: 3,
    enabled: true
  },
  {
    name: 'air',
    freqLow: 12000,
    freqHigh: 20000,
    attackMs: 5,
    releaseMs: 50,
    thresholdDb: -22,
    ratio: 3,
    kneeDb: 6,
    enabled: true
  }
];

/**
 * Resonance detector for dynamic EQ behavior.
 * Detects persistent narrowband spectral peaks that protrude significantly
 * above their local frequency neighborhood while ignoring broadband energy
 * (cymbals, hi-hats) and brief transients (snare hits, vocal consonants).
 */
class ResonanceDetector {
  constructor(numBins, options = {}) {
    this.numBins = numBins;
    const opts = typeof options === 'number'
      ? { smoothingFactor: options }
      : (options || {});

    this.fftSize = opts.fftSize || (numBins * 2);
    this.neighborRadius = opts.neighborRadius ?? 14;
    this.excludeRadius = opts.excludeRadius ?? 2;
    this.prominenceThreshold = opts.prominenceThreshold ?? 2.4; // ~+7.6 dB above local spectral neighbors
    this.prominenceRange = opts.prominenceRange ?? 3.0;         // Full resonance at threshold + range
    this.minBinLevel = opts.minBinLevel ?? 0.002;               // ~-54 dBFS noise-floor gate
    this.magAttackMs = opts.magAttackMs ?? 28;
    this.magReleaseMs = opts.magReleaseMs ?? 90;
    this.resAttackMs = opts.resAttackMs ?? 35;
    this.resReleaseMs = opts.resReleaseMs ?? 110;

    // Default frame rate assuming 48kHz / 512 hop until configured by setFrameRate()
    this.setFrameRate(48000 / 512);

    this.smoothedSpectrum = new Float32Array(numBins);
    this.resonanceEnvelope = new Float32Array(numBins);
    this.prefixSum = new Float32Array(numBins + 1);
    this.initialized = false;
  }

  /**
   * Configure time constants for the actual STFT frame rate (sampleRate / hopSize)
   * @param {number} frameRate
   */
  setFrameRate(frameRate) {
    const safeRate = Math.max(1, frameRate);
    this.magAttackCoef = Math.exp(-1 / Math.max(1e-6, safeRate * this.magAttackMs / 1000));
    this.magReleaseCoef = Math.exp(-1 / Math.max(1e-6, safeRate * this.magReleaseMs / 1000));
    this.resAttackCoef = Math.exp(-1 / Math.max(1e-6, safeRate * this.resAttackMs / 1000));
    this.resReleaseCoef = Math.exp(-1 / Math.max(1e-6, safeRate * this.resReleaseMs / 1000));
  }

  /**
   * Analyze spectrum and detect persistent narrowband resonant peaks
   * @param {Float32Array} magnitudes - Current frame magnitudes
   * @returns {Float32Array} Resonance amounts (0-1) per bin
   */
  analyze(magnitudes) {
    const resonance = new Float32Array(this.numBins);
    const normScale = 1 / Math.max(1, this.fftSize * 0.25);

    if (!this.initialized) {
      for (let i = 0; i < this.numBins; i++) {
        this.smoothedSpectrum[i] = magnitudes[i];
        this.resonanceEnvelope[i] = 0;
      }
      this.initialized = true;
      return resonance;
    }

    // 1. Temporally smooth per-bin magnitudes (ignores brief transient spikes)
    for (let i = 0; i < this.numBins; i++) {
      const mag = magnitudes[i];
      const prev = this.smoothedSpectrum[i];
      const coef = mag > prev ? this.magAttackCoef : this.magReleaseCoef;
      this.smoothedSpectrum[i] = coef * prev + (1 - coef) * mag;
    }

    // 2. Prefix sums over smoothed spectrum for O(N) local neighborhood baseline
    this.prefixSum[0] = 0;
    for (let i = 0; i < this.numBins; i++) {
      this.prefixSum[i + 1] = this.prefixSum[i] + this.smoothedSpectrum[i];
    }

    const r = this.neighborRadius;
    const ex = this.excludeRadius;

    // 3. Measure spectral prominence above neighboring bins + smooth persistence envelope
    for (let i = 0; i < this.numBins; i++) {
      const sMag = this.smoothedSpectrum[i];
      let rawRes = 0;

      if (sMag * normScale > this.minBinLevel) {
        const leftStart = Math.max(0, i - r);
        const leftEnd = Math.max(leftStart, i - ex); // exclusive
        const rightStart = Math.min(this.numBins, i + ex + 1);
        const rightEnd = Math.min(this.numBins, i + r + 1); // exclusive

        const count = (leftEnd - leftStart) + (rightEnd - rightStart);
        if (count > 0) {
          const sum =
            (this.prefixSum[leftEnd] - this.prefixSum[leftStart]) +
            (this.prefixSum[rightEnd] - this.prefixSum[rightStart]);
          const localAvg = sum / count;

          if (localAvg > 1e-10) {
            const prominence = sMag / localAvg;
            if (prominence > this.prominenceThreshold) {
              rawRes = Math.min(1, (prominence - this.prominenceThreshold) / this.prominenceRange);
            }
          }
        }
      }

      // Smooth resonance persistence so only sustained resonances engage deeply
      const prevRes = this.resonanceEnvelope[i];
      const resCoef = rawRes > prevRes ? this.resAttackCoef : this.resReleaseCoef;
      const nextRes = resCoef * prevRes + (1 - resCoef) * rawRes;
      this.resonanceEnvelope[i] = nextRes;
      resonance[i] = nextRes;
    }

    return resonance;
  }

  reset() {
    this.smoothedSpectrum.fill(0);
    this.resonanceEnvelope.fill(0);
    this.prefixSum.fill(0);
    this.initialized = false;
  }
}

/**
 * Main Hybrid Dynamic Processor class
 */
export class HybridDynamicProcessor {
  /**
   * Create a hybrid dynamic processor
   * @param {Object} options - Configuration options
   */
  constructor(options = {}) {
    this.fftSize = options.fftSize || 2048;
    this.hopSize = options.hopSize || 512;
    this.numBins = this.fftSize / 2;

    // Processing components
    this.processor = new FFTProcessor(this.fftSize, this.hopSize);
    this.resonanceDetector = new ResonanceDetector(this.numBins, {
      fftSize: this.fftSize,
      ...(options.resonanceOptions || {})
    });

    // Exact Parseval normalization factor for Hann-windowed DFT -> true dBFS band RMS
    let windowEnergy = 0;
    for (let i = 0; i < this.processor.window.length; i++) {
      const w = this.processor.window[i];
      windowEnergy += w * w;
    }
    this.parsevalScale = 1 / Math.max(1e-12, this.fftSize * windowEnergy);

    // Band configuration (deep copy to allow modification)
    this.bands = JSON.parse(JSON.stringify(options.bands || DEFAULT_BANDS));

    // Per-band processors (initialized on first use with sample rate)
    this.bandEnvelopes = null;
    this.bandCompressors = null;
    this.sampleRate = null;

    // Global settings
    this.dryWetMix = options.dryWetMix ?? 1.0; // 0 = dry, 1 = wet

    // Dynamic EQ settings
    this.dynamicEqEnabled = options.dynamicEqEnabled ?? true;
    this.dynamicEqSensitivity = options.dynamicEqSensitivity ?? 0.5;
    this.dynamicEqMaxCut = options.dynamicEqMaxCut ?? -12; // Max cut in dB
    this.dynamicEqMinFreq = options.dynamicEqMinFreq ?? 0;
    this.dynamicEqMaxFreq = options.dynamicEqMaxFreq ?? 20000;

    // AI artifact targeting & reduction caps
    this.aiArtifactMode = options.aiArtifactMode ?? true;
    this.aiArtifactWeight = options.aiArtifactWeight ?? 0.3;
    this.maxBandReductionDb = options.maxBandReductionDb ?? -24;
    this.maxTotalReductionDb = options.maxTotalReductionDb ?? -24;
    this.smoothBinGains = options.smoothBinGains ?? false;
  }

  /**
   * Initialize per-band processors for given sample rate
   * Envelope followers step once per STFT hop, so they run at frameRate = sampleRate / hopSize.
   * @private
   */
  _initBandProcessors(sampleRate) {
    if (this.sampleRate === sampleRate && this.bandEnvelopes) {
      return; // Already initialized
    }

    this.sampleRate = sampleRate;
    const frameRate = sampleRate / this.hopSize;
    this.resonanceDetector.setFrameRate(frameRate);
    this.bandEnvelopes = [];
    this.bandCompressors = [];

    for (const band of this.bands) {
      this.bandEnvelopes.push(
        new EnvelopeFollower(frameRate, band.attackMs, band.releaseMs)
      );
      this.bandCompressors.push(
        new GainComputer(band.thresholdDb, band.ratio, band.kneeDb)
      );
    }
  }

  /**
   * Get band index for a frequency
   * @private
   */
  _getBandForFreq(freq) {
    for (let i = 0; i < this.bands.length; i++) {
      if (freq >= this.bands[i].freqLow && freq < this.bands[i].freqHigh) {
        return i;
      }
    }
    return this.bands.length - 1; // Default to last band
  }

  /**
   * Compute per-bin gain based on all processing stages
   * @private
   */
  _computeBinGains(magnitudes, sampleRate) {
    const gains = new Float32Array(this.numBins);
    const gainsDb = new Float32Array(this.numBins);

    // 1. Compute true Parseval-normalized band RMS (calibrated to dBFS)
    const bandPower = new Float32Array(this.bands.length);
    for (let bin = 0; bin < this.numBins; bin++) {
      const freq = this.processor.binToFrequency(bin, sampleRate);
      const bandIdx = this._getBandForFreq(freq);
      const magSq = magnitudes[bin] * magnitudes[bin];
      // Positive-frequency bins mirror their negative-frequency conjugate; DC does not
      const weight = bin === 0 ? 1 : 2;
      bandPower[bandIdx] += weight * magSq * this.parsevalScale;
    }

    const bandRms = new Float32Array(this.bands.length);
    for (let i = 0; i < this.bands.length; i++) {
      bandRms[i] = Math.sqrt(bandPower[i]);
    }

    // 2. Compute capped compression gain per band
    const bandGainsDb = new Float32Array(this.bands.length);
    for (let i = 0; i < this.bands.length; i++) {
      if (!this.bands[i].enabled) continue;

      const envelope = this.bandEnvelopes[i].process(bandRms[i]);
      const envelopeDb = linearToDb(envelope);

      const rawGainDb = this.bandCompressors[i].computeGainDb(envelopeDb);
      bandGainsDb[i] = Math.max(this.maxBandReductionDb, Math.min(0, rawGainDb));
    }

    // 3. Resonance detection for dynamic EQ
    let resonance = null;
    if (this.dynamicEqEnabled) {
      resonance = this.resonanceDetector.analyze(magnitudes);
    }

    // 4. Combine band compression + resonance dynamic EQ per bin with hard reduction cap
    for (let bin = 0; bin < this.numBins; bin++) {
      const freq = this.processor.binToFrequency(bin, sampleRate);
      const bandIdx = this._getBandForFreq(freq);

      let gainDb = bandGainsDb[bandIdx];

      if (
        this.dynamicEqEnabled &&
        freq >= this.dynamicEqMinFreq &&
        freq <= this.dynamicEqMaxFreq &&
        resonance[bin] > 0
      ) {
        const dynEqCut = this.dynamicEqMaxCut * resonance[bin] * this.dynamicEqSensitivity;
        gainDb += dynEqCut;
      }

      if (this.aiArtifactMode && freq >= 5000 && freq <= 12000 && gainDb < 0) {
        gainDb += gainDb * this.aiArtifactWeight;
      }

      gainsDb[bin] = Math.max(this.maxTotalReductionDb, Math.min(0, gainDb));
    }

    // 5. Optional light 3-bin spectral smoothing to avoid sharp frequency discontinuities
    if (this.smoothBinGains) {
      for (let bin = 0; bin < this.numBins; bin++) {
        const prev = bin > 0 ? gainsDb[bin - 1] : gainsDb[bin];
        const curr = gainsDb[bin];
        const next = bin + 1 < this.numBins ? gainsDb[bin + 1] : gainsDb[bin];
        const smoothedDb = 0.2 * prev + 0.6 * curr + 0.2 * next;
        gains[bin] = dbToLinear(smoothedDb);
      }
    } else {
      for (let bin = 0; bin < this.numBins; bin++) {
        gains[bin] = dbToLinear(gainsDb[bin]);
      }
    }

    return gains;
  }

  /**
   * Process audio buffer (stereo-linked detection + exact Hann² overlap-add normalization)
   * @param {AudioBuffer} buffer - Input audio buffer
   * @param {Function} onProgress - Progress callback (0-1)
   * @returns {AudioBuffer} Processed audio buffer
   */
  process(buffer, onProgress = null) {
    const sampleRate = buffer.sampleRate;
    const totalChannels = buffer.numberOfChannels;
    const length = buffer.length;

    this._initBandProcessors(sampleRate);
    this._resetChannelState();

    const outputBuffer = new AudioBuffer({
      numberOfChannels: totalChannels,
      length,
      sampleRate
    });

    const inputs = [];
    const outputs = [];
    const channelSpectra = [];
    for (let ch = 0; ch < totalChannels; ch++) {
      inputs.push(buffer.getChannelData(ch));
      const out = outputBuffer.getChannelData(ch);
      out.fill(0);
      outputs.push(out);
      channelSpectra.push(new Float32Array(this.fftSize * 2));
    }

    const windowSum = new Float32Array(length);
    const block = new Float32Array(this.fftSize);
    const linkedMagnitudes = new Float32Array(this.numBins);
    const window = this.processor.window;

    // Step across the entire buffer (zero-padding final frame) so tail isn't dropped
    const numFrames = Math.max(1, Math.ceil(length / this.hopSize));

    for (let frame = 0; frame < numFrames; frame++) {
      const pos = frame * this.hopSize;
      linkedMagnitudes.fill(0);

      // 1. Forward FFT for each channel + stereo-linked peak magnitude per bin
      for (let ch = 0; ch < totalChannels; ch++) {
        const input = inputs[ch];
        const copyLen = Math.min(this.fftSize, length - pos);
        for (let i = 0; i < copyLen; i++) {
          block[i] = input[pos + i];
        }
        if (copyLen < this.fftSize) {
          block.fill(0, copyLen);
        }

        const spectrum = this.processor.forward(block);
        channelSpectra[ch].set(spectrum);

        for (let bin = 0; bin < this.numBins; bin++) {
          const re = spectrum[bin * 2];
          const im = spectrum[bin * 2 + 1];
          const mag = Math.sqrt(re * re + im * im);
          if (mag > linkedMagnitudes[bin]) {
            linkedMagnitudes[bin] = mag;
          }
        }
      }

      // 2. Compute shared gains across channels (preserves stereo image)
      const gains = this._computeBinGains(linkedMagnitudes, sampleRate);
      const nyquistGain = gains[this.numBins - 1];

      // 3. Apply shared gains and overlap-add back into each channel
      for (let ch = 0; ch < totalChannels; ch++) {
        const spectrum = channelSpectra[ch];
        const output = outputs[ch];

        for (let bin = 0; bin < this.numBins; bin++) {
          const gain = gains[bin];
          spectrum[bin * 2] *= gain;
          spectrum[bin * 2 + 1] *= gain;

          if (bin > 0) {
            const mirrorBin = this.fftSize - bin;
            spectrum[mirrorBin * 2] = spectrum[bin * 2];
            spectrum[mirrorBin * 2 + 1] = -spectrum[bin * 2 + 1];
          }
        }
        // Nyquist bin
        spectrum[this.numBins * 2] *= nyquistGain;
        spectrum[this.numBins * 2 + 1] *= nyquistGain;

        const processed = this.processor.inverse(spectrum);
        const end = Math.min(this.fftSize, length - pos);
        for (let i = 0; i < end; i++) {
          output[pos + i] += processed[i];
        }
      }

      // Track exact synthesis+analysis squared window weight at every sample
      const end = Math.min(this.fftSize, length - pos);
      for (let i = 0; i < end; i++) {
        windowSum[pos + i] += window[i] * window[i];
      }

      if (onProgress && frame % 100 === 0) {
        onProgress(frame / numFrames);
      }
    }

    // Exact per-sample window normalization + dry/wet mix (unity gain for identity)
    const dryMix = 1 - this.dryWetMix;
    const wetMix = this.dryWetMix;
    for (let ch = 0; ch < totalChannels; ch++) {
      const input = inputs[ch];
      const output = outputs[ch];
      for (let i = 0; i < length; i++) {
        const w = windowSum[i];
        const wet = w > 1e-6 ? output[i] / w : input[i];
        output[i] = wetMix < 1 ? input[i] * dryMix + wet * wetMix : wet;
      }
    }

    if (onProgress) onProgress(1);
    return outputBuffer;
  }

  /**
   * Reset per-channel processing state
   * @private
   */
  _resetChannelState() {
    for (const env of this.bandEnvelopes) {
      env.reset();
    }
    this.resonanceDetector.reset();
  }

  /**
   * Get current band configuration
   * @returns {Array} Band configurations
   */
  getBands() {
    return JSON.parse(JSON.stringify(this.bands));
  }

  /**
   * Update band settings
   * @param {number} bandIndex - Band index to update
   * @param {Object} settings - New settings
   */
  updateBand(bandIndex, settings) {
    if (bandIndex < 0 || bandIndex >= this.bands.length) {
      throw new Error(`Invalid band index: ${bandIndex}`);
    }

    Object.assign(this.bands[bandIndex], settings);

    // Update processors if initialized
    if (this.bandEnvelopes) {
      const band = this.bands[bandIndex];
      this.bandEnvelopes[bandIndex].setTimes(band.attackMs, band.releaseMs);
      this.bandCompressors[bandIndex].setParams(
        band.thresholdDb,
        band.ratio,
        band.kneeDb
      );
    }
  }

  /**
   * Create preset for gentle AI artifact reduction
   * @returns {HybridDynamicProcessor}
   */
  static createGentlePreset() {
    return new HybridDynamicProcessor({
      dynamicEqSensitivity: 0.3,
      dynamicEqMaxCut: -6,
      aiArtifactMode: true,
      bands: DEFAULT_BANDS.map(band => ({
        ...band,
        thresholdDb: band.thresholdDb + 6, // Higher thresholds
        ratio: Math.max(2, band.ratio - 1)  // Lower ratios
      }))
    });
  }

  /**
   * Create preset for aggressive AI artifact reduction
   * @returns {HybridDynamicProcessor}
   */
  static createAggressivePreset() {
    return new HybridDynamicProcessor({
      dynamicEqSensitivity: 0.8,
      dynamicEqMaxCut: -18,
      aiArtifactMode: true,
      bands: DEFAULT_BANDS.map(band => ({
        ...band,
        thresholdDb: band.thresholdDb - 6, // Lower thresholds
        ratio: band.ratio + 2               // Higher ratios
      }))
    });
  }

  /**
   * Create conservative preset for mastering (Conservative V2).
   * Targets persistent harsh resonances and upper-mid/high AI artefacts
   * without squashing bass, low-mids, cymbals, or brief transients.
   *
   * @param {number} [intensity=DEHARSH_DEFAULTS.INTENSITY] - User intensity 0..100 (default 35%)
   * @returns {HybridDynamicProcessor}
   */
  static createMasteringPreset(intensity = DEHARSH_DEFAULTS.INTENSITY) {
    const clampedIntensity = Number.isFinite(Number(intensity))
      ? Math.max(DEHARSH_DEFAULTS.MIN_INTENSITY, Math.min(DEHARSH_DEFAULTS.MAX_INTENSITY, Number(intensity)))
      : DEHARSH_DEFAULTS.INTENSITY;
    const t = clampedIntensity / 100;

    if (t <= 0) {
      return new HybridDynamicProcessor({
        dynamicEqEnabled: false,
        aiArtifactMode: false,
        dryWetMix: 1.0,
        maxBandReductionDb: 0,
        maxTotalReductionDb: 0,
        bands: DEFAULT_BANDS.map(band => ({ ...band, enabled: false }))
      });
    }

    const masteringBands = DEFAULT_BANDS.map(band => {
      if (band.name === 'presence') {
        return {
          ...band,
          attackMs: 24,                 // Let brief snare/vocal transients through
          releaseMs: 110,
          thresholdDb: -15 - 5 * t,     // -16.75 dBFS at 35%, -20 dBFS at 100%
          ratio: 1.3 + 0.9 * t,         // 1.62:1 at 35%, 2.2:1 at 100%
          kneeDb: 8,
          enabled: true
        };
      }
      if (band.name === 'brilliance') {
        return {
          ...band,
          attackMs: 22,                 // Preserve cymbal/hi-hat stick transient
          releaseMs: 100,
          thresholdDb: -17 - 5 * t,     // -18.75 dBFS at 35%, -22 dBFS at 100%
          ratio: 1.35 + 1.05 * t,       // 1.72:1 at 35%, 2.4:1 at 100%
          kneeDb: 8,
          enabled: true
        };
      }
      if (band.name === 'mid') {
        return {
          ...band,
          attackMs: 28,
          releaseMs: 120,
          thresholdDb: -13 - 4 * t,     // Only engages on very dense/harsh upper-mids
          ratio: 1.15 + 0.45 * t,       // 1.31:1 at 35%, 1.6:1 at 100%
          kneeDb: 10,
          enabled: true
        };
      }
      // Leave sub, bass, lowMid, and 12-20kHz air untouched to preserve tonal balance & low-end weight
      return {
        ...band,
        enabled: false
      };
    });

    return new HybridDynamicProcessor({
      dynamicEqEnabled: true,
      dynamicEqMinFreq: 2000,                  // Focus resonance taming on 2-12kHz harshness zone
      dynamicEqMaxFreq: 12000,
      dynamicEqSensitivity: 0.3 + 0.55 * t,    // ~0.49 at 35%, 0.85 at 100%
      dynamicEqMaxCut: -(1.5 + 3.5 * t),       // -2.73 dB max resonance cut at 35%, -5.0 dB at 100%
      aiArtifactMode: true,
      aiArtifactWeight: 0.15,                  // Gentle 15% weighting in 5-12kHz AI sizzle band
      maxBandReductionDb: -(1.2 + 2.8 * t),    // Hard band cap: -2.18 dB at 35%, -4.0 dB at 100%
      maxTotalReductionDb: -(2.0 + 4.0 * t),   // Hard total cap: -3.4 dB at 35%, -6.0 dB at 100%
      smoothBinGains: true,
      dryWetMix: 1.0,                          // Phase-coherent unity on untouched bins
      bands: masteringBands
    });
  }
}

/**
 * Convenience function for quick processing
 * @param {AudioBuffer} buffer - Input audio
 * @param {string} preset - 'gentle', 'aggressive', or 'mastering'
 * @param {Function} onProgress - Progress callback
 * @param {Object} [options] - Optional processor overrides (e.g. { intensity })
 * @returns {AudioBuffer} Processed audio
 */
export function processHybridDynamic(buffer, preset = 'gentle', onProgress = null, options = {}) {
  let processor;
  switch (preset) {
    case 'aggressive':
      processor = HybridDynamicProcessor.createAggressivePreset();
      break;
    case 'mastering':
      processor = HybridDynamicProcessor.createMasteringPreset(options?.intensity);
      break;
    case 'gentle':
    default:
      processor = HybridDynamicProcessor.createGentlePreset();
  }
  return processor.process(buffer, onProgress);
}

export { DEFAULT_BANDS, EnvelopeFollower, GainComputer, ResonanceDetector };
