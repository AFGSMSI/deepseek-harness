/**
 * The iLink bot API client: request shape, headers, message bodies and the QR login of WeChat's own `微信 ClawBot`
 * plugin.
 *
 * Every authenticated route is a JSON `POST` under `/ilink/bot/` against the bot's token; the login routes are the two
 * exceptions from that scheme — `get_bot_qrcode` is a `POST`, `get_qrcode_status` a `GET` — and neither carries the
 * token, because the token is what they issue.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat/api
 */

import { randomBytes } from 'node:crypto'
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import { clientVersion, ILINK_APP_ID, resolveBaseUrl } from './config.ts'

/** Item kinds of one message (`item_list[].type`). */
export const ItemType = {
  NONE: 0,
  TEXT: 1,
  IMAGE: 2,
  VOICE: 3,
  FILE: 4,
  VIDEO: 5,
} as const

/** Who wrote a message (`message_type`). */
export const MessageType = {
  NONE: 0,
  USER: 1,
  BOT: 2,
} as const

/** Delivery state of a message (`message_state`); only `FINISH` is complete. */
export const MessageState = {
  NEW: 0,
  GENERATING: 1,
  FINISH: 2,
} as const

/** Typing indicator states of `sendtyping`. */
export const TypingStatus = {
  TYPING: 1,
  CANCEL: 2,
} as const

/** One item of a message body; only the field of its own `type` is set. */
export interface MessageItem {
  type: number
  text_item?: { text?: string } | undefined
  image_item?: { url?: string; aeskey?: string; mid_size?: number } | undefined
  voice_item?: { text?: string; url?: string; duration?: number } | undefined
  file_item?: { file_name?: string; url?: string; size?: number } | undefined
  video_item?: { url?: string; duration?: number } | undefined
}

/** One inbound message of `getupdates`. */
export interface WechatMessage {
  /** Platform message id; a uint64 kept as a decimal string. */
  message_id?: string | undefined
  from_user_id?: string | undefined
  to_user_id?: string | undefined
  /** `MessageType`: 1 from a person, 2 from a bot. */
  message_type?: number | undefined
  /** `MessageState`. */
  message_state?: number | undefined
  /** Conversation handle a reply must echo back. */
  context_token?: string | undefined
  /** Creation time in seconds. */
  create_time?: number | undefined
  item_list?: MessageItem[] | undefined
}

/** Answer of `getupdates`. */
export interface UpdatesAnswer {
  ret?: number | undefined
  errmsg?: string | undefined
  /** Messages of this poll; empty when the long-poll timed out. */
  msgs?: WechatMessage[] | undefined
  /** Opaque cursor of the next poll. */
  get_updates_buf?: string | undefined
}

/** One message the bot sends. */
export interface OutboundMessage {
  to_user_id: string
  client_id: string
  message_type: number
  message_state: number
  context_token?: string | undefined
  item_list: MessageItem[]
}

/** Answer of `sendmessage`. */
export interface SendAnswer {
  ret?: number | undefined
  errmsg?: string | undefined
  /** Platform message id of the sent message. */
  message_id?: string | undefined
}

/** Answer of `get_bot_qrcode`. */
export interface QrcodeAnswer {
  qrcode?: string | undefined
  /** Content the QR code image encodes: the URL a phone opens. */
  qrcode_img_content?: string | undefined
}

/** Answer of `get_qrcode_status`. */
export interface QrcodeStatusAnswer {
  /** `wait` | `scaned` | `need_verifycode` | `expired` | `verify_code_blocked` | `scaned_but_redirect` | `binded_redirect` | `confirmed`. */
  status?: string | undefined
  /** Bot token, once `confirmed`. */
  bot_token?: string | undefined
  /** Bot id, once `confirmed`. */
  ilink_bot_id?: string | undefined
  /** Id of the WeChat account that scanned, once `confirmed`. */
  ilink_user_id?: string | undefined
  /** Regional API host the bot belongs to, when the login answer names one. */
  baseurl?: string | undefined
  /** Regional host a status poll must switch to (`scaned_but_redirect`). */
  redirect_host?: string | undefined
}

/** The HTTP surface the client needs; `ctx.http` of `cordis-plugin-http` satisfies it. */
export type WechatHttp = Http

/**
 * The client of one bot: base URL, token and the headers every route shares.
 */
export class WechatApi {
  /** Bot id, i.e. `ilink_bot_id`. */
  readonly id: string

  /** Base URL actually used, ending in `/`. */
  baseUrl: string

  /**
   * @param http - the HTTP service.
   * @param config - the bot's credentials and client identity.
   */
  constructor(
    readonly http: WechatHttp,
    readonly config: { appId: string; secret: string; baseUrl: string; clientVersion: string; botAgent: string },
  ) {
    this.id = config.appId
    this.baseUrl = resolveBaseUrl(config)
  }

  /**
   * Headers of one authenticated request. `X-WECHAT-UIN` is the base64 of a random uint32, which the platform reads as a
   * per-request client nonce.
   */
  headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      AuthorizationType: 'ilink_bot_token',
      'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf-8').toString('base64'),
      'iLink-App-Id': ILINK_APP_ID,
      'iLink-App-ClientVersion': String(clientVersion(this.config.clientVersion)),
      Authorization: `Bearer ${this.config.secret}`,
    }
  }

  /** The `base_info` every body carries. */
  baseInfo(): { channel_version: string; bot_agent: string } {
    return { channel_version: this.config.clientVersion, bot_agent: this.config.botAgent }
  }

  /**
   * One JSON `POST` under the authenticated routes.
   * @param endpoint - route below the base URL, e.g. `ilink/bot/getupdates`.
   * @param body - body fields; `base_info` is added here.
   * @param signal - cancels the request.
   * @returns the decoded answer.
   * @throws when the transport fails or the answer is not JSON.
   */
  async post<T>(endpoint: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const url = new URL(endpoint, this.baseUrl).href
    const init: Http.RequestConfig = {
      method: 'POST',
      headers: this.headers(),
      data: { ...body, base_info: this.baseInfo() },
    }
    if (signal) init.signal = signal
    const response = await this.http(url, init)
    if (!response.ok) throw new Error(`${endpoint} answered HTTP ${response.status}`)
    return parseAnswer<T>(await response.text())
  }

  /**
   * Poll for new messages. The platform holds the request until a message arrives or the client's timeout expires; a
   * timeout is not an error and answers an empty page.
   *
   * @param cursor - `get_updates_buf` of the previous poll.
   * @param signal - cancels the request.
   * @param timeoutMs - how long to hold the request.
   * @returns the page of messages and the next cursor.
   */
  async getUpdates(cursor: string, signal: AbortSignal, timeoutMs: number): Promise<UpdatesAnswer> {
    const timer = new AbortController()
    const abort = () => timer.abort()
    const timeout = setTimeout(abort, timeoutMs + 5000)
    signal.addEventListener('abort', abort, { once: true })
    try {
      const answer = await this.post<UpdatesAnswer>('ilink/bot/getupdates', { get_updates_buf: cursor }, timer.signal)
      return answer
    } catch (error) {
      signal.throwIfAborted()
      // The long-poll timeout is the normal end of an idle poll; the caller simply polls again.
      if ((error as Error)?.name === 'AbortError') return { ret: 0, msgs: [], get_updates_buf: cursor }
      throw error
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
    }
  }

  /**
   * Send one message.
   * @param message - the message body without `base_info`.
   * @param signal - cancels the request.
   * @returns the platform message id.
   * @throws when the platform answers a non-zero `ret`.
   */
  async sendMessage(message: OutboundMessage, signal?: AbortSignal): Promise<SendAnswer> {
    const answer = await this.post<SendAnswer>('ilink/bot/sendmessage', { msg: message }, signal)
    if (answer.ret !== undefined && answer.ret !== 0) throw new Error(`sendmessage ret=${answer.ret} ${answer.errmsg ?? ''}`.trim())
    return answer
  }

  /**
   * Show or withdraw the typing indicator of one conversation.
   * @param ilinkUserId - the person whose conversation shows it.
   * @param contextToken - conversation handle of their last message.
   * @param status - `TypingStatus.TYPING` or `TypingStatus.CANCEL`.
   * @param signal - cancels the request.
   */
  async sendTyping(ilinkUserId: string, contextToken: string | undefined, status: number, signal?: AbortSignal): Promise<void> {
    await this.post('ilink/bot/sendtyping', {
      ilink_user_id: ilinkUserId,
      context_token: contextToken,
      typing_status: status,
    }, signal)
  }

  /**
   * Tell the platform this client starts or stops reading the bot's messages, so it can reach the phone immediately
   * instead of waiting for a timeout.
   * @param kind - `start` or `stop`.
   * @param signal - cancels the request.
   */
  async notify(kind: 'start' | 'stop', signal?: AbortSignal): Promise<void> {
    await this.post(`ilink/bot/msg/notify${kind}`, {}, signal)
  }

  /**
   * Read the bot's configuration for one conversation (its `typing_ticket`).
   * @param ilinkUserId - the person whose conversation is read.
   * @param contextToken - conversation handle of their last message.
   * @param signal - cancels the request.
   * @returns the answer as the platform sent it.
   */
  async getConfig(ilinkUserId: string, contextToken: string | undefined, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return await this.post('ilink/bot/getconfig', { ilink_user_id: ilinkUserId, context_token: contextToken }, signal)
  }
}

/**
 * Ask the platform for a login QR code.
 *
 * @param http - the HTTP service.
 * @param baseUrl - host the login starts on, normally {@link DEFAULT_BASE_URL}.
 * @param botType - `bot_type` of the code, `3` for a personal account.
 * @param signal - cancels the request.
 * @returns the code handle and the content the image encodes.
 * @throws when the platform answers without a code.
 */
export async function fetchQrcode(http: WechatHttp, baseUrl: string, botType: string, signal: AbortSignal): Promise<{ qrcode: string; content: string }> {
  const url = new URL(`ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(botType)}`, resolveBaseUrl({ baseUrl })).href
  const response = await http(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'iLink-App-Id': ILINK_APP_ID },
    data: { local_token_list: [] },
    signal,
  })
  if (!response.ok) throw new Error(`get_bot_qrcode answered HTTP ${response.status}`)
  const answer = JSON.parse(await response.text()) as QrcodeAnswer
  if (!answer.qrcode) throw new Error('get_bot_qrcode answered without a qrcode handle')
  return { qrcode: answer.qrcode, content: answer.qrcode_img_content ?? '' }
}

/**
 * Read the state of one login QR code. The platform holds the request until the state changes or the client's timeout
 * expires, and answers `wait` on a timeout.
 *
 * @param http - the HTTP service.
 * @param baseUrl - host to poll, which a `scaned_but_redirect` answer moves.
 * @param qrcode - the code handle.
 * @param verifyCode - the digits the phone shows, for a `need_verifycode` answer.
 * @param signal - cancels the request.
 * @param timeoutMs - how long to hold the request.
 * @returns the state answer.
 */
export async function pollQrcode(
  http: WechatHttp,
  baseUrl: string,
  qrcode: string,
  verifyCode: string | undefined,
  signal: AbortSignal,
  timeoutMs = 35000,
): Promise<QrcodeStatusAnswer> {
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`
  if (verifyCode) endpoint += `&verify_code=${encodeURIComponent(verifyCode)}`
  const url = new URL(endpoint, resolveBaseUrl({ baseUrl })).href
  const timer = new AbortController()
  const abort = () => timer.abort()
  const timeout = setTimeout(abort, timeoutMs + 5000)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const response = await http(url, {
      method: 'GET',
      headers: { 'iLink-App-Id': ILINK_APP_ID },
      signal: timer.signal,
    })
    if (!response.ok) throw new Error(`get_qrcode_status answered HTTP ${response.status}`)
    return JSON.parse(await response.text()) as QrcodeStatusAnswer
  } catch (error) {
    signal.throwIfAborted()
    if ((error as Error)?.name === 'AbortError') return { status: 'wait' }
    throw error
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}

/** Property names whose uint64 value the platform sends as an unquoted JSON number. */
const LOSSLESS_ID_FIELDS = new Set(['message_id', 'msg_id', 'svr_id'])

/**
 * Decode an API answer, quoting the uint64 identifiers first so `JSON.parse` cannot round them.
 *
 * The scan only rewrites object properties: a number that merely looks like an id inside a string stays untouched.
 *
 * @param raw - the answer body.
 * @returns the decoded value.
 */
export function parseAnswer<T>(raw: string): T {
  let output = ''
  let index = 0
  while (index < raw.length) {
    if (raw[index] !== '"') {
      output += raw[index++]
      continue
    }
    const start = index
    index++
    let escaped = false
    while (index < raw.length) {
      const char = raw[index++]
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') break
    }
    const token = raw.slice(start, index)
    output += token
    let cursor = index
    while (/\s/.test(raw[cursor] ?? '')) cursor++
    if (raw[cursor] !== ':') continue
    let key: unknown
    try {
      key = JSON.parse(token)
    } catch {
      continue
    }
    if (typeof key !== 'string' || !LOSSLESS_ID_FIELDS.has(key)) continue
    output += raw.slice(index, cursor + 1)
    cursor++
    while (/\s/.test(raw[cursor] ?? '')) output += raw[cursor++]
    const numberStart = cursor
    if (raw[cursor] === '-') cursor++
    while (/\d/.test(raw[cursor] ?? '')) cursor++
    if (cursor > numberStart) {
      output += `"${raw.slice(numberStart, cursor)}"`
      index = cursor
    } else {
      index = numberStart
    }
  }
  return JSON.parse(output) as T
}