# ADR: Incremental draft uploads and atomic finalize notes

## Status

Accepted

## Context

Shukka originally enforced a strict 1:1 mapping from upload transaction to version: `pending_uploads` had a unique index on `(channel_id, version)`, `initUpload` rejected any existing version (including drafts), and `store.finalize` unconditionally inserted a new `versions` row. While this guaranteed atomic single-batch publishing, it blocked standard multi-OS CI matrix pipelines (where macOS, Windows, and Linux runners build and upload separately into the same version).

Similarly, release notes could only be written after finalize via `PUT /api/v1/apps/{appSlug}/channels/{channel}/versions/{version}/notes/{locale}`, leaving a brief gap after `release: true` and requiring extra CI glue.

## Decision

1. **Draft-scoped incremental uploads with filename-level exclusivity:**
   - Replace `pending_uploads_channel_version_unique` with a non-unique lookup index `pending_uploads_channel_version_idx` on `(channel_id, version)`.
   - Add a unique index `artifacts_version_filename_unique` on `artifacts(version_id, filename)` across SQLite, Postgres, and MySQL.
   - `initUpload` permits an upload when `(channel, version)` does not exist yet or exists as a draft (`releasedAt === null`). It rejects duplicate filenames within the request, filenames already finalized on the draft, and filenames already claimed by any active (non-expired) pending upload for `(channel, version)`.
   - Because filenames are disjoint across pending uploads and draft artifacts, S3 object keys (`{prefix}/{channel}/{version}/{filename}`) never overlap across concurrent OS uploads, so expired-upload cleanup remains safe.

2. **Idempotent version creation + transactional append in `store.finalize`:**
   - Inside one transaction, `store.finalize` ensures the `versions` row exists (`ON CONFLICT DO NOTHING` in SQLite/Postgres; `INSERT IGNORE` in MySQL), reads/locks the row, and rejects with `conflict` if an existing row is already released (`releasedAt !== null`).
   - It inserts the batch's artifacts (relying on `artifacts_version_filename_unique` to reject late filename races), optionally updates `versions.metadata` only when explicitly provided (`metadata !== undefined`), optionally upserts rendered `notes` into `release_notes`, optionally marks the version released and updates `channels.currentVersionId` when `release: true`, and deletes the consumed `pending_uploads` row.

3. **Batch-specific finalize retry probe in `shukka-upload.mjs`:**
   - When retrying a 5xx/network failure on finalize, the uploader probes `GET /api/v1/apps/{app}/channels/{channel}/versions/{version}/artifacts/{filename}` (with `redirect: 'manual'`, treating `302` as present) for a filename from the current batch instead of `/metadata`, because `/metadata` returns `200` as soon as any *other* OS job creates the draft.

## Alternatives considered

- **Separate `builds` table under `versions`**: Rejected because desktop updaters (`electron-updater`, `tauri-plugin-updater`, Sparkle) consume a single feed per version string; multiple builds under one version string add schema/UI/S3 complexity without helping updaters distinguish them. Rebuild iterations can use SemVer prerelease suffixes or patch bumps.
- **Overwrite existing draft filenames**: Rejected because silently overwriting `latest-mac.yml` or `latest.json` from a second runner would silently drop the first platform/architecture's entries.
- **Client-side follow-up `PUT .../notes/{locale}` from the uploader**: Rejected in favor of optional `notes` on `finalize` so `release: true` publishes artifacts and release notes atomically, matching `metadata`.

## Trade-offs & failure bounds

- **Migration**: Adding `artifacts_version_filename_unique` requires existing databases not to have duplicate `(version_id, filename)` rows (which was already impossible under single-upload creation, where every upload rejected duplicate filenames or created one row per file).
- **Multi-arch same-OS manifests**: Two runners that both emit the exact same manifest filename (e.g., two `latest-mac.yml` or two `latest.json`) still collide with `409 conflict` rather than silently overwriting; multi-OS Tauri pipelines should upload artifact + `.sig` pairs (letting Shukka synthesize `latest.json`) or upload a merged `latest.json` last.
- **Partial matrix failure**: If one OS job fails before finalize, the draft remains unpublished (`release: false`) and invisible to clients until the operator retries, finishes, or deletes the draft.
