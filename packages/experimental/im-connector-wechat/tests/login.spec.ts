import { describe, expect, it } from 'vitest'
import { provisionBot } from '../src/login.ts'
import { fakeHttp } from './platform.spec.ts'

const options = { baseUrl: 'https://ilinkai.weixin.qq.com/', typing: true }

/** Collects what the person would see. */
function surface() {
  const notices: { message: string; url?: string }[] = []
  const prompts: string[] = []
  return {
    notices,
    prompts,
    notify: (notice: { message: string; url?: string }) => { notices.push(notice) },
    prompt: async (message: string) => {
      prompts.push(message)
      return '1234'
    },
  }
}

describe('provisionBot', () => {
  it('returns the token, owner and host of the login', async () => {
    const { http } = fakeHttp([
      { qrcode: 'handle', qrcode_img_content: 'https://weixin.qq.com/qr' },
      { status: 'scaned' },
      { status: 'confirmed', bot_token: 'token', ilink_bot_id: 'bot-id', ilink_user_id: 'owner', baseurl: 'https://region.example' },
    ])
    const person = surface()
    const provisioned = await provisionBot({ http, options, signal: new AbortController().signal, ...person })
    expect(provisioned).toEqual({
      appId: 'bot-id',
      secret: 'token',
      owner: 'owner',
      options: { baseUrl: 'https://region.example', typing: true },
    })
    expect(person.notices[0]).toMatchObject({ url: 'https://weixin.qq.com/qr' })
    expect(person.notices.some(notice => notice.message.includes('Confirm'))).toBe(true)
  })

  it('replaces an expired code and says so', async () => {
    const { http, calls } = fakeHttp([
      { qrcode: 'first', qrcode_img_content: 'https://weixin.qq.com/one' },
      { status: 'expired' },
      { qrcode: 'second', qrcode_img_content: 'https://weixin.qq.com/two' },
      { status: 'confirmed', bot_token: 'token', ilink_bot_id: 'bot-id' },
    ])
    const person = surface()
    const provisioned = await provisionBot({ http, options, signal: new AbortController().signal, ...person })
    expect(provisioned.appId).toBe('bot-id')
    expect(person.notices.map(notice => notice.url)).toEqual(['https://weixin.qq.com/one', 'https://weixin.qq.com/two'])
    expect(person.notices[1]?.message).toContain('expired')
    expect(calls.filter(call => call.url.includes('get_bot_qrcode'))).toHaveLength(2)
  })

  it('asks for the verification number through a prompt', async () => {
    const { http } = fakeHttp([
      { qrcode: 'handle', qrcode_img_content: 'x' },
      { status: 'need_verifycode' },
      { status: 'confirmed', bot_token: 'token', ilink_bot_id: 'bot-id' },
    ])
    const person = surface()
    await provisionBot({ http, options, signal: new AbortController().signal, ...person })
    expect(person.prompts).toHaveLength(1)
    expect(person.prompts[0]).toContain('verification number')
  })

  it('gives up when every code expires', async () => {
    const bodies: unknown[] = []
    for (let index = 0; index < 3; index++) {
      bodies.push({ qrcode: `handle-${index}`, qrcode_img_content: 'x' }, { status: 'expired' })
    }
    const { http } = fakeHttp(bodies)
    await expect(provisionBot({ http, options, signal: new AbortController().signal, ...surface() })).rejects.toMatchObject({ code: 'expired' })
  })
})