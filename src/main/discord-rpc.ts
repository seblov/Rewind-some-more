import net from 'node:net'
import path from 'node:path'
import { scope } from './logger.js'

const log = scope('DiscordRpc')

const DEFAULT_CLIENT_ID = '1234567890123456789'
const IPC_OP_HANDSHAKE = 0
const IPC_OP_FRAME = 1
const IPC_OP_CLOSE = 2
const IPC_OP_PING = 3
const IPC_OP_PONG = 4
const MAX_FRAME_BYTES = 1024 * 1024
const CONNECT_ATTEMPT_TIMEOUT_MS = 1500
const HANDSHAKE_TIMEOUT_MS = 5000
const RETRY_DELAY_MS = 15_000

export interface DiscordActivityOptions {
  gameName: string | null
  recording: boolean
  buffering: boolean
}

export interface DiscordRpcOptions {
  clientId?: string
  onStateChange?: (connected: boolean) => void
}

function candidatePipePaths(): string[] {
  const paths: string[] = []
  if (process.platform === 'win32') {
    for (let i = 0; i < 10; i++) paths.push(`\\\\.\\pipe\\discord-ipc-${i}`)
    return paths
  }

  const baseDirs: string[] = []
  const addBase = (dir: string | undefined): void => {
    if (dir && !baseDirs.includes(dir)) baseDirs.push(dir)
  }
  addBase(process.env.XDG_RUNTIME_DIR)
  addBase(process.env.TMPDIR)
  addBase(process.env.TMP)
  addBase(process.env.TEMP)
  if (baseDirs.length === 0) baseDirs.push('/tmp')

  // Snap/Flatpak Chromium wrappers may place the socket under these paths.
  const extra = [
    '/tmp',
    '/run/user/1000',
  ]
  for (const dir of extra) addBase(dir)

  for (const base of baseDirs) {
    for (let i = 0; i < 10; i++) paths.push(path.join(base, `discord-ipc-${i}`))
  }
  return paths
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

function encodeFrame(op: number, payload: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(payload), 'utf8')
  const header = Buffer.allocUnsafe(8)
  header.writeUInt32LE(op >>> 0, 0)
  header.writeUInt32LE(json.length >>> 0, 4)
  return Buffer.concat([header, json])
}

/**
 * Dependency-free Discord IPC Rich Presence client.
 *
 * Talks the raw Discord IPC protocol over the local named pipe / unix socket:
 *   [op: uint32LE][length: uint32LE][json utf8]
 * with op 0 = handshake and op 1 = frame (SET_ACTIVITY). When Discord is not
 * running the client backs off quietly and never throws.
 */
export class DiscordRpcClient {
  private readonly clientId: string
  private readonly onStateChange?: (connected: boolean) => void

  private enabled = false
  private socket: net.Socket | null = null
  private connecting = false
  private ready = false
  private attemptToken = 0
  private retryTimer: NodeJS.Timeout | null = null
  private handshakeTimer: NodeJS.Timeout | null = null
  private recvBuffer: Buffer = Buffer.alloc(0)
  private nonceCounter = 0
  private startedAt = Date.now()
  private activity: DiscordActivityOptions = {
    gameName: null,
    recording: false,
    buffering: false,
  }

  constructor(clientIdOrOptions?: string | DiscordRpcOptions) {
    if (typeof clientIdOrOptions === 'string') {
      this.clientId = clientIdOrOptions.trim() || DEFAULT_CLIENT_ID
    } else {
      this.clientId = clientIdOrOptions?.clientId?.trim() || DEFAULT_CLIENT_ID
      this.onStateChange = clientIdOrOptions?.onStateChange
    }
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) {
      if (enabled && !this.socket && !this.connecting) this.connect()
      return
    }
    this.enabled = enabled

    if (!enabled) {
      this.clearRetry()
      this.attemptToken++
      this.connecting = false
      this.clearHandshakeTimer()
      const sock = this.socket
      const wasReady = this.ready
      this.socket = null
      this.ready = false
      this.recvBuffer = Buffer.alloc(0)
      if (sock) {
        if (wasReady) this.sendClearActivity(sock)
        try {
          sock.end()
          const destroyTimer = setTimeout(() => {
            try {
              sock.destroy()
            } catch {
              /* already closed */
            }
          }, 250)
          destroyTimer.unref?.()
        } catch {
          /* socket already closed */
        }
      }
      if (wasReady) this.onStateChange?.(false)
      return
    }

    this.startedAt = Date.now()
    this.connect()
  }

  updateActivity(opts: DiscordActivityOptions): void {
    this.activity = {
      gameName: typeof opts.gameName === 'string' ? opts.gameName : null,
      recording: !!opts.recording,
      buffering: !!opts.buffering,
    }
    if (this.enabled && this.ready && this.socket) {
      this.sendActivityNow(this.socket)
    }
  }

  shutdown(): void {
    this.enabled = false
    this.attemptToken++
    this.connecting = false
    this.clearRetry()
    this.clearHandshakeTimer()
    const sock = this.socket
    const wasReady = this.ready
    this.socket = null
    this.ready = false
    this.recvBuffer = Buffer.alloc(0)
    if (sock) {
      try {
        sock.removeAllListeners()
        sock.on('error', () => undefined)
        sock.destroy()
      } catch {
        /* already closed */
      }
    }
    if (wasReady) this.onStateChange?.(false)
  }

  // -------------------------------------------------------------------------
  // Connection handling
  // -------------------------------------------------------------------------

  private connect(): void {
    if (!this.enabled || this.connecting || this.socket) return
    this.clearRetry()
    const token = ++this.attemptToken
    this.connecting = true
    this.tryNextPipe(candidatePipePaths(), 0, token)
  }

  private tryNextPipe(pipes: string[], index: number, token: number): void {
    if (token !== this.attemptToken || !this.enabled) {
      if (token === this.attemptToken) this.connecting = false
      return
    }
    if (index >= pipes.length) {
      this.connecting = false
      this.scheduleRetry()
      return
    }

    let sock: net.Socket
    try {
      sock = net.createConnection(pipes[index])
    } catch {
      this.tryNextPipe(pipes, index + 1, token)
      return
    }
    let settled = false
    let attemptTimer: NodeJS.Timeout | null = null

    // Permanent no-op error listener so late socket errors can never become
    // unhandled 'error' events.
    sock.on('error', () => undefined)

    const cleanup = (): void => {
      if (attemptTimer) {
        clearTimeout(attemptTimer)
        attemptTimer = null
      }
      sock.removeListener('connect', onConnect)
      sock.removeListener('error', onError)
    }

    const fail = (): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        sock.destroy()
      } catch {
        /* already destroyed */
      }
      if (token !== this.attemptToken || !this.enabled) {
        if (token === this.attemptToken) this.connecting = false
        return
      }
      this.tryNextPipe(pipes, index + 1, token)
    }

    const onConnect = (): void => {
      if (settled) return
      settled = true
      cleanup()
      if (token !== this.attemptToken || !this.enabled) {
        try {
          sock.destroy()
        } catch {
          /* already destroyed */
        }
        if (token === this.attemptToken) this.connecting = false
        return
      }
      this.attachSocket(sock, token)
    }

    const onError = (): void => fail()

    attemptTimer = setTimeout(() => {
      fail()
    }, CONNECT_ATTEMPT_TIMEOUT_MS)
    attemptTimer.unref?.()

    sock.once('connect', onConnect)
    sock.once('error', onError)
  }

  private attachSocket(sock: net.Socket, token: number): void {
    this.connecting = false
    this.socket = sock
    this.ready = false
    this.recvBuffer = Buffer.alloc(0)

    sock.setNoDelay?.(true)
    sock.on('data', (chunk: Buffer) => this.onSocketData(sock, chunk))
    sock.on('close', () => this.onSocketClosed(sock, token))
    sock.on('error', () => undefined)

    this.sendFrame(sock, IPC_OP_HANDSHAKE, { v: 1, client_id: this.clientId })

    this.clearHandshakeTimer()
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null
      if (this.socket === sock && !this.ready) {
        try {
          sock.destroy()
        } catch {
          /* already closed */
        }
      }
    }, HANDSHAKE_TIMEOUT_MS)
    this.handshakeTimer.unref?.()
  }

  private onSocketData(sock: net.Socket, chunk: Buffer): void {
    if (this.socket !== sock) return
    try {
      this.recvBuffer = this.recvBuffer.length === 0 ? chunk : Buffer.concat([this.recvBuffer, chunk])
      while (this.recvBuffer.length >= 8) {
        const op = this.recvBuffer.readUInt32LE(0)
        const len = this.recvBuffer.readUInt32LE(4)
        if (len > MAX_FRAME_BYTES) {
          sock.destroy()
          return
        }
        if (this.recvBuffer.length < 8 + len) break
        const payload = this.recvBuffer.subarray(8, 8 + len)
        this.recvBuffer = this.recvBuffer.subarray(8 + len)
        this.handleFrame(sock, op, payload)
        if (this.socket !== sock) return
      }
    } catch {
      try {
        sock.destroy()
      } catch {
        /* already closed */
      }
    }
  }

  private handleFrame(sock: net.Socket, op: number, payload: Buffer): void {
    let message: Record<string, unknown> | null = null
    if (payload.length > 0) {
      try {
        const parsed = JSON.parse(payload.toString('utf8')) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          message = parsed as Record<string, unknown>
        }
      } catch {
        message = null
      }
    }

    if (op === IPC_OP_PING) {
      this.sendFrame(sock, IPC_OP_PONG, message ?? {})
      return
    }
    if (op === IPC_OP_CLOSE) {
      try {
        sock.destroy()
      } catch {
        /* already closed */
      }
      return
    }
    if (op !== IPC_OP_FRAME || !message) return

    const evt = typeof message.evt === 'string' ? message.evt : null
    if (evt === 'READY') {
      if (this.ready) return
      this.ready = true
      this.clearHandshakeTimer()
      log.info('connected to Discord IPC')
      this.onStateChange?.(true)
      this.sendActivityNow(sock)
      return
    }
    if (evt === 'ERROR') {
      const data = message.data as Record<string, unknown> | undefined
      const msg = data && typeof data.message === 'string' ? data.message : 'unknown error'
      log.warn('Discord IPC error:', msg)
    }
  }

  private onSocketClosed(sock: net.Socket, token: number): void {
    if (this.socket !== sock) return
    const wasReady = this.ready
    this.socket = null
    this.ready = false
    this.connecting = false
    this.clearHandshakeTimer()
    this.recvBuffer = Buffer.alloc(0)
    if (wasReady) {
      log.info('Discord IPC connection closed')
      this.onStateChange?.(false)
    }
    if (this.enabled && token === this.attemptToken) {
      this.scheduleRetry()
    }
  }

  private scheduleRetry(): void {
    if (!this.enabled || this.retryTimer) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (this.enabled) this.connect()
    }, RETRY_DELAY_MS)
    this.retryTimer.unref?.()
  }

  private clearRetry(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
    }
  }

  // -------------------------------------------------------------------------
  // IPC frames
  // -------------------------------------------------------------------------

  private sendFrame(sock: net.Socket, op: number, payload: unknown): void {
    try {
      if (sock.destroyed || !sock.writable) return
      const frame = encodeFrame(op, payload)
      sock.write(frame, (err) => {
        if (err) {
          /* close handler drives reconnection */
        }
      })
    } catch {
      /* socket write failure is handled by the close/retry path */
    }
  }

  private nextNonce(): string {
    this.nonceCounter = (this.nonceCounter + 1) % 1_000_000_000
    return String(this.nonceCounter)
  }

  private sendActivityNow(sock: net.Socket): void {
    if (!this.ready) return
    this.sendFrame(sock, IPC_OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args: {
        pid: process.pid,
        activity: this.buildActivity(),
      },
      nonce: this.nextNonce(),
    })
  }

  private sendClearActivity(sock: net.Socket): void {
    if (!this.ready) return
    this.sendFrame(sock, IPC_OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args: {
        pid: process.pid,
        activity: null,
      },
      nonce: this.nextNonce(),
    })
  }

  private buildActivity(): Record<string, unknown> {
    const rawGame = typeof this.activity.gameName === 'string' ? this.activity.gameName.trim() : ''
    const game = rawGame ? truncate(rawGame, 120) : null
    const { recording, buffering } = this.activity

    const details = game
      ? truncate(`Playing ${game}`, 128)
      : recording
        ? 'Recording with Rewind'
        : 'Using Rewind'

    const flags: string[] = []
    if (recording) flags.push('Recording')
    if (buffering) flags.push('Replay Buffer ON')
    const state = truncate(flags.length > 0 ? flags.join(' - ') : game ? 'In Game' : 'Idle', 128)

    return {
      type: 0,
      instance: false,
      details,
      state,
      timestamps: { start: this.startedAt },
    }
  }
}
