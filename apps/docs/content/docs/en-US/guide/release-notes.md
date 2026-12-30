---
title: Release log
description: Maintain release notes per version and locale. Clients query published ranges through a public API.
---

Each version can have multiple release notes, one locale each, authored in Markdown. The feature is per-app and off by default.

## Configuration

Step 3 of the create-app wizard, or the “Release log” section on the app settings page: enable switch, locale list, and fallback locale (default `en-US`).

## Writing and editing

After Release log is enabled for an app, version history rows on the Channels tab have an edit entry that opens a dedicated editor:

- WYSIWYG editor; you can paste Word content, Markdown source, or images.
- Upload images (PNG, JPEG, GIF, WebP, AVIF; up to 15 MiB) and videos (MP4, WebM, MOV, M4V, OGG; up to 50 MiB) directly to the app's S3 bucket via **Upload image / video** (or via `POST /api/v1/apps/{appSlug}/notes-media`).
- Switch between **Write** and **Preview** to inspect rendered images and play embedded videos before saving.
- Switch locale while editing.
- Drafts and published versions can both be edited.
- Save generates sanitized HTML (rendering video links such as `![Demo](https://.../demo.mp4)` as `<video controls playsinline preload="metadata">`) and plain-text versions.
- Delete a note with the delete button in the editor.

## Public query

Published release notes are readable without auth. Drafts do not appear. Uploaded media URLs (`/api/v1/apps/{appSlug}/notes-media/{filename}`) 302-redirect directly to presigned S3 GET URLs without requiring a public bucket. See the [API Reference](/en-US/api).
