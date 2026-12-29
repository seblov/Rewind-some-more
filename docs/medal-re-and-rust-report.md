# Medal Reverse Engineering & Rewind Rust Rewrite Report

**Date:** 2026-12-29  
**Targets analyzed:**
- `F:\Development\Rewind\Medal\` — Medal Desktop `production@2652.761.1` (`app.asar`, `recorder-2651.4580.1`, `HookDLL`, `remote-config.json`)
- `F:\Development\Rewind\` — Rewind v1.9.0 (`src/main`, `src/renderer`, `src/shared`, `src/preload`, `docs/perf-testing.md`)

For the tickable, grouped feature list, see [medal-feature-checklist.md](medal-feature-checklist.md).

---

## Part 1: Medal Architecture Summary (REA Findings)

Medal is a **three-layer desktop stack** (heavier at idle than Rewind, though purpose-built in its capture pipeline):

1. **Electron Shell (`current/resources/app.asar`, 878 files / 61 MB unpacked)**
   - `main.min.js` (4.47 MB) + `renderer.min.js` (4.88 MB) + ~250 lazy ES chunks + `better_sqlite3` (JSONB KV + clip DB in worker thread) + Velopack updater + Sentry/Amplitude/LaunchDarkly telemetry + ad webviews (`persist:ads`).
   - **Video Editor (`renderer-VideoEditor.2.js` + `renderer-rendley-video-editor_99.entry.js`)**: Wraps **Rendley SDK v1.16.6** (PixiJS/WebGL stage + WebCodecs `VideoEncoder`/`VideoDecoder` + FFmpeg WASM + WebAudio). Rendering is 100% client-side; asset catalogs (VFX shaders, LUTs, transitions, Lottie titles, Epidemic Sound, SoundboardGuys, Klipy GIFs) and STT (`/transcribe`) are cloud-fetched.
   - **In-Game Overlay**: Two implementations — a legacy Electron windowed overlay (`overlay.min.js`) and a newer **native Rust + Win32 + `tiny-skia` binary** (`app.asar.unpacked/lib/medal-overlay.exe`, 6.4 MB) that avoids spinning up an extra Chromium renderer for in-game HUD toasts.

2. **.NET + Native C++ Recorder (`recorder-2651.4580.1/`)**
   - `MedalEncoder.exe` + `Recorder.Shared.dll` (6.9 MB, .NET 4.6.2, 3,129 types, 17,990 methods) communicating with Electron via **StreamJsonRpc over `ws://127.0.0.1:<port>`**, driven by an Appccelerate state machine (`SelectTarget → AttemptRecording → Recording`).
   - **`scope.dll` (10.9 MB native C++, 198 exports) + `ScopeSharp.dll`**: Fixed-function capture/encode/mux pipeline (`vcap → vstab → vpro → venc → vptee` and `acap → astab → apro → aenc → aptee`). Calls NVENC, AMF, Intel oneVPL/QSV, and MediaFoundation directly; uses FFmpeg 7 `avfilter` (`arnndn`) with 4 shipped RNNoise `.rnnn` models for mic denoising; supports both in-memory and **disk-spilled** clip ring buffers (`scope_io_vid_disk_buffer`) and MAD-based static/stuck-frame detection.
   - **Capture Hooks (`Host/` & `HookDLL/`)**: `inject-helper32/64-v2.exe` + `medal-hook32/64-v2.dll` (D3D10/11/12, OpenGL via `WGL_NV_DX_interop`, Vulkan implicit layer `VK_LAYER_MEDAL_CAPTURE_V2`), plus WinRT WGC / DXGI DDA / BitBlt / NvFBC fallbacks.
   - **Game Detection & Auto-Clipping**: SQLCipher DB `MedalGameInfo.db` (159,744 games, 157,679 Steam App IDs, 232 auto-clip events) + `events.json` (39 games, 240 events) + per-game integrations: Valve GSI (CS2/Dota 2), Steam hooks (`medal-steam-hooks64.dll`) & `MedalSteamUtils.exe`, BakkesMod plugin (Rocket League), BepInEx Harmony plugin (REPO), `GameEventParser.exe` (Fortnite `.replay`), Riot local APIs (LoL/Valorant), SDL3 controller tracking, OpenVR/OpenXR.
   - **Voice Clipping**: `libvosk.dll` (26 MB) + `Vosk.dll` offline Kaldi/Vosk speech recognizer (~250 MB RAM when active), with Windows Speech fallback.
   - **Performance Telemetry**: `PerfAnalyzer.dll` (native C++ PresentMon ETW consumer) + `GPUSchedulingUtility` (WDDM GPU priority & HAGS detection).

### What Rewind Already Does Better Than Medal
- **Zero telemetry / zero ads / zero account wall / zero cloud lock-in** (strict offline CSP `connect-src 'none'`).
- **Built-in Screenshot Editor** (crop + brightness/contrast/saturation — Medal has none).
- **Discord 50 MB Auto-Compression Preset & Copy Video File to Clipboard** (Medal has neither — it forces cloud upload + link sharing).
- **Smaller, simpler footprint**: 107 MB installer, 5 processes, no .NET runtime, no 26 MB Vosk DLL, no ad webviews, no background ETW/Honeycomb telemetry.

---

## Part 2: Rust Rewrite Viability (`rust-anything` + Performance Audit)

### Verdict: **Do NOT rewrite the whole app in Rust.**
Optimize Electron first (**Option A**); optionally consolidate Windows native glue into a single `napi-rs` Rust crate (**Option B**). A full Rust/Tauri rewrite (**Option C**) does **not** solve Rewind's actual resource bottlenecks and introduces months of high-risk engine work.

### 1. `rust-anything` Whole-App Analysis Findings
Running `rust-anything analyze (whole_app: true)` on `F:\Development\Rewind\src\**` (47 source files, 19,385 LOC, 8 units):

| Unit | LOC | Wave | Readiness | Status | Recommended Bridge | Key Findings |
|---|---:|---:|---:|---|---|---|
| `src/shared/` | 754 | 0 | 29 | **caution** | `napi-rs` | 7 string-offset, 7 date-parsing, 3 regex; 2/21 exports non-bridgeable |
| `src/main/` + `src/main/linux/` | 11,433 | 1 | 0 | **blocked** | `napi-rs` | Tangled cyclic imports; 678 async, 156 shared-state, 142 callbacks; **1 dynamic-code blocker** |
| `src/preload/` | 141 | 1 | 80 | ready | `napi-rs` | Thin IPC bridge |
| `src/renderer/**` (5 units, 22 files) | ~6,929 | 2–4 | 66–78 | **keep** | `keep-in-js` | React 18 UI — tool explicitly recommends keeping UI in JS/TS |

- **What the "dynamic-code" blocker actually is:** `src/main/obs-bind.ts:81` (`require(resolveModulePath())`) — loading `@streamlabs/obs-studio-node`'s native `.node` addon at runtime. This proves the core architectural constraint: **OBS is a C++ native engine boundary, not a TypeScript bottleneck.**
- **No Rust crate exists for `@streamlabs/obs-studio-node`.** `ffmpeg-static` is already a decoupled CLI subprocess (`ffmpeg-next` is only partial). The remaining 4 native addons (`koffi`, `get-windows`, `native-sound-mixer`, `uiohook-napi`) total only ~3.8 MB on disk and ~0% idle CPU.

### 2. Where Rewind's Resources Actually Go (`docs/perf-testing.md`)
Measured on RTX 5080, 1440p@120 AV1, 60 s buffer:

| Metric | `obs64.exe` (C++ Engine) | Electron Shell (Main + GPU + Renderer) | Implication |
|---|---|---|---|
| **Private RAM (buffering)** | **296 MB (~58%)** | **211 MB (~42%)** | Rewriting TS/Node in Rust cannot shrink `obs64.exe`. |
| **CPU (buffering @ 120 fps)** | **29.7–31.3% of 1 core (~90%)** | **2.7–3.0% of 1 core (~10%)** | Node/TS is already negligible while buffering. |
| **CPU (paused, source removed)** | **3.9% @ 30fps / 6.6% @ 60 / 17.6% @ 120** | ~0–1% | Idle CPU floor is OBS's internal frame loop, not JS. |
| **Installed size (371 MB)** | 62 MB OBS + 79 MB FFmpeg = 141 MB | ~216 MB Electron runtime | Only binary size is significantly improved by Tauri. |

### 3. Architectural Options Compared

| Dimension | Option A: Electron + Targeted Optimizations | Option B: Hybrid Electron + 1 `napi-rs` Rust Crate | Option C: Full Rust / Tauri v2 Rewrite |
|---|---|---|---|
| **Hidden/Tray Idle RAM** | **−100 to −200 MB** (destroy hidden `BrowserWindow`) | Same as A | −50 to −90 MB further on shell; `obs64` unchanged |
| **Buffering RAM** | ~507 MB baseline | Unchanged | ~400–470 MB (~10–20% better) |
| **Buffering CPU** | Unchanged (`obs64` = ~90%) | Unchanged | Unchanged unless OBS is completely replaced |
| **Installer / Disk Size** | 107 MB / 371 MB | Same | **~60–70 MB / ~170 MB** (main real win of C) |
| **Native Addon Churn** | 5 addons to rebuild per Electron bump | **1–2 addons** (OBS + 1 Rust crate) | 0 Electron addons, but custom `libobs` FFI or new capture engine |
| **Feature & Stability Risk** | **Low** | **Low–Medium** | **Very High** (game hooks, anti-cheat, encoders, Linux, updater, tests) |
| **Effort** | **1–3 days** | **1–2 weeks** | **Multi-month** |

### 4. Recommended Phased Plan for Keeping Rewind Ultra-Lightweight
1. **Phase 0 (0.5 day):** Re-run `scripts/perf-sample.ps1` on v1.9.0 to capture exact per-process private working set for panel-visible vs. panel-hidden vs. paused vs. buffering.
2. **Phase 1 — Option A (1–3 days, highest ROI):**
   - **Destroy the main `BrowserWindow` when minimized/closed to tray** (and lazy-create on show), or at minimum enable `backgroundThrottling: true` when hidden. Reclaims ~100–200 MB idle RAM immediately while keeping tray, hotkeys, and OBS untouched.
   - Add an optional **"Auto-Sleep OBS after N minutes paused"** setting to eliminate the 3.9–17.6% OBS frame-loop floor when not gaming.
3. **Phase 2 — Option B (1–2 weeks, optional maintenance/polling cleanup):**
   - Consolidate `koffi`, `get-windows`, `native-sound-mixer`, and `uiohook-napi` into **one event-driven `napi-rs` Rust crate** (`SetWinEventHook` for foreground changes, `IAudioSessionManager2` for WASAPI sessions, Win32 job object, global hooks) — removes 3 s / 2 s polling timers and reduces Electron rebuild friction.
   - If you choose to add Medal's **In-Game Overlay**, build it as a tiny standalone Rust/Win32 helper (just like Medal's `medal-overlay.exe`) rather than a second Electron `BrowserWindow`.
4. **Phase 3 (Only if installer size becomes a top priority):** Consider swapping *only* the Electron shell for Tauri v2 while keeping OBS + FFmpeg sidecars — do not rewrite the capture/encoding engine in Rust.
