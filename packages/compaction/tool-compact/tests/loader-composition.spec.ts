import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import type { CompactionAgentContext, CompactionId, CompactionResult } from '@deepseek-ai/dsh-compaction'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { LlmResolvedModelInfo, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as toolCompact from '@deepseek-ai/dsh-tool-compact'

const COMPACTION_ID = brandString<CompactionId>('loader-tool-compact-test')

const RESULT: CompactionResult = {
  compactionId: COMPACTION_ID,
  startSeq: SessionSeq(1),
  summarySeq: SessionSeq(2),
  endSeq: SessionSeq(3),
  summary: [{ type: 'text', text: 'loader summary' }],
  shadowedRange: { start: SessionSeq(3), end: SessionSeq(8) },
  shadowedSeqs: [SessionSeq(3), SessionSeq(5), SessionSeq(8)],
  shadowedTokenCount: 99,
}

/** Backend that writes a `current-turn` bracket without touching the surface. */
class LoaderCompactionEngine extends CompactionEngine {
  override compactIfNeeded(): Promise<CompactionResult | null> {
    return Promise.resolve(null)
  }

  override compactRegion(): Promise<CompactionResult> {
    return Promise.resolve(RESULT)
  }

  override compactNow(): Promise<CompactionResult | null> {
    return Promise.resolve(null)
  }

  override compactWithinTurn(agent: CompactionAgentContext): Promise<CompactionResult | null> {
    const operationIds = { compactionId: RESULT.compactionId }
    agent.session.append('compaction/start', { ...operationIds, turn: agent.session.snapshotEvents().length })
    agent.session.append('compaction/summary', {
      ...operationIds,
      summary: RESULT.summary,
      shadowedRange: RESULT.shadowedRange,
      shadowedSeqs: RESULT.shadowedSeqs,
      shadowedTokenCount: RESULT.shadowedTokenCount,
      provider: 'loader-test',
      model: 'loader-test',
    })
    agent.session.append('compaction/end', { ...operationIds, turn: agent.session.snapshotEvents().length - 2 })
    return Promise.resolve(RESULT)
  }
}

class CapacityAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 1_000 } })
  }

  override async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('tool-compact real Loader composition', () => {
  it('boots the plugin through cordis.yml and serves compact_context through the assembled tool plane', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-tool-compact-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@test/compact-backend'",
      "- name: '@deepseek-ai/dsh-tool-compact'",
      '  config:',
      '    thresholdRatio: 0.5',
      '',
    ].join('\n'))

    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await mountAgentLoopTestDependencies(context)
    await context.plugin(AgentLoop, {})
    await context.plugin(TokenMeter)
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@test/compact-backend', LoaderCompactionEngine],
      ['@deepseek-ai/dsh-tool-compact', toolCompact],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as never
    await context.loader.create({
      name: 'cordis:include',
      config: { path: pathToFileURL(configPath).href },
    })
    await context.loader.await()
    context.llm.registerAdapter(['mock'], new CapacityAdapter())

    expect(context.tools.get('compact_context')).toBeDefined()
    const agent = await context.agentLoop.create(brandString<SessionId>('loader-tool-compact'), { provider: 'mock', model: 'mock' })
    // A fresh session has no routed request, so only `force` reaches the backend.
    const result = await executeModelToolFixture(context, {
      callId: brandString<ToolCallId>('loader-call'),
      name: 'compact_context',
      arguments: { force: true },
      signal: new AbortController().signal,
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('Loader composition did not execute compact_context')
    expect(result.value).toMatchObject({
      status: 'compacted',
      thresholdRatio: 0.5,
      compacted: { items: 3, replacedTokens: 99 },
    })
    expect(agent.session.snapshotEvents().map(event => ({ type: event.type, data: event.data }))).toEqual([
      { type: 'compaction/start', data: { compactionId: COMPACTION_ID, turn: 0 } },
      {
        type: 'compaction/summary',
        data: {
          compactionId: COMPACTION_ID,
          summary: RESULT.summary,
          shadowedRange: RESULT.shadowedRange,
          shadowedSeqs: RESULT.shadowedSeqs,
          shadowedTokenCount: RESULT.shadowedTokenCount,
          provider: 'loader-test',
          model: 'loader-test',
        },
      },
      { type: 'compaction/end', data: { compactionId: COMPACTION_ID, turn: 0 } },
    ])
  })
})
