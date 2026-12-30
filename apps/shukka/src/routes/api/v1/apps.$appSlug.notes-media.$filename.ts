import { createFileRoute } from '@tanstack/react-router'
import { ShukkaError, handle, safeDecodeURIComponent, textParam } from '~/lib/errors.ts'
import { presignNoteMedia } from '~/server/note-media.ts'

/**
 * Public, unauthenticated 302 redirect to a presigned S3 GET URL for changelog
 * images and videos. Same trust model as public notes and the update feed.
 */
export const Route = createFileRoute('/api/v1/apps/$appSlug/notes-media/$filename')({
  server: {
    handlers: {
      GET: handle(async ({ params }) => {
        const filename = safeDecodeURIComponent(textParam(params, 'filename'))
        if (filename === null) throw new ShukkaError('not_found', 'Media not found')
        const url = await presignNoteMedia(textParam(params, 'appSlug'), filename)
        return new Response(null, {
          status: 302,
          headers: { location: url, 'cache-control': 'no-store' },
        })
      }),
    },
  },
})
