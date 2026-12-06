import { describe, expect, it } from 'vitest'
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import { clientVersion, fetchQrcode, parseAnswer, pollQrcode, resolveBaseUrl, WechatApi } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'
import { inbound } from './mount.ts'

/** An HTTP service answering one canned body per request, recording what it was asked. */
export function fakeHttp(bodies: unknown[], status = 200) {
  const calls: { url: string; init: unknown }[] = []
  const http = (async (url: string, init: unknown) => {
    calls.push({ url, init })
    const body = bodies.length > 1 ? bodies.shift() : bodies[0]
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  }) as unknown as Http
  return { http, calls }
}

describe('parseAnswer', () => {
  it('keeps a uint64 message id exact', () => {
    const raw = `{"msgs":[{"message_id":7483166028571021314,"from_user_id":"a"}]}`
    const answer = parseAnswer<{ msgs: { message_id: string }[] }>(raw)
    expect(answer.msgs[0]?.message_id).toBe('7483166028571021314')
  })

  it('leaves strings that look like ids alone', () => {
    const raw = `{"note":"\\"message_id\\": 1234567890123456789"}`
    expect(parseAnswer<{ note: string }>(raw).note).toContain('1234567890123456789')
  })

  it('keeps ordinary numbers as numbers', () => {
    expect(parseAnswer<{ ret: number }>('{"ret":0}').ret).toBe(0)
  })
})

describe('clientVersion', () => {
  it('encodes 0x00MMNNPP', () => {
    expect(clientVersion('1.0.11')).toBe(0x0001000b)
    expect(clientVersion('0.0.0')).toBe(0)
  })
})

describe('resolveBaseUrl', () => {
  it('adds the trailing slash once', () => {
    expect(resolveBaseUrl({ baseUrl: 'https://ilinkai.weixin.qq.com' })).toBe('https://ilinkai.weixin.qq.com/')
    expect(resolveBaseUrl({ baseUrl: 'https://ilinkai.weixin.qq.com/' })).toBe('https://ilinkai.weixin.qq.com/')
  })
})

describe('WechatApi', () => {
  it('signs every authenticated request', () => {
    const api = new WechatApi(fakeHttp([{}]).http, {
      appId: 'bot-id', secret: 'token', baseUrl: 'https://ilinkai.weixin.qq.com/', clientVersion: '1.0.11', botAgent: 'test',
    })
    const headers = api.headers()
    expect(headers.Authorization).toBe('Bearer token')
    expect(headers.AuthorizationType).toBe('ilink_bot_token')
    expect(headers['iLink-App-Id']).toBe('bot')
    expect(headers['iLink-App-ClientVersion']).toBe(String(0x0001000b))
    expect(headers['X-WECHAT-UIN']).toMatch(/^[A-Za-z0-9+/]+=*$/)
  })

  it('sends base_info with every body', async () => {
    const { http, calls } = fakeHttp([{ ret: 0 }])
    const api = new WechatApi(http, {
      appId: 'bot-id', secret: 'token', baseUrl: 'https://ilinkai.weixin.qq.com/', clientVersion: '1.0.0', botAgent: 'dsh',
    })
    await api.notify('start')
    const init = calls[0]?.init as { data: Record<string, unknown> }
    expect(init.data).toMatchObject({ base_info: { channel_version: '1.0.0', bot_agent: 'dsh' } })
  })

  it('sends one text message', async () => {
    const { http, calls } = fakeHttp([{ ret: 0, message_id: '42' }])
    const api = new WechatApi(http, {
      appId: 'bot-id', secret: 'token', baseUrl: 'https://ilinkai.weixin.qq.com/', clientVersion: '1.0.0', botAgent: 'dsh',
    })
    await api.sendMessage({
      to_user_id: 'person', client_id: 'c', message_type: 2, message_state: 2, context_token: 'ctx',
      item_list: [{ type: 1, text_item: { text: 'hi' } }],
    })
    const init = calls[0]?.init as { data: { msg: Record<string, unknown> } }
    expect(init.data.msg).toMatchObject({
      to_user_id: 'person', message_type: 2, message_state: 2, context_token: 'ctx',
      item_list: [{ type: 1, text_item: { text: 'hi' } }],
    })
  })

  it('raises a non-zero ret', async () => {
    const { http } = fakeHttp([{ ret: 5, errmsg: 'refused' }])
    const api = new WechatApi(http, {
      appId: 'bot-id', secret: 'token', baseUrl: 'https://ilinkai.weixin.qq.com/', clientVersion: '1.0.0', botAgent: 'dsh',
    })
    await expect(api.sendMessage({ to_user_id: 'p', client_id: 'c', message_type: 2, message_state: 2, item_list: [] })).rejects.toThrow('ret=5')
  })

  it('answers an empty page when the poll times out', async () => {
    const http = (async () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    }) as unknown as Http
    const api = new WechatApi(http, {
      appId: 'bot-id', secret: 'token', baseUrl: 'https://ilinkai.weixin.qq.com/', clientVersion: '1.0.0', botAgent: 'dsh',
    })
    const answer = await api.getUpdates('cursor', new AbortController().signal, 10)
    expect(answer).toMatchObject({ msgs: [], get_updates_buf: 'cursor' })
  })
})

describe('login routes', () => {
  it('reads the QR content', async () => {
    const { http, calls } = fakeHttp([{ qrcode: 'handle', qrcode_img_content: 'https://weixin.qq.com/x' }])
    const code = await fetchQrcode(http, 'https://ilinkai.weixin.qq.com', '3', new AbortController().signal)
    expect(code).toEqual({ qrcode: 'handle', content: 'https://weixin.qq.com/x' })
    expect(calls[0]?.url).toContain('get_bot_qrcode?bot_type=3')
  })

  it('passes the verification number', async () => {
    const { http, calls } = fakeHttp([{ status: 'confirmed', bot_token: 't', ilink_bot_id: 'id' }])
    const answer = await pollQrcode(http, 'https://ilinkai.weixin.qq.com', 'handle', '1234', new AbortController().signal)
    expect(answer.status).toBe('confirmed')
    expect(calls[0]?.url).toContain('verify_code=1234')
  })
})

describe('inbound fixture', () => {
  it('matches the protocol shape the tests rely on', () => {
    expect(inbound().item_list).toEqual([{ type: 1, text_item: { text: 'hi' } }])
  })
})