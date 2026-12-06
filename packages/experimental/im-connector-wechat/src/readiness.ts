/**
 * Readiness of one WeChat bot: whether the platform still accepts its token.
 *
 * iLink has no application console to inspect — the platform issues the token and nothing else — so the only thing a
 * check can decide is whether the token is still valid. It asks with the `notifystart` route, which is the same
 * authentication a poll needs and carries no message, then withdraws the notice with `notifystop` so a bot that is not
 * running is not left claiming otherwise.
 *
 * Issue codes:
 *
 * - `credentials` — the platform refuses the bot token; the account must scan again.
 * - `unreachable` — the platform could not be reached, so nothing is known about the token.
 *
 * @module @deepseek-ai/dsh-im-connector-wechat/readiness
 */

import type { Http } from '@deepseek-ai/cordis-plugin-http'
import { WechatApi } from '@deepseek-ai/cordis-plugin-im-adapter-wechat'
import type { ImBotReadiness } from '@deepseek-ai/dsh-im-connector'
import type { WechatBotOptions } from './options.ts'

/** What {@link checkBot} inspects. */
export interface ReadinessRequest {
  /** The bot's `ilink_bot_id`. */
  appId: string
  /** Its bot token. */
  secret: string
  /** Its options. */
  options: WechatBotOptions
  /** The HTTP service. */
  http: Http
  /** Aborts the check. */
  signal: AbortSignal
}

/**
 * Inspect one bot's token.
 *
 * @param request - its credentials and the transport.
 * @returns `ready` when the platform accepts the token, `incomplete` with a `credentials` issue when it refuses it, and
 *   `unknown` when the platform could not be reached.
 * @throws the signal's reason when it is aborted.
 */
export async function checkBot(request: ReadinessRequest): Promise<ImBotReadiness> {
  const api = new WechatApi(request.http, {
    appId: request.appId,
    secret: request.secret,
    baseUrl: request.options.baseUrl,
    clientVersion: '1.0.0',
    botAgent: 'deepseek-harness-im-connector-wechat',
  })
  try {
    await api.notify('start', request.signal)
  } catch (error) {
    request.signal.throwIfAborted()
    const message = error instanceof Error ? error.message : String(error)
    if (/HTTP (401|403)\b/.test(message)) {
      return {
        kind: 'incomplete',
        issues: [{
          code: 'credentials',
          message: 'The WeChat bot token is refused; connect the account again by scanning a new QR code.',
        }],
      }
    }
    return { kind: 'unknown', error: message }
  }
  // The notice is only the probe: withdraw it so a stopped bot does not hold it.
  await api.notify('stop', request.signal).catch(() => {})
  return { kind: 'ready' }
}