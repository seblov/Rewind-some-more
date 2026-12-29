import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { scope } from './logger.js'
import type { RiotAutoClipConfig } from '@shared/types.js'

const log = scope('RiotAutoClip')

const LOL_GAME_RE = /league of legends|leagueclient/i
const VALORANT_GAME_RE = /valorant/i

const LOL_LIVE_CLIENT_HOST = '127.0.0.1'
const LOL_LIVE_CLIENT_PORT = 2999
const LOL_LIVE_CLIENT_PATH = '/liveclientdata/allgamedata'
const LOL_REQUEST_TIMEOUT_MS = 1500
const LOL_MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const LOL_FALLBACK_POLL_MS = 4000

const TICK_MS = 1000
const VALORANT_MAX_READ_BYTES = 256 * 1024
const VALORANT_PARTIAL_CAP = 64 * 1024

// Valorant ShooterGame.log markers. Kept reasonably loose because Riot changes
// log wording between patches, but specific enough to avoid matching chat/UI noise.
const VALORANT_MATCH_WIN_RE = new RegExp(
  [
    '\\bmatch\\s+(?:won|victory|win)\\b',
    '\\bwon\\s+(?:the\\s+)?match\\b',
    '\\bmatch\\s+(?:result|ended)[^\\n]*\\bwin\\b',
    '\\bmatch(?:won|victory)\\b',
    '\\bGameEnded[^\\n]*\\bWin\\b',
    '\\bVictory\\b',
  ].join('|'),
  'i',
)
const VALORANT_ROUND_WIN_RE = new RegExp(
  [
    '\\bround\\s+(?:won|victory|win)\\b',
    '\\bwon\\s+(?:the\\s+)?round\\b',
    '\\bround\\s+result[^\\n]*\\bwin\\b',
    '\\bround(?:won|victory)\\b',
    '\\bTeamWonRound\\b',
  ].join('|'),
  'i',
)
const VALORANT_KILL_RE = new RegExp(
  [
    '\\byou\\s+killed\\b',
    '\\bkilled\\s+(?:an?\\s+)?(?:enemy|player)\\b',
    '\\bgot\\s+a\\s+kill\\b',
    '\\bkill\\s+confirmed\\b',
    '\\b(?:KillEvent|PlayerKill|EnemyKilled|LogKill)\\b',
  ].join('|'),
  'i',
)

export interface RiotAutoClipperCallbacks {
  getConfig: () => RiotAutoClipConfig
  getActiveGame: () => string | null
  onTrigger: (event: { game: 'League of Legends' | 'Valorant'; eventName: string; label: string }) => void
}

interface LolEvent {
  EventID?: number
  EventName?: string
  EventTime?: number
  KillerName?: string
  VictimName?: string
  Result?: string
  MultiKill?: number
}

interface LolGameData {
  gameData?: {
    gameId?: string | number
  }
  activePlayer?: {
    summonerName?: string
    riotIdGameName?: string
    riotId?: string
    riotIdTagLine?: string
  }
  events?: {
    Events?: LolEvent[]
  }
}

function valorantLogPath(): string {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(localAppData, 'VALORANT', 'Saved', 'Logs', 'ShooterGame.log')
}

function lolEventId(ev: LolEvent): number | null {
  if (typeof ev.EventID === 'number' && Number.isFinite(ev.EventID)) return ev.EventID
  return null
}

function lolEventSignature(ev: LolEvent): string {
  return [
    ev.EventName ?? '',
    ev.EventTime ?? '',
    ev.KillerName ?? '',
    ev.VictimName ?? '',
    ev.Result ?? '',
    ev.MultiKill ?? '',
  ].join('|')
}

const DEFAULT_CONFIG: RiotAutoClipConfig = {
  enabled: false,
  lolEnabled: false,
  valorantEnabled: false,
  events: { kill: false, multikill: false, ace: false, firstBlood: false, win: false },
  cooldownSec: 15,
}

/**
 * Zero-injection auto clipper for League of Legends and Valorant.
 *
 * League of Legends is read through the local Live Client Data API on
 * `127.0.0.1:2999` (self-signed certificate, scoped strictly to localhost), and
 * Valorant is read by incrementally tailing `ShooterGame.log`. Nothing is
 * injected into either game process, and no I/O happens while the feature is
 * disabled or another game is in the foreground.
 */
export class RiotAutoClipper {
  private readonly callbacks: RiotAutoClipperCallbacks
  private cfg: RiotAutoClipConfig
  private started = false
  private timer: NodeJS.Timeout | null = null
  private lastTriggerAt = 0

  // League of Legends state
  private lolGeneration = 0
  private lolActive = false
  private lolInFlight = false
  private lolInFlightGen = -1
  private lolPrimed = false
  private lolPlayerNames = new Set<string>()
  private lolSeenEvents = new Map<number, string>()
  private lolLastGameId: string | null = null
  private lolGameOver = false
  private lolLastFallbackAt = 0

  // Valorant state
  private valGeneration = 0
  private valActive = false
  private valReading = false
  private valOffset: number | null = null
  private valIno: number | null = null
  private valPartial = ''

  constructor(callbacks: RiotAutoClipperCallbacks) {
    this.callbacks = callbacks
    try {
      this.cfg = callbacks.getConfig()
    } catch {
      this.cfg = DEFAULT_CONFIG
    }
  }

  start(): void {
    if (this.started) return
    this.started = true
    try {
      this.cfg = this.callbacks.getConfig()
    } catch {
      /* keep the last config if reading settings fails */
    }
    this.applyState()
  }

  stop(): void {
    this.started = false
    this.clearTimer()
    this.lolActive = false
    this.valActive = false
    this.resetLolTracking()
    this.resetValorantTracking()
    this.lastTriggerAt = 0
    this.lolLastFallbackAt = 0
  }

  updateConfig(cfg: RiotAutoClipConfig): void {
    this.cfg = cfg
    if (this.started) this.applyState()
  }

  private applyState(): void {
    const cfg = this.cfg
    const active = cfg.enabled && (cfg.lolEnabled || cfg.valorantEnabled)
    if (!active) {
      this.clearTimer()
      this.lolActive = false
      this.valActive = false
      this.resetLolTracking()
      this.resetValorantTracking()
      return
    }
    if (!this.timer) this.arm(0)
  }

  private arm(delayMs: number): void {
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      this.tick()
    }, delayMs)
    this.timer.unref?.()
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private tick(): void {
    if (!this.started) return
    const cfg = this.cfg
    if (!cfg.enabled || (!cfg.lolEnabled && !cfg.valorantEnabled)) {
      this.clearTimer()
      return
    }

    let activeGame: string | null = null
    try {
      activeGame = this.callbacks.getActiveGame()
    } catch {
      activeGame = null
    }

    const lolGameRunning = !!activeGame && LOL_GAME_RE.test(activeGame)
    const valorantRunning = !!activeGame && VALORANT_GAME_RE.test(activeGame)
    const noActiveGame = !activeGame || activeGame.trim().length === 0

    // League of Legends: poll at 1 Hz while the game is active, and use a
    // lightweight 4 s fallback probe when no other game is in the foreground
    // (covers setups where the game window is not reported by auto-detection).
    if (cfg.lolEnabled) {
      const shouldProbeLol = lolGameRunning || noActiveGame
      if (shouldProbeLol) {
        if (!this.lolActive) {
          this.lolActive = true
          this.resetLolTracking()
        }
        if (lolGameRunning) {
          this.pollLol()
        } else {
          const now = Date.now()
          if (now - this.lolLastFallbackAt >= LOL_FALLBACK_POLL_MS) {
            this.lolLastFallbackAt = now
            this.pollLol()
          }
        }
      } else if (this.lolActive) {
        this.lolActive = false
        this.resetLolTracking()
      }
    } else if (this.lolActive) {
      this.lolActive = false
      this.resetLolTracking()
    }

    // Valorant: incremental tail of ShooterGame.log only while the game is active.
    if (cfg.valorantEnabled && valorantRunning) {
      if (!this.valActive) {
        this.valActive = true
        this.resetValorantTracking()
      }
      void this.pollValorant()
    } else if (this.valActive) {
      this.valActive = false
      this.resetValorantTracking()
    }

    if (this.started) this.arm(TICK_MS)
  }

  private resetLolTracking(): void {
    this.lolGeneration++
    this.lolGeneration = this.lolGeneration % 1_000_000_000
    this.lolInFlight = false
    this.lolInFlightGen = -1
    this.lolPrimed = false
    this.lolPlayerNames.clear()
    this.lolSeenEvents.clear()
    this.lolLastGameId = null
    this.lolGameOver = false
  }

  private resetValorantTracking(): void {
    this.valGeneration++
    this.valGeneration = this.valGeneration % 1_000_000_000
    this.valReading = false
    this.valOffset = null
    this.valIno = null
    this.valPartial = ''
  }

  private pollLol(): void {
    if (this.lolInFlight) return
    this.lolInFlight = true
    this.lolInFlightGen = this.lolGeneration
    const gen = this.lolGeneration
    let settled = false

    const finish = (): void => {
      if (settled) return
      settled = true
      if (this.lolInFlightGen === gen) {
        this.lolInFlight = false
        this.lolInFlightGen = -1
      }
    }

    try {
      const req = https.get(
        {
          host: LOL_LIVE_CLIENT_HOST,
          port: LOL_LIVE_CLIENT_PORT,
          path: LOL_LIVE_CLIENT_PATH,
          method: 'GET',
          rejectUnauthorized: false,
          timeout: LOL_REQUEST_TIMEOUT_MS,
          headers: { Accept: 'application/json' },
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume()
            finish()
            return
          }
          const chunks: Buffer[] = []
          let total = 0
          let aborted = false
          res.on('data', (chunk: Buffer) => {
            if (aborted) return
            total += chunk.length
            if (total > LOL_MAX_RESPONSE_BYTES) {
              aborted = true
              res.destroy()
              finish()
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => {
            finish()
            if (aborted || gen !== this.lolGeneration) return
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as LolGameData
              if (gen !== this.lolGeneration) return
              this.handleLolData(parsed)
            } catch {
              /* malformed or truncated response: ignore */
            }
          })
          res.on('error', finish)
        },
      )
      req.on('timeout', () => {
        try {
          req.destroy()
        } catch {
          /* already destroyed */
        }
        finish()
      })
      req.on('error', finish)
    } catch {
      finish()
    }
  }

  private handleLolData(data: LolGameData): void {
    if (!data || typeof data !== 'object') return

    const activePlayer = data.activePlayer
    if (activePlayer && typeof activePlayer === 'object') {
      this.lolPlayerNames.clear()
      const addName = (value: unknown): void => {
        if (typeof value !== 'string') return
        const cleaned = value.trim().toLowerCase()
        if (!cleaned) return
        this.lolPlayerNames.add(cleaned)
        const hash = cleaned.indexOf('#')
        if (hash > 0) this.lolPlayerNames.add(cleaned.slice(0, hash))
      }
      addName(activePlayer.summonerName)
      addName(activePlayer.riotIdGameName)
      addName(activePlayer.riotId)
      addName(activePlayer.riotIdTagLine)
    }

    const rawGameId = data.gameData?.gameId
    const gameId = rawGameId !== undefined && rawGameId !== null ? String(rawGameId) : null
    if (gameId && this.lolLastGameId && gameId !== this.lolLastGameId) {
      this.lolSeenEvents.clear()
      this.lolGameOver = false
    }
    if (gameId) this.lolLastGameId = gameId

    const events = Array.isArray(data.events?.Events) ? data.events!.Events! : []

    // First poll after attaching mid-game: record existing events without
    // firing so historical kills from earlier in the match are not replayed.
    if (!this.lolPrimed) {
      for (const ev of events) {
        const id = lolEventId(ev)
        if (id !== null) this.lolSeenEvents.set(id, lolEventSignature(ev))
        if (ev.EventName === 'GameEnd') this.lolGameOver = true
      }
      this.lolPrimed = true
      return
    }

    // Next match without a changed gameId: Riot resets EventIDs, so a known
    // EventID with a different signature signals a new game.
    if (this.lolGameOver && events.length > 0) {
      const changed = events.some((ev) => {
        const id = lolEventId(ev)
        if (id === null) return false
        const prev = this.lolSeenEvents.get(id)
        return prev !== undefined && prev !== lolEventSignature(ev)
      })
      if (changed) {
        this.lolSeenEvents.clear()
        this.lolGameOver = false
      }
    }

    const cfg = this.cfg
    for (const ev of events) {
      const id = lolEventId(ev)
      if (id === null) continue
      const sig = lolEventSignature(ev)
      const prev = this.lolSeenEvents.get(id)
      if (prev !== undefined) {
        if (prev === sig) continue
        this.lolSeenEvents.set(id, sig)
        continue
      }
      this.lolSeenEvents.set(id, sig)
      this.processLolEvent(ev, cfg)
    }
  }

  private lolEventInvolvesPlayer(killerName: unknown): boolean {
    if (typeof killerName !== 'string' || !killerName.trim()) return true
    if (this.lolPlayerNames.size === 0) return true
    const normalized = killerName.trim().toLowerCase()
    if (this.lolPlayerNames.has(normalized)) return true
    const hash = normalized.indexOf('#')
    if (hash > 0 && this.lolPlayerNames.has(normalized.slice(0, hash))) return true
    return false
  }

  private processLolEvent(ev: LolEvent, cfg: RiotAutoClipConfig): void {
    const eventName = typeof ev.EventName === 'string' ? ev.EventName : ''
    switch (eventName) {
      case 'ChampionKill':
        if (cfg.events.kill && this.lolEventInvolvesPlayer(ev.KillerName)) {
          this.fire('League of Legends', 'ChampionKill', 'Kill')
        }
        break
      case 'Multikill':
        if (cfg.events.multikill && this.lolEventInvolvesPlayer(ev.KillerName)) {
          const label = typeof ev.MultiKill === 'number' && ev.MultiKill > 1 ? `${ev.MultiKill}x Multikill` : 'Multikill'
          this.fire('League of Legends', 'Multikill', label)
        }
        break
      case 'Ace':
        if (cfg.events.ace) this.fire('League of Legends', 'Ace', 'Ace')
        break
      case 'FirstBlood':
        if (cfg.events.firstBlood && this.lolEventInvolvesPlayer(ev.KillerName)) {
          this.fire('League of Legends', 'FirstBlood', 'First Blood')
        }
        break
      case 'GameEnd':
        if (cfg.events.win && String(ev.Result ?? '').toLowerCase() === 'win') {
          this.fire('League of Legends', 'GameEnd', 'Win')
        }
        this.lolGameOver = true
        break
      default:
        break
    }
  }

  private async pollValorant(): Promise<void> {
    if (this.valReading) return
    this.valReading = true
    const gen = this.valGeneration
    const filePath = valorantLogPath()
    try {
      const st = await fs.promises.stat(filePath)
      if (gen !== this.valGeneration) return
      if (!st.isFile()) return

      if (this.valOffset === null) {
        // Start from the current end of the log so an old match is not replayed.
        this.valOffset = st.size
        this.valIno = st.ino || null
        this.valPartial = ''
        return
      }

      if (this.valIno !== null && st.ino && this.valIno !== st.ino) {
        // Log file was rotated/replaced: read the new file from the beginning.
        this.valOffset = 0
        this.valPartial = ''
      }
      this.valIno = st.ino || null

      if (st.size < this.valOffset) {
        // Truncated in place.
        this.valOffset = 0
        this.valPartial = ''
      }

      const available = st.size - this.valOffset
      if (available <= 0) return
      const toRead = Math.min(available, VALORANT_MAX_READ_BYTES)
      const buffer = Buffer.alloc(toRead)
      const handle = await fs.promises.open(filePath, 'r')
      let bytesRead = 0
      try {
        const result = await handle.read(buffer, 0, toRead, this.valOffset)
        bytesRead = result.bytesRead
      } finally {
        await handle.close().catch(() => undefined)
      }
      if (gen !== this.valGeneration) return
      if (bytesRead <= 0) return

      this.valOffset += bytesRead
      const text = this.valPartial + buffer.subarray(0, bytesRead).toString('utf8')
      const lines = text.split(/\r?\n/)
      this.valPartial = lines.pop() ?? ''
      if (this.valPartial.length > VALORANT_PARTIAL_CAP) {
        this.valPartial = this.valPartial.slice(-4096)
      }
      this.scanValorantLines(lines)
    } catch {
      /* log file not present yet, or momentarily unreadable */
    } finally {
      if (gen === this.valGeneration) this.valReading = false
    }
  }

  private scanValorantLines(lines: string[]): void {
    let sawMatchWin = false
    let sawRoundWin = false
    let sawKill = false
    for (const line of lines) {
      if (!line) continue
      if (VALORANT_ROUND_WIN_RE.test(line)) {
        if (VALORANT_MATCH_WIN_RE.test(line) && /\bmatch\b/i.test(line)) sawMatchWin = true
        else sawRoundWin = true
      } else if (VALORANT_MATCH_WIN_RE.test(line)) {
        sawMatchWin = true
      } else if (VALORANT_KILL_RE.test(line)) {
        sawKill = true
      }
      if (sawMatchWin) break
    }

    const cfg = this.cfg
    if (sawMatchWin) {
      if (cfg.events.win) this.fire('Valorant', 'MatchVictory', 'Match Victory')
    } else if (sawRoundWin) {
      if (cfg.events.win) this.fire('Valorant', 'RoundVictory', 'Round Victory')
    } else if (sawKill) {
      if (cfg.events.kill) this.fire('Valorant', 'Kill', 'Kill')
    }
  }

  private fire(game: 'League of Legends' | 'Valorant', eventName: string, label: string): void {
    const now = Date.now()
    const cooldownMs = Math.max(0, Number(this.cfg.cooldownSec) || 0) * 1000
    if (cooldownMs > 0 && this.lastTriggerAt > 0 && now - this.lastTriggerAt < cooldownMs) return
    this.lastTriggerAt = now
    try {
      this.callbacks.onTrigger({ game, eventName, label })
    } catch (e) {
      log.warn('onTrigger callback failed:', e)
    }
  }
}
