## Rewind 2.0.1

### Auto-Subtitles Engine Upgrade — NVIDIA Parakeet TDT 0.6B v3
- **Replaced Windows SAPI fallback with NVIDIA Parakeet TDT 0.6B v3 (int8)** via `sherpa-onnx` for dramatically higher transcription accuracy on gaming/Discord audio across 25 European languages (including English).
- **One-time automatic download (~496 MB)** on first subtitle generation into Rewind's local data folder with live download progress in the Subtitles panel — keeps the installer small and uses **0 MB idle RAM** (runs on-demand and exits immediately).
- **Tighter per-word timestamps** preserved in both **Sentence** and **Single-Word** modes so active-word karaoke animations (`Pop`, `Rotate`, `Wiggle`, `Partial`/`Full`) lock accurately to speech.
- **Automatic 60-second chunking** for clips longer than 90 seconds to keep peak RAM low.
- Added a live **Parakeet readiness indicator** (`Ready · 0 MB idle` / `~496 MB 1st run`) in the Editor's Subtitles panel.
