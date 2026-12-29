import { spawn, type ChildProcess } from 'node:child_process'
import { scope } from './logger.js'
import type { VoiceTriggerPhrase } from '@shared/types.js'

const log = scope('VoiceClip')

const CONFIDENCE_THRESHOLD = 0.65
const DEFAULT_TEST_DURATION_MS = 10_000
const RESPAWN_DELAY_MS = 3000
const MAX_PHRASES = 64
const MAX_PHRASE_LENGTH = 120
const POWERSHELL_EXE = 'powershell.exe'

export interface VoiceClipManagerCallbacks {
  onTrigger: (phrase: VoiceTriggerPhrase) => void
  onTestDetected?: (phrase: string) => void
}

export interface VoiceClipState {
  running: boolean
  testing: boolean
  engine: 'windows-sapi' | 'unavailable'
  error?: string
}

interface VoiceChild {
  child: ChildProcess
  key: string
  phrases: VoiceTriggerPhrase[]
}

function isWindows(): boolean {
  return process.platform === 'win32'
}

function cleanPhraseText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f]/g, '')
    .trim()
    .slice(0, MAX_PHRASE_LENGTH)
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function sanitizePhrases(phrases: VoiceTriggerPhrase[]): VoiceTriggerPhrase[] {
  if (!Array.isArray(phrases)) return []
  const result: VoiceTriggerPhrase[] = []
  const seen = new Set<string>()
  for (const phrase of phrases) {
    if (!phrase || typeof phrase !== 'object') continue
    const cleaned = cleanPhraseText(phrase.phrase)
    if (!cleaned) continue
    const norm = normalizeText(cleaned)
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    result.push(phrase)
    if (result.length >= MAX_PHRASES) break
  }
  return result
}

function phraseKey(phrases: VoiceTriggerPhrase[]): string {
  return JSON.stringify(phrases.map((p) => [p.id, p.phrase, p.action, p.seconds ?? null]))
}

function escapePsSingleQuoted(value: string): string {
  return value.replace(/'/g, "''")
}

/**
 * Builds a self-contained, offline Windows SAPI listener. It uses the in-box
 * System.Speech recognizer with a constrained grammar (Choices) built from the
 * configured phrases, so no models are downloaded and nothing is sent anywhere.
 * stdout protocol:
 *   READY
 *   DETECTED:<phrase>
 *   SAPI_UNAVAILABLE:<reason>
 *   NO_PHRASES
 *   ERROR:<message>
 */
function buildPowerShellScript(phrases: VoiceTriggerPhrase[]): string {
  const psPhrases = phrases
    .map((p) => `'${escapePsSingleQuoted(cleanPhraseText(p.phrase))}'`)
    .join(',')

  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
    'try {',
    '  Add-Type -AssemblyName System.Speech',
    '} catch {',
    "  [Console]::Out.WriteLine('SAPI_UNAVAILABLE:System.Speech assembly not available')",
    '  [Console]::Out.Flush()',
    '  exit 0',
    '}',
    'try {',
    `  $phrases = @(${psPhrases})`,
    '  if ($phrases.Count -eq 0) { [Console]::Out.WriteLine(\'NO_PHRASES\'); [Console]::Out.Flush(); exit 0 }',
    '  $rec = $null',
    '  try {',
    '    $culture = [System.Globalization.CultureInfo]::InstalledUICulture',
    '    $rec = New-Object -TypeName System.Speech.Recognition.SpeechRecognitionEngine -ArgumentList $culture',
    '  } catch {',
    '    try { $rec = New-Object -TypeName System.Speech.Recognition.SpeechRecognitionEngine } catch { $rec = $null }',
    '  }',
    '  if ($null -eq $rec) {',
    "    [Console]::Out.WriteLine('SAPI_UNAVAILABLE:No speech recognizer installed')",
    '    [Console]::Out.Flush()',
    '    exit 0',
    '  }',
    '  $choices = New-Object System.Speech.Recognition.Choices',
    '  foreach ($p in $phrases) { [void]$choices.Add([string]$p) }',
    '  $builder = New-Object System.Speech.Recognition.GrammarBuilder',
    '  $builder.Culture = $rec.RecognizerInfo.Culture',
    '  $builder.Append($choices)',
    '  $grammar = New-Object -TypeName System.Speech.Recognition.Grammar -ArgumentList $builder',
    '  $rec.LoadGrammar($grammar)',
    '  $rec.SetInputToDefaultAudioDevice()',
    "  [Console]::Out.WriteLine('READY')",
    '  [Console]::Out.Flush()',
    '  while ($true) {',
    '    $result = $rec.Recognize([TimeSpan]::FromMilliseconds(400))',
    '    if ($null -ne $result) {',
    `      if ($result.Confidence -ge ${CONFIDENCE_THRESHOLD}) {`,
    "        [Console]::Out.WriteLine('DETECTED:' + $result.Text)",
    '        [Console]::Out.Flush()',
    '      }',
    '    }',
    '  }',
    '} catch {',
    '  $msg = $_.Exception.Message',
    "  [Console]::Out.WriteLine('SAPI_UNAVAILABLE:' + $msg)",
    '  [Console]::Out.Flush()',
    '  exit 0',
    '}',
  ].join('\n')
}

/**
 * Offline, Windows-only voice-triggered clipping.
 *
 * The recognizer runs inside a dedicated PowerShell child process and is only
 * alive while enabled (or while a test is running). Disabling kills the child
 * immediately, so the feature costs 0 MB of RAM when off. All recognition is
 * local through SAPI; no audio leaves the machine.
 */
export class VoiceClipManager {
  private readonly callbacks: VoiceClipManagerCallbacks
  private enabled = false
  private phrases: VoiceTriggerPhrase[] = []
  private testing = false
  private testPhrases: VoiceTriggerPhrase[] = []
  private testResolver: (() => void) | null = null
  private testTimer: NodeJS.Timeout | null = null
  private respawnTimer: NodeJS.Timeout | null = null
  private child: VoiceChild | null = null
  private running = false
  private sapiUnavailable = !isWindows()
  private engine: 'windows-sapi' | 'unavailable' = isWindows() ? 'windows-sapi' : 'unavailable'
  private error: string | undefined = isWindows() ? undefined : 'Voice recognition is only supported on Windows'

  constructor(callbacks: VoiceClipManagerCallbacks) {
    this.callbacks = callbacks
  }

  configure(enabled: boolean, phrases: VoiceTriggerPhrase[]): void {
    const clean = sanitizePhrases(phrases)
    const previousKey = phraseKey(this.phrases)
    const nextKey = phraseKey(clean)
    const phrasesChanged = previousKey !== nextKey
    const enabling = enabled && !this.enabled

    this.enabled = enabled
    this.phrases = clean

    // A fresh enable or a phrase change is an explicit user action, so allow
    // another attempt on a machine that previously reported SAPI unavailable.
    if (isWindows() && this.sapiUnavailable && enabled && (enabling || phrasesChanged)) {
      this.sapiUnavailable = false
      this.engine = 'windows-sapi'
      this.error = undefined
    }

    // Never disturb an active test; configured state is applied when it ends.
    if (this.testing) return
    this.applyConfigured()
  }

  startTest(phrases: VoiceTriggerPhrase[], durationMs = DEFAULT_TEST_DURATION_MS): Promise<void> {
    if (this.testResolver) {
      // Resolve any previous test before starting a new one.
      this.endTest(false)
    }

    if (!isWindows()) {
      this.engine = 'unavailable'
      this.error = 'Voice recognition is only supported on Windows'
      return Promise.resolve()
    }

    const clean = sanitizePhrases(phrases)
    if (clean.length === 0) {
      this.error = 'No voice trigger phrases to test'
      return Promise.resolve()
    }

    this.sapiUnavailable = false
    this.engine = 'windows-sapi'
    this.error = undefined
    this.testing = true
    this.testPhrases = clean

    const duration =
      typeof durationMs === 'number' && Number.isFinite(durationMs)
        ? Math.max(250, Math.min(120_000, durationMs))
        : DEFAULT_TEST_DURATION_MS

    return new Promise<void>((resolve) => {
      this.testResolver = resolve
      this.testTimer = setTimeout(() => {
        this.endTest(true)
      }, duration)
      this.testTimer.unref?.()

      this.clearRespawn()
      this.spawnChild(clean, `test:${phraseKey(clean)}`)
    })
  }

  stopTest(): void {
    if (!this.testing && !this.testResolver) return
    this.endTest(true)
  }

  stop(): void {
    this.enabled = false
    this.phrases = []
    this.clearRespawn()
    if (this.testing || this.testResolver) {
      this.endTest(false)
    } else {
      this.killChild()
    }
  }

  getState(): VoiceClipState {
    const state: VoiceClipState = {
      running: this.running && this.child !== null,
      testing: this.testing,
      engine: this.engine,
    }
    if (this.error) state.error = this.error
    return state
  }

  // -------------------------------------------------------------------------
  // Child process lifecycle
  // -------------------------------------------------------------------------

  private applyConfigured(): void {
    if (!isWindows()) return
    if (!this.enabled || this.phrases.length === 0 || this.sapiUnavailable) {
      this.clearRespawn()
      this.killChild()
      return
    }
    const key = phraseKey(this.phrases)
    if (this.child && this.child.key === key) return
    this.clearRespawn()
    this.spawnChild(this.phrases, key)
  }

  private spawnChild(phrases: VoiceTriggerPhrase[], key: string): void {
    if (!isWindows()) return
    this.killChild()

    const script = buildPowerShellScript(phrases)
    let child: ChildProcess
    try {
      child = spawn(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      this.handleSpawnFailure(e)
      return
    }

    const entry: VoiceChild = { child, key, phrases: [...phrases] }
    this.child = entry
    this.running = true

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')

    let stdoutBuffer = ''
    child.stdout?.on('data', (chunk: string) => {
      if (this.child !== entry) return
      stdoutBuffer += chunk
      if (stdoutBuffer.length > 256 * 1024) stdoutBuffer = stdoutBuffer.slice(-8192)
      let idx: number
      while ((idx = stdoutBuffer.search(/\r?\n/)) !== -1) {
        const line = stdoutBuffer.slice(0, idx).trim()
        const newlineLen = stdoutBuffer[idx] === '\r' && stdoutBuffer[idx + 1] === '\n' ? 2 : 1
        stdoutBuffer = stdoutBuffer.slice(idx + newlineLen)
        if (line) this.handleLine(entry, line)
        if (this.child !== entry) return
      }
    })

    // Drain stderr without buffering it; diagnostics are reported on stdout.
    child.stderr?.on('data', () => undefined)

    child.on('error', (err) => {
      if (this.child !== entry) return
      this.child = null
      this.running = false
      this.handleSpawnFailure(err)
    })

    child.on('exit', () => {
      if (this.child !== entry) return
      this.child = null
      this.running = false
      if (this.testing || this.testResolver) {
        this.endTest(false)
        return
      }
      this.scheduleRespawn()
    })
  }

  private handleLine(entry: VoiceChild, rawLine: string): void {
    const line = rawLine.trim()
    if (!line) return
    if (line === 'READY') {
      if (this.child === entry) this.running = true
      return
    }
    if (line.startsWith('SAPI_UNAVAILABLE')) {
      const detail = line.includes(':') ? line.slice(line.indexOf(':') + 1).trim() : ''
      this.markUnavailable(detail || 'Windows Speech Recognition is not available on this system')
      return
    }
    if (line === 'NO_PHRASES') return
    if (line.startsWith('ERROR:')) {
      const detail = line.slice('ERROR:'.length).trim()
      this.error = detail || 'Voice recognition engine error'
      log.warn('speech engine error:', this.error)
      return
    }
    if (line.startsWith('DETECTED:')) {
      const detected = line.slice('DETECTED:'.length).trim()
      if (detected) this.handleDetection(detected)
    }
  }

  private markUnavailable(reason: string): void {
    this.sapiUnavailable = true
    this.engine = 'unavailable'
    this.error = reason
    log.warn('offline voice recognition unavailable:', reason)
    const wasTesting = this.testing || this.testResolver !== null
    this.killChild()
    if (wasTesting) this.endTest(false)
  }

  private handleSpawnFailure(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err)
    this.error = `Failed to start voice recognition: ${message}`
    this.engine = 'unavailable'
    this.sapiUnavailable = true
    this.running = false
    log.warn('failed to spawn PowerShell speech process:', message)
    if (this.testing || this.testResolver) {
      this.endTest(false)
    }
  }

  private handleDetection(detected: string): void {
    if (this.testing) {
      const testMatch = this.findPhrase(this.testPhrases, detected)
      const phraseText = testMatch?.phrase ?? detected
      try {
        this.callbacks.onTestDetected?.(phraseText)
      } catch (e) {
        log.warn('onTestDetected callback failed:', e)
      }
      return
    }

    if (!this.enabled) return
    const match = this.findPhrase(this.phrases, detected)
    if (!match) return
    try {
      this.callbacks.onTrigger(match)
    } catch (e) {
      log.warn('onTrigger callback failed:', e)
    }
  }

  private findPhrase(phrases: VoiceTriggerPhrase[], detected: string): VoiceTriggerPhrase | null {
    const norm = normalizeText(detected)
    if (!norm) return null
    for (const phrase of phrases) {
      if (normalizeText(phrase.phrase) === norm) return phrase
    }
    for (const phrase of phrases) {
      const pn = normalizeText(phrase.phrase)
      if (!pn) continue
      if (norm.includes(pn) || pn.includes(norm)) return phrase
    }
    return null
  }

  private endTest(restoreConfigured: boolean): void {
    if (this.testTimer) {
      clearTimeout(this.testTimer)
      this.testTimer = null
    }
    const resolve = this.testResolver
    this.testResolver = null
    this.testing = false
    this.testPhrases = []
    this.killChild()
    if (resolve) {
      try {
        resolve()
      } catch {
        /* resolver never throws */
      }
    }
    if (restoreConfigured) this.applyConfigured()
  }

  private scheduleRespawn(): void {
    if (!isWindows()) return
    if (!this.enabled || this.testing || this.phrases.length === 0 || this.sapiUnavailable) return
    if (this.respawnTimer) return
    this.respawnTimer = setTimeout(() => {
      this.respawnTimer = null
      if (this.enabled && !this.testing && this.phrases.length > 0 && !this.sapiUnavailable) {
        this.applyConfigured()
      }
    }, RESPAWN_DELAY_MS)
    this.respawnTimer.unref?.()
  }

  private clearRespawn(): void {
    if (this.respawnTimer) {
      clearTimeout(this.respawnTimer)
      this.respawnTimer = null
    }
  }

  private killChild(): void {
    const entry = this.child
    this.child = null
    this.running = false
    if (!entry) return
    const { child } = entry
    try {
      child.removeAllListeners()
      // Keep error listeners attached so a late spawn/kill error can never
      // become an unhandled EventEmitter 'error' event.
      child.on('error', () => undefined)
      child.stdout?.removeAllListeners()
      child.stdout?.on('error', () => undefined)
      child.stderr?.removeAllListeners()
      child.stderr?.on('error', () => undefined)
      child.kill()
    } catch {
      /* process already gone */
    }
  }
}
