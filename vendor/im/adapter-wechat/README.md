# `@deepseek-ai/cordis-plugin-im-adapter-wechat`

WeChat **公众号** adapter: a follower's message arrives on the account's callback URL, and the answer leaves through
the 客服消息 API. A 测试号 is enough for personal use, so one person can drive the host from their own WeChat without
any unofficial client.

## How a conversation works

1. The 公众号后台 (设置与开发 → 基本配置 → 服务器配置) is pointed at a public URL that reaches this adapter:
   `https://<tunnel-host>/wechat/mp` with the same `Token` the configuration carries.
2. WeChat verifies the URL with a signed `GET`, which the adapter echoes back; afterwards every follower message
   arrives as an XML `POST`, acknowledged with `success` before the agent turn starts.
3. The agent answers with `cgi-bin/message/custom/send`, inside the 48-hour service window WeChat keeps for every
   conversation the follower opened.

There is no outbound session to open, so the bot is online as soon as the callback listener is bound. A chat is one
follower, addressed as `user:<openid>`; bot id is `wechat:<appId>`.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `appId` | — | 公众号 AppID; also the `wechat:<appId>` bot id |
| `appSecret` | — | AppSecret, used only by `cgi-bin/token` |
| `token` | `''` | Token of the 服务器配置; without it the listener stays closed |
| `host` | `127.0.0.1` | Address the listener binds to |
| `port` | `8787` | Listener port; `0` picks a free one |
| `path` | `/wechat/mp` | Callback path; must match the URL entered in the 公众号后台 |
| `apiBase` | `https://api.weixin.qq.com` | API host |
| `textLimit` | `1800` | Characters per 客服消息; longer answers are split on line boundaries |

## Limitations

- **Text only.** Inbound voice uses its `Recognition` text, an image or event becomes a placeholder; outbound media
  is rejected because it would need the temporary-media upload API.
- **No active push.** A follower has to message the account first; outside the 48-hour service window WeChat refuses
  the send (45015).
- **Restart redelivery.** A callback that WeChat retries while the listener is down is lost; the intake dedupe key
  only guards duplicates that do arrive.
