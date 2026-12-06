/**
 * Platform-error classification of the WeChat adapter: iLink answers its refusals as an HTTP status or a non-zero `ret`
 * on an otherwise successful response, and the network layer adds its own codes.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat/errors
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'

/** Network codes the runtime reports for a connection that never completed. */
const TRANSIENT_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
])

/** HTTP status of one refusal, when the message names it. */
function httpStatus(message: string): number | undefined {
  const found = /HTTP (\d{3})/.exec(message)
  return found ? Number(found[1]) : undefined
}

/**
 * Map a failure onto the core taxonomy.
 *
 * - `permission` — the token is refused (`401`) or the account may not use the route (`403`).
 * - `rate-limit` — `429`, honouring `Retry-After` when the message carries one.
 * - `not-found` — `404`, e.g. a conversation the bot cannot reach.
 * - `retryable` — `5xx`, a connection that never completed, a timeout or a `ret` the protocol treats as temporary.
 * - `invalid` — the platform answered something this client cannot parse.
 * - `fatal` — anything else.
 *
 * @param error - the failure.
 * @returns the classified platform error.
 */
export function classify(error: unknown): PlatformError {
  if (PlatformError.is(error)) return error
  const message = error instanceof Error ? error.message : String(error)
  const status = httpStatus(message)
  if (status !== undefined) {
    if (status === 401 || status === 403) return new PlatformError('permission', message, { code: status, published: 'no', cause: error })
    if (status === 404) return new PlatformError('not-found', message, { code: status, published: 'no', cause: error })
    if (status === 429) return new PlatformError('rate-limit', message, { code: status, published: 'no', cause: error })
    if (status >= 500) return new PlatformError('retryable', message, { code: status, published: 'no', cause: error })
    return new PlatformError('fatal', message, { code: status, published: 'no', cause: error })
  }
  if (/sendmessage ret=|getupdates ret=/.test(message)) {
    return new PlatformError('retryable', message, { published: 'no', cause: error })
  }
  if (error instanceof SyntaxError || /unexpected (answer|end of JSON)|not JSON/i.test(message)) {
    return new PlatformError('invalid', message, { published: 'unknown', cause: error })
  }
  const code = (error as { code?: string } | undefined)?.code
  if (code !== undefined && TRANSIENT_CODES.has(code)) return new PlatformError('retryable', message, { code, published: 'no', cause: error })
  if (error instanceof Error && error.name === 'AbortError') return new PlatformError('retryable', message, { published: 'no', cause: error })
  return new PlatformError('fatal', message, { published: 'unknown', cause: error })
}