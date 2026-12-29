# Medal → Rewind Feature Checklist

> Reverse-engineered from `Medal/` (`production@2652.761.1`, `app.asar` + `recorder-2651.4580.1` + `HookDLL`) via REA and cross-referenced against **Rewind v1.9.0**.
>
> **How to use:** Tick `[x]` next to any feature you want implemented into Rewind (in Medal's UX/workflow style, adapted to stay local-first and lightweight). Leave `[ ]` for anything you want to skip.
>
> **Legend:**
> - **Status in Rewind:** `✅ In Rewind` · `🟡 Partial` · `🆕 New`
> - **Resource / Cost:** `⚡ Low` (negligible idle cost) · `⚖️ Medium` (active-only CPU/RAM/GPU) · `🔥 Heavy` (high RAM/CPU/size or heavy maintenance) · `☁️ Medal-Cloud` (cloud in Medal; notes local alternative if feasible)

---

## 1. Video Editor
*Medal uses Rendley SDK v1.16.6 (PixiJS/WebGL + WebCodecs + FFmpeg WASM). Rewind currently has a fast single-clip cut/trim/multi-track-volume/Discord-compress editor (`editor.tsx` + native FFmpeg).*

### 1.1 Timeline, Cutting & Multi-Clip
- [ ] **Multi-layer / multi-track timeline** (stack video, audio, image, text, shape, subtitle, and VFX/adjustment layers with drag-and-drop reordering) — `🆕 New` · `⚖️ Medium`
- [ ] **Multi-clip / Montage editing** (combine multiple clips from the library or import external video/audio/image files onto one timeline) — `🆕 New` · `⚖️ Medium`
- [ ] **Trim & split at playhead** (`S` / `Ctrl+K`, drag edges with live trim preview, reset trim) — `✅ In Rewind` (Rewind has `C`/`Ctrl+K`, drag handles, range cut-out, ripple delete, lift-to-gap)
- [ ] **Timeline zoom & fit-to-timeline** (zoom in/out slider, `Ctrl+Wheel`, Fit-to-Zoom button, horizontal pan) — `🆕 New` · `⚡ Low`
- [ ] **Magnetic snapping & gap remover** (toggle snapping, snap clip/track elements left, one-click Remove Gap) — `🟡 Partial` (Rewind has frame/edge snap `S`; no one-click gap remover or snap-left) · `⚡ Low`
- [ ] **Copy / Paste / Duplicate clips on timeline** (`Ctrl+C` / `Ctrl+V` / context menu) — `🆕 New` · `⚡ Low`
- [ ] **Multi-select bulk clip ops on timeline** (shift-click multiple clips → bulk delete, mute, snap) — `🟡 Partial` (Rewind has shift-select + bulk delete/lift) · `⚡ Low`
- [ ] **Filmstrip video thumbnails on timeline clips** (live frame thumbnails along each video clip) — `🆕 New` · `⚖️ Medium`
- [ ] **Undo / Redo history & keyboard shortcut sheet** (grouped undo/redo + discoverable in-editor shortcut cheatsheet modal) — `🟡 Partial` (Rewind has 50-step undo/redo; no shortcut cheatsheet UI) · `⚡ Low`
- [ ] **Speed / Slow-Mo control** (`0.25×`–`4×` slider + `0.5× / 1× / 1.5× / 2×` quick presets + **Preserve Pitch** toggle) — `🆕 New` · `⚖️ Medium`
- [ ] **Insert Freeze Frame** (one-click `0.5s / 1s / 3s / 5s` freeze-frame clip inserted at playhead) — `🆕 New` · `⚡ Low`
- [ ] **Projects / Drafts with autosave** (save unfinished edits as local project folders with auto-save + "Projects / Drafts" view to resume later) — `🆕 New` · `⚡ Low`

### 1.2 Text, Titles & Typography
- [ ] **Text overlays & presets** (basic styles: Title, Subtitle, Heading, Body, Label + stylized presets like Meme, Pixel, Highlighter, Clipped, Hackerman, Signature) — `🆕 New` · `⚡ Low`
- [ ] **Rich text styling panel** (font picker, size, color, bold/italic, alignment, stroke/outline border, rounded background box with padding, drop shadow with opacity/blur/distance/angle, on-canvas word-wrap handle) — `🆕 New` · `⚡ Low`
- [ ] **Animated / Lottie text titles** (pre-built animated title templates with editable text, fill & stroke colors) — `🆕 New` · `⚖️ Medium`

### 1.3 Captions & Auto-Subtitles
- [ ] **Auto-Generate Subtitles (Speech-to-Text)** (select which audio tracks to transcribe — e.g. Mic + Discord, excluding music/SFX; sentence grouping vs. single-word mode) — `🆕 New` · `🔥 Heavy` / `☁️ Medal-Cloud` *(In Rewind, can run 100% locally via on-demand `whisper.cpp` or Vosk model with zero idle cost!)*
- [ ] **Manual subtitles & cue editor** (add/insert/merge/delete subtitle rows with start/end timestamps) — `🆕 New` · `⚡ Low`
- [ ] **Import / Export `.srt` subtitle files** — `🆕 New` · `⚡ Low`
- [ ] **Subtitle styling & active-word highlight animations** (presets, separate active-word vs. inactive-sentence styles, Partial vs. Full line mode, word animations: **Pop**, **Rotate**, **Wiggle**) — `🆕 New` · `⚖️ Medium`

### 1.4 Audio Editing & Voiceover
- [ ] **Multi-track audio split / "Detach Audio"** (split recorded Game / Discord / Mic streams into separate editable timeline audio clips) — `🟡 Partial` (Rewind has per-track waveforms & volume sliders, but not independent trimmed/movable audio clips) · `⚡ Low`
- [ ] **Per-clip volume up to 400% & track volume up to 200%** (boost quiet voices/clips beyond 100%) — `🟡 Partial` (Rewind is capped at 0–100% in editor) · `⚡ Low`
- [ ] **Audio Fade In / Fade Out** (0–10 s sliders with fade curves) — `🆕 New` · `⚡ Low`
- [ ] **In-editor Voiceover recording** (pick mic, 3 s countdown, live waveform, auto-mutes timeline while recording, drops voiceover track onto timeline) — `🆕 New` · `⚡ Low`
- [ ] **Music & SFX / Soundbytes browser** (local user soundboard/SFX/music folder browser, or optional online packs; Medal uses Epidemic Sound + SoundboardGuys) — `🆕 New` · `☁️ Medal-Cloud` *(Local folder/soundboard pack is `⚡ Low`)*

### 1.5 Visual Effects, Filters, Color Grading & Transitions
- [ ] **Color Grading / Adjustments panel** (Brightness, Contrast, Gamma, Hue, Saturation, Vibrance, RGB channels, Opacity, Reset to Default; per-clip or adjustment layer) — `🆕 New` · `⚖️ Medium`
- [ ] **LUT Color Filters** (one-click color filter presets with `0–2×` intensity slider) — `🆕 New` · `⚖️ Medium`
- [ ] **Built-in Visual Effects (VFX) & Adjustment Layers** (blur, radial/zoom/motion blur, pixelate, bloom, glow, CRT, old-film, RGB split, shockwave, vignette, noise, outline, bulge/pinch, twist, etc. with live parameter sliders) — `🆕 New` · `⚖️ Medium`
- [ ] **Chroma Key / Green Screen** (auto-sample green screen color at playhead + spill suppression + custom key color) — `🆕 New` · `⚖️ Medium`
- [ ] **Clip Transitions** (drag-and-drop transitions between adjacent clips with adjustable In/Out duration) — `🆕 New` · `⚖️ Medium`
- [ ] **Clip In / Out / Loop Animations** (slide, fade, zoom, bounce animations with configurable duration & loop count) — `🆕 New` · `⚖️ Medium`
- [ ] **Shapes, Stickers, GIFs & Memes** (Rectangle/Circle/Triangle shapes with fill/stroke/corner-radius; local or GIF/sticker search overlay) — `🆕 New` · `⚖️ Medium`

### 1.6 Framing, Aspect Ratio, Crop & Transform
- [ ] **Aspect Ratio / Canvas Presets** (one-click switch between `16:9`, `9:16` Vertical/TikTok/Shorts, `1:1` Square, `4:3`, `16:10`, `21:9` Ultrawide + custom canvas background color/transparency) — `🆕 New` · `⚡ Low`
- [ ] **On-canvas Transform, Crop, Rotate & Alignment Guides** (drag/resize/rotate bounding box on preview, snap guidelines, corner radius, Fit to Canvas / Fill to Canvas / Zoom to Fill / Reset) — `🆕 New` · `⚖️ Medium`
- [ ] **Pan & Zoom Effect** (configurable zoom min/max, target X/Y focus point, speed/cycles) — `🆕 New` · `⚖️ Medium`
- [ ] **Keyframes UI** *(Note: Medal's engine has keyframes internally but doesn't expose a UI; we can expose simple position/scale/opacity/volume keyframes if desired)* — `🆕 New` · `⚖️ Medium`

### 1.7 Editor Export & Rendering
- [ ] **Custom Export Settings Modal** (choose output resolution `720p/1080p/1440p/2160p`, FPS `30/60/120/144`, bitrate `10–25 Mbps`, MP4/WebM, or Audio-Only WAV/AAC export) — `🟡 Partial` (Rewind has Low/Med/High/Discord 50 MB compress, no resolution/FPS/audio-only picker) · `⚡ Low`
- [ ] **Save Frame as Screenshot from Editor** (export current playhead frame as PNG or JPEG directly to library) — `🆕 New` · `⚡ Low`

---

## 2. Quick Clip, Replay Buffer & Full Session Recording
*Rewind uses OBS Studio Node (Win) / FFmpeg (Linux). Medal uses `MedalEncoder.exe` (.NET) + `scope.dll` (C++).*

### 2.1 Replay Buffer & Quick Clip
- [ ] **Multiple Clip-Length Hotkeys** (bind separate hotkeys for e.g. 15s, 30s, 1m, 2m, 5m, custom `00:15–20:00` clips simultaneously) — `🟡 Partial` (Rewind has 1 full-buffer hotkey + 1 quick-clip hotkey `5–90s`) · `⚡ Low`
- [ ] **Disk-Spilled vs. In-Memory Replay Buffer Option** (let users spill long buffers to disk to cap RAM usage instead of holding everything in RAM) — `🆕 New` · `⚡ Low` *(actually REDUCES RAM for long buffers!)*
- [ ] **Storage Size Estimator in Quality Settings** (live estimate of MB per clip / GB per hour + how many hours fit on drive) — `🆕 New` · `⚡ Low`
- [ ] **Custom Bitrate / 144 FPS / 4K Quality Controls + Intensive Warnings** (explicit Mbps slider, 24/30/60/120/144 FPS, 360p–2160p, with performance warnings) — `🟡 Partial` (Rewind has Low/Balanced/Quality CQP, 30/60/120 FPS, Native/1080p/720p) · `⚡ Low`
- [ ] **GPU Device Selector** (pick specific GPU when multi-GPU / iGPU+dGPU present) — `🆕 New` · `⚡ Low`
- [ ] **VFR vs. CFR Framerate Mode & Aspect Ratio Scaling Modes** (Game Aspect Ratio / Stretch 16:9 / Letterbox 16:9 / Crop 16:9) — `🆕 New` · `⚡ Low`
- [ ] **Show/Hide Mouse Cursor Toggle** — `🆕 New` · `⚡ Low`
- [ ] **HDR-to-SDR Compatibility Tone-Mapping Toggle** — `🆕 New` · `⚡ Low`
- [ ] **Custom File Naming Templates** (tokens like `$game`, `$timestamp`, `$date`, `$time` with filename validation) — `🆕 New` · `⚡ Low`

### 2.2 Full Session Recording & Bookmarks
- [ ] **Auto-Record Full Game Session Mode** (automatically start full recording when a game launches, with configurable rolling time limit `0.5h–24h` or No Limit, and auto-pruning old un-favorited sessions) — `🟡 Partial` (Rewind has manual Start/Stop continuous recording via `Alt+3`) · `⚡ Low`
- [ ] **In-Recording Bookmarks / Timeline Markers** (press hotkey during recording to drop timestamped markers; view, rename, filter, and jump between markers in player/editor) — `🆕 New` · `⚡ Low`
- [ ] **Start Screen Recording on App Startup + Auto-Switch to Game Capture** (record desktop on launch, auto-switch to game when launched, switch back on exit) — `🟡 Partial` (Rewind auto-switches to fullscreen games from display capture) · `⚡ Low`
- [ ] **Stuck-Frame / Static-Frame Watchdog** (detect frozen capture hook and auto-recover/regenerate capture source) — `🟡 Partial` (Rewind has a 5 s initial hook-frame fallback, not continuous stuck-frame detection) · `⚡ Low`

---

## 3. Auto-Clipping (ICYMI), Game Detection & Per-Game Settings
*Medal ships a 159k-entry game DB (`MedalGameInfo.db`), `events.json` (39 games / 240 events), and game-specific plugins/parsers.*

- [ ] **Per-Game Custom Settings / Profiles** (override Recording Mode, Quality/FPS, Hotkeys, Audio Mix, and Overlays per specific game, auto-applied on launch) — `🟡 Partial` (Rewind has 4 global profiles, not per-game auto-profiles) · `⚡ Low`
- [ ] **Expanded Game Detection + "Add / Request Custom Game" UI** (manually add any running `.exe` / window to the recognized game list or unhook list, instead of editing JSON) — `🟡 Partial` (Rewind has fullscreen auto-detect + `exclusion-list.json`) · `⚡ Low`
- [ ] **Manual Game Switch Hotkey + Passive Auto-Switch** (hotkey like `F10` to switch active capture target between multiple open games) — `🆕 New` · `⚡ Low`
- [ ] **Auto-Clipping Engine (ICYMI) — Core Framework** (event-driven automatic clip saving or bookmarking with event-window grouping & cooldown + auto-naming clips after the triggering event) — `🆕 New` · `⚖️ Medium`
- [ ] **Game Integration: Counter-Strike 2 / Dota 2 (Valve GSI)** (local HTTP Game State Integration config for kills, multi-kills, aces, clutches, deaths — zero injection, anti-cheat safe) — `🆕 New` · `⚡ Low`
- [ ] **Game Integration: League of Legends / Valorant** (local Riot Live Client Data API / log watchers for kills, pentakills, wins — zero injection) — `🆕 New` · `⚡ Low`
- [ ] **Game Integration: Steam Achievements Auto-Clip** (clip automatically when unlocking Steam achievements, with game blacklist) — `🆕 New` · `⚡ Low`
- [ ] **Game Integration: Replay/Log Parsers (Fortnite, Minecraft, Roblox, War Thunder, R6, etc.)** (zero-injection log/replay file watchers) — `🆕 New` · `⚖️ Medium`
- [ ] **Game Integration: Mod/Plugin Hooks (Rocket League BakkesMod, REPO BepInEx, Steam Timeline Hook)** — `🆕 New` · `🔥 Heavy` *(requires external mod loaders / injection)*

---

## 4. Voice Clipping (Offline Speech Triggers)
*Medal embeds Vosk/Kaldi (`libvosk.dll`, ~26 MB DLL + ~70 MB model, ~250 MB RAM when active) with Windows Speech fallback.*

- [ ] **Offline Voice-Triggered Clipping** (custom trigger phrases like *"Rewind clip that"* mapped to clip lengths, with live Voice Trigger Test widget & mic waveform) — `🆕 New` · `🔥 Heavy` *(~250 MB RAM only while enabled; 0 MB when off)*

---

## 5. Audio Capture, Mixing & DSP
*Rewind already has multi-track AAC (6 tracks), per-app Windows WASAPI mixing, extra device channels, and live mic gain (`0–2×`).*

- [ ] **Isolated Game Audio / "Specific Apps" vs "All PC Audio" Toggle** (dedicated Game Audio + Discord + Mic + auto-discovered apps with 0–150% gain and toggleable Separate Audio Tracks) — `🟡 Partial` (Rewind has per-app custom mix; adding 0–150% boost, explicit Discord/Game presets, and multi-track toggle aligns with Medal) · `⚡ Low`
- [ ] **AI Microphone Noise Suppression (RNNoise / `arnndn`)** (real-time RNN noise suppression filter on mic capture) — `🆕 New` · `⚡ Low` *(OBS already ships RNNoise in `obs-filters`!)*
- [ ] **Microphone Noise Gate with dB Threshold Slider** (`-100 dB` to `-20 dB` threshold) — `🆕 New` · `⚡ Low` *(OBS already ships Noise Gate in `obs-filters`!)*
- [ ] **Push-to-Talk (PTT) Mic Recording** (record mic only while hold hotkey is pressed; up to 4 keyboard/mouse/controller bindings) — `🆕 New` · `⚡ Low`
- [ ] **Mono Microphone Input Toggle** (downmix mono/left-channel XLR/interface mics to both ears) — `🆕 New` · `⚡ Low`
- [ ] **Interactive Mic Test Widget** (record up to 20 s of mic audio with live waveform and play it back with your gain/filters applied) — `🆕 New` · `⚡ Low`

---

## 6. Hotkeys & Input Devices
*Rewind currently supports 4 keyboard-only hotkeys via `uiohook-napi`.*

- [ ] **Mouse Button & Controller/Gamepad Hotkey Bindings** (bind side mouse buttons, wheel, or Xbox/PlayStation controller buttons to clip/bookmark/screenshot/PTT) — `🆕 New` · `⚡ Low`
- [ ] **Tap vs. Long-Press vs. Hold Hotkey Modes** (e.g. tap `F8` to clip, long-press to bookmark/record; hold for PTT) — `🆕 New` · `⚡ Low`
- [ ] **Multiple Hotkeys per Action (up to 10 total)** (e.g. two different keys or controller + keyboard for clipping) — `🆕 New` · `⚡ Low`

---

## 7. In-Game Overlay, Webcam & Peripheral Overlays
*Medal ships a tiny native Rust/Win32/`tiny-skia` overlay (`medal-overlay.exe`) for low-overhead status/toasts, plus D2D video overlays baked into clips.*

- [ ] **Native Lightweight In-Game Overlay Alerts** (non-intrusive corner status indicator & clip-saved / bookmark / recording toasts that work over borderless games — optionally built as a tiny native/Rust helper like `medal-overlay.exe`) — `🟡 Partial` (Rewind has an Electron `BrowserWindow` notification popup that hides in exclusive fullscreen) · `⚡ Low`
- [ ] **Webcam / Virtual Camera Overlay in Clips** (pick physical webcam or OBS Virtual Camera, place in any of 4 corners, Small 15% / Medium 25% / Large 35% size, with live preview) — `🆕 New` · `⚖️ Medium` *(OBS already supports `dshow_input` webcam sources!)*
- [ ] **Keyboard / Mouse & Controller Input Overlay** (QWERTY/AZERTY/Arrow-keys+Mouse or DualSense controller overlay in any corner of recorded clips) — `🆕 New` · `⚖️ Medium`
- [ ] **Post-Match Recap Overlay** (end-of-match summary card showing session stats + clips captured) — `🆕 New` · `⚖️ Medium`
- [ ] **VR Capture & 3D Controller/Hand Overlay Viewer** (OpenVR/OpenXR tracking + 3D replay) — `🆕 New` · `🔥 Heavy`

---

## 8. Screenshots
*Rewind already has screenshot capture (`Alt+2`) AND a built-in crop + brightness/contrast/saturation editor (more than Medal!).*

- [ ] **One-Click Copy Screenshot Image to Clipboard** (copy PNG image directly to Windows/Linux clipboard from library card or after capture) — `🆕 New` · `⚡ Low`
- [ ] **Screenshot Annotations** (arrows, shapes, text, blur/redact box, Save Copy) — `🟡 Partial` (Rewind has crop + color sliders; Medal has no screenshot editor at all) · `⚡ Low`

---

## 9. Library, Clip Management, Albums & Search
*Rewind currently has a virtualized Clips/Screenshots rail with Rename, Delete, Copy Clip File, and Show in Folder.*

### 9.1 Views, Organization & Timeline
- [ ] **Dedicated Full Library View + Collapsible Sidebar** (All, Sessions, Screenshots, Projects/Drafts, Favorites, Games, Trash — alongside or expandable from the compact deck/rail) — `🟡 Partial` (Rewind has a compact right-side rail) · `⚡ Low`
- [ ] **Timeline Date Grouping & Right-Edge Date Scrubber** (group clips by Today / Yesterday / Month with a scrubbable date bar) — `🆕 New` · `⚡ Low`
- [ ] **Games Library View** (browse clips grouped by game with clip count & total storage per game) — `🟡 Partial` (Rewind stores clips in per-game folders on disk, but rail is flat) · `⚡ Low`
- [ ] **Sessions View** (group clips & long recordings by play session with session duration and clip carousel) — `🆕 New` · `⚡ Low`
- [ ] **Hover-to-Play Video Preview on Cards** (muted looping preview on hover with mini scrub bar & mute toggle, cached `<video>` pool) — `🆕 New` · `⚖️ Medium`

### 9.2 Search, Filtering & Sorting
- [ ] **Library Text Search** (debounced instant search by clip title, game, or tags) — `🆕 New` · `⚡ Low`
- [ ] **Multi-Filter Bar** (filter by Game, Type [Clips / Recordings / Screenshots / Auto-Clips / Imports], Favorites, Tags, Untitled, Local-only) — `🆕 New` · `⚡ Low`
- [ ] **Sort Options** (Newest, Oldest, File Size, Duration) — `🆕 New` · `⚡ Low`

### 9.3 Clip Actions, Tags, Albums & Trash
- [ ] **Favorites (Star) & Custom Hashtags / Labels** (star clips to protect from auto-cleanup; add/filter custom `#tags` inline) — `🆕 New` · `⚡ Low`
- [ ] **Multi-Select & Bulk Actions Toolbar** (`Ctrl+A`, Shift-range select → Bulk Delete, Bulk Add to Album, Bulk Tag, Bulk Open in Editor/Montage, show total selected size) — `🆕 New` · `⚡ Low`
- [ ] **Local Albums / Collections** (create named albums, add/remove clips, set album cover, open whole album as montage in editor) — `🆕 New` · `⚡ Low`
- [ ] **Trash / Recently Deleted (30-Day Soft Delete)** (Move to Trash, Restore, Empty Trash, favorite-aware delete warning) — `🆕 New` · `⚡ Low`
- [ ] **In-App Theater Clip Player** (play clips directly in-app without opening the full editor: `0.25×–2×` speed, **hold-click for 2× fast-forward**, bookmark jump markers, prev/next clip navigation, fullscreen) — `🆕 New` · `⚡ Low`

### 9.4 Storage Management & External Importing
- [ ] **Storage Quota & Auto-Cleanup** (set GB storage cap `25–500 GB / Custom`, choose eligible types [Trash, Full Sessions, Clips, Screenshots], never delete Favorites, "Delete Now" + auto-cleanup on game close/startup) — `🆕 New` · `⚡ Low`
- [ ] **Visual Storage Breakdown & "Free Up Space" Modal** (bar chart of Clips / Recordings / Projects / Screenshots / Trash / Other + one-click drill-downs & purge temp/unsaved editor files) — `🟡 Partial` (Rewind has text byte counts in Settings → Storage) · `⚡ Low`
- [ ] **Capture Folder Migration with Progress** (safely move existing clips when changing capture folder, blocking OneDrive/drive roots) — `🆕 New` · `⚡ Low`
- [ ] **External Clip Importer** (drag-and-drop or browse local MP4/MKV/images, plus auto-detect & import folders from **NVIDIA ShadowPlay**, **Xbox Game Bar**, **Discord Clips**, **Steam Game Recordings**, and **Overwolf Outplayed**) — `🆕 New` · `⚡ Low`

---

## 10. Sound Alerts, Notifications & System Integration
*Rewind has a 2-note WebAudio chime, frameless notification popup, tray icon, autostart, and manual GitHub updater.*

- [ ] **Customizable Sound Alerts & Volume Overdrive** (per-event sound toggles: Clip Saved, Bookmark, Screenshot, Session Start/Stop, Auto-Clip, Disk Full; built-in sound pack + custom `.wav`/`.mp3` picker + `0–150%` volume slider + Test button) — `🟡 Partial` (Rewind has a single chime on/off) · `⚡ Low`
- [ ] **Windows OS Power Tweaks** (toggle Windows Game Mode, shortcut to Windows HAGS settings, Run as Admin option for elevated anti-cheat games, Quit-on-Close vs. Minimize-to-Tray, Auto-Focus app on clip) — `🆕 New` · `⚡ Low`
- [ ] **GPU Scheduling Priority & Process Priority Controls** (boost encoder GPU/CPU priority to prevent dropped frames under heavy GPU load) — `🆕 New` · `⚡ Low`
- [ ] **Searchable Settings Layout** (instant `Search Settings` bar across all categories) — `🆕 New` · `⚡ Low`
- [ ] **SQLite Local Metadata Store** (replace flat JSON metadata files with SQLite WAL DB if library scales to thousands of clips + tags + albums + projects) — `🆕 New` · `⚡ Low` *(faster & lower RAM for huge libraries)*
- [ ] **Release Channel Picker & Repair Mode** (Stable / Beta channel selector + one-click Repair/Reset Settings) — `🆕 New` · `⚡ Low`

---

## 11. Live Streaming
- [ ] **One-Hotkey Live Streaming (RTMP)** (stream gameplay to Twitch, YouTube, Restream, or Custom RTMP URL via hotkey with fixed/configurable quality) — `🆕 New` · `⚖️ Medium` *(OBS already has RTMP streaming built in)*

---

## 12. Sharing, Third-Party Integrations & Social

### 12.1 Local-Friendly Integrations (Good Fit for Rewind)
- [ ] **Discord Rich Presence (RPC)** (show *"Clipping \<Game\>"* / *"Recording \<Game\>"* in Discord status, local IPC, no cloud account needed) — `🆕 New` · `⚡ Low`
- [ ] **Quick Discord Webhook / Local Share** (Rewind already has **Discord 50 MB compression** + **Copy Clip File to Clipboard** — which Medal actually lacks! Optionally add direct Discord Webhook URL posting or drag-out file from card) — `🟡 Partial` · `⚡ Low`
- [ ] **Copy Clip File / Drag-Out File from Library Card** (drag a clip card directly into Discord, Explorer, or Premiere) — `🟡 Partial` (Rewind has Copy Clip File menu; no drag-out yet) · `⚡ Low`

### 12.2 Cloud / Platform-Only Medal Modules *(Included for completeness — requires Medal-like cloud backend)*
- [ ] **Cloud Upload, Hosting & Expiring Share Links** (Auto-upload on game exit, permanent/14-day links, QR "Send to Phone") — `🆕 New` · `☁️ Medal-Cloud`
- [ ] **Medal Discord Bot / TikTok Direct Inbox / Social Share** — `🆕 New` · `☁️ Medal-Cloud`
- [ ] **Social Feed, Profiles, Chat/DMs, Stories, Friends, Game Pages & Year-in-Review Recap** — `🆕 New` · `☁️ Medal-Cloud`

---

## 13. Low-Resource & Rust Architecture Picks
*Based on our `rust-anything` + codebase performance audit (see [medal-re-and-rust-report.md](medal-re-and-rust-report.md)). Full Rust rewrite is **not recommended** — OBS (`obs64.exe`) accounts for ~58% of RAM and ~90% of buffering CPU.*

- [ ] **Option A1: Destroy/Lazy-Create Hidden `BrowserWindow` in Tray** *(reclaims ~100–200 MB idle RAM & ~1–2% CPU with zero risk to capture/hotkeys; 1–3 days)* — `⚡ High ROI`
- [ ] **Option A2: Optional "Auto-Sleep OBS When Paused" Setting** *(eliminates the 3.9–17.6% single-core OBS idle frame-loop floor when paused for N minutes)* — `⚡ High ROI`
- [ ] **Option B: Single `napi-rs` Rust Win32 Addon** *(replaces `koffi`, `get-windows`, `native-sound-mixer`, and `uiohook-napi` with one event-driven Rust crate — eliminates 3s/2s polling timers & simplifies Electron upgrades)* — `⚡ Medium ROI`
- [ ] **Native Rust Overlay Helper (like `medal-overlay.exe`)** *(only if you tick In-Game Overlay above — tiny Win32 + `tiny-skia` binary instead of a second Chromium window)* — `⚡ Low resource`
