## Rewind 2.0.4

### Editor — Speech Model Picker (Parakeet v2/v3 + Whisper Large v3 Turbo)
- Added a **Speech Model** dropdown right inside the Subtitles tab so you can pick the best local engine per clip:
  - **English-only (faster & more accurate)** — NVIDIA Parakeet TDT 0.6B v2 (int8)
  - **Multi-language · 25 EU (fast)** — NVIDIA Parakeet TDT 0.6B v3 (int8)
  - **Multi-language · 99 langs (slower, widest)** — OpenAI Whisper Large v3 Turbo (`q5_0`, `whisper.cpp`) with per-token `-ojf` timestamps for active-word highlighting
- Each model auto-downloads once on first use into `<userData>/stt/` with live progress and a per-model readiness indicator (`Ready` vs download size), keeping **0 MB idle RAM** when not transcribing.
- Remembers your last selected model automatically.
