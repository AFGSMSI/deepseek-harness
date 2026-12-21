# Agent Note: Model-facing compaction through compactWithinTurn

Status: implemented

[English](2026-12-21-model-facing-compaction-tool.md) | 中文

## Problem

压缩此前只有两个触发点：用户的 `/compact` 命令与后端的自动压力策略。二者都无法让模型主动行动。模型无法在即将添加大量上下文的工作之前释放空间；当部署的后端自动阈值较高时，模型只能持续读取一段它无法缩减的冗长历史。seam 没有为此刻提供操作：`compactNow` 会预留空闲接纳，并在轮次打开时报告 `busy`，而模型调用工具时必然处于轮次中；`/compact` 所依赖的范围选择位于 `compaction-basic` 内部，消费者无法触及。

## Decision

seam 新增一个具体操作，并由一个新的可选接入包消费它。

- **`CompactionEngine.compactWithinTurn(agent, signal)`** 是 [compaction seam](../../../../packages/compaction/compaction/README.zh.md) 的非抽象成员。其默认实现委托给 `compactIfNeeded(agent, 'pressure', signal)`，因此每个现有后端无需改动即可得到可用答案。它写入的标记对归属于打开的轮次（`owner: 'current-turn'`），绝不使用独立的 `turn: null` 标记，也不请求持久化检查点。
- **`compaction-basic` 覆写该操作**，选择一个在打开步骤之前结束的可用平衡范围，使用 `stability: 'selected-span'`，不存在此类范围时返回 `null`。模型自身的工具调用及其结果留在被替换范围之外，摘要运行期间该范围之外的追加不会使本次尝试失败。
- **[`dsh-tool-compact`](../../../../packages/compaction/tool-compact/README.zh.md) 注册 `compact_context`。** 该工具用 `ctx.tokenMeter` 测量最近一次持久化路由请求，并与适配器通过 `ctx.llm.resolveModelInfo` 声明的 `contextWindow` 比较。低于配置的 `thresholdRatio`（默认 0.7）时返回 `skipped` 并附带测得的用量，不触碰任何后端；`force: true` 绕过阈值。模型未声明窗口时得到 `unknown-capacity`，并发压缩时得到 `busy`，其他后端失败原样作为工具错误抛出。成功的调用报告替换的项数、估算替换的 token 数以及压缩后的用量。
- **每轮一条压力提醒。** 当 `remind: true`（默认值）时，一个在链路其余部分之后运行的 `agent/pre-step` 监听器会在用量达到 `thresholdRatio` 时注入一条 source kind 为 `compaction-pressure-reminder`、form 为 `notice` 的 `user/message`；agent 进入空闲后重新启用；路由模型无法解析时跳过提醒并记录警告，因为该步骤自身会报告这一失败。
- **仅限可选接入。** 本包不属于随附 base profile；组合时需与后端一同挂载。

## Alternatives considered

- **为什么不让模型调用复用 `compactNow()`？** 用户命令的语义是空闲接纳与独立的 `turn: null` 标记对，并 flush 每次已闭合尝试。模型无法在自身轮次内等待空闲，而在工具调用与其结果之间写入 `turn: null` 标记对会使打开的步骤与表层不一致。独立的操作让 `/compact` 保持不变。

- **为什么不给工具设置阈值，而是把每次调用都委托给后端的压力策略？** 一个对多数调用都返回 `nothing-to-compact` 的工具会教会模型盲目传 `force`。本包拥有显式、可配置的比例，使答案可预测；对未覆写该操作的后端，seam 默认实现仍委托给压力策略。

- **为什么不只是提醒，而不提供工具？** 一条要求模型等待自动压缩的通知没有给模型任何可执行的动作。工具就是动作；提醒与之配套提供，并可通过 `remind: false` 关闭，供偏好自有提示词的组合使用。

- **为什么不在 `compaction-basic` 内注册该工具？** seam 划分 Service Definition、provider 与 Consumer。该工具除 seam 操作外不需要任何后端内部细节，因此保持为可替换的 Consumer，并适用于任何后端。

- **为什么不用系统提示词段落传递提醒？** 测得的用量随步骤变化且对模型可见，因此必须能从会话日志重建；一条带专用 source kind 的按步骤 `user/message` 满足这一要求，客户端也可以把它渲染为提示。

## Consequences

模型获得了在自身轮次内直接释放上下文的能力，适用于任何后端，且不改变 `/compact`。代价是挂载它的组合中多出一个工具 schema、用量持续高于阈值时每轮多出一条通知，以及当模型先于自动策略压缩时更早的 KV cache 失效。在阈值以下传 `force` 的模型仍然只能得到一个安全可用的范围，因此一次过早的调用只消耗一次摘要请求。未覆写 `compactWithinTurn` 的第三方后端通过其压力策略作答，在低于自身阈值时可能返回 `nothing-to-compact`。

## Testing

本包测试覆盖阈值分支、`force`、`busy`、`unknown-capacity`、seam 默认委托、配置校验以及提醒的按轮注入与重置。一个组合测试在 `auto: false` 的 `compaction-basic` 下通过生产 AgentLoop 运行该工具，并断言工具调用与其结果之间的 `current-turn` 标记对以及下一次请求中的检查点；一个 Loader 组合测试从 `cordis.yml` 启动插件，并通过组装后的工具面执行该工具。
