import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ffmpegTo } from './ffmpeg.js'
import { detectGpuEncoder, videoArgs } from './export.js'
import {
  DEFAULT_SUBTITLE_STYLE,
  LUT_PRESETS,
  isColorGradingDefault,
  type EditorEffectsPayload,
  type SubtitleCue,
  type SubtitleStyle,
  type TextOverlayItem,
} from '@shared/editor-effects.js'

const AUDIO_KBPS = 160

function hexToAssColor(hex: string, alpha01 = 1): string {
  const clean = hex.replace('#', '').trim()
  const a = Math.round((1 - Math.max(0, Math.min(1, alpha01))) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase()
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = clean.slice(0, 2).toUpperCase()
    const g = clean.slice(2, 4).toUpperCase()
    const b = clean.slice(4, 6).toUpperCase()
    return `&H${a}${b}${g}${r}`
  }
  return `&H${a}FFFFFF`
}

function formatAssTime(sec: number): string {
  const s = Math.max(0, sec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const whole = Math.floor(s % 60)
  const cs = Math.floor((s - Math.floor(s)) * 100)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${h}:${p2(m)}:${p2(whole)}.${p2(cs)}`
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\r?\n/g, '\\N')
}

function escapeFfmpegFilterPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")
}

function buildAssContent(
  width: number,
  height: number,
  texts: TextOverlayItem[],
  subtitles: SubtitleCue[],
  subStyle: SubtitleStyle,
): string {
  const lines: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  ]

  const subPrimary = hexToAssColor(subStyle.color, 1)
  const subHi = hexToAssColor(subStyle.highlightColor, 1)
  const subOutline = hexToAssColor(subStyle.strokeColor, 1)
  const subBg = subStyle.bgColor && subStyle.bgColor !== 'transparent' ? '&H70000000' : '&HFF000000'
  const subBorderStyle = subStyle.bgColor && subStyle.bgColor !== 'transparent' ? 3 : 1
  const subSize = Math.round((subStyle.fontSize / 720) * height)
  lines.push(
    `Style: SubDefault,${subStyle.fontFamily},${subSize},${subPrimary},${subHi},${subOutline},${subBg},${subStyle.bold ? -1 : 0},${subStyle.italic ? -1 : 0},0,0,100,100,0,0,${subBorderStyle},${subStyle.strokeWidth},2,2,40,40,40,1`,
  )

  texts.forEach((t, i) => {
    const sz = Math.round((t.fontSize / 720) * height)
    const primary = hexToAssColor(t.color, 1)
    const outline = hexToAssColor(t.strokeColor, 1)
    const hasBg = Boolean(t.bgColor && t.bgColor !== 'transparent')
    const back = hasBg ? hexToAssColor(t.bgColor.startsWith('#') ? t.bgColor : '#000000', 0.75) : hexToAssColor(t.shadowColor, t.shadowOpacity)
    const align = t.align === 'left' ? 4 : t.align === 'right' ? 6 : 5
    lines.push(
      `Style: Text${i},${t.fontFamily},${sz},${primary},${primary},${outline},${back},${t.bold ? -1 : 0},${t.italic ? -1 : 0},0,0,100,100,0,0,${hasBg ? 3 : 1},${t.strokeWidth},${t.shadowEnabled ? Math.max(1, Math.round(t.shadowDistance)) : 0},${align},20,20,20,1`,
    )
  })

  lines.push('', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text')

  texts.forEach((t, i) => {
    const px = Math.round((t.x / 100) * width)
    const py = Math.round((t.y / 100) * height)
    lines.push(
      `Dialogue: 2,${formatAssTime(t.startSec)},${formatAssTime(t.endSec)},Text${i},,0,0,0,,{\\pos(${px},${py})}${escapeAssText(t.text)}`,
    )
  })

  const subY = Math.round((subStyle.positionY / 100) * height)
  const subX = Math.round(((subStyle.positionX ?? 50) / 100) * width)
  for (const cue of subtitles) {
    let animTag = ''
    if (subStyle.animation === 'pop') animTag = '\\fscx85\\fscy85\\t(0,120,\\fscx108\\fscy108)\\t(120,220,\\fscx100\\fscy100)'
    else if (subStyle.animation === 'rotate') animTag = '\\frz-4\\t(0,140,\\frz2)\\t(140,260,\\frz0)'
    else if (subStyle.animation === 'wiggle') animTag = '\\frz-3\\t(0,90,\\frz3)\\t(90,180,\\frz-2)\\t(180,260,\\frz0)'

    if (cue.words && cue.words.length > 0 && subStyle.mode === 'partial') {
      for (const w of cue.words) {
        lines.push(
          `Dialogue: 3,${formatAssTime(w.startSec)},${formatAssTime(w.endSec)},SubDefault,,0,0,0,,{\\an5\\pos(${subX},${subY})\\c${subHi}${animTag}}${escapeAssText(w.word)}`,
        )
      }
    } else if (cue.words && cue.words.length > 0) {
      // Full-sentence mode with per-word active highlighting (non-overlapping spans, no flicker).
      const words = cue.words
      for (let wi = 0; wi < words.length; wi++) {
        const start = wi === 0 ? Math.min(cue.startSec, words[wi].startSec) : words[wi].startSec
        const end = wi + 1 < words.length ? Math.max(start + 0.02, words[wi + 1].startSec) : Math.max(cue.endSec, words[wi].endSec)
        const richText = words
          .map((w, idx) =>
            idx === wi
              ? `{\\c${subHi}}${escapeAssText(w.word)}{\\c${subPrimary}}`
              : escapeAssText(w.word),
          )
          .join(' ')
        lines.push(
          `Dialogue: 3,${formatAssTime(start)},${formatAssTime(end)},SubDefault,,0,0,0,,{\\an5\\pos(${subX},${subY})}${richText}`,
        )
      }
    } else {
      lines.push(
        `Dialogue: 3,${formatAssTime(cue.startSec)},${formatAssTime(cue.endSec)},SubDefault,,0,0,0,,{\\an5\\pos(${subX},${subY})${animTag}}${escapeAssText(cue.text)}`,
      )
    }
  }

  return lines.join('\n')
}

export async function applyEditorEffects(opts: {
  inputPath: string
  outPath: string
  width: number
  height: number
  fps: number
  durationSec: number
  bitrateKbps: number
  audioStreams: number
  effects: EditorEffectsPayload
  muxTail: string[]
  onProgress?: (percent: number) => void
}): Promise<void> {
  const { effects, width, height, durationSec, bitrateKbps, audioStreams, muxTail } = opts
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-fx-'))
  const vfParts: string[] = []

  try {
    // 1. Color Grading
    if (effects.colorGrading && !isColorGradingDefault(effects.colorGrading)) {
      const cg = effects.colorGrading
      const b = (cg.brightness - 1).toFixed(3)
      const c = cg.contrast.toFixed(3)
      const g = cg.gamma.toFixed(3)
      const s = Math.max(0, cg.saturation + cg.vibrance * 0.5).toFixed(3)
      vfParts.push(`eq=brightness=${b}:contrast=${c}:gamma=${g}:saturation=${s}`)
      if (Math.abs(cg.hue) >= 0.5) {
        vfParts.push(`hue=h=${cg.hue.toFixed(1)}`)
      }
      if (Math.abs(cg.red - 1) > 0.01 || Math.abs(cg.green - 1) > 0.01 || Math.abs(cg.blue - 1) > 0.01) {
        vfParts.push(`colorchannelmixer=rr=${cg.red.toFixed(3)}:gg=${cg.green.toFixed(3)}:bb=${cg.blue.toFixed(3)}`)
      }
    }

    // 2. LUT Color Filter preset
    if (effects.lutPreset && effects.lutPreset !== 'none') {
      const preset = LUT_PRESETS.find((l) => l.id === effects.lutPreset)
      const intensity = effects.lutIntensity ?? 1
      if (preset && intensity > 0.01) {
        const f = preset.ffmpegFilter(intensity)
        if (f) vfParts.push(f)
      }
    }

    // 3. Built-in VFX adjustment layers
    for (const vfx of effects.vfxLayers ?? []) {
      if (!vfx.enabled || vfx.intensity <= 0) continue
      const k = Math.max(0, Math.min(1, vfx.intensity / 100))
      const enable = `enable='between(t,${vfx.startSec.toFixed(3)},${vfx.endSec.toFixed(3)})'`
      switch (vfx.effect) {
        case 'blur':
          vfParts.push(`boxblur=luma_radius=${Math.max(1, Math.round(k * 12))}:luma_power=2:${enable}`)
          break
        case 'pixelate': {
          const factor = Math.max(2, Math.round(2 + k * 24))
          const sw = Math.max(16, Math.round(width / factor))
          const sh = Math.max(16, Math.round(height / factor))
          vfParts.push(`scale=${sw}:${sh}:flags=neighbor,scale=${width}:${height}:flags=neighbor`)
          break
        }
        case 'bloom':
        case 'glow':
          vfParts.push(`eq=brightness=${(0.08 * k).toFixed(3)}:contrast=${(1 + 0.15 * k).toFixed(3)}:saturation=${(1 + 0.2 * k).toFixed(3)}:${enable}`)
          break
        case 'crt':
          vfParts.push(`drawgrid=w=0:h=4:t=1:c=black@${(0.35 * k).toFixed(2)}:${enable}`)
          break
        case 'old-film':
          vfParts.push(`colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131:${enable},noise=alls=${Math.round(k * 28)}:allf=t:${enable}`)
          break
        case 'rgb-split': {
          const shift = Math.max(1, Math.round(k * 12))
          vfParts.push(`rgbashift=rh=${shift}:bh=${-shift}:${enable}`)
          break
        }
        case 'shockwave':
          vfParts.push(`eq=brightness=${(0.18 * k).toFixed(3)}:contrast=${(1 + 0.25 * k).toFixed(3)}:${enable}`)
          break
        case 'noise':
          vfParts.push(`noise=alls=${Math.round(k * 35)}:allf=t:${enable}`)
          break
        case 'radial-blur':
          vfParts.push(`avgblur=sizeX=${Math.max(1, Math.round(k * 10))}:sizeY=${Math.max(1, Math.round(k * 4))}:${enable}`)
          break
      }
    }

    // 4. Chroma Key
    if (effects.chromaKey?.enabled) {
      const hex = effects.chromaKey.keyColor.replace('#', '0x')
      vfParts.push(
        `chromakey=${hex}:${effects.chromaKey.similarity.toFixed(2)}:${effects.chromaKey.blend.toFixed(2)}`,
      )
      if (effects.chromaKey.spillSuppression > 0.05) {
        vfParts.push(`despill=type=green:mix=${effects.chromaKey.spillSuppression.toFixed(2)}`)
      }
    }

    // 5. Pan & Zoom
    if (effects.panZoom?.enabled && effects.panZoom.maxZoom > 1.01) {
      const pz = effects.panZoom
      const span = Math.max(0.1, pz.endSec - pz.startSec)
      const zExpr = `if(between(t,${pz.startSec.toFixed(2)},${pz.endSec.toFixed(2)}),${pz.minZoom.toFixed(2)}+(${(pz.maxZoom - pz.minZoom).toFixed(2)})*((t-${pz.startSec.toFixed(2)})/${span.toFixed(2)}),1)`
      const tx = (pz.targetX / 100).toFixed(3)
      const ty = (pz.targetY / 100).toFixed(3)
      vfParts.push(
        `crop=w='iw/(${zExpr})':h='ih/(${zExpr})':x='(iw-ow)*${tx}':y='(ih-oh)*${ty}',scale=${width}:${height}:flags=lanczos`,
      )
    }

    // 6. Text Overlays + Animated Subtitles via ASS
    const texts = effects.textOverlays ?? []
    const subs = effects.subtitles ?? []
    if (texts.length > 0 || subs.length > 0) {
      const assPath = path.join(scratchDir, 'overlays.ass')
      const assContent = buildAssContent(width, height, texts, subs, effects.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE)
      fs.writeFileSync(assPath, assContent, 'utf8')
      vfParts.push(`ass='${escapeFfmpegFilterPath(assPath)}'`)
    }

    // 7. Detached audio clips mix (optional)
    const detached = (effects.detachedAudio ?? []).filter((d) => !d.muted && d.volume > 0)
    const encoder = await detectGpuEncoder()
    const args: string[] = ['-i', opts.inputPath]

    if (detached.length > 0 && audioStreams > 0) {
      const filterGraph: string[] = []
      if (vfParts.length > 0) filterGraph.push(`[0:v]${vfParts.join(',')}[vout]`)
      const aLabels: string[] = ['[0:a:0]']
      detached.forEach((d, idx) => {
        const delayMs = Math.max(0, Math.round(d.outStart * 1000))
        const streamIdx = Math.min(d.stream, Math.max(0, audioStreams - 1))
        filterGraph.push(
          `[0:a:${streamIdx}]atrim=start=${d.srcIn.toFixed(3)}:end=${d.srcOut.toFixed(3)},asetpts=PTS-STARTPTS,volume=${d.volume.toFixed(3)},adelay=${delayMs}|${delayMs}[da${idx}]`,
        )
        aLabels.push(`[da${idx}]`)
      })
      filterGraph.push(`${aLabels.join('')}amix=inputs=${aLabels.length}:duration=first:normalize=0[aout]`)
      args.push('-filter_complex', filterGraph.join(';'))
      args.push('-map', vfParts.length > 0 ? '[vout]' : '0:v:0', '-map', '[aout]')
      args.push(...videoArgs(encoder, bitrateKbps), '-c:a', 'aac', '-b:a', `${AUDIO_KBPS}k`)
    } else {
      if (vfParts.length > 0) args.push('-vf', vfParts.join(','))
      args.push('-map', '0:v:0')
      for (let i = 0; i < audioStreams; i++) args.push('-map', `0:a:${i}`)
      args.push(...videoArgs(encoder, bitrateKbps), '-c:a', 'copy')
    }

    args.push('-progress', 'pipe:1', '-nostats', ...muxTail)

    await ffmpegTo(
      args,
      opts.outPath,
      undefined,
      opts.onProgress
        ? (timeSec) => opts.onProgress!(Math.min(99, Math.round((timeSec / Math.max(0.1, durationSec)) * 100)))
        : undefined,
    )
  } finally {
    try {
      fs.rmSync(scratchDir, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  }
}
