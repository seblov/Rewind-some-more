/**
 * Typed metadata read/write helpers backed by the SQLite WAL metadata store
 * (`metadata-db.ts`, with automatic migration from legacy JSON stores).
 */
import {
  dbDeleteClipMeta,
  dbDeleteScreenshotMeta,
  dbGetAllClipMeta,
  dbGetAllScreenshotMeta,
  dbGetClipMeta,
  dbGetScreenshotMeta,
  dbSetClipMeta,
  dbSetScreenshotMeta,
  type RichClipMeta,
} from './metadata-db.js'

export type { RichClipMeta }

/** Merges a patch into a clip's record, defaulting `recordedAt` to now. */
export function setClipMeta(file: string, patch: Partial<RichClipMeta>): void {
  dbSetClipMeta(file, patch)
}

export function getClipMeta(file: string): RichClipMeta | null {
  return dbGetClipMeta(file)
}

export function getAllClipMeta(): Record<string, RichClipMeta> {
  return dbGetAllClipMeta()
}

export function deleteClipMeta(file: string): void {
  dbDeleteClipMeta(file)
}

export function setScreenshotMeta(file: string, patch: { capturedAt: number; source?: string }): void {
  dbSetScreenshotMeta(file, patch)
}

export function getScreenshotMeta(file: string): { capturedAt: number; source?: string } | null {
  return dbGetScreenshotMeta(file)
}

export function getAllScreenshotMeta(): Record<string, { capturedAt: number; source?: string }> {
  return dbGetAllScreenshotMeta()
}

export function deleteScreenshotMeta(file: string): void {
  dbDeleteScreenshotMeta(file)
}
