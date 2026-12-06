/**
 * Inbound decoding: one `getupdates` message becomes one `message` session.
 *
 * iLink carries single chats only, so every message is `direct`, its chat is the sender (`user:<id>`), and the reply
 * context a send must echo back is the message's `context_token` — the whole {@link WechatReferrer}.
 *
 * `item_list` maps onto the element vocabulary: `text` for `text_item`, an inline `img` for `image_item.url`, an
 * `audio` for `voice_item.url` (its `text` is the platform transcript and is kept as a `<raw>` beside it when present),
 * a `file` for `file_item`, and a `video` for `video_item`. An item without a URL keeps a readable label, and a message
 * whose body the vocabulary cannot express is `[空消息]` — content is never empty.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat/decode
 */

import { type Element, h, normalize } from '@deepseek-ai/satori-element'
import type { Bot, ChatRef, InboundMessage, Session } from '@deepseek-ai/cordis-plugin-im-core'
import { type MessageItem, MessageState, MessageType, type WechatMessage } from './api.ts'

/** Prefix of a direct chat id; the rest is the person's `from_user_id`. */
export const DIRECT_PREFIX = 'user:'

/**
 * The chat id of one person.
 * @param userId - their `from_user_id`.
 * @returns `user:<id>`.
 */
export function directChatId(userId: string): string {
  return `${DIRECT_PREFIX}${userId}`
}

/**
 * The person behind a chat id.
 * @param chatId - `user:<id>`.
 * @returns the id after the prefix.
 */
export function parseChatId(chatId: string): string {
  return chatId.startsWith(DIRECT_PREFIX) ? chatId.slice(DIRECT_PREFIX.length) : chatId
}

/**
 * The reply context of one inbound message, passed back as `Target.referrer` so a send can echo `context_token`.
 *
 * `receivedAt` is when this process saw the message; iLink keeps no explicit reply window, so it is only diagnostics.
 */
export interface WechatReferrer {
  /** `context_token` of the message; a reply without it may be dropped by the platform. */
  contextToken?: string | undefined
  /** `from_user_id` of the person. */
  userId: string
  /** Moment the event was decoded, in epoch milliseconds. */
  receivedAt: number
}

/**
 * Narrow a `Target.referrer` to a {@link WechatReferrer}.
 * @param value - the referrer as the core hands it back.
 * @returns the referrer, or `undefined` when it is not one.
 */
export function readReferrer(value: unknown): WechatReferrer | undefined {
  if (typeof value !== 'object' || value === null) return
  const record = value as Record<string, unknown>
  if (typeof record.userId !== 'string') return
  return {
    userId: record.userId,
    contextToken: typeof record.contextToken === 'string' ? record.contextToken : undefined,
    receivedAt: typeof record.receivedAt === 'number' ? record.receivedAt : 0,
  }
}

/** Readable label of an item this vocabulary has no element for. */
function labelOf(item: MessageItem): string | undefined {
  switch (item.type) {
    case 2:
      return '[图片]'
    case 3:
      return '[语音]'
    case 4:
      return `[文件: ${item.file_item?.file_name ?? '未命名'}]`
    case 5:
      return '[视频]'
    default:
      return undefined
  }
}

/**
 * Decode one item.
 * @param item - the item of `item_list`.
 * @returns its elements, possibly empty.
 */
export function decodeItem(item: MessageItem): Element[] {
  switch (item.type) {
    case 1: {
      const text = item.text_item?.text
      return text ? [h.text(text)] : []
    }
    case 2: {
      const url = item.image_item?.url
      return url ? [h('img', { src: url })] : [h.text('[图片]')]
    }
    case 3: {
      const nodes: Element[] = []
      const url = item.voice_item?.url
      const transcript = item.voice_item?.text
      if (url) nodes.push(h('audio', { src: url }))
      if (transcript) nodes.push(h('raw', { platform: 'wechat', type: 'voice-transcript', data: transcript }, transcript))
      return nodes.length ? nodes : [h.text('[语音]')]
    }
    case 4: {
      const file = item.file_item
      const label = `[文件: ${file?.file_name ?? '未命名'}]`
      return file?.url ? [h('file', { src: file.url, name: file.file_name ?? '未命名' })] : [h.text(label)]
    }
    case 5: {
      const url = item.video_item?.url
      return url ? [h('video', { src: url })] : [h.text('[视频]')]
    }
    default: {
      const label = labelOf(item)
      return label ? [h.text(label)] : []
    }
  }
}

/**
 * Decode one message of a poll.
 *
 * @param bot - the bot the session belongs to.
 * @param message - the message as the platform sent it.
 * @param now - when the poll answered, used for a message without a timestamp.
 * @returns the session to publish, or `undefined` when the message is not one to publish (unfinished, own, or without
 *   a sender).
 */
export function decodeMessage(bot: Bot, message: WechatMessage, now: number): Session | undefined {
  const userId = message.from_user_id
  if (!userId) return
  // A bot message is this bot's own answer echoed by the platform; publishing it would make the agent answer itself.
  if (message.message_type === MessageType.BOT) return
  // A generating message is a placeholder the platform completes in a later poll.
  if (message.message_state !== undefined && message.message_state !== MessageState.FINISH) return
  const id = message.message_id
  if (!id) return

  const nodes = (message.item_list ?? []).flatMap(decodeItem)
  const content = normalize(nodes.length > 0 ? nodes : h.text('[空消息]'))
  const chat: ChatRef = { id: directChatId(userId), type: 'direct' }
  const time = message.create_time === undefined ? now : message.create_time * 1000
  const referrer: WechatReferrer = { userId, contextToken: message.context_token, receivedAt: now }
  const inbound: InboundMessage = {
    id,
    chat,
    sender: { id: userId },
    content,
    // iLink serves single chats only: every message of the bot's own conversation addresses it.
    mentions: { self: true, all: false, users: [] },
    time,
    referrer,
  }
  inbound.raw = message
  return bot.session({ type: 'message', id, timestamp: time, message: inbound, raw: message })
}