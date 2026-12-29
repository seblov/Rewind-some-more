import type { ReactNode } from 'react'
import { Dialog as BaseDialog } from '@base-ui-components/react/dialog'
import { Keyboard, Layers, Play, Scissors, X, ZoomIn } from 'lucide-react'
import { Button } from './ui'

export interface EditorShortcutsModalProps {
  open: boolean
  onClose: () => void
}

interface ShortcutRow {
  /** Each entry is an alternative; each inner array is a key combo joined with "+". */
  combos: string[][]
  label: string
}

interface ShortcutGroup {
  title: string
  icon: ReactNode
  shortcuts: ShortcutRow[]
}

const PLAYBACK_SHORTCUTS: ShortcutGroup = {
  title: 'Playback',
  icon: <Play strokeWidth={1.75} aria-hidden="true" />,
  shortcuts: [
    { combos: [['Space']], label: 'Play / Pause' },
    { combos: [['←'], ['→']], label: 'Step one frame' },
    { combos: [['Shift', '←'], ['Shift', '→']], label: 'Jump one second' },
  ],
}

const TIMELINE_SHORTCUTS: ShortcutGroup = {
  title: 'Timeline & Cutting',
  icon: <Scissors strokeWidth={1.75} aria-hidden="true" />,
  shortcuts: [
    { combos: [['C'], ['Ctrl', 'K']], label: 'Split at playhead' },
    { combos: [['Delete']], label: 'Cut out selection or marked range' },
    { combos: [['Shift', 'Delete']], label: 'Lift selection (leave black gap)' },
    { combos: [['Ctrl', 'C']], label: 'Copy selected piece' },
    { combos: [['Ctrl', 'V']], label: 'Paste at playhead' },
    { combos: [['Ctrl', 'Z']], label: 'Undo' },
    { combos: [['Ctrl', 'Y']], label: 'Redo' },
    { combos: [['S']], label: 'Toggle snapping' },
    { combos: [['R']], label: 'Reset to the full clip' },
  ],
}

const ZOOM_SHORTCUTS: ShortcutGroup = {
  title: 'Zoom & Navigation',
  icon: <ZoomIn strokeWidth={1.75} aria-hidden="true" />,
  shortcuts: [
    { combos: [['Ctrl', 'Wheel']], label: 'Zoom timeline' },
    { combos: [['+'], ['-']], label: 'Zoom in / out' },
    { combos: [['0']], label: 'Fit timeline to width' },
  ],
}

const OVERLAY_SHORTCUTS: ShortcutGroup = {
  title: 'Overlays & Export',
  icon: <Layers strokeWidth={1.75} aria-hidden="true" />,
  shortcuts: [
    { combos: [['?']], label: 'Open / close this shortcuts sheet' },
    { combos: [['Esc']], label: 'Clear selection / dismiss overlays' },
  ],
}

function KeyCombo({ combo }: { combo: string[] }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      {combo.map((key, index) => (
        <span key={`${key}-${index}`} className="inline-flex items-center gap-0.5">
          {index > 0 ? (
            <span className="px-0.5 text-[10px] text-ink-faint" aria-hidden="true">
              +
            </span>
          ) : null}
          <kbd className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded border border-line-strong/70 bg-raised px-1.5 font-mono text-[10px] font-medium leading-none text-ink shadow-[0_1px_0_var(--color-line-strong)]">
            {key}
          </kbd>
        </span>
      ))}
    </span>
  )
}

function ShortcutGroupCard({ group }: { group: ShortcutGroup }) {
  return (
    <section className="rounded-lg border border-line bg-canvas/40">
      <header className="flex items-center gap-1.5 border-b border-line/70 px-3 py-2">
        <span className="text-ink-faint [&>svg]:h-3.5 [&>svg]:w-3.5">{group.icon}</span>
        <h3 className="label text-ink-muted">{group.title}</h3>
      </header>
      <ul className="divide-y divide-line/50 px-3 py-0.5">
        {group.shortcuts.map((row) => (
          <li key={row.label} className="flex min-h-8 items-center justify-between gap-3 py-1.5">
            <span className="min-w-0 text-[12px] leading-snug text-ink-muted">{row.label}</span>
            <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
              {row.combos.map((combo, index) => (
                <span key={index} className="inline-flex items-center gap-1">
                  {index > 0 ? (
                    <span className="text-[10px] text-ink-faint" aria-hidden="true">
                      /
                    </span>
                  ) : null}
                  <KeyCombo combo={combo} />
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Keyboard cheatsheet for the clip editor. Uses Base UI Dialog for the focus trap,
 * Escape-to-close, and focus restore, matching the other Rewind modals.
 */
export function EditorShortcutsModal({ open, onClose }: EditorShortcutsModalProps) {
  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-[2px]" />
        <BaseDialog.Popup
          aria-label="Editor keyboard shortcuts"
          onKeyDown={(e) => {
            if (e.key === '?') {
              e.preventDefault()
              onClose()
            }
          }}
          className="rise fixed left-1/2 top-1/2 z-[100] flex max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-[700px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-[var(--shadow-pop)] outline-none"
        >
          <header className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-raised text-accent-text">
              <Keyboard className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <BaseDialog.Title className="text-[13px] font-semibold text-ink">
                Editor Shortcuts
              </BaseDialog.Title>
              <BaseDialog.Description className="text-[11px] text-ink-faint">
                Keyboard cheatsheet for the Rewind clip editor.
              </BaseDialog.Description>
            </div>
            <Button variant="ghost" size="iconSm" onClick={onClose} aria-label="Close shortcuts" title="Close (Esc)">
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              <div className="space-y-3">
                <ShortcutGroupCard group={PLAYBACK_SHORTCUTS} />
                <ShortcutGroupCard group={ZOOM_SHORTCUTS} />
                <ShortcutGroupCard group={OVERLAY_SHORTCUTS} />
              </div>
              <ShortcutGroupCard group={TIMELINE_SHORTCUTS} />
            </div>
          </div>

          <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-4 py-2.5">
            <p className="min-w-0 flex-1 text-[11px] leading-snug text-ink-faint">
              Shortcuts are ignored while typing in a text field. Press{' '}
              <kbd className="inline-flex h-4 min-w-[1rem] items-center justify-center rounded border border-line-strong/70 bg-raised px-1 font-mono text-[10px] leading-none text-ink">
                ?
              </kbd>{' '}
              to toggle this sheet.
            </p>
            <Button variant="secondary" size="sm" onClick={onClose}>
              Close
            </Button>
          </footer>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
