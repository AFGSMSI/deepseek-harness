/**
 * The QR login of one bot, driven through the connector's provisioning surface: the person scans a code the platform
 * issues, confirms on the phone, and the answer's bot token becomes the bot's secret.
 *
 * One code lives about five minutes and a run may outlive it — the person walks away, comes back, scans again — so an
 * expired code is replaced and the person is told to scan the new one, up to {@link MAX_CODES} codes per run.
 *
 * @module @deepseek-ai/dsh-im-connector-wechat/login
 */

import { setTimeout as sleep } from 'node:timers/promises'
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import { loginByQrcode, WechatLoginError } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'
import type { ImProvisioned } from '@deepseek-ai/dsh-im-connector'
import type { WechatBotOptions } from './options.ts'

/** Codes one provisioning run may hand out before it gives up. */
export const MAX_CODES = 3

/** What {@link provisionBot} reaches the platform and the person with. */
export interface ProvisionOptions {
  /** The HTTP service. */
  http: Http
  /** The bot's options as the schema resolved them. */
  options: WechatBotOptions
  /** Aborts the run. */
  signal: AbortSignal
  /** Tells the person what to do next. */
  notify(notice: { message: string; url?: string }): void
  /**
   * Asks for the digits the phone shows.
   * @param message - what to ask.
   * @returns the typed digits.
   */
  prompt(message: string): Promise<string>
}

/**
 * Run one login, replacing an expired code.
 *
 * @param request - the transport, the options and the person's surface.
 * @returns the bot's platform id, token, owner and the host it belongs to.
 * @throws {@link WechatLoginError} when the person declines, the platform blocks the account, or every code expired;
 *   the signal's reason when the run is withdrawn.
 */
export async function provisionBot(request: ProvisionOptions): Promise<ImProvisioned> {
  const { signal } = request
  for (let attempt = 1; attempt <= MAX_CODES; attempt++) {
    try {
      const result = await loginByQrcode({
        http: request.http,
        baseUrl: request.options.baseUrl,
        signal,
        onQrcode: (content) => {
          request.notify({
            message: attempt === 1
              ? 'Scan the QR code with WeChat (我 → 设置 → 插件 → 微信 ClawBot), or open the link on the phone, to connect this bot.'
              : 'The previous code expired. Scan the new QR code with WeChat to continue.',
            url: content,
          })
        },
        onStatus: (status) => {
          if (status === 'scaned') request.notify({ message: 'Scanned. Confirm the connection on the phone.' })
        },
        readVerifyCode: retry => request.prompt(retry
          ? 'The number was refused. Enter the verification number the phone shows.'
          : 'Enter the verification number the phone shows to finish the login.'),
        delay: async (ms, signal) => {
          await sleep(ms, undefined, { signal }).catch(() => { signal.throwIfAborted() })
        },
      })
      return {
        appId: result.appId,
        secret: result.token,
        owner: result.owner,
        options: { baseUrl: result.baseUrl, typing: request.options.typing },
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof WechatLoginError && error.code === 'expired' && attempt < MAX_CODES) continue
      throw error
    }
  }
  throw new WechatLoginError('expired', `No QR code was confirmed in ${MAX_CODES} attempts.`)
}