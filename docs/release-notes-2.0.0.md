# Rewind 2.0.0

A major local-first upgrade bringing a full Library, In-App Theater Player, NLE-grade Video Editor effects, native Rust in-game overlay, Riot auto-clipping, offline voice triggers, multi-device hotkeys, SQLite WAL metadata, and Discord integrations — while staying 100% local, ad-free, and zero-telemetry.

## Video Editor
- **Timeline Zoom & Navigation:** Zoom (`1×–16×`, `Ctrl+Wheel`, `+`/`-`, Fit `0`), horizontal pan, one-click **Remove Gaps** / snap-left, **Copy / Paste / Duplicate** (`Ctrl+C` / `Ctrl+V`), and an in-editor **Keyboard Shortcuts** cheatsheet (`?`).
- **Text Overlays & Rich Typography:** 8 style presets (Title, Subtitle, Heading, Body, Meme, Pixel, Highlighter, Neon), font/size/color/stroke/rounded background/drop shadow controls, draggable canvas placement, and FFmpeg ASS burn-in on export.
- **Subtitles & Local Auto-Subtitles (STT):** On-demand track-selectable transcription (local `whisper.cpp` when installed, with zero-install offline Windows Speech fallback — 0 MB idle RAM), manual cue editor, `.SRT` import/export, Full/Partial mode, and active-word highlight animations (**Pop**, **Rotate**, **Wiggle**).
- **Audio+:** Split/detach multi-track audio streams into independent movable/trimmable clips with clip volume boost up to **400%** and track boost up to **200%**.
- **Color Grading, LUTs, VFX, Chroma Key & Pan/Zoom:** 10-slider Color Grading panel, 7 LUT presets with `0–2×` intensity, 10 built-in VFX adjustment layers (Blur, Pixelate, Bloom, Glow, CRT, Old Film, RGB Split, Shockwave, Film Noise, Radial Blur), Chroma Key with playhead eyedropper & spill suppression, and Pan & Zoom — live preview + FFmpeg export.

## Library, Theater Player & Storage
- **Full Library View + Collapsible Sidebar:** Dedicated All, Recordings, Screenshots, Favorites, Games, and Trash views alongside the compact capture deck.
- **Timeline Date Grouping & Right-Edge Scrubber:** Sticky Today / Yesterday / This Week / Month headers with smooth-scrolling date scrubber.
- **Instant Search, Multi-Filter & Sort:** Debounced search across titles, games, `#tags`, and auto-clip events; Game/Type/Tag filters; Newest / Oldest / Largest / Longest sorting.
- **Favorites, Inline `#Tags` & Soft-Delete Trash:** Star clips, add inline `#tags`, restore from Trash, or permanently delete with two-step confirmation.
- **Hover-to-Play Preview & Drag-Out:** Muted looping hover preview with mini scrub bar + native OS drag-out (`startDrag`) straight into Discord, Explorer, or another editor.
- **In-App Theater Player:** `0.25×–2×` speed, **hold-click for 2× fast-forward**, clickable bookmark markers, prev/next clip navigation, fullscreen, and quick Discord Webhook sharing.
- **Visual Storage Breakdown & Free Up Space Modal:** Stacked bar chart by category + one-click temp/cache purge and Trash cleanup.
- **SQLite WAL Metadata Store:** Fast WAL-mode local database with automatic one-time migration from `clip-meta.json` / `screenshot-meta.json`.

## Capture, Bookmarks, Hotkeys & Overlay
- **Disk-Spilled Replay Buffer:** Option in Settings → Encoder to cap OBS RAM at 20s and spill longer replay buffers to rolling temporary disk segments.
- **Storage Size Estimator:** Live MB/clip, GB/hour, and drive capacity hours estimate in Settings → Encoder.
- **In-Recording Bookmarks:** Drop timestamped markers with a hotkey (`F8` default) and jump straight to them in Theater Player.
- **Mouse & Gamepad Hotkeys + Press Modes:** Bind mouse side buttons/wheel and Xbox/XInput gamepads; configure **Tap**, **Long Press**, or **Hold** (Push-to-Talk) per action.
- **Native Rust In-Game Overlay (Windows):** Tiny `167 KB` zero-dependency Win32 layered overlay (`rewind-overlay.exe`) for crisp corner status indicators and save alerts over borderless games.

## Auto-Clipping, Voice Clipping & Discord
- **Riot Auto-Clip (League of Legends & Valorant):** Zero-injection local League Live Client Data API + Valorant log watcher for kills, multikills, aces, first blood, and match wins (`0%` CPU when not playing).
- **Offline Voice Clipping:** Custom trigger phrases (*"Rewind clip that"*, *"Rewind bookmark"*) via offline Windows Speech recognition + 10-second **Voice Trigger Test** widget (`0 MB` RAM when disabled).
- **Discord Rich Presence & Quick Webhook Share:** Zero-dependency local IPC Rich Presence (`Clipping <Game>` / `Recording <Game>`) + one-click Discord Webhook sharing with auto-compression.
- **Searchable Settings:** Instant search bar in Settings filtering across all 11 panes.
