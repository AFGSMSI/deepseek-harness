/**
 * The WeChat bot adapter shell: bot identity, the iLink client, the long-poll transport and the adapter contract.
 *
 * Everything platform-specific lives beside this file: `api.ts` speaks the protocol, `decode.ts` turns one polled
 * message into a session, `send.ts` publishes one draft, `modes/text.ts` is the only mode (WeChat has no markup), and
 * `login.ts` is the QR login the connector's provisioning runs.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-wechat/bot
 */

import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { Adapter, Inject, type Mode, type PlatformError, type PrepareContext, type ResolvedResource, type ResourceKind, type ResourceRef, type SendContext, type SentPart, type Target } from '@deepseek-ai/cordis-plugin-im-core'
import { type Http } from '@deepseek-ai/cordis-plugin-http'
import { WechatApi } from './api.ts'
import { Config, type WechatConfig } from './config.ts'
import { decodeMessage, readReferrer } from './decode.ts'
import { classify } from './errors.ts'
import { createTextMode, type WechatTypes } from './modes/text.ts'
import { deletePart, sendPayload } from './send.ts'

/** The one mode: WeChat renders no markup, so text is all a message carries. */
export type WechatModes = Record<'text', Mode<WechatTypes>>

/**
 * WeChat bot (personal account, iLink bot API).
 *
 * Bot id is `wechat:<ilink_bot_id>`, `platform` is `wechat`. The platform serves single chats only, so every chat is
 * `user:<from_user_id>` and its id doubles as the resource scope.
 */
@Inject('http')
export class WechatBot extends Adapter<WechatConfig, WechatModes> {
  /** The Schemastery schema, so the loader validates a YAML row before the adapter mounts. */
  static Config = Config

  /** Typed client of the iLink routes. */
  readonly api: WechatApi

  /** Cursor of the next poll (`get_updates_buf`); empty until the first answer. */
  private cursor = ''

  /** Cancels the poll loop; absent while the bot is not connected. */
  private abort: AbortController | undefined

  /** The running poll loop, awaited by {@link WechatBot.disconnect}. */
  private loop: Promise<void> | undefined

  private _modes?: WechatModes

  constructor(ctx: Context, config: WechatConfig) {
    super(ctx, config, { id: `wechat:${config.appId}`, platform: 'wechat' })
    this.api = new WechatApi(ctx.http as Http, config)
  }

  /** The one mode, built on first use. */
  override get modes(): WechatModes {
    return (this._modes ??= { text: createTextMode() })
  }

  /** Only `text` exists, so mode selection never has a choice to make. */
  override get modeOrder(): readonly 'text'[] {
    return ['text']
  }

  /**
   * Start the long-poll transport.
   *
   * The platform is told the client starts reading, so a message reaches the phone's bot immediately instead of
   * waiting for the previous session to time out; a refused notification is not fatal, the poll still runs.
   */
  override async connect(): Promise<void> {
    if (this.config.transport === 'none') return
    const abort = new AbortController()
    this.abort = abort
    this.loop = this.poll(abort.signal)
  }

  /** Stop the transport and wait for the loop to leave its current poll. */
  override async disconnect(): Promise<void> {
    this.abort?.abort()
    await this.loop?.catch(() => {})
    this.abort = undefined
    this.loop = undefined
  }

  /**
   * The poll loop: one `getupdates` after another, each page decoded and published before the next request.
   *
   * A failed poll never ends the loop: the bot goes offline, waits `poll.retryMs` and tries again, because a laptop that
   * slept or a network that blipped must not cost the bot its connection. The loop leaves only through its signal.
   *
   * @param signal - cancels the loop.
   */
  private async poll(signal: AbortSignal): Promise<void> {
    try {
      await this.api.notify('start', signal)
    } catch {
      // A bot whose first message is a notification failure still reads messages; the platform retries on its own.
    }
    this.online()
    while (!signal.aborted) {
      try {
        const answer = await this.api.getUpdates(this.cursor, signal, this.config.poll.timeoutMs)
        if (answer.get_updates_buf !== undefined) this.cursor = answer.get_updates_buf
        for (const raw of answer.msgs ?? []) {
          const session = decodeMessage(this, raw, Date.now())
          if (session) await this.receive(session)
        }
        if (!signal.aborted) this.online()
      } catch (error) {
        if (signal.aborted) return
        this.offline(error)
        await sleep(this.config.poll.retryMs, undefined, { signal }).catch(() => {})
      }
    }
  }

  /**
   * Show the typing indicator of the conversation a message came from.
   *
   * @param target - the chat to type into.
   * @param signal - cancels the request.
   */
  async typing(target: Target, signal?: AbortSignal): Promise<void> {
    if (!this.config.typing) return
    const referrer = readReferrer(target.referrer)
    if (!referrer) return
    await this.api.sendTyping(referrer.userId, referrer.contextToken, 1, signal).catch(() => {})
  }

  /**
   * iLink uploads media through a pre-signed CDN URL with its own encryption, which this adapter does not implement
   * yet: a media element is sent as its URL in the text body instead (see `modes/text.ts`).
   *
   * @param ref - the resource the core asked to upload.
   * @throws always: the adapter has no media upload.
   */
  override async upload(ref: ResourceRef, _scope: string, _ctx: PrepareContext): Promise<ResolvedResource> {
    throw new Error(`wechat: media upload is not supported (${ref.kind})`)
  }

  /** The chat id is the scope: a send is addressed to the person, independent of the resource kind. */
  override resourceScope(target: Target, _kind: ResourceKind): string {
    return target.chat.id
  }

  /**
   * Publish one serialized draft.
   *
   * @param payload - mode payload (`{ text }`).
   * @param target - target chat.
   * @param ctx - part index and the reply context.
   * @returns the sent part.
   */
  override async sendPayload(payload: unknown, target: Target, ctx: SendContext): Promise<SentPart> {
    return await sendPayload(this, payload, target, ctx)
  }

  /**
   * Recall one part: the platform has no recall route, so this always fails and the core keeps the part.
   *
   * @param part - the published part.
   * @param handle - the message it belongs to.
   */
  override async deletePart(part: SentPart, handle: import('@deepseek-ai/cordis-plugin-im-core').MessageHandle): Promise<void> {
    await deletePart(part, handle)
  }

  /** Map a platform failure onto the core taxonomy. */
  override classify(error: unknown): PlatformError {
    return classify(error)
  }
}