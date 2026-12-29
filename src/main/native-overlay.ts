/**
 * Main-process controller for Rewind's native Win32 overlay helper.
 *
 * The helper (`native/overlay`, built as `rewind-overlay.exe`) paints a real
 * click-through layered window over games, without needing an Electron
 * BrowserWindow. This module owns its lifecycle lazily and speaks a tiny
 * newline-delimited JSON protocol over stdin.
 *
 * Whenever the helper isn't enabled, isn't available (non-Windows or binary
 * missing), or fails to start, the public entry points fail softly and return
 * `false`, letting `notification.ts` fall back to the Electron popup.
 */

import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { scope } from './logger.js'
import type { BufferStatus, OverlayCorner } from '@shared/types.js'

const log = scope('NativeOverlay')

const DEFAULT_TOAST_MS = 3500
const SHUTDOWN_KILL_DELAY_MS = 750

export interface NativeOverlayOptions {
  enabled: boolean
  corner: OverlayCorner
  showStatus: boolean
}

interface StatusSnapshot {
  text: string
  recording: boolean
  visible: boolean
}

let config: NativeOverlayOptions = {
  enabled: false,
  corner: 'top-right',
  showStatus: true,
}

let child: ChildProcess | null = null
let lastStatus: StatusSnapshot = { text: '', recording: false, visible: false }

/** Resolves the helper binary for packaged builds vs. a source checkout. */
function overlayBinaryPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'overlay', 'rewind-overlay.exe')
    : path.join(app.getAppPath(), 'native', 'overlay', 'target', 'release', 'rewind-overlay.exe')
}

/** True when the platform supports the helper and its binary is present. */
export function isNativeOverlayAvailable(): boolean {
  if (process.platform !== 'win32') return false
  try {
    return fs.existsSync(overlayBinaryPath())
  } catch {
    return false
  }
}

function sendCommand(payload: Record<string, unknown>): boolean {
  const proc = child
  const stdin = proc?.stdin
  if (
    !proc ||
    proc.exitCode !== null ||
    proc.killed ||
    !stdin ||
    stdin.destroyed ||
    !stdin.writable
  ) {
    return false
  }
  try {
    stdin.write(`${JSON.stringify(payload)}\n`)
    return true
  } catch (err) {
    log.warn('Failed to write helper command:', err)
    return false
  }
}

function sendConfigure(): boolean {
  return sendCommand({
    cmd: 'configure',
    corner: config.corner,
    show_status: config.showStatus,
  })
}

function sendStatus(): boolean {
  return sendCommand({
    cmd: 'status',
    text: lastStatus.text,
    recording: lastStatus.recording,
    visible: lastStatus.visible && config.showStatus,
  })
}

function discardChild(proc: ChildProcess): void {
  if (child === proc) child = null
}

/** Spawns the helper on demand. Returns true when a live child is available. */
function ensureProcess(): boolean {
  if (!config.enabled) return false
  if (process.platform !== 'win32') return false

  if (child && child.exitCode === null && !child.killed) {
    if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
      return true
    }
    // Child is alive but its stdin is unusable; tear it down and respawn.
    const stale = child
    child = null
    try {
      stale.kill()
    } catch {
      /* ignore */
    }
  }

  const binary = overlayBinaryPath()
  if (!fs.existsSync(binary)) return false

  try {
    const proc = spawn(binary, [], {
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
    })
    child = proc

    proc.on('error', (err) => {
      log.warn('Helper process error:', err)
      discardChild(proc)
    })
    proc.on('exit', (code, signal) => {
      discardChild(proc)
      if (config.enabled) {
        log.info(`Helper exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`)
      }
    })
    proc.stdin?.on('error', (err) => {
      log.warn('Helper stdin error:', err)
      discardChild(proc)
    })

    // Push the current configuration immediately; the helper buffers stdin
    // until its message loop is up.
    sendConfigure()
    if (lastStatus.text || lastStatus.visible) sendStatus()
    return true
  } catch (err) {
    log.warn('Failed to spawn helper:', err)
    child = null
    return false
  }
}

/**
 * Applies the native overlay settings. Passing `enabled: false` (or running on
 * a platform without the helper) shuts the helper down; nothing is spawned
 * until it is actually needed and available.
 */
export function configureNativeOverlay(opts: NativeOverlayOptions): void {
  config = {
    enabled: Boolean(opts.enabled),
    corner: opts.corner,
    showStatus: Boolean(opts.showStatus),
  }

  if (!config.enabled) {
    shutdownNativeOverlay()
    return
  }

  if (!ensureProcess()) return
  sendConfigure()
  sendStatus()
}

/**
 * Shows a native toast card. Returns `false` when the helper is disabled,
 * unavailable, or could not accept the command, so the caller can fall back to
 * the Electron notification popup.
 */
export function showNativeOverlayToast(
  kind: BufferStatus | 'bookmark' | 'autoclip',
  title: string,
  subtitle?: string,
  durationMs?: number,
): boolean {
  if (!config.enabled) return false
  if (!ensureProcess()) return false

  const duration =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? Math.round(durationMs)
      : DEFAULT_TOAST_MS

  return sendCommand({
    cmd: 'toast',
    kind,
    title,
    subtitle: subtitle ?? '',
    duration_ms: duration,
  })
}

/** Updates the corner status pill (e.g. `REC 00:42` / `BUFFER ON`). */
export function updateNativeOverlayStatus(text: string, recording: boolean, visible: boolean): void {
  lastStatus = { text, recording, visible }
  if (!config.enabled) return
  // Don't spin up the helper just to report a hidden pill.
  if (!child && !(visible && config.showStatus)) return
  if (!ensureProcess()) return
  sendStatus()
}

/** Sends quit, closes stdin, and force-kills the helper if it lingers. */
export function shutdownNativeOverlay(): void {
  const proc = child
  child = null
  if (!proc) return

  try {
    if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
      proc.stdin.write('{"cmd":"quit"}\n')
      proc.stdin.end()
    } else {
      proc.stdin?.destroy()
    }
  } catch {
    try {
      proc.stdin?.destroy()
    } catch {
      /* ignore */
    }
  }

  const killer = setTimeout(() => {
    if (proc.exitCode === null && !proc.killed) {
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
    }
  }, SHUTDOWN_KILL_DELAY_MS)
  killer.unref?.()
}
