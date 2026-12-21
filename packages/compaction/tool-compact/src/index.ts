/**
 * Model-facing context compaction with a configurable usage-ratio threshold.
 *
 * Registers `compact_context`, a tool the model calls to condense older history
 * into a summary checkpoint while its own turn stays open. The tool measures
 * the latest durable routed request against the routed model's context window;
 * below the configured ratio it reports the usage and skips the compaction unless
 * the call passes `force`. Once usage reaches the ratio, an `agent/pre-step`
 * listener admits one reminder per turn so the model knows when to call.
 * Compaction itself is delegated to the `compaction` seam through
 * `compactWithinTurn`, so the backend that owns range selection, summarization,
 * and the durable bracket stays swappable.
 * @module @deepseek-ai/dsh-tool-compact
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MessageSource } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { InferValue, ObjectValueSchemaSpec, ParameterSchemaSpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
// Type-only: makes the `tokenMeter` service available on `Context`.
import type {} from '@deepseek-ai/dsh-token-meter'
import { assertNever } from '@deepseek-ai/dsh-util-values'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * A context-pressure notice the tool admitted behind the step's input. Readers preserve
     * the message without the producer; only the reminder's per-turn admission reads the kind.
     * @persistenceAttribution
     */
    'compaction-pressure-reminder': { kind: 'compaction-pressure-reminder'; form: 'notice'; summary: string }
  }
}

export const name = 'tool-compact'

export const inject = ['tools', 'compaction', 'tokenMeter', 'llm']

/** The registered tool name; `/compact` stays the human command and never shares this name. */
export const COMPACT_CONTEXT_TOOL_NAME = 'compact_context'

/**
 * Default usage ratio at which the tool compacts and the reminder appears.
 * The shipped backend's automatic policy starts at a higher ratio.
 */
export const DEFAULT_THRESHOLD_RATIO = 0.7

/**
 * Plugin config, validated by the same-named schemastery schema plus the
 * load-time range check in {@link resolveConfig}.
 */
export interface Config {
  /**
   * Fraction of the routed model's context window at which the tool compacts
   * and the reminder appears (default 0.7). Must be greater than 0 and at most 1.
   */
  thresholdRatio?: number
  /** Admit one reminder per turn once usage reaches `thresholdRatio` (default true). */
  remind?: boolean
}

export const Config: z<Config> = z.object({
  thresholdRatio: z.number().default(DEFAULT_THRESHOLD_RATIO),
  remind: z.boolean().default(true),
})

/** Stable code of {@link ToolCompactConfigError}. */
export const TOOL_COMPACT_CONFIG_ERROR = 'TOOL_COMPACT_CONFIG'

/** Invalid `tool-compact` configuration; thrown at plugin load. */
export class ToolCompactConfigError extends HarnessError {
  /**
   * Create one configuration failure.
   * @param message - the rejected field and its accepted range.
   */
  constructor(message: string) {
    super(message, TOOL_COMPACT_CONFIG_ERROR)
    this.name = 'ToolCompactConfigError'
  }
}

/**
 * Apply defaults and validate `thresholdRatio` at load so a bad value fails
 * before any model call.
 * @param config - schemastery-normalized plugin configuration.
 * @returns the same configuration once its ratio is a finite number in (0, 1].
 * @throws {ToolCompactConfigError} for a ratio outside that range.
 */
export function resolveConfig(config: Config): Required<Config> {
  const ratio = config.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
    throw new ToolCompactConfigError(
      `tool-compact: thresholdRatio must be greater than 0 and at most 1, received ${String(ratio)}`,
    )
  }
  return { thresholdRatio: ratio, remind: config.remind ?? true }
}

/**
 * Token usage of one measured session against one routed model's context
 * window. A model that declares no capacity yields `contextWindow: null` and
 * `ratio: null` together.
 */
export type ContextUsage =
  | { readonly usedTokens: number; readonly contextWindow: number; readonly ratio: number }
  | { readonly usedTokens: number; readonly contextWindow: null; readonly ratio: null }

/**
 * Measure the latest durable routed request of `session` against its model's
 * declared context window. The conversation meter prices every decision; the
 * model's `contextWindow` supplies the denominator.
 * @param ctx - context with the `tokenMeter` and `llm` services.
 * @param session - session whose latest durable routed request is measured.
 * @param signal - cancellation forwarded to model resolution.
 * @returns the usage, or `null` when no routed request exists.
 * @throws the `LlmError` raised when the routed model cannot be resolved.
 */
export async function measureContextUsage(ctx: Context, session: Session, signal: AbortSignal): Promise<ContextUsage | null> {
  const target = session.requestHeader()?.config
  if (target === undefined) return null
  const usedTokens = ctx.tokenMeter.measure(session).totalTokens
  const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
  const contextWindow = info.context?.contextWindow
  if (contextWindow === undefined) return { usedTokens, contextWindow: null, ratio: null }
  return { usedTokens, contextWindow, ratio: usedTokens / contextWindow }
}

/** Schema of one usage snapshot; `contextWindow` and `ratio` are null when the model declares no capacity. */
function usageSchema(description: string) {
  return {
    type: 'object',
    additionalProperties: false,
    description,
    properties: {
      usedTokens: { type: 'integer', required: true, description: 'Estimated tokens of the latest durable routed request.' },
      contextWindow: {
        oneOf: [{ type: 'integer' }, { type: 'null' }],
        required: true,
        description: "The routed model's context window in tokens, or null when it declares none.",
      },
      ratio: {
        oneOf: [{ type: 'number' }, { type: 'null' }],
        required: true,
        description: 'usedTokens divided by contextWindow, or null when the window is unknown.',
      },
    },
  } as const satisfies ObjectValueSchemaSpec
}

const compactContextOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: {
      type: 'string',
      enum: ['compacted', 'nothing-to-compact', 'skipped', 'busy', 'unknown-capacity'],
      required: true,
      description: 'compacted: older history was condensed; nothing-to-compact: no safe useful range exists; '
        + 'skipped: usage is below thresholdRatio and force was false; busy: another compaction is active; '
        + 'unknown-capacity: the model declares no context window and force was false.',
    },
    thresholdRatio: { type: 'number', required: true, description: 'The configured ratio at which compaction is allowed.' },
    usage: { ...usageSchema('Usage measured before acting.'), required: true },
    usageAfter: usageSchema('Usage measured after a compaction ran.'),
    compacted: {
      type: 'object',
      additionalProperties: false,
      properties: {
        items: { type: 'integer', required: true, description: 'Surface nodes replaced by the summary checkpoint.' },
        replacedTokens: { type: 'integer', required: true, description: 'Estimated tokens of the replaced nodes.' },
      },
    },
  },
} as const satisfies ObjectValueSchemaSpec

/** Canonical value of one `compact_context` call; `compacted` and `usageAfter` appear only where `status` names them. */
export type CompactContextOutput = InferValue<typeof compactContextOutput>

const compactContextParameters = {
  force: { type: 'boolean', description: 'Compact even when context usage is below thresholdRatio.' },
} as const satisfies ParameterSchemaSpec

/** Model-facing one-line rendering of one tool result. */
function renderCompactContext(value: CompactContextOutput): string {
  const percent = (ratio: number | null): string => ratio === null ? 'unknown' : `${Math.round(ratio * 100)}%`
  const usage = (snapshot: { usedTokens: number; ratio: number | null }): string =>
    `${snapshot.usedTokens} tokens (${percent(snapshot.ratio)} of the window)`
  switch (value.status) {
    case 'compacted': {
      const compacted = value.compacted
      /* v8 ignore next -- the execute path always pairs `compacted` with this status. */
      if (compacted === undefined) throw new HarnessError('tool-compact: compacted status without a compaction record', 'TOOL_COMPACT_STATE')
      return `Compacted ${compacted.items} history items (${compacted.replacedTokens} estimated tokens replaced) `
        + `into a summary checkpoint. Context usage: ${usage(value.usage)}`
        + (value.usageAfter === undefined ? '' : ` -> ${usage(value.usageAfter)}`) + '.'
    }
    case 'nothing-to-compact':
      return `No safe history range to compact. Context usage: ${usage(value.usage)}.`
    case 'skipped':
      return `Skipped: context usage ${percent(value.usage.ratio)} is below the ${Math.round(value.thresholdRatio * 100)}% `
        + 'threshold. Pass force: true to compact anyway.'
    case 'busy':
      return 'Another compaction is in progress; nothing was changed. Try again after it finishes.'
    case 'unknown-capacity':
      return `The model declares no context window, so the ${Math.round(value.thresholdRatio * 100)}% threshold cannot be `
        + 'applied. Set contextWindow on that adapter model, or pass force: true to compact anyway.'
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default:
      return assertNever(value.status, 'compact_context status')
  }
}

/**
 * Build the `compact_context` tool over the `compaction` seam.
 * @param ctx - context with the `compaction`, `tokenMeter`, and `llm` services.
 * @param thresholdRatio - usage ratio at which a call compacts without `force`.
 * @returns the registry-ready tool definition.
 */
export function createCompactContextTool(ctx: Context, thresholdRatio: number): ToolDefinition {
  return defineTool({
    name: COMPACT_CONTEXT_TOOL_NAME,
    description: 'Condense older conversation history into a summary checkpoint to free context. '
      + 'Call it when a context-pressure notice reports usage at or above the compact_context threshold, '
      + 'or before work that will add a lot of context. Below the threshold the call is skipped unless force is true. '
      + 'Reports context usage before and after.',
    parameters: compactContextParameters,
    output: {
      schema: compactContextOutput,
      render(_args, value) {
        return [{ type: 'text', text: renderCompactContext(value) }]
      },
    },
    async execute(args, exec): Promise<CompactContextOutput> {
      const force = args.force ?? false
      const agent = exec.agent
      if (agent === undefined) {
        throw new ToolContextUnavailableError(`${COMPACT_CONTEXT_TOOL_NAME}: no owning agent session`)
      }
      const measured = await measureContextUsage(ctx, agent.session, exec.signal)
      const usageBefore: ContextUsage = measured ?? { usedTokens: 0, contextWindow: null, ratio: null }
      const base = { thresholdRatio, usage: usageBefore }
      if (!force) {
        if (usageBefore.ratio === null) return { ...base, status: 'unknown-capacity' }
        if (usageBefore.ratio < thresholdRatio) return { ...base, status: 'skipped' }
      }
      let result: CompactionResult | null
      try {
        result = await ctx.compaction.compactWithinTurn(agent, exec.signal)
      } catch (error: unknown) {
        if (error instanceof ManualCompactionError && error.code === 'busy') return { ...base, status: 'busy' }
        throw error
      }
      const usageAfter = await measureContextUsage(ctx, agent.session, exec.signal)
      if (result === null) {
        return { ...base, status: 'nothing-to-compact', ...(usageAfter === null ? {} : { usageAfter }) }
      }
      return {
        ...base,
        status: 'compacted',
        compacted: { items: result.shadowedSeqs.length, replacedTokens: result.shadowedTokenCount },
        ...(usageAfter === null ? {} : { usageAfter }),
      }
    },
  })
}

/** The reminder's producer source; `form: 'notice'` keeps it from rendering as a user prompt. */
const REMINDER_SOURCE: MessageSource = { kind: 'compaction-pressure-reminder', form: 'notice', summary: 'context pressure' }

/**
 * Model-facing reminder text for one measured usage; ratios are rounded to whole percent.
 * @param usage - measured tokens, the declared window, and their ratio.
 * @param thresholdRatio - the configured ratio the notice names.
 * @returns the one-paragraph notice text.
 */
export function reminderText(usage: { usedTokens: number; contextWindow: number; ratio: number }, thresholdRatio: number): string {
  return `Context usage is at ${Math.round(usage.ratio * 100)}% (${usage.usedTokens} of ${usage.contextWindow} tokens). `
    + `The compact_context threshold is ${Math.round(thresholdRatio * 100)}%. Call compact_context to condense older history `
    + 'into a summary checkpoint before the context overflows.'
}

/**
 * Admit at most one reminder per agent turn once measured usage reaches the
 * threshold. The listener runs after the rest of the `agent/pre-step` chain, so
 * an automatic compaction in that chain lowers the measured usage first. A
 * rejected downstream decision passes through unchanged.
 * @param ctx - context with the `tokenMeter` and `llm` services.
 * @param thresholdRatio - usage ratio at which the reminder appears.
 */
function admitPressureReminder(ctx: Context, thresholdRatio: number): void {
  const reminded = new WeakSet<Agent>()
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') reminded.delete(agent)
  })
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || reminded.has(agent) || signal.aborted) return decision
    let usage: ContextUsage | null
    try {
      usage = await measureContextUsage(ctx, agent.session, signal)
    } catch (_modelUnresolvable) {
      // An unresolvable routed model leaves the step's own routing to report it; the reminder is advisory.
      ctx.logger.warn('tool-compact: context usage could not be measured before the reminder')
      return decision
    }
    if (usage === null || usage.ratio === null || usage.ratio < thresholdRatio) return decision
    reminded.add(agent)
    const text = reminderText(usage, thresholdRatio)
    return {
      ...decision,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text }],
          source: { ...REMINDER_SOURCE, summary: `context usage ${Math.round(usage.ratio * 100)}%` },
        }),
        ...decision.messages,
      ],
    }
  })
}

/**
 * Register the tool and the optional reminder listener.
 * @param ctx - context with the injected services.
 * @param config - plugin configuration.
 * @throws {ToolCompactConfigError} for a threshold ratio outside (0, 1].
 */
export function apply(ctx: Context, config: Config = {}): void {
  const resolved = resolveConfig(config)
  ctx.tools.register(createCompactContextTool(ctx, resolved.thresholdRatio))
  if (resolved.remind) admitPressureReminder(ctx, resolved.thresholdRatio)
}
