/**
 * WeChat bot adapter: personal WeChat through the `微信 ClawBot` plugin and its iLink bot API, single chats only,
 * text messages over an outbound long-poll.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat
 */

import { WechatBot } from './bot.ts'

export * from './config.ts'
export * from './api.ts'
export * from './errors.ts'
export * from './decode.ts'
export * from './send.ts'
export * from './login.ts'
export * from './bot.ts'
export { createTextMode, MAX_TEXT_CHARS, splitBubbles, type WechatTypes } from './modes/text.ts'

export { WechatBot }
export default WechatBot