import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MASTERING_DEFAULTS } from '../lib/dsp/index.js';
import { eqValues, getCurrentSettings, getExportSettings, applyDefaultSettings, setTargetLufs } from './controls.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(__dirname, '..');

describe('UI & Batch Default Settings Consistency (Conservative V2)', () => {
  const html = readFileSync(resolve(webDir, 'index.html'), 'utf8');
  const batchSource = readFileSync(resolve(webDir, 'ui/batch.js'), 'utf8');

  it('controls.js initializes state and fallback settings from MASTERING_DEFAULTS', () => {
    expect(eqValues).toEqual({ low: 0, lowMid: 0, mid: 0, highMid: 0, high: 0 });

    const current = getCurrentSettings();
    expect(current.inputGain).toBe(0);
    expect(current.deharsh).toBe(true);
    expect(current.deharshIntensity).toBe(35);
    expect(current.addAir).toBe(false);
    expect(current.tapeWarmth).toBe(false);
    expect(current.addPunch).toBe(false);
    expect(current.cleanLowEnd).toBe(true);
    expect(current.cutMud).toBe(false);
    expect(current.glueCompression).toBe(false);
    expect(current.stereoWidth).toBe(100);
    expect(current.centerBass).toBe(true);
    expect(current.monoBassFreq).toBe(120);
    expect(current.normalizeLoudness).toBe(true);
    expect(current.targetLufs).toBe(-14);
    expect(current.truePeakLimit).toBe(true);
    expect(current.truePeakCeiling).toBe(-1);
    expect(current.eqLow).toBe(0);
    expect(current.eqLowMid).toBe(0);
    expect(current.eqMid).toBe(0);
    expect(current.eqHighMid).toBe(0);
    expect(current.eqHigh).toBe(0);

    const exportSettings = getExportSettings();
    expect(exportSettings.sampleRate).toBe(48000);
    expect(exportSettings.bitDepth).toBe(24);
    expect(exportSettings.ditherMode).toBe('none');
  });

  it('index.html initial DOM attributes match MASTERING_DEFAULTS', () => {
    // Enabled by default
    expect(html).toMatch(/id="deharsh"\s+checked/);
    expect(html).toMatch(/id="deharshIntensity"[^>]*value="35"/);
    expect(html).toMatch(/id="cleanLowEnd"\s+checked/);
    expect(html).toMatch(/id="centerBass"\s+checked/);
    expect(html).toMatch(/id="normalizeLoudness"\s+checked/);
    expect(html).toMatch(/id="targetLufs"[^>]*value="-14"/);
    expect(html).toMatch(/id="truePeakLimit"\s+checked/);
    expect(html).toMatch(/id="stereoWidth"[^>]*value="100"/);

    // Disabled by default (optional enhancements)
    expect(html).toMatch(/id="glueCompression">/);
    expect(html).toMatch(/id="addPunch">/);
    expect(html).toMatch(/id="cutMud">/);
    expect(html).toMatch(/id="addAir">/);
    expect(html).toMatch(/id="tapeWarmth">/);
    expect(html).toMatch(/id="ditherNoiseShaping">/);

    // Flat EQ is active by default; AI Fix remains available but inactive
    expect(html).toMatch(/class="preset-btn active"[^>]*data-preset="flat"/);
    expect(html).toMatch(/class="preset-btn"[^>]*data-preset="aifix"/);
    expect(html).not.toMatch(/class="preset-btn active"[^>]*data-preset="aifix"/);

    // Studio 48 kHz / 24-bit is active by default
    expect(html).toMatch(/class="output-preset-btn active"[^>]*data-preset="studio"/);
    expect(html).toMatch(/value="48000"\s+selected/);
    expect(html).toMatch(/value="24"\s+selected/);

    // Mono Bass tooltip references 120Hz (not 200Hz)
    expect(html).toContain('120Hz');
    expect(html).not.toContain('200Hz');

    // Seamless A/B switcher (Original vs Mastered) and Run / Run & Export buttons
    expect(html).toMatch(/id="runBtn"[^>]*disabled/);
    expect(html).toMatch(/id="processBtn"[^>]*disabled/);
    expect(html).toContain('<span>Run</span>');
    expect(html).toContain('<span>Run &amp; Export</span>');
    expect(html).toMatch(/id="abSwitcher"/);
    expect(html).toMatch(/id="abOriginalBtn"[^>]*data-ab="original"[^>]*disabled/);
    expect(html).toMatch(/id="abMasteredBtn"[^>]*class="ab-btn active"[^>]*data-ab="mastered"[^>]*disabled/);
  });

  it('batch.js delegates to shared applyDefaultSettings instead of conflicting hard-coded defaults', () => {
    expect(batchSource).toContain("import { applyDefaultSettings } from './controls.js'");
    expect(batchSource).toContain('applyDefaultSettings({ resetLevelMatch: true })');
    expect(batchSource).toContain('Flat EQ + Studio 48kHz/24-bit');
    expect(batchSource).not.toContain('data-preset="aifix"');
    expect(batchSource).not.toContain("setCheck('addAir', true)");
    expect(batchSource).not.toContain("setCheck('tapeWarmth', true)");
    expect(batchSource).not.toContain("setCheck('addPunch', true)");
    expect(MASTERING_DEFAULTS.eqPreset).toBe('flat');
  });

  it('applyDefaultSettings restores all controls, sliders, presets, and format options to Conservative V2 defaults', () => {
    const makeControl = (props) => ({
      ...props,
      events: [],
      classList: {
        _set: new Set(props.classes || []),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        toggle(c, force) {
          if (force) this._set.add(c);
          else this._set.delete(c);
        },
        contains(c) { return this._set.has(c); }
      },
      dispatchEvent(ev) { this.events.push(ev.type); }
    });

    const elements = {
      glueCompression: makeControl({ checked: true }),
      deharsh: makeControl({ checked: false }),
      deharshIntensity: makeControl({ value: '90' }),
      deharshIntensityValue: makeControl({ textContent: '90%' }),
      cleanLowEnd: makeControl({ checked: false }),
      addPunch: makeControl({ checked: true }),
      stereoWidth: makeControl({ value: '150' }),
      stereoWidthValue: makeControl({ textContent: '150%' }),
      centerBass: makeControl({ checked: false }),
      cutMud: makeControl({ checked: true }),
      addAir: makeControl({ checked: true }),
      tapeWarmth: makeControl({ checked: true }),
      normalizeLoudness: makeControl({ checked: false }),
      targetLufs: makeControl({ value: '-9' }),
      targetLufsValue: makeControl({ textContent: '-9 LUFS' }),
      truePeakLimit: makeControl({ checked: false }),
      ditherNoiseShaping: makeControl({ checked: true }),
      levelMatchBtn: makeControl({ checked: true }),
      sampleRate: makeControl({ value: '44100' }),
      bitDepth: makeControl({ value: '16' })
    };

    let clickedOutputPreset = null;
    let clickedEqPreset = null;

    const outputStudioBtn = makeControl({
      dataset: { preset: 'studio' },
      click() {
        clickedOutputPreset = 'studio';
        elements.sampleRate.value = '48000';
        elements.bitDepth.value = '24';
      }
    });
    const eqFlatBtn = makeControl({
      dataset: { preset: 'flat' },
      click() {
        clickedEqPreset = 'flat';
        eqValues.low = 0;
        eqValues.lowMid = 0;
        eqValues.mid = 0;
        eqValues.highMid = 0;
        eqValues.high = 0;
      }
    });

    // Mutate state away from defaults
    eqValues.low = 3;
    eqValues.lowMid = -2;
    eqValues.mid = 1;
    eqValues.highMid = -1;
    eqValues.high = 4;
    setTargetLufs(-9);

    const prevDocument = globalThis.document;
    globalThis.document = {
      getElementById: (id) => elements[id] || null,
      querySelector: (sel) => {
        if (sel === '.output-preset-btn[data-preset="studio"]') return outputStudioBtn;
        if (sel === '.preset-btn[data-preset="flat"]') return eqFlatBtn;
        return null;
      },
      querySelectorAll: () => []
    };

    try {
      applyDefaultSettings({ resetLevelMatch: true });

      expect(clickedOutputPreset).toBe('studio');
      expect(clickedEqPreset).toBe('flat');
      expect(elements.levelMatchBtn.checked).toBe(false);
      expect(elements.deharshIntensityValue.textContent).toBe('35%');
      expect(elements.stereoWidthValue.textContent).toBe('100%');
      expect(elements.targetLufsValue.textContent).toBe('-14 LUFS');

      const restored = getExportSettings();
      expect(restored.inputGain).toBe(0);
      expect(restored.deharsh).toBe(true);
      expect(restored.deharshIntensity).toBe(35);
      expect(restored.addAir).toBe(false);
      expect(restored.tapeWarmth).toBe(false);
      expect(restored.addPunch).toBe(false);
      expect(restored.cleanLowEnd).toBe(true);
      expect(restored.cutMud).toBe(false);
      expect(restored.glueCompression).toBe(false);
      expect(restored.stereoWidth).toBe(100);
      expect(restored.centerBass).toBe(true);
      expect(restored.monoBassFreq).toBe(120);
      expect(restored.normalizeLoudness).toBe(true);
      expect(restored.targetLufs).toBe(-14);
      expect(restored.truePeakLimit).toBe(true);
      expect(restored.truePeakCeiling).toBe(-1);
      expect(restored.eqLow).toBe(0);
      expect(restored.eqLowMid).toBe(0);
      expect(restored.eqMid).toBe(0);
      expect(restored.eqHighMid).toBe(0);
      expect(restored.eqHigh).toBe(0);
      expect(restored.sampleRate).toBe(48000);
      expect(restored.bitDepth).toBe(24);
      expect(restored.ditherMode).toBe('none');
    } finally {
      globalThis.document = prevDocument;
    }
  });
});
