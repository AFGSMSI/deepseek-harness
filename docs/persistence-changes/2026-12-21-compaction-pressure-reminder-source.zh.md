---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-21-compaction-pressure-reminder-source

[English](2026-12-21-compaction-pressure-reminder-source.md) | 中文

## 概述

新增仅作归因的 `compaction-pressure-reminder` 消息来源：`@deepseek-ai/dsh-tool-compact` 在步骤输入之后最多注入一条压力通知时写入该来源，使读取方能够把工具自身的通知与用户输入及后端的摘要检查点区分开。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-compaction-pressure-reminder-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-latest-reminder-source"
    after: "a108dd423c0930de4c324ab73c377dc53fea54a8ea68b65310ce4de3919e8864"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "ab48c0a7abaf1f708dabdc4d401da41fe6dc0f3b1e7555e2f7be5cfa8c2a49e7"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "f8ca5078a160db337459f534fc39eef886cdd3743170b1317c56043e8d4f1920"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "57179c526f3be34c315e8dd3aa50053f710789cdcf731824fe732a72e0766908"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

该来源只包含 `kind`、`notice` 上下文形式以及一段简短的 `summary`。新读取方按非空的生产方自有 `kind` 接受持久化消息来源，Session 重放无需加载 tool-compact 生产方即可派生该消息。旧读取方会保留未知的生成方来源 kind 及其 JSON 元数据。任何读取方都不会从该来源推断权限：该通知不授予任何权限，也不改变任何工具结果；不含提醒的日志保持不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/compaction/tool-compact/tests：17 个测试通过。提醒测试通过 `session.snapshotEvents()` 读回注入的 user/message，并断言其来源 kind、形式与摘要完整，同时断言低于阈值或 `remind: false` 的轮次不记录此类消息。pnpm run verify-persistence-changes：四个根均与其历史记录匹配。

<a id="dev-note"></a>
## 开发备注

无。
