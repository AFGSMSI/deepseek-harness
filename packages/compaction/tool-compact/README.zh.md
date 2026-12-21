---
description: "面向模型的 compact_context 工具：在打开的轮次内按阈值压缩历史，并报告用量与压力提醒。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-compact

[English](README.md) | 中文

## 概述

`dsh-tool-compact` 注册 `compact_context` 工具，模型可以在自身轮次打开时调用它，把较早的历史压缩为一条摘要检查点。该工具依据最近一次请求与路由模型的上下文窗口测量用量；用量低于配置的 `thresholdRatio` 时，它报告用量并跳过压缩，而 `force: true` 会无视阈值执行压缩。用量达到该比例后，每轮会注入一次提醒。本包自身不执行压缩：它通过 `compactWithinTurn` 委托给 `compaction` seam，因此范围选择、摘要生成与会话标记对都由后端负责。本包为可选接入；随附 base profile 不挂载它。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当你希望模型自行决定何时压缩历史时（例如在即将添加大量上下文的工作之前，或在一长串工具调用之后），把本包与一个压缩后端一同挂载。`/compact` 命令仍是用户触发的入口；本工具是模型自己的触发入口，且无需等待 agent 变为空闲即可运行。

### 工具行为

该工具接受一个可选参数，并返回带测量用量的状态；左列是模型传入的参数，右列是它读到的 `status`。

| 调用 | 状态 | 效果 |
|---|---|---|
| 用量低于 `thresholdRatio` 时传 `{}` | `skipped` | 不做任何改变；结果报告测得的用量与阈值，模型若仍想压缩可以传 `force`。 |
| 用量达到或超过 `thresholdRatio` 时传 `{}` | `compacted` | 一段可用且平衡的较早历史被替换为摘要检查点；结果报告替换了多少项、估算替换的 token 数以及压缩后的用量。 |
| 不存在安全可用的范围时传 `{}` | `nothing-to-compact` | 不做任何改变；历史过短，或每个候选范围都不安全、不可替换。 |
| 路由模型未声明上下文窗口时传 `{}` | `unknown-capacity` | 不做任何改变；无法应用比例，模型必须传 `force`。 |
| `{"force": true}` | `compacted` 或 `nothing-to-compact` | 绕过阈值与缺失窗口；后端仍只选择安全范围，可能找不到可用范围。 |
| 另一个压缩正在进行时的任意调用 | `busy` | 不做任何改变；模型可以在另一个压缩结束后重试。 |

每次成功的调用都会报告 `thresholdRatio` 与 `usage`（已用 token、声明时的上下文窗口以及比例）；`compacted` 会附带 `compacted`，并且在压缩后仍存在已路由请求时附带 `usageAfter`。没有归属 agent 的调用以 `TOOL_CONTEXT_UNAVAILABLE` 失败；其他后端失败会作为工具错误原样抛出，而不会被转换为状态。

### 压力提醒

当 `remind: true`（默认值）时，一个 `agent/pre-step` 监听器会在每个步骤前测量用量；一旦达到 `thresholdRatio`，就向该轮次的上下文注入一条提醒：说明用量、阈值以及应调用 `compact_context`。该提醒是一条 source kind 为 `compaction-pressure-reminder`、form 为 `notice` 的 `user/message`，因此客户端可以把它渲染为系统提示而非用户消息。每轮最多注入一条提醒；agent 进入空闲后重新启用。该监听器在自动压力策略之后运行，因此某一步的自动压缩已降低用量时不会产生提醒，无法解析路由模型的那一步也会照常进行而不产生提醒。

### 组合工具

挂载一个压缩后端与本插件：

```yaml
- name: '@deepseek-ai/dsh-compaction-basic'
- name: '@deepseek-ai/dsh-tool-compact'
  config:
    thresholdRatio: 0.7
    remind: true
```

本插件依赖 `ctx.tools`、`ctx.compaction`、`ctx.tokenMeter` 与 `ctx.llm`；随附后端的完整依赖链见其自身 README。随附 base profile 不挂载本插件，因此组合时需显式接入。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `thresholdRatio` | `0.7` | 路由模型上下文窗口的比例：调用无需 `force` 即可压缩的阈值，也是提醒出现的阈值。必须大于 0 且不超过 1；其他值会使插件加载以 `TOOL_COMPACT_CONFIG` 失败。 |
| `remind` | `true` | 用量达到 `thresholdRatio` 后，每轮注入一条压力提醒。设为 `false` 可把决定完全交给模型或应用提示词。 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释工具背后的设计决策；可观察的行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

该工具基于三项承诺：

- **压缩由 seam 负责。** 工具测量用量并应用阈值，然后调用 `CompactionEngine.compactWithinTurn(agent, signal)`。范围选择、摘要生成、稳定性检查与 `compaction/*` 标记对都留在后端，因此任何后端都能与该工具配合，后端也可以覆写该操作以在自身自动阈值以下进行压缩。
- **在打开的轮次内执行，绝不经过空闲接纳。** `/compact` 要求 agent 空闲，在轮次中会报告 busy；而模型调用工具时必然处于轮次中。`compactWithinTurn` 在模型的工具调用与其结果之间以 `current-turn` 归属写入标记对，让打开的步骤留在所选范围之外，并容忍该范围之外的追加，因此工具结果与检查点保持一致。
- **预期结果用值表示，失败用错误表示。** `skipped`、`busy`、`unknown-capacity` 与 `nothing-to-compact` 是模型可以据此行动的状态；意外的后端失败、缺少 agent 或无法解析的模型则以带名称与代码的错误结果抛出。

### 测量

用量是会话计量器对最近一次持久化路由请求的估算值 `ctx.tokenMeter.measure(session).totalTokens`，除以适配器通过 `ctx.llm.resolveModelInfo` 为该请求的 provider 与模型声明的 `contextWindow`。没有路由请求的会话测得零 token 且无比例，因此不传 `force` 时工具报告 `unknown-capacity`；未声明窗口的适配器会产生同样的状态。压缩后会再次测量以得到 `usageAfter`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`compact_context` schema、阈值与 force 处理、结果渲染、压力提醒、`Config` 校验 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

当包级约定不够用时阅读这些页面；它们从工具延伸到 seam、随附后端与用户命令。

- [Compaction seam](../compaction/README.zh.md)——压缩约定，包含 `compactWithinTurn`。
- [Compaction basic 后端](../compaction-basic/README.zh.md)——为本工具选择范围并生成摘要的随附后端。
- [Command compact](../command-compact/README.zh.md)——用户 `/compact` 命令及其等待空闲的原因。
- [压缩子系统参考](../../../docs/subsystems/compaction.zh.md)——压缩词汇、结果与逐操作语义。
- [添加工具](../../../docs/cookbook/adding-a-tool.zh.md)——本包遵循的工具定义、结果渲染与 UI 呈现约定。

-----

<a id="model-experience"></a>
## 模型体验

### `compact_context` 与压力提醒

#### What the model sees

该工具以 `compact_context` 的名称出现在工具目录中，带一个可选布尔参数 `force`。其结果是单行文本，说明状态、测得的用量，以及压缩后被替换的项数与 token 估算。启用 `remind` 时，用量达到阈值的轮次开头会带有一条提醒消息：百分比与 token 表示的用量、阈值以及调用 `compact_context` 的指示。成功的压缩会把所选的较早历史替换为后端的用户角色摘要检查点；提醒本身除这一条通知外不会增加任何历史。

#### Token effect

工具 schema 与一条提醒带来少量固定开销。成功的压缩通过把所选范围替换为一条摘要来缩减后续请求；摘要生成本身是一次辅助请求，而 `skipped`、`busy`、`unknown-capacity` 或 `nothing-to-compact` 的结果只增加自身那一小段结果。

#### KV Cache effect

提醒通知在该步骤的请求之前进入，在其所前导的消息之后不改变前缀复用；成功的压缩会使从第一个被遮蔽的历史 token 开始的复用失效。skipped 与 busy 结果不做任何改变，并保留复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明了本工具不适用的场景；它们是当前包约束。

- **阈值基于模型声明的窗口**——只有适配器声明了 `contextWindow` 时该比例才有意义；否则工具报告 `unknown-capacity`，模型必须传 `force`。
- **每次调用只压缩一次**——一次调用压缩一段可用范围；压缩后仍高于阈值的会话需要再次调用，且同一轮内不会重复提醒。
- **没有范围参数**——范围由后端选择；显式范围仍由编程接口 `compactRegion()` 处理。
- **不在随附 base profile 中**——组合时需显式挂载，Desktop 与 Web 客户端默认不启用它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作背景——点击展开</summary>

本 Dev Note 是面向维护者的工作背景，明确不具权威性；已发布的行为以以上章节、包代码与关联的 Agent Notes 为准。

- **提醒的呈现方式，尚未决定**——通知是带专用 source kind 的持久化 `user/message`，因此重放可以复现它；客户端应把它折叠进检查点行还是渲染为独立提示，是留给客户端的呈现决定。
- **重复提醒，尚未决定**——一次压缩后仍高于阈值的长轮次不会收到第二条提醒；在 `compact_context` 成功结果之后再次提醒是一个开放方向。

</details>
