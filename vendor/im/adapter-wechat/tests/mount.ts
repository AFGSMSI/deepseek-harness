/** Shared offline mount of the WeChat adapter for the specs. */
import { afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import WechatBot, { Config, type WechatConfig } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

export async function mountWechat(input: Partial<WechatConfig> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  ctx.on('http/fetch', () => {
    throw new Error('unexpected network request')
  })
  const config: WechatConfig = Config({ appId: '6abd789ed47e-im-bot', secret: 'bot-token', transport: 'none', ...input } as WechatConfig)
  await ctx.plugin(WechatBot, config)
  return ctx.bots[0] as WechatBot
}

/** One inbound message body, as `getupdates` carries it. */
export function inbound(overrides: Record<string, unknown> = {}) {
  return {
    message_id: '7483166028571021314',
    from_user_id: 'o9cq804HvoVIZw08TmFbil4rg2b8@im.wechat',
    to_user_id: '6abd789ed47e@im.bot',
    message_type: 1,
    message_state: 2,
    context_token: 'ctx-token',
    create_time: 1765000000,
    item_list: [{ type: 1, text_item: { text: 'hi' } }],
    ...overrides,
  }
}