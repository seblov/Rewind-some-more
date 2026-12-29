import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Film,
  FolderOpen,
  Gamepad2,
  HardDrive,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  Send,
  Star,
  Tag,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { api, clipUrl, formatBytes, formatDuration, formatSourceName, formatTimestamp, messageOf } from '../lib/api'
import { Button, Dialog, ProgressBar, cn } from './ui'
import { TheaterPlayer } from './theater-player'
import { StorageModal, type StorageCategory } from './storage-modal'
import type { ClipBookmark, ClipInfo, ScreenshotInfo, StorageUsage } from '@shared/types.js'

export interface LibraryViewProps {
  clips: ClipInfo[]
  screenshots: ScreenshotInfo[]
  storageUsage?: StorageUsage | null
  discordWebhookConfigured?: boolean
  onOpenEditor: (clip: ClipInfo) => void
  onOpenScreenshot: (shot: ScreenshotInfo) => void
  onRenameClip: (clip: ClipInfo, newName: string) => Promise<void>
  onDeleteClip: (clip: ClipInfo) => Promise<void>
  onTrashClip: (clip: ClipInfo) => Promise<void>
  onRestoreClip: (clip: ClipInfo) => Promise<void>
  onEmptyTrash: () => Promise<void>
  onToggleFavorite: (clip: ClipInfo, fav: boolean) => Promise<void>
  onUpdateTags: (clip: ClipInfo, tags: string[]) => Promise<void>
  onShowInFolder: (clip: ClipInfo) => void
  onCopyClip: (clip: ClipInfo) => void
  onShareWebhook: (clip: ClipInfo) => Promise<void>
  onStartDrag: (clipPath: string) => void
  onPurgeTemp: () => Promise<void>
  onClose: () => void
}

// ---------------------------------------------------------------------------
// Library model helpers
// ---------------------------------------------------------------------------

type Section = 'all' | 'recordings' | 'screenshots' | 'favorites' | 'games' | 'trash'
type TypeFilter = 'all' | 'clips' | 'recordings' | 'auto-clips'
type SortKey = 'newest' | 'oldest' | 'largest' | 'longest'
type ClipKind = 'clip' | 'recording' | 'auto'

const SECTIONS: { id: Section; label: string; icon: LucideIcon }[] = [
  { id: 'all', label: 'All', icon: LayoutGrid },
  { id: 'recordings', label: 'Recordings', icon: Video },
  { id: 'screenshots', label: 'Screenshots', icon: ImageIcon },
  { id: 'favorites', label: 'Favorites', icon: Star },
  { id: 'games', label: 'Games', icon: Gamepad2 },
  { id: 'trash', label: 'Trash', icon: Trash2 },
]

const TYPE_OPTIONS: { value: TypeFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'clips', label: 'Clips' },
  { value: 'recordings', label: 'Recordings' },
  { value: 'auto-clips', label: 'Auto-Clips' },
]

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'largest', label: 'Largest' },
  { value: 'longest', label: 'Longest' },
]

/** Disjoint kinds: recordings win over auto-clips, auto-clips over manual replays. */
function clipKind(clip: ClipInfo): ClipKind {
  if (clip.isRecording) return 'recording'
  if (clip.gameEvent) return 'auto'
  return 'clip'
}

function matchesType(clip: ClipInfo, filter: TypeFilter): boolean {
  if (filter === 'all') return true
  const kind = clipKind(clip)
  if (filter === 'clips') return kind === 'clip'
  if (filter === 'recordings') return kind === 'recording'
  return kind === 'auto'
}

function gameOf(source: string | null | undefined): string {
  return formatSourceName(source)
}

/** Unlike `formatBytes`, shows an exact zero as 0kb. */
function fmtBytes(bytes: number): string {
  return bytes > 0 ? formatBytes(bytes) : '0kb'
}

const DAY_MS = 24 * 60 * 60 * 1000

function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

interface DateBucket {
  key: string
  label: string
}

function bucketFor(ts: number): DateBucket {
  if (!Number.isFinite(ts) || ts <= 0) return { key: 'unknown', label: 'Unknown date' }
  const todayStart = startOfDay(Date.now())
  if (ts >= todayStart) return { key: 'today', label: 'Today' }
  if (ts >= todayStart - DAY_MS) return { key: 'yesterday', label: 'Yesterday' }
  if (ts >= todayStart - 6 * DAY_MS) return { key: 'week', label: 'This Week' }
  const d = new Date(ts)
  return {
    key: `month-${d.getFullYear()}-${d.getMonth()}`,
    label: d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
  }
}

function searchTokens(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)
}

function clipMatches(clip: ClipInfo, tokens: string[]): boolean {
  if (tokens.length === 0) return true
  const tags = (clip.tags ?? []).map((tag) => tag.toLowerCase())
  const text = [clip.filename, gameOf(clip.sourceName), clip.gameEvent ?? ''].join(' ').toLowerCase()
  return tokens.every((token) => {
    if (token.startsWith('#')) {
      const needle = token.slice(1)
      return needle.length === 0 ? tags.length > 0 : tags.some((tag) => tag.includes(needle))
    }
    return text.includes(token) || tags.some((tag) => tag.includes(token) || `#${tag}`.includes(token))
  })
}

function shotMatches(shot: ScreenshotInfo, tokens: string[]): boolean {
  if (tokens.length === 0) return true
  const text = [shot.name, gameOf(shot.source)].join(' ').toLowerCase()
  return tokens.every((token) => {
    if (token.startsWith('#')) return false
    return text.includes(token)
  })
}

interface ClipEntry {
  kind: 'clip'
  key: string
  ts: number
  size: number
  duration: number
  clip: ClipInfo
}

interface ShotEntry {
  kind: 'shot'
  key: string
  ts: number
  size: number
  duration: number
  shot: ScreenshotInfo
}

type TimelineEntry = ClipEntry | ShotEntry

interface TimelineGroup {
  key: string
  label: string
  latest: number
  entries: TimelineEntry[]
}

function sortEntries(entries: TimelineEntry[], sort: SortKey): TimelineEntry[] {
  const list = [...entries]
  list.sort((a, b) => {
    switch (sort) {
      case 'newest':
        return b.ts - a.ts
      case 'oldest':
        return a.ts - b.ts
      case 'largest':
        return b.size - a.size || b.ts - a.ts
      case 'longest':
        return b.duration - a.duration || b.ts - a.ts
    }
  })
  return list
}

function groupEntries(entries: TimelineEntry[], sort: SortKey): TimelineGroup[] {
  const buckets = new Map<string, TimelineGroup>()
  for (const entry of entries) {
    const bucket = bucketFor(entry.ts)
    let group = buckets.get(bucket.key)
    if (!group) {
      group = { key: bucket.key, label: bucket.label, latest: 0, entries: [] }
      buckets.set(bucket.key, group)
    }
    group.latest = Math.max(group.latest, entry.ts)
    group.entries.push(entry)
  }
  const groups = [...buckets.values()]
  for (const group of groups) group.entries = sortEntries(group.entries, sort)
  groups.sort((a, b) => {
    if (a.key === 'unknown') return 1
    if (b.key === 'unknown') return -1
    return sort === 'oldest' ? a.latest - b.latest : b.latest - a.latest
  })
  return groups
}

interface GameSummary {
  name: string
  count: number
  bytes: number
  latest: number
}

// ---------------------------------------------------------------------------
// Thumbnails & hover preview
// ---------------------------------------------------------------------------

function ClipThumb({ clip }: { clip: ClipInfo }) {
  const { data } = useQuery({
    queryKey: ['thumb', `${clip.path}|${clip.editedAt ?? ''}`],
    queryFn: async () => {
      const res = await api.getClipThumbnail(clip.path)
      return res?.success ? (res.data ?? null) : null
    },
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: false,
  })

  if (data) return <img src={data} alt="" draggable={false} className="h-full w-full object-cover" />
  return (
    <div className="flex h-full w-full items-center justify-center">
      <Film className="h-5 w-5 text-accent/70" strokeWidth={1.5} />
    </div>
  )
}

function ShotThumb({ shot }: { shot: ScreenshotInfo }) {
  const { data } = useQuery({
    queryKey: ['thumb', shot.path],
    queryFn: async () => {
      const res = await api.getScreenshotThumbnail(shot.path)
      return res?.success ? (res.data ?? null) : null
    },
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: false,
  })

  if (data) return <img src={data} alt="" draggable={false} className="h-full w-full object-cover" />
  return (
    <div className="flex h-full w-full items-center justify-center">
      <ImageIcon className="h-5 w-5 text-accent/70" strokeWidth={1.5} />
    </div>
  )
}

/**
 * Lazily mounted hover preview: only the hovered card holds a <video>, muted
 * and looping, with a click-to-seek mini scrub bar and a mute toggle.
 */
function HoverPreview({ clip }: { clip: ClipInfo }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [muted, setMuted] = useState(true)
  const [progress, setProgress] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = muted
    const attempt = video.play()
    if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {})
  }, [muted])

  if (failed) return null

  return (
    <>
      <video
        ref={videoRef}
        src={clipUrl(clip.path)}
        muted={muted}
        loop
        playsInline
        autoPlay
        preload="auto"
        disablePictureInPicture
        onTimeUpdate={(e) => {
          const video = e.currentTarget
          if (video.duration > 0 && Number.isFinite(video.duration)) {
            setProgress(Math.min(1, video.currentTime / video.duration))
          }
        }}
        onError={() => setFailed(true)}
        className="pointer-events-none absolute inset-0 z-[1] h-full w-full object-cover"
      />
      <div
        className="absolute inset-x-0 bottom-0 z-10 h-3 cursor-pointer"
        title="Click to seek preview"
        onClick={(e) => {
          e.stopPropagation()
          const video = videoRef.current
          if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return
          const rect = e.currentTarget.getBoundingClientRect()
          if (rect.width <= 0) return
          const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
          video.currentTime = fraction * video.duration
          setProgress(fraction)
        }}
      >
        <div className="absolute inset-x-0 bottom-0 h-1 bg-black/50">
          <div className="h-full bg-accent" style={{ width: `${progress * 100}%` }} />
        </div>
      </div>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setMuted((m) => !m)
        }}
        aria-label={muted ? 'Unmute preview' : 'Mute preview'}
        title={muted ? 'Unmute preview' : 'Mute preview'}
        className="absolute bottom-2 right-1.5 z-10 flex h-6 w-6 items-center justify-center rounded bg-black/65 text-white backdrop-blur-sm transition-colors hover:bg-black/80"
      >
        {muted ? (
          <VolumeX className="h-3 w-3" strokeWidth={1.5} />
        ) : (
          <Volume2 className="h-3 w-3" strokeWidth={1.5} />
        )}
      </button>
    </>
  )
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

function CardAction({
  icon,
  label,
  onClick,
  danger,
  disabled,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex h-6 w-6 items-center justify-center rounded text-ink-faint transition-colors hover:bg-raised hover:text-ink disabled:pointer-events-none disabled:opacity-40 [&>svg]:h-3.5 [&>svg]:w-3.5',
        danger && 'hover:bg-danger-soft hover:text-danger-text',
      )}
    >
      {icon}
    </button>
  )
}

interface ClipCardProps {
  clip: ClipInfo
  webhookConfigured: boolean
  busy?: boolean
  onOpenTheater: () => void
  onOpenEditor: () => void
  onToggleFavorite: () => void
  onUpdateTags: (tags: string[]) => void
  onRename: () => void
  onTrash: () => void
  onShowInFolder: () => void
  onCopy: () => void
  onShareWebhook: () => void
  onStartDrag: (clipPath: string) => void
}

function ClipCard({
  clip,
  webhookConfigured,
  busy,
  onOpenTheater,
  onOpenEditor,
  onToggleFavorite,
  onUpdateTags,
  onRename,
  onTrash,
  onShowInFolder,
  onCopy,
  onShareWebhook,
  onStartDrag,
}: ClipCardProps) {
  const [hovered, setHovered] = useState(false)
  const [addingTag, setAddingTag] = useState(false)
  const [tagDraft, setTagDraft] = useState('')
  const tagCancelledRef = useRef(false)

  const tags = clip.tags ?? []
  const bookmarks = clip.bookmarks ?? []
  const previewing = hovered && clip.localExists

  const commitTag = () => {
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
    if (tags.some((tag) => tag.toLowerCase() === value.toLowerCase())) return
    onUpdateTags([...tags, value])
  }

  return (
    <div
      role="button"
      tabIndex={0}
      draggable={clip.localExists}
      onDragStart={(e) => {
        e.preventDefault()
        onStartDrag(clip.path)
      }}
      onClick={(e) => {
        // Inner controls handle their own clicks; never open the theater from them.
        if ((e.target as HTMLElement).closest('button, input, select, a')) return
        onOpenTheater()
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        onOpenTheater()
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={`Play ${clip.filename} in theater`}
      className="group flex h-full cursor-pointer flex-col rounded-lg border border-line bg-surface p-2 text-left transition-colors hover:border-line-strong hover:bg-raised/60"
    >
      <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-md bg-raised">
        <ClipThumb clip={clip} />
        {previewing ? <HoverPreview clip={clip} /> : null}

        <div className="absolute left-1.5 top-1.5 z-10 flex flex-wrap items-center gap-1">
          {clip.isRecording ? (
            <span className="flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white backdrop-blur-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-danger" />
              Recording
            </span>
          ) : null}
          {clip.gameEvent ? (
            <span className="rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent-text backdrop-blur-sm">
              Auto-Clip
            </span>
          ) : null}
          {clip.edited ? (
            <span className="rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white backdrop-blur-sm">
              Edited
            </span>
          ) : null}
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onToggleFavorite()
          }}
          aria-label={clip.favorite ? 'Remove from favorites' : 'Add to favorites'}
          aria-pressed={!!clip.favorite}
          title={clip.favorite ? 'Remove from favorites' : 'Add to favorites'}
          className={cn(
            'absolute right-1.5 top-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm transition-colors hover:bg-black/75',
            clip.favorite ? 'text-warn' : 'text-white/80',
          )}
        >
          <Star className={cn('h-3.5 w-3.5', clip.favorite && 'fill-current')} strokeWidth={1.5} />
        </button>

        {bookmarks.length > 0 ? (
          <span
            className="absolute bottom-1.5 left-1.5 z-10 flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white backdrop-blur-sm"
            title={`${bookmarks.length} bookmark${bookmarks.length === 1 ? '' : 's'}`}
          >
            <Bookmark className="h-2.5 w-2.5 fill-current" strokeWidth={1.5} />
            {bookmarks.length}
          </span>
        ) : null}

        {!previewing && clip.duration > 0 ? (
          <span className="tabular absolute bottom-1 right-1 z-10 rounded bg-black/75 px-1 text-[11px] leading-tight text-white">
            {formatDuration(clip.duration)}
          </span>
        ) : null}
      </div>

      <div className="mt-2 flex min-w-0 flex-1 flex-col gap-1">
        <div className="min-w-0">
          <div className="truncate text-[12px] font-medium leading-4">{gameOf(clip.sourceName)}</div>
          <div className="truncate text-[11px] leading-4 text-ink-faint" title={clip.filename}>
            {clip.filename}
          </div>
        </div>

        {clip.gameEvent ? (
          <span className="w-fit max-w-full truncate rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent-text">
            {clip.gameEvent}
          </span>
        ) : null}

        <div className="tabular truncate text-[11px] leading-4 text-ink-faint">
          {formatTimestamp(clip.recordedAt)}
          {clip.fileSize ? ` · ${formatBytes(clip.fileSize)}` : ''}
          {clip.duration > 0 ? ` · ${formatDuration(clip.duration)}` : ''}
        </div>

        <div className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-0.5 rounded bg-raised px-1.5 py-0.5 text-[10px] font-medium leading-none text-ink-muted"
            >
              #{tag}
              <button
                type="button"
                onClick={() => onUpdateTags(tags.filter((t) => t !== tag))}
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
              onBlur={commitTag}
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
              className="h-5 w-16 rounded border border-line bg-raised px-1 text-[10px] text-ink outline-none focus:border-accent"
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                tagCancelledRef.current = false
                setAddingTag(true)
              }}
              aria-label="Add tag"
              title="Add tag"
              className="inline-flex items-center gap-0.5 rounded border border-dashed border-line px-1.5 py-0.5 text-[10px] font-medium leading-none text-ink-faint transition-colors hover:border-line-strong hover:text-ink"
            >
              <Plus className="h-2.5 w-2.5" strokeWidth={1.5} />
              tag
            </button>
          )}
        </div>

        <div
          className="mt-auto flex items-center gap-0.5 border-t border-line/70 pt-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <CardAction icon={<Play strokeWidth={1.5} />} label="Play in theater" onClick={onOpenTheater} />
          <CardAction icon={<Scissors strokeWidth={1.5} />} label="Edit in editor" onClick={onOpenEditor} />
          {webhookConfigured ? (
            <CardAction icon={<Send strokeWidth={1.5} />} label="Share to Discord" onClick={onShareWebhook} />
          ) : null}
          <CardAction icon={<FolderOpen strokeWidth={1.5} />} label="Show in folder" onClick={onShowInFolder} />
          <CardAction icon={<Copy strokeWidth={1.5} />} label="Copy clip" onClick={onCopy} />
          <CardAction icon={<Pencil strokeWidth={1.5} />} label="Rename clip" onClick={onRename} />
          <span className="flex-1" />
          <CardAction
            icon={<Trash2 strokeWidth={1.5} />}
            label="Move to trash"
            onClick={onTrash}
            danger
            disabled={busy}
          />
        </div>
      </div>
    </div>
  )
}

function ScreenshotCard({ shot, onOpen }: { shot: ScreenshotInfo; onOpen: () => void }) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        onOpen()
      }}
      title={`Open ${shot.name}`}
      className="group flex h-full cursor-pointer flex-col rounded-lg border border-line bg-surface p-2 transition-colors hover:border-line-strong hover:bg-raised/60"
    >
      <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-md bg-raised">
        <ShotThumb shot={shot} />
        <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white backdrop-blur-sm">
          Screenshot
        </span>
        {shot.size > 0 ? (
          <span className="tabular absolute bottom-1 right-1 rounded bg-black/75 px-1 text-[11px] leading-tight text-white">
            {formatBytes(shot.size)}
          </span>
        ) : null}
      </div>
      <div className="mt-2 min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium leading-4">{gameOf(shot.source)}</div>
        <div className="truncate text-[11px] leading-4 text-ink-faint" title={shot.name}>
          {shot.name}
        </div>
        <div className="tabular truncate text-[11px] leading-4 text-ink-faint">
          {formatTimestamp(shot.capturedAt)}
          {shot.size ? ` · ${formatBytes(shot.size)}` : ''}
        </div>
      </div>
    </div>
  )
}

function TrashClipCard({
  clip,
  busy,
  onRestore,
  onDelete,
}: {
  clip: ClipInfo
  busy: boolean
  onRestore: () => void
  onDelete: () => void
}) {
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-2">
      <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-md bg-raised">
        <ClipThumb clip={clip} />
        <span className="absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white backdrop-blur-sm">
          In Trash
        </span>
        {clip.duration > 0 ? (
          <span className="tabular absolute bottom-1 right-1 rounded bg-black/75 px-1 text-[11px] leading-tight text-white">
            {formatDuration(clip.duration)}
          </span>
        ) : null}
      </div>
      <div className="mt-2 min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium leading-4">{gameOf(clip.sourceName)}</div>
        <div className="truncate text-[11px] leading-4 text-ink-faint" title={clip.filename}>
          {clip.filename}
        </div>
        <div className="tabular truncate text-[11px] leading-4 text-ink-faint">
          {formatTimestamp(clip.trashedAt ?? clip.recordedAt)}
          {clip.fileSize ? ` · ${formatBytes(clip.fileSize)}` : ''}
        </div>
      </div>
      <div className="mt-2 flex flex-col gap-1.5 border-t border-line/70 pt-2">
        <Button variant="secondary" size="sm" className="h-7 w-full text-[11px]" onClick={onRestore} disabled={busy}>
          <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
          Restore
        </Button>
        <Button
          variant="dangerOutline"
          size="sm"
          className="h-7 w-full text-[11px]"
          onClick={onDelete}
          disabled={busy}
        >
          <Trash2 className="h-3 w-3" strokeWidth={1.5} />
          Delete Permanently
        </Button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Chunked views
// ---------------------------------------------------------------------------

function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon: ReactNode
  title: string
  hint: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-16 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-raised text-ink-faint [&>svg]:h-5 [&>svg]:w-5">
        {icon}
      </span>
      <p className="text-[13px] font-medium text-ink">{title}</p>
      <p className="max-w-[280px] text-[11px] leading-relaxed text-ink-faint">{hint}</p>
      {action}
    </div>
  )
}

function GamesView({
  games,
  searching,
  onPick,
  onClearSearch,
}: {
  games: GameSummary[]
  searching: boolean
  onPick: (name: string) => void
  onClearSearch: () => void
}) {
  if (games.length === 0) {
    return searching ? (
      <EmptyState
        icon={<Search />}
        title="No games match"
        hint="Try a different game name or clear the search."
        action={
          <Button variant="outline" size="sm" onClick={onClearSearch}>
            Clear search
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={<Gamepad2 />}
        title="No games yet"
        hint="Games appear here once clips have been captured from them."
      />
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className="mb-3 flex items-center gap-2">
        <Gamepad2 className="h-4 w-4 text-accent" strokeWidth={1.5} />
        <h2 className="text-[13px] font-semibold">Games</h2>
        <span className="tabular text-[11px] text-ink-faint">
          {games.length} game{games.length === 1 ? '' : 's'}
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 pb-4">
        {games.map((game) => (
          <button
            key={game.name}
            type="button"
            onClick={() => onPick(game.name)}
            title={`Show clips from ${game.name}`}
            className="group flex flex-col rounded-lg border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong hover:bg-raised/60"
          >
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                <Gamepad2 className="h-4 w-4" strokeWidth={1.5} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{game.name}</span>
                <span className="tabular block truncate text-[11px] text-ink-faint">
                  {game.count} clip{game.count === 1 ? '' : 's'} · {fmtBytes(game.bytes)}
                </span>
              </span>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 text-[10px] text-ink-faint">
              <span className="truncate">Last clip {formatTimestamp(game.latest)}</span>
              <span className="shrink-0 font-medium text-accent-text opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                View clips →
              </span>
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}

function Scrubber({
  groups,
  activeKey,
  onJump,
}: {
  groups: TimelineGroup[]
  activeKey: string | null
  onJump: (key: string) => void
}) {
  if (groups.length === 0) return null
  return (
    <nav
      aria-label="Jump to date"
      className="absolute right-2 top-1/2 z-20 flex max-h-[70%] -translate-y-1/2 flex-col items-end gap-1 overflow-y-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {groups.map((group) => {
        const active = group.key === activeKey
        return (
          <button
            key={group.key}
            type="button"
            onClick={() => onJump(group.key)}
            title={`Jump to ${group.label}`}
            aria-current={active ? 'true' : undefined}
            className="group flex shrink-0 items-center justify-end gap-1.5 rounded-full py-0.5 pl-2 pr-1 text-right"
          >
            <span
              className={cn(
                'hidden max-w-[110px] truncate rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors md:inline-block',
                active
                  ? 'bg-raised text-ink'
                  : 'bg-raised/80 text-ink-faint opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-hover:text-ink',
              )}
            >
              {group.label}
            </span>
            <span
              className={cn(
                'block shrink-0 rounded-full transition-all',
                active ? 'h-1.5 w-5 bg-accent' : 'h-1.5 w-1.5 bg-line-strong group-hover:bg-ink-muted',
              )}
            />
          </button>
        )
      })}
    </nav>
  )
}

function RenameDialog({
  clip,
  onClose,
  onSave,
}: {
  clip: ClipInfo | null
  onClose: () => void
  onSave: (clip: ClipInfo, name: string) => Promise<void>
}) {
  const initial = clip ? clip.filename.replace(/\.[^.]+$/, '') : ''
  const ext = clip ? (clip.filename.match(/\.[^.]+$/)?.[0] ?? '') : ''
  const [value, setValue] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setValue(initial)
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, clip?.path])

  const submit = async () => {
    if (!clip || busy) return
    const name = value.trim()
    if (!name) {
      setError('Name cannot be empty')
      return
    }
    if (name === initial) {
      onClose()
      return
    }
    setBusy(true)
    try {
      await onSave(clip, name)
      onClose()
    } catch (e) {
      setError(messageOf(e, 'Could not rename clip'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={!!clip}
      title="Rename clip"
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="ghost" size="sm" className="flex-1" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="flex-1"
            onClick={() => void submit()}
            disabled={busy || !value.trim()}
          >
            {busy ? 'Saving…' : 'Rename'}
          </Button>
        </>
      }
    >
      <div className="flex items-center gap-1.5">
        <input
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit()
          }}
          disabled={busy}
          autoFocus
          aria-label="Clip name"
          className="h-7 min-w-0 flex-1 rounded border border-line bg-raised px-2 text-[12px] outline-none focus:border-accent"
        />
        <span className="shrink-0 font-mono text-[11px] text-ink-faint">{ext}</span>
      </div>
      {error ? <p className="mt-1.5 text-[11px] text-danger">{error}</p> : null}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Library view
// ---------------------------------------------------------------------------

export function LibraryView({
  clips,
  screenshots,
  storageUsage = null,
  discordWebhookConfigured = false,
  onOpenEditor,
  onOpenScreenshot,
  onRenameClip,
  onDeleteClip,
  onTrashClip,
  onRestoreClip,
  onEmptyTrash,
  onToggleFavorite,
  onUpdateTags,
  onShowInFolder,
  onCopyClip,
  onShareWebhook,
  onStartDrag,
  onPurgeTemp,
  onClose,
}: LibraryViewProps) {
  const [section, setSection] = useState<Section>('all')
  const [collapsed, setCollapsed] = useState(false)
  const [storageOpen, setStorageOpen] = useState(false)

  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [gameFilter, setGameFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [sort, setSort] = useState<SortKey>('newest')

  const [localClips, setLocalClips] = useState<ClipInfo[]>(clips)
  const [usageOverride, setUsageOverride] = useState<StorageUsage | null>(null)
  const [theaterClipId, setTheaterClipId] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<ClipInfo | null>(null)
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [emptyTrashBusy, setEmptyTrashBusy] = useState(false)
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false)
  const [activeGroup, setActiveGroup] = useState<string | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const groupRefs = useRef(new Map<string, HTMLElement>())

  // The parent's clip list is the source of truth; local copies enable optimistic
  // favorite/tag/bookmark/trash edits while the IPC calls settle.
  useEffect(() => {
    setLocalClips(clips)
  }, [clips])

  useEffect(() => {
    setUsageOverride(null)
  }, [storageUsage])

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQuery(query.trim()), 160)
    return () => window.clearTimeout(id)
  }, [query])

  const usage = usageOverride ?? storageUsage ?? null

  const activeClips = useMemo(() => localClips.filter((clip) => !clip.trashedAt), [localClips])
  const trashedClips = useMemo(() => localClips.filter((clip) => !!clip.trashedAt), [localClips])

  const games = useMemo<GameSummary[]>(() => {
    const map = new Map<string, GameSummary>()
    for (const clip of activeClips) {
      const name = gameOf(clip.sourceName)
      const existing = map.get(name)
      const ts = clip.recordedAt || 0
      if (existing) {
        existing.count += 1
        existing.bytes += clip.fileSize || 0
        existing.latest = Math.max(existing.latest, ts)
      } else {
        map.set(name, { name, count: 1, bytes: clip.fileSize || 0, latest: ts })
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  }, [activeClips])

  const allTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const clip of activeClips) {
      for (const tag of clip.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag, count]) => ({ tag, count }))
  }, [activeClips])

  const gameOptions = useMemo(() => {
    const names = games.map((game) => game.name)
    if (gameFilter !== 'all' && !names.includes(gameFilter)) names.unshift(gameFilter)
    return names
  }, [games, gameFilter])

  const counts = useMemo<Record<Section, number>>(
    () => ({
      all: activeClips.length + screenshots.length,
      recordings: activeClips.filter((clip) => clipKind(clip) === 'recording').length,
      screenshots: screenshots.length,
      favorites: activeClips.filter((clip) => clip.favorite).length,
      games: games.length,
      trash: trashedClips.length,
    }),
    [activeClips, screenshots, games, trashedClips],
  )

  const tokens = useMemo(() => searchTokens(debouncedQuery), [debouncedQuery])

  const entries = useMemo<TimelineEntry[]>(() => {
    if (section === 'games') return []
    const list: TimelineEntry[] = []

    if (section !== 'screenshots') {
      let baseClips: ClipInfo[] = []
      if (section === 'all') baseClips = activeClips
      else if (section === 'recordings') baseClips = activeClips.filter((clip) => clipKind(clip) === 'recording')
      else if (section === 'favorites') baseClips = activeClips.filter((clip) => clip.favorite)
      else if (section === 'trash') baseClips = trashedClips

      for (const clip of baseClips) {
        if (!matchesType(clip, typeFilter)) continue
        if (gameFilter !== 'all' && gameOf(clip.sourceName) !== gameFilter) continue
        if (tagFilter && !(clip.tags ?? []).some((tag) => tag === tagFilter)) continue
        if (!clipMatches(clip, tokens)) continue
        list.push({
          kind: 'clip',
          key: `clip:${clip.id}`,
          ts: clip.recordedAt || clip.editedAt || 0,
          size: clip.fileSize || 0,
          duration: clip.duration || 0,
          clip,
        })
      }
    }

    const includeShots =
      section === 'screenshots' || (section === 'all' && typeFilter === 'all' && !tagFilter)
    if (includeShots) {
      for (const shot of screenshots) {
        if (section === 'all' && gameFilter !== 'all' && gameOf(shot.source) !== gameFilter) continue
        if (section === 'screenshots' && gameFilter !== 'all' && gameOf(shot.source) !== gameFilter) continue
        if (!shotMatches(shot, tokens)) continue
        list.push({
          kind: 'shot',
          key: `shot:${shot.id}`,
          ts: shot.capturedAt || 0,
          size: shot.size || 0,
          duration: 0,
          shot,
        })
      }
    }

    return list
  }, [section, activeClips, trashedClips, screenshots, typeFilter, tagFilter, gameFilter, tokens])

  const groups = useMemo(() => groupEntries(entries, sort), [entries, sort])

  const gamesForView = useMemo(() => {
    if (tokens.length === 0) return games
    return games.filter((game) =>
      tokens.every((token) => !token.startsWith('#') && game.name.toLowerCase().includes(token)),
    )
  }, [games, tokens])

  // Theater navigation runs newest-first across every active clip so un-starring
  // or filtering the current view never yanks the clip out from under the player.
  const theaterClips = useMemo(
    () => [...activeClips].sort((a, b) => (b.recordedAt || 0) - (a.recordedAt || 0)),
    [activeClips],
  )
  const theaterClip = theaterClipId ? (theaterClips.find((clip) => clip.id === theaterClipId) ?? null) : null

  const usedBytes = usage
    ? usage.clipsBytes +
      usage.recordingsBytes +
      usage.compressedBytes +
      usage.screenshotsBytes +
      (usage.trashBytes ?? 0) +
      (usage.tempBytes ?? 0)
    : 0
  const usedPct = usage && usage.totalBytes > 0 ? Math.min(100, Math.max(0, (usedBytes / usage.totalBytes) * 100)) : 0

  const filtersActive =
    debouncedQuery.length > 0 || gameFilter !== 'all' || typeFilter !== 'all' || tagFilter !== null

  const resetFilters = () => {
    setQuery('')
    setDebouncedQuery('')
    setGameFilter('all')
    setTypeFilter('all')
    setTagFilter(null)
  }

  const selectSection = (next: Section) => {
    setSection(next)
    setTypeFilter('all')
    if (next === 'screenshots') setTagFilter(null)
    setActiveGroup(null)
  }

  const pickGame = (name: string) => {
    setSection('all')
    setGameFilter(name)
    setTypeFilter('all')
    setTagFilter(null)
    setQuery('')
    setDebouncedQuery('')
  }

  // Reset the scroll position whenever the visible list definition changes.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
    setActiveGroup(null)
  }, [section, debouncedQuery, gameFilter, typeFilter, tagFilter, sort])

  useEffect(() => {
    if (groups.length === 0) {
      if (activeGroup !== null) setActiveGroup(null)
      return
    }
    if (!activeGroup || !groups.some((group) => group.key === activeGroup)) {
      setActiveGroup(groups[0].key)
    }
  }, [groups, activeGroup])

  const registerGroup = useCallback((key: string, el: HTMLElement | null) => {
    if (el) groupRefs.current.set(key, el)
    else groupRefs.current.delete(key)
  }, [])

  const handleScroll = useCallback(() => {
    const container = scrollRef.current
    if (!container) return
    const y = container.scrollTop + 28
    let current: string | null = null
    for (const group of groups) {
      const el = groupRefs.current.get(group.key)
      if (el && el.offsetTop <= y) current = group.key
    }
    if (!current) current = groups[0]?.key ?? null
    setActiveGroup((prev) => (prev === current ? prev : current))
  }, [groups])

  const scrollToGroup = (key: string) => {
    const container = scrollRef.current
    const el = groupRefs.current.get(key)
    if (!container || !el) return
    container.scrollTo({ top: Math.max(0, el.offsetTop - 8), behavior: 'smooth' })
    setActiveGroup(key)
  }

  // ---------------------------------------------------------------------------
  // Optimistic clip actions (rethrow so TheaterPlayer can revert its own state)
  // ---------------------------------------------------------------------------

  const toggleFavorite = async (clip: ClipInfo, fav: boolean) => {
    const previous = !!clip.favorite
    setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, favorite: fav } : c)))
    try {
      await onToggleFavorite(clip, fav)
    } catch (e) {
      setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, favorite: previous } : c)))
      throw e
    }
  }

  const updateTags = async (clip: ClipInfo, tags: string[]) => {
    const previous = clip.tags ?? []
    setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, tags } : c)))
    try {
      await onUpdateTags(clip, tags)
    } catch (e) {
      setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, tags: previous } : c)))
      throw e
    }
  }

  const updateBookmarks = async (clip: ClipInfo, bookmarks: ClipBookmark[]) => {
    const previous = clip.bookmarks ?? []
    setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, bookmarks } : c)))
    try {
      // The IPC surface for bookmarks is declared by the library backend; call it
      // through a narrow cast so this view compiles against older preload typings.
      const setClipBookmarks = (
        api as unknown as {
          setClipBookmarks?: (
            file: string,
            next: ClipBookmark[],
          ) => Promise<{ success: boolean; data?: unknown; error?: string }>
        }
      ).setClipBookmarks
      if (typeof setClipBookmarks === 'function') {
        const res = await setClipBookmarks(clip.path, bookmarks)
        if (res && res.success === false) throw new Error(res.error || 'Failed to update bookmarks')
      }
    } catch (e) {
      setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, bookmarks: previous } : c)))
      throw e
    }
  }

  const trashClip = async (clip: ClipInfo) => {
    if (busyPath) return
    setBusyPath(clip.path)
    const previous = clip.trashedAt ?? null
    setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, trashedAt: Date.now() } : c)))
    if (theaterClipId === clip.id) setTheaterClipId(null)
    try {
      await onTrashClip(clip)
    } catch (e) {
      setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, trashedAt: previous } : c)))
      toast.error(messageOf(e, 'Could not move clip to trash'))
    } finally {
      setBusyPath(null)
    }
  }

  const restoreClip = async (clip: ClipInfo) => {
    if (busyPath) return
    setBusyPath(clip.path)
    const previous = clip.trashedAt ?? Date.now()
    setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, trashedAt: null } : c)))
    try {
      await onRestoreClip(clip)
    } catch (e) {
      setLocalClips((list) => list.map((c) => (c.path === clip.path ? { ...c, trashedAt: previous } : c)))
      toast.error(messageOf(e, 'Could not restore clip'))
    } finally {
      setBusyPath(null)
    }
  }

  const deleteClipPermanently = async (clip: ClipInfo) => {
    if (busyPath) return
    setBusyPath(clip.path)
    try {
      await onDeleteClip(clip)
      setLocalClips((list) => list.filter((c) => c.path !== clip.path))
      toast.success('Clip deleted permanently')
    } catch (e) {
      toast.error(messageOf(e, 'Could not delete clip'))
    } finally {
      setBusyPath(null)
    }
  }

  const emptyTrash = async () => {
    await onEmptyTrash()
    setLocalClips((list) => list.filter((clip) => !clip.trashedAt))
    setUsageOverride((prev) => {
      const base = prev ?? storageUsage
      if (!base) return prev
      const freed = base.trashBytes ?? 0
      return { ...base, trashBytes: 0, trashFiles: 0, freeBytes: base.freeBytes + freed }
    })
  }

  const purgeTemp = async () => {
    await onPurgeTemp()
    setUsageOverride((prev) => {
      const base = prev ?? storageUsage
      if (!base) return prev
      const freed = base.tempBytes ?? 0
      return { ...base, tempBytes: 0, tempFiles: 0, freeBytes: base.freeBytes + freed }
    })
  }

  const emptyTrashFromView = async () => {
    if (emptyTrashBusy) return
    setEmptyTrashBusy(true)
    try {
      await emptyTrash()
      toast.success('Trash emptied')
    } catch (e) {
      toast.error(messageOf(e, 'Could not empty trash'))
    } finally {
      setEmptyTrashBusy(false)
    }
  }

  const renameClip = async (clip: ClipInfo, name: string) => {
    await onRenameClip(clip, name)
    const ext = clip.filename.match(/\.[^.]+$/)?.[0] ?? ''
    setLocalClips((list) =>
      list.map((c) => (c.path === clip.path ? { ...c, filename: `${name}${ext}` } : c)),
    )
  }

  const shareClip = async (clip: ClipInfo) => {
    try {
      await onShareWebhook(clip)
      toast.success('Sent to Discord')
    } catch (e) {
      toast.error(messageOf(e, 'Could not send to Discord'))
    }
  }

  const copyClip = (clip: ClipInfo) => {
    onCopyClip(clip)
    toast.success('Clip copied')
  }

  const navigateFromStorage = (target: StorageCategory) => {
    setStorageOpen(false)
    setQuery('')
    setDebouncedQuery('')
    setTagFilter(null)
    setGameFilter('all')
    setTypeFilter('all')
    if (target === 'recordings') setSection('recordings')
    else if (target === 'screenshots') setSection('screenshots')
    else if (target === 'trash') setSection('trash')
    else if (target === 'compressed') {
      setSection('all')
      setTypeFilter('clips')
    } else setSection('all')
  }

  // ---------------------------------------------------------------------------
  // Empty state for the timeline
  // ---------------------------------------------------------------------------

  const emptyContent = (() => {
    if (filtersActive) {
      return (
        <EmptyState
          icon={<Search />}
          title="No matches"
          hint="Try a different search or clear the active filters."
          action={
            <Button variant="outline" size="sm" onClick={resetFilters}>
              Clear filters
            </Button>
          }
        />
      )
    }
    switch (section) {
      case 'recordings':
        return (
          <EmptyState
            icon={<Video />}
            title="No recordings yet"
            hint="Long recordings you start and stop appear here."
          />
        )
      case 'screenshots':
        return (
          <EmptyState
            icon={<ImageIcon />}
            title="No screenshots yet"
            hint="Screenshots you capture appear here."
          />
        )
      case 'favorites':
        return (
          <EmptyState
            icon={<Star />}
            title="No favorites yet"
            hint="Star a clip to keep it a click away."
          />
        )
      case 'trash':
        return (
          <EmptyState
            icon={<Trash2 />}
            title="Trash is empty"
            hint="Clips you move to Trash stay here until you empty it."
          />
        )
      default:
        return (
          <EmptyState
            icon={<Film />}
            title="No clips yet"
            hint="Saved replays and screenshots will show up here."
          />
        )
    }
  })()

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div
      className="flex h-full min-h-0 w-full overflow-hidden bg-canvas text-ink"
      data-testid="library-view"
    >
      {/* Collapsible sidebar */}
      <aside
        className={cn(
          'flex shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-150',
          collapsed ? 'w-14' : 'w-52',
        )}
      >
        <div
          className={cn(
            'flex h-12 shrink-0 items-center gap-2 border-b border-line',
            collapsed ? 'justify-center px-2' : 'px-3',
          )}
        >
          {collapsed ? (
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-raised hover:text-ink"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
            </button>
          ) : (
            <>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                <LayoutGrid className="h-4 w-4" strokeWidth={1.5} />
              </span>
              <span className="truncate font-[family-name:var(--font-display)] text-[13px] font-semibold tracking-tight">
                Library
              </span>
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-raised hover:text-ink"
              >
                <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </>
          )}
        </div>

        <nav
          aria-label="Library sections"
          className={cn(
            'flex flex-1 flex-col gap-0.5 overflow-y-auto py-2',
            collapsed ? 'items-center px-1.5' : 'px-2',
          )}
        >
          {SECTIONS.map(({ id, label, icon: Icon }) => {
            const active = section === id
            return (
              <button
                key={id}
                type="button"
                onClick={() => selectSection(id)}
                aria-current={active ? 'page' : undefined}
                title={collapsed ? `${label} (${counts[id]})` : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-md text-[12px] font-medium transition-colors',
                  collapsed ? 'h-8 w-8 justify-center' : 'w-full px-2 py-1.5',
                  active ? 'bg-raised text-ink' : 'text-ink-muted hover:bg-raised/60 hover:text-ink',
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                {!collapsed ? (
                  <>
                    <span className="flex-1 truncate text-left">{label}</span>
                    <span className={cn('tabular text-[10px]', active ? 'text-ink-muted' : 'text-ink-faint')}>
                      {counts[id]}
                    </span>
                  </>
                ) : null}
              </button>
            )
          })}
        </nav>

        {/* Mini storage meter — opens the visual breakdown modal */}
        <div className="shrink-0 border-t border-line p-2">
          <button
            type="button"
            onClick={() => setStorageOpen(true)}
            title="Open storage breakdown"
            aria-label="Open storage breakdown"
            className={cn(
              'group w-full rounded-lg border border-line bg-canvas/60 transition-colors hover:border-line-strong hover:bg-raised',
              collapsed ? 'flex flex-col items-center gap-1.5 p-2' : 'p-2.5 text-left',
            )}
          >
            {collapsed ? (
              <>
                <HardDrive className="h-4 w-4 text-ink-muted" strokeWidth={1.5} />
                <div className="h-1 w-full overflow-hidden rounded-full bg-line">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${usedPct}%` }} />
                </div>
              </>
            ) : (
              <>
                <div className="mb-1.5 flex items-center gap-1.5">
                  <HardDrive className="h-3.5 w-3.5 text-ink-faint" strokeWidth={1.5} />
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint">Storage</span>
                </div>
                <ProgressBar percent={usedPct} label="Storage usage" />
                <div className="mt-1.5 flex items-baseline justify-between gap-2 text-[10px] text-ink-faint">
                  <span className="tabular">{usage ? fmtBytes(usedBytes) : 'Measuring…'}</span>
                  {usage && usage.totalBytes > 0 ? (
                    <span className="tabular">of {fmtBytes(usage.totalBytes)}</span>
                  ) : null}
                </div>
                <span className="mt-1 block text-[10px] font-medium text-accent-text">Manage storage →</span>
              </>
            )}
          </button>
        </div>
      </aside>

      {/* Main column */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Search, filters, sort */}
        <div className="flex shrink-0 flex-col gap-2 border-b border-line bg-surface/50 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[160px] flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint"
                strokeWidth={1.5}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search clips, games, #tags…"
                aria-label="Search library"
                spellCheck={false}
                className="h-8 w-full rounded-md border border-line bg-raised pl-8 pr-7 text-xs text-ink outline-none placeholder:text-ink-faint focus:border-accent"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('')
                    setDebouncedQuery('')
                  }}
                  aria-label="Clear search"
                  title="Clear search"
                  className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-ink-faint transition-colors hover:bg-line hover:text-ink"
                >
                  <X className="h-3 w-3" strokeWidth={1.5} />
                </button>
              ) : null}
            </div>

            {section !== 'games' ? (
              <>
                <div className="relative">
                  <select
                    value={gameFilter}
                    onChange={(e) => setGameFilter(e.target.value)}
                    aria-label="Filter by game"
                    className="h-8 max-w-[150px] appearance-none rounded-md border border-line bg-raised pl-2 pr-7 text-xs text-ink outline-none focus:border-accent"
                  >
                    <option value="all">All games</option>
                    {gameOptions.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-faint"
                    strokeWidth={1.5}
                  />
                </div>

                {section !== 'screenshots' ? (
                  <div className="relative">
                    <select
                      value={typeFilter}
                      onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
                      aria-label="Filter by type"
                      className="h-8 appearance-none rounded-md border border-line bg-raised pl-2 pr-7 text-xs text-ink outline-none focus:border-accent"
                    >
                      {TYPE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-faint"
                      strokeWidth={1.5}
                    />
                  </div>
                ) : null}

                <div className="relative">
                  <select
                    value={sort}
                    onChange={(e) => setSort(e.target.value as SortKey)}
                    aria-label="Sort library"
                    className="h-8 appearance-none rounded-md border border-line bg-raised pl-2 pr-7 text-xs text-ink outline-none focus:border-accent"
                  >
                    {SORT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-faint"
                    strokeWidth={1.5}
                  />
                </div>
              </>
            ) : null}

            <Button
              variant="ghost"
              size="iconSm"
              onClick={onClose}
              aria-label="Close library"
              title="Close library"
              className="shrink-0"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
            </Button>
          </div>

          {section !== 'games' && (gameFilter !== 'all' || allTags.length > 0) ? (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {gameFilter !== 'all' ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-text">
                  <Gamepad2 className="h-3 w-3" strokeWidth={1.5} />
                  {gameFilter}
                  <button
                    type="button"
                    onClick={() => setGameFilter('all')}
                    aria-label="Clear game filter"
                    title="Clear game filter"
                    className="rounded-full p-0.5 transition-colors hover:bg-accent/20"
                  >
                    <X className="h-2.5 w-2.5" strokeWidth={1.5} />
                  </button>
                </span>
              ) : null}
              {allTags.length > 0 ? (
                <Tag className="h-3 w-3 shrink-0 text-ink-faint" strokeWidth={1.5} />
              ) : null}
              {allTags.map(({ tag, count }) => {
                const active = tagFilter === tag
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setTagFilter(active ? null : tag)}
                    aria-pressed={active}
                    title={`Filter by #${tag}`}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
                      active
                        ? 'border-accent/50 bg-accent-soft text-accent-text'
                        : 'border-line bg-raised/60 text-ink-muted hover:border-line-strong hover:text-ink',
                    )}
                  >
                    #{tag}
                    <span className="tabular text-[10px] opacity-70">{count}</span>
                  </button>
                )
              })}
            </div>
          ) : null}
        </div>

        {/* Trash header bar */}
        {section === 'trash' ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface/30 px-4 py-2">
            <Trash2 className="h-3.5 w-3.5 text-ink-faint" strokeWidth={1.5} />
            <span className="text-[12px] font-medium">Trash</span>
            <span className="tabular text-[11px] text-ink-faint">
              {trashedClips.length} {trashedClips.length === 1 ? 'item' : 'items'}
            </span>
            <span className="ml-auto hidden text-[11px] text-ink-faint sm:inline">
              Restore items or delete them permanently.
            </span>
            {confirmEmptyTrash ? (
              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={emptyTrashBusy}
                  onClick={() => setConfirmEmptyTrash(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={trashedClips.length === 0 || emptyTrashBusy}
                  onClick={() => {
                    setConfirmEmptyTrash(false)
                    void emptyTrashFromView()
                  }}
                >
                  {emptyTrashBusy ? 'Emptying…' : 'Delete Permanently'}
                </Button>
              </div>
            ) : (
              <Button
                variant="dangerOutline"
                size="sm"
                disabled={trashedClips.length === 0 || emptyTrashBusy}
                onClick={() => setConfirmEmptyTrash(true)}
              >
                {emptyTrashBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                {emptyTrashBusy ? 'Emptying…' : 'Empty Trash'}
              </Button>
            )}
          </div>
        ) : null}

        {/* Body */}
        {section === 'games' ? (
          <GamesView
            games={gamesForView}
            searching={tokens.length > 0}
            onPick={pickGame}
            onClearSearch={() => {
              setQuery('')
              setDebouncedQuery('')
            }}
          />
        ) : groups.length === 0 ? (
          emptyContent
        ) : (
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={scrollRef} onScroll={handleScroll} className="relative min-h-0 flex-1 overflow-y-auto">
              <div className="px-4 pb-10 pt-2 pr-10 md:pr-32">
                {groups.map((group) => (
                  <section key={group.key} ref={(el) => registerGroup(group.key, el)}>
                    <h2 className="sticky top-0 z-10 -mx-4 mb-2 flex items-center gap-2 border-b border-line/60 bg-canvas/95 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint backdrop-blur-sm">
                      {group.label}
                      <span className="tabular text-[10px] font-normal normal-case tracking-normal text-ink-faint/80">
                        {group.entries.length} {group.entries.length === 1 ? 'item' : 'items'}
                      </span>
                    </h2>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3 pb-5">
                      {group.entries.map((entry) =>
                        entry.kind === 'clip' ? (
                          entry.clip.trashedAt ? (
                            <TrashClipCard
                              key={entry.key}
                              clip={entry.clip}
                              busy={busyPath === entry.clip.path}
                              onRestore={() => void restoreClip(entry.clip)}
                              onDelete={() => void deleteClipPermanently(entry.clip)}
                            />
                          ) : (
                            <ClipCard
                              key={entry.key}
                              clip={entry.clip}
                              webhookConfigured={!!discordWebhookConfigured}
                              busy={busyPath === entry.clip.path}
                              onOpenTheater={() => setTheaterClipId(entry.clip.id)}
                              onOpenEditor={() => onOpenEditor(entry.clip)}
                              onToggleFavorite={() => {
                                void toggleFavorite(entry.clip, !entry.clip.favorite).catch((e) =>
                                  toast.error(messageOf(e, 'Could not update favorite')),
                                )
                              }}
                              onUpdateTags={(tags) => {
                                void updateTags(entry.clip, tags).catch((e) =>
                                  toast.error(messageOf(e, 'Could not update tags')),
                                )
                              }}
                              onRename={() => setRenaming(entry.clip)}
                              onTrash={() => void trashClip(entry.clip)}
                              onShowInFolder={() => onShowInFolder(entry.clip)}
                              onCopy={() => copyClip(entry.clip)}
                              onShareWebhook={() => void shareClip(entry.clip)}
                              onStartDrag={onStartDrag}
                            />
                          )
                        ) : (
                          <ScreenshotCard
                            key={entry.key}
                            shot={entry.shot}
                            onOpen={() => onOpenScreenshot(entry.shot)}
                          />
                        ),
                      )}
                    </div>
                  </section>
                ))}
              </div>
            </div>
            <Scrubber groups={groups} activeKey={activeGroup} onJump={scrollToGroup} />
          </div>
        )}
      </main>

      {/* In-app theater */}
      {theaterClip ? (
        <TheaterPlayer
          key={theaterClip.id}
          clips={theaterClips}
          initialClipId={theaterClip.id}
          discordWebhookConfigured={discordWebhookConfigured}
          onClose={() => setTheaterClipId(null)}
          onOpenEditor={(clip) => {
            setTheaterClipId(null)
            onOpenEditor(clip)
          }}
          onToggleFavorite={toggleFavorite}
          onUpdateTags={updateTags}
          onUpdateBookmarks={updateBookmarks}
          onShareWebhook={onShareWebhook}
        />
      ) : null}

      {/* Visual storage breakdown */}
      <StorageModal
        open={storageOpen}
        usage={usage}
        trashCount={trashedClips.length}
        onClose={() => setStorageOpen(false)}
        onNavigate={navigateFromStorage}
        onPurgeTemp={purgeTemp}
        onEmptyTrash={emptyTrash}
      />

      <RenameDialog clip={renaming} onClose={() => setRenaming(null)} onSave={renameClip} />
    </div>
  )
}
