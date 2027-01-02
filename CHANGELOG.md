# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.0] - 2027-01-02

### Added
- **Standalone Windows Desktop `.exe` (`PieAudioMastering.exe`):** Added a zero-dependency, single-file Windows desktop packaging pipeline (`desktop/Launcher.cs`, `desktop/build-exe.ps1`, and `npm run build:exe`). Embeds the static `dist/` bundle and generated multi-resolution icon into a ~134 KB `.exe` that serves the app in-memory on `127.0.0.1`, launches a clean extension-free frameless app window in Edge/Chrome/Brave, focuses the existing window on duplicate launch, and exits cleanly when the window is closed.

## [1.4.2] - 2027-01-02

### Added
- **Dedicated Run button:** Added a **Run** button in the header that processes the full mastering chain in memory without downloading a WAV, unlocking the seamless **A (Original) / B (Mastered)** switcher so you can audition and compare before exporting.

### Changed
- **Renamed Export WAV to Run & Export:** Clicking **Run & Export** reuses the cached master immediately if settings match the last **Run**, or runs the chain and exports the mastered WAV in one step.
- **Explicit on-demand processing:** Loading a track unlocks Original playback, **Run**, and **Run & Export** immediately; changing settings highlights **Run** instead of silently re-rendering in the background on every toggle.
- Updated README screenshots (`docs/pie-start.png` and `docs/pie-active.png`) to reflect Conservative V2 defaults, **De-harsh Amount**, **Run** / **Run & Export**, and the seamless **A Original | B Mastered** switcher.

## [1.4.1] - 2027-01-02

### Added
- **Seamless A/B Switcher (Original / Mastered):** Added a dedicated segmented **A Original | B Mastered** switcher in the transport bar that unlocks once the mastering chain finishes rendering. Both Original and Mastered audio run in sample-accurate lockstep with a 15 ms click-free crossfade so switching back and forth happens at the exact same timestamp without playback restarts, dropouts, or clicks (shortcuts: `A` = Original, `B` = Toggle A/B).

### Changed
- **Instant A/B Waveform Switching:** Pre-extracted true unnormalized waveform peaks in `waveform.js` so switching between Original and Mastered updates the waveform display immediately without re-encoding or re-decoding audio.

## [1.4.0] - 2027-01-02

### Changed
- **Conservative V2 default mastering settings:** Switched initial defaults to `Flat` EQ (`AI Fix` kept as an optional preset), `De-harsh` ON at subtle `35%` intensity, `Clean Low End` ON, `Mono Bass` ON at `120 Hz`, `Stereo Width` `100%`, `-14 LUFS` normalization, `-1 dBTP` true-peak limiting, and `Studio` (`48 kHz / 24-bit`) output. Optional enhancers (`Add Air`, `Tape Warmth`, `Add Punch`, `Cut Mud`, `Glue Compression`) now default to OFF.
- **De-harsh processor improvements:** Calibrated STFT band RMS to true dBFS (Parseval normalization), replaced temporal spike detection with spectral-prominence + temporal-persistence resonance detection (`2–12 kHz`), left sub/bass/low-mid/air bands untouched in mastering mode, added slower transient-friendly attacks and hard reduction caps, and exposed an adjustable **De-harsh Amount** (`0–100%`) slider.
- **Mono Bass crossover:** Lowered default crossover from `200 Hz` to `120 Hz` and upgraded Side filtering to a zero-phase 24 dB/oct Linkwitz-Riley highpass to avoid Mid/Side phase shifts.
- **Soft clipper & limiter interaction:** Restricted the pre-limiter soft clipper to an overshoot guard (`> ceiling + 1 dB`) and narrowed the limiter's soft knee to `0.5 dB` to prevent unnecessary waveshaping on already-limited material below ceiling.
- **Unified defaults across single-track, preview, export, and batch mastering:** Centralized all defaults in `MASTERING_DEFAULTS` and routed batch/reset actions through a single `applyDefaultSettings()` helper.

### Added
- User-adjustable **De-harsh Amount** slider (`0–100%`, default `35%`) in Quick Fix.
- Regression tests covering Conservative V2 defaults, De-harsh behavior/caps, `120 Hz` zero-phase Mono Bass, limiter transparency, preview/export parity, and UI/batch default consistency.

## [1.3.4] - 2026-01-21

### Fixed
- FX bypass could freeze the meter/scrubber after toggling while playing.
- Export progress could appear stuck during WAV writing; progress now updates smoothly through the encode stage.
- Browser warning spam from invalid compressor ratio values (clamped by Chromium).

### Changed
- Master preview (FX ON) uses a cached full-chain render for export parity; meters reflect the final limiter when enabled.
- GitHub Pages deployment builds and publishes `dist/` (bundled deps) instead of serving the raw `web/` folder.
- Repo structure cleanup: removed unused legacy `src/` and duplicate root assets in favor of `web/` as the single source of truth.

---

*Note: Built with AI assistance.*

