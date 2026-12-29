# Rewind

> **The story of Rewind** — why this project exists, the dispute that came with it, and how it ended: **[the story of Rewind](docs/the-story-of-rewind.md)**.

> **This is a fork of [bulhaa1/Rewind](https://github.com/bulhaa1/Rewind), whose development ended at 1.5.0.** Development continues here, and the app's update button reads this repository's releases.

<img width="990" alt="Rewind 2.0.0 demo: Capture Deck, Full Library with search and date scrubber, Searchable Settings with Storage Estimator and Riot Auto-Clip, and the Video Editor with Text, Subtitles, Color Grading, and VFX Inspector" src="assets/preview/promo-teaser.gif" />

> Full HD demo video: [`assets/preview/promo.mp4`](assets/preview/promo.mp4)


Have you ever wanted a simple, lightweight way to clip your gameplay or take screenshots without a bulky overlay, unnecessary background processes, or an app that gets in the way?

Rewind is built for exactly that.

Modern capture tools like NVIDIA ShadowPlay and AMD Radeon ReLive offer convenient recording features, but they can introduce overhead and come with extra software and features you may not need. In competitive gaming, every frame and every millisecond matters. You shouldn't have to sacrifice performance or clutter your desktop just to save a great moment.

Rewind takes a different approach: keep it lightweight, stay out of the way, and capture what matters.

🎮 Instant Replay — Save those incredible plays, clutch rounds, and unexpected moments without recording your entire session manually.

📹 Screen and Game Recording — Start recording when you need it and stop when you're done.

📸 Quick Screenshots — Capture important moments with minimal interruption.

✂️ Full Local Library & Theater Player — Browse by timeline date scrubber, search titles and `#tags`, filter by game/type, star favorites, hover-to-play preview, watch in the In-App Theater Player (`0.25×–2×`, hold-click `2×` fast-forward, bookmark jumps), and drag clip files straight into Discord or Explorer.

🎬 Video Editor with Effects & Local Auto-Subtitles — Zoomable timeline, multi-track audio waveforms with up to 400% boost, text overlays, manual & local offline STT auto-subtitles (`.SRT` + Pop/Rotate/Wiggle animations), Color Grading, LUT filters, 10 built-in VFX, Chroma Key, and Pan & Zoom — plus GPU compression (including Discord 50 MB target).

⚡ Native Rust In-Game Overlay & Smart Triggers — Lightweight `167 KB` Win32 layered overlay for borderless-game status & toasts, in-recording bookmarks, disk-spilled replay buffers, mouse/gamepad hotkeys (Tap / Long-Press / Hold), zero-injection League of Legends & Valorant auto-clipping, offline voice triggers, and optional Discord RPC & Webhook sharing.

🎛️ Capture Profiles & Searchable Settings — Four presets you define yourself, live storage size estimator, SQLite WAL metadata store, and instant Settings search.

🔒 Privacy First — Your recordings stay on your drive. No account required, no forced cloud uploads, and no telemetry. Your gameplay is yours.

Rewind is built around a simple idea: your capture software should work for you, not get in your way.

No unnecessary distractions. No cloud dependency. Just your gameplay, captured locally.

Rewind — Play. Capture. Keep.

## What's new in 2.0.0

A major local-first expansion across the Library, Video Editor, Capture pipeline, and integrations — while keeping Rewind fast, ad-free, and zero-telemetry. Full note: [`docs/release-notes-2.0.0.md`](docs/release-notes-2.0.0.md).

- **Full Library & In-App Theater Player** — Collapsible sidebar (All, Recordings, Screenshots, Favorites, Games, Trash), timeline date grouping + right-edge scrubber, instant search, multi-filters & sort, hover-to-play preview, inline `#tags`, star favorites, drag-out clip files, visual Storage Breakdown & Free Up Space modal, and Theater Player (`0.25×–2×`, hold-click `2×`, bookmark jumps, fullscreen).
- **Video Editor Effects & Local Auto-Subtitles** — Timeline zoom (`1×–16×`, `Ctrl+Wheel`), one-click Remove Gaps, Copy/Paste/Duplicate, Keyboard Shortcuts (`?`), Text overlays with 8 presets & rich typography, Local Auto-Subtitles (whisper.cpp / offline Windows Speech), `.SRT` import/export & animated subtitles (Pop / Rotate / Wiggle), detached multi-track audio clips (up to 400% boost), Color Grading, 7 LUT presets, 10 VFX layers, Chroma Key with playhead eyedropper, and Pan & Zoom.
- **Disk-Spilled Replay Buffer, Bookmarks & Storage Estimator** — Cap OBS RAM at 20s by spilling longer buffers to disk, drop timestamped bookmarks (`F8`), and see live MB/clip & GB/hour estimates in Settings → Encoder.
- **Multi-Device Hotkeys & Press Modes** — Bind mouse side buttons/wheel and Xbox/XInput gamepads with per-action **Tap**, **Long Press**, or **Hold** (Push-to-Talk).
- **Native Rust In-Game Overlay (Windows)** — Zero-dependency `167 KB` Win32 layered overlay (`rewind-overlay.exe`) for crisp corner status indicators and save alerts over borderless games.
- **Riot Auto-Clip, Offline Voice Clipping, SQLite WAL & Discord** — Zero-injection League of Legends & Valorant highlight detection, offline voice-triggered clipping with 10s tester (`0 MB` RAM when off), WAL-mode SQLite metadata store, searchable Settings, Discord Rich Presence, and one-click Discord Webhook sharing.

## What's new in 1.5.0

The last release from the original author; this fork continues from it.

- **Encoder Preset** — Low / Balanced / Quality replaces the four-tier Visual Quality (CQP 28 / 23 / 16). Your saved setting and profiles migrate automatically.
- **Screenshot editor** — click a screenshot to crop it and adjust brightness, contrast and saturation. Saving overwrites the original after a confirm; Revert crop restores the untouched image.
- **Themes** — Graphite, Terminal and Grotesk, each with its own interface font, switchable from the titlebar.
- **Microphone picker fixes** — every input is listed by name, including what "Windows Default" resolves to, and a device is never captured twice.
- **Fixed: quarter-screen recordings** on displays with scaling (200% and similar) — the capture is now fitted from the source's real frame size.
- **Fixed:** a crash loop when the capture engine reinitialised mid-switch, and elevated games being dropped from capture.
- **Removed:** the Discord button.

## What's new in 1.4.1

Hotfix. `Rewind.exe` was never stamped with Rewind's name and icon — Task Manager showed
the app as **Electron**, and the icon in Explorer, the Start menu and the taskbar was
Electron's. The packaging step now fetches the missing tool instead of stopping quietly,
so the app carries its own icon, name and version. Everything from 1.4.0 is in this
build. Full note: [`docs/release-notes-1.4.1.md`](docs/release-notes-1.4.1.md).

## What's new in 1.4.0

Your library has a folder structure, and per-app audio works. Full note:
[`docs/release-notes-1.4.0.md`](docs/release-notes-1.4.0.md).

- **Recordings have their own folder.** `<location>\Rewind\Recordings` for continuous
  recordings, one folder per game for replay clips, `Screenshots\` for screenshots and
  `Compressed\` for editor exports — no loose video in the root. Your existing files are
  moved into place once, on first launch.
- **Per-app audio faders work.** Every app playing sound gets its own level in
  Settings → Audio; they were all greyed out before.
- **Add your own profiles** in Settings → Profiles, up to four.
- **Storage usage** in Settings → Storage: what each folder takes, and the free space on
  the drive.
- **A portable zip** on the releases page: unzip it anywhere and run `Rewind.exe`.

## What's new in 1.3.1

Hotfix for 1.3.0: **every clip and recording came out black** in that build. Monitor
capture now uses Windows Graphics Capture rather than DXGI duplication, which was
returning no frames. Clips already recorded with 1.3.0 cannot be recovered. Also here:
the **Record** row fades out while the buffer is off, and the redundant "Auto detect
launched game" card is gone from Settings → Capture Source (picking **Game Capture**
already means auto-detect). Full note:
[`docs/release-notes-1.3.1.md`](docs/release-notes-1.3.1.md).

## What's new in 1.3.0

The clip editor grew up, and compression moved to your GPU. The full list is in
[`docs/release-notes-1.3.0.md`](docs/release-notes-1.3.0.md).

- **A real editor.** Trim with draggable in/out handles or the mouse wheel over the
  trim bar, watch a waveform for every audio lane, drag each track's volume and hear
  it as you move it. Save a trimmed copy, or replace the original.
- **Compress,** One **Compress** box with **Low / Medium / High** — each
  is a fraction of the clip's own bitrate, so the copy can never come out bigger than
  the original. It encodes with NVENC, AMF or QSV when your GPU offers one and falls
  back to a threaded CPU encode when it does not. Copies land in `Rewind/Compressed/`.
- **Profiles you own.** Add, duplicate, remove and re-save up to four capture presets,
  switched from the panel or from Settings.
- **Smaller, quieter, better behaved.** The audio service moved into the main process,
  the panel stops working while it is hidden, and the packaged engine no longer ships
  a browser engine or plugins Rewind never loads — the installer is **107 MB**, down
  from 189 MB in 1.1.0. Plus a screen-resolution change that no longer needs a
  restart, a silent updater that clears its own cache, and a pile of correctness fixes
  from a full-repository audit.

## Preview

<img width="990" alt="The Rewind 2.0.0 capture panel: rolling buffer dial, profiles, and clip rail" src="assets/preview/panel.png" />

<img width="990" alt="Full Library view: collapsible sidebar, instant search, multi-filters, timeline date scrubber, and hover previews" src="assets/preview/library.png" />

<img width="990" alt="Video Editor: zoomable timeline, waveforms, and Text / Subtitles / Color / VFX / Audio+ Inspector" src="assets/preview/editor.png" />

<img width="990" alt="Searchable Settings with Encoder quality, Disk-Spilled Buffer, and live Storage Size Estimator" src="assets/preview/settings.png" />

## Install

Go to releases. Download `Rewind-<version>-setup.exe` and run it. Per-user install, no admin, no
account.

There is also `Rewind-<version>-portable.zip`: unpack it anywhere and run `Rewind.exe`. It is the
same app with no installer and no registry entry — settings, clips and screenshots still live in
the usual per-user places, and the in-app updater is off, because updating a portable copy would
install a second one. To move up a version, download the new zip.

Recording, editing and clips are all local files. Rewind contains no analytics,
no telemetry and no crash reporting. Nothing polls, nothing downloads anything,
and nothing is ever uploaded. The only request the app can make is the update
check you trigger yourself (see [Updating](#updating)).

**Windows x64 and Linux x64.** There is no ARM or 32-bit build. The Linux build is
new and has its own requirements; see below.

### Linux

Rewind runs on X11 desktops with PulseAudio or PipeWire. The capture engine is
ffmpeg, not OBS, because the Streamlabs OBS build the Windows app uses has no
Linux release.

Requirements:

- x86-64 Linux with an X11 session. Wayland is not supported yet.
- `pactl` (from `pulseaudio-utils` or `pipewire-pulse`) and `wmctrl`.
- `libXtst` and `libxkbcommon` for the global hotkeys; every mainstream desktop
  already has them.

Run it from source:

```sh
npm install
npm run ffmpeg:linux   # ~170 MB: the Linux ffmpeg with PulseAudio and x11grab
npm run dev
```

Build the Linux packages:

```sh
npm run package:linux
# release/Rewind-<version>-x86_64.AppImage
# release/Rewind-<version>-amd64.deb
```

Install the Debian package on Debian, Ubuntu or Mint:

```sh
sudo apt install ./Rewind-<version>-amd64.deb
```

It installs to `/opt/Rewind`, adds `rewind-desktop` to your PATH and creates a
desktop entry. The AppImage needs no install: make it executable and run it.

`npm run ffmpeg:linux` is required once per checkout. Without it the app falls
back to the `ffmpeg-static` binary, which cannot read Pulse sources, and clips
would have no audio.

What works on Linux: display and window capture, the rolling replay buffer,
quick clips, continuous recording, screenshots, the clip library, the editor
(trim, cut, reorder, waveforms, per-track volume), compression and sized exports,
profiles, hotkeys, and per-app faders. Auto-detect follows a fullscreen window to
its monitor and names the clip after its process.

Differences from Windows:

- No game-hook capture. Auto-detect switches the display capture, not a hooked
  game process.
- Per-app faders set that app's PulseAudio stream level, so they also change what
  you hear. There is no per-app loopback capture outside the desktop portal.
- Hardware encoders are not used. The bundled build has x264, which is CPU only;
  the quality presets map to x264 presets and CRF, not NVENC/AMF/QSV.
- In-app updates are disabled until a Linux release feed exists.
- Screenshots capture the selected display, not the selected window.

## Using it

Rewind lives in the system tray, and the panel opens from the tray icon. These four
work whether the panel is open or closed:

| Key | Action |
|---|---|
| `Alt+1` | Save the whole replay buffer as a clip |
| `Ctrl+Alt+1` | Save only the last N seconds, at a length you pick on the panel |
| `Alt+2` | Take a screenshot of the captured display |
| `Alt+3` | Start / stop a continuous recording |
| `F8` | Drop a timestamped bookmark in the current buffer or recording |
| *(Unbound)* | Push-to-Talk (Hold) for microphone |

All hotkeys are rebindable in Settings — supporting keyboard combos, mouse side buttons / wheel, and Xbox/XInput gamepads with per-action **Tap**, **Long Press**, or **Hold** modes. The buffer keeps rolling while the panel is closed, so closing the window never costs you a clip. The strip along the bottom of the panel shows how much is buffered at that moment.

A profile is a preset for how much footage is kept, how smooth it is and how good it
looks — a long low-impact buffer for background use, a short high-quality one for a
moment worth keeping. Profiles are yours to define in Settings → Profiles (four at
most), and the panel's numbered buttons switch between them.

Clips, screenshots and the editor are all reachable from the tray menu.

## Editing and compressing

click a clip to open the editor in its own window:

- **Cut and delete.** `C` (or `Ctrl+K`) splits the clip at the playhead. Click a piece
  to select it, then `Delete` takes it out and the sequence closes up behind it, or
  `Shift+Delete` leaves black and silence in its place. Every cut is a step of its own:
  keep cutting, and `Ctrl+Z` walks back through them.
- **Trim** by dragging the handles at the two ends of the sequence, or scroll the wheel
  over the timeline to scrub. Cut points snap to the piece edges and to the clip's
  frames; `S` toggles snapping and the arrows step a frame (`Shift` steps a second).
- **Mix the audio** — every track in the clip gets its own lane, its own waveform and
  its own volume. Dragging a fader is heard live, and a fader at zero is the mute. The
  waveforms follow the cuts, so a lane ends where the picture does.
- **Zoom, duplicate & remove gaps.** Use `Ctrl+Wheel`, `+`/`-`, or `0` (Fit) to zoom
  the timeline (`1×–16×`), `Ctrl+C`/`Ctrl+V` to duplicate a piece, one-click **Remove Gaps**
  to snap pieces left, and `?` to open the Keyboard Shortcuts cheatsheet.
- **Effects Inspector (Text, Subtitles, Color, VFX, Audio+).** Toggle the right-side
  **Effects** panel to add stylized Text overlays, generate local offline Auto-Subtitles
  or import/export `.SRT` with Pop/Rotate/Wiggle word animations, apply Color Grading,
  LUT presets, 10 built-in VFX layers, Chroma Key with playhead eyedropper, Pan & Zoom,
  or detach multi-track audio clips with up to 400% volume boost.
- **Replace original** writes the sequence over the clip you opened;
  **Save a copy** writes it beside the clip as `name-edit.mp4`. The editor header
  shows the file name and its size on disk.
- A cut that lands on the clip's keyframes is a stream copy, so it takes seconds and
  loses nothing; a cut between them is re-encoded at the clip's own bitrate, and a gap
  always is, because black has no packets to copy. Changed audio re-encodes on its own
  and the picture stays a copy.

**Compress** in the same window makes a smaller copy without touching the original.
Pick **Low**, **Medium** or **High** — each is a fraction of the clip's own bitrate
(40% / 65% / 90%), so the result is always smaller than the source and the readout
tells you by how much before you commit. **Discord** is a size goal rather than a
quality: it holds the copy under the free upload limit, targeting 49.9 MB and
re-encoding lower if the first pass overshoots — a clip that already fits is not
inflated. The copy keeps the source resolution and lands in `Rewind/Compressed/`,
which the library shows as its own source. Encoding runs on the GPU when one is
available (NVENC, AMF or QSV); if it has to fall back to the CPU,
**Settings → Encoder → Compression Threads** decides how many threads it may use.

The **Copy clip** item in the rail's card menu puts the clip file on the clipboard,
so it can be pasted straight into a chat.

## Updating

The update button checks this repository's releases for a newer version, and
there is nothing else in the app that touches the network. A check happens only
when you click, a download only after you confirm, and the installer only when
you restart. Every release is also on the releases page if you would rather do
it by hand.

What your machine can encode, and what Rewind does when it cannot, is documented in
[`docs/hardware-compatibility.md`](docs/hardware-compatibility.md) — including a
checklist for a machine nobody has tried yet.

## How it compares

| Tool | Price | Replay Buffer | Any GPU | Standalone App | Extra Bloat | Data Collection | Setup Difficulty | Customizability |
|---|---|---|---|---|---|---|---|---|
| **Rewind** | **Free · Open Source** | **Yes** | **Yes** | **Yes** | **None** | **None** | **Super Easy** | **9/10** |
| Medal.tv | Free (Premium available) | Yes | Yes | Yes | Yes | Yes | Medium | 7/10 |
| NVIDIA ShadowPlay | Free | Yes | No | Part of NVIDIA App | Yes | Can Opt Out | Easy | 7/10 |
| AMD ReLive | Free | Yes | No | Part of AMD Adrenalin | Yes | Can Opt Out | Easy | 6/10 |
| Outplayed | Free | Yes | Yes | Part of Overwolf | Yes | Yes | Medium | 7.5/10 |
| SteelSeries Moments | Free | Yes | Yes | Part of SteelSeries GG | Yes | Yes | Medium | 7/10 |
| OBS Studio | Free · Open Source | Yes | Yes | Yes | None | None | Very Hard | 10/10 |
| Xbox Game Bar | Free · Built into Windows | Yes | Yes | Built into Windows | Yes | Yes | done for u | 2/10 |

Rewind detects the encoder your GPU offers — NVENC, AMF or QSV — and falls back
to CPU encoding when it finds none, so it runs on any of them rather than being
tied to one vendor. It is also its own installer: no Overwolf, no Adrenalin, no
NVIDIA App running underneath it.

Rewind is the least system resource taking app out of them all. It's purposefully
built with a simple UI to make it lightweight, so anyone — even on a potato PC — can
clip their favorite moments without a major frame-rate hit.

The share-link column is the one place Rewind is behind on purpose. Everyone
else's version of that feature means your clips go through someone else's server.
Rewind has no server.

Competitor details are approximate and go stale — pricing and features change.
Check the others before relying on them.

## Development

```bash
npm install
npm run dev          # run against node_modules
npm run build        # compile main + renderer
npm start            # build then run
npm run package      # build the NSIS installer into release/
npm run package:portable  # zip the packaged app into release/ as Rewind-<version>-portable.zip
```

Verification, per area — each one runs the real path and reports what it measured:

```bash
npm run test:ui            # the panel regression suite (needs a running app on CDP 9222)
npm run test:cut           # the cut/delete model and every writer path, on real ffmpeg
npm run test:display       # the capture canvas follows the display, buffer live or paused
npm run test:resolution    # a real display mode change, both directions (blanks the screen briefly)
npm run test:profiles      # the four presets: tiers, write-through, pause preservation
npm run test:update-cache  # the updater cache is emptied on start
npm run test:update        # an installed 1.1.0 -> this build, against a local feed
npm run selftest           # save, screenshot and library paths end to end
```

Native modules must be built against Electron's ABI first:

```bash
npm run rebuild
```

This is already done for `npm run dev` and `npm run package`; you only need it
after a fresh `npm install` or an Electron upgrade.

## Licence

GPL-2.0-or-later. See [LICENSE](LICENSE).

`GPL-2.0-or-later` rather than `GPL-2.0` because `ffmpeg-static` is
GPL-3.0-or-later, and bare `GPL-2.0` in SPDX terms means *-only*, which cannot be
combined with GPL-3.0. OBS Studio and `obs-studio-node` are GPL-2.0.

Inspired by work from toasterfork on Discord. Rewind is an entirely independent implementation designed by analyzing external software behavior and building equivalent functionality on top of the OBS engine.

Bundled third-party components keep their own licences, including OBS Studio
(GPL-2.0), ffmpeg (GPL), koffi (MIT), uiohook-napi (MIT) and Electron (MIT).
