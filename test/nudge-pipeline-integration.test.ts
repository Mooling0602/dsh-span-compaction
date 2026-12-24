import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { executeToolBatch, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { registerNudge } from '../src/nudge.ts'

// Real Cordis event dispatch, tools registry, guards and batch pipeline; only the
// model services, question UI and registered tool body are in-memory fakes.
function fixture(mode: 'success' | 'guard' | 'failure') {
  const ctx = new Context()
  ctx.provide('systemPrompt', { tools: () => () => {} } as never)
  ctx.provide('tokenMeter', { measure: () => ({ totalTokens: 800 }) } as never)
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: 1000 } }) } as never)
  const questions: any[] = []
  ctx.provide('userQuestions', { ask: async (request: any) => {
    questions.push(request)
    return { answers: [{ id: 'span-compaction-pressure-confirm', selected: ['确定'] }] }
  } } as never)
  ctx.provide('approval', {
    config: { policy: 'never' },
    request: () => { throw new Error('direct confirmation must not use the tool approval policy') },
  } as never)
  const tools = new ToolsService(ctx)
  const pipeline = new ToolExecutionPipeline(ctx)
  tools.setExecutor({ describe: () => ({ schemas: [] }), execute: input => executeToolBatch(input, pipeline, () => 1) })
  let executions = 0
  tools.register({
    name: 'ordinary_work', description: 'in-memory work', parameters: {},
    output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'ok' }] },
    execute: async () => {
      executions++
      if (mode === 'failure') throw new Error('body failed')
      return { ok: true }
    },
  } as never)
  const dispose = registerNudge(ctx, { enforce: false, ratio: 0.2, strongRatio: 0.5, minTokens: 0, strongRepeats: 3 })
  if (mode === 'guard') tools.guard(() => 'third-party guard denied')
  const agent = { session: {} } as never
  const signal = new AbortController().signal
  async function step(number: number) {
    return ctx.waterfall(scopeTarget(agent, agent), 'agent/pre-step', {
      agent, messages: [], turn: 1, step: number, signal, modelSelection: { provider: 'p', model: 'm' },
    }, async () => ({ kind: 'enter' as const, messages: [], startsRequestSeries: true as const }))
  }
  async function run() {
    const batch = await tools.execute({ agent, signal, calls: [{ type: 'tool-call', id: 'call' as never, name: 'ordinary_work', arguments: '{}' }] })
    assert.equal(batch.results.length, 1)
    return batch.results[0]!.result
  }
  return { agent, step, run, questions, executions: () => executions, dispose }
}

for (const mode of ['success', 'guard', 'failure'] as const) {
  test(`real tool pipeline after exhausted strong reminders: ${mode}`, async () => {
    const f = fixture(mode)
    try {
      for (let step = 1; step <= 3; step++) {
        const decision = await f.step(step)
        assert.equal(decision.kind, 'enter')
        const content = decision.messages[0]?.content[0]
        assert.equal(content?.type, 'text')
        assert.match(content.text, /Context pressure is high/)
      }
      assert.equal(f.questions.length, 0)
      const result = await f.run()
      assert.equal(f.executions(), mode === 'guard' ? 0 : 1)
      assert.equal(result.isError, mode !== 'success')
      if (mode === 'guard') assert.match(result.error!.message, /third-party guard denied/)
      if (mode === 'failure') assert.match(result.error!.message, /body failed/)
      const decision = await f.step(4)
      assert.equal(decision.kind, 'enter')
      assert.equal(f.questions.length, mode === 'guard' ? 0 : 1)
      if (mode === 'guard') {
        assert.equal(decision.messages.length, 0)
      } else {
        assert.equal(f.questions[0].agent, f.agent)
        assert.deepEqual(f.questions[0].questions[0].options.map((option: any) => option.label), ['不用了', '确定'])
        assert.equal(decision.messages.length, 1)
        const message = decision.messages[0]!
        const content = message.content[0]
        assert.equal(content?.type, 'text')
        assert.equal(content.text, 'Context window pressure is too high, please compact current context now.')
        assert.equal(message.source?.kind, 'dsh-span-compaction')
        assert.equal(message.source.form, 'confirmed-reminder')
      }
    } finally { f.dispose() }
  })
}
