---
description: "IM 接入的微信机器人：wechat 平台、用微信扫码创建机器人，以及机器人令牌的就绪检查。"
kind: "package-reference"
---

# @deepseek-ai/dsh-im-connector-wechat

[English](README.md) | 中文

## 概述

通过 [`@deepseek-ai/dsh-im-connector`](../im-connector/README.zh.md) 运行个人微信机器人。插件注册 `wechat` 平台：每个机器人运行一个 [`@deepseek-ai/cordis-plugin-im-adapter-wechat`](../../../vendor/im/adapter-wechat/README.md) 实例，走微信自带 `微信 ClawBot` 插件（微信 → 设置 → 插件 → 微信 ClawBot）的 iLink 机器人接口。平台只向已登录的手机发放机器人令牌，所以机器人由用户用微信扫码创建；就绪检查报告平台是否仍然接受该令牌。

## 目录

- [使用方式](#use-this-package)
- [实现机制](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用方式

在 IM 接入之后挂载本插件，并同时挂载 `@deepseek-ai/cordis-plugin-http` 和 `@deepseek-ai/cordis-plugin-im-core`。插件没有配置项。

```yaml
- id: im-connector-wechat
  name: '@deepseek-ai/dsh-im-connector-wechat'
```

### 机器人选项

`wechat` 平台的机器人接受以下选项；适配器配置的其余部分保持默认。适配器以出站长轮询读取消息，因此机器人不需要公网地址，也不占用端口。

| 选项 | 默认值 | 含义 |
|---|---|---|
| `baseUrl` | `https://ilinkai.weixin.qq.com/` | 机器人所属的 iLink 主机；登录应答可能给出区域主机，创建出的机器人会把它存为该项 |
| `typing` | `true` | 生成回答期间显示"正在输入" |

机器人的 Satori id 为 `wechat:<ilink_bot_id>`。

### 扫码创建机器人

`ctx.imConnector.provision({ platform: 'wechat', label, options, access, interaction })` 向平台申请二维码，并为每个码发出一条通知，其 `url` 是二维码编码的内容——手机打开的链接，不是图片，所以界面要同时以链接和二维码的形式展示它。用户用微信（我 → 设置 → 插件 → 微信 ClawBot）扫码并在手机上确认。

一个码的有效期约五分钟，而一次创建可能更久，因此过期的码会被替换并提示用户重新扫，每次创建最多 `MAX_CODES` 个码。`scaned` 表示手机已扫描、等待确认；`need_verifycode` 通过 `text` 提示询问手机显示的验证数字（最多重试三次）；`scaned_but_redirect` 会把轮询切到它给出的区域主机。`binded_redirect` 以 `bound` 结束本次创建：该微信账号已在这个插件下绑定过机器人。确认后，接入层以应答中的机器人 id 保存机器人，把令牌存为密钥，把扫码账号记为 `owner`（同时以 `admitOwner: true` 加入 `access.users`），并把所属主机存为 `baseUrl` 选项。

令牌已知的机器人用 `ctx.imConnector.create` 创建。

### 检查就绪状态

`ctx.imConnector.check(id)` 用 `ilink/bot/msg/notify start` 宣告客户端开始读取，这与一次轮询使用相同的鉴权，随后再撤回。结果为 `ready`；平台不可达时为 `unknown` 并给出错误；否则为 `incomplete`，并带上下列问题：

| 代码 | 含义 | `url` |
|---|---|---|
| `credentials` | 平台拒绝该令牌（`401` / `403`） | — |

-----

<a id="understand-the-implementation"></a>
## 实现机制

<details>
<summary>实现细节 — 点击展开</summary>

平台注册本身就是整个插件：它声明适配器、推导每个机器人的适配器配置，并把 `provision` 与 `check` 交给接入层。平台请求都走 bundle 中 `im-http` 那一行的 `ctx.http`，因此共享 IM 的隔离，而不是 profile 的默认值。

创建流程沿用适配器的二维码状态机（`loginByQrcode`），自己只负责界面需要的部分：把每个码交给用户、替换过期的码、把验证码请求变成一次提示。登录失败仍以 `WechatLoginError` 抛出——`denied`、`expired`、`blocked`、`bound`、`protocol` 或 `timeout`——以便界面报告原因而不是笼统的失败。

就绪检查发的是一次真正带鉴权的请求，而不是读已存的元数据，因为 iLink 没有列出令牌有效性的路由；`401` / `403` 成为 `credentials` 问题，传输失败成为 `unknown`。

### 源码结构

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件与 `wechat` 平台注册 |
| [`src/platform.ts`](src/platform.ts) | 注册本身：适配器、Satori id、适配器配置、创建、就绪检查 |
| [`src/options.ts`](src/options.ts) | 机器人选项 schema |
| [`src/login.ts`](src/login.ts) | 扫码登录流程与换码 |
| [`src/readiness.ts`](src/readiness.ts) | 令牌探测 |

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [IM 接入](../im-connector/README.zh.md) — 机器人记录、创建与就绪检查，全部通过 `ctx.imConnector`。
- [微信适配器](../../../vendor/im/adapter-wechat/README.md) — 运行中的机器人在平台上做什么，以及改动必须保持的协议约束。
- [IM 子系统](../../../docs/subsystems/im.zh.md) — IM host 及其准入门槛。

-----

<a id="model-experience"></a>
## 模型体验

无：插件只运行适配器并完成扫码登录，消息内容经由 [IM host](../im/README.zh.md#model-experience) 进入模型。

#### KV Cache 影响

无关：插件不发起模型请求，也不向请求中加入文本。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

以下约束适用于 `@deepseek-ai/dsh-im-connector-wechat`：

- **是个人账号，不是公众号** —— 平台依附微信自带的 `微信 ClawBot` 插件，账号需启用该插件并在手机上保持登录；公众号或企业微信应用是另一个平台。
- **只有单聊** —— iLink 为每个机器人服务一个会话，没有群聊寻址，所以机器人只回答扫码的那个账号。
- **令牌就是全部授权** —— 没有刷新机制；平台拒绝令牌时账号需要重新连接，这正是 `credentials` 问题所指向的操作。
- **只有文本** —— 媒体上传需要平台预签名的 CDN 路由与其加密，因此回答中的媒体以链接形式出现（详见适配器自身的限制）。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>给维护者的工作背景 — 点击展开</summary>

二维码内容是 URL，而 `AuthorizationNotice` 没有图片字段，因此界面需要自己根据该 URL 渲染二维码。`MAX_CODES` 取 3，是因为平台发放的码有效期约五分钟，而登录轮询每次请求会挂起 35 秒。

</details>