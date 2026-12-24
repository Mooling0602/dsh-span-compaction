import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { ASK_REASON, installToolGate } from '../src/approval.ts'

// Exercise the real Cordis waterfall and DSH execution pipeline, while replacing
// the approval UI, reviewer and tool bodies with deterministic in-memory stubs.
async function fixture(order: 'review-first' | 'gate-first') {
  const ctx = new Context()
  let approve = false
  let exempt = true
  const reviews: string[] = []
  const requests: { toolName: string, reason?: string }[] = []
  const bodies: string[] = []
  let guardDenied = false
  ctx.provide('tools', { checkGuards: () => guardDenied ? { reason: 'guard denied' } : undefined } as never)
  ctx.provide('approval', {
    overrideOf: () => 'ask',
    request: async (request: { toolName: string, reason?: string }) => {
      requests.push(request)
      return 'allowed-once'
    },
  } as never)
  const gate = () => installToolGate(ctx, {
    approveCompact: { get: () => approve },
    exemptTargets: { get: () => exempt },
  })
  const review = () => ctx.on('tools/pre-execute', async (exec, next) => {
    reviews.push(exec.name)
    return next()
  }, { prepend: true })
  if (order === 'review-first') { review(); gate() } else { gate(); review() }
  const definitions = new Map<string, unknown>()
  const pipeline = new ToolExecutionPipeline(ctx, { get: (name) => {
    let definition = definitions.get(name)
    if (definition === undefined) {
      definition = {
        name,
        execute: async () => { bodies.push(name); return { ok: true } },
        output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'ok' }] },
      }
      definitions.set(name, definition)
    }
    return definition as never
  } })
  const agent = { session: {} } as never
  async function run(name: string) {
    const prepared = await pipeline.prepare({ name, arguments: {}, callId: 'call' as never, signal: new AbortController().signal, agent })
    assert.equal(prepared.kind, 'dispatch', JSON.stringify(prepared))
    if (prepared.kind !== 'dispatch') throw new Error('not dispatched')
    const dispatched = await pipeline.dispatch(prepared.exec)
    const result = await pipeline.complete(prepared.exec, dispatched)
    assert.notEqual(result.isError, true, JSON.stringify(result))
  }
  async function blockedByGuard(name: string) {
    guardDenied = true
    const prepared = await pipeline.prepare({ name, arguments: {}, callId: 'call' as never, signal: new AbortController().signal, agent })
    assert.equal(prepared.kind, 'post-result')
    if (prepared.kind !== 'post-result') throw new Error('guard did not block')
    assert.equal(prepared.result.isError, true)
    assert.match(prepared.result.error?.message ?? '', /guard denied/)
  }
  return { run, blockedByGuard, reviews, requests, bodies, setApprove: (v: boolean) => { approve = v }, setExempt: (v: boolean) => { exempt = v } }
}

test('real pipeline bypasses reviewer, asks when enabled, and reads live switches', async () => {
  const f = await fixture('review-first')
  await f.run('compact')
  assert.deepEqual(f.reviews, [])
  assert.equal(f.requests.length, 0)
  f.setApprove(true)
  await f.run('compact')
  assert.deepEqual(f.reviews, [])
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0]?.reason, ASK_REASON)
  f.setApprove(false)
  await f.run('compact')
  assert.deepEqual(f.reviews, [])
  assert.equal(f.requests.length, 1)
  await f.run('compact_targets')
  assert.deepEqual(f.reviews, [])
  f.setExempt(false)
  await f.run('compact_targets')
  await f.run('other_tool')
  assert.deepEqual(f.reviews, ['compact_targets', 'other_tool'])
  assert.deepEqual(f.bodies, ['compact', 'compact', 'compact', 'compact_targets', 'compact_targets', 'other_tool'])
  await f.blockedByGuard('compact')
  assert.deepEqual(f.bodies, ['compact', 'compact', 'compact', 'compact_targets', 'compact_targets', 'other_tool'])
})

test('a later prepended reviewer runs first: registration-order risk is observable', async () => {
  const f = await fixture('gate-first')
  await f.run('compact')
  await f.run('compact_targets')
  assert.deepEqual(f.reviews, ['compact', 'compact_targets'])
  assert.deepEqual(f.requests, [])
  assert.deepEqual(f.bodies, ['compact', 'compact_targets'])
})
