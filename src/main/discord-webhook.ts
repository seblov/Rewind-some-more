import fs from 'node:fs'
import path from 'node:path'
import { scope } from './logger.js'

const log = scope('DiscordWebhook')

const DEFAULT_MAX_BYTES = 24 * 1024 * 1024
const UPLOAD_TIMEOUT_MS = 180_000
const WEBHOOK_URL_RE =
  /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+(?:\?[^\s]*)?$/

export interface ShareClipViaWebhookOptions {
  webhookUrl: string
  clipPath: string
  message?: string
  maxBytes?: number
  compressClip?: (clipPath: string, targetMb: number) => Promise<string>
}

export type ShareClipViaWebhookResult = { ok: true; sizeBytes: number } | { ok: false; error: string }

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1)
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name
  return String(err)
}

function mimeForFile(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.mp4':
    case '.m4v':
      return 'video/mp4'
    case '.webm':
      return 'video/webm'
    case '.mov':
      return 'video/quicktime'
    case '.gif':
      return 'image/gif'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    default:
      return 'application/octet-stream'
  }
}

function describeDiscordError(status: number, bodyText: string): string {
  let detail = ''
  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as { message?: unknown; errors?: unknown }
      if (typeof parsed.message === 'string') detail = parsed.message
      if (!detail && parsed.errors && typeof parsed.errors === 'object') {
        detail = JSON.stringify(parsed.errors)
      }
    } catch {
      /* not JSON */
    }
    if (!detail) detail = bodyText.replace(/\s+/g, ' ').trim().slice(0, 200)
  }
  const suffix = detail ? `: ${detail}` : ''

  if (status === 413) {
    return "Clip is too large for this Discord webhook (HTTP 413). Try a shorter clip or Discord Nitro."
  }
  if (status === 401 || status === 403 || status === 404) {
    return `Invalid or expired Discord webhook (HTTP ${status})${suffix}`
  }
  if (status === 429) {
    return `Discord webhook is rate limited (HTTP 429). Try again in a moment${suffix}`
  }
  if (status === 400) {
    return `Discord rejected the upload (HTTP 400)${suffix}`
  }
  if (status >= 500) {
    return `Discord webhook server error (HTTP ${status})${suffix}`
  }
  return `Discord webhook upload failed (HTTP ${status})${suffix}`
}

/**
 * Uploads a clip to a Discord webhook URL.
 *
 * Validates the URL is a real Discord webhook endpoint, compresses oversized
 * clips through the supplied `compressClip` callback before uploading, and
 * reports clear error strings for validation, size and HTTP failures.
 */
export async function shareClipViaWebhook(
  opts: ShareClipViaWebhookOptions,
): Promise<ShareClipViaWebhookResult> {
  const webhookUrl = typeof opts?.webhookUrl === 'string' ? opts.webhookUrl.trim() : ''
  if (!WEBHOOK_URL_RE.test(webhookUrl)) {
    return { ok: false, error: 'Invalid Discord webhook URL' }
  }

  const clipPath = typeof opts?.clipPath === 'string' ? opts.clipPath : ''
  if (!clipPath) {
    return { ok: false, error: 'No clip file specified' }
  }

  const maxBytes =
    typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
      ? Math.floor(opts.maxBytes)
      : DEFAULT_MAX_BYTES

  let uploadPath = clipPath
  let size: number
  try {
    const st = await fs.promises.stat(uploadPath)
    if (!st.isFile()) return { ok: false, error: 'Clip path is not a file' }
    size = st.size
  } catch (err) {
    return { ok: false, error: `Clip file not found: ${errorMessage(err)}` }
  }
  if (size <= 0) {
    return { ok: false, error: 'Clip file is empty' }
  }

  if (size > maxBytes) {
    if (opts.compressClip) {
      const targetMb = Math.max(1, Math.floor((maxBytes / (1024 * 1024)) * 0.9))
      log.info(`clip is ${formatMb(size)} MB, compressing before upload (target ${targetMb} MB)`)
      let compressedPath: string
      try {
        compressedPath = await opts.compressClip(clipPath, targetMb)
      } catch (err) {
        return { ok: false, error: `Failed to compress clip: ${errorMessage(err)}` }
      }
      if (typeof compressedPath !== 'string' || !compressedPath.trim()) {
        return { ok: false, error: 'Failed to compress clip: compressor returned no path' }
      }
      uploadPath = compressedPath
      try {
        const st = await fs.promises.stat(uploadPath)
        if (!st.isFile()) return { ok: false, error: 'Compressed clip path is not a file' }
        size = st.size
      } catch (err) {
        return { ok: false, error: `Compressed clip not found: ${errorMessage(err)}` }
      }
      if (size <= 0) {
        return { ok: false, error: 'Compressed clip file is empty' }
      }
    }
    if (size > maxBytes) {
      const compressed = uploadPath !== clipPath
      return {
        ok: false,
        error: `${compressed ? 'Compressed clip is still' : 'Clip is'} too large (${formatMb(size)} MB, limit ${formatMb(maxBytes)} MB). Discord's free webhook limit is 25 MB.`,
      }
    }
  }

  let buffer: Buffer
  try {
    buffer = await fs.promises.readFile(uploadPath)
  } catch (err) {
    return { ok: false, error: `Could not read clip: ${errorMessage(err)}` }
  }
  if (buffer.length > maxBytes) {
    return {
      ok: false,
      error: `Clip is too large (${formatMb(buffer.length)} MB, limit ${formatMb(maxBytes)} MB). Discord's free webhook limit is 25 MB.`,
    }
  }

  const filename = path.basename(uploadPath) || 'clip.mp4'
  const payload: Record<string, unknown> = {
    username: 'Rewind',
    allowed_mentions: { parse: [] },
  }
  const message = typeof opts.message === 'string' ? opts.message.trim() : ''
  if (message) payload.content = message.slice(0, 2000)

  try {
    const form = new FormData()
    form.append('payload_json', JSON.stringify(payload))
    // Copy into an ArrayBuffer-backed view so it satisfies BlobPart cleanly.
    const bytes = new Uint8Array(buffer.byteLength)
    bytes.set(buffer)
    const blob = new Blob([bytes], { type: mimeForFile(uploadPath) })
    form.append('files[0]', blob, filename)

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS)
    timeout.unref?.()
    let res: Response
    try {
      res = await fetch(webhookUrl, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      })
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError'
      return {
        ok: false,
        error: aborted
          ? 'Upload timed out before Discord responded'
          : `Could not reach Discord: ${errorMessage(err)}`,
      }
    } finally {
      clearTimeout(timeout)
    }

    if (res.ok) {
      log.info(`shared ${filename} (${buffer.length} bytes) via Discord webhook`)
      return { ok: true, sizeBytes: buffer.length }
    }

    let bodyText = ''
    try {
      bodyText = await res.text()
    } catch {
      bodyText = ''
    }
    const error = describeDiscordError(res.status, bodyText)
    log.warn('Discord webhook upload failed:', error)
    return { ok: false, error }
  } catch (err) {
    return { ok: false, error: `Discord webhook upload failed: ${errorMessage(err)}` }
  }
}
