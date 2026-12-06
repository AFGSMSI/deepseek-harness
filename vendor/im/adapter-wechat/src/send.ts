/**
 * Outbound sending: one serialized `text` draft becomes one `sendmessage` request, and the answer's message id becomes
 * the {@link SentPart} the core bookkeeps.
 *
 * A reply echoes the `context_token` of the message it answers (`Target.referrer`); iLink refuses a message to a person
 * the bot has not heard from in this conversation, because that token is what opens the conversation.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat/send
 */

import { randomUUID } from 'node:crypto'
import type { MessageHandle, SendContext, SentPart, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { ItemType, MessageState, MessageType } from './api.ts'
import type { WechatBot } from './bot.ts'
import { parseChatId, readReferrer, type WechatReferrer } from './decode.ts'

/** What this adapter serializes: one bubble of text. */
export interface WechatPayload {
  text: string
}

/**
 * Send one payload.
 *
 * @param bot - the bot whose token signs the request.
 * @param payload - the serialized draft.
 * @param target - the chat to send to.
 * @param ctx - part index and the reply context.
 * @returns the published part.
 * @throws the platform's failure when the request is refused; the core classifies it through {@link WechatBot.classify}.
 */
export async function sendPayload(bot: WechatBot, payload: unknown, target: Target, _ctx: SendContext): Promise<SentPart> {
  const { text } = payload as WechatPayload
  const userId = parseChatId(target.chat.id)
  if (!userId) throw new Error('wechat: the target chat names no person')
  const referrer = readReferrer(target.referrer)
  const clientId = randomUUID()
  const answer = await bot.api.sendMessage({
    to_user_id: userId,
    client_id: clientId,
    message_type: MessageType.BOT,
    message_state: MessageState.FINISH,
    context_token: referrer?.contextToken,
    item_list: [{ type: ItemType.TEXT, text_item: { text } }],
  })
  const published: WechatReferrer = { userId, contextToken: referrer?.contextToken, receivedAt: Date.now() }
  return {
    id: answer.message_id ?? clientId,
    kind: 'text',
    time: Date.now(),
    referrer: published,
    raw: answer,
  }
}

/**
 * iLink offers no recall and no edit, so a part cannot be removed once the platform accepted it.
 *
 * @param _part - the published part.
 * @param _handle - its message.
 * @throws always: the platform has no delete route.
 */
export async function deletePart(_part: SentPart, _handle: MessageHandle): Promise<void> {
  throw new Error('wechat: the platform has no message recall')
}