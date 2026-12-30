/**
 * Shared client/server allowlist and helpers for changelog (release note)
 * images and videos. Pure — no Node or DB imports so both browser editor and
 * server routes can import it.
 */

export type NoteMediaKind = 'image' | 'video'

export type NoteMediaInfo = {
  filename: string
  kind: NoteMediaKind
  contentType: string
  size: number
  url: string
}

export const MAX_NOTE_IMAGE_BYTES = 15 * 1024 * 1024
export const MAX_NOTE_VIDEO_BYTES = 50 * 1024 * 1024

type MediaSpec = {
  kind: NoteMediaKind
  ext: string
  contentType: string
  maxBytes: number
}

const BY_CONTENT_TYPE: Record<string, MediaSpec> = {
  'image/png': { kind: 'image', ext: 'png', contentType: 'image/png', maxBytes: MAX_NOTE_IMAGE_BYTES },
  'image/jpeg': { kind: 'image', ext: 'jpg', contentType: 'image/jpeg', maxBytes: MAX_NOTE_IMAGE_BYTES },
  'image/gif': { kind: 'image', ext: 'gif', contentType: 'image/gif', maxBytes: MAX_NOTE_IMAGE_BYTES },
  'image/webp': { kind: 'image', ext: 'webp', contentType: 'image/webp', maxBytes: MAX_NOTE_IMAGE_BYTES },
  'image/avif': { kind: 'image', ext: 'avif', contentType: 'image/avif', maxBytes: MAX_NOTE_IMAGE_BYTES },
  'video/mp4': { kind: 'video', ext: 'mp4', contentType: 'video/mp4', maxBytes: MAX_NOTE_VIDEO_BYTES },
  'video/webm': { kind: 'video', ext: 'webm', contentType: 'video/webm', maxBytes: MAX_NOTE_VIDEO_BYTES },
  'video/quicktime': { kind: 'video', ext: 'mov', contentType: 'video/quicktime', maxBytes: MAX_NOTE_VIDEO_BYTES },
  'video/x-m4v': { kind: 'video', ext: 'm4v', contentType: 'video/mp4', maxBytes: MAX_NOTE_VIDEO_BYTES },
  'video/ogg': { kind: 'video', ext: 'ogv', contentType: 'video/ogg', maxBytes: MAX_NOTE_VIDEO_BYTES },
}

const BY_EXTENSION: Record<string, MediaSpec> = {
  png: BY_CONTENT_TYPE['image/png']!,
  jpg: BY_CONTENT_TYPE['image/jpeg']!,
  jpeg: BY_CONTENT_TYPE['image/jpeg']!,
  gif: BY_CONTENT_TYPE['image/gif']!,
  webp: BY_CONTENT_TYPE['image/webp']!,
  avif: BY_CONTENT_TYPE['image/avif']!,
  mp4: BY_CONTENT_TYPE['video/mp4']!,
  webm: BY_CONTENT_TYPE['video/webm']!,
  mov: BY_CONTENT_TYPE['video/quicktime']!,
  m4v: BY_CONTENT_TYPE['video/x-m4v']!,
  ogv: BY_CONTENT_TYPE['video/ogg']!,
  ogg: BY_CONTENT_TYPE['video/ogg']!,
}

export const ACCEPT_NOTE_MEDIA =
  'image/png,image/jpeg,image/gif,image/webp,image/avif,video/mp4,video/webm,video/quicktime,video/ogg,.m4v,.ogv,.ogg'

export const NOTE_MEDIA_FILENAME_PATTERN =
  /^[a-f0-9]{24}\.(png|jpg|gif|webp|avif|mp4|webm|mov|m4v|ogv|ogg)$/

const VIDEO_EXT_PATTERN = /\.(mp4|webm|mov|m4v|ogv|ogg)$/i

/**
 * Resolves an uploaded file's media spec from MIME type and/or filename
 * extension. Explicitly rejects SVG, HTML, scripts, and mismatched kinds.
 */
export function resolveNoteMediaSpec(filename: string, rawContentType: string): MediaSpec | null {
  const mime = rawContentType.split(';')[0]?.trim().toLowerCase() ?? ''
  const extMatch = /\.([a-z0-9]+)$/i.exec(filename.trim())
  const ext = extMatch?.[1]?.toLowerCase() ?? ''

  const fromMime = mime && mime !== 'application/octet-stream' ? BY_CONTENT_TYPE[mime] : undefined
  const fromExt = ext ? BY_EXTENSION[ext] : undefined

  // Explicit non-generic MIME must be allowlisted (rejects image/svg+xml, text/html, etc.).
  if (mime && mime !== 'application/octet-stream' && !fromMime) return null
  if (fromMime && fromExt && fromMime.kind !== fromExt.kind) return null
  return fromMime ?? fromExt ?? null
}

/**
 * True when `url` is a safe relative or http(s) URL whose pathname ends in a
 * recognized browser-playable video extension.
 */
export function isVideoUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    // Scheme-less relative paths resolve against a dummy origin; explicit
    // non-http(s) schemes (javascript:, data:, blob:) are rejected.
    const parsed = new URL(trimmed, 'https://shukka.invalid')
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    return VIDEO_EXT_PATTERN.test(parsed.pathname)
  } catch {
    return false
  }
}

/** Strips extension for a clean default alt/caption when inserting an uploaded file. */
export function defaultMediaCaption(filename: string): string {
  const base = filename.split(/[/\\]/).pop()?.trim() ?? ''
  const stripped = base.replace(/\.[^.]+$/, '').replace(/[[\]]/g, '')
  return stripped || 'media'
}
