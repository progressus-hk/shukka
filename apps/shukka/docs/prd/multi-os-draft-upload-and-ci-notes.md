# PRD: Multi-OS draft uploads and CI release notes

## Problem and outcome

Desktop apps are commonly built on separate OS runners in CI (macOS, Windows, Linux). Previously, uploading a second OS variant to the same `(channel, version)` failed with `409 conflict`, forcing pipelines to stage every platform's binaries into one runner before uploading. Separately, CI pipelines could not attach release notes (changelog) during upload without an extra manual API call.

With this feature:

1. Multiple CI jobs (sequential or concurrent) can upload distinct platform artifacts into the same **draft** version on a channel, and then promote the combined release once ready.
2. Released versions remain strictly immutable — uploading to an already-released version is still rejected with `409 conflict`.
3. CI uploads can atomically write per-locale Markdown release notes during finalize (via API, GitHub Action inputs, or standalone upload script env vars).

## Users and flows

### CI: Multi-OS upload into one draft version

1. First OS job (e.g. macOS) runs `init` → presigned PUT → `finalize` (`release: false`, the default) for `stable` / `1.2.3`. Shukka creates draft version `1.2.3` with macOS artifacts.
2. Second OS job (e.g. Windows) runs `init` → presigned PUT → `finalize` for the same `stable` / `1.2.3` (either after macOS finishes, or concurrently in a matrix).
   - `init` accepts the upload because `1.2.3` is not released and none of the requested filenames overlap existing draft artifacts or active pending uploads on `1.2.3`.
   - `finalize` appends the Windows artifacts into draft `1.2.3` in one transaction.
   - If the final OS job passes `release: true`, Shukka appends its artifacts, writes `releasedAt`, and atomically flips channel `currentVersion` to `1.2.3`. Otherwise `1.2.3` stays a draft until promoted in the panel or via `PATCH /api/v1/apps/{appSlug}/channels/{channel}`.
3. If another upload targets `1.2.3` after it is released, or tries to upload a filename that already exists on the draft or in another active pending upload for `1.2.3`, Shukka rejects it with `409 conflict`.

### CI: Attaching changelog / release notes on upload

1. Callers of `POST /api/v1/upload/finalize` may pass an optional `notes` map (`{ "<bcp47-locale>": "<markdown>" }`).
2. GitHub Action callers may pass:
   - `notes` (inline Markdown) or `notes-file` (path to a Markdown file), paired with `notes-locale` (default `en-US`), or
   - `notes-json` (JSON object mapping BCP-47 locales to Markdown strings).
   Standalone script callers use the matching `SHUKKA_NOTES`, `SHUKKA_NOTES_FILE`, `SHUKKA_NOTES_LOCALE`, and `SHUKKA_NOTES_JSON` environment variables.
3. The uploader validates note inputs locally before `init` (rejecting conflicting inputs, unreadable files, empty text, invalid JSON, or > 64 KiB per locale).
4. During `finalize`, Shukka validates that the app has Release log enabled (when `notes` is non-empty), validates/canonicalizes each locale tag, renders sanitized `html` and `text`, and upserts the notes onto the version in the same transaction as version creation/append and optional `release: true`.

## Non-goals

- Mutating or appending artifacts to an already-released version.
- Silently overwriting an existing artifact filename on a draft (re-uploading an identical filename still fails with `conflict`; delete the draft to rebuild from scratch, or bump a version suffix such as `1.2.3-rc.2`).
- Server-side merging of conflicting updater manifest files that share a filename (for example two separate `latest-mac.yml` files or two `latest.json` files).
- Multiple independent build records sharing the same `(channel, version)`.

## Contracts and constraints

- First upload creating a new version still enforces `adapter.hasRequiredMetadata`. Appending to an already-existing draft skips `hasRequiredMetadata` (the draft already satisfied it) while still parsing and validating any metadata files present in the appended batch against the version string and combined artifact set (existing draft artifacts + newly uploaded artifacts).
- Omitting `metadata` on an append finalize preserves the draft's existing custom `metadata`; explicitly passing `metadata` replaces it.
- Passing `notes` on finalize upserts each supplied locale on the version; omitted locales on an existing draft are preserved. An empty `notes` object (`{}`) is a no-op and does not require Release log to be enabled.
- Finalize retry probing in the uploader checks for a file belonging to that upload batch so a pre-existing draft from another OS job cannot mask a failed finalize.

## Acceptance criteria

- Sequential macOS → Windows uploads into the same draft version merge artifacts under one version and expose all platforms once promoted (or released on the last finalize).
- Parallel `init` calls for the same version with disjoint filenames both succeed and finalize into one draft version without race errors.
- Uploading to an already-released version fails with `conflict`.
- Uploading a filename already present on the draft or in another active pending upload for the same version fails with `conflict`.
- Expiring one pending upload only deletes its own S3 keys and never touches another OS's pending or finalized artifacts.
- Passing `notes` to finalize (both on initial creation and on draft append) stores rendered `markdown`/`html`/`text` atomically, fails cleanly when Release log is disabled or inputs are invalid, and makes notes immediately readable when `release: true`.
- GitHub Action and standalone upload script validate and forward `notes`, `notes-file`, `notes-locale`, and `notes-json` before calling `init`.
