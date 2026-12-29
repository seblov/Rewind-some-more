/**
 * Local metadata store for clips and screenshots.
 *
 * Prefers SQLite in WAL mode (`rewind-meta.db`) using either Node's built-in
 * `node:sqlite` (Node 22+) or `better-sqlite3` when available. Electron 30 ships
 * Node 20, where neither driver may exist, so the store transparently falls back
 * to an in-memory indexed store backed by a snapshot + append-only WAL journal
 * (`rewind-meta.wal.json` + `rewind-meta.wal.log`). The public API is fully
 * synchronous and identical for both backends.
 *
 * Legacy `clip-meta.json` / `screenshot-meta.json` files are imported once when
 * the database is first created, without deleting the original JSON files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type { ClipBookmark } from '@shared/types.js'
import type { ClipMeta } from './store.js'
import { scope } from './logger.js'

const log = scope('MetadataDB')

export interface RichClipMeta extends ClipMeta {
  favorite?: boolean
  tags?: string[]
  bookmarks?: ClipBookmark[]
  trashedAt?: number | null
  gameEvent?: string | null
}

type ScreenshotRecord = { capturedAt: number; source?: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeBookmarks(input: unknown): ClipBookmark[] {
  if (!Array.isArray(input)) return []
  const out: ClipBookmark[] = []
  for (const item of input) {
    if (!isRecord(item)) continue
    out.push({
      id: typeof item.id === 'string' ? item.id : String(item.id ?? ''),
      timeSec: finiteNumber(item.timeSec) ?? 0,
      label: typeof item.label === 'string' ? item.label : '',
      createdAt: finiteNumber(item.createdAt) ?? 0,
      source: item.source === 'auto' ? 'auto' : 'manual',
    })
  }
  return out
}

function normalizeStringArray(input: unknown): string[] {
  return Array.isArray(input) ? input.filter((v): v is string => typeof v === 'string') : []
}

/** Builds a canonical record by merging a patch over an optional previous value. */
function buildClip(patch: Partial<RichClipMeta>, base?: RichClipMeta | null): RichClipMeta {
  const src: Record<string, unknown> = {}
  if (base) Object.assign(src, base)
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) src[key] = value
  }

  const out: RichClipMeta = {
    recordedAt: finiteNumber(src.recordedAt) ?? Date.now(),
    favorite: src.favorite === true,
    tags: normalizeStringArray(src.tags),
    bookmarks: normalizeBookmarks(src.bookmarks),
    trashedAt: finiteNumber(src.trashedAt),
    gameEvent: typeof src.gameEvent === 'string' ? src.gameEvent : null,
  }

  if (typeof src.source === 'string') out.source = src.source
  if (Array.isArray(src.audioTracks)) out.audioTracks = normalizeStringArray(src.audioTracks)
  if (finiteNumber(src.duration) !== null) out.duration = finiteNumber(src.duration) as number
  if (finiteNumber(src.probedSize) !== null) out.probedSize = finiteNumber(src.probedSize) as number
  if (typeof src.edited === 'boolean') out.edited = src.edited
  if (finiteNumber(src.editedAt) !== null) out.editedAt = finiteNumber(src.editedAt) as number
  return out
}

function cloneClip(record: RichClipMeta): RichClipMeta {
  return buildClip({}, record)
}

function buildScreenshot(patch: { capturedAt: number; source?: string }, base?: ScreenshotRecord | null): ScreenshotRecord {
  const capturedAt = finiteNumber(patch.capturedAt) ?? finiteNumber(base?.capturedAt) ?? Date.now()
  const source = patch.source !== undefined ? patch.source : base?.source
  const out: ScreenshotRecord = { capturedAt }
  if (typeof source === 'string') out.source = source
  return out
}

function cloneScreenshot(record: ScreenshotRecord): ScreenshotRecord {
  return buildScreenshot({ capturedAt: record.capturedAt, source: record.source })
}

// ---------------------------------------------------------------------------
// Backend contract
// ---------------------------------------------------------------------------

interface StorageBackend {
  readonly kind: 'sqlite-wal' | 'wal-json'
  getClip(file: string): RichClipMeta | null
  setClip(file: string, patch: Partial<RichClipMeta>): RichClipMeta
  deleteClip(file: string): void
  getAllClips(): Record<string, RichClipMeta>
  getScreenshot(file: string): ScreenshotRecord | null
  setScreenshot(file: string, patch: { capturedAt: number; source?: string }): void
  deleteScreenshot(file: string): void
  getAllScreenshots(): Record<string, ScreenshotRecord>
  hasMeta(key: string): boolean
  setMeta(key: string, value: string): void
  flush(): void
  close(): void
}

// ---------------------------------------------------------------------------
// SQLite backend
// ---------------------------------------------------------------------------

interface SqliteStatement {
  run(...params: unknown[]): unknown
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS clips (
  path TEXT PRIMARY KEY,
  recorded_at INTEGER,
  source TEXT,
  audio_tracks TEXT,
  duration REAL,
  probed_size INTEGER,
  edited INTEGER,
  edited_at INTEGER,
  favorite INTEGER DEFAULT 0,
  tags TEXT DEFAULT '[]',
  bookmarks TEXT DEFAULT '[]',
  trashed_at INTEGER,
  game_event TEXT
);

CREATE TABLE IF NOT EXISTS screenshots (
  path TEXT PRIMARY KEY,
  captured_at INTEGER,
  source TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_clips_recorded_at ON clips(recorded_at);
CREATE INDEX IF NOT EXISTS idx_clips_favorite ON clips(favorite);
CREATE INDEX IF NOT EXISTS idx_clips_trashed_at ON clips(trashed_at);
CREATE INDEX IF NOT EXISTS idx_clips_source ON clips(source);
CREATE INDEX IF NOT EXISTS idx_screenshots_captured_at ON screenshots(captured_at);
`

function parseJsonValue(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function rowToClip(row: Record<string, unknown>): RichClipMeta {
  const raw: Partial<RichClipMeta> = {
    recordedAt: finiteNumber(row.recorded_at) ?? 0,
    favorite: Number(row.favorite) === 1,
    tags: normalizeStringArray(parseJsonValue(row.tags)),
    bookmarks: normalizeBookmarks(parseJsonValue(row.bookmarks)),
    trashedAt: row.trashed_at === null || row.trashed_at === undefined ? null : Number(row.trashed_at),
    gameEvent: row.game_event === null || row.game_event === undefined ? null : String(row.game_event),
  }
  if (row.source !== null && row.source !== undefined) raw.source = String(row.source)
  if (row.audio_tracks !== null && row.audio_tracks !== undefined) {
    raw.audioTracks = normalizeStringArray(parseJsonValue(row.audio_tracks))
  }
  if (row.duration !== null && row.duration !== undefined) raw.duration = Number(row.duration)
  if (row.probed_size !== null && row.probed_size !== undefined) raw.probedSize = Number(row.probed_size)
  if (row.edited !== null && row.edited !== undefined) raw.edited = Number(row.edited) === 1
  if (row.edited_at !== null && row.edited_at !== undefined) raw.editedAt = Number(row.edited_at)
  return buildClip(raw)
}

function rowToScreenshot(row: Record<string, unknown>): ScreenshotRecord {
  const out: ScreenshotRecord = { capturedAt: finiteNumber(row.captured_at) ?? 0 }
  if (row.source !== null && row.source !== undefined) out.source = String(row.source)
  return out
}

class SqliteBackend implements StorageBackend {
  readonly kind = 'sqlite-wal' as const
  private readonly statements = new Map<string, SqliteStatement>()

  constructor(private readonly db: SqliteDatabase) {
    this.db.exec(SCHEMA_SQL)
  }

  private stmt(sql: string): SqliteStatement {
    let prepared = this.statements.get(sql)
    if (!prepared) {
      prepared = this.db.prepare(sql)
      this.statements.set(sql, prepared)
    }
    return prepared
  }

  getClip(file: string): RichClipMeta | null {
    const row = this.stmt('SELECT * FROM clips WHERE path = ?').get(file)
    if (!isRecord(row)) return null
    return rowToClip(row)
  }

  setClip(file: string, patch: Partial<RichClipMeta>): RichClipMeta {
    const next = buildClip(patch, this.getClip(file))
    const params = [
      file,
      next.recordedAt,
      next.source ?? null,
      next.audioTracks !== undefined ? JSON.stringify(next.audioTracks) : null,
      next.duration ?? null,
      next.probedSize ?? null,
      next.edited === undefined ? null : next.edited ? 1 : 0,
      next.editedAt ?? null,
      next.favorite ? 1 : 0,
      JSON.stringify(next.tags ?? []),
      JSON.stringify(next.bookmarks ?? []),
      next.trashedAt ?? null,
      next.gameEvent ?? null,
    ]
    this.stmt(
      `INSERT INTO clips (
        path, recorded_at, source, audio_tracks, duration, probed_size,
        edited, edited_at, favorite, tags, bookmarks, trashed_at, game_event
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        recorded_at = excluded.recorded_at,
        source = excluded.source,
        audio_tracks = excluded.audio_tracks,
        duration = excluded.duration,
        probed_size = excluded.probed_size,
        edited = excluded.edited,
        edited_at = excluded.edited_at,
        favorite = excluded.favorite,
        tags = excluded.tags,
        bookmarks = excluded.bookmarks,
        trashed_at = excluded.trashed_at,
        game_event = excluded.game_event`,
    ).run(...params)
    return cloneClip(next)
  }

  deleteClip(file: string): void {
    this.stmt('DELETE FROM clips WHERE path = ?').run(file)
  }

  getAllClips(): Record<string, RichClipMeta> {
    const rows = this.stmt('SELECT * FROM clips ORDER BY recorded_at ASC').all()
    const out: Record<string, RichClipMeta> = {}
    for (const row of rows) {
      if (!isRecord(row) || typeof row.path !== 'string') continue
      out[row.path] = rowToClip(row)
    }
    return out
  }

  getScreenshot(file: string): ScreenshotRecord | null {
    const row = this.stmt('SELECT * FROM screenshots WHERE path = ?').get(file)
    if (!isRecord(row)) return null
    return rowToScreenshot(row)
  }

  setScreenshot(file: string, patch: { capturedAt: number; source?: string }): void {
    const next = buildScreenshot(patch, this.getScreenshot(file))
    this.stmt(
      `INSERT INTO screenshots (path, captured_at, source) VALUES (?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         captured_at = excluded.captured_at,
         source = excluded.source`,
    ).run(file, next.capturedAt, next.source ?? null)
  }

  deleteScreenshot(file: string): void {
    this.stmt('DELETE FROM screenshots WHERE path = ?').run(file)
  }

  getAllScreenshots(): Record<string, ScreenshotRecord> {
    const rows = this.stmt('SELECT * FROM screenshots ORDER BY captured_at ASC').all()
    const out: Record<string, ScreenshotRecord> = {}
    for (const row of rows) {
      if (!isRecord(row) || typeof row.path !== 'string') continue
      out[row.path] = rowToScreenshot(row)
    }
    return out
  }

  hasMeta(key: string): boolean {
    const row = this.stmt('SELECT value FROM meta WHERE key = ?').get(key)
    return isRecord(row) && typeof row.value === 'string'
  }

  setMeta(key: string, value: string): void {
    this.stmt(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, value)
  }

  flush(): void {
    // SQLite commits synchronously on every statement.
  }

  close(): void {
    this.statements.clear()
    try {
      this.db.close()
    } catch (e) {
      log.warn('Failed to close SQLite metadata database:', e)
    }
  }
}

function dynamicRequire(): NodeRequire | null {
  try {
    if (typeof require === 'function') return require
  } catch {
    /* ESM runtime */
  }
  return null
}

function createSqliteBackend(file: string): SqliteBackend | null {
  const req = dynamicRequire()
  if (!req) return null

  // String concatenation keeps bundlers from trying to resolve optional drivers.
  const drivers: {
    id: string
    open: (mod: unknown) => SqliteDatabase
  }[] = [
    {
      id: 'node:' + 'sqlite',
      open: (mod) => {
        const m = mod as { DatabaseSync?: new (path: string) => SqliteDatabase }
        if (typeof m?.DatabaseSync !== 'function') throw new Error('DatabaseSync unavailable')
        return new m.DatabaseSync(file)
      },
    },
    {
      id: 'better' + '-sqlite3',
      open: (mod) => {
        const m = mod as { default?: new (path: string) => SqliteDatabase } & (new (path: string) => SqliteDatabase)
        const Ctor = typeof m.default === 'function' ? m.default : m
        if (typeof Ctor !== 'function') throw new Error('better-sqlite3 unavailable')
        return new Ctor(file)
      },
    },
  ]

  for (const driver of drivers) {
    let db: SqliteDatabase | null = null
    try {
      const mod = req(driver.id)
      db = driver.open(mod)
      return new SqliteBackend(db)
    } catch (e) {
      try {
        db?.close()
      } catch {
        /* ignore */
      }
      log.warn(`SQLite driver ${driver.id} unavailable: ${(e as Error).message}`)
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// WAL JSON append-log backend (no native dependency)
// ---------------------------------------------------------------------------

type WalOp =
  | { op: 'clip.set'; key: string; value: RichClipMeta }
  | { op: 'clip.del'; key: string }
  | { op: 'shot.set'; key: string; value: ScreenshotRecord }
  | { op: 'shot.del'; key: string }
  | { op: 'meta.set'; key: string; value: string }

const WAL_COMPACT_THRESHOLD = 64

class WalJsonBackend implements StorageBackend {
  readonly kind = 'wal-json' as const
  private readonly snapshotPath: string
  private readonly logPath: string
  private readonly clips = new Map<string, RichClipMeta>()
  private readonly screenshots = new Map<string, ScreenshotRecord>()
  private readonly meta = new Map<string, string>()
  private logOps = 0

  constructor(private readonly dir: string) {
    this.snapshotPath = path.join(dir, 'rewind-meta.wal.json')
    this.logPath = path.join(dir, 'rewind-meta.wal.log')
    this.load()
    if (!fs.existsSync(this.snapshotPath)) this.compact()
  }

  private load(): void {
    try {
      if (fs.existsSync(this.snapshotPath)) {
        try {
          const parsed: unknown = JSON.parse(fs.readFileSync(this.snapshotPath, 'utf8'))
          if (isRecord(parsed)) {
            if (isRecord(parsed.clips)) {
              for (const [key, value] of Object.entries(parsed.clips)) {
                if (isRecord(value)) this.clips.set(key, buildClip(value as Partial<RichClipMeta>))
              }
            }
            if (isRecord(parsed.screenshots)) {
              for (const [key, value] of Object.entries(parsed.screenshots)) {
                if (!isRecord(value)) continue
                const capturedAt = finiteNumber(value.capturedAt) ?? 0
                const source = typeof value.source === 'string' ? value.source : undefined
                this.screenshots.set(key, buildScreenshot({ capturedAt, source }))
              }
            }
            if (isRecord(parsed.meta)) {
              for (const [key, value] of Object.entries(parsed.meta)) {
                if (typeof value === 'string') this.meta.set(key, value)
              }
            }
          }
        } catch (e) {
          // Preserve the damaged snapshot rather than silently losing it forever.
          try {
            const backup = this.snapshotPath.replace(/\.json$/, `.corrupt-${Date.now()}.json`)
            fs.copyFileSync(this.snapshotPath, backup)
          } catch {
            /* ignore */
          }
          log.warn('rewind-meta.wal.json was not valid JSON; kept a corrupt backup:', e)
        }
      }
      this.replayLog()
    } catch (e) {
      log.warn('Failed to load WAL JSON metadata store:', e)
    }
  }

  private replayLog(): void {
    if (!fs.existsSync(this.logPath)) return
    let applied = 0
    try {
      const text = fs.readFileSync(this.logPath, 'utf8')
      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed: unknown = JSON.parse(trimmed)
          if (!isRecord(parsed)) continue
          this.applyOp(parsed)
          applied++
        } catch {
          // A partial trailing line is expected after a crash mid-append.
        }
      }
    } catch (e) {
      log.warn('Failed to replay WAL JSON metadata log:', e)
    }
    this.logOps = applied
    if (applied > 0) this.compact()
  }

  private applyOp(op: Record<string, unknown>): void {
    const kind = op.op
    const key = op.key
    if (typeof key !== 'string') return
    if (kind === 'clip.set' && isRecord(op.value)) {
      this.clips.set(key, buildClip(op.value as Partial<RichClipMeta>))
    } else if (kind === 'clip.del') {
      this.clips.delete(key)
    } else if (kind === 'shot.set' && isRecord(op.value)) {
      const capturedAt = finiteNumber(op.value.capturedAt) ?? 0
      const source = typeof op.value.source === 'string' ? op.value.source : undefined
      this.screenshots.set(key, buildScreenshot({ capturedAt, source }))
    } else if (kind === 'shot.del') {
      this.screenshots.delete(key)
    } else if (kind === 'meta.set' && typeof op.value === 'string') {
      this.meta.set(key, op.value)
    }
  }

  private appendOp(op: WalOp): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      fs.appendFileSync(this.logPath, `${JSON.stringify(op)}\n`, 'utf8')
      this.logOps++
      if (this.logOps >= WAL_COMPACT_THRESHOLD) this.compact()
    } catch (e) {
      log.warn('Failed to append to WAL JSON metadata log:', e)
    }
  }

  private compact(): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      const snapshot = {
        version: 1,
        clips: Object.fromEntries(this.clips),
        screenshots: Object.fromEntries(this.screenshots),
        meta: Object.fromEntries(this.meta),
      }
      const tmp = `${this.snapshotPath}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf8')
      try {
        fs.renameSync(tmp, this.snapshotPath)
      } catch {
        try {
          fs.rmSync(this.snapshotPath, { force: true })
        } catch {
          /* ignore */
        }
        fs.renameSync(tmp, this.snapshotPath)
      }
      fs.writeFileSync(this.logPath, '', 'utf8')
      this.logOps = 0
    } catch (e) {
      log.warn('Failed to compact WAL JSON metadata store:', e)
    }
  }

  getClip(file: string): RichClipMeta | null {
    const current = this.clips.get(file)
    return current ? cloneClip(current) : null
  }

  setClip(file: string, patch: Partial<RichClipMeta>): RichClipMeta {
    const next = buildClip(patch, this.clips.get(file) ?? null)
    this.appendOp({ op: 'clip.set', key: file, value: next })
    this.clips.set(file, next)
    return cloneClip(next)
  }

  deleteClip(file: string): void {
    if (!this.clips.has(file)) return
    this.appendOp({ op: 'clip.del', key: file })
    this.clips.delete(file)
  }

  getAllClips(): Record<string, RichClipMeta> {
    const out: Record<string, RichClipMeta> = {}
    for (const [key, value] of this.clips) out[key] = cloneClip(value)
    return out
  }

  getScreenshot(file: string): ScreenshotRecord | null {
    const current = this.screenshots.get(file)
    return current ? cloneScreenshot(current) : null
  }

  setScreenshot(file: string, patch: { capturedAt: number; source?: string }): void {
    const next = buildScreenshot(patch, this.screenshots.get(file) ?? null)
    this.appendOp({ op: 'shot.set', key: file, value: next })
    this.screenshots.set(file, next)
  }

  deleteScreenshot(file: string): void {
    if (!this.screenshots.has(file)) return
    this.appendOp({ op: 'shot.del', key: file })
    this.screenshots.delete(file)
  }

  getAllScreenshots(): Record<string, ScreenshotRecord> {
    const out: Record<string, ScreenshotRecord> = {}
    for (const [key, value] of this.screenshots) out[key] = cloneScreenshot(value)
    return out
  }

  hasMeta(key: string): boolean {
    return this.meta.has(key)
  }

  setMeta(key: string, value: string): void {
    this.appendOp({ op: 'meta.set', key, value })
    this.meta.set(key, value)
  }

  flush(): void {
    this.compact()
  }

  close(): void {
    this.compact()
  }
}

// ---------------------------------------------------------------------------
// Legacy JSON migration + singleton lifecycle
// ---------------------------------------------------------------------------

function userDataDir(): string {
  try {
    return app.getPath('userData')
  } catch {
    return process.cwd()
  }
}

function readJsonFile(file: string): unknown {
  if (!fs.existsSync(file)) return null
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    log.warn(`Could not parse ${path.basename(file)} during metadata migration:`, e)
    return null
  }
}

function extractLegacyMap(parsed: unknown, wrapperKey: string): Record<string, unknown> {
  if (!isRecord(parsed)) return {}
  if (Object.prototype.hasOwnProperty.call(parsed, wrapperKey)) {
    const inner = parsed[wrapperKey]
    return isRecord(inner) ? inner : {}
  }
  return parsed
}

function migrateLegacyJson(backend: StorageBackend, dir: string): void {
  try {
    if (backend.hasMeta('json_migrated_at')) return

    const legacyClips = extractLegacyMap(readJsonFile(path.join(dir, 'clip-meta.json')), 'clips')
    if (Object.keys(legacyClips).length > 0 && Object.keys(backend.getAllClips()).length === 0) {
      for (const [file, raw] of Object.entries(legacyClips)) {
        if (!isRecord(raw)) continue
        backend.setClip(file, raw as Partial<RichClipMeta>)
      }
      log.info(`Migrated ${Object.keys(legacyClips).length} clip metadata record(s) into the metadata store`)
    }

    const legacyShots = extractLegacyMap(readJsonFile(path.join(dir, 'screenshot-meta.json')), 'screenshots')
    if (Object.keys(legacyShots).length > 0 && Object.keys(backend.getAllScreenshots()).length === 0) {
      for (const [file, raw] of Object.entries(legacyShots)) {
        if (!isRecord(raw)) continue
        const capturedAt = finiteNumber(raw.capturedAt) ?? Date.now()
        const source = typeof raw.source === 'string' ? raw.source : undefined
        backend.setScreenshot(file, { capturedAt, source })
      }
      log.info(`Migrated ${Object.keys(legacyShots).length} screenshot metadata record(s) into the metadata store`)
    }

    backend.setMeta('json_migrated_at', String(Date.now()))
  } catch (e) {
    log.warn('Legacy metadata migration failed:', e)
  }
}

let backend: StorageBackend | null = null

function ensureBackend(): StorageBackend {
  if (backend) return backend

  const dir = userDataDir()
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch {
    /* best effort */
  }

  let created: StorageBackend | null = null
  try {
    created = createSqliteBackend(path.join(dir, 'rewind-meta.db'))
  } catch (e) {
    log.warn('SQLite metadata store could not be opened; falling back to WAL JSON:', e)
  }
  if (!created) {
    log.warn('SQLite driver not available; using WAL JSON metadata store')
    created = new WalJsonBackend(dir)
  }

  migrateLegacyJson(created, dir)
  try {
    created.flush()
  } catch (e) {
    log.warn('Could not flush metadata store after initialisation:', e)
  }

  backend = created
  return created
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function dbGetClipMeta(file: string): RichClipMeta | null {
  return ensureBackend().getClip(file)
}

export function dbSetClipMeta(file: string, patch: Partial<RichClipMeta>): RichClipMeta {
  return ensureBackend().setClip(file, patch)
}

export function dbDeleteClipMeta(file: string): void {
  ensureBackend().deleteClip(file)
}

export function dbGetAllClipMeta(): Record<string, RichClipMeta> {
  return ensureBackend().getAllClips()
}

export function dbGetScreenshotMeta(file: string): { capturedAt: number; source?: string } | null {
  return ensureBackend().getScreenshot(file)
}

export function dbSetScreenshotMeta(file: string, patch: { capturedAt: number; source?: string }): void {
  ensureBackend().setScreenshot(file, patch)
}

export function dbDeleteScreenshotMeta(file: string): void {
  ensureBackend().deleteScreenshot(file)
}

export function dbGetAllScreenshotMeta(): Record<string, { capturedAt: number; source?: string }> {
  return ensureBackend().getAllScreenshots()
}

export function dbGetBackendName(): 'sqlite-wal' | 'wal-json' {
  return ensureBackend().kind
}

export function dbClose(): void {
  const current = backend
  backend = null
  if (!current) return
  try {
    current.flush()
  } catch (e) {
    log.warn('Failed to flush metadata store while closing:', e)
  }
  try {
    current.close()
  } catch (e) {
    log.warn('Failed to close metadata store:', e)
  }
}
