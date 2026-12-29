import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import {
  DEFAULT_COLOR_GRADING,
  DEFAULT_SUBTITLE_STYLE,
  LUT_PRESETS,
  type EditorEffectsPayload,
  type SubtitleAnimation,
  type SubtitleCue,
  type SubtitleStyle,
  type SubtitleWord,
  type TextOverlayItem,
  type VfxLayer,
} from '@shared/editor-effects.js'
import { cn } from './ui'

// ---------------------------------------------------------------------------
// Public props
// ---------------------------------------------------------------------------

export interface EditorPreviewOverlayProps {
  effects: EditorEffectsPayload
  playheadSec: number
  selectedTextId?: string | null
  onSelectText?: (id: string | null) => void
  /** Called continuously while dragging an overlay, in normalized 0..100 stage coordinates. */
  onMoveText?: (id: string, x: number, y: number) => void
  /** Called continuously while dragging the subtitle track on the preview, in normalized 5..95 stage coordinates. */
  onMoveSubtitle?: (x: number, y: number) => void
  className?: string
}

// ---------------------------------------------------------------------------
// Math & color helpers
// ---------------------------------------------------------------------------

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

/** Compact numeric formatting so filter strings stay small and readable. */
function fmt(n: number, digits = 3): string {
  return Number(n.toFixed(digits)).toString()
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

/** Applies an extra alpha multiplier to any hex / rgb / rgba color. */
function withAlpha(input: string, alpha: number): string {
  const c = parseCssColor(input)
  if (!c) return input
  const a = clamp(c.a * alpha, 0, 1)
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${fmt(a, 3)})`
}

// ---------------------------------------------------------------------------
// Live video style: color grading + LUT + VFX layers + Pan & Zoom
// ---------------------------------------------------------------------------

/**
 * Computes the real-time CSS to apply directly to the editor's `<video>`:
 * color grading, LUT approximation, active VFX layers and Pan & Zoom all land in
 * `filter`, `opacity`, and `transform`. Text, subtitles and overlay-only VFX
 * (scanlines, vignette, shockwave ring, grain) are drawn by `EditorPreviewOverlay`.
 *
 * Notes on CSS filter limits: gamma, RGB channel trims and vibrance have no native
 * filter functions, so they are approximated with brightness / saturate / sepia /
 * hue-rotate blends. Export still runs the exact FFmpeg filters from `cut-effects.ts`.
 */
export function computePreviewVideoStyle(effects: EditorEffectsPayload, playheadSec: number): CSSProperties {
  const cg = { ...DEFAULT_COLOR_GRADING, ...(effects.colorGrading ?? {}) }
  const filters: string[] = []

  const r = clamp(cg.red, 0, 2)
  const g = clamp(cg.green, 0, 2)
  const b = clamp(cg.blue, 0, 2)
  const gamma = clamp(cg.gamma, 0.2, 3)
  const channelAverage = (r + g + b) / 3

  // Approximate gamma with a midtone brightness lift, and channel trims with an
  // average brightness plus a warm/cool shift below.
  const brightness = clamp(cg.brightness, 0, 2) * Math.sqrt(gamma) * channelAverage
  if (Math.abs(brightness - 1) > 0.001) filters.push(`brightness(${fmt(brightness)})`)

  const contrast = clamp(cg.contrast, 0, 2)
  if (Math.abs(contrast - 1) > 0.001) filters.push(`contrast(${fmt(contrast)})`)

  const saturation = Math.max(0, clamp(cg.saturation, 0, 3) + clamp(cg.vibrance, -1, 1) * 0.5)
  if (Math.abs(saturation - 1) > 0.001) filters.push(`saturate(${fmt(saturation)})`)

  const hue = clamp(cg.hue, -180, 180)
  if (Math.abs(hue) > 0.01) filters.push(`hue-rotate(${fmt(hue, 1)}deg)`)

  // Channel bias: red-heavy is warmed with sepia; cool is hue-shifted; green vs
  // blue shifts hue clockwise/counter-clockwise.
  const warm = r - (g + b) / 2
  if (Math.abs(warm) > 0.015) {
    filters.push(`sepia(${fmt(clamp(Math.abs(warm) * 0.42, 0, 0.85))})`)
    if (warm < 0) filters.push(`hue-rotate(${fmt(clamp(warm * 42, -50, 0), 1)}deg)`)
  }
  const greenBlue = g - b
  if (Math.abs(greenBlue) > 0.015) {
    filters.push(`hue-rotate(${fmt(clamp(greenBlue * 24, -48, 48), 1)}deg)`)
  }

  // LUT color filter preset, scaled by intensity 0..2x.
  if (effects.lutPreset && effects.lutPreset !== 'none') {
    const preset = LUT_PRESETS.find((lut) => lut.id === effects.lutPreset)
    const intensity = clamp(effects.lutIntensity ?? 1, 0, 2)
    if (preset && intensity > 0.001) {
      const lutFilter = preset.cssFilter(intensity).trim()
      if (lutFilter) filters.push(lutFilter)
    }
  }

  // Pan & Zoom: linear interpolation across its start/end window.
  let zoom = 1
  let originX = 50
  let originY = 50
  let panZoomActive = false
  const pz = effects.panZoom
  if (pz?.enabled && pz.endSec > pz.startSec && playheadSec >= pz.startSec && playheadSec <= pz.endSec) {
    const progress = clamp((playheadSec - pz.startSec) / (pz.endSec - pz.startSec), 0, 1)
    zoom = clamp(pz.minZoom + (pz.maxZoom - pz.minZoom) * progress, 0.1, 8)
    originX = clamp(pz.targetX, 0, 100)
    originY = clamp(pz.targetY, 0, 100)
    panZoomActive = true
  }

  // Active VFX layers at the playhead.
  let pulse = 1
  for (const layer of effects.vfxLayers ?? []) {
    if (!layer.enabled || layer.intensity <= 0) continue
    if (!isTimeActive(layer.startSec, layer.endSec, playheadSec)) continue
    const k = clamp(layer.intensity / 100, 0, 1)
    switch (layer.effect) {
      case 'blur':
        filters.push(`blur(${fmt(k * 12, 2)}px)`)
        break
      case 'radial-blur':
        filters.push(`blur(${fmt(k * 4, 2)}px)`)
        break
      case 'bloom':
        filters.push(`brightness(${fmt(1 + 0.1 * k)})`)
        filters.push(`contrast(${fmt(1 + 0.15 * k)})`)
        filters.push(`saturate(${fmt(1 + 0.2 * k)})`)
        break
      case 'glow':
        filters.push(`brightness(${fmt(1 + 0.07 * k)})`)
        filters.push(`contrast(${fmt(1 + 0.08 * k)})`)
        filters.push(`saturate(${fmt(1 + 0.12 * k)})`)
        break
      case 'crt':
        filters.push(`contrast(${fmt(1 + 0.1 * k)})`)
        filters.push(`saturate(${fmt(1 + 0.25 * k)})`)
        break
      case 'old-film':
        filters.push(`sepia(${fmt(0.65 * k)})`)
        filters.push(`contrast(${fmt(1 - 0.05 * k)})`)
        filters.push(`brightness(${fmt(1 - 0.03 * k)})`)
        filters.push(`saturate(${fmt(1 - 0.22 * k)})`)
        break
      case 'rgb-split':
        filters.push(`saturate(${fmt(1 + 0.2 * k)})`)
        filters.push(`contrast(${fmt(1 + 0.06 * k)})`)
        break
      case 'shockwave': {
        const span = Math.max(0.001, layer.endSec - layer.startSec)
        const progress = clamp((playheadSec - layer.startSec) / span, 0, 1)
        const fade = 1 - progress
        filters.push(`brightness(${fmt(1 + 0.25 * k * fade)})`)
        filters.push(`contrast(${fmt(1 + 0.2 * k)})`)
        pulse = Math.max(pulse, 1 + 0.07 * k * fade)
        break
      }
      case 'noise':
        filters.push(`contrast(${fmt(1 + 0.06 * k)})`)
        break
      // Pixelate is drawn as a mosaic grid overlay; CSS filters cannot downsample blocks.
      case 'pixelate':
      default:
        break
    }
  }

  const scale = zoom * pulse
  const hasTransform = Math.abs(scale - 1) > 0.0005

  return {
    filter: filters.length > 0 ? filters.join(' ') : 'none',
    opacity: clamp(cg.opacity, 0, 1),
    transform: hasTransform ? `scale(${fmt(scale, 4)})` : 'none',
    transformOrigin: panZoomActive ? `${fmt(originX, 2)}% ${fmt(originY, 2)}%` : '50% 50%',
  }
}

// ---------------------------------------------------------------------------
// Typography builders (720p reference height, matching cut-effects ASS sizing)
// ---------------------------------------------------------------------------

const REFERENCE_HEIGHT = 720

function textTypographyStyle(item: TextOverlayItem, fontScale: number): CSSProperties {
  const px = (n: number) => n * fontScale
  const shadows: string[] = []
  if (item.shadowEnabled) {
    const angle = (item.shadowAngle * Math.PI) / 180
    const dx = Math.cos(angle) * item.shadowDistance * fontScale
    const dy = Math.sin(angle) * item.shadowDistance * fontScale
    shadows.push(
      `${dx.toFixed(1)}px ${dy.toFixed(1)}px ${Math.max(0, px(item.shadowBlur)).toFixed(1)}px ${withAlpha(item.shadowColor, item.shadowOpacity)}`,
    )
  }
  const hasStroke = item.strokeWidth > 0
  const hasBg = Boolean(item.bgColor && item.bgColor !== 'transparent')
  return {
    fontFamily: `'${item.fontFamily}', sans-serif`,
    fontSize: px(item.fontSize),
    fontWeight: item.bold ? 800 : 400,
    fontStyle: item.italic ? 'italic' : 'normal',
    color: item.color,
    textAlign: item.align,
    lineHeight: 1.15,
    // Doubled width + paint-order stroke-then-fill keeps the visible stroke outside.
    WebkitTextStrokeWidth: hasStroke ? px(item.strokeWidth) * 2 : undefined,
    WebkitTextStrokeColor: hasStroke ? item.strokeColor : undefined,
    paintOrder: 'stroke fill',
    textShadow: shadows.length > 0 ? shadows.join(', ') : undefined,
    backgroundColor: hasBg ? item.bgColor : 'transparent',
    borderRadius: hasBg ? px(item.bgRadius) : undefined,
    padding: hasBg ? px(item.bgPadding) : undefined,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  }
}

function subtitleTypographyStyle(style: SubtitleStyle, fontScale: number): CSSProperties {
  const px = (n: number) => n * fontScale
  const hasStroke = style.strokeWidth > 0
  const hasBg = Boolean(style.bgColor && style.bgColor !== 'transparent')
  return {
    fontFamily: `'${style.fontFamily}', sans-serif`,
    fontSize: px(style.fontSize),
    fontWeight: style.bold ? 800 : 500,
    fontStyle: style.italic ? 'italic' : 'normal',
    lineHeight: 1.2,
    WebkitTextStrokeWidth: hasStroke ? px(style.strokeWidth) * 2 : undefined,
    WebkitTextStrokeColor: hasStroke ? style.strokeColor : undefined,
    paintOrder: 'stroke fill',
    textShadow: hasStroke
      ? `0 ${Math.max(1, px(2)).toFixed(1)}px ${Math.max(2, px(4)).toFixed(1)}px rgba(0, 0, 0, 0.55)`
      : undefined,
    backgroundColor: hasBg ? style.bgColor : 'transparent',
    borderRadius: hasBg ? px(style.bgRadius) : undefined,
    padding: hasBg ? `${px(8).toFixed(1)}px ${px(14).toFixed(1)}px` : undefined,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  }
}

// ---------------------------------------------------------------------------
// Subtitle timing
// ---------------------------------------------------------------------------

function wordsForCue(cue: SubtitleCue): SubtitleWord[] {
  if (cue.words && cue.words.length > 0) return cue.words
  const tokens = cue.text.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return []
  const total = Math.max(0.01, cue.endSec - cue.startSec)
  const step = total / tokens.length
  return tokens.map((word, index) => ({
    word,
    startSec: cue.startSec + index * step,
    endSec: cue.startSec + (index + 1) * step,
  }))
}

/** Active word index at time t; falls back to the nearest boundary on gaps. */
function activeWordIndex(words: SubtitleWord[], t: number): number {
  if (words.length === 0) return -1
  const exact = words.findIndex((w) => t >= w.startSec && t < w.endSec)
  if (exact >= 0) return exact
  let fallback = 0
  for (let i = 0; i < words.length; i++) {
    if (words[i].startSec <= t) fallback = i
    else break
  }
  return fallback
}

// ---------------------------------------------------------------------------
// Overlay-only VFX: CRT scanlines, old-film vignette, shockwave ring, grain
// ---------------------------------------------------------------------------

const NOISE_SVG =
  "<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter><rect width='100%' height='100%' filter='url(#n)'/></svg>"
const NOISE_BG = `url("data:image/svg+xml,${encodeURIComponent(NOISE_SVG)}")`

const OVERLAY_CSS = `
@keyframes rewind-sub-pop {
  0% { transform: scale(0.78); }
  55% { transform: scale(1.12); }
  100% { transform: scale(1); }
}
@keyframes rewind-sub-rotate {
  0% { transform: rotate(-7deg) scale(0.9); }
  55% { transform: rotate(3deg) scale(1.05); }
  100% { transform: rotate(0deg) scale(1); }
}
@keyframes rewind-sub-wiggle {
  0% { transform: translateX(0) rotate(0deg); }
  20% { transform: translateX(-3px) rotate(-3deg); }
  40% { transform: translateX(3px) rotate(3deg); }
  60% { transform: translateX(-2px) rotate(-2deg); }
  80% { transform: translateX(2px) rotate(2deg); }
  100% { transform: translateX(0) rotate(0deg); }
}
.rew-sub-pop { animation: rewind-sub-pop 240ms cubic-bezier(0.22, 1.2, 0.36, 1) both; }
.rew-sub-rotate { animation: rewind-sub-rotate 280ms cubic-bezier(0.22, 1.2, 0.36, 1) both; }
.rew-sub-wiggle { animation: rewind-sub-wiggle 420ms ease-in-out both; }
@keyframes rewind-grain-shift {
  0% { background-position: 0 0; }
  25% { background-position: -46px 32px; }
  50% { background-position: 34px -28px; }
  75% { background-position: -28px -38px; }
  100% { background-position: 0 0; }
}
.rew-grain { animation: rewind-grain-shift 0.32s steps(1) infinite; }
@media (prefers-reduced-motion: reduce) {
  .rew-sub-pop, .rew-sub-rotate, .rew-sub-wiggle, .rew-grain {
    animation: none !important;
  }
}
`

const ANIMATION_CLASS: Record<SubtitleAnimation, string | undefined> = {
  none: undefined,
  pop: 'rew-sub-pop',
  rotate: 'rew-sub-rotate',
  wiggle: 'rew-sub-wiggle',
}

function buildVfxOverlayNodes(layers: VfxLayer[], playheadSec: number): ReactNode[] {
  const nodes: ReactNode[] = []
  for (const layer of layers) {
    if (!layer.enabled || layer.intensity <= 0) continue
    if (!isTimeActive(layer.startSec, layer.endSec, playheadSec)) continue
    const k = clamp(layer.intensity / 100, 0, 1)
    const key = `${layer.id}-${layer.effect}`

    switch (layer.effect) {
      case 'crt':
        nodes.push(
          <div key={key} className="pointer-events-none absolute inset-0" style={{ opacity: k }}>
            <div
              className="absolute inset-0"
              style={{
                backgroundImage:
                  'repeating-linear-gradient(0deg, rgba(0,0,0,0.55) 0px, rgba(0,0,0,0.55) 1px, transparent 1px, transparent 3px)',
                mixBlendMode: 'multiply',
              }}
            />
            <div
              className="absolute inset-0"
              style={{
                backgroundImage:
                  'repeating-linear-gradient(90deg, rgba(255,0,64,0.12) 0px, rgba(255,0,64,0.12) 1px, rgba(0,255,128,0.1) 1px, rgba(0,255,128,0.1) 2px, rgba(0,96,255,0.12) 2px, rgba(0,96,255,0.12) 3px)',
                mixBlendMode: 'screen',
              }}
            />
            <div
              className="absolute inset-0"
              style={{ background: 'radial-gradient(ellipse at center, transparent 58%, rgba(0,0,0,0.55) 100%)' }}
            />
          </div>,
        )
        break

      case 'old-film':
        nodes.push(
          <div
            key={key}
            className="pointer-events-none absolute inset-0"
            style={{ opacity: Math.min(1, k * 0.95) }}
          >
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse at center, transparent 42%, rgba(24,12,0,0.55) 78%, rgba(8,4,0,0.9) 100%)',
              }}
            />
            <div
              className="rew-grain absolute inset-0"
              style={{
                backgroundImage: NOISE_BG,
                backgroundSize: '180px 180px',
                opacity: 0.42,
                mixBlendMode: 'overlay',
              }}
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(180deg, rgba(255,214,150,0.12), transparent 35%, rgba(40,20,0,0.18))',
                mixBlendMode: 'soft-light',
              }}
            />
          </div>,
        )
        break

      case 'shockwave': {
        const span = Math.max(0.001, layer.endSec - layer.startSec)
        const progress = clamp((playheadSec - layer.startSec) / span, 0, 1)
        const fade = 1 - progress
        const size = 8 + progress * 135
        nodes.push(
          <div
            key={key}
            className="pointer-events-none absolute inset-0"
            style={{ opacity: clamp(k * 1.05, 0, 1) }}
          >
            <div
              className="absolute left-1/2 top-1/2 rounded-full"
              style={{
                width: `${size}%`,
                aspectRatio: '1 / 1',
                transform: 'translate(-50%, -50%)',
                border: `${Math.max(2, fade * 10 * k).toFixed(1)}px solid rgba(255,255,255,${fmt(fade * 0.9)})`,
                boxShadow: `0 0 ${(26 * k).toFixed(1)}px rgba(255,255,255,${fmt(fade * 0.5)}), inset 0 0 ${(20 * k).toFixed(1)}px rgba(255,255,255,${fmt(fade * 0.35)})`,
              }}
            />
            <div
              className="absolute inset-0"
              style={{
                background: `radial-gradient(circle at center, rgba(255,255,255,${fmt(fade * 0.28)}) 0%, transparent 60%)`,
                mixBlendMode: 'screen',
              }}
            />
          </div>,
        )
        break
      }

      case 'noise':
        nodes.push(
          <div
            key={key}
            className="rew-grain pointer-events-none absolute inset-0"
            style={{
              backgroundImage: NOISE_BG,
              backgroundSize: '180px 180px',
              opacity: k * 0.42,
              mixBlendMode: 'overlay',
            }}
          />,
        )
        break

      case 'pixelate': {
        const cell = 4 + k * 14
        nodes.push(
          <div
            key={key}
            className="pointer-events-none absolute inset-0"
            style={{
              opacity: 0.18 + k * 0.5,
              backgroundImage: `repeating-linear-gradient(0deg, rgba(0,0,0,0.55) 0px, rgba(0,0,0,0.55) 1.5px, transparent 1.5px, transparent ${(cell * 2).toFixed(1)}px), repeating-linear-gradient(90deg, rgba(0,0,0,0.55) 0px, rgba(0,0,0,0.55) 1.5px, transparent 1.5px, transparent ${(cell * 2).toFixed(1)}px)`,
            }}
          />,
        )
        break
      }

      case 'bloom':
        nodes.push(
          <div
            key={key}
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(ellipse at 50% 45%, rgba(255,246,224,0.34) 0%, rgba(255,246,224,0.08) 42%, transparent 72%)',
              opacity: k,
              mixBlendMode: 'screen',
            }}
          />,
        )
        break

      case 'glow':
        nodes.push(
          <div
            key={key}
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(circle at 50% 50%, rgba(255,255,255,0.2) 0%, rgba(255,255,255,0.06) 38%, transparent 70%)',
              opacity: k,
              mixBlendMode: 'screen',
            }}
          />,
        )
        break

      case 'rgb-split':
        nodes.push(
          <div
            key={key}
            className="pointer-events-none absolute inset-0"
            style={{
              opacity: 0.4 + k * 0.4,
              background: `linear-gradient(90deg, rgba(255,0,64,${fmt(0.42 * k)}) 0%, transparent 12%, transparent 88%, rgba(0,208,255,${fmt(0.42 * k)}) 100%)`,
              mixBlendMode: 'screen',
            }}
          />,
        )
        break

      case 'radial-blur':
        nodes.push(
          <div
            key={key}
            className="pointer-events-none absolute inset-0"
            style={{
              background: `radial-gradient(circle at center, transparent 48%, rgba(0,0,0,${fmt(0.35 * k)}) 100%)`,
            }}
          />,
        )
        break

      default:
        break
    }
  }
  return nodes
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Overlay drawn above the editor `<video>`. The parent applies
 * `computePreviewVideoStyle(effects, playheadSec)` to the video itself and renders
 * this as an absolute, inset-0 sibling inside the video's relative wrapper.
 *
 * Text overlays are selectable and draggable; clicking empty space falls through
 * to the parent's transport button because the root ignores pointer events.
 */
export function EditorPreviewOverlay({
  effects,
  playheadSec,
  selectedTextId,
  onSelectText,
  onMoveText,
  onMoveSubtitle,
  className,
}: EditorPreviewOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [stageHeight, setStageHeight] = useState(0)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [draggingSub, setDraggingSub] = useState(false)
  const [subSnappedCenter, setSubSnappedCenter] = useState(false)
  const dragRef = useRef<{
    id: string
    kind: 'text' | 'subtitle'
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
    width: number
    height: number
  } | null>(null)

  // The ASS exporter scales fonts against 720p, so the preview does the same
  // against the measured stage height for WYSIWYG proportions.
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = () => setStageHeight(el.getBoundingClientRect().height)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const fontScale = stageHeight > 0 ? stageHeight / REFERENCE_HEIGHT : 1

  const activeTexts = useMemo(() => {
    const list = (effects.textOverlays ?? []).filter((item) => isTimeActive(item.startSec, item.endSec, playheadSec))
    if (!selectedTextId) return list
    // Draw the selected overlay last so it stays grabbable when two overlap.
    return [...list].sort(
      (a, b) => Number(a.id === selectedTextId) - Number(b.id === selectedTextId),
    )
  }, [effects.textOverlays, playheadSec, selectedTextId])

  const activeVfx = useMemo(
    () =>
      (effects.vfxLayers ?? []).filter(
        (layer) => layer.enabled && layer.intensity > 0 && isTimeActive(layer.startSec, layer.endSec, playheadSec),
      ),
    [effects.vfxLayers, playheadSec],
  )

  const activeCue = useMemo(() => {
    const cues = effects.subtitles ?? []
    if (cues.length === 0) return null
    const sorted = [...cues].sort((a, b) => a.startSec - b.startSec)
    return sorted.find((cue) => isTimeActive(cue.startSec, cue.endSec, playheadSec)) ?? null
  }, [effects.subtitles, playheadSec])

  const subtitleStyle: SubtitleStyle = { ...DEFAULT_SUBTITLE_STYLE, ...(effects.subtitleStyle ?? {}) }
  const cueWords = useMemo(() => (activeCue ? wordsForCue(activeCue) : []), [activeCue])
  const activeWord = activeCue ? activeWordIndex(cueWords, playheadSec) : -1

  const beginDrag = (e: ReactPointerEvent<HTMLDivElement>, item: TextOverlayItem) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const rect = rootRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    e.preventDefault()
    e.stopPropagation()
    onSelectText?.(item.id)
    dragRef.current = {
      id: item.id,
      kind: 'text',
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: item.x,
      originY: item.y,
      width: rect.width,
      height: rect.height,
    }
    setDraggingId(item.id)
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* pointer capture can fail if the pointer already ended */
    }
  }

  const beginSubtitleDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!onMoveSubtitle) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const rect = rootRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    e.preventDefault()
    e.stopPropagation()
    onSelectText?.(null)
    dragRef.current = {
      id: '__subtitle__',
      kind: 'subtitle',
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: clamp(subtitleStyle.positionX ?? 50, 5, 95),
      originY: clamp(subtitleStyle.positionY, 5, 95),
      width: rect.width,
      height: rect.height,
    }
    setDraggingSub(true)
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* pointer capture can fail if the pointer already ended */
    }
  }

  const moveDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    e.stopPropagation()
    const dx = ((e.clientX - drag.startX) / drag.width) * 100
    const dy = ((e.clientY - drag.startY) / drag.height) * 100
    if (drag.kind === 'subtitle') {
      let nextX = clamp(drag.originX + dx, 5, 95)
      const snapped = Math.abs(nextX - 50) <= 1.8
      if (snapped) nextX = 50
      setSubSnappedCenter(snapped)
      const nextY = clamp(drag.originY + dy, 5, 95)
      onMoveSubtitle?.(Math.round(nextX * 10) / 10, Math.round(nextY * 10) / 10)
      return
    }
    const nextX = Math.round(clamp(drag.originX + dx, 0, 100) * 100) / 100
    const nextY = Math.round(clamp(drag.originY + dy, 0, 100) * 100) / 100
    onMoveText?.(drag.id, nextX, nextY)
  }

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    setDraggingId(null)
    setDraggingSub(false)
    setSubSnappedCenter(false)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* already released */
    }
  }

  return (
    <div
      ref={rootRef}
      data-testid="editor-preview-overlay"
      className={cn('pointer-events-none absolute inset-0 z-20 select-none overflow-hidden', className)}
    >
      <style>{OVERLAY_CSS}</style>

      {/* VFX overlay layers sit under text/subtitles, matching the export order. */}
      {activeVfx.length > 0 ? buildVfxOverlayNodes(activeVfx, playheadSec) : null}

      {/* Draggable rich text overlays. */}
      {activeTexts.map((item) => {
        const selected = item.id === selectedTextId
        const dragging = draggingId === item.id
        const align = item.align
        const hasBg = Boolean(item.bgColor && item.bgColor !== 'transparent')
        const boxStyle: CSSProperties = {
          ...textTypographyStyle(item, fontScale),
          display: 'inline-block',
          maxWidth: '100%',
          pointerEvents: 'auto',
          touchAction: 'none',
          cursor: dragging ? 'grabbing' : 'grab',
          outline: selected ? '2px dashed var(--color-accent)' : undefined,
          outlineOffset: selected ? 4 : undefined,
          ...(selected && !hasBg ? { borderRadius: 4 } : null),
        }
        return (
          <div
            key={item.id}
            className="absolute"
            style={{
              left: `${clamp(item.x, 0, 100)}%`,
              top: `${clamp(item.y, 0, 100)}%`,
              width: `${clamp(item.widthPct, 5, 100)}%`,
              transform: 'translate(-50%, -50%)',
              textAlign: align,
              pointerEvents: 'none',
            }}
          >
            <div
              data-testid="preview-text-overlay"
              data-overlay-id={item.id}
              data-selected={selected ? 'true' : undefined}
              title="Drag to move · click to select"
              onPointerDown={(e) => beginDrag(e, item)}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="inline-block max-w-full align-top"
              style={boxStyle}
            >
              {item.text || ' '}
            </div>
          </div>
        )
      })}

      {/* Center snap guide while dragging subtitles */}
      {draggingSub && subSnappedCenter ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-accent/60"
        />
      ) : null}

      {/* Active subtitle cue with active-word highlight, animation, and drag-to-move. */}
      {activeCue ? (
        <div
          data-testid="preview-subtitle"
          className="absolute w-[90%] -translate-x-1/2 -translate-y-1/2 text-center"
          style={{
            left: `${clamp(subtitleStyle.positionX ?? 50, 5, 95)}%`,
            top: `${clamp(subtitleStyle.positionY, 5, 95)}%`,
            pointerEvents: 'none',
          }}
        >
          {cueWords.length > 0 ? (
            subtitleStyle.mode === 'partial' ? (
              <div
                title={onMoveSubtitle ? 'Drag to reposition subtitles' : undefined}
                onPointerDown={beginSubtitleDrag}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className={cn(
                  'inline-block max-w-full align-top transition-shadow',
                  onMoveSubtitle && 'hover:outline hover:outline-2 hover:outline-dashed hover:outline-accent/70 hover:outline-offset-4',
                )}
                style={{
                  ...subtitleTypographyStyle(subtitleStyle, fontScale),
                  display: 'inline-block',
                  maxWidth: '100%',
                  pointerEvents: onMoveSubtitle ? 'auto' : 'none',
                  touchAction: onMoveSubtitle ? 'none' : undefined,
                  cursor: onMoveSubtitle ? (draggingSub ? 'grabbing' : 'grab') : undefined,
                  outline: draggingSub ? '2px dashed var(--color-accent)' : undefined,
                  outlineOffset: draggingSub ? 4 : undefined,
                }}
              >
                <span
                  key={`${activeCue.id}-${activeWord}`}
                  className={ANIMATION_CLASS[subtitleStyle.animation]}
                  style={{ color: subtitleStyle.highlightColor, display: 'inline-block' }}
                >
                  {cueWords[activeWord]?.word ?? activeCue.text}
                </span>
              </div>
            ) : (
              <div
                title={onMoveSubtitle ? 'Drag to reposition subtitles' : undefined}
                onPointerDown={beginSubtitleDrag}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className={cn(
                  'inline-block max-w-full align-top transition-shadow',
                  onMoveSubtitle && 'hover:outline hover:outline-2 hover:outline-dashed hover:outline-accent/70 hover:outline-offset-4',
                )}
                style={{
                  ...subtitleTypographyStyle(subtitleStyle, fontScale),
                  display: 'inline-block',
                  maxWidth: '100%',
                  pointerEvents: onMoveSubtitle ? 'auto' : 'none',
                  touchAction: onMoveSubtitle ? 'none' : undefined,
                  cursor: onMoveSubtitle ? (draggingSub ? 'grabbing' : 'grab') : undefined,
                  outline: draggingSub ? '2px dashed var(--color-accent)' : undefined,
                  outlineOffset: draggingSub ? 4 : undefined,
                }}
              >
                {cueWords.map((word, index) => {
                  const isActive = index === activeWord
                  return (
                    <span key={`${index}-${word.word}`}>
                      <span
                        className={isActive ? ANIMATION_CLASS[subtitleStyle.animation] : undefined}
                        style={{
                          color: isActive ? subtitleStyle.highlightColor : subtitleStyle.color,
                          display: 'inline-block',
                        }}
                      >
                        {word.word}
                      </span>
                      {index < cueWords.length - 1 ? ' ' : ''}
                    </span>
                  )
                })}
              </div>
            )
          ) : activeCue.text ? (
            <div
              title={onMoveSubtitle ? 'Drag to reposition subtitles' : undefined}
              onPointerDown={beginSubtitleDrag}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className={cn(
                'inline-block max-w-full align-top transition-shadow',
                onMoveSubtitle && 'hover:outline hover:outline-2 hover:outline-dashed hover:outline-accent/70 hover:outline-offset-4',
              )}
              style={{
                ...subtitleTypographyStyle(subtitleStyle, fontScale),
                display: 'inline-block',
                maxWidth: '100%',
                pointerEvents: onMoveSubtitle ? 'auto' : 'none',
                touchAction: onMoveSubtitle ? 'none' : undefined,
                cursor: onMoveSubtitle ? (draggingSub ? 'grabbing' : 'grab') : undefined,
                outline: draggingSub ? '2px dashed var(--color-accent)' : undefined,
                outlineOffset: draggingSub ? 4 : undefined,
              }}
            >
              {activeCue.text}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
