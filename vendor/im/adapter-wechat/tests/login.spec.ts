import { describe, expect, it } from 'vitest'
import { loginByQrcode, WechatLoginError } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'
import { fakeHttp } from './api.spec.ts'

/** A run whose polls answer the given statuses in order. */
async function login(statuses: unknown[], options: { verify?: () => Promise<string>; timeoutMs?: number } = {}) {
  const { http, calls } = fakeHttp([{ qrcode: 'handle', qrcode_img_content: 'https://weixin.qq.com/qr' }, ...statuses])
  const codes: string[] = []
  const result = await loginByQrcode({
    http,
    signal: new AbortController().signal,
    onQrcode: content => codes.push(content),
    ...options.verify ? { readVerifyCode: options.verify } : {},
    ...options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs },
    delay: async () => {},
  })
  return { result, codes, calls }
}

describe('loginByQrcode', () => {
  it('returns the token once confirmed', async () => {
    const { result, codes } = await login([
      { status: 'wait' },
      { status: 'scaned' },
      { status: 'confirmed', bot_token: 'bot-token', ilink_bot_id: 'bot-id', ilink_user_id: 'owner', baseurl: 'https://region.example' },
    ])
    expect(codes).toEqual(['https://weixin.qq.com/qr'])
    expect(result).toEqual({ appId: 'bot-id', token: 'bot-token', owner: 'owner', baseUrl: 'https://region.example' })
  })

  it('falls back to the configured host when the answer names none', async () => {
    const { result } = await login([{ status: 'confirmed', bot_token: 't', ilink_bot_id: 'id' }])
    expect(result.baseUrl).toBe('https://ilinkai.weixin.qq.com/')
  })

  it('reports an expired code', async () => {
    await expect(login([{ status: 'expired' }])).rejects.toMatchObject({ code: 'expired' })
  })

  it('reports an account that already bound a bot', async () => {
    await expect(login([{ status: 'binded_redirect' }])).rejects.toMatchObject({ code: 'bound' })
  })

  it('asks for the verification number and retries it', async () => {
    const answers = ['1234']
    const { result } = await login([
      { status: 'need_verifycode' },
      { status: 'scaned' },
      { status: 'confirmed', bot_token: 't', ilink_bot_id: 'id' },
    ], { verify: async () => answers.shift() ?? '' })
    expect(result.appId).toBe('id')
  })

  it('refuses a code asking for digits when no surface answers', async () => {
    await expect(login([{ status: 'need_verifycode' }])).rejects.toMatchObject({ code: 'protocol' })
  })

  it('gives up after the run budget', async () => {
    const error = await login([{ status: 'wait' }, { status: 'wait' }], { timeoutMs: -1 }).catch(caught => caught)
    expect(error).toBeInstanceOf(WechatLoginError)
    expect(error.code).toBe('timeout')
  })

  it('throws the signal reason when withdrawn', async () => {
    const controller = new AbortController()
    const { http } = fakeHttp([{ qrcode: 'handle', qrcode_img_content: 'x' }, { status: 'wait' }])
    const run = loginByQrcode({
      http,
      signal: controller.signal,
      onQrcode: () => controller.abort(new Error('withdrawn')),
      delay: async () => {},
    })
    await expect(run).rejects.toThrow('withdrawn')
  })
})