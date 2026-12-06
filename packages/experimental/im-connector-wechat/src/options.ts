/**
 * Options of one WeChat bot: what the connector stores besides its credentials.
 *
 * The credentials themselves are the platform's — `appId` is `ilink_bot_id`, the secret is the bot token — so the
 * options only carry what a person may change afterwards.
 *
 * @module @deepseek-ai/dsh-im-connector-wechat/options
 */

import z from '@deepseek-ai/schemastery'
import { DEFAULT_BASE_URL } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'

/** Options of one WeChat bot. */
export interface WechatBotOptions {
  /** iLink host the bot belongs to; the login answer may name a regional one. */
  baseUrl: string
  /** Show a typing indicator while an answer is produced. */
  typing: boolean
}

/** Schema of {@link WechatBotOptions}, resolving a stored bot's options when it starts. */
export const WechatBotOptions: z<Record<string, unknown>, WechatBotOptions> = z.object({
  baseUrl: z.string().role('url').default(DEFAULT_BASE_URL).description('机器人所属的 iLink 服务地址。'),
  typing: z.boolean().default(true).description('处理消息时发送“正在输入”状态。'),
}).description('微信机器人设置')