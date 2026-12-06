---
description: "WeChat bots for the IM connector: the wechat platform, a bot created by scanning a QR code with WeChat, and a readiness check of the bot token."
kind: "package-reference"
---

# @deepseek-ai/dsh-im-connector-wechat

English | [中文](README.zh.md)

## Summary

Run personal WeChat bots through [`@deepseek-ai/dsh-im-connector`](../im-connector/README.md). The plugin registers the `wechat` platform: each bot runs one [`@deepseek-ai/cordis-plugin-im-adapter-wechat`](../../../vendor/im/adapter-wechat/README.md) instance that speaks the iLink bot API of WeChat's own `微信 ClawBot` plugin (微信 → 设置 → 插件 → 微信 ClawBot). A human creates the bot by scanning a QR code with WeChat, since the plugin issues a bot token only to a signed-in phone. A readiness check reports whether the platform still accepts that token.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

Mount the plugin after the connector, with `@deepseek-ai/cordis-plugin-http` and `@deepseek-ai/cordis-plugin-im-core`. It has no configuration.

```yaml
- id: im-connector-wechat
  name: '@deepseek-ai/dsh-im-connector-wechat'
```

### Bot options

A bot of the `wechat` platform takes these options; the rest of the adapter configuration keeps its defaults. The adapter reads messages over an outbound long-poll, so a bot needs no public URL and no port.

| Option | Default | Meaning |
|---|---|---|
| `baseUrl` | `https://ilinkai.weixin.qq.com/` | iLink host the bot belongs to; a login answer may name a regional one, which the created bot stores as this option |
| `typing` | `true` | Show the typing indicator while an answer is produced |

The Satori bot id of a bot is `wechat:<ilink_bot_id>`.

### Create a bot by scanning

`ctx.imConnector.provision({ platform: 'wechat', label, options, access, interaction })` asks the platform for a QR code and sends one notice per code whose `url` is the content the code encodes — a link a phone opens, not an image, so a surface shows it as both a link and a QR code. The person scans it with WeChat (我 → 设置 → 插件 → 微信 ClawBot) and confirms on the phone.

A code lives about five minutes and the run may outlive it, so a code that expires is replaced and the person is told to scan the new one, up to `MAX_CODES` codes per run. `scaned` means the phone scanned and must confirm, `need_verifycode` asks for the digits the phone shows through a `text` prompt (retried at most three times), and `scaned_but_redirect` moves the poll to the regional host it names. A `binded_redirect` answer ends the run with `bound`: the WeChat account already carries a bot of this plugin. Once confirmed, the connector stores the bot with the answer's bot id, its token as the secret, the scanning account as `owner` (also added to `access.users` with `admitOwner: true`), and the host it belongs to as its `baseUrl` option.

A bot whose token is already known is created with `ctx.imConnector.create`.

### Check readiness

`ctx.imConnector.check(id)` announces the client with `ilink/bot/msg/notify start`, the same authentication a poll performs, and withdraws it after. It answers `ready`, `unknown` with the error when the platform cannot be reached, or `incomplete` with these issues:

| Code | Meaning | `url` |
|---|---|---|
| `credentials` | The platform refuses the token (`401` / `403`) | — |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The platform registration is the whole plugin: it names the adapter, derives each bot's adapter configuration, and hands `provision` and `check` to the connector. Platform requests go through `ctx.http` of the bundle's `im-http` row, so they share the IM isolation instead of the profile's defaults.

Provisioning keeps the QR state machine of the adapter (`loginByQrcode`) and owns only what a surface needs around it: handing each code to the person, replacing an expired one, and turning a verification request into a prompt. A login failure stays a `WechatLoginError` — `denied`, `expired`, `blocked`, `bound`, `protocol` or `timeout` — so a surface can report the cause instead of a generic failure.

The readiness check performs a real authenticated request rather than reading stored metadata, because iLink exposes no route that lists a token's validity; `401` / `403` become the `credentials` issue and a transport failure becomes `unknown`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin and the `wechat` platform registration |
| [`src/platform.ts`](src/platform.ts) | The registration itself: adapter, satori id, adapter config, provisioning, readiness |
| [`src/options.ts`](src/options.ts) | The bot options schema |
| [`src/login.ts`](src/login.ts) | The QR login run and its code replacement |
| [`src/readiness.ts`](src/readiness.ts) | The token probe |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM connector](../im-connector/README.md) — bot records, provisioning and readiness through `ctx.imConnector`.
- [WeChat adapter](../../../vendor/im/adapter-wechat/README.md) — what a running bot does on the platform, and the protocol constraints a change must keep.
- [IM subsystem](../../../docs/subsystems/im.md) — the IM host and its admission rules.

-----

<a id="model-experience"></a>
## Model Experience

None, as the plugin only runs adapters and performs the QR login, and message content reaches models through the [IM host](../im/README.md#model-experience).

#### KV Cache effect

Independent: the plugin starts no model request and adds no text to one.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The following constraints apply to `@deepseek-ai/dsh-im-connector-wechat`:

- **A personal account, not an official one** — the platform rides WeChat's own `微信 ClawBot` plugin, so the account must enable that plugin and remain signed in on a phone; an official account or a Work WeChat application is a different platform.
- **Single chats only** — iLink serves one conversation per bot and has no group addressing, so a bot answers the account that scanned it and nobody else.
- **The token is the whole grant** — there is no refresh; when the platform refuses the token the account must connect again, which is what the `credentials` issue asks for.
- **Text only** — media upload needs the platform's pre-signed CDN route and its encryption, so an answer carries media as a link (see the adapter's own limitations).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The QR content is a URL, and `AuthorizationNotice` carries no image field, so a surface renders the code itself from that URL. `MAX_CODES` is three because a platform-issued code lives about five minutes and the login poll holds each request for 35 seconds.

</details>