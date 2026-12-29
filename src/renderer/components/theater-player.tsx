import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Film,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Pencil,
  Play,
  Plus,
  Scissors,
  Send,
  Star,
  Tag,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  clipUrl,
  formatBytes,
  formatDuration,
  formatSourceName,
  formatTimestamp,
  isTypingTarget,
  messageOf,
} from '../lib/api'
import { Badge, Button, cn } from './ui'
import type { ClipBookmark, ClipInfo } from '@shared/types.js'

/** Playback speed choices offered in the transport bar. */
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2] as const

/** How long the pointer must stay down before hold-to-fast-forward engages. */
const HOLD_DELAY_MS = 200

export interface TheaterPlayerProps {
  /** Clips in navigation order. Prev/Next wrap around this list. */
  clips: ClipInfo[]
  /** Which clip in `clips` opens first. */
  initialClipId: string
  discordWebhookConfigured?: boolean
  onClose: () => void
  onOpenEditor: (clip: ClipInfo) => void
  onToggleFavorite: (clip: ClipInfo, fav: boolean) => Promise<void>
  onUpdateTags: (clip: ClipInfo, tags: string[]) => Promise<void>
  onUpdateBookmarks: (clip: ClipInfo, bookmarks: ClipBookmark[]) => Promise<void>
  onShareWebhook?: (clip: ClipInfo) => Promise<void>
}

function newBookmarkId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `bm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * In-app theater player.
 *
 * A modal overlay over the library with transport controls, clickable bookmark
 * markers on the progress bar, keyboard shortcuts (Space, ←/→, F, Esc) and
 * hold-click 2× fast-forward. Bookmark and tag edits are optimistic locally and
 * go through the parent callbacks so the library list updates in step.
 */
export function TheaterPlayer({
  clips,
  initialClipId,
  discordWebhookConfigured = false,
  onClose,
  onOpenEditor,
  onToggleFavorite,
  onUpdateTags,
  onUpdateBookmarks,
  onShareWebhook,
}: TheaterPlayerProps) {
  const [index, setIndex] = useState(() => {
    const found = clips.findIndex((clip) => clip.id === initialClipId)
    return found >= 0 ? found : 0
  })

  const safeIndex = Math.min(index, Math.max(0, clips.length - 1))
  const clip: ClipInfo | undefined = clips[safeIndex]
  const clipId = clip?.id

  const playerRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)

  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(clip?.duration ?? 0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [muted, setMuted] = useState(false)
  const [holding, setHolding] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [videoError, setVideoError] = useState(false)

  const [favorite, setFavorite] = useState(!!clip?.favorite)
  const [tags, setTags] = useState<string[]>(clip?.tags ?? [])
  const [bookmarks, setBookmarks] = useState<ClipBookmark[]>(clip?.bookmarks ?? [])
  const [addingTag, setAddingTag] = useState(false)
  const [tagDraft, setTagDraft] = useState('')
  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null)
  const [bookmarkDraft, setBookmarkDraft] = useState('')
  const [sharing, setSharing] = useState(false)

  const holdTimerRef = useRef<number | null>(null)
  const holdingRef = useRef(false)
  const longPressRef = useRef(false)
  const speedRef = useRef(speed)
  const tagCancelledRef = useRef(false)
  const bookmarkRenameCancelledRef = useRef(false)

  const clipBookmarkSig = JSON.stringify(clip?.bookmarks ?? [])
  const clipTagSig = JSON.stringify(clip?.tags ?? [])

  // Reset transient playback state whenever the clip changes.
  useEffect(() => {
    setCurrentTime(0)
    setDuration(clip?.duration ?? 0)
    setPlaying(false)
    setVideoError(false)
    setHolding(false)
    holdingRef.current = false
    longPressRef.current = false
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setAddingTag(false)
    setTagDraft('')
    setEditingBookmarkId(null)
    setBookmarkDraft('')
    // Only a clip change should reset; the duration is read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId, clip?.path])

  // Keep local editable copies in step with the library's clip records.
  useEffect(() => {
    setBookmarks(clip?.bookmarks ?? [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId, clipBookmarkSig])

  useEffect(() => {
    setTags(clip?.tags ?? [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId, clipTagSig])

  useEffect(() => {
    setFavorite(!!clip?.favorite)
  }, [clipId, clip?.favorite])

  // Playback rate follows the selector unless a hold is currently overriding it.
  useEffect(() => {
    speedRef.current = speed
    const video = videoRef.current
    if (video && !holdingRef.current) video.playbackRate = speed
  }, [speed, clip?.path])

  useEffect(() => {
    const video = videoRef.current
    if (video) video.muted = muted
  }, [muted, clip?.path])

  // Autoplay each newly opened clip and apply the selected speed once it mounts.
  useEffect(() => {
    if (!clip) return
    const video = videoRef.current
    if (!video) return
    video.playbackRate = speedRef.current
    video.muted = muted
    const attempt = video.play()
    if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {})
    // `muted` is intentionally omitted: a mute toggle should not restart playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId, clip?.path])

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  useEffect(() => {
    playerRef.current?.focus()
  }, [])

  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0
      const attempt = video.play()
      if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {})
    } else {
      video.pause()
    }
  }, [])

  const goToClip = useCallback(
    (delta: number) => {
      if (clips.length < 2) return
      setIndex((current) => {
        const clamped = Math.min(current, clips.length - 1)
        return (clamped + delta + clips.length) % clips.length
      })
    },
    [clips.length],
  )

  const totalDuration = Number.isFinite(duration) && duration > 0 ? duration : (clip?.duration ?? 0)

  const seekTo = useCallback(
    (time: number) => {
      const video = videoRef.current
      const max = totalDuration > 0 ? totalDuration : 0
      const next = max > 0 ? Math.min(Math.max(time, 0), max) : Math.max(time, 0)
      if (video) video.currentTime = next
      setCurrentTime(next)
    },
    [totalDuration],
  )

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    } else {
      const attempt = playerRef.current?.requestFullscreen()
      if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {})
    }
  }, [])

  // ---------------------------------------------------------------------------
  // Hold-click 2× fast-forward
  // ---------------------------------------------------------------------------

  const releaseHold = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    if (!holdingRef.current) return
    holdingRef.current = false
    setHolding(false)
    const video = videoRef.current
    if (video) video.playbackRate = speedRef.current
    // The click that follows this pointerup still needs to see the long-press
    // flag; clearing it on a timer also covers a release outside the stage.
    window.setTimeout(() => {
      longPressRef.current = false
    }, 0)
  }, [])

  useEffect(() => {
    window.addEventListener('pointerup', releaseHold)
    window.addEventListener('pointercancel', releaseHold)
    window.addEventListener('blur', releaseHold)
    return () => {
      window.removeEventListener('pointerup', releaseHold)
      window.removeEventListener('pointercancel', releaseHold)
      window.removeEventListener('blur', releaseHold)
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current)
        holdTimerRef.current = null
      }
    }
  }, [releaseHold])

  const onStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    longPressRef.current = false
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current)
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null
      longPressRef.current = true
      holdingRef.current = true
      setHolding(true)
      const video = videoRef.current
      if (video) video.playbackRate = 2
    }, HOLD_DELAY_MS)
  }

  const onStageClick = () => {
    if (longPressRef.current) {
      longPressRef.current = false
      return
    }
    togglePlay()
  }

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (isTypingTarget(target) || target?.tagName === 'SELECT') return
      if (e.ctrlKey || e.metaKey || e.altKey) return

      if (e.key === ' ') {
        e.preventDefault()
        togglePlay()
        return
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        goToClip(-1)
        return
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        goToClip(1)
        return
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        toggleFullscreen()
        return
      }
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          e.preventDefault()
          void document.exitFullscreen().catch(() => {})
        } else {
          onClose()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goToClip, onClose, toggleFullscreen, togglePlay])

  if (!clip) return null

  // ---------------------------------------------------------------------------
  // Clip actions
  // ---------------------------------------------------------------------------

  const toggleFavorite = async () => {
    const previous = favorite
    const next = !previous
    setFavorite(next)
    try {
      await onToggleFavorite(clip, next)
    } catch (e) {
      setFavorite(previous)
      toast.error(messageOf(e, 'Could not update favorite'))
    }
  }

  const commitTags = async (next: string[]) => {
    const previous = tags
    setTags(next)
    try {
      await onUpdateTags(clip, next)
    } catch (e) {
      setTags(previous)
      toast.error(messageOf(e, 'Could not update tags'))
    }
  }

  const removeTag = (tag: string) => {
    void commitTags(tags.filter((t) => t !== tag))
  }

  const submitTag = () => {
    if (tagCancelledRef.current) {
      tagCancelledRef.current = false
      setAddingTag(false)
      setTagDraft('')
      return
    }
    const value = tagDraft.trim().replace(/^#+/, '').trim()
    setAddingTag(false)
    setTagDraft('')
    if (!value) return
    if (tags.some((t) => t.toLowerCase() === value.toLowerCase())) return
    void commitTags([...tags, value])
  }

  const commitBookmarks = async (next: ClipBookmark[]) => {
    const previous = bookmarks
    setBookmarks(next)
    try {
      await onUpdateBookmarks(clip, next)
    } catch (e) {
      setBookmarks(previous)
      toast.error(messageOf(e, 'Could not save bookmarks'))
    }
  }

  const addBookmark = () => {
    const video = videoRef.current
    const max = totalDuration > 0 ? totalDuration : 0
    const rawTime = video?.currentTime ?? currentTime
    const timeSec = max > 0 ? Math.min(Math.max(rawTime, 0), max) : Math.max(rawTime, 0)
    const next: ClipBookmark = {
      id: newBookmarkId(),
      timeSec,
      label: `Bookmark ${bookmarks.length + 1}`,
      createdAt: Date.now(),
      source: 'manual',
    }
    void commitBookmarks([...bookmarks, next].sort((a, b) => a.timeSec - b.timeSec))
  }

  const startBookmarkRename = (bookmark: ClipBookmark) => {
    bookmarkRenameCancelledRef.current = false
    setEditingBookmarkId(bookmark.id)
    setBookmarkDraft(bookmark.label)
  }

  const cancelBookmarkRename = () => {
    bookmarkRenameCancelledRef.current = true
    setEditingBookmarkId(null)
    setBookmarkDraft('')
  }

  const commitBookmarkRename = () => {
    const id = editingBookmarkId
    if (!id) return
    if (bookmarkRenameCancelledRef.current) {
      bookmarkRenameCancelledRef.current = false
      setEditingBookmarkId(null)
      setBookmarkDraft('')
      return
    }
    const label = bookmarkDraft.trim()
    setEditingBookmarkId(null)
    setBookmarkDraft('')
    if (!label) return
    const existing = bookmarks.find((b) => b.id === id)
    if (!existing || existing.label === label) return
    void commitBookmarks(bookmarks.map((b) => (b.id === id ? { ...b, label } : b)))
  }

  const deleteBookmark = (id: string) => {
    void commitBookmarks(bookmarks.filter((b) => b.id !== id))
  }

  const share = async () => {
    if (!onShareWebhook || sharing) return
    setSharing(true)
    try {
      await onShareWebhook(clip)
      toast.success('Sent to Discord')
    } catch (e) {
      toast.error(messageOf(e, 'Could not send to Discord'))
    } finally {
      setSharing(false)
    }
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const timePct = totalDuration > 0 ? Math.min(100, Math.max(0, (currentTime / totalDuration) * 100)) : 0

  const onTrackClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || totalDuration <= 0) return
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    seekTo(fraction * totalDuration)
  }

  const dialog = createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-3 backdrop-blur-[3px] sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={playerRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Clip theater: ${clip.filename}`}
        tabIndex={-1}
        className={cn(
          'rise flex w-full flex-col overflow-hidden bg-surface shadow-[var(--shadow-pop)] outline-none',
          isFullscreen
            ? 'h-full max-h-none max-w-none rounded-none border-0'
            : 'h-[min(92vh,820px)] max-h-[92vh] max-w-6xl rounded-xl border border-line',
        )}
      >
        {/* Header: navigation, clip identity, favorite, editor, webhook, close */}
        <header className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-3 py-2">
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="iconSm"
              onClick={() => goToClip(-1)}
              disabled={clips.length < 2}
              aria-label="Previous clip"
              title="Previous clip (←)"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
            </Button>
            <Button
              variant="ghost"
              size="iconSm"
              onClick={() => goToClip(1)}
              disabled={clips.length < 2}
              aria-label="Next clip"
              title="Next clip (→)"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
            </Button>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[12px] font-medium" title={clip.filename}>
                {clip.filename}
              </span>
              {clip.isRecording ? <Badge tone="neutral">Recording</Badge> : null}
              {clip.gameEvent ? <Badge tone="accent">Auto-Clip</Badge> : null}
              {clip.edited ? <Badge tone="accent">Edited</Badge> : null}
            </div>
            <div className="tabular truncate text-[10px] text-ink-faint">
              {formatSourceName(clip.sourceName)}
              {clip.recordedAt ? ` · ${formatTimestamp(clip.recordedAt)}` : ''}
              {clip.fileSize ? ` · ${formatBytes(clip.fileSize)}` : ''}
              {clips.length > 1 ? ` · ${safeIndex + 1} of ${clips.length}` : ''}
            </div>
          </div>

          <Button
            variant="ghost"
            size="iconSm"
            onClick={() => void toggleFavorite()}
            aria-label={favorite ? 'Remove from favorites' : 'Add to favorites'}
            aria-pressed={favorite}
            title={favorite ? 'Remove from favorites' : 'Add to favorites'}
            className={cn('shrink-0', favorite && 'text-warn hover:text-warn')}
          >
            <Star className={cn('h-4 w-4', favorite && 'fill-current')} strokeWidth={1.5} />
          </Button>

          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
            onClick={() => onOpenEditor(clip)}
            title="Open in Editor"
          >
            <Scissors className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span className="hidden sm:inline">Open in Editor</span>
          </Button>

          {discordWebhookConfigured && onShareWebhook ? (
            <Button
              variant="secondary"
              size="sm"
              className="shrink-0"
              onClick={() => void share()}
              disabled={sharing}
              title="Send to Discord"
            >
              {sharing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              <span className="hidden sm:inline">{sharing ? 'Sending…' : 'Send to Discord'}</span>
            </Button>
          ) : null}

          <Button
            variant="ghost"
            size="iconSm"
            className="shrink-0"
            onClick={onClose}
            aria-label="Close theater"
            title="Close (Esc)"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </Button>
        </header>

        {/* Stage: click toggles playback, holding the pointer engages 2× */}
        <div
          className="group/stage relative flex min-h-0 flex-1 cursor-pointer select-none items-center justify-center overflow-hidden bg-black"
          onPointerDown={onStagePointerDown}
          onClick={onStageClick}
        >
          <video
            key={clip.path}
            ref={videoRef}
            src={clipUrl(clip.path)}
            autoPlay
            playsInline
            preload="auto"
            disablePictureInPicture
            muted={muted}
            className={cn('h-full w-full object-contain', videoError && 'invisible')}
            onLoadedMetadata={(e) => {
              const video = e.currentTarget
              setDuration(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : clip.duration)
              video.playbackRate = speedRef.current
            }}
            onDurationChange={(e) => {
              const next = e.currentTarget.duration
              if (Number.isFinite(next) && next > 0) setDuration(next)
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onError={() => setVideoError(true)}
          />

          {videoError ? (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-6 text-center">
              <Film className="h-6 w-6 text-ink-faint" strokeWidth={1.5} />
              <p className="text-[13px] text-ink-muted">Preview unavailable</p>
              <p className="text-[11px] text-ink-faint">{clip.filename}</p>
            </div>
          ) : null}

          {holding ? (
            <div className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-full bg-black/75 px-3 py-1 text-xs font-semibold tracking-wide text-white shadow-lg">
              2x &gt;&gt;
            </div>
          ) : null}

          {!playing && !videoError ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/60 text-white">
                <Play className="ml-0.5 h-6 w-6 fill-current" strokeWidth={1.5} />
              </span>
            </div>
          ) : null}

          {!videoError ? (
            <div className="pointer-events-none absolute inset-x-3 bottom-2 flex items-center justify-center">
              <span className="rounded bg-black/50 px-2 py-0.5 text-[10px] text-white/85 opacity-0 transition-opacity group-hover/stage:opacity-100">
                Click to play · Hold for 2× · Space · ←/→ · F
              </span>
            </div>
          ) : null}
        </div>

        {/* Transport: play/pause, time, progress with bookmark markers, mute, speed, fullscreen */}
        <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 py-2">
          <Button
            variant="ghost"
            size="iconSm"
            className="shrink-0"
            onClick={togglePlay}
            aria-label={playing ? 'Pause' : 'Play'}
            title={playing ? 'Pause (Space)' : 'Play (Space)'}
          >
            {playing ? (
              <Pause className="h-4 w-4 fill-current" strokeWidth={1.5} />
            ) : (
              <Play className="ml-0.5 h-4 w-4 fill-current" strokeWidth={1.5} />
            )}
          </Button>

          <span className="tabular shrink-0 text-[11px] text-ink-muted">
            {formatDuration(currentTime)} / {formatDuration(totalDuration)}
          </span>

          <div className="relative h-6 min-w-0 flex-1 cursor-pointer" onClick={onTrackClick} title="Seek">
            <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-line">
              <div className="h-full rounded-full bg-accent" style={{ width: `${timePct}%` }} />
            </div>
            {bookmarks.map((bookmark) => {
              const left = totalDuration > 0 ? Math.min(100, Math.max(0, (bookmark.timeSec / totalDuration) * 100)) : 0
              return (
                <button
                  key={bookmark.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    seekTo(bookmark.timeSec)
                  }}
                  aria-label={`Jump to bookmark ${bookmark.label} at ${formatDuration(bookmark.timeSec)}`}
                  style={{ left: `${left}%` }}
                  className="group/marker absolute top-1/2 z-10 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
                >
                  <span className="h-2.5 w-2.5 rounded-full border border-black/50 bg-warn shadow-sm transition-transform group-hover/marker:scale-125" />
                  <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 hidden -translate-x-1/2 whitespace-nowrap rounded border border-line bg-raised px-2 py-1 text-[11px] text-ink shadow-[var(--shadow-raise)] group-hover/marker:block">
                    <span className="tabular text-ink-faint">{formatDuration(bookmark.timeSec)}</span> · {bookmark.label}
                  </span>
                </button>
              )
            })}
          </div>

          <Button
            variant="ghost"
            size="iconSm"
            className="shrink-0"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? 'Unmute' : 'Mute'}
            title={muted ? 'Unmute' : 'Mute'}
          >
            {muted ? (
              <VolumeX className="h-4 w-4" strokeWidth={1.5} />
            ) : (
              <Volume2 className="h-4 w-4" strokeWidth={1.5} />
            )}
          </Button>

          <select
            value={String(speed)}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label="Playback speed"
            title="Playback speed"
            className="h-7 shrink-0 rounded border border-line bg-raised px-1.5 text-xs text-ink outline-none focus:border-accent"
          >
            {SPEEDS.map((value) => (
              <option key={value} value={String(value)}>
                {value}x
              </option>
            ))}
          </select>

          <Button
            variant="ghost"
            size="iconSm"
            className="shrink-0"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" strokeWidth={1.5} />
            ) : (
              <Maximize2 className="h-4 w-4" strokeWidth={1.5} />
            )}
          </Button>
        </div>

        {/* Footer: inline tags and bookmarks */}
        <footer className="flex max-h-[156px] shrink-0 flex-col gap-2 overflow-y-auto border-t border-line bg-surface px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
              <Tag className="h-3 w-3" strokeWidth={1.5} />
              Tags
            </span>
            {tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-0.5 rounded bg-raised px-1.5 py-0.5 text-[11px] font-medium text-ink-muted"
              >
                #{tag}
                <button
                  type="button"
                  onClick={() => removeTag(tag)}
                  aria-label={`Remove tag ${tag}`}
                  title={`Remove #${tag}`}
                  className="rounded p-0.5 text-ink-faint transition-colors hover:text-danger-text"
                >
                  <X className="h-2.5 w-2.5" strokeWidth={1.5} />
                </button>
              </span>
            ))}
            {addingTag ? (
              <input
                autoFocus
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onBlur={submitTag}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    e.currentTarget.blur()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    tagCancelledRef.current = true
                    e.currentTarget.blur()
                  }
                }}
                placeholder="tag"
                aria-label="New tag"
                className="h-6 w-24 rounded border border-line bg-raised px-1.5 text-[11px] text-ink outline-none focus:border-accent"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  tagCancelledRef.current = false
                  setAddingTag(true)
                }}
                title="Add a tag"
                className="inline-flex h-6 items-center gap-1 rounded border border-dashed border-line px-1.5 text-[11px] text-ink-faint transition-colors hover:border-line-strong hover:text-ink"
              >
                <Plus className="h-3 w-3" strokeWidth={1.5} /> tag
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
              <Bookmark className="h-3 w-3" strokeWidth={1.5} />
              Bookmarks
            </span>
            {bookmarks.map((bookmark) => (
              <span
                key={bookmark.id}
                className="inline-flex items-center overflow-hidden rounded-md border border-line bg-raised text-[11px]"
              >
                {editingBookmarkId === bookmark.id ? (
                  <input
                    autoFocus
                    value={bookmarkDraft}
                    onChange={(e) => setBookmarkDraft(e.target.value)}
                    onFocus={(e) => e.currentTarget.select()}
                    onBlur={commitBookmarkRename}
                    onKeyDown={(e) => {
                      e.stopPropagation()
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        e.currentTarget.blur()
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        bookmarkRenameCancelledRef.current = true
                        e.currentTarget.blur()
                      }
                    }}
                    aria-label="Bookmark label"
                    className="h-6 w-32 bg-transparent px-2 text-[11px] text-ink outline-none"
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => seekTo(bookmark.timeSec)}
                      className="flex h-6 items-center gap-1.5 px-2 text-ink transition-colors hover:bg-line"
                      title={`Jump to ${bookmark.label} (${formatDuration(bookmark.timeSec)})`}
                    >
                      <Bookmark className="h-3 w-3 text-warn" strokeWidth={1.5} />
                      <span className="tabular text-[10px] text-ink-faint">{formatDuration(bookmark.timeSec)}</span>
                      <span className="max-w-[150px] truncate font-medium">{bookmark.label}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => startBookmarkRename(bookmark)}
                      aria-label={`Rename bookmark ${bookmark.label}`}
                      title="Rename bookmark"
                      className="flex h-6 w-6 items-center justify-center text-ink-faint transition-colors hover:bg-line hover:text-ink"
                    >
                      <Pencil className="h-2.5 w-2.5" strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteBookmark(bookmark.id)}
                      aria-label={`Delete bookmark ${bookmark.label}`}
                      title="Delete bookmark"
                      className="flex h-6 w-6 items-center justify-center text-ink-faint transition-colors hover:bg-danger-soft hover:text-danger-text"
                    >
                      <X className="h-3 w-3" strokeWidth={1.5} />
                    </button>
                  </>
                )}
              </span>
            ))}
            <button
              type="button"
              onClick={addBookmark}
              title={`Add bookmark at ${formatDuration(currentTime)}`}
              className="inline-flex h-6 items-center gap-1 rounded border border-dashed border-line px-1.5 text-[11px] text-ink-faint transition-colors hover:border-line-strong hover:text-ink"
            >
              <Plus className="h-3 w-3" strokeWidth={1.5} /> Add at {formatDuration(currentTime)}
            </button>
            {bookmarks.length === 0 ? (
              <span className="text-[10px] text-ink-faint">No bookmarks — add one at the current time.</span>
            ) : null}
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )

  return dialog
}
