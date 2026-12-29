## Rewind 2.0.3

### Editor — Smooth Active-Word Subtitle Highlighting
- **Fixed skipped words in the editor preview:** The playback loop now updates the playhead at **~30 fps** (every 33 ms) instead of relying on HTML5 `<video>` `timeupdate` (~4 Hz / 250 ms), so short spoken words (120–180 ms) are never skipped.
- **Per-word highlighting in Full-mode exports:** Exported videos in `Full` subtitle mode now highlight each spoken word in sync with speech, matching the live preview 1:1.
