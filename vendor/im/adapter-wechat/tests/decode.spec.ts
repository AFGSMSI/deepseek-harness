import { describe, expect, it } from 'vitest'
import { h, toText } from '@deepseek-ai/satori-element'
import { decodeItem, decodeMessage, directChatId, parseChatId, readReferrer } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'
import { inbound, mountWechat } from './mount.ts'

describe('decodeItem', () => {
  it('keeps text verbatim', () => {
    expect(decodeItem({ type: 1, text_item: { text: '你好\n世界' } })).toEqual([{ type: 'text', attrs: { content: '你好\n世界' }, children: [] }])
  })

  it('turns an image with a URL into an inline img', () => {
    const [element] = decodeItem({ type: 2, image_item: { url: 'https://example.com/a.png' } })
    expect(element?.type).toBe('img')
    expect(element?.attrs).toMatchObject({ src: 'https://example.com/a.png' })
  })

  it('keeps a label when an image has no URL', () => {
    expect(toText(decodeItem({ type: 2, image_item: {} }))).toBe('[图片]')
  })

  it('keeps the voice transcript beside the audio', () => {
    const nodes = decodeItem({ type: 3, voice_item: { url: 'https://example.com/a.amr', text: '语音内容' } })
    expect(nodes.map(node => node.type)).toEqual(['audio', 'raw'])
    expect(toText(nodes)).toContain('语音内容')
  })

  it('labels a file it cannot link', () => {
    expect(toText(decodeItem({ type: 4, file_item: { file_name: '报表.xlsx' } }))).toBe('[文件: 报表.xlsx]')
  })
})

describe('decodeMessage', () => {
  it('publishes a direct session addressed to the sender', async () => {
    const bot = await mountWechat()
    const session = decodeMessage(bot, inbound(), 1_765_000_000_000)
    expect(session?.type).toBe('message')
    expect(session?.event.id).toBe('7483166028571021314')
    const message = session?.message
    expect(message?.chat).toEqual({ id: directChatId('o9cq804HvoVIZw08TmFbil4rg2b8@im.wechat'), type: 'direct' })
    expect(message?.sender.id).toBe('o9cq804HvoVIZw08TmFbil4rg2b8@im.wechat')
    expect(message?.mentions.self).toBe(true)
    expect(toText(message?.content ?? h.text(''))).toBe('hi')
    expect(readReferrer(message?.referrer)).toMatchObject({ userId: 'o9cq804HvoVIZw08TmFbil4rg2b8@im.wechat', contextToken: 'ctx-token' })
  })

  it('keeps the platform timestamp in milliseconds', async () => {
    const bot = await mountWechat()
    const session = decodeMessage(bot, inbound(), 0)
    expect(session?.message?.time).toBe(1_765_000_000_000)
  })

  it('drops the bot\'s own messages', async () => {
    const bot = await mountWechat()
    expect(decodeMessage(bot, inbound({ message_type: 2 }), 0)).toBeUndefined()
  })

  it('drops a message the platform has not finished', async () => {
    const bot = await mountWechat()
    expect(decodeMessage(bot, inbound({ message_state: 1 }), 0)).toBeUndefined()
  })

  it('keeps an empty body readable rather than empty', async () => {
    const bot = await mountWechat()
    const session = decodeMessage(bot, inbound({ item_list: [] }), 0)
    expect(toText(session?.message?.content ?? h.text(''))).toBe('[空消息]')
  })
})

describe('chat ids', () => {
  it('round-trips', () => {
    expect(parseChatId(directChatId('abc@im.wechat'))).toBe('abc@im.wechat')
  })

  it('accepts a bare id', () => {
    expect(parseChatId('abc@im.wechat')).toBe('abc@im.wechat')
  })
})