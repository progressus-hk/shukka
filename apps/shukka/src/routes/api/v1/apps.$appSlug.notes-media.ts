import { createFileRoute } from '@tanstack/react-router'
import { requireAppActor } from '~/lib/auth.ts'
import { ShukkaError, handle, textParam } from '~/lib/errors.ts'
import { MAX_NOTE_VIDEO_BYTES } from '~/lib/note-media.ts'
import { uploadNoteMedia } from '~/server/note-media.ts'

function requestOrigin(request: Request): string {
  const url = new URL(request.url)
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  if (proto === 'https' || proto === 'http') url.protocol = `${proto}:`
  return url.origin
}

/**
 * Authenticated image/video upload for release notes (session or bound app key).
 * Accepts multipart/form-data with a `file` field.
 */
export const Route = createFileRoute('/api/v1/apps/$appSlug/notes-media')({
  server: {
    handlers: {
      POST: handle(async ({ request, params }) => {
        const { app } = await requireAppActor(request, textParam(params, 'appSlug'))

        const contentLength = Number(request.headers.get('content-length') ?? 0)
        // Small headroom for multipart boundaries/headers while failing fast on huge bodies.
        if (Number.isFinite(contentLength) && contentLength > MAX_NOTE_VIDEO_BYTES + 1024 * 1024) {
          throw new ShukkaError('invalid_request', 'Uploaded file exceeds the 50 MiB limit')
        }

        const form = await request.formData().catch(() => null)
        const entry = form?.get('file')
        if (!entry || typeof entry === 'string') {
          throw new ShukkaError('invalid_request', 'Multipart form field "file" is required')
        }

        const bytes = new Uint8Array(await entry.arrayBuffer())
        const media = await uploadNoteMedia(
          app,
          { filename: entry.name || '', contentType: entry.type || '', bytes },
          requestOrigin(request),
        )
        return Response.json({ media }, { status: 201 })
      }),
    },
  },
})
