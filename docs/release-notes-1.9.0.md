# Rewind 1.9.0

**A ground-up Apple HIG desktop UI overhaul — native typography, full Light & Dark Mode, sharper accessibility, cleaner Settings, and safer media editors.**

## Design & Accessibility Overhaul

- **Legible system typography**: Replaced Orbitron body text with a native desktop UI sans (`SF Pro Text` / `Segoe UI` / `Geist Variable`), keeping monospace strictly for tabular numerals and timecodes.
- **Light & Dark Mode**: Automatically follows your system appearance (`prefers-color-scheme`) across Graphite, Terminal, and Grotesk themes, alongside `prefers-contrast: more` and `prefers-reduced-transparency: reduce` support.
- **WCAG AA+ semantic contrast & hit targets**: Split accent/danger fill and text tokens for ≥ 4.5:1 contrast on tinted surfaces, bumped desktop icon controls to 28×28px, and restored consistent keyboard focus rings.

## Navigation, Chrome & Capture Deck

- **Settings overhaul**: Replaced the numbered `01`–`07` timeline spine with an icon sidebar, moved the active pane title and Back chevron into the titlebar, persisted the last-viewed pane, added `Ctrl+,` / `Cmd+,` to toggle Settings, and fixed the duplicate `Escape` handler.
- **Cleaner window chrome**: Removed the redundant bottom status strip and decorative grain wash, added a collapsible clips sidebar (`Ctrl+\`), upgraded `Clips | Screenshots` to an accessible segmented control, and moved titlebar popovers to accessible menu/outside-click behavior.
- **Capture deck & audio polish**: Side-by-side 28×28px buffer stepper buttons, inline disabled explanations (never hover-only), and a live percentage readout on the microphone strip.

## Media Editors & Overlays

- **In-app confirmation dialogs**: Replaced native `window.confirm()` dialogs with Rewind dialogs for discarding unsaved changes and replacing original files.
- **Screenshot editor**: Proper modal focus trap, Escape handling, dirty-state close guard, loading/error states, `Reset Adjustments`, and corrected `Apply Crop` / `Replace Original…` button hierarchy.
- **Clip editor**: Trailing primary `Save Copy` button, quieter `Replace Original…` action, plain-English save/error copy, `lucide-react` transport icons, and expanded timeline handle hit regions.
- **Notifications & recovery**: Removed the misleading spinner from completed toasts (with pause-on-hover) and enabled the 20-second stall retry button during cold boot.

## Also in this build

- Monotonic OBS IPC pipe IDs and cleanup on initialization failure (`86f18b7`).

## Assets

- `Rewind-1.9.0-setup.exe`, the per-user Windows installer. No admin required.
- `Rewind-1.9.0-setup.exe.blockmap`, required for in-app updates.
- `latest.yml`, the Windows update feed. Required for in-app updates.
- `Rewind-1.9.0-portable.zip`, unpack anywhere and run `Rewind.exe`.
