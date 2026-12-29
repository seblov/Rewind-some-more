import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutGrid, PanelRight } from 'lucide-react'
import { api, read } from '../lib/api'
import { QK, bufferActiveQuery, clipsQuery, configQuery, screenshotsQuery, sourceNameQuery } from '../lib/queries'
import { useBackgroundAction, useObsStatus } from '../lib/context'
import { useClipEvents, useProfileEvents } from '../lib/hooks'
import { Titlebar } from '../components/titlebar'
import { Deck } from '../components/deck'
import { Rail } from '../components/rail'
import { LibraryView } from '../components/library'
import { ScreenshotEditor } from '../components/screenshot-editor'
import { Button, cn } from '../components/ui'
import type { ScreenshotInfo } from '@shared/types.js'
type View = 'clips' | 'screenshots'

// The rail is a resizable column. Its width is a view preference, like the
// window's own bounds, so it lives in the renderer and survives restarts. The
// bounds keep the deck's control strip legible and the rail wide enough for a
// card; the ceiling is measured at drag time because the window can shrink.
const RAIL_DEFAULT = 340
const RAIL_MIN = 260
const RAIL_MAX = 480
const DECK_MIN = 460
const RAIL_STEP = 16
const RAIL_WIDTH_KEY = 'rewind.railWidth'

/** Stored rail width, or the default when nothing usable is stored. */
function readRailWidth(): number {
  try {
    const stored = Number(window.localStorage.getItem(RAIL_WIDTH_KEY))
    return Number.isFinite(stored) && stored > 0 ? stored : RAIL_DEFAULT
  } catch {
    return RAIL_DEFAULT
  }
}

/**
 * The rail width a window this wide can actually show. The deck's floor wins over
 * a fixed ceiling, so on a narrow window the rail gives way rather than the deck's
 * control strip crowding.
 */
function clampRail(width: number, total: number): number {
  const ceiling = Math.max(RAIL_MIN, Math.min(RAIL_MAX, total - DECK_MIN))
  return Math.round(Math.min(Math.max(width, RAIL_MIN), ceiling))
}

/** Unwraps an IPC envelope, throwing its error so callers can catch uniformly. */
async function expect<T>(p: Promise<{ success: boolean; data?: T; error?: string; code?: string }>, fallback: string): Promise<T> {
  const res = await p
  // Carry the code through. `isRecoverable` (lib/context.tsx) offers a Retry for a
  // wedged engine, and a plain Error drops the one field that decision reads.
  if (!res.success) throw Object.assign(new Error(res.error || fallback), { code: res.code })
  return res.data as T
}

/**
 * The main window.
 *
 * Two panes under one custom bar: the capture deck on the left (fluid) and the
 * clips rail on the right (resizable, 340 by default). The divider between them
 * drags the split. Everything is local — Rewind has no account, no sync state and
 * no network calls.
 *
 * This component owns the state both panes share: the buffer, the save
 * gestures, the current media view and the last-saved timestamp the rail
 * animates from.
 */
export function MainView() {
  const client = useQueryClient()
  const { status, message } = useObsStatus()
  const { runAction } = useBackgroundAction()

  const [view, setView] = useState<View>('clips')
  const [isSaving, setIsSaving] = useState(false)
  const [isCapturing, setIsCapturing] = useState(false)
  const [lastSaved, setLastSaved] = useState<number | null>(null)
  const [bufferBusy, setBufferBusy] = useState(false)
  // The width the user chose is the preference; what is drawn is that preference
  // clamped to the window. Deriving rather than overwriting means a temporarily
  // narrow window (or a blip while it starts) cannot quietly eat the choice.
  const [preferredRail, setPreferredRail] = useState(readRailWidth)
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [editingShot, setEditingShot] = useState<ScreenshotInfo | null>(null)
  const [paneSpace, setPaneSpace] = useState(() => window.innerWidth)
  const [resizing, setResizing] = useState(false)
  const panesRef = useRef<HTMLDivElement | null>(null)

  const railWidth = clampRail(preferredRail, paneSpace)

  // Cmd/Ctrl+\ toggles the clips sidebar, matching desktop split-view conventions.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        setRailCollapsed((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Measured, not inferred: the row reports its own width and re-reports whenever
  // it changes, which is what keeps the split inside the current window.
  useEffect(() => {
    const el = panesRef.current
    if (!el) return
    const measure = () => setPaneSpace(el.clientWidth || window.innerWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // The drag listens on the window, not the handle, so the pointer may leave the
  // 8px strip without the split stalling.
  const startRailDrag = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      const startX = e.clientX
      const startWidth = railWidth
      setResizing(true)
      const move = (ev: PointerEvent) =>
        setPreferredRail(clampRail(startWidth - (ev.clientX - startX), paneSpace))
      const stop = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', stop)
        window.removeEventListener('pointercancel', stop)
        setResizing(false)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', stop)
      window.addEventListener('pointercancel', stop)
    },
    [railWidth, paneSpace],
  )

  const nudgeRail = useCallback(
    (delta: number) => setPreferredRail(clampRail(railWidth + delta, paneSpace)),
    [railWidth, paneSpace],
  )

  // Remembered across restarts; a preference we cannot store is not worth an error.
  useEffect(() => {
    try {
      window.localStorage.setItem(RAIL_WIDTH_KEY, String(preferredRail))
    } catch {
      /* no storage: the default stands */
    }
  }, [preferredRail])

  // While dragging, the split owns the cursor and nothing underneath may select.
  useEffect(() => {
    if (!resizing) return
    const previous = document.body.style.userSelect
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    return () => {
      document.body.style.userSelect = previous
      document.body.style.cursor = ''
    }
  }, [resizing])

  const { data: config } = useQuery(configQuery)
  const { data: source } = useQuery(sourceNameQuery)
  const { data: bufferState } = useQuery(bufferActiveQuery)
  const { data: clips = [] } = useQuery({ ...clipsQuery, enabled: libraryOpen })
  const { data: screenshots = [] } = useQuery({ ...screenshotsQuery, enabled: libraryOpen })
  const { data: storageUsage } = useQuery({
    queryKey: QK.setting('storage-usage'),
    queryFn: () => read(api.getStorageUsage(), null),
    enabled: libraryOpen,
  })
  const { data: discordCfg } = useQuery({
    queryKey: ['discordSettings'],
    queryFn: () => read(api.getDiscordSettings(), { rpcEnabled: false, webhookUrl: '' }),
    enabled: libraryOpen,
  })
  const bufferActive = bufferState?.active ?? false

  useClipEvents(() => setLastSaved(Date.now()))
  // A profile switched by the hotkey happens in the main process; the panel has to be
  // told, or it keeps showing the old chip.
  useProfileEvents()

  const saveClip = useCallback(() => {
    if (isSaving) return
    setIsSaving(true)
    void runAction(async () => {
      try {
        await expect(api.saveReplay(), 'Failed to save clip')
        setLastSaved(Date.now())
      } finally {
        setIsSaving(false)
      }
    }).then((ran) => {
      // `runAction` drops a call while another action is in flight, and it drops it
      // before running anything -- so the `finally` above never runs and the button
      // would stay busy until the window reloaded.
      if (!ran) setIsSaving(false)
    })
  }, [isSaving, runAction])

  const takeScreenshot = useCallback(() => {
    if (isCapturing) return
    setIsCapturing(true)
    void runAction(async () => {
      try {
        await expect(api.takeScreenshot(), 'Failed to take screenshot')
      } finally {
        setIsCapturing(false)
      }
    }).then((ran) => {
      if (!ran) setIsCapturing(false)
    })
  }, [isCapturing, runAction])

  // Both handlers go through one call so the button and the state can never
  // disagree: the query is refetched from the engine's own answer rather than
  // from an optimistic guess.
  const setBuffer = useCallback(
    async (active: boolean) => {
      if (bufferBusy) return
      setBufferBusy(true)
      try {
        await runAction(async () => {
          const res = await api.setReplayBufferActive(active)
          if (!res.success) throw new Error(res.error)
        })
      } finally {
        await client.invalidateQueries({ queryKey: ['buffer-active'] })
        setBufferBusy(false)
      }
    },
    [bufferBusy, runAction, client],
  )

  // Changes the rolling window. The deck's limit chips call this once per click,
  // and the config query is refetched so the strip shows what the engine accepted.
  const setBufferSeconds = useCallback(
    async (seconds: number) => {
      await runAction(async () => {
        const res = await api.setBufferDuration(seconds)
        if (!res.success) throw new Error(res.error)
      })
      await client.invalidateQueries({ queryKey: QK.config })
    },
    [runAction, client],
  )

  const openFolder = useCallback(() => {
    void runAction(async () => {
      const res = await api.openFolder()
      if (!res.success) throw new Error(res.error)
    })
  }, [runAction])

  if (libraryOpen) {
    return (
      <div className="relative flex h-full flex-col overflow-hidden">
        <Titlebar
          title="Library"
          trailing={
            <button
              type="button"
              onClick={() => setLibraryOpen(false)}
              title="Back to Capture Deck"
              className="flex h-7 items-center gap-1.5 rounded px-2 text-xs text-ink-muted transition-colors hover:bg-raised hover:text-ink"
            >
              Deck
            </button>
          }
        />
        <div className="min-h-0 flex-1 overflow-hidden">
          <LibraryView
            clips={clips}
            screenshots={screenshots}
            storageUsage={storageUsage}
            discordWebhookConfigured={Boolean(discordCfg?.webhookUrl)}
            onOpenEditor={(clip) => void api.openClipEditor(clip.path)}
            onOpenScreenshot={(shot) => setEditingShot(shot)}
            onRenameClip={async (clip, newName) => {
              await expect(api.renameClip(clip.path, newName), 'Failed to rename clip')
              await client.invalidateQueries({ queryKey: QK.clips })
            }}
            onDeleteClip={async (clip) => {
              await expect(api.deleteClip(clip.path, 'local'), 'Failed to delete clip')
              await client.invalidateQueries({ queryKey: QK.clips })
            }}
            onTrashClip={async (clip) => {
              await expect(api.trashClip(clip.path), 'Failed to move clip to trash')
              await client.invalidateQueries({ queryKey: QK.clips })
            }}
            onRestoreClip={async (clip) => {
              await expect(api.restoreClip(clip.path), 'Failed to restore clip')
              await client.invalidateQueries({ queryKey: QK.clips })
            }}
            onEmptyTrash={async () => {
              await expect(api.emptyTrash(), 'Failed to empty trash')
              await client.invalidateQueries({ queryKey: QK.clips })
            }}
            onToggleFavorite={async (clip, fav) => {
              await expect(api.setClipFavorite(clip.path, fav), 'Failed to update favorite')
              await client.invalidateQueries({ queryKey: QK.clips })
            }}
            onUpdateTags={async (clip, tags) => {
              await expect(api.setClipTags(clip.path, tags), 'Failed to update tags')
              await client.invalidateQueries({ queryKey: QK.clips })
            }}
            onShowInFolder={(clip) => void api.showClipInFolder(clip.path)}
            onCopyClip={(clip) => void api.copyClip(clip.path)}
            onShareWebhook={async (clip) => {
              await expect(api.shareClipToDiscordWebhook(clip.path), 'Failed to share to Discord')
            }}
            onStartDrag={(clipPath) => api.startClipDrag(clipPath)}
            onPurgeTemp={async () => {
              await expect(api.purgeTempFiles(), 'Failed to purge temp files')
              await client.invalidateQueries({ queryKey: QK.setting('storage-usage') })
            }}
            onClose={() => setLibraryOpen(false)}
          />
        </div>
        {editingShot ? (
          <ScreenshotEditor
            shot={editingShot}
            onClose={() => {
              setEditingShot(null)
              void client.invalidateQueries({ queryKey: QK.screenshots })
            }}
          />
        ) : null}
      </div>
    )
  }

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <Titlebar
        trailing={
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="open-library"
              onClick={() => setLibraryOpen(true)}
              aria-label="Open Full Library"
              title="Open Full Library (Search, Timeline, Theater Player & Storage)"
              className="flex h-7 items-center gap-1 rounded px-2 text-xs text-ink-muted transition-colors hover:bg-raised hover:text-ink"
            >
              <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span className="max-[640px]:hidden">Library</span>
            </button>
            <button
              type="button"
              data-testid="toggle-rail"
              onClick={() => setRailCollapsed((v) => !v)}
              aria-pressed={!railCollapsed}
              aria-label={railCollapsed ? 'Show clips sidebar' : 'Hide clips sidebar'}
              title={railCollapsed ? 'Show Clips Sidebar (Ctrl+\\)' : 'Hide Clips Sidebar (Ctrl+\\)'}
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded transition-colors hover:bg-raised hover:text-ink',
                railCollapsed ? 'text-ink-faint' : 'text-ink-muted',
              )}
            >
              <PanelRight className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        }
      />

      <div ref={panesRef} className="flex min-h-0 flex-1">
        {/* The deck: the buffer dial, the capture actions and the buffer limit. */}
        <div data-testid="deck-pane" className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <Deck
            bufferActive={bufferActive}
            bufferBusy={bufferBusy}
            startedAt={bufferState?.startedAt ?? 0}
            duration={config?.bufferDuration ?? 60}
            saving={isSaving}
            capturing={isCapturing}
            pulseKey={lastSaved ?? 0}
            sourceName={source?.name ?? ''}
            onToggleBuffer={() => void setBuffer(!bufferActive)}
            onSaveClip={saveClip}
            onScreenshot={takeScreenshot}
            onSetBufferSeconds={setBufferSeconds}
          />

          {status === 'error' ? (
            <div className="mx-4 mb-3 flex items-start gap-2.5 rounded-lg border border-danger/35 bg-danger-soft px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-danger-text">Recording Not Ready</p>
                <p className="mt-0.5 text-xs text-ink-muted">{message ?? 'Recording failed to start.'}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void runAction(async () => {
                    const res = await api.retryOBSInit()
                    if (!res.success) throw new Error(res.error)
                  })
                }
              >
                Retry
              </Button>
            </div>
          ) : null}
        </div>

        {!railCollapsed ? (
          <>
            {/* The divider: drag it to trade width between the deck and the rail. */}
            <div
              data-testid="pane-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the clips panel"
              aria-valuenow={railWidth}
              aria-valuemin={RAIL_MIN}
              aria-valuemax={RAIL_MAX}
              tabIndex={0}
              title="Drag to resize · double-click to reset"
              onPointerDown={startRailDrag}
              onDoubleClick={() => setPreferredRail(RAIL_DEFAULT)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault()
                  nudgeRail(RAIL_STEP)
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault()
                  nudgeRail(-RAIL_STEP)
                } else if (e.key === 'Home') {
                  e.preventDefault()
                  setPreferredRail(RAIL_DEFAULT)
                }
              }}
              className="group relative flex w-2 shrink-0 cursor-col-resize items-center justify-center before:absolute before:-inset-x-1.5 before:inset-y-0"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors',
                  resizing ? 'bg-accent' : 'bg-line group-hover:bg-line-strong group-focus-visible:bg-accent',
                )}
              />
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute left-1/2 top-1/2 h-8 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity',
                  resizing
                    ? 'bg-accent opacity-100'
                    : 'bg-line-strong opacity-40 group-hover:opacity-100 group-focus-visible:opacity-100',
                )}
              />
            </div>

            {/* The rail: the only scrolling column in the panel. */}
            <aside
              data-testid="rail-pane"
              style={{ width: railWidth }}
              className="flex shrink-0 flex-col overflow-hidden px-3 pb-3 pt-2"
            >
              <Rail
                view={view}
                onViewChange={setView}
                onOpenFolder={openFolder}
                lastSavedAt={lastSaved}
                railWidth={railWidth}
                bufferActive={bufferActive}
              />
            </aside>
          </>
        ) : null}
      </div>
    </div>
  )
}
