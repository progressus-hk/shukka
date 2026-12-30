import './setup-db.ts'
import { resetStore } from './store-reset.ts'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const stored = new Map<string, { bytes: Uint8Array; contentType: string }>()

vi.mock('~/lib/storage.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/storage.ts')>()
  return {
    ...actual,
    verifyWritable: vi.fn(async () => undefined),
    putObject: vi.fn(async (_s3: unknown, key: string, bytes: Uint8Array, contentType: string) => {
      stored.set(key, { bytes: new Uint8Array(bytes), contentType })
    }),
    headObject: vi.fn(async (_s3: unknown, key: string) =>
      stored.has(key) ? { size: stored.get(key)!.bytes.byteLength } : null,
    ),
    presignGet: vi.fn(async (_s3: unknown, key: string) => `https://storage.test/${key}?sig=1`),
  }
})

const { store } = await import('~/lib/store.ts')
const auth = await import('~/lib/auth.ts')
const { renderMarkdown } = await import('~/lib/markdown.ts')
const { isVideoUrl, MAX_NOTE_IMAGE_BYTES, NOTE_MEDIA_FILENAME_PATTERN, resolveNoteMediaSpec } =
  await import('~/lib/note-media.ts')
const { createApp } = await import('~/server/apps.ts')
const { updateNotesConfig } = await import('~/server/release-notes.ts')
const uploadRoute = await import('~/routes/api/v1/apps.$appSlug.notes-media.ts')
const serveRoute = await import('~/routes/api/v1/apps.$appSlug.notes-media.$filename.ts')

type ServerRoute = {
  options: {
    server?: {
      handlers?: Record<string, (ctx: { request: Request; params: Record<string, string | undefined> }) => Promise<Response>>
    }
  }
}

function routeHandler(route: unknown, method: string) {
  const handler = (route as ServerRoute).options.server?.handlers?.[method]
  if (!handler) throw new Error(`Route has no ${method} handler`)
  return handler
}

function makeApp(slug: string) {
  return createApp({
    name: slug,
    slug,
    s3Endpoint: null,
    s3Region: 'us-east-1',
    s3Bucket: 'releases',
    s3Prefix: slug,
    s3AccessKeyId: 'key',
    s3SecretAccessKey: 'secret',
    s3ForcePathStyle: false,
  })
}

async function keyFor(appId: number) {
  const { plaintext, hash, hint } = auth.generateApiKey()
  await store.insertApiKey({ appId, name: 'ci', hash, hint })
  return plaintext
}

describe('changelog markdown image and video rendering', () => {
  it('renders images as sanitized <img> and video URLs as sanitized playable <video>', () => {
    const md = [
      '## Release highlights',
      '',
      '![Dashboard screenshot](https://cdn.example.com/shot.png "New layout")',
      '',
      '![Walkthrough demo](https://cdn.example.com/demo.mp4?v=1 "Demo title")',
      '',
      '![WebM clip](/api/v1/apps/acme/notes-media/0123456789abcdef01234567.webm)',
    ].join('\n')

    const { html, text } = renderMarkdown(md)
    expect(html).toContain('<img src="https://cdn.example.com/shot.png" alt="Dashboard screenshot" title="New layout">')
    expect(html).toContain(
      '<video src="https://cdn.example.com/demo.mp4?v=1" controls playsinline preload="metadata" aria-label="Walkthrough demo" title="Demo title"></video>',
    )
    expect(html).toContain(
      '<video src="/api/v1/apps/acme/notes-media/0123456789abcdef01234567.webm" controls playsinline preload="metadata" aria-label="WebM clip"></video>',
    )
    expect(text).toContain('Dashboard screenshot')
    expect(text).toContain('Walkthrough demo')
  })

  it('recognizes all supported video extensions and rejects unsafe schemes', () => {
    for (const ext of ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'ogg', 'MP4']) {
      expect(isVideoUrl(`https://cdn.example.com/video.${ext}`)).toBe(true)
      expect(isVideoUrl(`/api/v1/apps/acme/notes-media/clip.${ext}#t=5`)).toBe(true)
    }
    expect(isVideoUrl('https://cdn.example.com/shot.png')).toBe(false)
    expect(isVideoUrl('javascript:alert(1).mp4')).toBe(false)
    expect(isVideoUrl('data:video/mp4;base64,AA==')).toBe(false)

    const malicious = [
      '![bad](javascript:alert(1).mp4)',
      '![bad2](data:video/mp4;base64,AA==)',
      '<video src="https://cdn.example.com/x.mp4" onerror="alert(1)"></video>',
      '<script>alert(1)</script>',
    ].join('\n\n')
    const { html } = renderMarkdown(malicious)
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('data:video')
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<video')
  })

  it('validates media specs and blocks SVG and mismatched MIME types', () => {
    expect(resolveNoteMediaSpec('shot.png', 'image/png')).toMatchObject({ kind: 'image', ext: 'png' })
    expect(resolveNoteMediaSpec('clip.mov', 'video/quicktime')).toMatchObject({ kind: 'video', ext: 'mov' })
    expect(resolveNoteMediaSpec('clip.mp4', 'application/octet-stream')).toMatchObject({ kind: 'video', ext: 'mp4' })
    expect(resolveNoteMediaSpec('icon.svg', 'image/svg+xml')).toBeNull()
    expect(resolveNoteMediaSpec('page.html', 'text/html')).toBeNull()
    expect(resolveNoteMediaSpec('fake.mp4', 'image/png')).toBeNull()
  })
})

describe('notes-media HTTP routes', () => {
  let cookie: string
  let apiKey: string
  let appId: number

  beforeEach(async () => {
    await resetStore()
    stored.clear()
    cookie = `${auth.SESSION_COOKIE}=${await auth.initializeAdmin('correct horse battery')}`
    const app = await makeApp('acme')
    appId = app.id
    apiKey = await keyFor(app.id)
    await updateNotesConfig(app.id, { enabled: true, locales: ['en-US'], fallbackLocale: 'en-US' })
  })

  afterAll(async () => {
    await resetStore()
  })

  function uploadFile(file: File, headers: Record<string, string>) {
    const form = new FormData()
    form.append('file', file, file.name)
    return routeHandler(uploadRoute.Route, 'POST')({
      request: new Request('http://updates.test/api/v1/apps/acme/notes-media', {
        method: 'POST',
        headers,
        body: form,
      }),
      params: { appSlug: 'acme' },
    })
  }

  it('uploads images and videos with session or app key and serves them publicly via 302', async () => {
    const pngRes = await uploadFile(new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' }), {
      cookie,
      'x-forwarded-proto': 'https',
    })
    expect(pngRes.status).toBe(201)
    const pngBody = (await pngRes.json()) as {
      media: { filename: string; kind: string; contentType: string; size: number; url: string }
    }
    expect(pngBody.media.kind).toBe('image')
    expect(pngBody.media.contentType).toBe('image/png')
    expect(pngBody.media.size).toBe(4)
    expect(pngBody.media.filename).toMatch(NOTE_MEDIA_FILENAME_PATTERN)
    expect(pngBody.media.url).toBe(`https://updates.test/api/v1/apps/acme/notes-media/${pngBody.media.filename}`)
    expect(stored.get(`acme/.notes-media/${pngBody.media.filename}`)?.contentType).toBe('image/png')

    const mp4Res = await uploadFile(new File([new Uint8Array([0, 0, 0, 24])], 'demo.mp4', { type: 'video/mp4' }), {
      authorization: `Bearer ${apiKey}`,
    })
    expect(mp4Res.status).toBe(201)
    const mp4Body = (await mp4Res.json()) as { media: { filename: string; kind: string; url: string } }
    expect(mp4Body.media.kind).toBe('video')

    // Public unauthenticated GET 302-redirects to presigned S3 GET.
    const serveRes = await routeHandler(serveRoute.Route, 'GET')({
      request: new Request(mp4Body.media.url),
      params: { appSlug: 'acme', filename: mp4Body.media.filename },
    })
    expect(serveRes.status).toBe(302)
    expect(serveRes.headers.get('cache-control')).toBe('no-store')
    expect(serveRes.headers.get('location')).toBe(`https://storage.test/acme/.notes-media/${mp4Body.media.filename}?sig=1`)
  })

  it('enforces auth boundaries, file validation, size caps, and release-log gating', async () => {
    const png = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' })
    expect((await uploadFile(png, {})).status).toBe(401)

    const otherKey = await keyFor((await makeApp('other')).id)
    expect((await uploadFile(png, { authorization: `Bearer ${otherKey}` })).status).toBe(403)

    // SVG and empty files rejected.
    expect(
      (await uploadFile(new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' }), { cookie })).status,
    ).toBe(400)
    expect((await uploadFile(new File([], 'empty.png', { type: 'image/png' }), { cookie })).status).toBe(400)

    // Oversized image (> 15 MiB) rejected.
    const bigPng = new File([new Uint8Array(MAX_NOTE_IMAGE_BYTES + 1)], 'huge.png', { type: 'image/png' })
    expect((await uploadFile(bigPng, { cookie })).status).toBe(400)

    // Missing or invalid filename on GET returns 404.
    const badName = await routeHandler(serveRoute.Route, 'GET')({
      request: new Request('https://updates.test/api/v1/apps/acme/notes-media/../secret.png'),
      params: { appSlug: 'acme', filename: '../secret.png' },
    })
    expect(badName.status).toBe(404)

    const missing = await routeHandler(serveRoute.Route, 'GET')({
      request: new Request('https://updates.test/api/v1/apps/acme/notes-media/0123456789abcdef01234567.png'),
      params: { appSlug: 'acme', filename: '0123456789abcdef01234567.png' },
    })
    expect(missing.status).toBe(404)

    // Upload a valid file, then disable release log: both upload and public GET stop working.
    const okRes = await uploadFile(png, { cookie })
    const { media } = (await okRes.json()) as { media: { filename: string } }
    await updateNotesConfig(appId, { enabled: false, locales: [], fallbackLocale: 'en-US' })

    expect((await uploadFile(png, { cookie })).status).toBe(400)
    const disabledServe = await routeHandler(serveRoute.Route, 'GET')({
      request: new Request(`https://updates.test/api/v1/apps/acme/notes-media/${media.filename}`),
      params: { appSlug: 'acme', filename: media.filename },
    })
    expect(disabledServe.status).toBe(404)
  })
})
