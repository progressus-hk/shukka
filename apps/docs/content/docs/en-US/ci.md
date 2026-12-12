---
title: CI publishing
description: Publish build artifacts as a version with the GitHub Action or the zero-dependency upload script.
---

## GitHub Action

Root `action.yml` is a JavaScript action: the runner's bundled Node runs `apps/shukka/scripts/shukka-upload.mjs` directly and does not call bash. A Windows self-hosted runner only needs the Actions runner (MinGit is fine); Git for Windows is not required. `uses: shukka-app/shukka@v*` is unchanged.

It publishes every artifact in a directory as one version:

```yaml
- uses: shukka-app/shukka@v1.3.1
  with:
    server-url: ${{ secrets.SHUKKA_URL }}
    api-key: ${{ secrets.SHUKKA_API_KEY }}
    app: my-app
    channel: stable
    directory: dist
```

### Inputs

| Input | Required | Default | Description |
|-------|------|------|------|
| `server-url` | ✓ | | Shukka instance base URL, e.g. `https://updates.example.com` |
| `api-key` | ✓ | | API key bound to the target app (`shk_…`) |
| `app` | ✓ | | app slug |
| `channel` | | `stable` | Target channel |
| `directory` | | `dist` | electron-builder output directory (artifacts and `latest*.yml`) |
| `version` | | read from yml in the directory | Version to publish; Tauri artifacts have no yml, so this must be set |
| `create-channel` | | `false` | Whether to create the channel if it does not exist (prevents silently creating a misspelled channel) |
| `release` | | `false` | When `true`, finalize goes live immediately (also promotes an existing draft); the default leaves a draft |
| `metadata` | | | Optional custom JSON object (max 16 KiB). When omitted on a draft append, existing metadata is preserved |
| `notes` | | | Optional inline Markdown release notes for `notes-locale` (max 64 KiB; requires Release log enabled) |
| `notes-file` | | | Optional path to a Markdown release notes file for `notes-locale` (mutually exclusive with `notes` / `notes-json`) |
| `notes-locale` | | `en-US` | BCP-47 locale for `notes` / `notes-file` |
| `notes-json` | | | Optional JSON object mapping BCP-47 locales to Markdown strings (mutually exclusive with `notes` / `notes-file`) |

### Outputs

| Output | Description |
|--------|------|
| `version` | Published version |
| `channel` | Channel it was published to |

Hand it the entire output directory: installers, `.blockmap`, every `latest*.yml` (Electron), or the signed bundle + `.sig` (Tauri).

## Multi-OS uploads into one draft

Separate OS jobs (for example macOS, Windows, and Linux) can upload sequentially or concurrently into the **same** `(channel, version)` as long as the version is still a **draft** (`release: false`, the default) and filenames do not overlap. Once all OS artifacts are uploaded, promote in the panel, call `PATCH /api/v1/apps/{appSlug}/channels/{channel}`, or pass `release: true` on the final sequential job. Published versions remain immutable.

## Manual / other CI: upload script

The same uploader can run outside GitHub Actions — `apps/shukka/scripts/shukka-upload.mjs` is a zero-dependency Node script:

```bash
SHUKKA_SERVER_URL=https://updates.example.com \
SHUKKA_API_KEY=shk_… \
SHUKKA_APP=my-app \
SHUKKA_CHANNEL=stable \
SHUKKA_DIRECTORY=dist \
node apps/shukka/scripts/shukka-upload.mjs
```

| Environment variable | Required | Default | Description |
|----------|------|------|------|
| `SHUKKA_SERVER_URL` | ✓ | | Shukka instance base URL |
| `SHUKKA_API_KEY` | ✓ | | API key bound to the target app |
| `SHUKKA_APP` | ✓ | | app slug |
| `SHUKKA_CHANNEL` | | `stable` | Target channel |
| `SHUKKA_DIRECTORY` | | `dist` | Artifact directory |
| `SHUKKA_VERSION` | | read from yml in the directory | Version; required for Tauri directories |
| `SHUKKA_CREATE_CHANNEL` | | `false` | Set `true` to create a missing channel |
| `SHUKKA_RELEASE` | | `false` | Set `true` to go live immediately, otherwise draft |
| `SHUKKA_METADATA` | | | Optional custom JSON object (max 16 KiB) |
| `SHUKKA_NOTES` | | | Optional inline Markdown release notes for `SHUKKA_NOTES_LOCALE` |
| `SHUKKA_NOTES_FILE` | | | Optional path to a Markdown file for `SHUKKA_NOTES_LOCALE` |
| `SHUKKA_NOTES_LOCALE` | | `en-US` | BCP-47 locale for `SHUKKA_NOTES` / `SHUKKA_NOTES_FILE` |
| `SHUKKA_NOTES_JSON` | | | Optional JSON object mapping BCP-47 locales to Markdown strings |

## Draft and go-live

Both paths publish as a **draft** by default: the feed does not change and clients cannot see it. Additional OS builds can append non-overlapping files to the same draft before go-live. After you confirm, promote in the panel, or `PATCH /api/v1/apps/{appSlug}/channels/{channel}` to set `currentVersion`. To go live in one CI step (or on the last OS upload), pass `release: true` / `SHUKKA_RELEASE=true`. Semantics are in [Publishing versions](/en-US/docs/guide/publish).
