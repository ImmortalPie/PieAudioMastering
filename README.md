# PieAudioMastering

A standalone web app for mastering AI-generated music (Suno, Udio, etc.) or any other audio to streaming-ready quality.

**Upstream Source:** https://github.com/entrepeneur4lyf/Web-Audio-Mastering

| Start Screen | Active Mastering & Live Spectrogram |
| :---: | :---: |
| ![PieAudioMastering - Start Screen](docs/pie-start.png) | ![PieAudioMastering - Active Session](docs/pie-active.png) |

## Features

### Playback & Analysis
- **Run vs. Run & Export:** Click **Run** to process the mastering chain in memory without downloading so you can audition and A/B test first, or click **Run & Export** to process (reusing the cached master if settings haven't changed) and download the WAV.
- **Seamless A/B Switcher (Original / Mastered)** - Once you click **Run** (or **Run & Export**), switch back and forth between **A (Original)** and **B (Mastered)** at the exact same timestamp via sample-accurate dual lockstep playback with a 15 ms click-free crossfade (`A` = Original, `B` = Toggle A/B), plus optional **Level Match** for loudness-matched comparisons
- **Waveform + Scrub** - Click-to-seek waveform and scrubber for fast navigation
- **Spectrogram (Live)** - Real-time frequency heatmap (great for spotting harsh bands, resonances, and sub build-up while you tweak)
- **Full-chain Metering** - Real-time stereo peak metering (FX ON reflects the mastering chain, including the final limiter ceiling)
- **DC Offset Detection** - Detects and removes DC offset on load (badge shown when cleanup was applied)

### Loudness & Dynamics
- **Input Gain** - Adjust input level before processing (`-12 dB` to `+12 dB`, default `0 dB`)
- **Loudness Normalization** - ITU-R BS.1770-4 loudness normalization (default ON, `-14 LUFS`)
- **Soft Clipper (Pre-Limiter Overshoot Guard)** - Conservative overshoot guard that only engages when pre-limiter peaks exceed `ceiling + 1 dB`, avoiding unnecessary distortion on already-limited material
- **True Peak Limiting** - 4× oversampled lookahead limiter with narrow `0.5 dB` soft knee and adjustable ceiling (`-6 dB` to `0 dB`, default `-1 dBTP`)
- **Glue Compression** - Optional stereo-linked bus compression (default OFF)
- **De-harsh** - Conservative dynamic processor targeting persistent `2–12 kHz` harsh resonances and AI artefacts with Parseval-calibrated dBFS bands, hard reduction caps, stereo linking, and adjustable **De-harsh Amount** (`0–100%`, default ON at `35%`)

### EQ & Tonal
- **5-Band Parametric EQ** - Fine-tune frequencies (`80 Hz`, `250 Hz`, `1 kHz`, `4 kHz`, `12 kHz`)
- **EQ Presets** - **Flat** (default), Vocal Boost, Bass Boost, Bright, Warm, AI Fix (optional)
- **Cut Mud** - Optional `250 Hz` mud cut (default OFF)
- **Add Air** - Optional high-frequency harmonic exciter above `6 kHz` (default OFF)
- **Tape Warmth** - Optional 3-band analog saturation (default OFF)
- **Add Punch** - Optional multiband transient shaper (default OFF)

### Low End
- **Clean Low End** - Removes sub-bass rumble below `30 Hz` and fixes DC offset (default ON)

### Stereo
- **Stereo Width** - Adjustable stereo image (`0%` mono to `200%` extra wide, default `100%`) with real-time preview
- **Mono Bass** - Centers deep bass below `120 Hz` using a zero-phase 24 dB/oct Linkwitz-Riley crossover while keeping guitars and bass harmonics stereo (default ON)

### Output
- **Output Presets** - Quick-switch sample rate/bit depth (**Studio** `48 kHz / 24-bit` default, **Streaming** `44.1 kHz / 16-bit`)
- **High-Quality WAV Export** - Lossless output with all processing applied (master preview matches export)
- **Batch Folder Mastering** - Pick a local folder of audio files, optionally apply the shared Conservative V2 defaults (`Flat` EQ + `Studio` `48 kHz / 24-bit`), and export all mastered WAVs to a chosen output folder (or browser downloads)

See [DSP-SIGNAL-CHAIN.md](DSP-SIGNAL-CHAIN.md) for more details on the DSP signal chain.

## What Changed in This Fork

### New Features & Architecture
- **Run + Run & Export Workflow & Seamless A/B Switcher:** Added a dedicated **Run** button (processes the full chain without downloading so you can audition and A/B test before exporting), renamed **Export WAV** to **Run & Export** (reuses the cached master when settings match), and replaced the stop/restart FX toggle with a segmented **A (Original) / B (Mastered)** switcher backed by dual lockstep `AudioBufferSourceNode` playback + 15 ms click-free crossfade and instant cached-peak waveform switching.
- **Conservative V2 Mastering Defaults:** Switched to a transparent default chain tailored for already-loud AI-generated audio (Suno, modern metalcore) — **Flat** EQ, `120 Hz` zero-phase Mono Bass, gentle **De-harsh** (`35%` adjustable intensity), **Clean Low End**, `-14 LUFS` normalization, `-1 dBTP` true-peak limiting, and `Studio` (`48 kHz / 24-bit`) output, with optional enhancements (`Add Air`, `Tape Warmth`, `Add Punch`, `Cut Mud`, `Glue Compression`, `AI Fix` EQ) kept available when needed.
- **Standalone Web App:** Removed Electron desktop dependencies and build targets so the app runs purely as a lightweight static web app.
- **Batch Folder Mastering:** Added local folder batch processing ([web/ui/batch.js](web/ui/batch.js)) to master multiple audio files in one pass, sharing the single canonical default-settings reset (`Flat` EQ + `Studio` `48 kHz / 24-bit`) with single-track mastering and exporting to a chosen output folder or browser downloads.
- **Shared DSP Chain & Tests:** Extracted a single canonical DSP signal chain ([web/lib/dsp/chain.js](web/lib/dsp/chain.js)) and added Vitest DSP and defaults regression suites ([web/lib/dsp/dsp.test.js](web/lib/dsp/dsp.test.js), [web/ui/defaults.test.js](web/ui/defaults.test.js)).

### Fixes
- **De-harsh Calibration & Resonance Detection:** Fixed FFT band RMS calibration (Parseval-normalized to true dBFS), updated resonance detection to target persistent narrowband spectral peaks (`2–12 kHz`) instead of brief transients, disabled broadband cutting on sub/bass/low-mid/air, added hard reduction caps, and exposed `De-harsh Amount` (`0–100%`, default `35%`).
- **Zero-Phase 120 Hz Mono Bass & Limiter Transparency:** Replaced the `200 Hz` single-pass side HPF with a `120 Hz` zero-phase 24 dB/oct Linkwitz-Riley highpass, restricted the pre-limiter soft clipper to an overshoot guard (`> ceiling + 1 dB`), and tightened the limiter's soft knee to `0.5 dB` to avoid unnecessary waveshaping below ceiling.
- **Preview / Export Parity:** Unified the Web Worker and main-thread fallback onto [web/lib/dsp/chain.js](web/lib/dsp/chain.js) so preview, metering, and WAV export stay consistent.
- **Controls & Slider Parsing:** Fixed `targetLufs` to parse decimals (`parseFloat`) instead of integers, and fixed `stereoWidth` so `0%` (mono) is preserved instead of falling back to `100%` ([web/ui/controls.js](web/ui/controls.js)).
- **Spectrogram Performance:** Removed the redundant `spectrogramBuffer` allocation and scrolled `ImageData` directly in [web/ui/spectrogram.js](web/ui/spectrogram.js).
- **PieAudioMastering Rebrand & UI Layout:** Rebranded to **PieAudioMastering** with a custom lavender SVG logo and favicon, replaced emoji icons with SVGs, aligned toggles/selects next to labels, and updated the layout to a 2×2 settings card grid with a 2-column Loudness card and full-width EQ panel.
- **DSP Cleanup:** Removed the unused `Auto Level` toggle and legacy DSP modules (`dynamic-leveler.js`, `multiband.js`, `saturation.js`, `transient.js`), and centralized all defaults in [web/lib/dsp/constants.js](web/lib/dsp/constants.js).
- **Static Hosting Build:** Updated [vite.config.js](vite.config.js) to use relative asset paths (`./`) for any static host or subpath and keep the Vite cache in root `node_modules/.vite`.

## Usage

1. Drag & drop an audio file (MP3, WAV, FLAC, AAC, M4A)
2. Adjust mastering settings and EQ as needed (Conservative V2 defaults are pre-selected)
3. Click **Run** to process the mastering chain without downloading
4. Play and use the seamless **A (Original) / B (Mastered)** switcher (`A` / `B` keys) to compare at the exact same timestamp
5. Click **Run & Export** to download the mastered WAV (reuses the already-rendered master if settings haven't changed)

## Building from Source

```bash
# Install dependencies
npm install

# Run in development
npm run dev

# Build static web output (dist/)
npm run build

# Build standalone single-file Windows desktop executable (dist-desktop/PieAudioMastering.exe)
npm run build:exe

# Preview the production build locally
npm run preview

# Run DSP unit tests
npm test
```

## Windows Desktop App (Single-File `.exe`)

You can download the pre-built single-file `PieAudioMastering.exe` from the [GitHub Releases](https://github.com/ImmortalPie/PieAudioMastering/releases) page, or build it locally on Windows with `npm run build:exe` (uses Windows' built-in `.NET Framework` compiler — no extra toolchains required).

- **Zero dependencies:** Embeds the built static web app inside a single ~200–500 KB `.exe`, serves it locally in memory on `127.0.0.1`, and opens a clean frameless app window using Microsoft Edge (or Chrome/Brave).
- **Full feature parity:** Audio decoding (MP3, WAV, FLAC, AAC, M4A, MP4), Web Workers, live spectrogram, and **Batch Folder** output folder picking all work offline.
- **Note on SmartScreen:** Because the executable is unsigned, Windows may display a SmartScreen prompt on first launch (*More info → Run anyway*).
## Tech Stack

- Vite 7 (build system)
- Web Audio API (preview and export processing)
- Pure JavaScript LUFS measurement (ITU-R BS.1770-4)
- WaveSurfer.js (waveform visualization)
- Vitest (unit testing)

## License

ISC

---

## Acknowledgements

This project is based on [Web-Audio-Mastering](https://github.com/entrepeneur4lyf/Web-Audio-Mastering) (and originally [Suno-Song-Remaster](https://github.com/SUP3RMASS1VE/Suno-Song-Remaster) by SUP3RMASS1VE), licensed under the ISC License.

```
ISC License

Copyright (c) SUP3RMASS1VE

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.
```

---

*Note: Built with AI assistance.*
