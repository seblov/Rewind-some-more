/**
 * Live bookmark manager for the replay buffer and continuous recordings.
 *
 * Bookmarks are first recorded against wall-clock time while footage is still
 * being buffered or recorded. When a clip is saved (or a recording stops), the
 * matching live bookmarks are consumed and converted into clip-relative
 * timestamps.
 */
import type { ClipBookmark } from '@shared/types.js'

let liveBookmarks: ClipBookmark[] = []
let sequence = 0

function roundMillis(value: number): number {
  return Math.round(value * 1000) / 1000
}

function cloneBookmark(bookmark: ClipBookmark, timeSec: number): ClipBookmark {
  return {
    id: bookmark.id,
    timeSec,
    label: bookmark.label,
    createdAt: bookmark.createdAt,
    source: bookmark.source,
  }
}

function consumeInRange(startMs: number, endMs: number): ClipBookmark[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return []

  const consumed: ClipBookmark[] = []
  const remaining: ClipBookmark[] = []
  const durationSec = Math.max(0, (endMs - startMs) / 1000)

  for (const bookmark of liveBookmarks) {
    if (bookmark.createdAt >= startMs && bookmark.createdAt <= endMs) {
      const relative = Math.max(0, Math.min(durationSec, (bookmark.createdAt - startMs) / 1000))
      consumed.push(cloneBookmark(bookmark, roundMillis(relative)))
    } else {
      remaining.push(bookmark)
    }
  }

  liveBookmarks = remaining
  consumed.sort((a, b) => a.createdAt - b.createdAt || a.timeSec - b.timeSec)
  return consumed
}

/** Records a live bookmark against the current wall clock. */
export function recordLiveBookmark(label?: string, source: 'manual' | 'auto' = 'manual'): ClipBookmark {
  const trimmed = typeof label === 'string' ? label.trim() : ''
  const createdAt = Date.now()
  const bookmark: ClipBookmark = {
    id: `bm-${createdAt.toString(36)}-${(++sequence).toString(36)}`,
    timeSec: 0,
    label: trimmed || 'Bookmark',
    createdAt,
    source,
  }
  liveBookmarks.push(bookmark)
  return { ...bookmark }
}

/**
 * Consumes live bookmarks that fall inside the saved replay-buffer clip
 * `[clipEndMs - clipDurationSec * 1000, clipEndMs]` and converts them to
 * clip-relative offsets.
 */
export function consumeBookmarksForClip(clipEndMs: number, clipDurationSec: number): ClipBookmark[] {
  const duration = Number.isFinite(clipDurationSec) ? Math.max(0, clipDurationSec) : 0
  return consumeInRange(clipEndMs - duration * 1000, clipEndMs)
}

/**
 * Consumes live bookmarks that fall inside a continuous recording
 * `[recordingStartMs, recordingEndMs]` and converts them to recording-relative
 * offsets.
 */
export function consumeBookmarksForRecording(recordingStartMs: number, recordingEndMs: number): ClipBookmark[] {
  return consumeInRange(recordingStartMs, recordingEndMs)
}

/** Drops every pending live bookmark. */
export function clearLiveBookmarks(): void {
  liveBookmarks = []
}
