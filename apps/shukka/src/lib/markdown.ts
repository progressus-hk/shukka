import { toString } from 'mdast-util-to-string'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import rehypeStringify from 'rehype-stringify'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { isVideoUrl } from './note-media.ts'

const textProcessor = unified().use(remarkParse).use(remarkGfm)

type MdastNode = { type: string; value?: string; children?: MdastNode[] }
type HastNode = {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const sanitizeSchema: typeof defaultSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'video', 'source'],
  attributes: {
    ...defaultSchema.attributes,
    video: [
      'src',
      'poster',
      'controls',
      'playsInline',
      'muted',
      'loop',
      'preload',
      'width',
      'height',
      'title',
      'ariaLabel',
    ],
    source: ['src', 'type'],
  },
  protocols: {
    ...defaultSchema.protocols,
    src: ['http', 'https'],
    poster: ['http', 'https'],
  },
}

function promoteVideoImages(node: HastNode): void {
  if (node.type === 'element' && node.tagName === 'img') {
    const src = node.properties?.src
    if (typeof src === 'string' && isVideoUrl(src)) {
      const next: Record<string, unknown> = {
        src,
        controls: true,
        playsInline: true,
        preload: 'metadata',
      }
      if (typeof node.properties?.alt === 'string' && node.properties.alt.trim()) {
        next.ariaLabel = node.properties.alt.trim()
      }
      if (typeof node.properties?.title === 'string' && node.properties.title.trim()) {
        next.title = node.properties.title.trim()
      }
      node.tagName = 'video'
      node.properties = next
      return
    }
  }
  if (node.children) {
    for (const child of node.children) promoteVideoImages(child)
  }
}

/**
 * Promotes Markdown media syntax (`![caption](url.mp4)`) into `<video>` nodes
 * before `rehypeSanitize` runs, so video embeds work without enabling raw HTML.
 */
function rehypeVideoFromImage() {
  return (tree: HastNode) => {
    promoteVideoImages(tree)
  }
}

/** Raw HTML never reaches the plain-text form, mirroring the sanitized html. */
function dropRawHtml<T extends MdastNode>(node: T): T {
  if (!node.children) return node
  return { ...node, children: node.children.filter((child) => child.type !== 'html').map((child) => dropRawHtml(child)) }
}

/**
 * Write-time renderer for release notes (ADR: release-log, changelog-media).
 * `html` is sanitized — notes are embedded in Electron update dialogs, so raw
 * HTML in the markdown source is stripped, not escaped. Reads never re-render.
 */
export function renderMarkdown(markdown: string): { html: string; text: string } {
  const html = String(
    unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkRehype)
      .use(rehypeVideoFromImage)
      .use(rehypeSanitize, sanitizeSchema)
      .use(rehypeStringify)
      .processSync(markdown),
  )
  const text = toString(dropRawHtml(textProcessor.runSync(textProcessor.parse(markdown)) as MdastNode)).trim()
  return { html, text }
}
