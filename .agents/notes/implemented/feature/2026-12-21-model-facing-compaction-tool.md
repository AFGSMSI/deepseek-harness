# Agent Note: Model-facing compaction through compactWithinTurn

Status: implemented

English | [中文](2026-12-21-model-facing-compaction-tool.zh.md)

## Problem

Condensation had two triggers: the human `/compact` command and the backend's automatic pressure policy. Neither lets the model act. The model cannot free context before work that will add a lot of it, and when the deployed backend's automatic threshold sits high, the model keeps reading a long history it has no way to shrink. The seam offered no operation for that moment: `compactNow` reserves idle admission and reports `busy` while a turn is open, and a model calling a tool is always mid-turn; the range selection that `/compact` relies on lived inside `compaction-basic` and was not reachable from a consumer.

## Decision

The seam gains one concrete operation, and a new opt-in package consumes it.

- **`CompactionEngine.compactWithinTurn(agent, signal)`** is a non-abstract member of the [compaction seam](../../../../packages/compaction/compaction/README.md). Its default delegates to `compactIfNeeded(agent, 'pressure', signal)`, so every existing backend inherits a working answer without change. The bracket it writes belongs to the open turn (`owner: 'current-turn'`), never to a standalone `turn: null` marker, and requests no durability checkpoint.
- **`compaction-basic` overrides it** to select one useful balanced range that ends before the open step, with `stability: 'selected-span'`, and returns `null` when no such range exists. The model's own tool call and result stay outside the replaced span, and appends outside that span while the summary runs do not fail the attempt.
- **[`dsh-tool-compact`](../../../../packages/compaction/tool-compact/README.md) registers `compact_context`.** The tool measures the latest durable routed request with `ctx.tokenMeter` against the `contextWindow` the adapter declares through `ctx.llm.resolveModelInfo`. Below the configured `thresholdRatio` (default 0.7) it returns `skipped` with the measured usage and touches no backend; `force: true` bypasses the threshold. A model without a declared window yields `unknown-capacity`, a concurrent compaction yields `busy`, and every other backend failure propagates as the tool error. A successful call reports the replaced item count, the estimated replaced tokens, and the usage after.
- **One pressure reminder per turn.** With `remind: true` (default), an `agent/pre-step` listener that runs after the rest of the chain admits one `user/message` with source kind `compaction-pressure-reminder` and form `notice` once usage reaches `thresholdRatio`; the agent going idle re-arms it, and an unresolvable routed model skips the reminder with a warning because the step itself reports that failure.
- **Opt-in only.** The package is not part of the shipped base profile; a composition mounts it beside a backend.

## Alternatives considered

- **Why not let a model call reuse `compactNow()`?** The human command's semantics are idle admission and a standalone `turn: null` bracket that flushes every closed attempt. A model cannot wait for idle inside its own turn, and writing a `turn: null` bracket between a tool call and its result would leave the open step inconsistent with the surface. The separate operation keeps `/compact` unchanged.

- **Why not give the tool no threshold and delegate every call to the backend's pressure policy?** A tool that returns `nothing-to-compact` for most calls teaches the model to pass `force` blindly. The package owns an explicit, configurable ratio so the answer is predictable, and the seam default still delegates to the pressure policy for backends that do not override the operation.

- **Why not a reminder alone, without a tool?** A notice that asks the model to wait for automatic condensation gives it no action. The tool is the action; the reminder is shipped beside it and can be disabled with `remind: false` by a composition that prefers its own prompt.

- **Why not register the tool inside `compaction-basic`?** The seam splits Service Definition, provider, and Consumer. The tool needs no backend internals beyond the seam operation, so it stays a swappable Consumer and works with any backend.

- **Why not deliver the reminder as a system-prompt section?** The measured usage changes per step and is model-visible, so it must be reconstructable from the session log; a per-step `user/message` with a dedicated source kind satisfies that, and the client can render it as a notice.

## Consequences

The model gains a direct way to free context inside its turn, with any backend and without changing `/compact`. The cost is one more tool schema in the compositions that mount it, one notice per turn while usage stays above the threshold, and earlier KV cache invalidation when the model condenses ahead of the automatic policy. A model that passes `force` below the threshold still reaches only a safe useful range, so an over-eager call costs one summarization request and nothing else. Third-party backends that do not override `compactWithinTurn` answer through their pressure policy, which may return `nothing-to-compact` below their own threshold.

## Testing

The package tests pin the threshold branches, `force`, `busy`, `unknown-capacity`, the seam default delegation, configuration validation, and the reminder's per-turn admission and reset. A composition test runs the tool through the production AgentLoop with `compaction-basic` at `auto: false` and asserts the `current-turn` bracket between the tool call and its result and the checkpoint in the next request; a Loader composition boots the plugin from `cordis.yml` and executes the tool through the assembled tool plane.
