/**
 * Controls Module
 * Manages all UI controls: sliders, toggles, faders, and settings state
 */

import { Fader } from '../components/Fader.js';
import { MASTERING_DEFAULTS } from '../lib/dsp/index.js';
import { eqPresets, outputPresets } from '../lib/presets/index.js';

// ============================================================================
// State
// ============================================================================

// EQ values (managed by faders) — defaults to Flat preset
export const eqValues = {
  low: MASTERING_DEFAULTS.eqLow,
  lowMid: MASTERING_DEFAULTS.eqLowMid,
  mid: MASTERING_DEFAULTS.eqMid,
  highMid: MASTERING_DEFAULTS.eqHighMid,
  high: MASTERING_DEFAULTS.eqHigh
};

// Input gain and ceiling values (managed by faders)
export let inputGainValue = MASTERING_DEFAULTS.inputGain;       // dB
export let ceilingValueDb = MASTERING_DEFAULTS.truePeakCeiling; // dB
export let targetLufsDb = MASTERING_DEFAULTS.targetLufs;        // Target LUFS for normalization

// Fader instances
const faders = {
  inputGain: null,
  ceiling: null,
  eqLow: null,
  eqLowMid: null,
  eqMid: null,
  eqHighMid: null,
  eqHigh: null,
};

// ============================================================================
// DOM Elements
// ============================================================================

const getEl = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

const normalizeLoudness = getEl('normalizeLoudness');
const truePeakLimit = getEl('truePeakLimit');
const cleanLowEnd = getEl('cleanLowEnd');
const glueCompression = getEl('glueCompression');
const deharsh = getEl('deharsh');
const deharshIntensitySlider = getEl('deharshIntensity');
const stereoWidthSlider = getEl('stereoWidth');
const centerBass = getEl('centerBass');
const cutMud = getEl('cutMud');
const addAir = getEl('addAir');
const tapeWarmth = getEl('tapeWarmth');
const addPunch = getEl('addPunch');
const sampleRate = getEl('sampleRate');
const bitDepth = getEl('bitDepth');
const ditherNoiseShaping = getEl('ditherNoiseShaping');
const targetLufsSlider = getEl('targetLufs');

// ============================================================================
// Settings Getters
// ============================================================================

/**
 * Get current settings from all UI controls
 * @returns {Object} Current settings object
 */
export function getCurrentSettings() {
  const normEl = getEl('normalizeLoudness') || normalizeLoudness;
  const tpEl = getEl('truePeakLimit') || truePeakLimit;
  const cleanEl = getEl('cleanLowEnd') || cleanLowEnd;
  const glueEl = getEl('glueCompression') || glueCompression;
  const deharshEl = getEl('deharsh') || deharsh;
  const deharshIntensityEl = getEl('deharshIntensity') || deharshIntensitySlider;
  const widthEl = getEl('stereoWidth') || stereoWidthSlider;
  const bassEl = getEl('centerBass') || centerBass;
  const mudEl = getEl('cutMud') || cutMud;
  const airEl = getEl('addAir') || addAir;
  const tapeEl = getEl('tapeWarmth') || tapeWarmth;
  const punchEl = getEl('addPunch') || addPunch;
  const lufsEl = getEl('targetLufs') || targetLufsSlider;

  const parsedLufs = lufsEl ? parseFloat(lufsEl.value) : NaN;
  const parsedWidth = widthEl ? parseInt(widthEl.value, 10) : NaN;
  const parsedDeharshIntensity = deharshIntensityEl ? parseInt(deharshIntensityEl.value, 10) : NaN;

  return {
    normalizeLoudness: normEl ? normEl.checked : MASTERING_DEFAULTS.normalizeLoudness,
    targetLufs: Number.isFinite(parsedLufs) ? parsedLufs : MASTERING_DEFAULTS.targetLufs,
    truePeakLimit: tpEl ? tpEl.checked : MASTERING_DEFAULTS.truePeakLimit,
    truePeakCeiling: ceilingValueDb,
    cleanLowEnd: cleanEl ? cleanEl.checked : MASTERING_DEFAULTS.cleanLowEnd,
    glueCompression: glueEl ? glueEl.checked : MASTERING_DEFAULTS.glueCompression,
    deharsh: deharshEl ? deharshEl.checked : MASTERING_DEFAULTS.deharsh,
    deharshIntensity: Number.isFinite(parsedDeharshIntensity)
      ? parsedDeharshIntensity
      : MASTERING_DEFAULTS.deharshIntensity,
    stereoWidth: Number.isFinite(parsedWidth) ? parsedWidth : MASTERING_DEFAULTS.stereoWidth,
    centerBass: bassEl ? bassEl.checked : MASTERING_DEFAULTS.centerBass,
    monoBassFreq: MASTERING_DEFAULTS.monoBassFreq,
    cutMud: mudEl ? mudEl.checked : MASTERING_DEFAULTS.cutMud,
    addAir: airEl ? airEl.checked : MASTERING_DEFAULTS.addAir,
    tapeWarmth: tapeEl ? tapeEl.checked : MASTERING_DEFAULTS.tapeWarmth,
    addPunch: punchEl ? punchEl.checked : MASTERING_DEFAULTS.addPunch,
    inputGain: inputGainValue,
    eqLow: eqValues.low,
    eqLowMid: eqValues.lowMid,
    eqMid: eqValues.mid,
    eqHighMid: eqValues.highMid,
    eqHigh: eqValues.high
  };
}

/**
 * Get export-specific settings (includes format options)
 * @returns {Object} Export settings object
 */
export function getExportSettings() {
  const base = getCurrentSettings();
  const rateEl = getEl('sampleRate') || sampleRate;
  const depthEl = getEl('bitDepth') || bitDepth;
  const ditherEl = getEl('ditherNoiseShaping') || ditherNoiseShaping;

  const parsedRate = rateEl ? parseInt(rateEl.value, 10) : NaN;
  const parsedDepth = depthEl ? parseInt(depthEl.value, 10) : NaN;
  const resolvedRate = Number.isFinite(parsedRate) ? parsedRate : MASTERING_DEFAULTS.sampleRate;
  const resolvedDepth = Number.isFinite(parsedDepth) ? parsedDepth : MASTERING_DEFAULTS.bitDepth;

  return {
    ...base,
    sampleRate: resolvedRate,
    bitDepth: resolvedDepth,
    ditherMode: resolvedDepth === 16
      ? (ditherEl?.checked ? 'noise-shaped' : 'tpdf')
      : 'none'
  };
}

/**
 * Restore all UI controls, faders, EQ preset, and output format to the canonical
 * Conservative V2 defaults (MASTERING_DEFAULTS).
 * Shared by batch mastering and any settings reset action.
 *
 * @param {Object} [options]
 * @param {boolean} [options.resetLevelMatch=false] - Also uncheck levelMatchBtn
 * @param {Function} [options.onSettingsApplied] - Optional callback after reset
 */
export function applyDefaultSettings(options = {}) {
  const { resetLevelMatch = false, onSettingsApplied = null } = options;

  const setCheck = (id, checked) => {
    const el = getEl(id);
    if (el && el.checked !== checked) {
      el.checked = checked;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  const setRange = (id, value, displayId = null, formatValue = null) => {
    const el = getEl(id);
    if (el) {
      const changed = String(el.value) !== String(value);
      el.value = String(value);
      if (displayId) {
        const displayEl = getEl(displayId);
        if (displayEl) {
          displayEl.textContent = formatValue ? formatValue(value) : String(value);
        }
      }
      if (changed) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  };

  // Faders & numeric state
  inputGainValue = MASTERING_DEFAULTS.inputGain;
  if (faders.inputGain) {
    faders.inputGain.setValue(MASTERING_DEFAULTS.inputGain, true);
  }

  ceilingValueDb = MASTERING_DEFAULTS.truePeakCeiling;
  if (faders.ceiling) {
    faders.ceiling.setValue(MASTERING_DEFAULTS.truePeakCeiling, true);
  }

  targetLufsDb = MASTERING_DEFAULTS.targetLufs;

  // Processing toggles & sliders
  setCheck('glueCompression', MASTERING_DEFAULTS.glueCompression);
  setCheck('deharsh', MASTERING_DEFAULTS.deharsh);
  setRange('deharshIntensity', MASTERING_DEFAULTS.deharshIntensity, 'deharshIntensityValue', (v) => `${v}%`);
  setCheck('cleanLowEnd', MASTERING_DEFAULTS.cleanLowEnd);
  setCheck('addPunch', MASTERING_DEFAULTS.addPunch);
  setRange('stereoWidth', MASTERING_DEFAULTS.stereoWidth, 'stereoWidthValue', (v) => `${v}%`);
  setCheck('centerBass', MASTERING_DEFAULTS.centerBass);
  setCheck('cutMud', MASTERING_DEFAULTS.cutMud);
  setCheck('addAir', MASTERING_DEFAULTS.addAir);
  setCheck('tapeWarmth', MASTERING_DEFAULTS.tapeWarmth);
  setCheck('normalizeLoudness', MASTERING_DEFAULTS.normalizeLoudness);
  setRange('targetLufs', MASTERING_DEFAULTS.targetLufs, 'targetLufsValue', (v) => `${v} LUFS`);
  setCheck('truePeakLimit', MASTERING_DEFAULTS.truePeakLimit);
  setCheck('ditherNoiseShaping', MASTERING_DEFAULTS.ditherNoiseShaping);

  if (resetLevelMatch) {
    setCheck('levelMatchBtn', false);
  }

  // Output format preset (Studio: 48kHz / 24-bit)
  const defaultOutputBtn = typeof document !== 'undefined'
    ? document.querySelector(`.output-preset-btn[data-preset="${MASTERING_DEFAULTS.outputPreset}"]`)
    : null;
  if (defaultOutputBtn) {
    defaultOutputBtn.click();
  } else {
    const rateEl = getEl('sampleRate') || sampleRate;
    const depthEl = getEl('bitDepth') || bitDepth;
    if (rateEl) {
      rateEl.value = String(MASTERING_DEFAULTS.sampleRate);
      rateEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (depthEl) {
      depthEl.value = String(MASTERING_DEFAULTS.bitDepth);
      depthEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
    updateOutputPresetButtons(outputPresets);
  }

  // EQ preset (Flat: 0 / 0 / 0 / 0 / 0)
  const defaultEqBtn = typeof document !== 'undefined'
    ? document.querySelector(`.preset-btn[data-preset="${MASTERING_DEFAULTS.eqPreset}"]`)
    : null;
  if (defaultEqBtn) {
    defaultEqBtn.click();
  } else {
    const preset = eqPresets[MASTERING_DEFAULTS.eqPreset] || eqPresets.flat;
    applyEQPreset(preset);
  }

  if (onSettingsApplied) onSettingsApplied(getCurrentSettings());
}

// ============================================================================
// Fader Initialization
// ============================================================================

/**
 * Initialize all faders
 * @param {Object} callbacks - Callback functions for fader changes
 * @param {Function} callbacks.onInputGainChange - Called when input gain changes
 * @param {Function} callbacks.onInputGainChangeEnd - Called when input gain interaction commits
 * @param {Function} callbacks.onCeilingChange - Called when ceiling changes
 * @param {Function} callbacks.onCeilingChangeEnd - Called when ceiling interaction commits
 * @param {Function} callbacks.onEQChange - Called when any EQ fader changes
 * @param {Function} callbacks.onEQChangeEnd - Called when any EQ interaction commits
 */
export function initFaders(callbacks = {}) {
  // Destroy old faders before creating new ones (prevents memory leaks on re-init)
  Object.keys(faders).forEach(key => {
    if (faders[key] && typeof faders[key].destroy === 'function') {
      faders[key].destroy();
    }
    faders[key] = null;
  });

  // Input Gain Fader
  faders.inputGain = new Fader('#inputGainFader', {
    min: -12,
    max: 12,
    value: MASTERING_DEFAULTS.inputGain,
    defaultValue: MASTERING_DEFAULTS.inputGain,
    step: 0.5,
    label: 'Input',
    unit: 'dB',
    orientation: 'vertical',
    height: 120,
    showScale: false,
    decimals: 1,
    onChange: (val) => {
      inputGainValue = val;
      if (callbacks.onInputGainChange) callbacks.onInputGainChange(val);
    },
    onChangeEnd: (val) => {
      if (callbacks.onInputGainChangeEnd) callbacks.onInputGainChangeEnd(val);
    }
  });

  // Ceiling Fader
  faders.ceiling = new Fader('#ceilingFader', {
    min: -6,
    max: 0,
    value: MASTERING_DEFAULTS.truePeakCeiling,
    defaultValue: MASTERING_DEFAULTS.truePeakCeiling,
    step: 0.5,
    label: 'Ceiling',
    unit: 'dB',
    orientation: 'vertical',
    height: 120,
    showScale: false,
    decimals: 1,
    onChange: (val) => {
      ceilingValueDb = val;
      if (callbacks.onCeilingChange) callbacks.onCeilingChange(val);
    },
    onChangeEnd: (val) => {
      if (callbacks.onCeilingChangeEnd) callbacks.onCeilingChangeEnd(val);
    }
  });

  // EQ Faders
  const eqConfig = [
    { key: 'eqLow', selector: '#eqLowFader', label: '80Hz', stateKey: 'low' },
    { key: 'eqLowMid', selector: '#eqLowMidFader', label: '250Hz', stateKey: 'lowMid' },
    { key: 'eqMid', selector: '#eqMidFader', label: '1kHz', stateKey: 'mid' },
    { key: 'eqHighMid', selector: '#eqHighMidFader', label: '4kHz', stateKey: 'highMid' },
    { key: 'eqHigh', selector: '#eqHighFader', label: '12kHz', stateKey: 'high' }
  ];

  eqConfig.forEach(({ key, selector, label, stateKey }) => {
    faders[key] = new Fader(selector, {
      min: -12,
      max: 12,
      value: eqValues[stateKey],
      defaultValue: 0,
      step: 0.5,
      label: label,
      unit: 'dB',
      orientation: 'vertical',
      height: 120,
      showScale: false,
      decimals: 1,
      onChange: (val) => {
        eqValues[stateKey] = val;
        clearActivePreset();
        if (callbacks.onEQChange) callbacks.onEQChange(eqValues);
      },
      onChangeEnd: () => {
        if (callbacks.onEQChangeEnd) callbacks.onEQChangeEnd(eqValues);
      }
    });
  });
}

/**
 * Clear active preset button highlight
 */
export function clearActivePreset() {
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
}

/**
 * Apply an EQ preset
 * @param {Object} preset - Preset values { low, lowMid, mid, highMid, high }
 * @param {Function} onEQChange - Callback when EQ changes
 */
export function applyEQPreset(preset, onEQChange) {
  // Update eqValues state
  eqValues.low = preset.low;
  eqValues.lowMid = preset.lowMid;
  eqValues.mid = preset.mid;
  eqValues.highMid = preset.highMid;
  eqValues.high = preset.high;

  // Update fader displays
  if (faders.eqLow) faders.eqLow.setValue(preset.low);
  if (faders.eqLowMid) faders.eqLowMid.setValue(preset.lowMid);
  if (faders.eqMid) faders.eqMid.setValue(preset.mid);
  if (faders.eqHighMid) faders.eqHighMid.setValue(preset.highMid);
  if (faders.eqHigh) faders.eqHigh.setValue(preset.high);

  if (onEQChange) onEQChange(eqValues);
}

/**
 * Set target LUFS value
 * @param {number} value - New target LUFS
 */
export function setTargetLufs(value) {
  targetLufsDb = value;
}

/**
 * Setup EQ preset buttons
 * @param {Object} presets - EQ presets object
 * @param {Function} onEQChange - Callback when EQ changes
 */
export function setupEQPresets(presets, onEQChange) {
  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = presets[btn.dataset.preset];
      if (preset) {
        applyEQPreset(preset, onEQChange);
        document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
      }
    });
  });
}

/**
 * Setup output format preset buttons
 * @param {Object} presets - Output presets object
 * @param {Function} onPresetApplied - Optional callback after applying a preset
 */
export function setupOutputPresets(presets, onPresetApplied = null) {
  document.querySelectorAll('.output-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = presets[btn.dataset.preset];
      if (preset) {
        sampleRate.value = preset.sampleRate;
        bitDepth.value = preset.bitDepth;
        document.querySelectorAll('.output-preset-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (onPresetApplied) onPresetApplied(preset);
      }
    });
  });
}

/**
 * Update output preset button states based on current selection
 * @param {Object} presets - Output presets object
 */
export function updateOutputPresetButtons(presets) {
  const currentRate = parseInt(sampleRate.value);
  const currentDepth = parseInt(bitDepth.value);

  document.querySelectorAll('.output-preset-btn').forEach(btn => {
    const preset = presets[btn.dataset.preset];
    const isMatch = preset && preset.sampleRate === currentRate && preset.bitDepth === currentDepth;
    btn.classList.toggle('active', isMatch);
  });
}

// ============================================================================
// Exports
// ============================================================================

export { faders };
