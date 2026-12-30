# PRD: Changelog images and videos

## Problem and outcome

Release notes (changelogs) often include screenshots, GIFs, and short feature demo videos. Previously:

1. Markdown image links pointing to video files (`.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`, `.ogg`) rendered as `<img>` tags instead of playable `<video>` elements, and raw `<video>` HTML was stripped.
2. The panel release notes editor omitted Milkdown's image block and provided no way to upload images or videos to the app's S3 bucket or preview rendered media.

With this feature:

1. Authors can embed external or Shukka-hosted **images** and **videos** in release notes using standard Markdown media syntax (`![caption](url)`), and Shukka renders sanitized `<img>` and `<video controls playsinline preload="metadata">` HTML at write time.
2. Authors (panel session or bound app API key) can upload images and videos directly to the app's configured S3 bucket via `POST /api/v1/apps/{appSlug}/notes-media`, receiving a permanent public Shukka URL (`GET /api/v1/apps/{appSlug}/notes-media/{filename}`) that 302-redirects to a presigned S3 GET URL.
3. The panel release notes editor supports inline image insertion/upload (via Milkdown `image-block`), an **Upload media** button for images and videos, clean video placeholders in Write mode, and a **Write / Preview** toggle showing the exact rendered HTML including playable videos.

## Users and flows

### Authoring in the panel

1. Open a version's release notes page (`/apps/{appSlug}/notes/{version}?channel=...`).
2. Insert an image via Milkdown's image block (paste, drag-and-drop, file picker, or URL) or click **Upload media** to upload an image (PNG, JPEG, GIF, WebP, AVIF; up to 15 MiB) or video (MP4, WebM, MOV, M4V, OGV/OGG; up to 50 MiB).
3. Shukka stores the file under the app's S3 prefix and returns an absolute URL (`/api/v1/apps/{appSlug}/notes-media/{filename}`), inserting `![caption](url)` into the Markdown draft.
4. Switch to **Preview** to inspect the exact sanitized output (including playable `<video>` controls) before clicking **Save note**.

### CI / API authoring

1. Optionally upload media with `POST /api/v1/apps/{appSlug}/notes-media` (`multipart/form-data` with `file`, authenticated with app API key) to get `{ media: { filename, kind, contentType, size, url } }`.
2. Reference that `url` (or any external `https://` image/video URL) in Markdown via `![caption](url)` in `PUT .../notes/{locale}` or `POST /api/v1/upload/finalize`.

### Consumers reading public notes

1. Call `GET /api/v1/apps/{appSlug}/channels/{channel}/notes` as before.
2. `html` contains sanitized `<img>` for images and sanitized `<video controls playsinline preload="metadata">` for video URLs; `text` retains alt/caption text.
3. Requests to `GET /api/v1/apps/{appSlug}/notes-media/{filename}` 302-redirect directly to presigned S3 GET URLs (supporting browser Range requests for video seeking without exposing S3 credentials or making the bucket public).

## Non-goals

- Video transcoding, thumbnail generation, or a general-purpose media library / gallery browser.
- Allowing raw HTML (`<script>`, `<iframe`, raw `<video onerror=...>`, or `.svg` uploads) in release notes.
- Deleting unreferenced media objects automatically when a note is edited (media may be reused across locales or versions).

## Contracts and constraints

- Allowed upload types: raster images (`png`, `jpg`/`jpeg`, `gif`, `webp`, `avif`, max 15 MiB) and videos (`mp4`, `webm`, `mov`, `m4v`, `ogv`/`ogg`, max 50 MiB). SVG and all other types are rejected with `400 invalid_request`.
- Uploading requires session or bound app API key and `app.releaseLogEnabled === true`.
- Serving `GET /api/v1/apps/{appSlug}/notes-media/{filename}` is public (same trust model as public notes and feed), requires `app.releaseLogEnabled === true`, validates the generated filename format (`^[a-f0-9]{24}\.(png|jpe?g|gif|webp|avif|mp4|webm|mov|m4v|ogv|ogg)$`), and returns 404 when missing or disabled.
- Only `http:` / `https:` (and relative) URLs are permitted on `<img>` and `<video>` `src`; `javascript:` and `data:` URLs are stripped by sanitization.

## Acceptance criteria

- `![alt](https://example.com/a.png)` renders a sanitized `<img>`; `![Demo](https://example.com/clip.mp4)` (and `.webm`, `.mov`, `.m4v`, `.ogv`, `.ogg`, including query strings) renders a sanitized `<video controls playsinline preload="metadata">` with `aria-label`.
- Unsafe URLs (`javascript:alert(1).mp4`, `data:video/mp4;base64,...`) and raw HTML (`<script>`, `<video onerror=...>`) remain stripped.
- `POST /api/v1/apps/{appSlug}/notes-media` uploads allowed image/video files to S3 with exact `Content-Type`, rejects disallowed types/SVG/empty/oversized files or disabled release log with `400`, enforces app-key boundaries (`401`/`403`), and returns `201` with `{ media }`.
- `GET /api/v1/apps/{appSlug}/notes-media/{filename}` returns `302` to presigned S3 GET without auth when present and enabled, and `404` for invalid filenames, missing objects, or disabled release log.
- Panel notes editor supports image/video upload and live Write/Preview switching without breaking Worker SSR tree-shaking.
