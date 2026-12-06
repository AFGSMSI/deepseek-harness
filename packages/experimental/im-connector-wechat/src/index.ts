/**
 * `@deepseek-ai/dsh-im-connector-wechat` — personal WeChat bots for the IM connector. The plugin registers the
 * `wechat` platform with `ctx.imConnector`: each bot runs one `@deepseek-ai/cordis-plugin-im-adapter-wechat` instance
 * (`wechat:<ilink_bot_id>`), a new bot is created when the human scans a QR code with the WeChat `微信 ClawBot` plugin,
 * and a readiness check reports whether the platform still accepts the bot's token.
 *
 * Contract:
 * - **Options.** A bot's options are {@link WechatBotOptions}; the adapter's other settings keep their defaults.
 * - **Provisioning.** `provision` runs the QR login (`login.ts`): every code is one notice carrying its content as the
 *   URL to open, an expired code is replaced up to `MAX_CODES` times, and the verification number the phone shows is a
 *   `text` prompt. The bot's owner is the scanning account and its `baseUrl` is the host the login answered with.
 * - **Readiness.** `check` reports the issues of `readiness.ts`.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import z from '@deepseek-ai/schemastery'
import { wechatPlatform } from './platform.ts'

export type { WechatBotOptions } from './options.ts'
export { WechatLoginError, type WechatLoginErrorCode } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'
export type { ProvisionOptions } from './login.ts'
export type { ReadinessRequest } from './readiness.ts'

export const name = 'im-connector-wechat'
export const inject = ['imConnector', 'http']

/** The plugin has no configuration. */
export interface Config {}

export const Config: z<Config> = z.object({})

/**
 * Register the `wechat` platform with the IM connector until the plugin is disposed.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.imConnector.registerPlatform(wechatPlatform(ctx.http)), 'imConnector.registerPlatform(wechat)')
}