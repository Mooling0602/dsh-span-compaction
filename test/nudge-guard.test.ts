/** Integration checks for the nudge guard against a minimal host event surface.
 * Run with `node --test test/nudge-guard.test.ts`.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { registerNudge, type NudgeWindowRule } from '../src/nudge.ts'
import { APPROVAL_TOOL } from '../src/approval.ts'

// These callbacks are driven with the same event shapes as the host, while
// unrelated services and fields are intentionally absent from the stub.
type Handler = (...args: any[]) => any
function host(enforceDefault: boolean | null = true) {
  const handlers = new Map<string, Handler>()
  let guard: Handler | undefined
  let resolveModelInfo = async () => ({ context: { contextWindow: 1_000 } })
  const catalog = ['read', 'edit', 'compact_targets', 'compact']
  const ctx = {
    tokenMeter: { measure: (session: { tokens: number }) => ({ totalTokens: session.tokens }) },
    llm: { resolveModelInfo: () => resolveModelInfo() },
    tools: {
      guard: (fn: Handler) => { guard = fn; return () => { guard = undefined } },
      get: (name: string) => catalog.includes(name) ? { name } : undefined,
      restrict: () => assert.fail('guard must not alter tool visibility'),
    },
    on: (name: string, fn: Handler) => {
      assert.equal(handlers.has(name), false, `duplicate listener ${name}`)
      handlers.set(name, fn)
      return () => { handlers.delete(name) }
    },
  }
  let enabled = true
  let enforce: boolean | undefined = enforceDefault ?? undefined
  let windowRules: NudgeWindowRule[] = []
  const dispose = registerNudge(ctx as unknown as Context, () => ({ enabled, ...(enforce === undefined ? {} : { enforce }), ratio: 0.2, strongRatio: 0.5, minTokens: 0, windowRules }))
  function agent(tokens = 800) { return { session: { tokens } } }
  async function step(a: ReturnType<typeof agent>, turn: number, step = 1, signal = new AbortController().signal) {
    const listener = handlers.get('agent/pre-step')!
    return listener({ agent: a, turn, step, modelSelection: { provider: 'p', model: 'm' }, signal },
      async () => ({ kind: 'enter', messages: [], startsRequestSeries: true }))
  }
  function denial(a: ReturnType<typeof agent>, name = 'read') {
    assert.ok(guard, 'guard must be registered')
    return guard({ agent: a, name }) as string | undefined
  }
  function denied(a: ReturnType<typeof agent>, name = 'read') {
    return denial(a, name) !== undefined
  }
  function result(a: ReturnType<typeof agent>, name: string, value: unknown, isError = false) {
    const listener = handlers.get('tools/result')
    assert.ok(listener, 'tools/result observer must be registered')
    listener({ agent: a, name }, isError
      ? { isError: true, error: { message: 'failed' }, content: [] }
      : { isError: false, value, content: [] })
  }
  function reject(a: ReturnType<typeof agent>) {
    const listener = handlers.get('session/event')!
    listener(a.session, { type: 'approval/asked', data: { id: 'approval-1', toolName: APPROVAL_TOOL } })
    listener(a.session, { type: 'approval/decided', data: { id: 'approval-1', outcome: 'rejected' } })
  }
  return { agent, step, denial, denied, result, reject, catalog, dispose, setRules: (value: NudgeWindowRule[]) => { windowRules = value }, disable: () => { enabled = false }, setEnabled: (value: boolean) => { enabled = value; handlers.get('loader/volatile-update')?.([['nudgeEnabled']]) }, setResolver: (value: typeof resolveModelInfo) => { resolveModelInfo = value }, setEnforce: (value: boolean) => { enforce = value; handlers.get('loader/volatile-update')?.([['nudgeEnforce']]) } }
}

const candidates = { targets: [{ start: 1, end: 2 }], ranges: [], totalTokens: 800, compactableTokens: 300, note: '' }
const empty = { targets: [], ranges: [], totalTokens: 800, compactableTokens: 0, note: '' }

test('updated window rules apply at the next step and change the reported ratio and guard', async () => {
  const h = host(); const a = h.agent(600)
  try {
    h.setRules([{ maxWindowTokens: 1000, ratio: 0.7, strongRatio: 0.8, minTokens: 0 }])
    assert.equal((await h.step(a, 1)).messages.length, 0)
    h.setRules([{ maxWindowTokens: 1000, ratio: 0.3, strongRatio: 0.5, minTokens: 0 }])
    const decision = await h.step(a, 2)
    assert.match(decision.messages[0].content[0].text, /reminder ratio 30%/)
    assert.equal(h.denied(a), true)
  } finally { h.dispose() }
})

test('strong turn blocks other tools without changing the catalog and allows compaction tools', async () => {
  const h = host(); const a = h.agent()
  try {
    const before = [...h.catalog]
    const decision = await h.step(a, 1)
    assert.equal(decision.startsRequestSeries, true)
    assert.deepEqual(h.catalog, before)
    assert.equal(h.denied(a, 'read'), true)
    assert.equal(h.denied(a, 'edit'), true)
    assert.equal(h.denied(a, 'compact_targets'), false)
    assert.equal(h.denied(a, 'compact'), false)
    h.result(a, 'compact_targets', candidates)
    assert.equal(h.denied(a), true, 'sibling calls remain blocked in the same batch')
    await h.step(a, 1, 2)
    assert.equal(h.denied(a), false, 'nonempty suggestions do not establish semantic safety')
  } finally { h.dispose() }
})

test('a blocked unrelated call cannot deadlock even without a lookup', async () => {
  const h = host(); const a = h.agent()
  try {
    await h.step(a, 1)
    assert.match(h.denial(a)!, /blocked and did not execute/)
    assert.equal(h.denied(a, 'edit'), true, 'same batch stays blocked')
    await h.step(a, 1, 2)
    assert.equal(h.denied(a), false)
  } finally { h.dispose() }
})

test('lookup cools strong reminders until both interval and growth, or a new turn', async () => {
  const h = host(); const a = h.agent()
  try {
    await h.step(a, 1)
    h.result(a, 'compact_targets', candidates)
    for (let step = 2; step <= 11; step++) {
      const decision = await h.step(a, 1, step)
      assert.equal(decision.messages.length, 0)
    }
    a.session.tokens = 816
    assert.match((await h.step(a, 1, 12)).messages[0].content[0].text, /Context pressure is high/)
    h.result(a, 'compact_targets', candidates)
    assert.match((await h.step(a, 2)).messages[0].content[0].text, /Context pressure is high/)
  } finally { h.dispose() }
})

test('lookup resets interval and growth baseline even long after the last reminder', async () => {
  const h = host(); const a = h.agent(300)
  try {
    await h.step(a, 1)
    for (let step = 2; step <= 20; step++) await h.step(a, 1, step)
    h.result(a, 'compact_targets', candidates)
    a.session.tokens = 309
    assert.equal((await h.step(a, 1, 21)).messages.length, 0)
    for (let step = 22; step < 30; step++) assert.equal((await h.step(a, 1, step)).messages.length, 0)
    assert.equal((await h.step(a, 1, 30)).messages.length, 1)
  } finally { h.dispose() }
})

for (const outcome of ['success', 'failure', 'rejected'] as const) {
  test(`compact ${outcome} cools reminders without holding the guard`, async () => {
    const h = host(); const a = h.agent()
    try {
      await h.step(a, 1)
      if (outcome === 'rejected') h.reject(a)
      h.result(a, 'compact', outcome === 'success' ? { ok: true } : undefined, outcome === 'failure')
      assert.equal((await h.step(a, 1, 2)).messages.length, 0)
      assert.equal(h.denied(a), false)
      assert.equal((await h.step(a, 2)).messages.length, 1)
    } finally { h.dispose() }
  })
}

test('successful compaction cools from the new reduced pressure', async () => {
  const h = host(); const a = h.agent()
  try {
    await h.step(a, 1)
    a.session.tokens = 300
    h.result(a, 'compact', { ok: true })
    a.session.tokens = 400
    for (let step = 2; step <= 10; step++) assert.equal((await h.step(a, 1, step)).messages.length, 0)
    assert.equal((await h.step(a, 1, 11)).messages.length, 1)
  } finally { h.dispose() }
})

for (const order of ['lookup-first', 'compact-first'] as const) {
  test(`${order} sibling results retain post-compaction cooldown and later checks use fresh pressure`, async () => {
    const h = host(); const a = h.agent()
    try {
      await h.step(a, 1)
      if (order === 'lookup-first') h.result(a, 'compact_targets', candidates)
      a.session.tokens = 300
      h.result(a, 'compact', { ok: true })
      h.result(a, 'compact_targets', candidates)
      h.result(a, 'compact_targets', candidates)
      assert.equal(h.denied(a), true, 'siblings remain blocked until the step ends')
      a.session.tokens = 400
      for (let step = 2; step <= 10; step++) {
        assert.equal((await h.step(a, 1, step)).messages.length, 0)
        assert.equal(h.denied(a), false, 'settled guard cannot deadlock')
      }
      assert.equal((await h.step(a, 1, 11)).messages.length, 1, 'growth is relative to 300, not stale 800')
      await h.step(a, 1, 12)
      h.result(a, 'compact_targets', candidates)
      a.session.tokens = 407
      for (let step = 13; step <= 22; step++) assert.equal((await h.step(a, 1, step)).messages.length, 0)
      a.session.tokens = 408
      assert.equal((await h.step(a, 1, 23)).messages.length, 1, 'later lookup uses its own 400-token reading')
    } finally { h.dispose() }
  })
}

for (const action of ['disable', 'disable-and-enable', 'abort'] as const) {
  test(`${action} during model lookup cannot inject a stale reminder or lock`, async () => {
    const h = host(); const a = h.agent(); const controller = new AbortController()
    let release!: (value: { context: { contextWindow: number } }) => void
    let started!: () => void
    const waiting = new Promise<void>(resolve => { started = resolve })
    h.setResolver(() => { started(); return new Promise(resolve => { release = resolve }) })
    try {
      const pending = h.step(a, 1, 1, controller.signal)
      await waiting
      if (action === 'abort') controller.abort()
      else {
        h.setEnabled(false)
        if (action === 'disable-and-enable') h.setEnabled(true)
      }
      release({ context: { contextWindow: 1000 } })
      assert.equal((await pending).messages.length, 0)
      assert.equal(h.denied(a), false)
    } finally { h.dispose() }
  })
}

test('enforcement defaults off while strong reminders remain active', async () => {
  const h = host(null); const a = h.agent()
  try {
    const decision = await h.step(a, 1)
    assert.match(decision.messages[0].content[0].text, /Context pressure is high/)
    assert.equal(h.denied(a), false)
  } finally { h.dispose() }
})

test('disabled enforcement retains strong reminders without blocking tools', async () => {
  const h = host(); const a = h.agent()
  try {
    h.setEnforce(false)
    const first = await h.step(a, 1)
    assert.match(first.messages[0].content[0].text, /Context pressure is high/)
    assert.equal(h.denied(a), false)
    const second = await h.step(a, 1, 2)
    assert.match(second.messages[0].content[0].text, /Context pressure is high/)
    assert.equal(h.denied(a), false)
  } finally { h.dispose() }
})

test('turning enforcement off releases an active lock immediately and re-enabling waits for the next turn', async () => {
  const h = host(); const a = h.agent()
  try {
    await h.step(a, 1)
    assert.equal(h.denied(a), true)
    h.setEnforce(false)
    assert.equal(h.denied(a), false, 'no step boundary is needed to release the guard')
    h.setEnforce(true)
    assert.equal(h.denied(a), false)
    const decision = await h.step(a, 1, 2)
    assert.equal(decision.messages.length, 0, 'the blocked call starts the reminder cooldown')
    assert.equal(h.denied(a), false)
    await h.step(a, 2)
    assert.equal(h.denied(a), true)
  } finally { h.dispose() }
})

test('a volatile off-on update cannot revive a previous lock', async () => {
  const h = host(); const a = h.agent()
  try {
    await h.step(a, 1)
    assert.equal(h.denied(a), true)
    h.setEnforce(false)
    h.setEnforce(true)
    assert.equal(h.denied(a), false)
    await h.step(a, 1, 2)
    assert.equal(h.denied(a), false)
    await h.step(a, 2)
    assert.equal(h.denied(a), true)
  } finally { h.dispose() }
})

test('enabling enforcement mid-turn takes effect on the next turn', async () => {
  const h = host(); const a = h.agent()
  try {
    h.setEnforce(false)
    await h.step(a, 1)
    h.setEnforce(true)
    await h.step(a, 1, 2)
    assert.equal(h.denied(a), false)
    await h.step(a, 2)
    assert.equal(h.denied(a), true)
  } finally { h.dispose() }
})

test('a crossing mid-turn is allowed until the next turn begins', async () => {
  const h = host(); const a = h.agent(300)
  try {
    await h.step(a, 1)
    assert.equal(h.denied(a), false)
    a.session.tokens = 800
    await h.step(a, 1, 2)
    assert.equal(h.denied(a), false)
    await h.step(a, 2)
    assert.equal(h.denied(a), true)
  } finally { h.dispose() }
})

test('first observation mid-turn does not activate guard until a new turn', async () => {
  const h = host(); const a = h.agent()
  try {
    await h.step(a, 1, 2)
    assert.equal(h.denied(a), false)
    await h.step(a, 1, 3)
    assert.equal(h.denied(a), false)
    await h.step(a, 2, 1)
    assert.equal(h.denied(a), true)
  } finally { h.dispose() }
})

test('guards and rejection are isolated by session and reset on the next turn', async () => {
  const h = host(); const a = h.agent(); const b = h.agent()
  try {
    await h.step(a, 1); await h.step(b, 1)
    assert.equal(h.denied(a), true); assert.equal(h.denied(b), true)
    h.reject(a)
    assert.equal(h.denied(a), true, 'rejection cannot unblock sibling calls in the same batch')
    await h.step(a, 1, 2)
    assert.equal(h.denied(a), false)
    assert.equal(h.denied(b), true)
    await h.step(a, 2)
    assert.equal(h.denied(a), true)
    a.session.tokens = 100
    await h.step(a, 3)
    assert.equal(h.denied(a), false)
  } finally { h.dispose() }
})

for (const [name, tool, value, isError] of [
  ['no candidates', 'compact_targets', empty, false],
  ['candidate lookup failure', 'compact_targets', undefined, true],
  ['successful compaction', 'compact', { ok: true }, false],
  ['unsuccessful compaction', 'compact', { ok: false }, false],
  ['failed compaction', 'compact', undefined, true],
] as const) {
  test(`${name} releases on the next step, not within the same batch`, async () => {
    const h = host(); const a = h.agent()
    try {
      await h.step(a, 1)
      assert.equal(h.denied(a), true)
      h.result(a, tool, value, isError)
      assert.equal(h.denied(a), true)
      await h.step(a, 1, 2)
      assert.equal(h.denied(a), false)
      await h.step(a, 2)
      assert.equal(h.denied(a), true, 'next turn must evaluate pressure again')
    } finally { h.dispose() }
  })
}

test('PTC transport fails open on the next step without allowing sibling calls', async () => {
  const h = host(); const a = h.agent()
  try {
    await h.step(a, 1)
    const reason = h.denial(a, 'run_code')
    assert.match(reason!, /run_code call was blocked and did not execute/)
    assert.match(reason!, /no candidates were queried and no compaction was performed/)
    assert.match(reason!, /use run_code to call compact_targets, then call compact/)
    assert.doesNotMatch(reason!, /release|next step|fail.open/i)
    assert.equal(h.denied(a, 'read'), true)
    await h.step(a, 1, 2)
    assert.equal(h.denied(a, 'run_code'), false)
    assert.equal(h.denied(a, 'read'), false)
    await h.step(a, 2)
    assert.equal(h.denied(a, 'read'), true)
  } finally { h.dispose() }
})

test('missing compaction tools never lock the session', async () => {
  for (const missing of ['compact', 'compact_targets']) {
    const h = host(); const a = h.agent()
    try {
      h.catalog.splice(h.catalog.indexOf(missing), 1)
      await h.step(a, 1)
      assert.equal(h.denied(a), false)
    } finally { h.dispose() }
  }
})

test('disabling nudge removes an active guard and dispose unregisters listeners', async () => {
  const h = host(); const a = h.agent()
  await h.step(a, 1)
  assert.equal(h.denied(a), true)
  h.disable()
  await h.step(a, 1, 2)
  assert.equal(h.denied(a), false)
  h.dispose()
})
