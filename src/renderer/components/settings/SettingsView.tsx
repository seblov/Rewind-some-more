import { useEffect, useState, type JSX, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ChevronLeft,
  Gauge,
  HardDrive,
  Keyboard,
  Monitor,
  Power,
  Sliders,
  Volume2,
  type LucideIcon,
} from 'lucide-react'
import { api, read } from '../../lib/api'
import { configQuery } from '../../lib/queries'
import { useObsStatus } from '../../lib/context'
import { Titlebar } from '../titlebar'
import { SETTINGS_SECTIONS, type SettingsSectionId } from '../settings'
import { cn } from '../ui'

const LAST_SECTION_KEY = 'rewind.settingsSection'

const SECTIONS: { id: SettingsSectionId; label: string; icon: LucideIcon }[] = [
  { id: 'capture', label: 'Capture', icon: Monitor },
  { id: 'audio', label: 'Audio', icon: Volume2 },
  { id: 'encoder', label: 'Encoder', icon: Gauge },
  { id: 'profiles', label: 'Profiles', icon: Sliders },
  { id: 'storage', label: 'Storage', icon: HardDrive },
  { id: 'hotkeys', label: 'Hotkeys', icon: Keyboard },
  { id: 'system', label: 'System', icon: Power },
]

function readLastSection(): SettingsSectionId {
  try {
    const saved = window.localStorage.getItem(LAST_SECTION_KEY)
    if (saved && saved in SETTINGS_SECTIONS) return saved as SettingsSectionId
  } catch {
    /* ignore storage errors */
  }
  return 'capture'
}

/** Escape must not fight a field the user is typing in. */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable
}

/**
 * Settings window view.
 *
 * Follows macOS Settings conventions: icon-labelled sidebar panes, titlebar
 * reflects the active pane with a leading Back chevron, restores the last-viewed
 * pane, and keeps arrow-key navigation scoped to the sidebar.
 */
export function SettingsView({ onBack, initialSection }: { onBack: () => void; initialSection?: string }) {
  const [active, setActive] = useState<SettingsSectionId>(() =>
    initialSection && initialSection in SETTINGS_SECTIONS
      ? (initialSection as SettingsSectionId)
      : readLastSection(),
  )
  const { status } = useObsStatus()
  const { data: config } = useQuery(configQuery)
  const { data: codec } = useQuery({ queryKey: ['vitals', 'codec'], queryFn: () => read(api.getVideoCodec(), '') })
  const { data: quality } = useQuery({ queryKey: ['vitals', 'quality'], queryFn: () => read(api.getVisualQuality(), '') })
  const { data: resolution } = useQuery({
    queryKey: ['vitals', 'resolution'],
    queryFn: () => read(api.getOutputResolution(), 'native'),
  })
  const [vendor, setVendor] = useState<string>('')

  useEffect(() => {
    try {
      window.localStorage.setItem(LAST_SECTION_KEY, active)
    } catch {
      /* ignore */
    }
  }, [active])

  useEffect(() => {
    void api.getActiveEncoderVendor().then((res) => {
      if (res.success && typeof res.data === 'string') setVendor(res.data)
    })
  }, [])

  // Sole owner of Escape in Settings: yields to open menus, listboxes, or dialogs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isTypingTarget(e.target)) return
      if (document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]')) return
      onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack])

  const onNavKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    const index = SECTIONS.findIndex((s) => s.id === active)
    let next = -1
    if (e.key === 'ArrowDown') next = Math.min(index + 1, SECTIONS.length - 1)
    else if (e.key === 'ArrowUp') next = Math.max(index - 1, 0)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = SECTIONS.length - 1
    if (next < 0) return
    e.preventDefault()
    const target = SECTIONS[next]
    setActive(target.id)
    const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-section="${target.id}"]`)
    btn?.focus()
  }

  const activeSection = SECTIONS.find((s) => s.id === active) ?? SECTIONS[0]
  const parts = SETTINGS_SECTIONS[active] as unknown as Array<() => JSX.Element>

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-canvas">
      <Titlebar
        title={activeSection.label}
        inSettings
        leading={
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to capture panel"
            title="Back (Esc)"
            className="-ml-1.5 flex h-7 w-7 items-center justify-center rounded text-ink-muted transition-colors hover:bg-raised hover:text-ink"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
          </button>
        }
      />

      <div className="flex min-h-0 flex-1">
        <nav
          data-testid="settings-spine"
          aria-label="Settings sections"
          onKeyDown={onNavKeyDown}
          className="w-[188px] shrink-0 overflow-y-auto border-r border-line px-2.5 py-3 max-[640px]:w-14 max-[640px]:px-1.5"
        >
          <ul className="flex flex-col gap-0.5">
            {SECTIONS.map((section) => {
              const current = section.id === active
              const Icon = section.icon
              return (
                <li key={section.id}>
                  <button
                    type="button"
                    data-testid={`settings-nav-${section.id}`}
                    data-section={section.id}
                    aria-current={current ? 'page' : undefined}
                    title={section.label}
                    onClick={() => setActive(section.id)}
                    className={cn(
                      'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left transition-colors max-[640px]:justify-center max-[640px]:px-0',
                      current ? 'bg-raised text-ink font-medium' : 'text-ink-muted hover:bg-raised/60 hover:text-ink',
                    )}
                  >
                    <Icon
                      className={cn('h-4 w-4 shrink-0', current ? 'text-accent-text' : 'text-ink-faint')}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span className="truncate text-[0.8125rem] max-[640px]:hidden">{section.label}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>

        <main data-testid="settings-content" className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="mx-auto max-w-2xl space-y-4">
            {/* Compact live pipeline summary — replaces the old bottom footer strip. */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink-muted">
              <span className="tabular font-medium text-ink">
                {vendor || 'Encoder'}
                {codec ? ` · ${String(codec)}` : ''}
                {quality ? ` · ${String(quality)}` : ''}
              </span>
              <span aria-hidden="true" className="text-line-strong">·</span>
              <span className="tabular">
                {config?.fps ? `${config.fps} fps` : '—'}
                {config?.fpsActual && config.fpsActual !== config.fps ? ` (${config.fpsActual} live)` : ''}
              </span>
              <span aria-hidden="true" className="text-line-strong">·</span>
              <span className="tabular">{resolution ?? 'native'}</span>
              <span aria-hidden="true" className="text-line-strong">·</span>
              <span className="tabular">{config?.bufferDuration ?? 60}s buffer</span>
              <span className="ml-auto flex items-center gap-1.5 font-medium capitalize">
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-2 w-2 rounded-full',
                    status === 'ready' ? 'bg-accent' : status === 'error' ? 'bg-danger' : 'bg-ink-faint',
                  )}
                />
                <span className={status === 'error' ? 'text-danger-text' : 'text-ink-muted'}>{status}</span>
              </span>
            </div>

            {parts.map((Section, i) => (
              <Section key={i} />
            ))}
          </div>
        </main>
      </div>
    </div>
  )
}
