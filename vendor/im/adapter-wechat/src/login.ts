/**
 * The QR login of one WeChat bot: the flow a person runs once per account, from the connector's "add bot" dialog or from
 * `login()` in this package's public exports.
 *
 * The platform serves a QR code whose content is a URL, not an image: the caller renders the content itself (the
 * connector shows the URL, a terminal prints an ASCII code, a page draws a canvas). Scanning it on the phone authorizes
 * the account, and the code can ask for a verification number the phone displays — that is what `readVerifyCode`
 * answers.
 *
 * States of `get_qrcode_status`: `wait` (nobody scanned yet), `scaned` (scanned, waiting for the phone's confirmation),
 * `need_verifycode` (the phone shows digits), `expired` (this code is spent; ask for a new one), `verify_code_blocked`
 * (too many wrong digits), `scaned_but_redirect` (poll another regional host), `binded_redirect` (this account already
 * bound a bot), `confirmed` (the answer carries `bot_token` and `ilink_bot_id`).
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat/login
 */

import { fetchQrcode, pollQrcode, type QrcodeStatusAnswer, type WechatHttp } from './api.ts'
import { DEFAULT_BASE_URL, DEFAULT_BOT_TYPE } from './config.ts'

/** Why a login ended without a bot token. */
export type WechatLoginErrorCode =
  /** The person declined on the phone. */
  | 'denied'
  /** The QR code expired before the scan completed; a new code is needed. */
  | 'expired'
  /** Too many wrong verification numbers. */
  | 'blocked'
  /** The account already bound a bot to this WeChat plugin. */
  | 'bound'
  /** The platform answered something this flow cannot continue from. */
  | 'protocol'
  /** No answer arrived within `timeoutMs`. */
  | 'timeout'

/** A login that ended without a bot token. */
export class WechatLoginError extends Error {
  override name = 'WechatLoginError'

  constructor(readonly code: WechatLoginErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

/** What one login run needs. */
export interface QrLoginOptions {
  /** The HTTP service. */
  http: WechatHttp
  /** Host the login starts on; a status answer may move it. */
  baseUrl?: string | undefined
  /** `bot_type` of the code; `3` is a personal account. */
  botType?: string | undefined
  /** Cancels the run; its reason rejects the promise. */
  signal: AbortSignal
  /**
   * Receives the content the QR image encodes, once per code.
   * @param content - the URL a phone opens when it scans the rendered code.
   */
  onQrcode(content: string): void
  /** Receives every status change, for progress display. */
  onStatus?(status: string): void
  /**
   * Answers the digits the phone shows for a `need_verifycode` status.
   * @param retry - whether an earlier number was already refused.
   * @returns the digits.
   * @throws when the person declines; that reason rejects the login.
   */
  readVerifyCode?(retry: boolean): Promise<string>
  /** Wait between polls after a failed request. */
  delay?(ms: number, signal: AbortSignal): Promise<void>
  /** Current time in epoch milliseconds. */
  now?(): number
  /** Longest whole run before it gives up, default 5 minutes. */
  timeoutMs?: number | undefined
  /** Hold of one status poll, default 35 s. */
  pollTimeoutMs?: number | undefined
}

/** The bot one login produced. */
export interface QrLoginResult {
  /** `ilink_bot_id`: the platform application id. */
  appId: string
  /** Bot token: the bot's secret. */
  token: string
  /** `ilink_user_id` of the person who scanned. */
  owner?: string | undefined
  /** Host the bot belongs to; a send must use it. */
  baseUrl: string
}

/** Default whole-run budget of one login. */
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000
/** Wait between polls after a transport failure. */
const RETRY_MS = 2000
/** Longest run of verification attempts before the code is refused. */
const VERIFY_ATTEMPTS = 3

/**
 * Run one QR login.
 *
 * @param options - the transport, the code type and the person's surface.
 * @returns the bot token and its identity.
 * @throws {@link WechatLoginError} with the reason of an ended login; the signal's reason when it is aborted.
 */
export async function loginByQrcode(options: QrLoginOptions): Promise<QrLoginResult> {
  const { signal } = options
  const now = options.now ?? Date.now
  const delay = options.delay ?? (async (ms, signal) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms)
      signal.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(signal.reason)
      }, { once: true })
    })
  })
  const startedAt = now()
  const budget = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let host = options.baseUrl ?? DEFAULT_BASE_URL
  const code = await fetchQrcode(options.http, host, options.botType ?? DEFAULT_BOT_TYPE, signal)
  options.onQrcode(code.content)

  let verifyCode: string | undefined
  let attempts = 0
  for (;;) {
    signal.throwIfAborted()
    if (now() - startedAt >= budget) throw new WechatLoginError('timeout', 'The WeChat login was not confirmed in time.')
    let answer: QrcodeStatusAnswer
    try {
      answer = await pollQrcode(options.http, host, code.qrcode, verifyCode, signal, options.pollTimeoutMs)
    } catch {
      signal.throwIfAborted()
      await delay(RETRY_MS, signal)
      continue
    }
    const status = answer.status ?? 'wait'
    if (status !== 'wait') options.onStatus?.(status)
    switch (status) {
      case 'wait':
      case 'scaned':
        verifyCode = undefined
        continue
      case 'scaned_but_redirect': {
        if (answer.redirect_host) host = `https://${answer.redirect_host}`
        continue
      }
      case 'need_verifycode': {
        if (!options.readVerifyCode) {
          throw new WechatLoginError('protocol', 'The login asks for the verification number the phone shows.')
        }
        if (++attempts > VERIFY_ATTEMPTS) throw new WechatLoginError('blocked', 'Too many wrong verification numbers.')
        verifyCode = (await options.readVerifyCode(attempts > 1)).trim()
        continue
      }
      case 'expired':
        throw new WechatLoginError('expired', 'The QR code expired before it was scanned.')
      case 'verify_code_blocked':
        throw new WechatLoginError('blocked', 'The platform blocked further verification attempts.')
      case 'binded_redirect':
        throw new WechatLoginError('bound', 'This WeChat account already bound a bot to the plugin.')
      case 'confirmed': {
        if (!answer.bot_token || !answer.ilink_bot_id) {
          throw new WechatLoginError('protocol', 'The login was confirmed without a bot token.')
        }
        return {
          appId: answer.ilink_bot_id,
          token: answer.bot_token,
          owner: answer.ilink_user_id,
          baseUrl: answer.baseurl?.trim() || host,
        }
      }
      default:
        throw new WechatLoginError('protocol', `The login answered an unknown status: ${status}`)
    }
  }
}