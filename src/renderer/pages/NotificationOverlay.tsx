import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert } from 'lucide-react'
import { cn } from '../components/ui'
import type { BufferStatus } from '@shared/types.js'

/** How long the popup stays up before its exit transition begins. */
const LIFETIME_MS = 3400

const CONTENT: Record<BufferStatus, { title: string; subtitle: string; tone: 'ok' | 'error' }> = {
  saved: { title: 'Clip Saved', subtitle: 'Saved to Replays', tone: 'ok' },
  screenshot: { title: 'Screenshot Saved', subtitle: 'Saved to Screenshots', tone: 'ok' },
  error: { title: 'Capture Failed', subtitle: 'Open Rewind for details', tone: 'error' },
  recorded: { title: 'Recording Saved', subtitle: 'Saved to Replays', tone: 'ok' },
  'buffer-on': { title: 'Buffer Started', subtitle: 'Replay buffer is active', tone: 'ok' },
  'buffer-off': { title: 'Buffer Paused', subtitle: 'Replay buffer is off', tone: 'ok' },
}

/**
 * Transient popup shown after saving a clip or taking a screenshot.
 * Pauses auto-dismiss while hovered or focused so users can read errors comfortably.
 */
export function NotificationOverlay({
  type,
  message,
  title,
  onClick,
}: {
  type: string
  message?: string | null
  title?: string | null
  onClick: () => void
}) {
  const content = CONTENT[type as BufferStatus] ?? CONTENT.saved
  const [leaving, setLeaving] = useState(false)
  const [paused, setPaused] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const heading = (title ?? '').trim() || content.title
  const detail = (message ?? '').trim() || content.subtitle

  const close = () => {
    setLeaving(true)
    setTimeout(() => window.close(), 200)
  }

  useEffect(() => {
    if (paused) return
    timerRef.current = setTimeout(close, LIFETIME_MS)
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [paused])

  return (
    <button
      type="button"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      onClick={() => {
        onClick()
        close()
      }}
      className={cn(
        'flex h-full w-full items-center gap-3 rounded-lg border px-4 text-left shadow-[var(--shadow-raise)] backdrop-blur-md transition-all duration-200',
        content.tone === 'error'
          ? 'border-danger/45 bg-surface/95'
          : 'border-accent/35 bg-surface/95',
        leaving ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100',
      )}
    >
      <span
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
          content.tone === 'error'
            ? 'bg-danger-soft text-danger-text'
            : 'bg-accent-soft text-accent-text',
        )}
      >
        {content.tone === 'error' ? <CircleAlert className="h-4 w-4" /> : <Check className="h-4 w-4" />}
      </span>

      <span className="min-w-0 flex-1">
        <span className="block text-[0.8125rem] font-semibold text-ink">{heading}</span>
        {detail ? <span className="block truncate text-xs text-ink-muted">{detail}</span> : null}
      </span>
    </button>
  )
}
