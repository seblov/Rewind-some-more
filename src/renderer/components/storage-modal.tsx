import { useCallback, useState } from 'react'
import { Dialog as BaseDialog } from '@base-ui-components/react/dialog'
import { HardDrive, Loader2, Sparkles, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { formatBytes, messageOf } from '../lib/api'
import { Button } from './ui'
import type { StorageUsage } from '@shared/types.js'

/** A storage category that can be drilled into from the breakdown modal. */
export type StorageCategory = 'clips' | 'recordings' | 'compressed' | 'screenshots' | 'trash' | 'temp'

export interface StorageModalProps {
  open?: boolean
  usage: StorageUsage | null
  onClose: () => void
  onNavigate?: (section: StorageCategory) => void
  onPurgeTemp?: () => Promise<void>
  onEmptyTrash?: () => Promise<void>
  trashCount?: number
}

type RowKey = StorageCategory | 'free'

/**
 * Segment colors. Categories use fixed hues so the stacked bar stays readable
 * in both appearances; Free Space follows the theme line token so it reads as
 * empty track rather than another kind of file.
 */
const COLORS: Record<RowKey, string> = {
  clips: '#8b5cf6',
  recordings: '#3b82f6',
  compressed: '#14b8a6',
  screenshots: '#f59e0b',
  trash: '#ef4444',
  temp: '#ec4899',
  free: 'var(--color-line-strong)',
}

interface Row {
  key: RowKey
  label: string
  bytes: number
  files?: number
  navigable: boolean
  detail?: string
}

/** Unlike `formatBytes`, shows an exact zero as 0kb. */
function size(bytes: number): string {
  return bytes > 0 ? formatBytes(bytes) : '0kb'
}

function fileCount(files: number): string {
  return `${files} file${files === 1 ? '' : 's'}`
}

export function StorageModal({
  open = true,
  usage,
  onClose,
  onNavigate,
  onPurgeTemp,
  onEmptyTrash,
  trashCount = 0,
}: StorageModalProps) {
  const [busy, setBusy] = useState<'temp' | 'trash' | null>(null)
  const [confirmTrash, setConfirmTrash] = useState(false)

  const runPurge = useCallback(async () => {
    if (!onPurgeTemp || busy) return
    setBusy('temp')
    try {
      await onPurgeTemp()
      toast.success('Temporary files cleared')
    } catch (e) {
      toast.error(messageOf(e, 'Could not purge temporary files'))
    } finally {
      setBusy(null)
    }
  }, [busy, onPurgeTemp])

  const runEmptyTrash = useCallback(async () => {
    if (!onEmptyTrash || busy) return
    setBusy('trash')
    try {
      await onEmptyTrash()
      toast.success('Trash emptied')
    } catch (e) {
      toast.error(messageOf(e, 'Could not empty trash'))
    } finally {
      setBusy(null)
    }
  }, [busy, onEmptyTrash])

  const clipsBytes = usage?.clipsBytes ?? 0
  const recordingsBytes = usage?.recordingsBytes ?? 0
  const compressedBytes = usage?.compressedBytes ?? 0
  const screenshotsBytes = usage?.screenshotsBytes ?? 0
  const trashBytes = usage?.trashBytes ?? 0
  const tempBytes = usage?.tempBytes ?? 0
  const freeBytes = usage?.freeBytes ?? 0
  const totalBytes = usage?.totalBytes ?? 0
  const trashFiles = usage?.trashFiles ?? trashCount

  const usedBytes = clipsBytes + recordingsBytes + compressedBytes + screenshotsBytes + trashBytes + tempBytes
  const usedPct = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : 0

  const rows: Row[] = usage
    ? [
        { key: 'clips', label: 'Clips', bytes: clipsBytes, files: usage.clipsFiles, navigable: true },
        { key: 'recordings', label: 'Recordings', bytes: recordingsBytes, files: usage.recordingsFiles, navigable: true },
        { key: 'compressed', label: 'Compressed', bytes: compressedBytes, files: usage.compressedFiles, navigable: true },
        { key: 'screenshots', label: 'Screenshots', bytes: screenshotsBytes, files: usage.screenshotsFiles, navigable: true },
        { key: 'trash', label: 'Trash', bytes: trashBytes, files: trashFiles, navigable: true },
        { key: 'temp', label: 'Temp / Cache', bytes: tempBytes, files: usage.tempFiles ?? 0, navigable: false },
        {
          key: 'free',
          label: 'Free Space',
          bytes: freeBytes,
          navigable: false,
          detail: totalBytes > 0 ? `of ${size(totalBytes)} total` : 'Drive capacity unavailable',
        },
      ]
    : []

  const segments = rows.filter((row) => row.bytes > 0)
  const canPurge = !!usage && !!onPurgeTemp && tempBytes > 0 && busy === null
  const canEmptyTrash = !!usage && !!onEmptyTrash && (trashBytes > 0 || trashFiles > 0) && busy === null

  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next || busy) return
        onClose()
      }}
    >
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-[2px]" />
        <BaseDialog.Popup className="rise fixed left-1/2 top-1/2 z-[100] max-h-[90vh] w-[calc(100vw-32px)] max-w-[600px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-line bg-surface p-4 shadow-[var(--shadow-pop)] outline-none">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                <HardDrive className="h-4 w-4" strokeWidth={1.5} />
              </span>
              <div className="min-w-0">
                <BaseDialog.Title className="text-[13px] font-semibold">Storage</BaseDialog.Title>
                <p className="tabular truncate text-[11px] text-ink-faint">
                  {usage
                    ? totalBytes > 0
                      ? `${size(freeBytes)} free of ${size(totalBytes)}${usedPct > 0 ? ` · ${usedPct}% used by Rewind` : ''}`
                      : 'Drive capacity unavailable'
                    : 'Measuring your library…'}
                </p>
              </div>
            </div>
            <Button variant="ghost" size="iconSm" onClick={onClose} disabled={busy !== null} aria-label="Close storage" title="Close">
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            </Button>
          </div>

          {usage ? (
            <>
              <div className="mt-4">
                <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-ink-faint">
                  <span>Library breakdown</span>
                  <span className="tabular">{size(usedBytes)} in Rewind files</span>
                </div>
                <div
                  role="img"
                  aria-label={`Storage breakdown: ${rows.map((row) => `${row.label} ${size(row.bytes)}`).join(', ')}`}
                  className="flex h-4 w-full gap-[2px] overflow-hidden rounded-full bg-canvas/60 ring-1 ring-line"
                >
                  {segments.length > 0 ? (
                    segments.map((row) => (
                      <div
                        key={row.key}
                        title={`${row.label}: ${size(row.bytes)}${row.files !== undefined ? ` (${fileCount(row.files)})` : ''}`}
                        className="h-full min-w-[3px] transition-[flex-grow] duration-300"
                        style={{ flexGrow: row.bytes, flexBasis: 0, backgroundColor: COLORS[row.key] }}
                      />
                    ))
                  ) : (
                    <div className="h-full flex-1 bg-raised" />
                  )}
                </div>
              </div>

              <div className="mt-3 divide-y divide-line/70 overflow-hidden rounded-lg border border-line bg-canvas/40">
                {rows.map((row) => (
                  <div key={row.key} className="flex items-center gap-2.5 px-3 py-2">
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                      style={{ backgroundColor: COLORS[row.key] }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-medium">{row.label}</div>
                      <div className="truncate text-[10px] text-ink-faint">
                        {row.detail ?? (row.files !== undefined ? fileCount(row.files) : '')}
                      </div>
                    </div>
                    <span className="tabular w-16 shrink-0 text-right text-[12px] text-ink">{size(row.bytes)}</span>
                    <div className="flex w-[52px] shrink-0 justify-end">
                      {row.navigable && onNavigate ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-[11px]"
                          title={`View ${row.label.toLowerCase()}`}
                          onClick={() => onNavigate(row.key as StorageCategory)}
                        >
                          View
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="mt-4 flex items-center justify-center gap-2 rounded-lg border border-line bg-raised/40 px-3 py-10 text-[12px] text-ink-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-ink-faint" />
              Measuring storage…
            </div>
          )}

          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              disabled={!canPurge}
              onClick={() => void runPurge()}
              title="Delete temporary previews and cached thumbnails"
            >
              {busy === 'temp' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              {busy === 'temp' ? 'Purging…' : `Purge Temp & Cache${tempBytes > 0 ? ` (${size(tempBytes)})` : ''}`}
            </Button>
            {confirmTrash ? (
              <div className="flex flex-1 items-center gap-1.5">
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setConfirmTrash(false)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  className="flex-1"
                  disabled={!canEmptyTrash}
                  onClick={() => {
                    setConfirmTrash(false)
                    void runEmptyTrash()
                  }}
                >
                  Confirm Empty Trash
                </Button>
              </div>
            ) : (
              <Button
                variant={trashBytes > 0 || trashFiles > 0 ? 'dangerOutline' : 'outline'}
                size="sm"
                className="flex-1"
                disabled={!canEmptyTrash}
                onClick={() => setConfirmTrash(true)}
                title="Permanently delete everything in Trash"
              >
                {busy === 'trash' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                {busy === 'trash' ? 'Emptying…' : `Empty Trash${trashBytes > 0 ? ` (${size(trashBytes)})` : ''}`}
              </Button>
            )}
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-ink-faint">
            Temporary previews and cached thumbnails can be regenerated. Emptying Trash permanently deletes those
            clips.
          </p>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
