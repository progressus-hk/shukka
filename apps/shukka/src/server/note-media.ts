import { randomBytes } from 'node:crypto'
import type { App } from '@shukka/store'
import { ShukkaError } from '~/lib/errors.ts'
import {
  NOTE_MEDIA_FILENAME_PATTERN,
  resolveNoteMediaSpec,
  type NoteMediaInfo,
} from '~/lib/note-media.ts'
import { headObject, notesMediaKey, presignGet, putObject, settingsFromApp } from '~/lib/storage.ts'
import { getAppBySlug } from './apps.ts'

export type UploadNoteMediaInput = {
  filename: string
  contentType: string
  bytes: Uint8Array
}

/**
 * Uploads an image or video for release notes into the app's configured S3
 * bucket under `{prefix}/.notes-media/{id}.{ext}` and returns a public Shukka
 * URL that 302-redirects to presigned S3 GET (ADR: changelog-media).
 */
export async function uploadNoteMedia(
  app: App,
  input: UploadNoteMediaInput,
  origin: string,
): Promise<NoteMediaInfo> {
  if (!app.releaseLogEnabled) {
    throw new ShukkaError('invalid_request', 'Release log is not enabled for this app')
  }

  const spec = resolveNoteMediaSpec(input.filename, input.contentType)
  if (!spec) {
    throw new ShukkaError(
      'invalid_request',
      'Unsupported media type; allowed formats are PNG, JPEG, GIF, WebP, AVIF, MP4, WebM, MOV, M4V, and OGG',
    )
  }

  const size = input.bytes.byteLength
  if (size === 0) {
    throw new ShukkaError('invalid_request', 'Uploaded file must not be empty')
  }
  if (size > spec.maxBytes) {
    const limitMb = Math.round(spec.maxBytes / (1024 * 1024))
    throw new ShukkaError('invalid_request', `${spec.kind === 'video' ? 'Video' : 'Image'} exceeds ${limitMb} MiB limit`)
  }

  const filename = `${randomBytes(12).toString('hex')}.${spec.ext}`
  const s3 = settingsFromApp(app)
  await putObject(s3, notesMediaKey(s3, filename), input.bytes, spec.contentType)

  return {
    filename,
    kind: spec.kind,
    contentType: spec.contentType,
    size,
    url: `${origin.replace(/\/+$/, '')}/api/v1/apps/${encodeURIComponent(app.slug)}/notes-media/${encodeURIComponent(filename)}`,
  }
}

/**
 * Public, unauthenticated presigned GET for a changelog media file — same
 * trust model as public release notes and the update feed.
 */
export async function presignNoteMedia(appSlug: string, filename: string): Promise<string> {
  if (!NOTE_MEDIA_FILENAME_PATTERN.test(filename)) {
    throw new ShukkaError('not_found', 'Media not found')
  }
  const app = await getAppBySlug(appSlug)
  if (!app.releaseLogEnabled) {
    throw new ShukkaError('not_found', 'Media not found')
  }
  const s3 = settingsFromApp(app)
  const key = notesMediaKey(s3, filename)
  const head = await headObject(s3, key)
  if (!head) {
    throw new ShukkaError('not_found', 'Media not found')
  }
  return presignGet(s3, key)
}
