import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as toolCompact from '@deepseek-ai/dsh-tool-compact'

/** Small window and threshold so the first turn's history is above the tool's threshold. */
const CONTEXT_WINDOW = 400
const THRESHOLD_RATIO = 0.1

/** Long enough that the summary is smaller than the history it replaces. */
const PROMPT = `please summarize the plan so far: ${'step by step detail '.repeat(40)}`

/**
 * The model asks `compact_context` once, then answers. Summary requests are
 * recognised by the compaction instruction in the trailing user message.
 */
class CompactToolAdapter extends LlmAdapter {
  readonly conversationRequests: GenerateOptions[] = []
  summaryRequests = 0

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: CONTEXT_WINDOW } })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const trailing = options.messages.at(-1)?.content
      .map(block => (block.type === 'text' ? block.text : ''))
      .join('') ?? ''
    if (trailing.includes('CONTEXT CHECKPOINT COMPACTION')) {
      this.summaryRequests += 1
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'TOOL CHECKPOINT SUMMARY' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const step = this.conversationRequests.length
    this.conversationRequests.push(options)
    if (step === 0) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'context is getting long' } }
      yield { type: 'block-start', index: 1, blockType: 'tool-call' }
      yield {
        type: 'block-end',
        index: 1,
        block: { type: 'tool-call', id: brandString<ToolCallId>('compact-1'), name: 'compact_context', arguments: '{}' },
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'all done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function mountReminders(ctx: Context): Promise<{ adapter: CompactToolAdapter; engine: BasicCompactionEngine }> {
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TokenMeter)
  const adapter = new CompactToolAdapter()
  ctx.llm.registerAdapter(['mock'], adapter)
  const engine = new BasicCompactionEngine(ctx, { auto: false, maxTokens: 8192 })
  await ctx.plugin(toolCompact, { thresholdRatio: THRESHOLD_RATIO })
  return { adapter, engine }
}

async function run(ctx: Context, id: string): Promise<Agent> {
  const agent = await ctx.agentLoop.create(brandString<SessionId>(id), { provider: 'mock', model: 'mock' })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: PROMPT }], source: { kind: 'user' } }))
  await agent.whenIdle()
  return agent
}

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('compact_context through the agent loop', () => {
  it('condenses history inside the open turn and the next request reads the checkpoint', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const { adapter } = await mountReminders(ctx)
    const agent = await run(ctx, 'tool-compact-loop')
    const events = agent.session.snapshotEvents()

    const turnStart = events.find(event => event.type === 'turn/start')
    const start = events.find(event => event.type === 'compaction/start')
    const summary = events.find(event => event.type === 'compaction/summary')
    const end = events.find(event => event.type === 'compaction/end')
    const call = events.find(event => event.type === 'tool/call' && event.data.name === 'compact_context')
    const result = events.find(event => event.type === 'tool/result' && event.data.message.content
      .some(block => block.type === 'text' && block.text.startsWith('Compacted ')))
    if (turnStart?.type !== 'turn/start' || start?.type !== 'compaction/start' || summary?.type !== 'compaction/summary'
      || end?.type !== 'compaction/end' || call?.type !== 'tool/call' || result?.type !== 'tool/result') {
      throw new Error(`expected turn, compaction bracket, tool call, and tool result events, got ${events.map(event => event.type).join(', ')}`)
    }
    // The bracket belongs to the open turn and sits between the model's call and its result.
    expect(start.data.turn).toBe(turnStart.data.turn)
    expect(start.data.sourceCommandId).toBeUndefined()
    expect(summary.data.provider).toBe('mock')
    expect(call.seq < start.seq && start.seq < end.seq && end.seq < result.seq).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { turn: turnStart.data.turn, reason: { kind: 'completed' } } })
    expect(adapter.summaryRequests).toBe(1)

    // The tool reported the replaced range, and the request after the result carries the checkpoint.
    expect(result.data.message.content).toHaveLength(1)
    expect(result.data.message.content[0]?.type).toBe('text')
    expect(result.data.message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')).toContain('Compacted ')
    const next = adapter.conversationRequests[1]
    if (next === undefined) throw new Error('the loop did not issue the request after the tool result')
    const texts = next.messages.flatMap(message => message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])))
    expect(texts).toContainEqual(expect.stringContaining('TOOL CHECKPOINT SUMMARY'))
    expect(texts).toContainEqual(expect.stringContaining('Compacted '))
    expect(agent.session.deriveMessages().some(message => message.content
      .some(block => block.type === 'text' && block.text.includes('TOOL CHECKPOINT SUMMARY')))).toBe(true)
  })
})
