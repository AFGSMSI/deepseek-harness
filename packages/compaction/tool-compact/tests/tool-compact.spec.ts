import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  CompactionEngine,
  ManualCompactionError,
} from '@deepseek-ai/dsh-compaction'
import type { CompactionAgentContext, CompactionId, CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createUserMessage, LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionId, SessionEvent, UserMessage } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture, executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as toolCompact from '@deepseek-ai/dsh-tool-compact'

const COMPACTION_ID = brandString<CompactionId>('tool-compact-test')

const RESULT: CompactionResult = {
  compactionId: COMPACTION_ID,
  startSeq: SessionSeq(1),
  summarySeq: SessionSeq(2),
  endSeq: SessionSeq(3),
  summary: [{ type: 'text', text: 'summary' }],
  shadowedRange: { start: SessionSeq(1), end: SessionSeq(7) },
  shadowedSeqs: [SessionSeq(1), SessionSeq(3), SessionSeq(7)],
  shadowedTokenCount: 42,
}

/** Backend that records `compactWithinTurn` calls and never touches the session. */
class StubCompactionEngine extends CompactionEngine {
  calls: { agent: CompactionAgentContext; signal: AbortSignal }[] = []
  result: CompactionResult | null = RESULT
  failure: Error | undefined

  override compactIfNeeded(): Promise<CompactionResult | null> {
    return Promise.resolve(null)
  }

  override compactRegion(): Promise<CompactionResult> {
    return Promise.resolve(RESULT)
  }

  override compactNow(): Promise<CompactionResult | null> {
    return Promise.resolve(null)
  }

  override compactWithinTurn(agent: CompactionAgentContext, signal: AbortSignal): Promise<CompactionResult | null> {
    this.calls.push({ agent, signal })
    if (this.failure !== undefined) return Promise.reject(this.failure)
    return Promise.resolve(this.result)
  }
}

/** Backend that keeps the seam default, so `compactWithinTurn` must delegate to the pressure policy. */
class DefaultCompactionEngine extends CompactionEngine {
  pressureCalls: { agent: CompactionAgentContext; trigger: CompactionTrigger }[] = []

  override compactIfNeeded(agent: CompactionAgentContext, trigger: CompactionTrigger): Promise<CompactionResult | null> {
    this.pressureCalls.push({ agent, trigger })
    return Promise.resolve(null)
  }

  override compactRegion(): Promise<CompactionResult> {
    return Promise.resolve(RESULT)
  }

  override compactNow(): Promise<CompactionResult | null> {
    return Promise.resolve(null)
  }
}

/**
 * Adapter with a mutable declared window. Every conversation request answers with one text or one
 * tool call, and `rejectModel` makes resolution fail.
 */
class CapacityAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  rejectModel = false
  private window: number | undefined
  private toolSteps: number

  constructor(contextWindow: number | undefined, toolSteps = 0) {
    super()
    this.window = contextWindow
    this.toolSteps = toolSteps
  }

  setContextWindow(contextWindow: number): void {
    this.window = contextWindow
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    if (this.rejectModel) return Promise.reject(new LlmError('model unavailable', 'UNKNOWN_MODEL'))
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...this.window === undefined ? {} : { context: { contextWindow: this.window } },
    })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const step = this.requests.length
    this.requests.push(options)
    if (step < this.toolSteps) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: brandString<ToolCallId>(`c${step}`), name: 'work', arguments: '{}' },
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

interface Harness {
  readonly ctx: Context
  readonly engine: StubCompactionEngine
  readonly adapter: CapacityAdapter
}

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount the loop, the meter, one `mock` adapter, a stub backend, and the plugin under test; `null` declares no context window. */
async function harness(config: toolCompact.Config = {}, contextWindow: number | null = 1_000_000): Promise<Harness> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TokenMeter)
  const adapter = new CapacityAdapter(contextWindow === null ? undefined : contextWindow)
  ctx.llm.registerAdapter(['mock'], adapter)
  const engine = new StubCompactionEngine(ctx)
  await ctx.plugin(toolCompact, config)
  return { ctx, engine, adapter }
}

/** Run one single-step turn so the session holds a durable routed request header. */
async function runTurn(ctx: Context, id: string, model = 'mock'): Promise<Agent> {
  const agent = await ctx.agentLoop.create(brandString<SessionId>(id), { provider: model, model })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello there' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  return agent
}

function call(
  ctx: Context,
  agent: Agent | undefined,
  args: Record<string, unknown> = {},
  signal = new AbortController().signal,
): Promise<ToolExecutionResult> {
  return executeModelToolFixture(ctx, {
    callId: brandString<ToolCallId>('call'),
    name: 'compact_context',
    arguments: args,
    signal,
    ...(agent === undefined ? {} : { agent }),
  })
}

function remindersOf(agent: Agent): UserMessage[] {
  return agent.session.snapshotEvents()
    .filter((event): event is SessionEvent<'user/message'> => event.type === 'user/message')
    .map(event => event.data)
    .filter(message => message.source.kind === 'compaction-pressure-reminder')
}

function textOf(message: UserMessage): string {
  return message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
}

describe('@deepseek-ai/dsh-tool-compact registration', () => {
  it('registers compact_context with Loader-safe exports and disposes it', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await ctx.plugin(TokenMeter)
    ctx.llm.registerAdapter(['mock'], new CapacityAdapter(1_000_000))
    const engine = new StubCompactionEngine(ctx)
    const plugin = await ctx.plugin(toolCompact)
    const loader = Object.create(Loader.prototype) as Loader
    expect(toolCompact.name).toBe('tool-compact')
    expect(toolCompact.inject).toEqual(['tools', 'compaction', 'tokenMeter', 'llm'])
    expect('default' in toolCompact).toBe(false)
    expect(loader.unwrapExports(toolCompact)).toBe(toolCompact)
    const definition = ctx.tools.get('compact_context')
    if (definition === undefined) throw new Error('compact_context was not registered')
    expect(definition.parameters).toEqual({
      type: 'object',
      properties: { force: { type: 'boolean', description: 'Compact even when context usage is below thresholdRatio.' } },
    })
    expect(engine.calls).toEqual([])

    await plugin.dispose()
    expect(ctx.tools.get('compact_context')).toBeUndefined()
  })
})

describe('compact_context threshold', () => {
  it('skips below the threshold, reports usage, and leaves the backend untouched', async () => {
    const test = await harness()
    const agent = await runTurn(test.ctx, 'skip-below')
    const used = test.ctx.tokenMeter.measure(agent.session).totalTokens
    const result = await call(test.ctx, agent)
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a success result')
    expect(result.value).toEqual({
      status: 'skipped',
      thresholdRatio: 0.7,
      usage: { usedTokens: used, contextWindow: 1_000_000, ratio: used / 1_000_000 },
    })
    expect(result.content).toEqual([
      { type: 'text', text: 'Skipped: context usage 0% is below the 70% threshold. Pass force: true to compact anyway.' },
    ])
    expect(test.engine.calls).toEqual([])
  })

  it('compacts at or above the threshold and reports the replaced range, the usage after, and the forwarded signal', async () => {
    const test = await harness({ thresholdRatio: 0.5 })
    const agent = await runTurn(test.ctx, 'compact-above')
    const used = test.ctx.tokenMeter.measure(agent.session).totalTokens
    const window = Math.ceil(used / 0.8)
    test.adapter.setContextWindow(window)
    const controller = new AbortController()
    const result = await call(test.ctx, agent, {}, controller.signal)
    if (result.isError) throw new Error('expected a success result')
    expect(result.value).toEqual({
      status: 'compacted',
      thresholdRatio: 0.5,
      usage: { usedTokens: used, contextWindow: window, ratio: used / window },
      usageAfter: { usedTokens: used, contextWindow: window, ratio: used / window },
      compacted: { items: 3, replacedTokens: 42 },
    })
    expect(result.content).toEqual([
      { type: 'text', text: `Compacted 3 history items (42 estimated tokens replaced) into a summary checkpoint. Context usage: ${used} tokens (80% of the window) -> ${used} tokens (80% of the window).` },
    ])
    expect(test.engine.calls).toHaveLength(1)
    expect(test.engine.calls[0]?.agent).toBe(agent)
    expect(test.engine.calls[0]?.signal).toBe(controller.signal)
  })

  it('forces compaction below the threshold', async () => {
    const test = await harness()
    const agent = await runTurn(test.ctx, 'force-below')
    const result = await call(test.ctx, agent, { force: true })
    if (result.isError) throw new Error('expected a success result')
    expect(result.value).toMatchObject({ status: 'compacted', compacted: { items: 3, replacedTokens: 42 } })
    expect(test.engine.calls).toHaveLength(1)
  })

  it('forces compaction on a session without a routed request and omits the usage after', async () => {
    const test = await harness()
    const agent = await test.ctx.agentLoop.create(brandString<SessionId>('force-unrouted'), { provider: 'mock', model: 'mock' })
    const usage = { usedTokens: 0, contextWindow: null, ratio: null }
    const compacted = await call(test.ctx, agent, { force: true })
    if (compacted.isError) throw new Error('expected a success result')
    expect(compacted.value).toEqual({ status: 'compacted', thresholdRatio: 0.7, usage, compacted: { items: 3, replacedTokens: 42 } })

    test.engine.result = null
    const empty = await call(test.ctx, agent, { force: true })
    if (empty.isError) throw new Error('expected a success result')
    expect(empty.value).toEqual({ status: 'nothing-to-compact', thresholdRatio: 0.7, usage })
    expect(empty.content).toEqual([{ type: 'text', text: 'No safe history range to compact. Context usage: 0 tokens (unknown of the window).' }])
  })

  it('reports nothing-to-compact when the backend finds no useful range', async () => {
    const test = await harness()
    test.engine.result = null
    const agent = await runTurn(test.ctx, 'nothing')
    const result = await call(test.ctx, agent, { force: true })
    if (result.isError) throw new Error('expected a success result')
    expect(result.value).toMatchObject({ status: 'nothing-to-compact' })
    expect(result.value).toHaveProperty('usageAfter.usedTokens', expect.any(Number))
    expect(result.content).toEqual([
      { type: 'text', text: `No safe history range to compact. Context usage: ${test.ctx.tokenMeter.measure(agent.session).totalTokens} tokens (0% of the window).` },
    ])
  })

  it('reports busy when another compaction is active', async () => {
    const test = await harness()
    test.engine.failure = new ManualCompactionError('busy', 'compaction already active')
    const agent = await runTurn(test.ctx, 'busy')
    const result = await call(test.ctx, agent, { force: true })
    if (result.isError) throw new Error('expected a success result')
    expect(result.value).toMatchObject({ status: 'busy' })
    expect(result.content).toEqual([{ type: 'text', text: 'Another compaction is in progress; nothing was changed. Try again after it finishes.' }])
  })

  it('surfaces an unexpected backend failure as an error result with its name and code', async () => {
    const test = await harness()
    test.engine.failure = new HarnessError('summary did not shrink', 'SUMMARY_TOO_LARGE')
    const agent = await runTurn(test.ctx, 'failure')
    const result = await call(test.ctx, agent, { force: true })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected an error result')
    expect(result.error).toMatchObject({ message: 'summary did not shrink', info: { name: 'HarnessError', code: 'SUMMARY_TOO_LARGE' } })
  })

  it('reports unknown capacity without force and compacts with force', async () => {
    const test = await harness({}, null)
    const agent = await runTurn(test.ctx, 'no-capacity')
    const used = test.ctx.tokenMeter.measure(agent.session).totalTokens
    const skipped = await call(test.ctx, agent)
    if (skipped.isError) throw new Error('expected a success result')
    expect(skipped.value).toEqual({ status: 'unknown-capacity', thresholdRatio: 0.7, usage: { usedTokens: used, contextWindow: null, ratio: null } })
    expect(skipped.content).toEqual([
      { type: 'text', text: 'The model declares no context window, so the 70% threshold cannot be applied. Set contextWindow on that adapter model, or pass force: true to compact anyway.' },
    ])
    expect(test.engine.calls).toEqual([])

    const forced = await call(test.ctx, agent, { force: true })
    if (forced.isError) throw new Error('expected a success result')
    expect(forced.value).toMatchObject({ status: 'compacted' })
    expect(test.engine.calls).toHaveLength(1)
  })

  it('fails with TOOL_CONTEXT_UNAVAILABLE when no agent owns the call', async () => {
    const test = await harness()
    const result = await call(test.ctx, undefined, { force: true })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected an error result')
    expect(result.error).toMatchObject({ info: { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' } })
    expect(test.engine.calls).toEqual([])
  })

  it('delegates the seam default to the pressure policy', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await ctx.plugin(TokenMeter)
    ctx.llm.registerAdapter(['mock'], new CapacityAdapter(1_000_000))
    const engine = new DefaultCompactionEngine(ctx)
    await ctx.plugin(toolCompact, { thresholdRatio: 1 })
    const agent = await runTurn(ctx, 'default-seam')
    const result = await call(ctx, agent, { force: true })
    if (result.isError) throw new Error('expected a success result')
    expect(result.value).toMatchObject({ status: 'nothing-to-compact' })
    expect(engine.pressureCalls).toHaveLength(1)
    expect(engine.pressureCalls[0]?.trigger).toBe('pressure')
    expect(engine.pressureCalls[0]?.agent).toBe(agent)
  })
})

describe('compact_context config', () => {
  it('applies defaults and rejects a ratio outside (0, 1] at load', async () => {
    expect(toolCompact.resolveConfig({})).toEqual({ thresholdRatio: 0.7, remind: true })
    expect(toolCompact.resolveConfig({ thresholdRatio: 1, remind: false })).toEqual({ thresholdRatio: 1, remind: false })
    for (const invalid of [0, 1.5, Number.NaN, -0.1]) {
      expect(() => toolCompact.resolveConfig({ thresholdRatio: invalid })).toThrow(toolCompact.ToolCompactConfigError)
    }
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await ctx.plugin(TokenMeter)
    ctx.llm.registerAdapter(['mock'], new CapacityAdapter(1_000_000))
    new StubCompactionEngine(ctx)
    await expect(ctx.plugin(toolCompact, { thresholdRatio: 0 })).rejects.toThrow('thresholdRatio must be greater than 0')
    expect(ctx.tools.get('compact_context')).toBeUndefined()
  })
})

describe('context-pressure reminder', () => {
  it('admits one notice per turn above the threshold and resets after idle', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await ctx.plugin(TokenMeter)
    ctx.llm.registerAdapter(['mock'], new CapacityAdapter(100, 2))
    ctx.tools.register(defineContentToolFixture({
      name: 'work',
      description: 'does work',
      parameters: {},
      async execute() {
        return [{ type: 'text', text: 'work result' }]
      },
    }))
    new StubCompactionEngine(ctx)
    await ctx.plugin(toolCompact)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('reminder'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    // The first step has no durable routed request yet; later steps of the same turn must not repeat the notice.
    expect(remindersOf(agent)).toHaveLength(1)
    const [first] = remindersOf(agent)
    expect(first?.source).toMatchObject({ kind: 'compaction-pressure-reminder', form: 'notice' })
    if (first?.source.kind !== 'compaction-pressure-reminder') throw new Error('expected a reminder notice')
    expect(first.source.summary).toMatch(/^context usage \d+%$/)
    expect(first?.content).toHaveLength(1)
    expect(first === undefined ? '' : textOf(first)).toContain('The compact_context threshold is 70%. Call compact_context to condense older history')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(remindersOf(agent)).toHaveLength(2)
  })

  it('stays silent below the threshold and when reminders are disabled', async () => {
    const below = await harness()
    const agent = await runTurn(below.ctx, 'quiet-below')
    expect(remindersOf(agent)).toEqual([])

    const disabled = await harness({ remind: false }, 100)
    const agent2 = await runTurn(disabled.ctx, 'quiet-disabled')
    agent2.followup(createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } }))
    await agent2.whenIdle()
    expect(remindersOf(agent2)).toEqual([])
  })

  it('skips the reminder when the routed model cannot be resolved and leaves the step to report it', async () => {
    const test = await harness({}, 100)
    const agent = await runTurn(test.ctx, 'unresolvable')
    test.adapter.rejectModel = true
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(remindersOf(agent)).toEqual([])
    expect(agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end' })
  })
})
