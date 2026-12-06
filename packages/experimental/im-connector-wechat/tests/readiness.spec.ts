import { describe, expect, it } from 'vitest'
import { checkBot } from '../src/readiness.ts'
import { fakeHttp } from './platform.spec.ts'

const options = { baseUrl: 'https://ilinkai.weixin.qq.com/', typing: true }

describe('checkBot', () => {
  it('is ready when the platform accepts the token', async () => {
    const { http, calls } = fakeHttp([{ ret: 0 }])
    const readiness = await checkBot({ appId: 'bot-id', secret: 'token', options, http, signal: new AbortController().signal })
    expect(readiness).toEqual({ kind: 'ready' })
    expect(calls.map(call => call.url)).toEqual([
      'https://ilinkai.weixin.qq.com/ilink/bot/msg/notifystart',
      'https://ilinkai.weixin.qq.com/ilink/bot/msg/notifystop',
    ])
  })

  it('reports a refused token as a credentials issue', async () => {
    const { http } = fakeHttp(['refused'], 401)
    const readiness = await checkBot({ appId: 'bot-id', secret: 'stale', options, http, signal: new AbortController().signal })
    expect(readiness).toMatchObject({ kind: 'incomplete', issues: [{ code: 'credentials' }] })
  })

  it('reports an unreachable platform as unknown', async () => {
    const http = (async () => {
      throw Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' })
    }) as never
    const readiness = await checkBot({ appId: 'bot-id', secret: 'token', options, http, signal: new AbortController().signal })
    expect(readiness).toMatchObject({ kind: 'unknown' })
  })
})