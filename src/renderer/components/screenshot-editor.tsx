import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Dialog as BaseDialog } from '@base-ui-components/react/dialog'
import { Crop, RotateCcw, X } from 'lucide-react'
import { api, unwrap } from '../lib/api'
import { QK } from '../lib/queries'
import { Button, CenteredSpinner, Dialog } from './ui'
import type { ScreenshotInfo } from '@shared/types.js'

type Rect = { x0: number; y0: number; x1: number; y1: number }

/**
 * Screenshot editor: crop plus brightness/contrast/saturation.
 *
 * Uses Base UI Dialog for focus trapping, aria-modal, and Escape handling.
 * Protects against accidental data loss with an in-app confirmation dialog
 * before discarding unsaved edits or replacing the original PNG.
 */
export function ScreenshotEditor({ shot, onClose }: { shot: ScreenshotInfo; onClose: () => void }) {
  const client = useQueryClient()
  const displayRef = useRef<HTMLCanvasElement | null>(null)
  const originalRef = useRef<HTMLCanvasElement | null>(null)
  const [working, setWorking] = useState<HTMLCanvasElement | null>(null)
  const [cropped, setCropped] = useState(false)
  const [brightness, setBrightness] = useState(100)
  const [contrast, setContrast] = useState(100)
  const [saturation, setSaturation] = useState(100)
  const [cropMode, setCropMode] = useState(false)
  const [sel, setSel] = useState<Rect | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmOverwrite, setConfirmOverwrite] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const dragRef = useRef(false)

  const {
    data: dataUrl,
    isLoading,
    error: loadError,
  } = useQuery({
    queryKey: ['screenshot-data', shot.path],
    queryFn: () => unwrap(api.getScreenshotData(shot.path)),
    staleTime: Infinity,
    retry: false,
  })

  useEffect(() => {
    if (!dataUrl) return
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      c.getContext('2d')?.drawImage(img, 0, 0)
      originalRef.current = c
      setWorking(c)
      setCropped(false)
    }
    img.src = dataUrl
  }, [dataUrl])

  useEffect(() => {
    const shown = displayRef.current
    if (!shown || !working) return
    shown.width = working.width
    shown.height = working.height
    shown.getContext('2d')?.drawImage(working, 0, 0)
  }, [working])

  const adjustmentsChanged = brightness !== 100 || contrast !== 100 || saturation !== 100
  const dirty = cropped || adjustmentsChanged
  const filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`

  const requestClose = useCallback(() => {
    if (saving) return
    if (cropMode) {
      setCropMode(false)
      setSel(null)
      return
    }
    if (dirty) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }, [cropMode, dirty, onClose, saving])

  const applyCrop = useCallback(() => {
    const shown = displayRef.current
    if (!working || !shown || !sel) return
    const displayed = shown.getBoundingClientRect()
    if (displayed.width === 0) return
    const scale = working.width / displayed.width
    const x = Math.max(0, Math.floor(Math.min(sel.x0, sel.x1) * scale))
    const y = Math.max(0, Math.floor(Math.min(sel.y0, sel.y1) * scale))
    const w = Math.min(working.width - x, Math.floor(Math.abs(sel.x1 - sel.x0) * scale))
    const h = Math.min(working.height - y, Math.floor(Math.abs(sel.y1 - sel.y0) * scale))
    if (w < 1 || h < 1) {
      setSel(null)
      return
    }
    const next = document.createElement('canvas')
    next.width = w
    next.height = h
    next.getContext('2d')?.drawImage(working, x, y, w, h, 0, 0, w, h)
    setWorking(next)
    setSel(null)
    setCropMode(false)
    setCropped(true)
  }, [sel, working])

  const revertCrop = useCallback(() => {
    if (!originalRef.current) return
    setWorking(originalRef.current)
    setSel(null)
    setCropMode(false)
    setCropped(false)
  }, [])

  const resetAdjustments = useCallback(() => {
    setBrightness(100)
    setContrast(100)
    setSaturation(100)
  }, [])

  const save = useCallback(async () => {
    if (!working || saving) return
    setSaving(true)
    setError(null)
    try {
      const out = document.createElement('canvas')
      out.width = working.width
      out.height = working.height
      const ctx = out.getContext('2d')!
      ctx.filter = filter
      ctx.drawImage(working, 0, 0)
      const res = await api.overwriteScreenshot(shot.path, out.toDataURL('image/png'))
      if (!res.success) throw new Error(res.error || 'Failed to save screenshot')
      await Promise.all([
        client.invalidateQueries({ queryKey: ['thumb', shot.path] }),
        client.invalidateQueries({ queryKey: QK.screenshots }),
      ])
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save screenshot')
    } finally {
      setSaving(false)
    }
  }, [client, filter, onClose, saving, shot.path, working])

  const stageHandlers = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      const r = e.currentTarget.getBoundingClientRect()
      dragRef.current = true
      e.currentTarget.setPointerCapture(e.pointerId)
      const x = e.clientX - r.left
      const y = e.clientY - r.top
      setSel({ x0: x, y0: y, x1: x, y1: y })
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return
      const r = e.currentTarget.getBoundingClientRect()
      setSel((s) => (s ? { ...s, x1: e.clientX - r.left, y1: e.clientY - r.top } : s))
    },
    onPointerUp: () => {
      dragRef.current = false
      setSel((s) => (s && Math.abs(s.x1 - s.x0) < 8 && Math.abs(s.y1 - s.y0) < 8 ? null : s))
    },
  }

  const box = sel
    ? {
        left: Math.min(sel.x0, sel.x1),
        top: Math.min(sel.y0, sel.y1),
        width: Math.abs(sel.x1 - sel.x0),
        height: Math.abs(sel.y1 - sel.y0),
      }
    : null

  return (
    <>
      <BaseDialog.Root
        open
        onOpenChange={(next) => {
          if (!next) requestClose()
        }}
      >
        <BaseDialog.Portal>
          <BaseDialog.Backdrop className="fixed inset-0 z-[100] bg-black/65 backdrop-blur-[2px]" />
          <BaseDialog.Popup
            aria-label={`Edit Screenshot — ${shot.name}`}
            className="rise fixed left-1/2 top-1/2 z-[100] flex h-[calc(100%-3rem)] max-h-[820px] w-[calc(100%-3rem)] max-w-[1100px] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-line bg-surface shadow-[var(--shadow-pop)] outline-none"
          >
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-line px-3.5">
              <BaseDialog.Title className="truncate text-[0.8125rem] font-semibold">
                Edit Screenshot — {shot.name}
              </BaseDialog.Title>
              <Button variant="ghost" size="iconSm" onClick={requestClose} aria-label="Close" title="Close (Esc)">
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
              {isLoading || (dataUrl && !working) ? (
                <CenteredSpinner />
              ) : loadError ? (
                <div className="flex flex-col items-center gap-2 text-center">
                  <p className="text-xs text-danger-text">
                    {loadError instanceof Error ? loadError.message : 'Could not load screenshot.'}
                  </p>
                  <Button variant="outline" size="sm" onClick={onClose}>
                    Close
                  </Button>
                </div>
              ) : (
                <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
                  {working ? (
                    <canvas
                      ref={displayRef}
                      style={{ filter }}
                      className="block max-h-[70vh] max-w-full rounded"
                    />
                  ) : null}
                  {cropMode && working ? (
                    <div {...stageHandlers} className="absolute inset-0 cursor-crosshair">
                      {box ? (
                        <div
                          className="pointer-events-none absolute border border-accent bg-accent/10"
                          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            <div className="flex shrink-0 flex-col gap-2.5 border-t border-line px-3.5 py-2.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button
                  size="sm"
                  variant={cropMode ? 'secondary' : 'outline'}
                  disabled={!working}
                  onClick={() => {
                    setCropMode((v) => !v)
                    setSel(null)
                  }}
                >
                  <Crop className="h-3.5 w-3.5" />
                  {cropMode ? 'Cancel Crop' : 'Crop'}
                </Button>
                {cropMode ? (
                  <Button size="sm" variant="primary" onClick={applyCrop} disabled={!sel}>
                    Apply Crop
                  </Button>
                ) : null}
                {cropped ? (
                  <Button size="sm" variant="outline" onClick={revertCrop}>
                    Revert Crop
                  </Button>
                ) : null}
                <Slider label="Brightness" value={brightness} onChange={setBrightness} />
                <Slider label="Contrast" value={contrast} onChange={setContrast} />
                <Slider label="Saturation" value={saturation} onChange={setSaturation} />
                {adjustmentsChanged ? (
                  <Button size="sm" variant="ghost" onClick={resetAdjustments}>
                    <RotateCcw className="h-3 w-3" />
                    Reset Adjustments
                  </Button>
                ) : null}
              </div>
              <div className="flex items-center justify-end gap-2">
                {error ? <p className="mr-auto text-xs text-danger-text">{error}</p> : null}
                <Button variant="outline" size="sm" onClick={requestClose} disabled={saving}>
                  Cancel
                </Button>
                <Button
                  variant="dangerOutline"
                  size="sm"
                  onClick={() => setConfirmOverwrite(true)}
                  disabled={saving || !dirty || !working}
                >
                  {saving ? 'Saving…' : 'Replace Original…'}
                </Button>
              </div>
            </div>
          </BaseDialog.Popup>
        </BaseDialog.Portal>
      </BaseDialog.Root>

      <Dialog
        open={confirmOverwrite}
        title="Replace Original Screenshot?"
        onClose={() => setConfirmOverwrite(false)}
        dismissible={!saving}
        footer={
          <>
            <Button variant="ghost" size="sm" className="flex-1" onClick={() => setConfirmOverwrite(false)} disabled={saving}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              className="flex-1"
              disabled={saving}
              onClick={() => {
                setConfirmOverwrite(false)
                void save()
              }}
            >
              Replace Original
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-ink-muted">
          Your edits will overwrite <span className="font-medium text-ink">{shot.name}</span>. This cannot be undone.
        </p>
      </Dialog>

      <Dialog
        open={confirmDiscard}
        title="Close Without Saving?"
        onClose={() => setConfirmDiscard(false)}
        footer={
          <>
            <Button variant="ghost" size="sm" className="flex-1" onClick={() => setConfirmDiscard(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              className="flex-1"
              onClick={() => {
                setConfirmDiscard(false)
                onClose()
              }}
            >
              Discard Changes
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-ink-muted">
          Your edits to <span className="font-medium text-ink">{shot.name}</span> have not been saved.
        </p>
      </Dialog>
    </>
  )
}

function Slider({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (v: number) => void
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-ink-muted">
      {label}
      <input
        type="range"
        min={0}
        max={200}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-28 accent-[var(--color-accent)]"
      />
      <span className="tabular w-9 text-right text-ink-faint">{value}%</span>
    </label>
  )
}
