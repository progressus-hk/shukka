import type { App, FinalizeNote } from '@shukka/store'
import { randomToken } from '~/lib/crypto.ts'
import { ShukkaError } from '~/lib/errors.ts'
import { renderMarkdown } from '~/lib/markdown.ts'
import { clearObjectCache } from '~/lib/object-cache.ts'
import { canonicalLocale } from '~/lib/release-log.ts'
import { store } from '~/lib/store.ts'
import {
  deleteObjects,
  getObjectText,
  headObject,
  objectKey,
  presignGet,
  presignPut,
  settingsFromApp,
  type S3Settings,
} from '~/lib/storage.ts'
import type { ReleaseMetadata } from '~/lib/release-metadata.ts'
import { NOTE_MARKDOWN_MAX_CHARS } from './api-schemas.ts'
import { createChannel, getChannel, getVersion } from './channels.ts'
import { adapterFor } from './updaters/index.ts'

const PENDING_TTL_SECONDS = 60 * 60
/** Real electron-builder/Tauri metadata is a few KB; this cap only exists to bound memory. */
const MAX_METADATA_BYTES = 1024 * 1024
const nowSeconds = () => Math.floor(Date.now() / 1000)

export type PendingFile = { filename: string; s3Key: string; size: number }

export type InitInput = {
  channel: string
  version: string
  files: { filename: string; size?: number }[]
  /** Create the channel if it does not exist yet; off by default so typos fail loudly. */
  createChannel?: boolean
}

export type InitResult = {
  uploadId: string
  expiresAt: number
  files: { filename: string; key: string; uploadUrl: string }[]
}

function assertFilename(filename: string): void {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.startsWith('.')) {
    throw new ShukkaError('invalid_request', `Invalid artifact filename: "${filename}"`)
  }
}

/** Versions become a path segment, so they may not contain separators or dot segments. */
const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/

function assertVersion(version: string): void {
  if (!VERSION_PATTERN.test(version) || version.includes('..')) {
    throw new ShukkaError('invalid_request', `Invalid version string: "${version}"`)
  }
}

function prepareFinalizeNotes(app: App, raw?: Record<string, string>): FinalizeNote[] | undefined {
  if (!raw) return undefined
  const entries = Object.entries(raw)
  if (entries.length === 0) return undefined
  if (!app.releaseLogEnabled) {
    throw new ShukkaError('invalid_request', 'Release log is not enabled for this app')
  }
  const seen = new Set<string>()
  const notes: FinalizeNote[] = []
  for (const [rawLocale, markdown] of entries) {
    const locale = canonicalLocale(rawLocale)
    if (seen.has(locale)) {
      throw new ShukkaError('invalid_request', `Duplicate release note locale: "${locale}"`)
    }
    seen.add(locale)
    if (!markdown.trim()) {
      throw new ShukkaError('invalid_request', 'Note markdown must not be empty')
    }
    if (markdown.length > NOTE_MARKDOWN_MAX_CHARS) {
      throw new ShukkaError('invalid_request', 'Note markdown exceeds the maximum length')
    }
    const { html, text } = renderMarkdown(markdown)
    notes.push({ locale, markdown, html, text })
  }
  return notes
}

/**
 * Purges this app's expired pending uploads and best-effort deletes the
 * objects they may have written. Scoped to one app because S3 deletion
 * needs the app's credentials; other apps clean up on their own next call.
 */
async function purgeExpiredUploads(app: App, s3: S3Settings): Promise<void> {
  const expired = await store.listExpiredPending(app.id, nowSeconds())
  if (expired.length === 0) return
  const keys = expired.flatMap((row) => row.files.map((file) => file.s3Key))
  try {
    await deleteObjects(s3, keys)
  } catch (error) {
    console.error('Expired-upload cleanup failed; objects may be orphaned:', error)
    return
  }
  await store.deletePendingUploads(expired.map((row) => row.id))
}

export async function initUpload(app: App, input: InitInput): Promise<InitResult> {
  assertVersion(input.version)
  if (input.files.length === 0) throw new ShukkaError('invalid_request', 'At least one file is required')
  const requestedNames = new Set<string>()
  for (const file of input.files) {
    assertFilename(file.filename)
    if (requestedNames.has(file.filename)) {
      throw new ShukkaError('invalid_request', `Duplicate artifact filename: "${file.filename}"`)
    }
    requestedNames.add(file.filename)
  }

  let channel
  try {
    channel = await getChannel(app.id, input.channel)
  } catch (error) {
    if (!input.createChannel) throw error
    channel = await createChannel(app.id, input.channel)
  }

  const s3 = settingsFromApp(app)
  await purgeExpiredUploads(app, s3)

  const existing = await store.getVersion(channel.id, input.version)
  if (existing && existing.releasedAt !== null) {
    throw new ShukkaError('conflict', `Version ${input.version} already exists on channel ${channel.name}`)
  }

  const adapter = adapterFor(app.updaterKind)
  if (!existing && !adapter.hasRequiredMetadata(input.files.map((file) => file.filename))) {
    throw new ShukkaError('invalid_request', adapter.missingMetadataMessage)
  }

  if (existing) {
    const existingArtifacts = await store.listArtifacts(existing.id)
    const existingNames = new Set(existingArtifacts.map((entry) => entry.filename))
    const collision = input.files.find((file) => existingNames.has(file.filename))
    if (collision) {
      throw new ShukkaError(
        'conflict',
        `Artifact "${collision.filename}" already exists on draft version ${input.version}`,
      )
    }
  }

  const activePending = await store.listPendingByChannelVersion(channel.id, input.version)
  const pendingNames = new Set(activePending.flatMap((row) => row.files.map((file) => file.filename)))
  const pendingCollision = input.files.find((file) => pendingNames.has(file.filename))
  if (pendingCollision) {
    throw new ShukkaError(
      'conflict',
      `Version ${input.version} already has a pending upload for "${pendingCollision.filename}"`,
    )
  }

  const pendingFiles: PendingFile[] = input.files.map((file) => ({
    filename: file.filename,
    s3Key: objectKey(s3, channel.name, input.version, file.filename),
    size: file.size ?? 0,
  }))

  const uploadId = randomToken(16)
  const expiresAt = nowSeconds() + PENDING_TTL_SECONDS

  const inserted = await store.insertPending({
    id: uploadId,
    appId: app.id,
    channelId: channel.id,
    version: input.version,
    files: pendingFiles,
    expiresAt,
  })
  if (!inserted.ok) {
    throw new ShukkaError('conflict', `Version ${input.version} already has a pending upload`)
  }

  const files = await Promise.all(
    pendingFiles.map(async (file) => ({
      filename: file.filename,
      key: file.s3Key,
      uploadUrl: await presignPut(s3, file.s3Key),
    })),
  )

  return { uploadId, expiresAt, files }
}

export type FinalizeResult = {
  versionId: number
  version: string
  channel: string
  artifacts: { filename: string; size: number; kind: 'metadata' | 'artifact' }[]
}

export async function finalizeUpload(
  app: App,
  uploadId: string,
  options: { release?: boolean; metadata?: ReleaseMetadata; notes?: Record<string, string> } = {},
): Promise<FinalizeResult> {
  const preparedNotes = prepareFinalizeNotes(app, options.notes)

  const pending = await store.getPendingById(uploadId)
  if (!pending) throw new ShukkaError('not_found', 'Upload not found or already finalized')
  if (pending.appId !== app.id) throw new ShukkaError('forbidden', 'Upload belongs to another app')
  if (pending.expiresAt < nowSeconds()) {
    await purgeExpiredUploads(app, settingsFromApp(app))
    throw new ShukkaError('conflict', 'Upload expired; start a new upload')
  }

  const channel = await store.getChannelById(pending.channelId)
  if (!channel) throw new ShukkaError('not_found', 'Channel was deleted during upload')

  const existing = await store.getVersion(channel.id, pending.version)
  if (existing && existing.releasedAt !== null) {
    throw new ShukkaError('conflict', 'Version already exists')
  }
  const existingArtifacts = existing ? await store.listArtifacts(existing.id) : []

  const s3 = settingsFromApp(app)
  const files = pending.files
  const adapter = adapterFor(app.updaterKind)

  // Every declared object must exist before the version becomes visible.
  const verified = await Promise.all(
    files.map(async (file) => {
      const head = await headObject(s3, file.s3Key)
      if (!head) throw new ShukkaError('conflict', `Artifact was not uploaded: ${file.filename}`)
      if (file.size > 0 && head.size !== file.size) {
        throw new ShukkaError('conflict', `Size mismatch for ${file.filename}: expected ${file.size}, got ${head.size}`)
      }
      return {
        ...file,
        size: head.size,
        kind: adapter.isMetadataFile(file.filename) ? ('metadata' as const) : ('artifact' as const),
      }
    }),
  )

  // Metadata that declares a version must agree with the upload, and may only
  // reference files present on this version (already on the draft or uploaded now).
  const available = new Set([
    ...existingArtifacts.map((entry) => entry.filename),
    ...verified.map((file) => file.filename),
  ])
  for (const file of verified.filter((entry) => entry.kind === 'metadata')) {
    if (file.size > MAX_METADATA_BYTES) {
      throw new ShukkaError('metadata_error', `${file.filename} exceeds the metadata size limit`)
    }
    const metadata = adapter.parseMetadata(file.filename, await getObjectText(s3, file.s3Key))
    if (metadata.version && metadata.version !== pending.version) {
      throw new ShukkaError(
        'metadata_error',
        `${file.filename} declares version ${metadata.version} but the upload declares ${pending.version}`,
      )
    }
    const missing = metadata.referenced.filter((name) => !available.has(name))
    if (missing.length > 0) {
      throw new ShukkaError('metadata_error', `${file.filename} references files that were not uploaded`, missing)
    }
  }

  const release = options.release === true
  const saved = await store.finalize({
    uploadId,
    appId: app.id,
    channelId: channel.id,
    version: pending.version,
    metadata: options.metadata,
    notes: preparedNotes,
    artifacts: verified.map((file) => ({
      filename: file.filename,
      s3Key: file.s3Key,
      size: file.size,
      kind: file.kind,
    })),
    release,
    now: nowSeconds(),
  })
  if (!saved.ok) {
    const latest = await store.getVersion(channel.id, pending.version)
    if (latest && latest.releasedAt !== null) {
      throw new ShukkaError('conflict', 'Version already exists')
    }
    throw new ShukkaError('conflict', 'Artifact filename already exists on draft version')
  }

  const allArtifacts = await store.listArtifacts(saved.value.id)
  return {
    versionId: saved.value.id,
    version: saved.value.version,
    channel: channel.name,
    artifacts: allArtifacts.map((file) => ({ filename: file.filename, size: file.size, kind: file.kind })),
  }
}

/** Presigned GET for one file on a version (draft or released). Does not record a hit. */
export async function presignVersionArtifact(
  app: App,
  channelName: string,
  versionName: string,
  filename: string,
): Promise<string> {
  assertFilename(filename)
  const version = await getVersion(app.id, channelName, versionName)
  const artifact = (await listArtifacts(version.id)).find((entry) => entry.filename === filename)
  if (!artifact) throw new ShukkaError('not_found', `${filename} not found on version ${versionName}`)
  return presignGet(settingsFromApp(app), artifact.s3Key)
}

export async function listArtifacts(versionId: number) {
  return store.listArtifacts(versionId)
}

export async function listArtifactsForVersions(versionIds: number[]) {
  return store.listArtifactsForVersions(versionIds)
}

export async function deleteVersionByName(app: App, channelName: string, version: string): Promise<void> {
  await deleteVersion(app, (await getVersion(app.id, channelName, version)).id)
}

/** Removes a version, its stored objects, and repoints the channel if it was current. */
export async function deleteVersion(app: App, versionId: number): Promise<void> {
  const version = await store.getVersionForApp(app.id, versionId)
  if (!version) throw new ShukkaError('not_found', 'Version not found')

  const keys = await store.listArtifactS3KeysForVersion(versionId)
  await deleteObjects(settingsFromApp(app), keys)
  await store.deleteVersion(versionId)
  clearObjectCache()
}
