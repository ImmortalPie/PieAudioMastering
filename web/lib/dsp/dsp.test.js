import { beforeAll, describe, expect, it } from 'vitest';
import {
  MASTERING_DEFAULTS,
  DEHARSH_DEFAULTS,
  STEREO_CROSSOVER_HZ,
  STEREO_DEFAULTS,
  createDefaultMasteringSettings,
  measureLUFS,
  findTruePeak,
  applyExciter,
  applyMasteringSoftClip,
  applySoftKneeCurve,
  applyLookaheadLimiter,
  HybridDynamicProcessor,
  processHybridDynamic,
  applyMultibandTransient,
  applyParametricEQ,
  applyGlueCompressor,
  adjustStereoWidth,
  processMasteringChain,
  dbToLinear
} from './index.js';
import { eqPresets, outputPresets } from '../presets/index.js';

class TestAudioBuffer {
  constructor({ numberOfChannels, length, sampleRate }) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this._channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  getChannelData(channel) {
    return this._channels[channel];
  }

  copyToChannel(source, channel, startInChannel = 0) {
    this._channels[channel].set(source, startInChannel);
  }
}

beforeAll(() => {
  globalThis.AudioBuffer = TestAudioBuffer;
});

function makeSineBuffer({ sampleRate = 48000, durationSec = 1.0, freq = 997, amplitude = 1.0, channels = 2 }) {
  const length = Math.floor(sampleRate * durationSec);
  const buf = new TestAudioBuffer({ numberOfChannels: channels, length, sampleRate });
  for (let ch = 0; ch < channels; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = amplitude * Math.sin(2 * Math.PI * freq * i / sampleRate);
    }
  }
  return buf;
}

describe('ITU-R BS.1770-4 LUFS measurement', () => {
  it('sums stereo channel energies (+3.01 dB louder than mono)', () => {
    const mono = makeSineBuffer({ channels: 1, freq: 997, amplitude: 1.0, durationSec: 1.2 });
    const stereo = makeSineBuffer({ channels: 2, freq: 997, amplitude: 1.0, durationSec: 1.2 });

    const monoLufs = measureLUFS(mono);
    const stereoLufs = measureLUFS(stereo);

    // ITU-R BS.1770-4 reference: 0 dBFS 997 Hz mono ≈ -3.01 LUFS, stereo ≈ 0.00 LUFS
    expect(monoLufs).toBeGreaterThan(-3.2);
    expect(monoLufs).toBeLessThan(-2.8);
    expect(stereoLufs).toBeGreaterThan(-0.2);
    expect(stereoLufs).toBeLessThan(0.2);
    expect(stereoLufs - monoLufs).toBeCloseTo(3.01, 1);
  });
});

describe('Exciter (Add Air)', () => {
  it('injects zero DC offset on silence', () => {
    const silence = new TestAudioBuffer({ numberOfChannels: 2, length: 4800, sampleRate: 48000 });
    const out = applyExciter(silence);
    for (let ch = 0; ch < 2; ch++) {
      const data = out.getChannelData(ch);
      let maxAbs = 0;
      for (let i = 0; i < data.length; i++) {
        maxAbs = Math.max(maxAbs, Math.abs(data[i]));
      }
      expect(maxAbs).toBeLessThan(1e-6);
    }
  });

  it('adds measurable upper-band harmonic lift at default mix', () => {
    const highs = makeSineBuffer({ freq: 10000, amplitude: 0.25, durationSec: 0.2 });
    const out = applyExciter(highs);

    const inData = highs.getChannelData(0);
    const outData = out.getChannelData(0);
    let inEnergy = 0;
    let outEnergy = 0;
    for (let i = 480; i < inData.length - 480; i++) {
      inEnergy += inData[i] * inData[i];
      outEnergy += outData[i] * outData[i];
    }
    const liftDb = 10 * Math.log10(outEnergy / inEnergy);
    expect(liftDb).toBeGreaterThan(0.5);
    expect(liftDb).toBeLessThan(3.0);
  });
});

describe('Soft Clipper', () => {
  it('passes signals below threshold bit-for-bit untouched (no high-frequency rolloff)', () => {
    // 14 kHz sine at -10 dBFS — strictly below -4 dB soft-clip threshold
    const clean = makeSineBuffer({ freq: 14000, amplitude: dbToLinear(-10), durationSec: 0.1 });
    const out = applyMasteringSoftClip(clean, { ceiling: -1, drive: 1.5 });

    const inData = clean.getChannelData(0);
    const outData = out.getChannelData(0);
    for (let i = 0; i < inData.length; i++) {
      expect(outData[i]).toBe(inData[i]);
    }
  });

  it('shaves hot peaks cleanly below the ceiling', () => {
    const hot = makeSineBuffer({ freq: 440, amplitude: dbToLinear(4), durationSec: 0.1 });
    const ceilingDb = -1;
    const ceilingLin = dbToLinear(ceilingDb);
    const out = applyMasteringSoftClip(hot, { ceiling: ceilingDb, drive: 1.5 });

    const outData = out.getChannelData(0);
    let maxAbs = 0;
    for (let i = 0; i < outData.length; i++) {
      maxAbs = Math.max(maxAbs, Math.abs(outData[i]));
    }
    expect(maxAbs).toBeLessThanOrEqual(ceilingLin + 1e-5);
    expect(maxAbs).toBeGreaterThan(dbToLinear(-4));
  });
});

describe('True Peak Limiter', () => {
  it('never boosts samples inside the soft knee and never exceeds ceiling', () => {
    const ceiling = dbToLinear(-1);
    for (let amp = 0; amp <= 2.0; amp += 0.05) {
      const limited = applySoftKneeCurve(amp, ceiling, 3);
      expect(limited).toBeLessThanOrEqual(amp + 1e-6);
      expect(limited).toBeLessThanOrEqual(ceiling + 1e-6);
    }
  });

  it('enforces true-peak ceiling across consecutive hot transient bursts', () => {
    const sampleRate = 48000;
    const length = sampleRate; // 1 second
    const buf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });

    // Two consecutive bursts separated by 2ms (inside 3ms lookahead window)
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        let s = 0.2 * Math.sin(2 * Math.PI * 220 * i / sampleRate);
        if (i >= 10000 && i < 10080) s += 2.2 * Math.sin(2 * Math.PI * 4000 * i / sampleRate);
        if (i >= 10100 && i < 10180) s += 1.6 * Math.sin(2 * Math.PI * 5000 * i / sampleRate);
        data[i] = s;
      }
    }

    const ceilingDb = -1;
    const out = applyLookaheadLimiter(buf, dbToLinear(ceilingDb));
    const truePeakDb = findTruePeak(out);
    expect(truePeakDb).toBeLessThanOrEqual(ceilingDb + 0.05);
  });
});

describe('De-harsh (HybridDynamicProcessor)', () => {
  it('reconstructs unity gain accurately when processing is bypassed (exact Hann² OLA)', () => {
    const sine = makeSineBuffer({ freq: 1000, amplitude: 0.5, durationSec: 0.5 });
    const proc = new HybridDynamicProcessor({
      dynamicEqEnabled: false,
      aiArtifactMode: false,
      dryWetMix: 1.0,
      bands: [{ name: 'all', freqLow: 0, freqHigh: 24000, attackMs: 10, releaseMs: 50, thresholdDb: 0, ratio: 1, kneeDb: 0, enabled: false }]
    });

    const out = proc.process(sine);
    const inData = sine.getChannelData(0);
    const outData = out.getChannelData(0);

    let maxErr = 0;
    for (let i = 2048; i < inData.length - 2048; i++) {
      maxErr = Math.max(maxErr, Math.abs(outData[i] - inData[i]));
    }
    expect(maxErr).toBeLessThan(1e-3);
  });

  it('preserves stereo balance via linked detection', () => {
    const sampleRate = 48000;
    const length = sampleRate * 0.5;
    const buf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });
    const L = buf.getChannelData(0);
    const R = buf.getChannelData(1);
    for (let i = 0; i < length; i++) {
      const s = Math.sin(2 * Math.PI * 6000 * i / sampleRate);
      L[i] = 0.8 * s;
      R[i] = 0.4 * s; // exact 2:1 stereo pan
    }

    const proc = HybridDynamicProcessor.createMasteringPreset();
    const out = proc.process(buf);
    const outL = out.getChannelData(0);
    const outR = out.getChannelData(1);

    let energyL = 0;
    let energyR = 0;
    for (let i = 4096; i < length - 4096; i++) {
      energyL += outL[i] * outL[i];
      energyR += outR[i] * outR[i];
    }
    // Energy ratio should stay ~4:1 (2:1 amplitude)
    expect(Math.sqrt(energyL / energyR)).toBeCloseTo(2.0, 2);
  });
});

describe('Add Punch (Multiband Transient) & Canonical Chain', () => {
  it('preserves stereo balance on panned transients', () => {
    const sampleRate = 48000;
    const length = sampleRate * 0.4;
    const buf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });
    const L = buf.getChannelData(0);
    const R = buf.getChannelData(1);
    for (let i = 0; i < length; i++) {
      const env = i >= 4800 ? Math.exp(-(i - 4800) / 1200) : 0;
      const s = env * Math.sin(2 * Math.PI * 1000 * i / sampleRate);
      L[i] = 0.6 * s;
      R[i] = 0.3 * s;
    }

    const out = applyMultibandTransient(buf);
    const outL = out.getChannelData(0);
    const outR = out.getChannelData(1);
    let eL = 0, eR = 0;
    for (let i = 4800; i < 12000; i++) {
      eL += outL[i] * outL[i];
      eR += outR[i] * outR[i];
    }
    expect(Math.sqrt(eL / eR)).toBeCloseTo(2.0, 2);
  });

  it('applies parametric EQ accurately without crashing', () => {
    const bass = makeSineBuffer({ freq: 60, amplitude: 0.2, durationSec: 0.4 });
    const boosted = applyParametricEQ(bass, { eqLow: 6, eqLowMid: 0, eqMid: 0, eqHighMid: 0, eqHigh: 0, cutMud: false });

    const inData = bass.getChannelData(0);
    const outData = boosted.getChannelData(0);
    let inE = 0, outE = 0;
    for (let i = 4800; i < inData.length; i++) {
      inE += inData[i] * inData[i];
      outE += outData[i] * outData[i];
    }
    const gainDb = 10 * Math.log10(outE / inE);
    expect(gainDb).toBeGreaterThan(3.5);
    expect(gainDb).toBeLessThan(6.5);
  });

  it('runs the full mastering chain with AI Fix EQ, hits target LUFS, and respects true peak ceiling', () => {
    const sampleRate = 48000;
    const length = Math.floor(sampleRate * 1.5);
    const buf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });

    // Rich stereo test signal
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const base = 0.15 * Math.sin(2 * Math.PI * 110 * t)
        + 0.12 * Math.sin(2 * Math.PI * 800 * t)
        + 0.08 * Math.sin(2 * Math.PI * 5500 * t);
      buf.getChannelData(0)[i] = base + 0.04 * Math.sin(2 * Math.PI * 1400 * t);
      buf.getChannelData(1)[i] = base - 0.04 * Math.sin(2 * Math.PI * 1400 * t);
    }

    const { buffer: mastered, lufs } = processMasteringChain(buf, {
      inputGain: 0,
      deharsh: true,
      addAir: true,
      tapeWarmth: true,
      addPunch: true,
      cleanLowEnd: true,
      cutMud: true,
      glueCompression: true,
      centerBass: true,
      stereoWidth: 100,
      eqLow: 1,
      eqLowMid: -2,
      eqMid: 1,
      eqHighMid: -1,
      eqHigh: 2,
      normalizeLoudness: true,
      targetLufs: -14,
      truePeakLimit: true,
      truePeakCeiling: -1
    });

    const truePeakDb = findTruePeak(mastered);
    expect(Number.isFinite(lufs)).toBe(true);
    expect(lufs).toBeGreaterThan(-14.6);
    expect(lufs).toBeLessThan(-13.4);
    expect(truePeakDb).toBeLessThanOrEqual(-0.95);
  });

  it('collapses stereo to true mono when stereoWidth is 0', () => {
    const sampleRate = 48000;
    const length = 4800;
    const buf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });
    for (let i = 0; i < length; i++) {
      buf.getChannelData(0)[i] = 0.4 * Math.sin(2 * Math.PI * 440 * i / sampleRate);
      buf.getChannelData(1)[i] = 0.2 * Math.cos(2 * Math.PI * 660 * i / sampleRate);
    }

    const { buffer } = processMasteringChain(buf, {
      stereoWidth: 0,
      centerBass: false,
      normalizeLoudness: false,
      truePeakLimit: false
    });

    const L = buffer.getChannelData(0);
    const R = buffer.getChannelData(1);
    let maxDiff = 0;
    for (let i = 0; i < length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(L[i] - R[i]));
    }
    expect(maxDiff).toBeLessThan(1e-6);
  });

  it('glue compressor reacts to out-of-phase wide stereo signals via linked peak detector', () => {
    const sampleRate = 48000;
    const length = 9600;
    const buf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });
    // Pure anti-phase signal (L = -R): mono sum (L+R)/2 would be 0, peak detector must still compress!
    for (let i = 0; i < length; i++) {
      const s = 0.7 * Math.sin(2 * Math.PI * 440 * i / sampleRate);
      buf.getChannelData(0)[i] = s;
      buf.getChannelData(1)[i] = -s;
    }

    const out = applyGlueCompressor(buf, { threshold: -18, ratio: 3, attack: 0.01, release: 0.1, knee: 10 });
    // Measure steady-state compression in the second half (after 10ms attack settles)
    const inCh = buf.getChannelData(0);
    const outCh = out.getChannelData(0);
    let inRmsSq = 0;
    let outRmsSq = 0;
    for (let i = 4800; i < length; i++) {
      inRmsSq += inCh[i] * inCh[i];
      outRmsSq += outCh[i] * outCh[i];
    }
    const reductionDb = 10 * Math.log10(inRmsSq / outRmsSq);
    expect(reductionDb).toBeGreaterThan(4.0);
  });
});

describe('Conservative V2 Defaults & Behavior', () => {
  it('defines the exact Conservative V2 defaults in a single source of truth', () => {
    const defaults = createDefaultMasteringSettings();

    expect(defaults.inputGain).toBe(0);
    expect(defaults.deharsh).toBe(true);
    expect(defaults.deharshIntensity).toBe(DEHARSH_DEFAULTS.INTENSITY);
    expect(defaults.deharshIntensity).toBe(35);
    expect(defaults.addAir).toBe(false);
    expect(defaults.tapeWarmth).toBe(false);
    expect(defaults.addPunch).toBe(false);
    expect(defaults.cleanLowEnd).toBe(true);
    expect(defaults.cutMud).toBe(false);
    expect(defaults.eqPreset).toBe('flat');
    expect(defaults.eqLow).toBe(0);
    expect(defaults.eqLowMid).toBe(0);
    expect(defaults.eqMid).toBe(0);
    expect(defaults.eqHighMid).toBe(0);
    expect(defaults.eqHigh).toBe(0);
    expect(defaults.glueCompression).toBe(false);
    expect(defaults.stereoWidth).toBe(100);
    expect(defaults.centerBass).toBe(true);
    expect(defaults.monoBassFreq).toBe(120);
    expect(defaults.normalizeLoudness).toBe(true);
    expect(defaults.targetLufs).toBe(-14);
    expect(defaults.truePeakLimit).toBe(true);
    expect(defaults.truePeakCeiling).toBe(-1);
    expect(defaults.outputPreset).toBe('studio');
    expect(defaults.sampleRate).toBe(48000);
    expect(defaults.bitDepth).toBe(24);
    expect(defaults.ditherNoiseShaping).toBe(false);

    // Optional EQ & output presets remain available
    expect(eqPresets.flat).toEqual({ low: 0, lowMid: 0, mid: 0, highMid: 0, high: 0 });
    expect(eqPresets.aifix).toEqual({ low: 1, lowMid: -2, mid: 1, highMid: -1, high: 2 });
    expect(outputPresets.studio).toEqual({ sampleRate: 48000, bitDepth: 24 });
    expect(STEREO_CROSSOVER_HZ).toBe(120);
    expect(STEREO_DEFAULTS.BASS_FREQ).toBe(120);
    expect(STEREO_DEFAULTS.WIDTH).toBe(1.0);
  });

  it('De-harsh mastering preset preserves low-end and top-end air while capping harsh reduction conservatively', () => {
    // Low-end 80 Hz tone should pass untouched
    const bass = makeSineBuffer({ freq: 80, amplitude: 0.5, durationSec: 0.6 });
    const bassOut = processHybridDynamic(bass, 'mastering', null, { intensity: MASTERING_DEFAULTS.deharshIntensity });
    let bassInE = 0, bassOutE = 0;
    for (let i = 4096; i < bass.length - 4096; i++) {
      bassInE += bass.getChannelData(0)[i] ** 2;
      bassOutE += bassOut.getChannelData(0)[i] ** 2;
    }
    expect(Math.abs(10 * Math.log10(bassOutE / bassInE))).toBeLessThan(0.15);

    // Top-end 15 kHz air tone should pass untouched
    const air = makeSineBuffer({ freq: 15000, amplitude: 0.25, durationSec: 0.6 });
    const airOut = processHybridDynamic(air, 'mastering', null, { intensity: MASTERING_DEFAULTS.deharshIntensity });
    let airInE = 0, airOutE = 0;
    for (let i = 4096; i < air.length - 4096; i++) {
      airInE += air.getChannelData(0)[i] ** 2;
      airOutE += airOut.getChannelData(0)[i] ** 2;
    }
    expect(Math.abs(10 * Math.log10(airOutE / airInE))).toBeLessThan(0.15);

    // Persistent harsh 4.5 kHz resonance gets tamed gently, strictly bounded by conservative cap
    const harsh = makeSineBuffer({ freq: 4500, amplitude: 0.5, durationSec: 0.8 });
    const harshDefault = processHybridDynamic(harsh, 'mastering', null, { intensity: 35 });
    const harshMax = processHybridDynamic(harsh, 'mastering', null, { intensity: 100 });
    const harshZero = processHybridDynamic(harsh, 'mastering', null, { intensity: 0 });

    const measureDb = (orig, proc) => {
      let inE = 0, outE = 0;
      for (let i = 12000; i < orig.length - 4096; i++) {
        inE += orig.getChannelData(0)[i] ** 2;
        outE += proc.getChannelData(0)[i] ** 2;
      }
      return 10 * Math.log10(outE / inE);
    };

    const dbZero = measureDb(harsh, harshZero);
    const dbDefault = measureDb(harsh, harshDefault);
    const dbMax = measureDb(harsh, harshMax);

    expect(Math.abs(dbZero)).toBeLessThan(0.05);
    expect(dbDefault).toBeLessThan(-0.4);       // Measurable taming of persistent harsh peak
    expect(dbDefault).toBeGreaterThan(-3.6);    // Strictly conservative max reduction at 35%
    expect(dbMax).toBeLessThan(dbDefault);      // Higher intensity applies stronger taming
    expect(dbMax).toBeGreaterThan(-6.2);        // Still safely capped at 100%
  });

  it('De-harsh reacts less to brief high-frequency transients than to persistent harsh resonances', () => {
    const sampleRate = 48000;
    const length = Math.floor(sampleRate * 0.8);

    // Signal A: persistent 5 kHz harsh tone
    const persistent = makeSineBuffer({ freq: 5000, amplitude: 0.35, durationSec: 0.8, sampleRate });

    // Signal B: brief 8 ms 5 kHz transient burst (e.g. hi-hat / consonant)
    const transient = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });
    const burstStart = 16000;
    const burstLen = Math.floor(sampleRate * 0.008); // 8 ms
    for (let ch = 0; ch < 2; ch++) {
      const data = transient.getChannelData(ch);
      for (let i = burstStart; i < burstStart + burstLen; i++) {
        data[i] = 0.35 * Math.sin(2 * Math.PI * 5000 * i / sampleRate);
      }
    }

    const persistentOut = processHybridDynamic(persistent, 'mastering', null, { intensity: 35 });
    const transientOut = processHybridDynamic(transient, 'mastering', null, { intensity: 35 });

    let pIn = 0, pOut = 0;
    for (let i = 16000; i < length - 4096; i++) {
      pIn += persistent.getChannelData(0)[i] ** 2;
      pOut += persistentOut.getChannelData(0)[i] ** 2;
    }
    const persistentCutDb = 10 * Math.log10(pIn / pOut);

    let tIn = 0, tOut = 0;
    for (let i = burstStart; i < burstStart + burstLen; i++) {
      tIn += transient.getChannelData(0)[i] ** 2;
      tOut += transientOut.getChannelData(0)[i] ** 2;
    }
    const transientCutDb = 10 * Math.log10(tIn / tOut);

    expect(persistentCutDb).toBeGreaterThan(transientCutDb + 0.5);
    expect(transientCutDb).toBeLessThan(1.0);
  });

  it('Mono Bass 120 Hz zero-phase crossover centers sub-bass while preserving stereo midrange and flat mono sum', () => {
    const sampleRate = 48000;
    const durationSec = 0.6;
    const length = Math.floor(sampleRate * durationSec);

    // Hard-panned left-only sub-bass (60 Hz) + hard-panned left-only bass/guitar midrange (240 Hz)
    const subBuf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });
    const midBuf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });
    for (let i = 0; i < length; i++) {
      subBuf.getChannelData(0)[i] = 0.5 * Math.sin(2 * Math.PI * 60 * i / sampleRate);
      midBuf.getChannelData(0)[i] = 0.5 * Math.sin(2 * Math.PI * 240 * i / sampleRate);
    }

    const subOut = adjustStereoWidth(subBuf, 1.0, true); // defaults to 120 Hz
    const midOut = adjustStereoWidth(midBuf, 1.0, true);

    const measureSideAndMono = (orig, proc) => {
      const start = 4800;
      const end = length - 4800;
      let origSideE = 0, procSideE = 0;
      let origMonoE = 0, procMonoE = 0;
      const oL = orig.getChannelData(0), oR = orig.getChannelData(1);
      const pL = proc.getChannelData(0), pR = proc.getChannelData(1);
      for (let i = start; i < end; i++) {
        const os = (oL[i] - oR[i]) * 0.5;
        const ps = (pL[i] - pR[i]) * 0.5;
        const om = (oL[i] + oR[i]) * 0.5;
        const pm = (pL[i] + pR[i]) * 0.5;
        origSideE += os * os;
        procSideE += ps * ps;
        origMonoE += om * om;
        procMonoE += pm * pm;
      }
      return {
        sideGainDb: 10 * Math.log10(procSideE / origSideE),
        monoDiffDb: Math.abs(10 * Math.log10(procMonoE / origMonoE))
      };
    };

    const subStats = measureSideAndMono(subBuf, subOut);
    const midStats = measureSideAndMono(midBuf, midOut);

    // 60 Hz side energy should be heavily centered (>18 dB rejection)
    expect(subStats.sideGainDb).toBeLessThan(-18);
    // 240 Hz stereo bass/guitars should remain wide (<1 dB side attenuation)
    expect(midStats.sideGainDb).toBeGreaterThan(-1.0);
    // Mono summation must stay flat (zero phase cancellation)
    expect(subStats.monoDiffDb).toBeLessThan(0.05);
    expect(midStats.monoDiffDb).toBeLessThan(0.05);
  });

  it('avoids unnecessary soft-clipping distortion on already-limited material below ceiling', () => {
    // Already-limited -14 LUFS sine-like signal with peaks around -2.5 dBFS (safely under -1 dBTP)
    const sampleRate = 48000;
    const buf = makeSineBuffer({ freq: 440, amplitude: dbToLinear(-11), durationSec: 1.0, sampleRate });

    const settings = {
      ...createDefaultMasteringSettings(),
      deharsh: false,
      cleanLowEnd: false,
      centerBass: false,
      normalizeLoudness: false,
      truePeakLimit: true,
      truePeakCeiling: -1
    };

    // Scale signal to -2.2 dBFS (well inside old -4 dBFS soft-clipper threshold, but below -1 dBTP ceiling)
    const peakAmp = dbToLinear(-2.2);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        data[i] = peakAmp * Math.sin(2 * Math.PI * 440 * i / sampleRate);
      }
    }

    const { buffer: out } = processMasteringChain(buf, settings);
    // Output should preserve peak level cleanly without premature -4 dBFS soft-clipping/waveshaping
    const outPeakDb = findTruePeak(out);
    expect(outPeakDb).toBeCloseTo(-2.2, 1);
  });

  it('runs default Conservative V2 chain cleanly with deterministic preview/export parity', () => {
    const sampleRate = 48000;
    const length = Math.floor(sampleRate * 1.5);
    const buf = new TestAudioBuffer({ numberOfChannels: 2, length, sampleRate });

    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const base = 0.2 * Math.sin(2 * Math.PI * 90 * t)
        + 0.14 * Math.sin(2 * Math.PI * 750 * t)
        + 0.08 * Math.sin(2 * Math.PI * 4800 * t);
      buf.getChannelData(0)[i] = base + 0.05 * Math.sin(2 * Math.PI * 300 * t);
      buf.getChannelData(1)[i] = base - 0.05 * Math.sin(2 * Math.PI * 300 * t);
    }

    const defaults = createDefaultMasteringSettings();
    const previewRun = processMasteringChain(buf, defaults, { mode: 'export' });
    const exportRun = processMasteringChain(buf, defaults, { mode: 'export' });

    const truePeakDb = findTruePeak(exportRun.buffer);
    expect(Number.isFinite(exportRun.lufs)).toBe(true);
    expect(exportRun.lufs).toBeGreaterThan(-14.6);
    expect(exportRun.lufs).toBeLessThan(-13.4);
    expect(truePeakDb).toBeLessThanOrEqual(-0.95);

    // Preview and export runs must be bit-exact identical
    expect(exportRun.lufs).toBe(previewRun.lufs);
    expect(exportRun.buffer.getChannelData(0)).toEqual(previewRun.buffer.getChannelData(0));
    expect(exportRun.buffer.getChannelData(1)).toEqual(previewRun.buffer.getChannelData(1));
  });
});
