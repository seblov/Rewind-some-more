/**
 * Local on-demand speech-to-text for auto subtitles.
 *
 * Engine priority:
 *  1. NVIDIA Parakeet TDT 0.6B v3 (int8) via `sherpa-onnx-offline` — fast CPU
 *     inference, 25 European languages (including English), native token-level
 *     timestamps, zero idle RAM (spawned per request, unloaded immediately).
 *     Runtime (~31 MB) and model (~466 MB) are downloaded once on first use
 *     into `<userData>/stt/`.
 *  2. `whisper.cpp` if `whisper-cli` + a GGML `.bin` model are placed in
 *     `<userData>/whisper/` (or `REWIND_STT_ENGINE=whisper`).
 *
 * Temporary WAVs and chunk files are always deleted in `finally`.
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app } from 'electron'
import { parseSrt, type SubtitleCue, type SubtitleWord } from '@shared/editor-effects.js'
import { resolveFfmpeg } from './ffmpeg.js'
import { scope } from './logger.js'

const log = scope('STT')

const SHERPA_VERSION = 'v2.0.4'
const PARAKEET_MODEL_ID = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'

const SHERPA_BIN_URLS: Partial<Record<NodeJS.Platform, string>> = {
  win32: `https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_VERSION}/sherpa-onnx-${SHERPA_VERSION}-win-x64-shared-MT-Release-no-tts.tar.bz2`,
  linux: `https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_VERSION}/sherpa-onnx-${SHERPA_VERSION}-linux-x64-shared-no-tts.tar.bz2`,
}

const PARAKEET_MODEL_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${PARAKEET_MODEL_ID}.tar.bz2`

const CHUNK_THRESHOLD_SEC = 90
const CHUNK_LENGTH_SEC = 60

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

export interface SttStatus {
  engine: 'parakeet-tdt-0.6b-v3' | 'whisper.cpp'
  label: string
  installed: boolean
  downloadSizeMb: number
  supported: boolean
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

interface ParakeetFiles {
  binary: string
  libDir: string | null
  encoder: string
  decoder: string
  joiner: string
  tokens: string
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

function sttRootDir(): string {
  if (process.env.REWIND_STT_DIR) return process.env.REWIND_STT_DIR
  try {
    return path.join(app.getPath('userData'), 'stt')
  } catch {
    return path.join(os.tmpdir(), 'rewind-stt')
  }
}

function runProcess(
  binary: string,
  args: string[],
  timeoutMs: number,
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(binary, args, {
        windowsHide: true,
        cwd: opts?.cwd,
        env: opts?.env ?? process.env,
      })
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

function findFileRecursive(dir: string, targetName: string, maxDepth = 4): string | null {
  if (maxDepth < 0 || !fs.existsSync(dir)) return null
  const lower = targetName.toLowerCase()
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isFile() && entry.name.toLowerCase() === lower) return full
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = findFileRecursive(path.join(dir, entry.name), targetName, maxDepth - 1)
    if (found) return found
  }
  return null
}

// ---------------------------------------------------------------------------
// 1. Audio extraction & optional chunking
// ---------------------------------------------------------------------------

async function extractAudio(
  clipPath: string,
  trackStreams: number[],
  wavPath: string,
  emit: (pct: number, stage: string) => void,
): Promise<number> {
  emit(5, 'Extracting audio…')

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

  const durationSec = Math.max(0.1, (size - 44) / (16000 * 2))
  return durationSec
}

async function splitWavIntoChunks(
  wavPath: string,
  chunkDir: string,
): Promise<Array<{ file: string; offsetSec: number; durationSec: number }>> {
  fs.mkdirSync(chunkDir, { recursive: true })
  const pattern = path.join(chunkDir, 'chunk-%03d.wav')
  const res = await runProcess(
    resolveFfmpeg(),
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      wavPath,
      '-f',
      'segment',
      '-segment_time',
      String(CHUNK_LENGTH_SEC),
      '-c',
      'copy',
      pattern,
    ],
    5 * 60 * 1000,
  )
  if (res.code !== 0) {
    throw new Error(`Failed to split audio chunks: ${res.stderr.trim() || `exit ${res.code}`}`)
  }
  const files = fs
    .readdirSync(chunkDir)
    .filter((f) => f.endsWith('.wav'))
    .sort()
    .map((f) => path.join(chunkDir, f))

  let offset = 0
  return files.map((file) => {
    const size = fs.statSync(file).size
    const durationSec = Math.max(0.1, (size - 44) / (16000 * 2))
    const entry = { file, offsetSec: offset, durationSec }
    offset += durationSec
    return entry
  })
}

// ---------------------------------------------------------------------------
// 2. NVIDIA Parakeet TDT 0.6B v3 via sherpa-onnx
// ---------------------------------------------------------------------------

function parakeetRuntimeDir(): string {
  return path.join(sttRootDir(), 'bin', `sherpa-onnx-${SHERPA_VERSION}`)
}

function parakeetModelDir(): string {
  return path.join(sttRootDir(), 'models', PARAKEET_MODEL_ID)
}

function findParakeetFiles(): ParakeetFiles | null {
  const exeName = process.platform === 'win32' ? 'sherpa-onnx-offline.exe' : 'sherpa-onnx-offline'
  const binary =
    (process.env.REWIND_SHERPA_BIN && isFile(process.env.REWIND_SHERPA_BIN) ? process.env.REWIND_SHERPA_BIN : null) ??
    findFileRecursive(parakeetRuntimeDir(), exeName, 3)
  if (!binary) return null

  const modelDir = parakeetModelDir()
  const encoder = findFileRecursive(modelDir, 'encoder.int8.onnx', 2) ?? findFileRecursive(modelDir, 'encoder.onnx', 2)
  const decoder = findFileRecursive(modelDir, 'decoder.int8.onnx', 2) ?? findFileRecursive(modelDir, 'decoder.onnx', 2)
  const joiner = findFileRecursive(modelDir, 'joiner.int8.onnx', 2) ?? findFileRecursive(modelDir, 'joiner.onnx', 2)
  const tokens = findFileRecursive(modelDir, 'tokens.txt', 2)
  if (!encoder || !decoder || !joiner || !tokens) return null

  const parentDir = path.dirname(path.dirname(binary))
  const candidateLib = path.join(parentDir, 'lib')
  const libDir = fs.existsSync(candidateLib) ? candidateLib : null

  return { binary, libDir, encoder, decoder, joiner, tokens }
}

async function downloadFileWithProgress(
  url: string,
  destPath: string,
  onBytes: (downloaded: number, total: number) => void,
): Promise<void> {
  const partPath = `${destPath}.part`
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  try {
    fs.rmSync(partPath, { force: true })
  } catch {
    /* ignore */
  }

  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Rewind-Desktop/2.0' },
  })
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status} ${res.statusText}) for ${path.basename(url)}`)
  }

  const total = Number(res.headers.get('content-length') || 0)
  let downloaded = 0
  let lastEmit = 0

  const reader = res.body.getReader()
  const stream = new Readable({
    async read() {
      try {
        const { done, value } = await reader.read()
        if (done) {
          onBytes(downloaded, total)
          this.push(null)
          return
        }
        downloaded += value.byteLength
        const now = Date.now()
        if (now - lastEmit >= 180) {
          lastEmit = now
          onBytes(downloaded, total)
        }
        this.push(Buffer.from(value))
      } catch (err) {
        this.destroy(err as Error)
      }
    },
  })

  try {
    await pipeline(stream, fs.createWriteStream(partPath))
    fs.renameSync(partPath, destPath)
  } catch (err) {
    try {
      fs.rmSync(partPath, { force: true })
    } catch {
      /* ignore */
    }
    throw err
  }
}

async function extractTarBz2(archivePath: string, targetDir: string): Promise<void> {
  const stageDir = `${targetDir}.stage-${Date.now()}`
  fs.mkdirSync(stageDir, { recursive: true })
  try {
    const res = await runProcess('tar', ['-xjf', archivePath, '-C', stageDir], 10 * 60 * 1000)
    if (res.code !== 0) {
      throw new Error(`Could not extract ${path.basename(archivePath)}: ${res.stderr.trim() || `tar exit ${res.code}`}`)
    }
    fs.rmSync(targetDir, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(targetDir), { recursive: true })
    // If the archive extracted a single top-level directory, promote it to targetDir.
    const entries = fs.readdirSync(stageDir, { withFileTypes: true })
    if (entries.length === 1 && entries[0].isDirectory()) {
      fs.renameSync(path.join(stageDir, entries[0].name), targetDir)
      fs.rmSync(stageDir, { recursive: true, force: true })
    } else {
      fs.renameSync(stageDir, targetDir)
    }
  } catch (err) {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    throw err
  }
}

let activeSetup: Promise<ParakeetFiles> | null = null

export async function ensureParakeetInstalled(
  emit: (pct: number, stage: string) => void,
): Promise<ParakeetFiles> {
  const existing = findParakeetFiles()
  if (existing) return existing

  if (activeSetup) {
    emit(15, 'Waiting for Parakeet download…')
    return activeSetup
  }

  const binUrl = SHERPA_BIN_URLS[process.platform]
  if (!binUrl) {
    throw new Error(`Automatic Parakeet setup is not supported on ${process.platform}.`)
  }

  activeSetup = (async () => {
    const root = sttRootDir()
    fs.mkdirSync(root, { recursive: true })

    // 1. Download & extract sherpa-onnx runtime if missing
    const exeName = process.platform === 'win32' ? 'sherpa-onnx-offline.exe' : 'sherpa-onnx-offline'
    if (!findFileRecursive(parakeetRuntimeDir(), exeName, 3)) {
      const binArchive = path.join(root, `sherpa-onnx-${SHERPA_VERSION}.tar.bz2`)
      log.info(`Downloading sherpa-onnx runtime from ${binUrl}`)
      await downloadFileWithProgress(binUrl, binArchive, (dl, total) => {
        const mb = (dl / (1024 * 1024)).toFixed(1)
        const totMb = total > 0 ? (total / (1024 * 1024)).toFixed(0) : '31'
        const frac = total > 0 ? Math.min(1, dl / total) : 0.5
        emit(10 + Math.round(frac * 10), `Downloading Parakeet runtime (${mb} / ${totMb} MB)…`)
      })
      emit(21, 'Extracting Parakeet runtime…')
      await extractTarBz2(binArchive, parakeetRuntimeDir())
      try {
        fs.rmSync(binArchive, { force: true })
      } catch {
        /* ignore */
      }
    }

    // 2. Download & extract Parakeet TDT 0.6B v3 int8 model if missing
    if (!findFileRecursive(parakeetModelDir(), 'encoder.int8.onnx', 2)) {
      const modelArchive = path.join(root, `${PARAKEET_MODEL_ID}.tar.bz2`)
      log.info(`Downloading Parakeet model from ${PARAKEET_MODEL_URL}`)
      await downloadFileWithProgress(PARAKEET_MODEL_URL, modelArchive, (dl, total) => {
        const mb = (dl / (1024 * 1024)).toFixed(0)
        const totMb = total > 0 ? (total / (1024 * 1024)).toFixed(0) : '466'
        const frac = total > 0 ? Math.min(1, dl / total) : 0.5
        emit(22 + Math.round(frac * 35), `Downloading Parakeet 0.6B model (${mb} / ${totMb} MB)…`)
      })
      emit(58, 'Extracting Parakeet model…')
      await extractTarBz2(modelArchive, parakeetModelDir())
      try {
        fs.rmSync(modelArchive, { force: true })
      } catch {
        /* ignore */
      }
    }

    const ready = findParakeetFiles()
    if (!ready) {
      throw new Error('Parakeet files were downloaded but could not be verified on disk.')
    }
    log.info('Parakeet TDT 0.6B v3 ready')
    return ready
  })()

  try {
    return await activeSetup
  } finally {
    activeSetup = null
  }
}

/**
 * Extracts the JSON recognition payload from `sherpa-onnx-offline` output.
 * sherpa-onnx prints a JSON object like:
 *   {"lang": "", "text": "...", "timestamps": [0.12, ...], "tokens": [" Hello", ...]}
 * usually to stderr (or stdout).
 */
function parseSherpaJson(combinedOutput: string): {
  text: string
  tokens: string[]
  timestamps: number[]
} | null {
  const lines = combinedOutput.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line.startsWith('{') || !line.endsWith('}')) continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (!isRecord(parsed)) continue
      if (typeof parsed.text !== 'string' && !Array.isArray(parsed.tokens)) continue
      const text = typeof parsed.text === 'string' ? parsed.text : ''
      const tokens = Array.isArray(parsed.tokens)
        ? parsed.tokens.filter((t): t is string => typeof t === 'string')
        : []
      const timestamps = Array.isArray(parsed.timestamps)
        ? parsed.timestamps.map((n) => (typeof n === 'number' && Number.isFinite(n) ? n : 0))
        : []
      return { text, tokens, timestamps }
    } catch {
      /* not the JSON line */
    }
  }
  return null
}

/**
 * Merges SentencePiece subword tokens + per-token start timestamps into
 * word-level spans with clean start/end bounds.
 */
function tokensToWords(
  tokens: string[],
  timestamps: number[],
  fallbackText: string,
  offsetSec: number,
  chunkDurationSec: number,
): WordSpan[] {
  const rawWords: Array<{ word: string; startSec: number; lastTokenSec: number }> = []

  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i]
    if (!raw) continue
    // SentencePiece marks word boundaries with leading space or U+2581 (▁)
    const startsNew = /^[\s\u2581]/.test(raw)
    const clean = raw.replace(/^[\s\u2581]+/, '').trim()
    if (!clean) continue
    // Skip special tokens like <blk>, <|...|>
    if (/^<.*>$/.test(clean) || /^\[.*\]$/.test(clean)) continue

    const ts = Math.max(0, (timestamps[i] ?? 0) + offsetSec)
    const isPunctOnly = /^[.,!?;:'"…\-–—]+$/.test(clean)

    if ((startsNew && !isPunctOnly) || rawWords.length === 0) {
      rawWords.push({ word: clean, startSec: ts, lastTokenSec: ts })
    } else {
      const cur = rawWords[rawWords.length - 1]
      cur.word += clean
      cur.lastTokenSec = Math.max(cur.lastTokenSec, ts)
    }
  }

  // Fallback if tokens array was empty but text was returned
  if (rawWords.length === 0 && fallbackText.trim()) {
    const parts = fallbackText.trim().split(/\s+/).filter(Boolean)
    const weights = parts.map((p) => Math.max(1, p.length))
    const total = weights.reduce((a, b) => a + b, 0)
    let cursor = offsetSec
    return parts.map((word, idx) => {
      const span = (chunkDurationSec * weights[idx]) / total
      const out: WordSpan = { word, startSec: round3(cursor), endSec: round3(cursor + span) }
      cursor += span
      return out
    })
  }

  const chunkEnd = offsetSec + chunkDurationSec
  return rawWords.map((item, idx) => {
    const nextStart = idx + 1 < rawWords.length ? rawWords[idx + 1].startSec : chunkEnd
    const naturalEnd = Math.max(item.lastTokenSec + 0.14, item.startSec + Math.min(0.9, Math.max(0.18, item.word.length * 0.065)))
    const endSec = Math.max(item.startSec + 0.08, Math.min(nextStart, naturalEnd, chunkEnd))
    return {
      word: item.word,
      startSec: round3(item.startSec),
      endSec: round3(endSec),
    }
  })
}

async function runParakeetChunk(
  files: ParakeetFiles,
  wavPath: string,
  offsetSec: number,
  durationSec: number,
): Promise<WordSpan[]> {
  const threads = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2) || 4))
  const args = [
    `--tokens=${files.tokens}`,
    `--encoder=${files.encoder}`,
    `--decoder=${files.decoder}`,
    `--joiner=${files.joiner}`,
    '--model-type=nemo_transducer',
    `--num-threads=${threads}`,
    wavPath,
  ]

  const env = { ...process.env }
  if (process.platform === 'linux' && files.libDir) {
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${files.libDir}:${env.LD_LIBRARY_PATH}` : files.libDir
  }

  const res = await runProcess(files.binary, args, 15 * 60 * 1000, {
    cwd: path.dirname(files.binary),
    env,
  })
  if (res.code !== 0) {
    const detail = res.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ')
    throw new Error(`Parakeet transcription failed: ${detail || `exit code ${res.code}`}`)
  }

  const parsed = parseSherpaJson(`${res.stdout}\n${res.stderr}`)
  if (!parsed) return []
  return tokensToWords(parsed.tokens, parsed.timestamps, parsed.text, offsetSec, durationSec)
}

async function runParakeet(
  wavPath: string,
  durationSec: number,
  mode: 'sentence' | 'word',
  emit: (pct: number, stage: string) => void,
  tempDirs: string[],
): Promise<SubtitleCue[]> {
  const files = await ensureParakeetInstalled(emit)

  let allWords: WordSpan[] = []

  if (durationSec <= CHUNK_THRESHOLD_SEC) {
    emit(65, 'Transcribing with Parakeet 0.6B…')
    allWords = await runParakeetChunk(files, wavPath, 0, durationSec)
  } else {
    const chunkDir = path.join(os.tmpdir(), `rewind-stt-chunks-${process.pid}-${Date.now()}`)
    tempDirs.push(chunkDir)
    emit(62, 'Splitting long audio…')
    const chunks = await splitWavIntoChunks(wavPath, chunkDir)
    for (let i = 0; i < chunks.length; i++) {
      const pct = 64 + Math.round(((i + 0.5) / chunks.length) * 28)
      emit(pct, `Transcribing chunk ${i + 1} / ${chunks.length} (Parakeet 0.6B)…`)
      const words = await runParakeetChunk(files, chunks[i].file, chunks[i].offsetSec, chunks[i].durationSec)
      allWords.push(...words)
    }
  }

  emit(94, 'Formatting subtitles…')
  return mode === 'word' ? buildWordCues(allWords) : buildSentenceCues(allWords)
}

// ---------------------------------------------------------------------------
// 3. Cue builders (Sentence & Word modes — both keep exact word timings!)
// ---------------------------------------------------------------------------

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
      endSec: Math.max(word.startSec + 0.06, word.endSec),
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
      !/[.,!?;:]$/.test(first.word) &&
      first.word.length + next.word.length <= 14 &&
      next.startSec - first.endSec <= 0.45 &&
      next.endSec - first.startSec <= 1.6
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

function buildSentenceCues(input: WordSpan[]): SubtitleCue[] {
  const words: WordSpan[] = input
    .map((w) => ({
      word: w.word.trim(),
      startSec: Math.max(0, finiteNumber(w.startSec) ?? 0),
      endSec: Math.max(0, finiteNumber(w.endSec) ?? 0),
    }))
    .filter((w) => w.word.length > 0)
    .map((w) => ({ ...w, endSec: Math.max(w.startSec + 0.06, w.endSec) }))
    .sort((a, b) => a.startSec - b.startSec)

  const cues: SubtitleCue[] = []
  const stamp = Date.now()
  let bucket: WordSpan[] = []

  const flush = () => {
    if (bucket.length === 0) return
    const first = bucket[0]
    const last = bucket[bucket.length - 1]
    cues.push({
      id: `sub-${stamp}-${cues.length + 1}`,
      startSec: round3(first.startSec),
      endSec: round3(Math.max(last.endSec, first.startSec + 0.2)),
      text: bucket.map((w) => w.word).join(' '),
      words: bucket.map((w) => ({
        word: w.word,
        startSec: round3(w.startSec),
        endSec: round3(Math.max(w.endSec, w.startSec + 0.05)),
      })),
      autoGenerated: true,
    })
    bucket = []
  }

  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1]
      const gap = w.startSec - prev.endSec
      const chars = bucket.reduce((acc, item) => acc + item.word.length + 1, 0) + w.word.length
      if (gap > 0.65 || bucket.length >= 10 || chars > 54 || w.startSec - bucket[0].startSec > 4.8) {
        flush()
      }
    }
    bucket.push(w)
    if (/[.!?…]$/.test(w.word)) {
      flush()
    }
  }
  flush()
  return cues
}

// ---------------------------------------------------------------------------
// 4. Optional whisper.cpp support (when user installs it manually)
// ---------------------------------------------------------------------------

function whisperDir(): string {
  try {
    return path.join(app.getPath('userData'), 'whisper')
  } catch {
    return path.join(process.cwd(), 'whisper')
  }
}

function findWhisperBinary(): string | null {
  const override = process.env.REWIND_WHISPER_BIN
  if (override && isFile(override)) return override

  const dirs = [whisperDir(), path.join(whisperDir(), 'bin')]
  const names =
    process.platform === 'win32'
      ? ['whisper-cli.exe', 'whisper.exe', 'main.exe']
      : ['whisper-cli', 'whisper', 'main']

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
  for (const dir of dirs) {
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const bin = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith('.bin'))
    if (bin) return path.join(dir, bin.name)
  }
  return null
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
  emit(40, 'Running whisper.cpp…')
  const args = ['-m', model, '-f', wavPath, '-l', 'auto', '-osrt', '-of', outBase]
  const result = await runProcess(binary, args, 30 * 60 * 1000)
  if (result.code !== 0) {
    throw new Error(result.stderr.trim().split(/\r?\n/).filter(Boolean).pop() || `whisper.cpp exited ${result.code}`)
  }
  const srtPath = `${outBase}.srt`
  tempFiles.push(srtPath)
  if (!fs.existsSync(srtPath)) throw new Error('whisper.cpp produced no SRT output')
  const cues = parseSrt(fs.readFileSync(srtPath, 'utf8'))
  const stamp = Date.now()
  if (mode === 'word') {
    const words: WordSpan[] = []
    for (const cue of cues) {
      const parts = cue.text.split(/\s+/).filter(Boolean)
      const dur = Math.max(0.1, cue.endSec - cue.startSec)
      const step = dur / Math.max(1, parts.length)
      parts.forEach((word, i) => {
        words.push({ word, startSec: cue.startSec + i * step, endSec: cue.startSec + (i + 1) * step })
      })
    }
    return buildWordCues(words)
  }
  return cues.map((cue, index) => ({ ...cue, id: `sub-${stamp}-${index + 1}`, autoGenerated: true }))
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getSttStatus(): SttStatus {
  if (process.env.REWIND_STT_ENGINE === 'whisper') {
    const wb = findWhisperBinary()
    const wm = wb ? findWhisperModel(wb) : null
    if (wb && wm) {
      return {
        engine: 'whisper.cpp',
        label: 'whisper.cpp (local)',
        installed: true,
        downloadSizeMb: 0,
        supported: true,
      }
    }
  }
  const parakeetReady = Boolean(findParakeetFiles())
  return {
    engine: 'parakeet-tdt-0.6b-v3',
    label: 'NVIDIA Parakeet TDT 0.6B v3',
    installed: parakeetReady,
    downloadSizeMb: parakeetReady ? 0 : 496,
    supported: Boolean(SHERPA_BIN_URLS[process.platform]),
  }
}

export async function generateSubtitlesLocal(
  opts: GenerateSubtitlesOptions,
): Promise<GenerateSubtitlesResult> {
  const { clipPath, trackStreams, mode, onProgress } = opts

  const emit = (pct: number, stage: string): void => {
    if (!onProgress) return
    try {
      onProgress(Math.max(0, Math.min(100, Math.round(pct))), stage)
    } catch {
      /* never break transcription */
    }
  }

  const uid = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
  const tmpDir = os.tmpdir()
  const wavPath = path.join(tmpDir, `rewind-stt-${uid}.wav`)
  const outBase = path.join(tmpDir, `rewind-stt-${uid}`)
  const tempFiles: string[] = [wavPath, `${outBase}.srt`, `${outBase}.json`, `${outBase}.txt`]
  const tempDirs: string[] = []

  try {
    if (!fs.existsSync(clipPath)) throw new Error(`Clip not found: ${clipPath}`)

    emit(0, 'Preparing audio…')
    const durationSec = await extractAudio(clipPath, trackStreams, wavPath, emit)

    // Allow explicit override to whisper.cpp if user configured it
    if (process.env.REWIND_STT_ENGINE === 'whisper') {
      const wb = findWhisperBinary()
      const wm = wb ? findWhisperModel(wb) : null
      if (wb && wm) {
        const cues = await runWhisper(wb, wm, wavPath, outBase, mode, emit, tempFiles)
        emit(100, 'Done (whisper.cpp)')
        return { cues, engine: 'whisper.cpp' }
      }
    }

    const cues = await runParakeet(wavPath, durationSec, mode, emit, tempDirs)
    emit(100, 'Done (Parakeet 0.6B)')
    return { cues, engine: 'Parakeet TDT 0.6B' }
  } finally {
    for (const file of tempFiles) {
      try {
        fs.rmSync(file, { force: true })
      } catch {
        /* best effort */
      }
    }
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    }
  }
}
