/**
 * The `text` mode: the base tags plus `img`, `audio`, `video` and `file`, which iLink carries as their own items.
 *
 * WeChat renders no markup, so every element the platform cannot carry is flattened into text here instead of taking
 * the core fallback: a link keeps its URL, a picture becomes its source URL (or `[图片]` without one), and a message
 * longer than one bubble is split on character boundaries at {@link MAX_TEXT_CHARS}.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat/modes/text
 */

import { type Element, type Fragment, toText } from '@deepseek-ai/satori-element'
import { defineMode, ElementRegistry, type Mode, type ModeTypes } from '@deepseek-ai/cordis-plugin-im-core'

/** Characters of one outgoing bubble before the message continues in the next one. */
export const MAX_TEXT_CHARS = 2000

/** Nodes of this mode: plain text, and the resource URL of a media element. */
export interface WechatTypes extends ModeTypes {
  node: string
  draft: { text: string }
  payload: { text: string }
}

/** A media element becomes its URL, because iLink sends media by item and this mode has no upload. */
function mediaText(el: Element): string {
  const src = (el.attrs as { src?: string }).src
  if (src) return src
  switch (el.type) {
    case 'img':
      return '[图片]'
    case 'audio':
      return '[语音]'
    case 'video':
      return '[视频]'
    case 'file': {
      const title = (el.attrs as { title?: string }).title
      return title ? `[文件: ${title}]` : '[文件]'
    }
    default:
      return ''
  }
}

/**
 * Split text into bubbles of at most {@link MAX_TEXT_CHARS}, preferring a line break near the boundary.
 *
 * @param text - the whole body.
 * @returns one entry per bubble; empty text yields no bubble.
 */
export function splitBubbles(text: string): string[] {
  const bubbles: string[] = []
  let rest = text
  while (rest.length > MAX_TEXT_CHARS) {
    const window = rest.slice(0, MAX_TEXT_CHARS)
    const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('。'), window.lastIndexOf('. '))
    const end = cut > MAX_TEXT_CHARS / 2 ? cut + 1 : MAX_TEXT_CHARS
    bubbles.push(rest.slice(0, end))
    rest = rest.slice(end)
  }
  if (rest.length) bubbles.push(rest)
  return bubbles
}

/** Build the `text` mode. */
export function createTextMode(): Mode<WechatTypes> {
  const elements = new ElementRegistry<WechatTypes>()
    .register('text', el => el.attrs.content)
    .register('p', (el, ctx) => `${ctx.render(el.children)}\n`)
    .register('br', () => '\n')
    .register('img', mediaText, { variants: ['inline'] })
    .register('audio', mediaText)
    .register('video', mediaText)
    .register('file', mediaText)
    .fallback('a', (el: Element<'a'>): Fragment => {
      const label = toText(el.children).trim()
      const href = el.attrs.href
      if (!label) return href
      return label === href ? label : `${label} (${href})`
    })
    .fallback('quote', (el: Element): Fragment => `> ${toText(el.children).trim()}\n`)
  return defineMode<WechatTypes>()({
    id: 'text',
    elements,
    limits: { 'limit.text.chars': MAX_TEXT_CHARS },
    assemble(nodes) {
      const text = nodes.join('').replace(/\n{3,}/g, '\n\n').trim()
      return splitBubbles(text).map(part => ({ text: part }))
    },
    serialize: msg => ({ text: msg.draft.text }),
  })
}