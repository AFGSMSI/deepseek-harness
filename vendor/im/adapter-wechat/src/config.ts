/**
 * Configuration of the WeChat bot adapter.
 *
 * The adapter talks to the iLink bot API of WeChat's own `微信 ClawBot` plugin (微信 → 设置 → 插件): a personal
 * account scans one QR code, the platform issues a bot token, and the bot exchanges messages over an outbound
 * long-poll, so no public callback URL is needed. Chats are single (`direct`) only — iLink has no group surface.
 *
 * - `transport: 'poll' | 'none'` — `'none'` runs the adapter as a REST-only client without polling for messages.
 * - `appId` is the platform's `ilink_bot_id`, `secret` its bot token; both come from the QR login.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat/config
 */

import z from '@deepseek-ai/schemastery'

/** Production host of the iLink bot API. */
export const DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com/'

/** `bot_type` the QR login asks for; `3` is the personal-account bot of 微信 ClawBot. */
export const DEFAULT_BOT_TYPE = '3'

/** Value of the `iLink-App-Id` header: the protocol only serves the `bot` application. */
export const ILINK_APP_ID = 'bot'

/**
 * Poll settings of the message transport.
 */
export interface PollConfig {
  /** Long-poll hold of one `getupdates` request; the server answers earlier when a message arrives. */
  timeoutMs: number
  /** Wait after a failed poll before the next attempt. */
  retryMs: number
}

export const PollConfig: z<PollConfig> = z.object({
  timeoutMs: z.natural().role('ms').default(35000).description('单次长轮询的等待时长。'),
  retryMs: z.natural().role('ms').default(2000).description('轮询失败后的重试间隔。'),
}).description('消息轮询设置')

/** Adapter configuration. */
export interface WechatConfig {
  /** The platform's `ilink_bot_id`; also the `wechat:<appId>` bot id. */
  appId: string
  /** Bot token issued by the QR login. */
  secret: string
  /** iLink API base URL; the login answer may name a regional host. */
  baseUrl: string
  /** `bot_type` of a QR login this adapter would start. */
  botType: string
  /** `iLink-App-ClientVersion` header, encoded as `0x00MMNNPP`. */
  clientVersion: string
  /** `bot_agent` of every request: identifies this adapter to the platform. */
  botAgent: string
  /** Send a typing indicator while an answer is being produced. */
  typing: boolean
  /** `'poll'` runs the long-poll transport; `'none'` is REST-only. */
  transport: 'poll' | 'none'
  /** Long-poll settings. */
  poll: PollConfig
}

export const Config: z<WechatConfig> = z.object({
  appId: z.string().required().description('机器人 iLink bot id。'),
  secret: z.string().role('secret').required().description('机器人 bot token。'),
  baseUrl: z.string().role('url').default(DEFAULT_BASE_URL).description('iLink API 地址。'),
  botType: z.string().default(DEFAULT_BOT_TYPE).description('扫码登录使用的 bot_type。'),
  clientVersion: z.string().default('1.0.0').description('客户端版本号，用于 iLink-App-ClientVersion 请求头。'),
  botAgent: z.string().default('deepseek-harness/0.0.0').description('请求中标识本适配器的 bot_agent。'),
  typing: z.boolean().default(true).description('处理消息时发送“正在输入”状态。'),
  transport: z.union(['poll', 'none'] as const).default('poll').description('入站传输方式。'),
  poll: PollConfig,
}).description('微信机器人适配器设置')

/**
 * The `iLink-App-ClientVersion` header value of a dotted version: `0x00MMNNPP`, high byte fixed to zero.
 *
 * @param version - dotted version, e.g. `1.0.11`.
 * @returns the encoded uint32.
 */
export function clientVersion(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(part => Number.parseInt(part, 10) || 0)
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff)
}

/**
 * The base URL with the trailing slash `URL` resolution relies on.
 *
 * @param config - adapter configuration.
 * @returns base URL ending in `/`.
 */
export function resolveBaseUrl(config: Pick<WechatConfig, 'baseUrl'>): string {
  return config.baseUrl.replace(/\/?$/, '/')
}