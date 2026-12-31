import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Aperture,
  AudioLines,
  AudioWaveform,
  Blend,
  Bold,
  Captions,
  Check,
  Copy,
  Download,
  FileText,
  Film,
  Grid3x3,
  Italic,
  Layers,
  Loader2,
  Merge,
  Music2,
  Palette,
  Pipette,
  Plus,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Tv,
  Type,
  Upload,
  Volume2,
  VolumeX,
  Wind,
  X,
  Zap,
} from 'lucide-react'
import {
  DEFAULT_CHROMA_KEY,
  DEFAULT_COLOR_GRADING,
  DEFAULT_PAN_ZOOM,
  DEFAULT_SUBTITLE_STYLE,
  EDITOR_FONTS,
  LUT_PRESETS,
  TEXT_PRESETS,
  VFX_CATALOG,
  formatSrt,
  isColorGradingDefault,
  makeDefaultTextOverlay,
  parseSrt,
  type ChromaKeyConfig,
  type ColorGrading,
  type DetachedAudioClip,
  type EditorEffectsPayload,
  type PanZoomEffect,
  type SubtitleAnimation,
  type SubtitleCue,
  type SubtitleMode,
  type SubtitleStyle,
  type TextAlign,
  type TextOverlayItem,
  type TextStylePreset,
  type VfxEffectId,
  type VfxLayer,
} from '@shared/editor-effects.js'
import type { ClipAudioTrack } from '@shared/types.js'
import { Select } from './controls'
import { Button, ProgressBar, Switch, cn } from './ui'

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type EditorPanelTab = 'text' | 'subtitles' | 'color' | 'vfx' | 'audio'

/** Mode sent to the local speech-to-text engine: whole sentences or one word per cue. */
export type AutoSubtitleMode = 'sentence' | 'word'
export type SttModelChoice = 'parakeet-en' | 'parakeet-multi' | 'whisper-multi'

export interface EditorPanelsProps {
  effects: EditorEffectsPayload
  onChange: (next: EditorEffectsPayload) => void
  /** Playhead position in output seconds. New overlays, cues and VFX land here. */
  playheadSec: number
  /** Output clip duration in seconds, used when detaching audio tracks. */
  durationSec?: number
  /** Exposed audio tracks of the clip, used by subtitles and Audio+ tabs. */
  audioTracks?: ClipAudioTrack[]
  /** Selected text overlay. Omit to let the panel keep its own selection. */
  selectedTextId?: string | null
  onSelectText?: (id: string | null) => void
  /** Click-to-seek from a subtitle cue row. */
  onSeek?: (sec: number) => void
  /** Runs local STT on the checked streams. May resolve after progress events finish. */
  onAutoSubtitles?: (selectedStreams: number[], mode: AutoSubtitleMode, model?: SttModelChoice) => void | Promise<void>
  subtitleBusy?: boolean
  /** 0..100 live progress from `stt-progress`. Leave undefined for an indeterminate bar. */
  subtitleProgress?: number | null
  /** Human-readable stage, e.g. "Transcribing audio". */
  subtitleStatus?: string | null
  /**
   * Samples the frame under the playhead for the chroma-key color. The callback may
   * update effects itself or return a `#rrggbb` hex string for the panel to store.
   */
  onSampleChromaKey?: () => void | string | null | Promise<void | string | null>
  /** Controlled tab, when the parent wants to open a specific panel. */
  activeTab?: EditorPanelTab
  onTabChange?: (tab: EditorPanelTab) => void
  initialTab?: EditorPanelTab
  className?: string
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

let uidCounter = 0

function uid(prefix: string): string {
  uidCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${uidCounter}`
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function formatSec(sec: number): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0)
  if (s < 60) return `${Number.isInteger(s) ? s : Number(s.toFixed(1))}s`
  const m = Math.floor(s / 60)
  const rest = Math.floor(s % 60)
  return `${m}:${String(rest).padStart(2, '0')}`
}

function isTimeActive(startSec: number, endSec: number, t: number): boolean {
  if (endSec <= startSec) return Math.abs(t - startSec) < 0.05
  return t >= startSec - 1e-4 && t <= endSec + 1e-4
}

interface ParsedColor {
  r: number
  g: number
  b: number
  a: number
}

/** Parses hex / rgb() / rgba() so the native color picker and defaults agree. */
function parseCssColor(input: string): ParsedColor | null {
  const color = input.trim().toLowerCase()
  if (!color || color === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (color.startsWith('#')) {
    const hex = color.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16)
      const g = parseInt(hex[1] + hex[1], 16)
      const b = parseInt(hex[2] + hex[2], 16)
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
      return Number.isFinite(r + g + b + a) ? { r, g, b, a } : null
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
      return Number.isFinite(r + g + b + a) ? { r, g, b, a } : null
    }
    return null
  }
  const m = /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(
    color,
  )
  if (!m) return null
  const channel = (s: string) => (s.endsWith('%') ? (parseFloat(s) / 100) * 255 : parseFloat(s))
  const alpha = (s: string | undefined) => (s === undefined ? 1 : s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s))
  const r = channel(m[1])
  const g = channel(m[2])
  const b = channel(m[3])
  const a = alpha(m[4])
  return Number.isFinite(r + g + b + a) ? { r, g, b, a } : null
}

function toHexColor(input: string): string {
  const c = parseCssColor(input)
  if (!c || c.a === 0) return '#000000'
  return `#${[c.r, c.g, c.b]
    .map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0'))
    .join('')}`
}

function vfxIcon(id: VfxEffectId): ReactNode {
  switch (id) {
    case 'blur':
      return <Wind aria-hidden="true" />
    case 'pixelate':
      return <Grid3x3 aria-hidden="true" />
    case 'bloom':
      return <Sun aria-hidden="true" />
    case 'glow':
      return <Sparkles aria-hidden="true" />
    case 'crt':
      return <Tv aria-hidden="true" />
    case 'old-film':
      return <Film aria-hidden="true" />
    case 'rgb-split':
      return <Blend aria-hidden="true" />
    case 'shockwave':
      return <Zap aria-hidden="true" />
    case 'noise':
      return <AudioWaveform aria-hidden="true" />
    case 'radial-blur':
      return <Aperture aria-hidden="true" />
    default:
      return <Sparkles aria-hidden="true" />
  }
}

const FONT_OPTIONS = EDITOR_FONTS.map((font) => ({ value: font as string, label: font }))

// ---------------------------------------------------------------------------
// Shared compact controls
// ---------------------------------------------------------------------------

function PanelSection({
  icon,
  title,
  action,
  children,
}: {
  icon?: ReactNode
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="rounded-lg border border-line bg-surface/80">
      <header className="flex min-h-8 items-center gap-1.5 border-b border-line/70 px-2.5 py-1.5">
        {icon ? <span className="text-ink-faint [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span> : null}
        <span className="label text-ink-muted">{title}</span>
        {action ? <div className="ml-auto flex items-center gap-1.5">{action}</div> : null}
      </header>
      <div className="space-y-2.5 p-2.5">{children}</div>
    </section>
  )
}

function EmptyHint({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md border border-dashed border-line/70 bg-canvas/30 px-2.5 py-2 text-[11px] leading-relaxed text-ink-faint">
      {children}
    </p>
  )
}

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <span className="label mb-1 block">{label}</span>
      {children}
    </div>
  )
}

function SliderRow({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  disabled = false,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
  format?: (value: number) => string
  disabled?: boolean
}) {
  return (
    <label className={cn('block', disabled && 'opacity-45')}>
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] text-ink-muted">{label}</span>
        <span className="tabular text-[11px] text-ink-faint">{format ? format(value) : String(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={clamp(value, min, max)}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-1 block w-full cursor-pointer accent-accent disabled:cursor-not-allowed"
      />
    </label>
  )
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T
  options: { value: T; label: string; icon?: ReactNode; title?: string }[]
  onChange: (value: T) => void
  className?: string
}) {
  return (
    <div className={cn('flex rounded-md border border-line bg-canvas/60 p-0.5', className)}>
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            aria-label={option.title ?? (option.label || String(option.value))}
            title={option.title ?? option.label}
            onClick={() => onChange(option.value)}
            className={cn(
              'inline-flex min-w-0 flex-1 items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium transition-colors [&>svg]:h-3.5 [&>svg]:w-3.5',
              active ? 'bg-accent-soft text-accent-text' : 'text-ink-muted hover:bg-raised/60 hover:text-ink',
            )}
          >
            {option.icon}
            {option.label ? <span className="truncate">{option.label}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

function IconButton({
  label,
  onClick,
  children,
  active = false,
  danger = false,
  disabled = false,
  className,
}: {
  label: string
  onClick: () => void
  children: ReactNode
  active?: boolean
  danger?: boolean
  disabled?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active || undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border transition-colors disabled:pointer-events-none disabled:opacity-40 [&>svg]:h-3.5 [&>svg]:w-3.5',
        active
          ? 'border-accent/60 bg-accent-soft text-accent-text'
          : 'border-line/70 bg-canvas/40 text-ink-muted hover:border-line-strong hover:bg-raised hover:text-ink',
        danger && 'hover:border-danger/50 hover:bg-danger-soft hover:text-danger-text',
        className,
      )}
    >
      {children}
    </button>
  )
}

function ColorInput({
  value,
  onChange,
  allowClear = false,
  label,
}: {
  value: string
  onChange: (value: string) => void
  allowClear?: boolean
  label?: string
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <input
        type="color"
        value={toHexColor(value)}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label ? `${label} color picker` : 'Color picker'}
        className="h-6 w-7 shrink-0 cursor-pointer rounded border border-line bg-canvas p-0.5"
      />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label ? `${label} color value` : 'Color value'}
        spellCheck={false}
        className="min-w-0 flex-1 rounded border border-line/70 bg-canvas px-1.5 py-1 text-[11px] text-ink focus:border-accent/60"
      />
      {allowClear ? (
        <button
          type="button"
          title="Make transparent"
          aria-label={label ? `Clear ${label}` : 'Make transparent'}
          onClick={() => onChange('transparent')}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-line/70 text-ink-faint transition-colors hover:border-line-strong hover:text-ink"
        >
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  )
}

/**
 * Seconds box that keeps a local draft while focused, so typing "1.5" is not
 * rewritten as "1" between keystrokes. Valid numbers commit live.
 */
function TimeInput({
  value,
  onChange,
  min = 0,
  max,
  ariaLabel,
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  ariaLabel?: string
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const safe = Number.isFinite(value) ? value : 0
  const shown = draft ?? String(Number(safe.toFixed(2)))
  return (
    <input
      type="number"
      min={min}
      max={max}
      step={0.1}
      value={shown}
      aria-label={ariaLabel}
      onFocus={() => setDraft(String(Number(safe.toFixed(2))))}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw)
        if (raw.trim() === '') return
        const parsed = Number(raw)
        if (Number.isFinite(parsed)) onChange(clamp(parsed, min, max ?? Number.MAX_SAFE_INTEGER))
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') {
          setDraft(null)
          e.currentTarget.blur()
        }
      }}
      className="tabular w-full min-w-0 rounded border border-line/70 bg-canvas px-1.5 py-0.5 text-[11px] text-ink focus:border-accent/60"
    />
  )
}

function MiniProgress({ percent }: { percent?: number | null }) {
  if (percent !== undefined && percent !== null && Number.isFinite(percent)) {
    return <ProgressBar percent={clamp(percent, 0, 100)} label="Subtitle generation progress" />
  }
  return (
    <div className="h-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Subtitle generation progress">
      <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Tab: Text
// ---------------------------------------------------------------------------

function TextTab({
  effects,
  patch,
  playheadSec,
  selectedId,
  selectText,
}: {
  effects: EditorEffectsPayload
  patch: (partial: Partial<EditorEffectsPayload>) => void
  playheadSec: number
  selectedId: string | null
  selectText: (id: string | null) => void
}) {
  const overlays = effects.textOverlays ?? []
  const selected = overlays.find((item) => item.id === selectedId) ?? null

  const setOverlays = (next: TextOverlayItem[]) => patch({ textOverlays: next })

  const updateOverlay = (id: string, partial: Partial<TextOverlayItem>) => {
    setOverlays(overlays.map((item) => (item.id === id ? { ...item, ...partial } : item)))
  }

  const updateSelected = (partial: Partial<TextOverlayItem>) => {
    if (!selected) return
    updateOverlay(selected.id, partial)
  }

  const addPreset = (preset: TextStylePreset) => {
    const start = Math.max(0, playheadSec)
    const item = makeDefaultTextOverlay(uid('text'), start, start + 4, preset)
    setOverlays([...overlays, item])
    selectText(item.id)
  }

  const duplicateOverlay = (item: TextOverlayItem) => {
    const copy: TextOverlayItem = {
      ...item,
      id: uid('text'),
      x: clamp(item.x + 4, 0, 100),
      y: clamp(item.y + 4, 0, 100),
    }
    const next: TextOverlayItem[] = []
    for (const existing of overlays) {
      next.push(existing)
      if (existing.id === item.id) next.push(copy)
    }
    setOverlays(next)
    selectText(copy.id)
  }

  const deleteOverlay = (id: string) => {
    setOverlays(overlays.filter((item) => item.id !== id))
    if (selectedId === id) selectText(null)
  }

  return (
    <>
      <PanelSection icon={<Type aria-hidden="true" />} title="Text Presets">
        <p className="text-[11px] leading-snug text-ink-faint">Click a style to drop a 4-second overlay at the playhead.</p>
        <div className="grid grid-cols-2 gap-1.5">
          {TEXT_PRESETS.map((preset) => {
            const swatch =
              preset.style.bgColor && preset.style.bgColor !== 'transparent'
                ? preset.style.bgColor
                : (preset.style.color ?? '#ffffff')
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => addPreset(preset)}
                title={`Add ${preset.label} overlay at playhead`}
                className="min-w-0 rounded-md border border-line bg-canvas/40 px-2 py-1.5 text-left transition-colors hover:border-accent/60 hover:bg-raised"
              >
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 shrink-0 rounded-full ring-1 ring-line-strong" style={{ backgroundColor: swatch }} />
                  <span className="truncate text-[11px] font-medium text-ink">{preset.label}</span>
                </span>
                <span
                  className="mt-0.5 block truncate text-[10px] text-ink-faint"
                  style={{ fontFamily: `'${preset.style.fontFamily ?? 'Inter'}', sans-serif` }}
                >
                  {preset.sample}
                </span>
              </button>
            )
          })}
        </div>
      </PanelSection>

      <PanelSection icon={<Layers aria-hidden="true" />} title={`Text Overlays${overlays.length ? ` · ${overlays.length}` : ''}`}>
        {overlays.length === 0 ? (
          <EmptyHint>No text overlays yet. Pick a preset above, or drag text directly on the preview.</EmptyHint>
        ) : (
          <div className="space-y-1.5">
            {overlays.map((item) => {
              const active = item.id === selectedId
              return (
                <div
                  key={item.id}
                  className={cn(
                    'rounded-md border px-2 py-1.5 transition-colors',
                    active ? 'border-accent/60 bg-accent/10' : 'border-line bg-canvas/40 hover:border-line-strong',
                  )}
                >
                  <div className="flex items-start gap-1">
                    <button
                      type="button"
                      onClick={() => selectText(item.id)}
                      className="min-w-0 flex-1 text-left"
                      title="Select this text overlay"
                    >
                      <span className="block truncate text-[12px] font-medium text-ink">{item.text || 'Untitled text'}</span>
                      <span className="tabular block truncate text-[10px] text-ink-faint">
                        {formatSec(item.startSec)}–{formatSec(item.endSec)} · {item.fontSize}px · {item.fontFamily}
                      </span>
                    </button>
                    <IconButton label="Duplicate overlay" onClick={() => duplicateOverlay(item)}>
                      <Copy aria-hidden="true" />
                    </IconButton>
                    <IconButton label="Delete overlay" danger onClick={() => deleteOverlay(item.id)}>
                      <Trash2 aria-hidden="true" />
                    </IconButton>
                  </div>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    <label className="flex items-center gap-1.5">
                      <span className="w-8 shrink-0 text-[10px] text-ink-faint">Start</span>
                      <TimeInput
                        value={item.startSec}
                        ariaLabel="Overlay start seconds"
                        onChange={(v) =>
                          updateOverlay(item.id, { startSec: v, endSec: Math.max(item.endSec, v + 0.1) })
                        }
                      />
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span className="w-8 shrink-0 text-[10px] text-ink-faint">End</span>
                      <TimeInput
                        value={item.endSec}
                        ariaLabel="Overlay end seconds"
                        onChange={(v) =>
                          updateOverlay(item.id, { endSec: Math.max(v, item.startSec + 0.1) })
                        }
                      />
                    </label>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </PanelSection>

      {selected ? (
        <PanelSection
          icon={<SlidersHorizontal aria-hidden="true" />}
          title="Typography"
          action={
            <span className="tabular text-[10px] text-ink-faint">
              {formatSec(selected.startSec)}–{formatSec(selected.endSec)}
            </span>
          }
        >
          <Field label="Text">
            <textarea
              rows={2}
              value={selected.text}
              onChange={(e) => updateSelected({ text: e.target.value })}
              placeholder="Overlay text"
              className="w-full resize-y rounded-md border border-line bg-canvas px-2 py-1.5 text-[12px] leading-snug text-ink focus:border-accent/60"
            />
          </Field>

          <Field label="Font Family">
            <Select<string>
              value={selected.fontFamily}
              options={FONT_OPTIONS}
              onSelect={(font) => updateSelected({ fontFamily: font })}
              label="Font family"
              align="start"
              className="w-full"
            />
          </Field>

          <SliderRow
            label="Font Size"
            value={selected.fontSize}
            min={14}
            max={120}
            step={1}
            onChange={(v) => updateSelected({ fontSize: Math.round(v) })}
            format={(v) => `${Math.round(v)}px`}
          />

          <div className="flex items-center gap-1.5">
            <IconButton
              label="Bold"
              active={selected.bold}
              onClick={() => updateSelected({ bold: !selected.bold })}
            >
              <Bold aria-hidden="true" />
            </IconButton>
            <IconButton
              label="Italic"
              active={selected.italic}
              onClick={() => updateSelected({ italic: !selected.italic })}
            >
              <Italic aria-hidden="true" />
            </IconButton>
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            <Segmented<TextAlign>
              className="min-w-0 flex-1"
              value={selected.align}
              onChange={(align) => updateSelected({ align })}
              options={[
                { value: 'left', label: '', title: 'Align left', icon: <AlignLeft aria-hidden="true" /> },
                { value: 'center', label: '', title: 'Align center', icon: <AlignCenter aria-hidden="true" /> },
                { value: 'right', label: '', title: 'Align right', icon: <AlignRight aria-hidden="true" /> },
              ]}
            />
          </div>

          <Field label="Text Color">
            <ColorInput value={selected.color} onChange={(v) => updateSelected({ color: v })} label="Text" />
          </Field>

          <div className="grid grid-cols-1 gap-2">
            <Field label="Stroke Color">
              <ColorInput
                value={selected.strokeColor}
                onChange={(v) => updateSelected({ strokeColor: v })}
                label="Stroke"
              />
            </Field>
            <SliderRow
              label="Stroke Width"
              value={selected.strokeWidth}
              min={0}
              max={20}
              step={0.5}
              onChange={(v) => updateSelected({ strokeWidth: v })}
              format={(v) => `${Number(v.toFixed(1))}px`}
            />
          </div>

          <Field label="Background">
            <ColorInput
              value={selected.bgColor}
              onChange={(v) => updateSelected({ bgColor: v })}
              allowClear
              label="Background"
            />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <SliderRow
              label="Corner Radius"
              value={selected.bgRadius}
              min={0}
              max={40}
              step={1}
              onChange={(v) => updateSelected({ bgRadius: Math.round(v) })}
              format={(v) => `${Math.round(v)}px`}
            />
            <SliderRow
              label="Padding"
              value={selected.bgPadding}
              min={0}
              max={40}
              step={1}
              onChange={(v) => updateSelected({ bgPadding: Math.round(v) })}
              format={(v) => `${Math.round(v)}px`}
            />
          </div>

          <div className="rounded-md border border-line/70 bg-canvas/30 px-2 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-ink-muted">Drop Shadow</span>
              <Switch
                checked={selected.shadowEnabled}
                onChange={(v) => updateSelected({ shadowEnabled: v })}
                label="Drop shadow enabled"
              />
            </div>
            <div className={cn('mt-2 space-y-2', !selected.shadowEnabled && 'opacity-50')}>
              <Field label="Shadow Color">
                <ColorInput
                  value={selected.shadowColor}
                  onChange={(v) => updateSelected({ shadowColor: v })}
                  label="Shadow"
                />
              </Field>
              <SliderRow
                label="Shadow Opacity"
                value={selected.shadowOpacity}
                min={0}
                max={1}
                step={0.05}
                disabled={!selected.shadowEnabled}
                onChange={(v) => updateSelected({ shadowOpacity: v })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
              <div className="grid grid-cols-2 gap-2">
                <SliderRow
                  label="Blur"
                  value={selected.shadowBlur}
                  min={0}
                  max={40}
                  step={1}
                  disabled={!selected.shadowEnabled}
                  onChange={(v) => updateSelected({ shadowBlur: Math.round(v) })}
                  format={(v) => `${Math.round(v)}px`}
                />
                <SliderRow
                  label="Distance"
                  value={selected.shadowDistance}
                  min={0}
                  max={30}
                  step={1}
                  disabled={!selected.shadowEnabled}
                  onChange={(v) => updateSelected({ shadowDistance: Math.round(v) })}
                  format={(v) => `${Math.round(v)}px`}
                />
              </div>
              <SliderRow
                label="Angle"
                value={selected.shadowAngle}
                min={-180}
                max={180}
                step={1}
                disabled={!selected.shadowEnabled}
                onChange={(v) => updateSelected({ shadowAngle: Math.round(v) })}
                format={(v) => `${Math.round(v)}°`}
              />
            </div>
          </div>

          <div className="rounded-md border border-line/70 bg-canvas/30 px-2 py-2">
            <span className="label mb-1.5 block">Position &amp; Wrap</span>
            <div className="space-y-2">
              <SliderRow
                label="Width"
                value={selected.widthPct}
                min={10}
                max={100}
                step={1}
                onChange={(v) => updateSelected({ widthPct: Math.round(v) })}
                format={(v) => `${Math.round(v)}%`}
              />
              <div className="grid grid-cols-2 gap-2">
                <SliderRow
                  label="X Position"
                  value={selected.x}
                  min={0}
                  max={100}
                  step={0.5}
                  onChange={(v) => updateSelected({ x: v })}
                  format={(v) => `${Number(v.toFixed(1))}%`}
                />
                <SliderRow
                  label="Y Position"
                  value={selected.y}
                  min={0}
                  max={100}
                  step={0.5}
                  onChange={(v) => updateSelected({ y: v })}
                  format={(v) => `${Number(v.toFixed(1))}%`}
                />
              </div>
            </div>
          </div>
        </PanelSection>
      ) : (
        <EmptyHint>Select an overlay above or click text on the preview to edit its typography.</EmptyHint>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// Tab: Subtitles
// ---------------------------------------------------------------------------

function SubtitlesTab({
  effects,
  patch,
  playheadSec,
  audioTracks,
  onSeek,
  onAutoSubtitles,
  subtitleBusy,
  subtitleProgress,
  subtitleStatus,
}: {
  effects: EditorEffectsPayload
  patch: (partial: Partial<EditorEffectsPayload>) => void
  playheadSec: number
  audioTracks: ClipAudioTrack[]
  onSeek?: (sec: number) => void
  onAutoSubtitles?: (selectedStreams: number[], mode: AutoSubtitleMode, model?: SttModelChoice) => void | Promise<void>
  subtitleBusy?: boolean
  subtitleProgress?: number | null
  subtitleStatus?: string | null
}) {
  const cues = effects.subtitles ?? []
  const style: SubtitleStyle = { ...DEFAULT_SUBTITLE_STYLE, ...(effects.subtitleStyle ?? {}) }
  const fileInputRef = useRef<HTMLInputElement>(null)

  /** null means "all tracks", so tracks arriving after mount start checked. */
  const [selectedStreams, setSelectedStreams] = useState<number[] | null>(null)
  const [autoMode, setAutoMode] = useState<AutoSubtitleMode>('sentence')
  const [selectedModel, setSelectedModel] = useState<SttModelChoice>(() => {
    try {
      const saved = localStorage.getItem('rewind.sttModel')
      if (saved === 'parakeet-en' || saved === 'parakeet-multi' || saved === 'whisper-multi') return saved
    } catch {
      /* ignore */
    }
    return 'parakeet-en'
  })
  const [localBusy, setLocalBusy] = useState(false)
  const [autoError, setAutoError] = useState<string | null>(null)
  const [srtMessage, setSrtMessage] = useState<string | null>(null)
  const [srtError, setSrtError] = useState<string | null>(null)
  const [sttModels, setSttModels] = useState<
    Array<{ id: SttModelChoice; label: string; description: string; installed: boolean; downloadSizeMb: number }>
  >([])

  const allStreams = useMemo(() => audioTracks.map((track) => track.stream), [audioTracks])
  const effectiveStreams = useMemo(() => {
    if (selectedStreams === null) return allStreams
    return allStreams.filter((stream) => selectedStreams.includes(stream))
  }, [allStreams, selectedStreams])

  // If the clip changes and none of the remembered streams exist, fall back to all.
  useEffect(() => {
    if (selectedStreams !== null && selectedStreams.length > 0 && effectiveStreams.length === 0) {
      setSelectedStreams(null)
    }
  }, [selectedStreams, effectiveStreams.length])

  const sortedCues = useMemo(() => [...cues].sort((a, b) => a.startSec - b.startSec), [cues])

  const busy = localBusy || Boolean(subtitleBusy)

  useEffect(() => {
    let alive = true
    const api = (
      window as unknown as {
        electronAPI?: {
          sttGetStatus?: () => Promise<{
            success: boolean
            data?: {
              models?: Array<{
                id: SttModelChoice
                label: string
                description: string
                installed: boolean
                downloadSizeMb: number
              }>
            }
          }>
        }
      }
    ).electronAPI
    api?.sttGetStatus?.()
      .then((res) => {
        if (alive && res?.success && res.data?.models) setSttModels(res.data.models)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [busy])

  const changeModel = (next: SttModelChoice) => {
    setSelectedModel(next)
    try {
      localStorage.setItem('rewind.sttModel', next)
    } catch {
      /* ignore */
    }
  }

  const activeModelInfo = sttModels.find((m) => m.id === selectedModel)

  const toggleStream = (stream: number) => {
    const current = effectiveStreams
    setSelectedStreams(current.includes(stream) ? current.filter((s) => s !== stream) : [...current, stream])
  }

  const runAuto = async () => {
    if (!onAutoSubtitles || busy || effectiveStreams.length === 0) return
    setAutoError(null)
    setLocalBusy(true)
    try {
      await onAutoSubtitles(effectiveStreams, autoMode, selectedModel)
    } catch (e) {
      setAutoError(e instanceof Error ? e.message : 'Subtitle generation failed')
    } finally {
      setLocalBusy(false)
    }
  }

  const setCues = (next: SubtitleCue[]) => patch({ subtitles: next })

  const patchStyle = (partial: Partial<SubtitleStyle>) => {
    patch({ subtitleStyle: { ...style, ...partial } })
  }

  const addCueAtPlayhead = () => {
    const start = Math.max(0, playheadSec)
    const cue: SubtitleCue = { id: uid('sub'), startSec: start, endSec: start + 2, text: 'New subtitle' }
    setCues([...cues, cue])
    setSrtMessage(null)
    setSrtError(null)
  }

  const updateCue = (id: string, partial: Partial<SubtitleCue>) => {
    setCues(
      cues.map((cue) => {
        if (cue.id !== id) return cue
        const next = { ...cue, ...partial }
        // Editing the wording invalidates per-word timings computed for the old text.
        if (partial.text !== undefined) next.words = undefined
        return next
      }),
    )
  }

  const mergeWithNext = (id: string) => {
    const index = sortedCues.findIndex((cue) => cue.id === id)
    if (index < 0 || index >= sortedCues.length - 1) return
    const current = sortedCues[index]
    const nextCue = sortedCues[index + 1]
    const merged: SubtitleCue = {
      ...current,
      endSec: Math.max(current.endSec, nextCue.endSec),
      text: `${current.text.trim()} ${nextCue.text.trim()}`.trim(),
      words: current.words && nextCue.words ? [...current.words, ...nextCue.words] : undefined,
      autoGenerated: Boolean(current.autoGenerated && nextCue.autoGenerated),
    }
    const remaining = cues.filter((cue) => cue.id !== current.id && cue.id !== nextCue.id)
    setCues([...remaining, merged])
  }

  const deleteCue = (id: string) => {
    setCues(cues.filter((cue) => cue.id !== id))
  }

  const onImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const parsed = parseSrt(text)
      if (parsed.length === 0) {
        setSrtError('No valid subtitle cues found in that .SRT file.')
        setSrtMessage(null)
        return
      }
      setCues(parsed)
      setSrtError(null)
      setSrtMessage(`Imported ${parsed.length} cue${parsed.length === 1 ? '' : 's'} from ${file.name}.`)
    } catch {
      setSrtError('Could not read that .SRT file.')
      setSrtMessage(null)
    }
  }

  const exportSrt = () => {
    if (cues.length === 0) return
    const blob = new Blob([formatSrt(cues)], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'rewind-subtitles.srt'
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <>
      <PanelSection icon={<Captions aria-hidden="true" />} title="Auto-Generate Subtitles (Local STT)">
        <Field label="Speech Model">
          <Select<SttModelChoice>
            value={selectedModel}
            onSelect={changeModel}
            options={[
              { value: 'parakeet-en', label: 'English-only (faster & more accurate)' },
              { value: 'parakeet-multi', label: 'Multi-language · 25 EU (fast)' },
              { value: 'whisper-multi', label: 'Multi-language · 99 langs (slower, widest)' },
            ]}
          />
          <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-ink-faint">
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <span
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full',
                  activeModelInfo?.installed ? 'bg-live' : 'bg-warn',
                )}
                aria-hidden="true"
              />
              <span className="truncate">
                {activeModelInfo?.description ??
                  (selectedModel === 'parakeet-en'
                    ? 'Parakeet TDT 0.6B v2 — English-only'
                    : selectedModel === 'parakeet-multi'
                      ? 'Parakeet TDT 0.6B v3 — 25 EU languages'
                      : 'Whisper Large v3 Turbo — 99 languages')}
              </span>
            </span>
            <span className="shrink-0">
              {activeModelInfo?.installed
                ? 'Ready'
                : `~${activeModelInfo?.downloadSizeMb ?? (selectedModel === 'whisper-multi' ? 556 : 466)} MB 1st run`}
            </span>
          </div>
        </Field>

        <Field label="Audio Tracks">
          {audioTracks.length === 0 ? (
            <EmptyHint>No audio tracks in this clip.</EmptyHint>
          ) : (
            <div className="space-y-1">
              {audioTracks.map((track) => {
                const checked = effectiveStreams.includes(track.stream)
                return (
                  <label
                    key={track.stream}
                    className="flex cursor-pointer items-center gap-2 rounded-md border border-line/70 bg-canvas/40 px-2 py-1.5 text-[12px] transition-colors hover:border-line-strong"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleStream(track.stream)}
                      className="h-3.5 w-3.5 shrink-0 accent-accent"
                    />
                    <span className="min-w-0 flex-1 truncate text-ink">{track.label}</span>
                    <span className="tabular shrink-0 text-[10px] text-ink-faint">Stream {track.stream}</span>
                  </label>
                )
              })}
            </div>
          )}
        </Field>

        <Field label="Caption Mode">
          <Segmented<AutoSubtitleMode>
            value={autoMode}
            onChange={setAutoMode}
            options={[
              { value: 'sentence', label: 'Sentence', title: 'Group words into sentence cues' },
              { value: 'word', label: 'Single-Word', title: 'One word per cue, timed to speech' },
            ]}
          />
        </Field>

        <Button
          variant="primary"
          size="sm"
          className="w-full"
          disabled={busy || effectiveStreams.length === 0 || !onAutoSubtitles}
          onClick={() => void runAuto()}
          title={
            !onAutoSubtitles
              ? 'Auto subtitles are unavailable'
              : effectiveStreams.length === 0
                ? 'Select at least one audio track'
                : 'Transcribe the selected tracks locally'
          }
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          {busy ? 'Generating Subtitles…' : 'Generate Subtitles'}
        </Button>

        {busy || (subtitleProgress !== undefined && subtitleProgress !== null) ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
              <span className="truncate">{subtitleStatus ?? (busy ? 'Transcribing locally…' : 'Preparing…')}</span>
              {subtitleProgress !== undefined && subtitleProgress !== null ? (
                <span className="tabular shrink-0 text-ink-faint">{Math.round(clamp(subtitleProgress, 0, 100))}%</span>
              ) : null}
            </div>
            <MiniProgress percent={subtitleProgress} />
          </div>
        ) : null}

        {subtitleStatus && !busy && (subtitleProgress === undefined || subtitleProgress === null) ? (
          <p className="text-[11px] text-ink-faint">{subtitleStatus}</p>
        ) : null}
        {autoError ? <p className="text-[11px] text-danger-text">{autoError}</p> : null}
      </PanelSection>

      <PanelSection icon={<FileText aria-hidden="true" />} title="Manual & SRT">
        <div className="grid grid-cols-2 gap-1.5">
          <Button variant="secondary" size="sm" onClick={addCueAtPlayhead} title="Add a subtitle cue at the playhead">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add Cue at Playhead
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            title="Import subtitle cues from an .SRT file"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Import .SRT
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={cues.length === 0}
            onClick={exportSrt}
            title="Download the cues as an .SRT file"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export .SRT
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={cues.length === 0}
            onClick={() => {
              setCues([])
              setSrtMessage(null)
              setSrtError(null)
            }}
            className="hover:text-danger-text"
            title="Remove every subtitle cue"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear All
          </Button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".srt,text/plain,application/x-subrip"
          className="hidden"
          onChange={(e) => void onImportFile(e)}
        />
        {srtMessage ? <p className="text-[11px] text-ink-faint">{srtMessage}</p> : null}
        {srtError ? <p className="text-[11px] text-danger-text">{srtError}</p> : null}
      </PanelSection>

      <PanelSection icon={<Captions aria-hidden="true" />} title={`Cues${cues.length ? ` · ${cues.length}` : ''}`}>
        {sortedCues.length === 0 ? (
          <EmptyHint>
            No subtitle cues yet. Add one at the playhead, import an .SRT, or generate subtitles from audio.
          </EmptyHint>
        ) : (
          <div className="max-h-[22rem] space-y-1.5 overflow-y-auto pr-0.5">
            {sortedCues.map((cue, index) => {
              const activeHere = isTimeActive(cue.startSec, cue.endSec, playheadSec)
              const isLast = index === sortedCues.length - 1
              return (
                <div
                  key={cue.id}
                  className={cn(
                    'rounded-md border px-2 py-1.5 transition-colors',
                    activeHere ? 'border-accent/60 bg-accent/10' : 'border-line bg-canvas/40',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onSeek?.(cue.startSec)}
                    className="flex w-full items-center gap-1.5 text-left"
                    title="Seek the playhead to this cue"
                  >
                    <span
                      className={cn('h-1.5 w-1.5 shrink-0 rounded-full', activeHere ? 'bg-accent' : 'bg-line-strong')}
                      aria-hidden="true"
                    />
                    <span className="label">Cue {index + 1}</span>
                    {cue.autoGenerated ? (
                      <span className="rounded bg-raised px-1 py-px text-[10px] uppercase tracking-wide text-ink-faint">
                        auto
                      </span>
                    ) : null}
                    <span className="tabular ml-auto shrink-0 text-[10px] text-ink-faint">
                      {formatSec(cue.startSec)}–{formatSec(cue.endSec)}
                    </span>
                  </button>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    <TimeInput
                      value={cue.startSec}
                      ariaLabel={`Cue ${index + 1} start seconds`}
                      onChange={(v) => updateCue(cue.id, { startSec: v, endSec: Math.max(cue.endSec, v + 0.05) })}
                    />
                    <TimeInput
                      value={cue.endSec}
                      ariaLabel={`Cue ${index + 1} end seconds`}
                      onChange={(v) => updateCue(cue.id, { endSec: Math.max(v, cue.startSec + 0.05) })}
                    />
                  </div>
                  <textarea
                    rows={2}
                    value={cue.text}
                    onChange={(e) => updateCue(cue.id, { text: e.target.value })}
                    placeholder="Cue text"
                    aria-label={`Cue ${index + 1} text`}
                    className="mt-1.5 w-full resize-y rounded border border-line/70 bg-canvas px-1.5 py-1 text-[11px] leading-snug text-ink focus:border-accent/60"
                  />
                  <div className="mt-1 flex items-center gap-1">
                    <button
                      type="button"
                      disabled={isLast}
                      onClick={() => mergeWithNext(cue.id)}
                      title="Merge this cue with the next one"
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-ink-muted transition-colors hover:bg-raised hover:text-ink disabled:pointer-events-none disabled:opacity-40"
                    >
                      <Merge className="h-3 w-3" aria-hidden="true" />
                      Merge next
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteCue(cue.id)}
                      title="Delete this cue"
                      className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger-text"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      Delete
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </PanelSection>

      <PanelSection icon={<Palette aria-hidden="true" />} title="Subtitle Style & Animation">
        <Field label="Font">
          <Select<string>
            value={style.fontFamily}
            options={FONT_OPTIONS}
            onSelect={(fontFamily) => patchStyle({ fontFamily })}
            label="Subtitle font"
            align="start"
            className="w-full"
          />
        </Field>

        <SliderRow
          label="Font Size"
          value={style.fontSize}
          min={14}
          max={120}
          step={1}
          onChange={(v) => patchStyle({ fontSize: Math.round(v) })}
          format={(v) => `${Math.round(v)}px`}
        />

        <div className="flex items-center gap-1.5">
          <IconButton label="Bold" active={style.bold} onClick={() => patchStyle({ bold: !style.bold })}>
            <Bold aria-hidden="true" />
          </IconButton>
          <IconButton label="Italic" active={style.italic} onClick={() => patchStyle({ italic: !style.italic })}>
            <Italic aria-hidden="true" />
          </IconButton>
        </div>

        <Field label="Inactive Color">
          <ColorInput value={style.color} onChange={(v) => patchStyle({ color: v })} label="Subtitle inactive" />
        </Field>
        <Field label="Active Highlight Color">
          <ColorInput
            value={style.highlightColor}
            onChange={(v) => patchStyle({ highlightColor: v })}
            label="Subtitle highlight"
          />
        </Field>

        <div className="grid grid-cols-1 gap-2">
          <Field label="Stroke Color">
            <ColorInput value={style.strokeColor} onChange={(v) => patchStyle({ strokeColor: v })} label="Subtitle stroke" />
          </Field>
          <SliderRow
            label="Stroke Width"
            value={style.strokeWidth}
            min={0}
            max={16}
            step={0.5}
            onChange={(v) => patchStyle({ strokeWidth: v })}
            format={(v) => `${Number(v.toFixed(1))}px`}
          />
        </div>

        <Field label="Background">
          <ColorInput
            value={style.bgColor}
            onChange={(v) => patchStyle({ bgColor: v })}
            allowClear
            label="Subtitle background"
          />
        </Field>

        <div className="space-y-2 rounded-md border border-line/60 bg-canvas/30 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-ink-faint">Drag subtitles directly on the preview</span>
            <button
              type="button"
              onClick={() => patchStyle({ positionX: 50, positionY: 84 })}
              className="text-[10px] font-medium text-accent hover:underline"
              title="Reset subtitle position to bottom-center"
            >
              Reset
            </button>
          </div>
          <SliderRow
            label="Horizontal Position X"
            value={style.positionX ?? 50}
            min={5}
            max={95}
            step={1}
            onChange={(v) => patchStyle({ positionX: Math.round(v) })}
            format={(v) => `${Math.round(v)}%`}
          />
          <SliderRow
            label="Vertical Position Y"
            value={style.positionY}
            min={5}
            max={95}
            step={1}
            onChange={(v) => patchStyle({ positionY: Math.round(v) })}
            format={(v) => `${Math.round(v)}%`}
          />
        </div>

        <Field label="Mode">
          <Segmented<SubtitleMode>
            value={style.mode}
            onChange={(mode) => patchStyle({ mode })}
            options={[
              { value: 'full', label: 'Full', title: 'Show the whole cue with active-word highlight' },
              { value: 'partial', label: 'Partial', title: 'Show only the active word' },
            ]}
          />
        </Field>

        <Field label="Animation">
          <Segmented<SubtitleAnimation>
            value={style.animation}
            onChange={(animation) => patchStyle({ animation })}
            options={[
              { value: 'none', label: 'None' },
              { value: 'pop', label: 'Pop' },
              { value: 'rotate', label: 'Rotate' },
              { value: 'wiggle', label: 'Wiggle' },
            ]}
          />
        </Field>
      </PanelSection>
    </>
  )
}

// ---------------------------------------------------------------------------
// Tab: Color
// ---------------------------------------------------------------------------

function ColorTab({
  effects,
  patch,
}: {
  effects: EditorEffectsPayload
  patch: (partial: Partial<EditorEffectsPayload>) => void
}) {
  const grading: ColorGrading = { ...DEFAULT_COLOR_GRADING, ...(effects.colorGrading ?? {}) }
  const lutId = effects.lutPreset ?? 'none'
  const lutIntensity = effects.lutIntensity ?? 1

  const setGrading = (partial: Partial<ColorGrading>) => {
    patch({ colorGrading: { ...grading, ...partial } })
  }

  const gradingIsDefault = isColorGradingDefault(grading)

  return (
    <>
      <PanelSection
        icon={<SlidersHorizontal aria-hidden="true" />}
        title="Color Grading"
        action={
          <button
            type="button"
            disabled={gradingIsDefault}
            onClick={() => patch({ colorGrading: { ...DEFAULT_COLOR_GRADING } })}
            title="Reset all color grading sliders"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-ink-muted transition-colors hover:bg-raised hover:text-ink disabled:pointer-events-none disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Reset Color
          </button>
        }
      >
        <SliderRow
          label="Brightness"
          value={grading.brightness}
          min={0}
          max={2}
          step={0.01}
          onChange={(v) => setGrading({ brightness: v })}
          format={(v) => v.toFixed(2)}
        />
        <SliderRow
          label="Contrast"
          value={grading.contrast}
          min={0}
          max={2}
          step={0.01}
          onChange={(v) => setGrading({ contrast: v })}
          format={(v) => v.toFixed(2)}
        />
        <SliderRow
          label="Gamma"
          value={grading.gamma}
          min={0.2}
          max={3}
          step={0.01}
          onChange={(v) => setGrading({ gamma: v })}
          format={(v) => v.toFixed(2)}
        />
        <SliderRow
          label="Hue"
          value={grading.hue}
          min={-180}
          max={180}
          step={1}
          onChange={(v) => setGrading({ hue: v })}
          format={(v) => `${Math.round(v)}°`}
        />
        <SliderRow
          label="Saturation"
          value={grading.saturation}
          min={0}
          max={3}
          step={0.01}
          onChange={(v) => setGrading({ saturation: v })}
          format={(v) => v.toFixed(2)}
        />
        <SliderRow
          label="Vibrance"
          value={grading.vibrance}
          min={-1}
          max={1}
          step={0.01}
          onChange={(v) => setGrading({ vibrance: v })}
          format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`}
        />

        <div className="border-t border-line/60 pt-2">
          <span className="label mb-1 block">Channels</span>
          <div className="space-y-2">
            <SliderRow
              label="Red"
              value={grading.red}
              min={0}
              max={2}
              step={0.01}
              onChange={(v) => setGrading({ red: v })}
              format={(v) => v.toFixed(2)}
            />
            <SliderRow
              label="Green"
              value={grading.green}
              min={0}
              max={2}
              step={0.01}
              onChange={(v) => setGrading({ green: v })}
              format={(v) => v.toFixed(2)}
            />
            <SliderRow
              label="Blue"
              value={grading.blue}
              min={0}
              max={2}
              step={0.01}
              onChange={(v) => setGrading({ blue: v })}
              format={(v) => v.toFixed(2)}
            />
            <SliderRow
              label="Opacity"
              value={grading.opacity}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => setGrading({ opacity: v })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
          </div>
        </div>
      </PanelSection>

      <PanelSection icon={<Palette aria-hidden="true" />} title="LUT Color Filters">
        <div className="grid grid-cols-2 gap-1.5">
          {LUT_PRESETS.map((lut) => {
            const active = lut.id === lutId
            return (
              <button
                key={lut.id}
                type="button"
                aria-pressed={active}
                title={`Apply ${lut.label} color filter`}
                onClick={() => patch({ lutPreset: lut.id })}
                className={cn(
                  'overflow-hidden rounded-md border text-left transition-colors',
                  active ? 'border-accent/70 bg-accent/10' : 'border-line bg-canvas/40 hover:border-line-strong',
                )}
              >
                <span
                  className="block h-8 w-full"
                  style={{ backgroundImage: lut.previewGradient }}
                  aria-hidden="true"
                />
                <span className="flex items-center gap-1 px-1.5 py-1">
                  <span className={cn('truncate text-[10.5px] font-medium', active ? 'text-ink' : 'text-ink-muted')}>
                    {lut.label}
                  </span>
                  {active ? <Check className="ml-auto h-3 w-3 shrink-0 text-accent-text" aria-hidden="true" /> : null}
                </span>
              </button>
            )
          })}
        </div>

        <SliderRow
          label="LUT Intensity"
          value={lutIntensity}
          min={0}
          max={2}
          step={0.05}
          disabled={lutId === 'none'}
          onChange={(v) => patch({ lutIntensity: v })}
          format={(v) => `${v.toFixed(2)}×`}
        />
        {lutId !== 'none' ? (
          <p className="text-[10px] leading-snug text-ink-faint">
            0× bypasses the filter, 1× is the preset look, above 1× pushes it harder.
          </p>
        ) : null}
      </PanelSection>
    </>
  )
}

// ---------------------------------------------------------------------------
// Tab: VFX
// ---------------------------------------------------------------------------

function VfxTab({
  effects,
  patch,
  playheadSec,
  onSampleChromaKey,
}: {
  effects: EditorEffectsPayload
  patch: (partial: Partial<EditorEffectsPayload>) => void
  playheadSec: number
  onSampleChromaKey?: () => void | string | null | Promise<void | string | null>
}) {
  const layers = effects.vfxLayers ?? []
  const chroma: ChromaKeyConfig = { ...DEFAULT_CHROMA_KEY, ...(effects.chromaKey ?? {}) }
  const panZoom: PanZoomEffect = { ...DEFAULT_PAN_ZOOM, ...(effects.panZoom ?? {}) }
  const [sampling, setSampling] = useState(false)
  const [sampleError, setSampleError] = useState<string | null>(null)

  const setLayers = (next: VfxLayer[]) => patch({ vfxLayers: next })

  const addLayer = (effect: VfxEffectId) => {
    const start = Math.max(0, playheadSec)
    const layer: VfxLayer = {
      id: uid('vfx'),
      effect,
      startSec: start,
      endSec: start + 4,
      intensity: 60,
      enabled: true,
    }
    setLayers([...layers, layer])
  }

  const updateLayer = (id: string, partial: Partial<VfxLayer>) => {
    setLayers(layers.map((layer) => (layer.id === id ? { ...layer, ...partial } : layer)))
  }

  const removeLayer = (id: string) => {
    setLayers(layers.filter((layer) => layer.id !== id))
  }

  const setChroma = (partial: Partial<ChromaKeyConfig>) => {
    patch({ chromaKey: { ...chroma, ...partial } })
  }

  const sampleChromaColor = async () => {
    if (!onSampleChromaKey || sampling) return
    setSampling(true)
    setSampleError(null)
    try {
      const sampled = await onSampleChromaKey()
      if (typeof sampled === 'string' && /^#[0-9a-f]{6}$/i.test(sampled.trim())) {
        setChroma({ keyColor: sampled.trim().toLowerCase() })
      }
    } catch (e) {
      setSampleError(e instanceof Error ? e.message : 'Could not sample the frame at the playhead')
    } finally {
      setSampling(false)
    }
  }

  const setPanZoom = (partial: Partial<PanZoomEffect>) => {
    const next: PanZoomEffect = { ...panZoom, ...partial }
    if (next.minZoom > next.maxZoom) {
      // Keep the pair coherent whichever handle the user moved.
      if (partial.maxZoom !== undefined && partial.minZoom === undefined) next.minZoom = next.maxZoom
      else next.maxZoom = next.minZoom
    }
    patch({ panZoom: next })
  }

  return (
    <>
      <PanelSection icon={<Sparkles aria-hidden="true" />} title="Built-in Visual Effects">
        <p className="text-[11px] leading-snug text-ink-faint">
          Click an effect to add an adjustment layer at the playhead (4-second default span).
        </p>
        <div className="grid grid-cols-2 gap-1.5">
          {VFX_CATALOG.map((effect) => (
            <button
              key={effect.id}
              type="button"
              onClick={() => addLayer(effect.id)}
              title={`${effect.desc} — add at playhead`}
              className="flex min-w-0 items-start gap-1.5 rounded-md border border-line bg-canvas/40 px-1.5 py-1.5 text-left transition-colors hover:border-accent/60 hover:bg-raised"
            >
              <span className="mt-px shrink-0 text-ink-faint [&>svg]:h-3.5 [&>svg]:w-3.5">{vfxIcon(effect.id)}</span>
              <span className="min-w-0">
                <span className="block truncate text-[11px] font-medium text-ink">{effect.label}</span>
                <span className="block truncate text-[10px] text-ink-faint">{effect.desc}</span>
              </span>
            </button>
          ))}
        </div>
      </PanelSection>

      <PanelSection icon={<Layers aria-hidden="true" />} title={`Adjustment Layers${layers.length ? ` · ${layers.length}` : ''}`}>
        {layers.length === 0 ? (
          <EmptyHint>No visual effect layers yet. Click an effect above to add one at the playhead.</EmptyHint>
        ) : (
          <div className="space-y-2">
            {layers.map((layer) => {
              const meta = VFX_CATALOG.find((item) => item.id === layer.effect)
              const label = meta?.label ?? layer.effect
              const activeNow = layer.enabled && layer.intensity > 0 && isTimeActive(layer.startSec, layer.endSec, playheadSec)
              return (
                <div
                  key={layer.id}
                  className={cn(
                    'rounded-md border px-2 py-1.5 transition-colors',
                    activeNow ? 'border-accent/60 bg-accent/10' : 'border-line bg-canvas/40',
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        'shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5',
                        activeNow ? 'text-accent-text' : 'text-ink-faint',
                      )}
                    >
                      {vfxIcon(layer.effect)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">{label}</span>
                    {activeNow ? (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" title="Active at the playhead" />
                    ) : null}
                    <Switch
                      checked={layer.enabled}
                      onChange={(v) => updateLayer(layer.id, { enabled: v })}
                      label={`${label} enabled`}
                    />
                    <IconButton label={`Delete ${label} layer`} danger onClick={() => removeLayer(layer.id)}>
                      <Trash2 aria-hidden="true" />
                    </IconButton>
                  </div>
                  <div className="mt-1.5">
                    <SliderRow
                      label="Intensity"
                      value={layer.intensity}
                      min={0}
                      max={100}
                      step={1}
                      disabled={!layer.enabled}
                      onChange={(v) => updateLayer(layer.id, { intensity: Math.round(v) })}
                      format={(v) => `${Math.round(v)}%`}
                    />
                  </div>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    <label className="flex items-center gap-1.5">
                      <span className="w-8 shrink-0 text-[10px] text-ink-faint">Start</span>
                      <TimeInput
                        value={layer.startSec}
                        ariaLabel={`${label} start seconds`}
                        onChange={(v) =>
                          updateLayer(layer.id, { startSec: v, endSec: Math.max(layer.endSec, v + 0.1) })
                        }
                      />
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span className="w-8 shrink-0 text-[10px] text-ink-faint">End</span>
                      <TimeInput
                        value={layer.endSec}
                        ariaLabel={`${label} end seconds`}
                        onChange={(v) =>
                          updateLayer(layer.id, { endSec: Math.max(v, layer.startSec + 0.1) })
                        }
                      />
                    </label>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </PanelSection>

      <PanelSection
        icon={<Pipette aria-hidden="true" />}
        title="Chroma Key / Green Screen"
        action={
          <Switch
            checked={chroma.enabled}
            onChange={(v) => setChroma({ enabled: v })}
            label="Chroma key enabled"
          />
        }
      >
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Key Color" className="min-w-[120px] flex-1">
            <ColorInput value={chroma.keyColor} onChange={(v) => setChroma({ keyColor: v })} label="Chroma key" />
          </Field>
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
            disabled={!onSampleChromaKey || sampling}
            onClick={() => void sampleChromaColor()}
            title={
              onSampleChromaKey
                ? 'Sample the dominant key color from the video frame at the playhead'
                : 'Frame sampling is unavailable'
            }
          >
            {sampling ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Pipette className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {sampling ? 'Sampling…' : 'Sample at Playhead'}
          </Button>
        </div>
        {sampleError ? <p className="text-[11px] text-danger-text">{sampleError}</p> : null}

        <SliderRow
          label="Similarity"
          value={chroma.similarity}
          min={0.01}
          max={0.5}
          step={0.01}
          onChange={(v) => setChroma({ similarity: v })}
          format={(v) => v.toFixed(2)}
        />
        <SliderRow
          label="Blend"
          value={chroma.blend}
          min={0}
          max={0.3}
          step={0.01}
          onChange={(v) => setChroma({ blend: v })}
          format={(v) => v.toFixed(2)}
        />
        <SliderRow
          label="Spill Suppression"
          value={chroma.spillSuppression}
          min={0}
          max={1}
          step={0.01}
          onChange={(v) => setChroma({ spillSuppression: v })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
      </PanelSection>

      <PanelSection
        icon={<Zap aria-hidden="true" />}
        title="Pan & Zoom Effect"
        action={
          <Switch
            checked={panZoom.enabled}
            onChange={(v) => setPanZoom({ enabled: v })}
            label="Pan and zoom enabled"
          />
        }
      >
        <SliderRow
          label="Min Zoom"
          value={panZoom.minZoom}
          min={1}
          max={3}
          step={0.05}
          onChange={(v) => setPanZoom({ minZoom: v })}
          format={(v) => `${v.toFixed(2)}×`}
        />
        <SliderRow
          label="Max Zoom"
          value={panZoom.maxZoom}
          min={1}
          max={4}
          step={0.05}
          onChange={(v) => setPanZoom({ maxZoom: v })}
          format={(v) => `${v.toFixed(2)}×`}
        />
        <div className="grid grid-cols-2 gap-2">
          <SliderRow
            label="Target X"
            value={panZoom.targetX}
            min={0}
            max={100}
            step={1}
            onChange={(v) => setPanZoom({ targetX: Math.round(v) })}
            format={(v) => `${Math.round(v)}%`}
          />
          <SliderRow
            label="Target Y"
            value={panZoom.targetY}
            min={0}
            max={100}
            step={1}
            onChange={(v) => setPanZoom({ targetY: Math.round(v) })}
            format={(v) => `${Math.round(v)}%`}
          />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex items-center gap-1.5">
            <span className="w-8 shrink-0 text-[10px] text-ink-faint">Start</span>
            <TimeInput
              value={panZoom.startSec}
              ariaLabel="Pan and zoom start seconds"
              onChange={(v) => setPanZoom({ startSec: v, endSec: Math.max(panZoom.endSec, v + 0.1) })}
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="w-8 shrink-0 text-[10px] text-ink-faint">End</span>
            <TimeInput
              value={panZoom.endSec}
              ariaLabel="Pan and zoom end seconds"
              onChange={(v) => setPanZoom({ endSec: Math.max(v, panZoom.startSec + 0.1) })}
            />
          </label>
        </div>
        <p className="text-[10px] leading-snug text-ink-faint">
          Zooms from min to max across the window, anchored at the target X/Y focus point.
        </p>
      </PanelSection>
    </>
  )
}

// ---------------------------------------------------------------------------
// Tab: Audio+
// ---------------------------------------------------------------------------

function AudioPlusTab({
  effects,
  patch,
  durationSec,
  audioTracks,
}: {
  effects: EditorEffectsPayload
  patch: (partial: Partial<EditorEffectsPayload>) => void
  durationSec: number
  audioTracks: ClipAudioTrack[]
}) {
  const detached = effects.detachedAudio ?? []
  const setDetached = (next: DetachedAudioClip[]) => patch({ detachedAudio: next })

  const detachTrack = (track: ClipAudioTrack) => {
    const clip: DetachedAudioClip = {
      id: uid('audio'),
      stream: track.stream,
      label: track.label,
      srcIn: 0,
      srcOut: Math.max(0.1, durationSec > 0 ? durationSec : 0.1),
      outStart: 0,
      volume: 1,
      muted: false,
    }
    setDetached([...detached, clip])
  }

  const updateClip = (id: string, partial: Partial<DetachedAudioClip>) => {
    setDetached(detached.map((clip) => (clip.id === id ? { ...clip, ...partial } : clip)))
  }

  const removeClip = (id: string) => {
    setDetached(detached.filter((clip) => clip.id !== id))
  }

  return (
    <>
      <PanelSection icon={<AudioLines aria-hidden="true" />} title="Detach Multi-Track Audio">
        <p className="text-[11px] leading-snug text-ink-faint">
          Turn a recorded track into an independent clip you can move, trim, mute, or boost up to 400%.
        </p>
        {audioTracks.length === 0 ? (
          <EmptyHint>No audio tracks available in this clip.</EmptyHint>
        ) : (
          <div className="space-y-1.5">
            {audioTracks.map((track) => (
              <div
                key={track.stream}
                className="flex items-center gap-2 rounded-md border border-line bg-canvas/40 px-2 py-1.5"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-raised text-ink-muted">
                  <Music2 className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-medium text-ink">{track.label}</p>
                  <p className="tabular truncate text-[10px] text-ink-faint">
                    Stream {track.stream} · {formatSec(durationSec)}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  className="shrink-0"
                  onClick={() => detachTrack(track)}
                  title={`Detach ${track.label} into an editable audio clip`}
                >
                  <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                  Detach Track
                </Button>
              </div>
            ))}
          </div>
        )}
      </PanelSection>

      <PanelSection
        icon={<AudioLines aria-hidden="true" />}
        title={`Detached Audio Clips${detached.length ? ` · ${detached.length}` : ''}`}
      >
        {detached.length === 0 ? (
          <EmptyHint>
            No detached clips yet. Detach a track above to position, trim, boost, or mute it independently.
          </EmptyHint>
        ) : (
          <div className="space-y-2">
            {detached.map((clip) => {
              const muted = clip.muted
              return (
                <div key={clip.id} className="rounded-md border border-line bg-canvas/40 px-2 py-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">{clip.label}</span>
                    <span className="shrink-0 rounded bg-raised px-1 py-px text-[10px] uppercase tracking-wide text-ink-faint">
                      stream {clip.stream}
                    </span>
                    <button
                      type="button"
                      aria-label={`${clip.label} ${muted ? 'unmute' : 'mute'}`}
                      aria-pressed={muted}
                      title={muted ? 'Unmute detached clip' : 'Mute detached clip'}
                      onClick={() => updateClip(clip.id, { muted: !muted })}
                      className={cn(
                        'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border transition-colors [&>svg]:h-3.5 [&>svg]:w-3.5',
                        muted
                          ? 'border-danger/50 bg-danger-soft text-danger-text'
                          : 'border-line/70 bg-canvas/40 text-ink-muted hover:border-line-strong hover:bg-raised hover:text-ink',
                      )}
                    >
                      {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                    </button>
                    <IconButton label="Delete detached clip" danger onClick={() => removeClip(clip.id)}>
                      <Trash2 aria-hidden="true" />
                    </IconButton>
                  </div>

                  <div className="mt-2 grid grid-cols-3 gap-1.5">
                    <Field label="Out Start">
                      <TimeInput
                        value={clip.outStart}
                        ariaLabel={`${clip.label} timeline start seconds`}
                        onChange={(v) => updateClip(clip.id, { outStart: v })}
                      />
                    </Field>
                    <Field label="Src In">
                      <TimeInput
                        value={clip.srcIn}
                        ariaLabel={`${clip.label} source in seconds`}
                        onChange={(v) =>
                          updateClip(clip.id, { srcIn: v, srcOut: Math.max(clip.srcOut, v + 0.1) })
                        }
                      />
                    </Field>
                    <Field label="Src Out">
                      <TimeInput
                        value={clip.srcOut}
                        ariaLabel={`${clip.label} source out seconds`}
                        onChange={(v) =>
                          updateClip(clip.id, { srcOut: Math.max(v, clip.srcIn + 0.1) })
                        }
                      />
                    </Field>
                  </div>

                  <label className={cn('mt-2 block', muted && 'opacity-60')}>
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="label">Volume Boost</span>
                      <span
                        className={cn(
                          'tabular text-[11px]',
                          clip.volume > 1 ? 'text-accent-text' : 'text-ink-faint',
                        )}
                      >
                        {Math.round(clip.volume * 100)}%
                      </span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={4}
                      step={0.05}
                      value={clamp(clip.volume, 0, 4)}
                      aria-label={`${clip.label} volume boost percent`}
                      onChange={(e) => updateClip(clip.id, { volume: Number(e.target.value) })}
                      className="mt-1 block w-full cursor-pointer accent-accent"
                    />
                  </label>
                </div>
              )
            })}
          </div>
        )}
      </PanelSection>
    </>
  )
}

// ---------------------------------------------------------------------------
// Tabbed inspector
// ---------------------------------------------------------------------------

const TABS: { id: EditorPanelTab; label: string; icon: ReactNode }[] = [
  { id: 'text', label: 'Text', icon: <Type aria-hidden="true" /> },
  { id: 'subtitles', label: 'Subtitles', icon: <Captions aria-hidden="true" /> },
  { id: 'color', label: 'Color', icon: <Palette aria-hidden="true" /> },
  { id: 'vfx', label: 'VFX', icon: <Sparkles aria-hidden="true" /> },
  { id: 'audio', label: 'Audio+', icon: <AudioLines aria-hidden="true" /> },
]

/**
 * Right-side tabbed effects inspector for the Rewind clip editor.
 *
 * Fully controlled: every edit hands a new `EditorEffectsPayload` to `onChange`,
 * so the parent owns undo/save and can drive the preview overlay from one state.
 */
export function EditorPanels({
  effects,
  onChange,
  playheadSec,
  durationSec = 0,
  audioTracks = [],
  selectedTextId,
  onSelectText,
  onSeek,
  onAutoSubtitles,
  subtitleBusy,
  subtitleProgress,
  subtitleStatus,
  onSampleChromaKey,
  activeTab,
  onTabChange,
  initialTab = 'text',
  className,
}: EditorPanelsProps) {
  const [internalTab, setInternalTab] = useState<EditorPanelTab>(initialTab)
  const [internalSelected, setInternalSelected] = useState<string | null>(null)

  const tab = activeTab ?? internalTab
  const selectedId = selectedTextId !== undefined ? selectedTextId : internalSelected

  const patch = (partial: Partial<EditorEffectsPayload>) => {
    onChange({ ...effects, ...partial })
  }

  const changeTab = (next: EditorPanelTab) => {
    setInternalTab(next)
    onTabChange?.(next)
  }

  const selectText = (id: string | null) => {
    setInternalSelected(id)
    onSelectText?.(id)
  }

  return (
    <aside
      className={cn(
        'flex h-full min-h-0 w-full flex-col overflow-hidden rounded-lg border border-line bg-surface text-ink',
        className,
      )}
      aria-label="Editor effects"
    >
      <div role="tablist" aria-label="Effect categories" className="grid shrink-0 grid-cols-5 border-b border-line bg-canvas/40">
        {TABS.map((item) => {
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`editor-panel-${item.id}`}
              id={`editor-tab-${item.id}`}
              onClick={() => changeTab(item.id)}
              className={cn(
                'relative flex flex-col items-center justify-center gap-0.5 px-1 py-2 text-[10px] font-medium transition-colors [&>svg]:h-3.5 [&>svg]:w-3.5',
                active ? 'text-accent-text' : 'text-ink-muted hover:bg-raised/50 hover:text-ink',
              )}
            >
              {item.icon}
              <span className="max-w-full truncate">{item.label}</span>
              {active ? (
                <span className="absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-accent" aria-hidden="true" />
              ) : null}
            </button>
          )
        })}
      </div>

      <div
        role="tabpanel"
        id={`editor-panel-${tab}`}
        aria-labelledby={`editor-tab-${tab}`}
        className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5"
      >
        {tab === 'text' ? (
          <TextTab
            effects={effects}
            patch={patch}
            playheadSec={playheadSec}
            selectedId={selectedId}
            selectText={selectText}
          />
        ) : tab === 'subtitles' ? (
          <SubtitlesTab
            effects={effects}
            patch={patch}
            playheadSec={playheadSec}
            audioTracks={audioTracks}
            onSeek={onSeek}
            onAutoSubtitles={onAutoSubtitles}
            subtitleBusy={subtitleBusy}
            subtitleProgress={subtitleProgress}
            subtitleStatus={subtitleStatus}
          />
        ) : tab === 'color' ? (
          <ColorTab effects={effects} patch={patch} />
        ) : tab === 'vfx' ? (
          <VfxTab
            effects={effects}
            patch={patch}
            playheadSec={playheadSec}
            onSampleChromaKey={onSampleChromaKey}
          />
        ) : (
          <AudioPlusTab
            effects={effects}
            patch={patch}
            durationSec={durationSec}
            audioTracks={audioTracks}
          />
        )}
      </div>
    </aside>
  )
}
