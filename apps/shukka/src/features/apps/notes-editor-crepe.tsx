import { CrepeBuilder } from '@milkdown/crepe/builder'
import { blockEdit } from '@milkdown/crepe/feature/block-edit'
import { cursor } from '@milkdown/crepe/feature/cursor'
import { imageBlock } from '@milkdown/crepe/feature/image-block'
import { linkTooltip } from '@milkdown/crepe/feature/link-tooltip'
import { listItem } from '@milkdown/crepe/feature/list-item'
import { placeholder } from '@milkdown/crepe/feature/placeholder'
import { table } from '@milkdown/crepe/feature/table'
import { toolbar } from '@milkdown/crepe/feature/toolbar'
import { useEffect, useRef } from 'react'
import { isVideoUrl } from '~/lib/note-media.ts'

// Per-feature structure styles only — colors/fonts come from the --crepe-*
// mapping in styles.css. Do not import theme/common/style.css: it pulls
// latex.css → katex fonts into the graph.
import '@milkdown/crepe/theme/common/prosemirror.css'
import '@milkdown/crepe/theme/common/reset.css'
import '@milkdown/crepe/theme/common/placeholder.css'
import '@milkdown/crepe/theme/common/toolbar.css'
import '@milkdown/crepe/theme/common/list-item.css'
import '@milkdown/crepe/theme/common/link-tooltip.css'
import '@milkdown/crepe/theme/common/cursor.css'
import '@milkdown/crepe/theme/common/block-edit.css'
import '@milkdown/crepe/theme/common/table.css'
import '@milkdown/crepe/theme/common/image-block.css'

function videoPlaceholderDataUrl(url: string): string {
  const filename = (() => {
    try {
      const parsed = new URL(url, 'https://shukka.invalid')
      const base = parsed.pathname.split('/').pop() || 'video'
      return decodeURIComponent(base).slice(0, 48)
    } catch {
      return 'video'
    }
  })()
  const escaped = filename.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="200" viewBox="0 0 640 200"><rect width="640" height="200" rx="14" fill="#18181b"/><circle cx="320" cy="84" r="28" fill="#ffffff" fill-opacity="0.14"/><polygon points="312,71 312,97 335,84" fill="#ffffff"/><text x="320" y="142" fill="#e4e4e7" font-family="system-ui,-apple-system,sans-serif" font-size="14" text-anchor="middle">Video · ${escaped}</text><text x="320" y="164" fill="#a1a1aa" font-family="system-ui,-apple-system,sans-serif" font-size="12" text-anchor="middle">Switch to Preview to play</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/**
 * WYSIWYG markdown editor (Milkdown CrepeBuilder). Word pastes arrive as
 * clipboard HTML and are parsed by ProseMirror; markdown source pastes are
 * detected and parsed by the bundled clipboard plugin. Remount (via React
 * `key`) to switch documents — Crepe has no setMarkdown.
 *
 * Features are added one import at a time so latex / code-mirror stay out of
 * the graph. Runtime `new Crepe({ features })` flags do not tree-shake the
 * monolith entry.
 */
export function NotesEditorCrepe({
  defaultValue,
  placeholder: placeholderText,
  onChange,
  onUploadMedia,
}: {
  defaultValue: string
  placeholder: string
  onChange: (markdown: string) => void
  onUploadMedia?: (file: File) => Promise<string>
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  const onUploadRef = useRef(onUploadMedia)
  onChangeRef.current = onChange
  onUploadRef.current = onUploadMedia

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const crepe = new CrepeBuilder({
      root,
      defaultValue,
    })
      .addFeature(placeholder, { text: placeholderText, mode: 'block' })
      .addFeature(toolbar)
      .addFeature(listItem)
      .addFeature(linkTooltip)
      .addFeature(cursor)
      .addFeature(blockEdit)
      .addFeature(table)
      .addFeature(imageBlock, {
        onUpload: async (file) => {
          if (!onUploadRef.current) throw new Error('Media upload is not configured')
          return onUploadRef.current(file)
        },
        proxyDomURL: (url) => (isVideoUrl(url) ? videoPlaceholderDataUrl(url) : url),
      })
    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, markdown) => onChangeRef.current(markdown))
    })
    // Serialize create → destroy: destroying before creation finishes races
    // the listener's debounced serializer (milkdown#2356).
    const created = crepe.create()
    return () => {
      void created.then(() => crepe.destroy()).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- remount via key, not props
  }, [])

  return <div ref={rootRef} />
}
