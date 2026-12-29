/**
 * Local on-demand speech-to-text for auto subtitles.
 *
 * Pipeline:
 *  1. ffmpeg extracts and mixes the selected audio tracks into a temporary
 *     16 kHz mono 16-bit PCM WAV in the OS temp folder.
 *  2. whisper.cpp is used when a `whisper-cli.exe` / `whisper.exe` / `main.exe`
 *     binary and a GGML `.bin` model are present in `<userData>/whisper` (or on
 *     PATH).
 *  3. On Windows without whisper.cpp, the built-in offline
 *     `System.Speech.Recognition.SpeechRecognitionEngine` fallback is used via
 *     PowerShell with `DictationGrammar`.
 *  4. The temporary WAV (and any temporary output files) are always deleted in
 *     `finally`, and no model is kept resident between requests.
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { parseSrt, type SubtitleCue, type SubtitleWord } from '@shared/editor-effects.js'
import { resolveFfmpeg } from './ffmpeg.js'
import { scope } from './logger.js'

const log = scope('STT')

export interface GenerateSubtitlesOptions {
  clipPath: string
  trackStreams: number[]
  mode: 'sentence' | 'word'
  onProgress?: (pct: number, stage: string) => void
}

export interface GenerateSubtitlesResult {
  cues: SubtitleCue[]
  engine: string
}

interface ProcessResult {
  code: number | null
  stdout: string
  stderr: string
}

interface WordSpan {
  word: string
  startSec: number
  endSec: number
}

interface SapiPhrase {
  text: string
  audioPosition: number | null
  audioDuration: number | null
  words: string[]
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function runProcess(binary: string, args: string[], timeoutMs: number): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(binary, args, { windowsHide: true })
    } catch (e) {
      reject(e)
      return
    }

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let settled = false
    let timer: NodeJS.Timeout | null = null

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      fn()
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.on('error', (err) => {
      finish(() => reject(err))
    })
    child.on('close', (code) => {
      finish(() => {
        resolve({
          code,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
        })
      })
    })

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* already gone */
        }
        finish(() => reject(new Error(`${path.basename(binary)} timed out`)))
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
    }
  })
}

// ---------------------------------------------------------------------------
// 1. Audio extraction
// ---------------------------------------------------------------------------

async function extractAudio(
  clipPath: string,
  trackStreams: number[],
  wavPath: string,
  emit: (pct: number, stage: string) => void,
): Promise<void> {
  emit(5, 'Extracting audio')

  const selected = Array.from(
    new Set(
      (Array.isArray(trackStreams) ? trackStreams : [])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 0),
    ),
  )

  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', clipPath]

  if (selected.length === 0) {
    args.push('-vn', '-map', '0:a:0?', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wavPath)
  } else if (selected.length === 1) {
    args.push('-vn', '-map', `0:a:${selected[0]}`, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wavPath)
  } else {
    const filterParts: string[] = []
    const labels: string[] = []
    selected.forEach((stream, index) => {
      const label = `a${index}`
      labels.push(`[${label}]`)
      filterParts.push(
        `[0:a:${stream}]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[${label}]`,
      )
    })
    filterParts.push(
      `${labels.join('')}amix=inputs=${selected.length}:duration=longest:dropout_transition=0:normalize=1[aout]`,
    )
    args.push(
      '-vn',
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[aout]',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      wavPath,
    )
  }

  const result = await runProcess(resolveFfmpeg(), args, 10 * 60 * 1000)
  if (result.code !== 0) {
    const lastLine = result.stderr.trim().split(/\r?\n/).filter(Boolean).pop()
    throw new Error(`Could not extract audio for subtitles: ${lastLine ?? `ffmpeg exited with code ${result.code}`}`)
  }

  let size = 0
  try {
    size = fs.statSync(wavPath).size
  } catch {
    /* handled below */
  }
  if (size <= 44) throw new Error('No audio could be extracted from this clip')

  emit(35, 'Audio prepared')
}

// ---------------------------------------------------------------------------
// 2. whisper.cpp
// ---------------------------------------------------------------------------

function whisperDir(): string {
  try {
    return path.join(app.getPath('userData'), 'whisper')
  } catch {
    return path.join(process.cwd(), 'whisper')
  }
}

function whisperBinaryNames(): string[] {
  if (process.platform === 'win32') {
    return ['whisper-cli.exe', 'whisper.exe', 'main.exe', 'whisper-cli', 'whisper', 'main']
  }
  return ['whisper-cli', 'whisper', 'main', 'whisper-cli.exe', 'whisper.exe', 'main.exe']
}

function findWhisperBinary(): string | null {
  const override = process.env.REWIND_WHISPER_BIN
  if (override && isFile(override)) return override

  const dirs: string[] = []
  const custom = whisperDir()
  dirs.push(custom, path.join(custom, 'bin'))

  const pathEnv = process.env.PATH ?? process.env.Path ?? ''
  for (const entry of pathEnv.split(path.delimiter)) {
    const dir = entry.trim().replace(/^"+|"+$/g, '')
    if (dir) dirs.push(dir)
  }

  const names = whisperBinaryNames()
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isFile(candidate)) return candidate
    }
  }
  return null
}

function findWhisperModel(binaryPath: string): string | null {
  const override = process.env.REWIND_WHISPER_MODEL
  if (override && isFile(override)) return override

  const dirs = [whisperDir(), path.join(whisperDir(), 'models'), path.dirname(binaryPath)]
  const candidates: string[] = []

  for (const dir of dirs) {
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (!entry.name.toLowerCase().endsWith('.bin')) continue
      const full = path.join(dir, entry.name)
      if (candidates.includes(full) || !isFile(full)) continue
      candidates.push(full)
    }
  }

  if (candidates.length === 0) return null
  // Prefer standard ggml-* models if several .bin files are present.
  candidates.sort((a, b) => {
    const ag = path.basename(a).toLowerCase().startsWith('ggml-') ? 0 : 1
    const bg = path.basename(b).toLowerCase().startsWith('ggml-') ? 0 : 1
    return ag - bg
  })
  return candidates[0]
}

function parseTimestampText(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const m = /(?:(\d+):)?(\d+):(\d+)[,.](\d+)/.exec(value.trim())
  if (!m) return null
  const fraction = Number(m[4].padEnd(3, '0').slice(0, 3)) / 1000
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + fraction
}

function segmentBounds(seg: Record<string, unknown>, fallbackStart: number): { startSec: number; endSec: number } {
  const offsets = isRecord(seg.offsets) ? seg.offsets : null
  const stamps = isRecord(seg.timestamps) ? seg.timestamps : null

  let fromMs = finiteNumber(offsets?.from)
  let toMs = finiteNumber(offsets?.to)
  let startSec = fromMs !== null ? fromMs / 1000 : parseTimestampText(stamps?.from)
  let endSec = toMs !== null ? toMs / 1000 : parseTimestampText(stamps?.to)

  if (startSec === null) startSec = fallbackStart
  if (endSec === null || endSec < startSec) endSec = startSec + 0.5
  startSec = Math.max(0, startSec)
  endSec = Math.max(startSec + 0.05, endSec)
  return { startSec, endSec }
}

function parseWhisperJsonWords(raw: unknown): WordSpan[] {
  const root = isRecord(raw) ? raw : {}
  const segments: unknown[] = Array.isArray(root.transcription)
    ? root.transcription
    : Array.isArray(root.segments)
      ? root.segments
      : []

  const words: WordSpan[] = []
  let previousEnd = 0

  for (const segRaw of segments) {
    if (!isRecord(segRaw)) continue
    const seg = segmentBounds(segRaw, previousEnd)
    previousEnd = Math.max(previousEnd, seg.endSec)
    const segText = typeof segRaw.text === 'string' ? segRaw.text.trim() : ''
    const tokens = Array.isArray(segRaw.tokens) ? segRaw.tokens : []

    let produced = false
    let current: WordSpan | null = null

    for (const tokenRaw of tokens) {
      if (!isRecord(tokenRaw)) continue
      const rawText = typeof tokenRaw.text === 'string' ? tokenRaw.text : ''
      const trimmed = rawText.trim()
      if (!trimmed) continue
      if (/^\[.*\]$/.test(trimmed) || /^<\|.*\|>$/.test(trimmed)) continue

      const offsets = isRecord(tokenRaw.offsets) ? tokenRaw.offsets : null
      const stamps = isRecord(tokenRaw.timestamps) ? tokenRaw.timestamps : null
      const fromMs = finiteNumber(offsets?.from)
      const toMs = finiteNumber(offsets?.to)
      const tokenStartFromStamp = parseTimestampText(stamps?.from)
      const tokenStartFallback = current ? current.endSec : seg.startSec
      const tokenEndFromStamp = parseTimestampText(stamps?.to)
      let startSec: number =
        fromMs !== null ? fromMs / 1000 : tokenStartFromStamp ?? tokenStartFallback
      let endSec: number =
        toMs !== null ? toMs / 1000 : tokenEndFromStamp ?? Math.max(startSec + 0.05, seg.endSec)

      startSec = Math.max(0, startSec)
      endSec = Math.max(startSec + 0.02, endSec)

      const startsNewWord = /^\s/.test(rawText) || current === null
      if (startsNewWord) {
        if (current) words.push(current)
        current = { word: trimmed, startSec, endSec }
      } else if (current) {
        current.word += trimmed
        current.endSec = Math.max(current.endSec, endSec)
      }
      produced = true
    }

    if (current) words.push(current)

    if (!produced && segText) {
      const parts = segText.split(/\s+/).filter(Boolean)
      if (parts.length > 0) {
        const weights = parts.map((part) => Math.max(1, part.length))
        const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
        const duration = Math.max(0.05, seg.endSec - seg.startSec)
        let cursor = seg.startSec
        parts.forEach((part, index) => {
          const span = (duration * weights[index]) / totalWeight
          words.push({ word: part, startSec: cursor, endSec: cursor + span })
          cursor += span
        })
      }
    }
  }

  return words.filter((word) => word.word.trim().length > 0).sort((a, b) => a.startSec - b.startSec)
}

function buildWordCues(input: WordSpan[]): SubtitleCue[] {
  const words: WordSpan[] = input
    .map((word) => ({
      word: word.word.trim(),
      startSec: Math.max(0, finiteNumber(word.startSec) ?? 0),
      endSec: Math.max(0, finiteNumber(word.endSec) ?? 0),
    }))
    .filter((word) => word.word.length > 0)
    .map((word) => ({
      ...word,
      endSec: Math.max(word.startSec + 0.05, word.endSec),
    }))
    .sort((a, b) => a.startSec - b.startSec)

  const cues: SubtitleCue[] = []
  const stamp = Date.now()
  let index = 0

  while (index < words.length) {
    const first = words[index]
    const group: WordSpan[] = [first]
    const next = words[index + 1]

    if (
      next &&
      next.startSec - first.endSec <= 0.6 &&
      next.endSec - first.startSec <= 2.0
    ) {
      group.push(next)
      index += 2
    } else {
      index += 1
    }

    const last = group[group.length - 1]
    const startSec = round3(first.startSec)
    const endSec = round3(Math.max(last.endSec, startSec + 0.1))
    const subtitleWords: SubtitleWord[] = group.map((word) => ({
      word: word.word,
      startSec: round3(word.startSec),
      endSec: round3(Math.max(word.endSec, word.startSec + 0.05)),
    }))

    cues.push({
      id: `sub-${stamp}-${cues.length + 1}`,
      startSec,
      endSec,
      text: group.map((word) => word.word).join(' '),
      words: subtitleWords,
      autoGenerated: true,
    })
  }

  return cues
}

async function runWhisper(
  binary: string,
  model: string,
  wavPath: string,
  outBase: string,
  mode: 'sentence' | 'word',
  emit: (pct: number, stage: string) => void,
  tempFiles: string[],
): Promise<SubtitleCue[]> {
  emit(40, 'Running whisper.cpp')

  const args = [
    '-m',
    model,
    '-f',
    wavPath,
    '-l',
    'auto',
    mode === 'word' ? '-oj' : '-osrt',
    '-of',
    outBase,
  ]
  const result = await runProcess(binary, args, 30 * 60 * 1000)
  if (result.code !== 0) {
    const lastLine = result.stderr.trim().split(/\r?\n/).filter(Boolean).pop()
    throw new Error(lastLine || `whisper.cpp exited with code ${result.code}`)
  }

  emit(85, 'Formatting subtitles')

  if (mode === 'sentence') {
    const srtPath = `${outBase}.srt`
    tempFiles.push(srtPath)
    if (!fs.existsSync(srtPath)) throw new Error('whisper.cpp produced no SRT output')
    const cues = parseSrt(fs.readFileSync(srtPath, 'utf8'))
    const stamp = Date.now()
    return cues.map((cue, index) => ({
      ...cue,
      id: `sub-${stamp}-${index + 1}`,
      autoGenerated: true,
    }))
  }

  const jsonPath = `${outBase}.json`
  tempFiles.push(jsonPath)
  if (!fs.existsSync(jsonPath)) throw new Error('whisper.cpp produced no JSON output')
  const parsed: unknown = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
  const words = parseWhisperJsonWords(parsed)
  return buildWordCues(words)
}

// ---------------------------------------------------------------------------
// 3. Windows System.Speech fallback
// ---------------------------------------------------------------------------

const SAPI_SCRIPT = `param([Parameter(Mandatory=$true)][string]$WavPath)

$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}
Add-Type -AssemblyName System.Speech

$engine = $null
try {
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
} catch {
  $infos = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  if ($null -eq $infos -or $infos.Count -eq 0) { throw 'No Windows speech recognizer is installed' }
  $engine = New-Object -TypeName System.Speech.Recognition.SpeechRecognitionEngine -ArgumentList $infos[0].Culture
}

$engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
$engine.SetInputToWaveFile($WavPath)

$items = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt 50000; $i++) {
  $res = $engine.Recognize()
  if ($null -eq $res) { break }
  $text = ''
  if ($null -ne $res.Text) { $text = [string]$res.Text }
  $pos = 0.0
  $dur = 0.0
  $audio = $res.Audio
  if ($null -ne $audio) {
    try { $pos = [double]$audio.AudioPosition.TotalSeconds } catch {}
    try { $dur = [double]$audio.Duration.TotalSeconds } catch {}
  }
  $words = New-Object System.Collections.ArrayList
  if ($null -ne $res.Words) {
    foreach ($w in $res.Words) {
      if ($null -ne $w -and $null -ne $w.Text) { [void]$words.Add([string]$w.Text) }
    }
  }
  [void]$items.Add([pscustomobject]@{
    text = $text
    audioPosition = $pos
    audioDuration = $dur
    words = @($words.ToArray())
  })
}
$engine.Dispose()
$arr = $items.ToArray()
if ($arr.Length -eq 0) {
  Write-Output '[]'
} elseif ($arr.Length -eq 1) {
  $one = ConvertTo-Json -InputObject $arr[0] -Depth 6 -Compress
  Write-Output ('[' + $one + ']')
} else {
  Write-Output (ConvertTo-Json -InputObject $arr -Depth 6 -Compress)
}
`

function resolvePowerShell(): string {
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
    const full = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (isFile(full)) return full
  }
  return 'powershell.exe'
}

function parseSapiOutput(stdout: string): SapiPhrase[] {
  const trimmed = stdout.trim()
  if (!trimmed) return []

  let parsed: unknown = null
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    const startCandidates = [trimmed.indexOf('['), trimmed.indexOf('{')].filter((i) => i >= 0)
    if (startCandidates.length > 0) {
      const start = Math.min(...startCandidates)
      const endBracket = trimmed.lastIndexOf(']')
      const endBrace = trimmed.lastIndexOf('}')
      const end = Math.max(endBracket, endBrace)
      if (end > start) {
        try {
          parsed = JSON.parse(trimmed.slice(start, end + 1))
        } catch {
          parsed = null
        }
      }
    }
  }
  if (parsed === null) return []

  const list = Array.isArray(parsed) ? parsed : [parsed]
  const phrases: SapiPhrase[] = []

  for (const item of list) {
    if (!isRecord(item)) continue
    const textRaw = typeof item.text === 'string' ? item.text : typeof item.Text === 'string' ? item.Text : ''
    const posRaw = finiteNumber(item.audioPosition) ?? finiteNumber(item.AudioPosition)
    const durRaw = finiteNumber(item.audioDuration) ?? finiteNumber(item.AudioDuration)

    const wordsRaw = item.words ?? item.Words
    const words: string[] = []
    if (Array.isArray(wordsRaw)) {
      for (const w of wordsRaw) {
        if (typeof w === 'string') {
          if (w.trim()) words.push(w.trim())
        } else if (isRecord(w)) {
          const wt = typeof w.text === 'string' ? w.text : typeof w.Text === 'string' ? w.Text : ''
          if (wt.trim()) words.push(wt.trim())
        }
      }
    } else if (typeof wordsRaw === 'string') {
      for (const part of wordsRaw.split(/\s+/)) {
        if (part.trim()) words.push(part.trim())
      }
    }

    const text = textRaw.trim() || words.join(' ')
    if (!text) continue
    phrases.push({ text, audioPosition: posRaw, audioDuration: durRaw, words })
  }

  return phrases
}

function estimateDurationSec(text: string): number {
  const wordCount = text.split(/\s+/).filter(Boolean).length
  return Math.max(0.6, wordCount * 0.35)
}

function buildSapiCues(phrases: SapiPhrase[], mode: 'sentence' | 'word'): SubtitleCue[] {
  const stamp = Date.now()
  const cues: SubtitleCue[] = []
  const allWords: WordSpan[] = []
  let lastEnd = 0
  let lastPosition = 0

  for (const phrase of phrases) {
    const text = phrase.text.trim()
    if (!text) continue

    let startSec =
      phrase.audioPosition !== null && phrase.audioPosition >= 0
        ? phrase.audioPosition
        : lastPosition
    if (startSec === 0 && lastEnd > 0) startSec = lastEnd
    startSec = Math.max(0, startSec)
    lastPosition = startSec

    const duration =
      phrase.audioDuration !== null && phrase.audioDuration > 0
        ? phrase.audioDuration
        : estimateDurationSec(text)
    const endSec = Math.max(startSec + 0.2, startSec + duration)
    lastEnd = endSec

    if (mode === 'sentence') {
      cues.push({
        id: `sub-${stamp}-${cues.length + 1}`,
        startSec: round3(startSec),
        endSec: round3(endSec),
        text,
        autoGenerated: true,
      })
      continue
    }

    const words = phrase.words.length > 0 ? phrase.words : text.split(/\s+/).filter(Boolean)
    if (words.length === 0) continue
    const weights = words.map((word) => Math.max(1, word.length))
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
    let cursor = startSec
    words.forEach((word, index) => {
      const span = (duration * weights[index]) / totalWeight
      allWords.push({ word, startSec: cursor, endSec: cursor + span })
      cursor += span
    })
  }

  return mode === 'word' ? buildWordCues(allWords) : cues
}

async function runWindowsSpeech(
  wavPath: string,
  scriptPath: string,
  mode: 'sentence' | 'word',
  emit: (pct: number, stage: string) => void,
): Promise<SubtitleCue[]> {
  emit(40, 'Starting Windows Speech recognition')
  fs.writeFileSync(scriptPath, SAPI_SCRIPT, 'utf8')

  const result = await runProcess(
    resolvePowerShell(),
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      '-WavPath',
      wavPath,
    ],
    15 * 60 * 1000,
  )
  if (result.code !== 0) {
    const detail = result.stderr.trim().split(/\r?\n/).filter(Boolean).pop()
    throw new Error(`Windows Speech recognition failed: ${detail ?? `exit code ${result.code}`}`)
  }

  emit(85, 'Formatting subtitles')
  const phrases = parseSapiOutput(result.stdout)
  return buildSapiCues(phrases, mode)
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function generateSubtitlesLocal(
  opts: GenerateSubtitlesOptions,
): Promise<GenerateSubtitlesResult> {
  const { clipPath, trackStreams, mode, onProgress } = opts

  const emit = (pct: number, stage: string): void => {
    if (!onProgress) return
    try {
      onProgress(Math.max(0, Math.min(100, Math.round(pct))), stage)
    } catch {
      /* progress callbacks must never break transcription */
    }
  }

  const uid = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
  const tmpDir = os.tmpdir()
  const wavPath = path.join(tmpDir, `rewind-stt-${uid}.wav`)
  const outBase = path.join(tmpDir, `rewind-stt-${uid}`)
  const scriptPath = path.join(tmpDir, `rewind-stt-${uid}.ps1`)
  const tempFiles: string[] = [
    wavPath,
    `${outBase}.srt`,
    `${outBase}.json`,
    `${outBase}.txt`,
    scriptPath,
  ]

  let result: GenerateSubtitlesResult | null = null
  try {
    if (!fs.existsSync(clipPath)) throw new Error(`Clip not found: ${clipPath}`)

    emit(0, 'Preparing audio')
    await extractAudio(clipPath, trackStreams, wavPath, emit)

    const whisperBin = findWhisperBinary()
    const whisperModel = whisperBin ? findWhisperModel(whisperBin) : null

    if (whisperBin && whisperModel) {
      try {
        const cues = await runWhisper(whisperBin, whisperModel, wavPath, outBase, mode, emit, tempFiles)
        result = { cues, engine: 'whisper.cpp' }
      } catch (e) {
        log.warn(`whisper.cpp failed (${(e as Error).message}); falling back if possible`)
      }
    } else if (whisperBin && !whisperModel) {
      log.warn('whisper.cpp binary found but no GGML .bin model in the whisper folder; falling back')
    }

    if (!result) {
      if (process.platform !== 'win32') {
        throw new Error(
          'No local speech recognition engine available. Add whisper.cpp (whisper-cli + a GGML .bin model) to the whisper folder.',
        )
      }
      const cues = await runWindowsSpeech(wavPath, scriptPath, mode, emit)
      result = { cues, engine: 'windows-sapi' }
    }
  } finally {
    for (const file of tempFiles) {
      try {
        fs.rmSync(file, { force: true })
      } catch {
        /* best effort */
      }
    }
    // Explicitly guarantee the temporary WAV is gone even if cleanup above failed.
    try {
      fs.rmSync(wavPath, { force: true })
    } catch {
      /* best effort */
    }
  }

  if (!result) throw new Error('Subtitle generation produced no result')
  emit(100, `Done (${result.engine})`)
  return result
}
