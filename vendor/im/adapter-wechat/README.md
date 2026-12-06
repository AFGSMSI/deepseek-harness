# @deepseek-ai/cordis-plugin-im-adapter-wechat

Personal WeChat adapter for [Satori](https://github.com/satorijs/satori): single chats only, publishing text messages through `plugin-im-core` modes, over the outbound long-poll of the iLink bot API served by WeChat's own `微信 ClawBot` plugin.

- Upstream: none. The package was written in this repository over the platform's HTTP protocol, so `src/` has no Satori source to port; the constraints a change must keep are I17 of the [IM vendored-package manifest](../README.md).
- Login: `loginByQrcode()` runs the QR flow the connector's provisioning calls, including the verification number the phone shows and the replacement of an expired code.
- Consumer: the [im-connector-wechat](../../../packages/experimental/im-connector-wechat/README.md) platform plugin registers the `wechat` platform, and the [im-bundle](../../../packages/experimental/im-bundle/README.md) profile bundle mounts it as its `im-connector-wechat` row.
- Limits: text only. A media element goes out as its URL in the text body, because upload through the platform's CDN is not implemented; the platform offers no recall and no edit.