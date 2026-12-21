---
description: "The model-facing compact_context tool: threshold-gated condensation inside the open turn, with a usage report and a pressure reminder."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-compact

English | [中文](README.zh.md)

## Summary

`dsh-tool-compact` registers `compact_context`, a tool the model calls to condense older history into one summary checkpoint while its own turn is open. The tool measures the latest request against the routed model's context window; below the configured `thresholdRatio` it reports the usage and skips the condensation, and `force: true` compacts regardless. Once usage reaches the ratio, one notice per turn reminds the model. The package performs no condensation itself: it delegates to the `compaction` seam through `compactWithinTurn`, so any backend owns range selection, summarization, and the session bracket. It is opt-in; the shipped base profile does not mount it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this package next to one condensation backend when the model should decide for itself when to condense history, for example before work that will add a lot of context or after a long tool exchange. The `/compact` command stays the human trigger; this tool is the model's own trigger and runs without waiting for the agent to become idle.

### Tool behavior

The tool takes one optional argument and returns a status with the measured usage; the left column is what the model passes and the right column is the `status` it reads.

| Call | Status | Effect |
|---|---|---|
| `{}` while usage is below `thresholdRatio` | `skipped` | Nothing changes; the result reports the measured usage and the threshold so the model can pass `force` if it still wants condensation. |
| `{}` while usage is at or above `thresholdRatio` | `compacted` | One useful balanced range of older history is replaced by a summary checkpoint; the result reports how many items and estimated tokens were replaced and the usage after. |
| `{}` while no safe useful range exists | `nothing-to-compact` | Nothing changes; the history is too short or every candidate range is unsafe to replace. |
| `{}` while the routed model declares no context window | `unknown-capacity` | Nothing changes; the ratio cannot be applied, so the model must pass `force`. |
| `{"force": true}` | `compacted` or `nothing-to-compact` | The threshold and the missing window are bypassed; the backend still selects a safe range and may find none. |
| Any call while another compaction is active | `busy` | Nothing changes; the model can retry after the other compaction finishes. |

Every successful call reports `thresholdRatio` and `usage` (used tokens, the context window when declared, and the ratio); `compacted` adds `compacted` and, when a routed request exists after condensation, `usageAfter`. A call with no owning agent fails with `TOOL_CONTEXT_UNAVAILABLE`, and any other backend failure propagates as the tool error instead of being converted into a status.

### Pressure reminder

With `remind: true` (the default), an `agent/pre-step` listener measures usage before every step and, once it reaches `thresholdRatio`, admits one notice into that turn's context: it states the usage, the threshold, and that `compact_context` should be called. The notice is a `user/message` with source kind `compaction-pressure-reminder` and form `notice`, so a client can render it as a system notice instead of a user prompt. At most one notice is admitted per turn; the agent going idle re-arms it. The listener runs after the automatic pressure policy, so a step whose automatic condensation already lowered the usage produces no notice, and a step that cannot resolve the routed model proceeds without one.

### Composing the tool

Mount one condensation backend and this plugin:

```yaml
- name: '@deepseek-ai/dsh-compaction-basic'
- name: '@deepseek-ai/dsh-tool-compact'
  config:
    thresholdRatio: 0.7
    remind: true
```

The plugin requires `ctx.tools`, `ctx.compaction`, `ctx.tokenMeter`, and `ctx.llm`; the shipped backend's own README lists its dependency chain. The shipped base profile does not mount it, so a composition opts in explicitly.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `thresholdRatio` | `0.7` | Fraction of the routed model's context window at which a call compacts without `force` and the reminder appears. Must be greater than 0 and at most 1; any other value fails plugin load with `TOOL_COMPACT_CONFIG`. |
| `remind` | `true` | Admit one pressure notice per turn once usage reaches `thresholdRatio`. Set `false` to leave the decision entirely to the model or to an application prompt. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the tool; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The tool is built on three commitments:

- **The seam owns condensation.** The tool measures usage and applies the threshold, then calls `CompactionEngine.compactWithinTurn(agent, signal)`. Range selection, summarization, stability checks, and the `compaction/*` bracket stay in the backend, so every backend works with the tool and a backend can override the operation to condense below its own automatic threshold.
- **Inside the open turn, never through idle admission.** `/compact` requires an idle agent and reports busy during a turn; a model calling a tool is always mid-turn. `compactWithinTurn` writes its bracket as a `current-turn` owner between the model's tool call and its result, keeps the open step outside the selected range, and tolerates appends outside that span, so the tool result and the checkpoint stay consistent.
- **Expected outcomes are values, failures are errors.** `skipped`, `busy`, `unknown-capacity`, and `nothing-to-compact` are statuses the model can act on; an unexpected backend failure, a missing agent, or an unresolvable model propagates as an error result with its name and code.

### Measurement

Usage is the conversation meter's estimate for the latest durable routed request, `ctx.tokenMeter.measure(session).totalTokens`, divided by the `contextWindow` the adapter declares for that request's provider and model through `ctx.llm.resolveModelInfo`. A session without a routed request measures zero tokens and no ratio, so without `force` the tool reports `unknown-capacity`; an adapter that declares no window yields the same status. Measurement is repeated after condensation for `usageAfter`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `compact_context` schema, threshold and force handling, result rendering, pressure reminder, `Config` validation |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough; they move from the tool to the seam, the shipped backend, and the human command.

- [Compaction seam](../compaction/README.md) — the condensation contract, including `compactWithinTurn`.
- [Compaction basic backend](../compaction-basic/README.md) — the shipped backend that selects the range and writes the summary for this tool.
- [Command compact](../command-compact/README.md) — the human `/compact` command and why it waits for idle.
- [Compaction subsystem reference](../../../docs/subsystems/compaction.md) — the condensation vocabulary, results, and per-operation semantics.
- [Adding a tool](../../../docs/cookbook/adding-a-tool.md) — the tool definition, result rendering, and UI presentation conventions this package follows.

-----

<a id="model-experience"></a>
## Model Experience

### `compact_context` and the pressure reminder

#### What the model sees

The tool appears in the tool catalog as `compact_context` with one optional boolean `force`. Its result is one line of text naming the status, the measured usage, and, after condensation, the replaced item count and token estimate. With `remind` enabled, a turn whose usage reached the threshold carries one notice message at its start: the usage in percent and tokens, the threshold, and an instruction to call `compact_context`. A successful condensation replaces the selected older span with the backend's user-role summary checkpoint; the reminder itself adds no history beyond that one notice.

#### Token effect

The tool schema and one notice add a small fixed cost. A successful condensation reduces later requests by replacing the selected span with one summary; summarization is one auxiliary request, and a `skipped`, `busy`, `unknown-capacity`, or `nothing-to-compact` result adds only its own short result.

#### KV Cache effect

The reminder notice enters before the step's request and does not reuse the prefix beyond the messages it precedes; a successful condensation invalidates reuse from the first shadowed history token. Skipped and busy results change nothing and preserve reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the tool is a poor fit; they are the current package constraints.

- **Threshold is the model's declared window** — the ratio is meaningful only when the adapter declares `contextWindow`; otherwise the tool reports `unknown-capacity` and the model has to pass `force`.
- **One compaction per call** — a call condenses one useful range; a conversation that is still above the threshold afterwards needs another call, and the reminder does not repeat within the same turn.
- **No range arguments** — the backend selects the range; explicit ranges remain the programmatic `compactRegion()` path.
- **Not in the shipped base profile** — a composition mounts it explicitly, and the Desktop and Web clients do not enable it by default.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above, the package code, and the linked Agent Notes.

- **Reminder persistence, undecided** — the notice is a durable `user/message` with a dedicated source kind, so replay reproduces it; whether a client should fold it into the checkpoint row or render it as a separate notice is a presentation decision left to clients.
- **Repeated reminders, undecided** — a long turn that stays above the threshold after one compaction receives no second notice; admitting another after a successful `compact_context` result is an open direction.

</details>
