import { describe, expect, it } from 'vitest'
import { WechatBotOptions } from '../src/options.ts'
import { wechatPlatform } from '../src/platform.ts'

/** An HTTP service answering one canned body per request, recording what it was asked. */
export function fakeHttp(bodies: unknown[], status = 200) {
  const calls: { url: string; init: unknown }[] = []
  const http = (async (url: string, init: unknown) => {
    calls.push({ url, init })
    const body = bodies.length > 1 ? bodies.shift() : bodies[0]
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  }) as never
  return { http, calls }
}

/** A stored bot record as the connector keeps it. */
export const storedBot = {
  id: 'bot-1' as never,
  platform: 'wechat',
  label: '我的微信',
  appId: '6abd789ed47e-im-bot',
  satoriId: 'wechat:6abd789ed47e-im-bot',
  options: {},
  enabled: true,
  access: { chats: [], users: [], writable: true },
  createdAt: 0,
  updatedAt: 0,
}

describe('wechatPlatform', () => {
  it('registers the wechat platform', () => {
    const platform = wechatPlatform(fakeHttp([{}]).http)
    expect(platform.id).toBe('wechat')
    expect(platform.options).toBe(WechatBotOptions)
    expect(platform.satoriId('bot-id')).toBe('wechat:bot-id')
  })

  it('resolves the stored options before configuring the adapter', () => {
    const platform = wechatPlatform(fakeHttp([{}]).http)
    const options = platform.options({})
    expect(options).toEqual({ baseUrl: 'https://ilinkai.weixin.qq.com/', typing: true })
  })

  it('passes credentials and options to the adapter', () => {
    const platform = wechatPlatform(fakeHttp([{}]).http)
    const config = platform.adapterConfig(storedBot as never, { baseUrl: 'https://region.example/', typing: false }, 'bot-token') as Record<string, unknown>
    expect(config).toMatchObject({
      appId: '6abd789ed47e-im-bot',
      secret: 'bot-token',
      baseUrl: 'https://region.example/',
      typing: false,
      transport: 'poll',
    })
  })
})