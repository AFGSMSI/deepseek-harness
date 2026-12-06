/** The `wechat` platform registration the plugin hands to `ctx.imConnector`. */
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import WechatBot, { type WechatConfig } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'
import type { ImConnectorPlatform } from '@deepseek-ai/dsh-im-connector'
import { provisionBot } from './login.ts'
import { WechatBotOptions } from './options.ts'
import { checkBot } from './readiness.ts'

/** Id of the platform registration and of its bots' `platform` field. */
export const PLATFORM_ID = 'wechat'

/** `bot_agent` every request of the connector's own checks carries. */
const BOT_AGENT = 'deepseek-harness-im-connector-wechat'

/**
 * The `wechat` platform registration.
 * @param http - the HTTP service, normally `ctx.http`.
 * @returns the registration `ctx.imConnector.registerPlatform` takes.
 */
export function wechatPlatform(http: Http): ImConnectorPlatform<WechatBotOptions> {
  return {
    id: PLATFORM_ID,
    options: WechatBotOptions,
    adapter: WechatBot,
    satoriId: appId => `wechat:${appId}`,
    adapterConfig(bot, options, secret): Partial<WechatConfig> {
      return {
        appId: bot.appId,
        secret,
        baseUrl: options.baseUrl,
        typing: options.typing,
        transport: 'poll',
        botAgent: BOT_AGENT,
      }
    },
    async provision(session) {
      return await provisionBot({
        http,
        options: session.options,
        signal: session.signal,
        notify: notice => session.notify(notice),
        prompt: message => session.prompt({ kind: 'text', message }),
      })
    },
    check: (bot, options, secret, signal) => checkBot({ appId: bot.appId, secret, options, http, signal }),
  }
}