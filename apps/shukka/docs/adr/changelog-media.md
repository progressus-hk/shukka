# ADR: Changelog images and videos — Markdown video promotion, server-relayed S3 upload, and 302 playback

## Status

Accepted

## Context

Shukka release notes are written as Markdown, rendered to sanitized HTML at write time (`src/lib/markdown.ts`), and edited in the panel with Milkdown Crepe. Users want screenshots and short demo videos in changelogs without running a separate media host or configuring browser CORS rules on their private S3/R2 buckets.

## Decision

1. **Markdown-native video rendering (no `rehype-raw`)**:
   - Keep `remark-rehype` without `allowDangerousHtml` so raw HTML in Markdown continues to be stripped.
   - Add a lightweight rehype transform right before `rehype-sanitize` that promotes any `<img>` whose `src` URL pathname ends with a recognized video extension (`.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`, `.ogg`) into `<video src="..." controls playsinline preload="metadata">` (copying `alt` → `aria-label` and `title` → `title`).
   - Extend `rehype-sanitize`'s `defaultSchema` to allow `video` (`src`, `poster`, `controls`, `playsInline`, `muted`, `loop`, `preload`, `width`, `height`, `title`, `ariaLabel`) and `source` (`src`, `type`) with `http`/`https` protocol restriction on `src` and `poster`.

2. **App-scoped S3 media storage under `{prefix}/.notes-media/{id}.{ext}`**:
   - Store uploaded changelog media in the app's existing S3 bucket under `.notes-media/` (cannot collide with channel names, which match `^[a-z0-9]...`). No database table or migration is required.
   - Filenames are server-generated (`{24-hex-chars}.{canonicalExt}`), strictly allowlisted to raster images (`png`, `jpg`, `gif`, `webp`, `avif`, max 15 MiB) and videos (`mp4`, `webm`, `mov`, `m4v`, `ogv`, `ogg`, max 50 MiB). SVG is explicitly excluded to prevent stored XSS.
   - **Upload (`POST /api/v1/apps/{appSlug}/notes-media`)**: Accepts `multipart/form-data` (`file`) via `requireAppActor` (panel session or bound app API key) and writes to S3 with the verified `Content-Type` via `putObject`. Relaying media uploads through Shukka avoids requiring browser `PUT` CORS configuration on user S3/R2/MinIO buckets while staying bounded by the 15/50 MiB caps.
   - **Serve (`GET /api/v1/apps/{appSlug}/notes-media/{filename}`)**: Unauthenticated (same trust model as public notes and update feeds), verifies `app.releaseLogEnabled` and object existence via `headObject`, and returns `302` to a presigned S3 GET URL. Browsers follow `302` natively for both `<img>` and `<video>` (including HTTP `Range` seeking) without proxying playback bytes through Shukka or making the bucket public.

3. **Panel editor (`NotesEditorCrepe` + `VersionNotesPage`)**:
   - Enable `@milkdown/crepe/feature/image-block` + `theme/common/image-block.css` inside the client-only `notes-editor-crepe.tsx` module (preserving Worker SSR exclusion).
   - Wire `imageBlock.onUpload` to `POST /api/v1/apps/{appSlug}/notes-media`, and use `proxyDomURL` to render a clean inline SVG video placeholder inside Write mode when a Markdown image node targets a video URL.
   - Add an **Upload media** button (supporting both images and videos) and a **Write / Preview** toggle on the notes editor page so authors can play uploaded videos and verify exact sanitized HTML before saving.

## Alternatives considered

- **Browser presigned PUT directly to S3**: Fails out-of-the-box on almost every S3/R2/MinIO bucket that lacks custom CORS rules for browser `PUT`.
- **Enabling `allowDangerousHtml` + `rehype-raw`**: Weakens the "raw HTML is stripped" invariant in `docs/spec.md` and adds extra dependency weight to the Cloudflare Worker bundle.
- **Database table tracking every uploaded media file**: Adds schema migrations across SQLite/Postgres/MySQL and complex reference-counting across locales/versions/drafts for minimal benefit.

## Trade-offs & failure bounds

- Media files uploaded to `.notes-media/` are not automatically garbage-collected when removed from a note or when an app is deleted (operators manage bucket lifecycle rules, matching S3 artifact retention).
- Because `GET .../notes-media/{filename}` is public once uploaded (under an unguessable 96-bit random hex ID), authors should not upload confidential media into public release logs.
- Uploads on Cloudflare Workers are additionally subject to the Workers request body size limit (typically 100 MiB on Free/Paid, above our 50 MiB cap, and memory limits).
