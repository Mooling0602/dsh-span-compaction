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
function host(enforceDefault: boolean | null = true, repeatsDefault: number | null = 1) {
  const handlers = new Map<string, Handler>()
  let guard: Handler | undefined
  let resolveModelInfo = async () => ({ context: { contextWindow: 1_000 } })
  let ask: Handler | undefined
  const questions: any[] = []
  const catalog = ['read', 'edit', 'compact_targets', 'compact']
  const ctx = {
    get: (name: string) => name === 'userQuestions' && ask ? { ask: (request: any) => { questions.push(request); return ask!(request) } } : undefined,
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
  let strongRepeats = repeatsDefault
  let strongRatio = 0.5
  const dispose = registerNudge(ctx as unknown as Context, () => ({ enabled, ...(enforce === undefined ? {} : { enforce }), ...(strongRepeats === null ? {} : { strongRepeats }), ratio: 0.2, strongRatio, minTokens: 0, windowRules }))
  function agent(tokens = 800) { return { session: { tokens } } }
  async function step(a: ReturnType<typeof agent>, turn: number, step = 1, signal = new AbortController().signal) {
    const listener = handlers.get('agent/pre-step')!
    return listener({ agent: a, turn, step, modelSelection: { provider: 'p', model: 'm' }, signal },
      async () => ({ kind: 'enter', messages: [], startsRequestSeries: true }))
  }
  function denial(a: ReturnType<typeof agent>, name = 'read', nested = false, token?: symbol) {
    assert.ok(guard, 'guard must be registered')
    return guard({ agent: a, name, token, ...(nested ? { parent: { token: Symbol('run_code') }, rootCallId: 'ptc' } : {}) }) as string | undefined
  }
  function denied(a: ReturnType<typeof agent>, name = 'read') {
    return denial(a, name) !== undefined
  }
  function result(a: ReturnType<typeof agent>, name: string, value: unknown, isError = false, nested = false, approvalError = false, dispatch = true, token = Symbol(name), abortedBeforeDispatch = false, autoReviewDenied = false) {
    const listener = handlers.get('tools/result')
    assert.ok(listener, 'tools/result observer must be registered')
    const exec = { agent: a, name, token, ...(nested ? { parent: { token: Symbol('run_code') }, rootCallId: 'ptc' } : {}) }
    if (dispatch) handlers.get('tools/execute')!(exec, () => Promise.resolve({ isError: false, value: null, content: [] }))
    listener(exec, isError
      ? { isError: true, error: { message: autoReviewDenied ? 'Auto review rejected tool "compact"' : 'failed', ...(autoReviewDenied ? { info: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED' } } : approvalError ? { info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } } : abortedBeforeDispatch ? { info: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' } } : {}) }, content: [] }
      : { isError: false, value, content: [] })
  }
  function reject(a: ReturnType<typeof agent>) {
    const listener = handlers.get('session/event')!
    listener(a.session, { type: 'approval/asked', data: { id: 'approval-1', toolName: APPROVAL_TOOL } })
    listener(a.session, { type: 'approval/decided', data: { id: 'approval-1', outcome: 'rejected' } })
  }
  return { agent, step, denial, denied, result, reject, catalog, dispose, questions, setAsk: (fn: Handler) => { ask = fn }, setRepeats: (value: number) => { strongRepeats = value }, setStrongRatio: (value: number) => { strongRatio = value }, setRules: (value: NudgeWindowRule[]) => { windowRules = value }, disable: () => { enabled = false }, setEnabled: (value: boolean) => { enabled = value; handlers.get('loader/volatile-update')?.([['nudgeEnabled']]) }, setResolver: (value: typeof resolveModelInfo) => { resolveModelInfo = value }, setEnforce: (value: boolean) => { enforce = value; handlers.get('loader/volatile-update')?.([['nudgeEnforce']]) } }
}

const candidates = { targets: [{ start: 1, end: 2 }], ranges: [], totalTokens: 800, compactableTokens: 300, note: '' }
const empty = { targets: [], ranges: [], totalTokens: 800, compactableTokens: 0, note: '' }

const answer = (selected: string[], custom?: string) => ({ answers: [{ id: 'span-compaction-pressure-confirm', selected, ...(custom === undefined ? {} : { custom }) }] })

async function exhaust(h: ReturnType<typeof host>, a: ReturnType<ReturnType<typeof host>['agent']>) {
  for (let step = 1; step <= 3; step++) await h.step(a, 1, step)
  await h.step(a, 1, 4)
}

test('only later work after three reminders asks once and confirmed message is a plain user message', async () => {
  const h = host(false, 3); const a = h.agent()
  h.setAsk(async () => answer(['确定']))
  try {
    for (let step = 1; step <= 2; step++) {
      await h.step(a, 1, step)
      h.result(a, 'read', {})
    }
    await h.step(a, 1, 3)
    await h.step(a, 1, 4)
    assert.equal(h.questions.length, 0, 'work before the final reminder does not count')
    h.result(a, 'compact_targets', candidates)
    await h.step(a, 1, 5)
    assert.equal(h.questions.length, 0)
    h.result(a, 'edit', undefined, true)
    const decision = await h.step(a, 1, 6)
    assert.equal(h.questions.length, 1)
    assert.equal(h.questions[0].questions[0].question, '上下文压力过高，且当前智能体忽略了强提醒，是否需要发送一条用户消息进行主动提醒？')
    assert.deepEqual(h.questions[0].questions[0].options.map((option: any) => option.label), ['不用了', '确定'])
    assert.equal(decision.messages[0].role, 'user')
    assert.equal(decision.messages[0].content[0].text, 'Context window pressure is too high, please compact current context now.')
    assert.deepEqual(decision.messages[0].source, { kind: 'user' })
    h.result(a, 'read', {})
    await h.step(a, 1, 7)
    assert.equal(h.questions.length, 1)
  } finally { h.dispose() }
})

for (const count of [1, 3]) {
  test(`work in the final reminder batch triggers at the next step (${count} reminders)`, async () => {
    const h = host(false, count); const a = h.agent(); h.setAsk(async () => answer(['确定']))
    try {
      for (let step = 1; step <= count; step++) await h.step(a, 1, step)
      h.result(a, 'read', {})
      const decision = await h.step(a, 1, count + 1)
      assert.equal(h.questions.length, 1)
      assert.equal(decision.messages[0].source.kind, 'user')
    } finally { h.dispose() }
  })
}

for (const value of [answer(['不用了']), answer([]), answer(['确定'], ''), answer(['确定', '不用了']), { answers: [] }]) {
  test(`non-explicit approval sends nothing: ${JSON.stringify(value)}`, async () => {
    const h = host(false, 3); const a = h.agent(); h.setAsk(async () => value)
    try { await exhaust(h, a); h.result(a, 'read', {}); assert.equal((await h.step(a, 1, 5)).messages.length, 0); assert.equal(h.questions.length, 1) } finally { h.dispose() }
  })
}

for (const scenario of ['compact-success', 'low-pressure', 'ptc', 'rejected', 'blocked', 'different-agent'] as const) {
  test(`${scenario} cannot trigger confirmation`, async () => {
    const h = host(false, 3); const a = h.agent(); const b = h.agent(); h.setAsk(async () => answer(['确定']))
    try {
      await exhaust(h, a)
      if (scenario === 'ptc') h.result(a, 'run_code', {})
      else if (scenario === 'blocked') { h.setEnforce(true); await h.step(a, 2); h.denial(a); h.result(a, 'read', {}) }
      else if (scenario === 'different-agent') h.result(b, 'read', {})
      else {
        h.result(a, 'read', {})
        if (scenario === 'compact-success') h.result(a, 'compact', { ok: true })
        if (scenario === 'low-pressure') a.session.tokens = 300
        if (scenario === 'rejected') h.reject(a)
      }
      await h.step(a, scenario === 'blocked' ? 2 : 1, scenario === 'blocked' ? 2 : 5)
      assert.equal(h.questions.length, 0)
    } finally { h.dispose() }
  })
}

test('failed compact does not count as work but later work can trigger', async () => {
  const h = host(false, 3); const a = h.agent(); h.setAsk(async () => answer(['确定']))
  try {
    await exhaust(h, a); h.result(a, 'compact', { ok: false }); await h.step(a, 1, 5)
    assert.equal(h.questions.length, 0)
    h.result(a, 'read', {}); assert.equal((await h.step(a, 1, 6)).messages.length, 1)
  } finally { h.dispose() }
})

for (const mode of ['error', 'disable', 'abort', 'pressure-drop'] as const) {
  test(`question ${mode} fails closed`, async () => {
    const h = host(false, 3); const a = h.agent(); const controller = new AbortController()
    h.setAsk(async () => {
      if (mode === 'error') throw new Error('unavailable')
      if (mode === 'disable') h.setEnabled(false)
      if (mode === 'abort') controller.abort()
      if (mode === 'pressure-drop') a.session.tokens = 100
      return answer(['确定'])
    })
    try { await exhaust(h, a); h.result(a, 'read', {}); assert.equal((await h.step(a, 1, 5, controller.signal)).messages.length, 0) } finally { h.dispose() }
  })
}

test('concurrent pre-steps cancel the pending ask without duplicate prompts or stale messages', async () => {
  const h = host(false, 3); const a = h.agent()
  let release!: (value: unknown) => void
  let started!: () => void
  const waiting = new Promise<void>(resolve => { started = resolve })
  h.setAsk(() => { started(); return new Promise(resolve => { release = resolve }) })
  try {
    await exhaust(h, a); h.result(a, 'read', {})
    const first = h.step(a, 1, 5); await waiting
    const second = await h.step(a, 1, 6)
    release(answer(['确定']))
    assert.equal((await first).messages.length, 0)
    assert.equal(second.messages.length, 0)
    assert.equal(h.questions.length, 1)
  } finally { h.dispose() }
})

test('session replacement while asking cannot inject into the new session', async () => {
  const h = host(false, 3); const a = h.agent()
  let release!: (value: unknown) => void
  let started!: () => void
  const waiting = new Promise<void>(resolve => { started = resolve })
  h.setAsk(() => { started(); return new Promise(resolve => { release = resolve }) })
  try {
    await exhaust(h, a); h.result(a, 'read', {})
    const pending = h.step(a, 1, 5); await waiting
    a.session = { tokens: 800 }
    release(answer(['确定']))
    assert.equal((await pending).messages.length, 0)
  } finally { h.dispose() }
})

for (const order of ['work-first', 'compact-first']) {
  test(`parallel batch ${order}: successful compact takes priority`, async () => {
    const h = host(false, 3); const a = h.agent(); h.setAsk(async () => answer(['确定']))
    try {
      await exhaust(h, a)
      if (order === 'work-first') h.result(a, 'edit', {})
      h.result(a, 'compact', { ok: true })
      if (order === 'compact-first') h.result(a, 'edit', {})
      await h.step(a, 1, 5)
      assert.equal(h.questions.length, 0)
    } finally { h.dispose() }
  })
}

test('unavailable optional question service never interrupts the agent', async () => {
  const h = host(false, 3); const a = h.agent()
  try { await exhaust(h, a); h.result(a, 'read', {}); assert.equal((await h.step(a, 1, 5)).messages.length, 0) } finally { h.dispose() }
})

test('guarded work in the final reminder batch never counts as executed', async () => {
  const h = host(true, 1); const a = h.agent(); h.setAsk(async () => answer(['确定']))
  try {
    await h.step(a, 1)
    assert.equal(h.denied(a, 'read'), true)
    h.result(a, 'read', undefined, true)
    await h.step(a, 1, 2)
    assert.equal(h.questions.length, 0)
    h.result(a, 'read', {})
    assert.equal((await h.step(a, 1, 3)).messages[0].source.kind, 'user')
  } finally { h.dispose() }
})

test('disabling strong reminders before or during confirmation prevents prompting and injection', async () => {
  for (const timing of ['before-step', 'during-lookup', 'during-question'] as const) {
    const h = host(false, 3); const a = h.agent()
    try {
      await exhaust(h, a); h.result(a, 'read', {})
      if (timing === 'before-step') h.setStrongRatio(0)
      if (timing === 'during-lookup') h.setResolver(async () => { h.setStrongRatio(0); return { context: { contextWindow: 1000 } } })
      h.setAsk(async () => { if (timing === 'during-question') h.setStrongRatio(0); return answer(['确定']) })
      const decision = await h.step(a, 1, 5)
      assert.equal(decision.messages.filter((message: any) => message.source.kind === 'user').length, 0)
      assert.equal(h.questions.length, timing === 'during-question' ? 1 : 0)
    } finally { h.dispose() }
  }
})

test('PTC nested work triggers but lookup-only and outer run_code do not', async () => {
  const h = host(false, 3); const a = h.agent(); h.setAsk(async () => answer(['确定']))
  try {
    await exhaust(h, a)
    h.result(a, 'compact_targets', candidates, false, true)
    h.result(a, 'run_code', {}, false, true)
    h.result(a, 'run_code', {})
    await h.step(a, 1, 5)
    assert.equal(h.questions.length, 0)
    h.result(a, 'read', {}, false, true)
    h.result(a, 'run_code', {})
    assert.equal((await h.step(a, 1, 6)).messages[0].source.kind, 'user')
    assert.equal(h.questions.length, 1)
  } finally { h.dispose() }
})

for (const order of ['read-first', 'compact-first']) {
  test(`PTC nested ${order}: successful compact wins over work`, async () => {
    const h = host(false, 3); const a = h.agent(); h.setAsk(async () => answer(['确定']))
    try {
      await exhaust(h, a)
      if (order === 'read-first') h.result(a, 'read', {}, false, true)
      h.result(a, 'compact', { ok: true }, false, true)
      if (order === 'compact-first') h.result(a, 'read', {}, false, true)
      h.result(a, 'run_code', {})
      await h.step(a, 1, 5)
      assert.equal(h.questions.length, 0)
    } finally { h.dispose() }
  })
}

for (const denial of ['third-party', 'approval', 'guard'] as const) {
  test(`PTC nested ${denial} rejection does not count as executed work`, async () => {
    const h = host(denial === 'guard', 1); const a = h.agent(); h.setAsk(async () => answer(['确定']))
    try {
      await h.step(a, 1)
      if (denial === 'guard') assert.ok(h.denial(a, 'read', true))
      h.result(a, 'read', undefined, true, true, denial === 'approval', false)
      h.result(a, 'run_code', {})
      await h.step(a, 1, 2)
      assert.equal(h.questions.length, 0)
    } finally { h.dispose() }
  })
}

test('PTC nested tool body failure counts after dispatch', async () => {
  const h = host(false, 1); const a = h.agent(); h.setAsk(async () => answer(['确定']))
  try {
    await h.step(a, 1)
    h.result(a, 'read', undefined, true, true)
    h.result(a, 'run_code', {})
    assert.equal((await h.step(a, 1, 2)).messages[0].source.kind, 'user')
  } finally { h.dispose() }
})

test('ABORTED_BEFORE_DISPATCH is not normal work even after the execute wrapper', async () => {
  const h = host(false, 1); const a = h.agent(); h.setAsk(async () => answer(['确定']))
  try {
    await h.step(a, 1)
    h.result(a, 'read', undefined, true, true, false, true, Symbol('aborted'), true)
    await h.step(a, 1, 2)
    assert.equal(h.questions.length, 0)
  } finally { h.dispose() }
})

test('parallel same-name calls use tokens to isolate a denied call from dispatched work', async () => {
  const h = host(true, 1); const a = h.agent(); h.setAsk(async () => answer(['确定']))
  try {
    await h.step(a, 1)
    const blocked = Symbol('blocked'); const allowed = Symbol('allowed')
    assert.ok(h.denial(a, 'read', false, blocked))
    h.setEnforce(false)
    h.result(a, 'read', undefined, true, false, false, false, blocked)
    h.result(a, 'read', {}, false, false, false, true, allowed)
    assert.equal((await h.step(a, 1, 2)).messages[0].source.kind, 'user')
  } finally { h.dispose() }
})

test('stale model lookup cannot delete the newer step burst', async () => {
  const h = host(false, 3); const a = h.agent()
  let release!: (value: { context: { contextWindow: number } }) => void
  let started!: () => void
  let calls = 0
  const waiting = new Promise<void>(resolve => { started = resolve })
  h.setResolver(() => ++calls === 1 ? (started(), new Promise(resolve => { release = resolve })) : Promise.resolve({ context: { contextWindow: 1000 } }))
  h.setAsk(async () => answer(['确定']))
  try {
    const stale = h.step(a, 1, 1); await waiting
    await h.step(a, 1, 2)
    release({ context: { contextWindow: 1000 } })
    await stale
    await h.step(a, 1, 3); await h.step(a, 1, 4)
    h.result(a, 'read', {})
    assert.equal((await h.step(a, 1, 5)).messages[0].source.kind, 'user')
  } finally { h.dispose() }
})

test('stale question completion does not remove a newer turn escalation', async () => {
  const h = host(false, 1); const a = h.agent()
  let release!: (value: unknown) => void
  let started!: () => void
  const waiting = new Promise<void>(resolve => { started = resolve })
  let calls = 0
  h.setAsk(() => ++calls === 1 ? (started(), new Promise(resolve => { release = resolve })) : Promise.resolve(answer(['确定'])))
  try {
    await h.step(a, 1); h.result(a, 'read', {})
    const stale = h.step(a, 1, 2); await waiting
    await h.step(a, 2); h.result(a, 'read', {})
    release(answer(['确定']))
    assert.equal((await stale).messages.length, 0)
    assert.equal((await h.step(a, 2, 2)).messages[0].source.kind, 'user')
    assert.equal(h.questions.length, 2)
  } finally { h.dispose() }
})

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

test('lookup cools strong reminders for the step interval, then resumes on actual occupancy', async () => {
  const h = host(); const a = h.agent()
  try {
    await h.step(a, 1)
    h.result(a, 'compact_targets', candidates)
    for (let step = 2; step <= 10; step++) {
      const decision = await h.step(a, 1, step)
      assert.equal(decision.messages.length, 0)
    }
    assert.match((await h.step(a, 1, 11)).messages[0].content[0].text, /Context pressure is high/)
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
      if (outcome === 'success') a.session.tokens = 300
      h.result(a, 'compact', outcome === 'success' ? { ok: true } : undefined, outcome === 'failure')
      assert.equal((await h.step(a, 1, 2)).messages.length, 0)
      assert.equal(h.denied(a), false)
      assert.equal((await h.step(a, 2)).messages.length, 1)
    } finally { h.dispose() }
  })
}

test('successful compaction rechecks actual cost and starts a fresh burst when still high', async () => {
  const h = host(true, 1); const a = h.agent()
  try {
    assert.equal((await h.step(a, 1)).messages.length, 1)
    h.result(a, 'compact', { ok: true })
    const decision = await h.step(a, 1, 2)
    assert.equal(decision.messages.length, 1)
    assert.match(decision.messages[0].content[0].text, /Context pressure is high/)
  } finally { h.dispose() }
})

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
      assert.equal((await h.step(a, 1, 11)).messages.length, 1, 'the post-compaction reading remains authoritative')
      await h.step(a, 1, 12)
      h.result(a, 'compact_targets', candidates)
      a.session.tokens = 407
      for (let step = 13; step <= 21; step++) assert.equal((await h.step(a, 1, step)).messages.length, 0)
      assert.equal((await h.step(a, 1, 22)).messages.length, 1, 'later lookup uses its own 400-token reading')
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
  const h = host(true, 3); const a = h.agent()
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

for (const count of [1, 3, 10]) {
  test(`strong burst emits exactly ${count} reminders then cools, and a new turn restores the guard`, async () => {
    const h = host(true, count); const a = h.agent()
    try {
      for (let step = 1; step <= count; step++) {
        assert.match((await h.step(a, 1, step)).messages[0].content[0].text, /Context pressure is high/)
      }
      assert.equal((await h.step(a, 1, count + 1)).messages.length, 0)
      const next = await h.step(a, 2)
      assert.match(next.messages[0].content[0].text, /Context pressure is high/)
      assert.equal(h.denied(a), true)
    } finally { h.dispose() }
  })
}

test('default burst survives lookup and blocked tool calls before cooling', async () => {
  const h = host(true, null); const a = h.agent()
  try {
    assert.equal((await h.step(a, 1)).messages.length, 1)
    h.result(a, 'compact_targets', candidates)
    assert.equal(h.denied(a), true)
    assert.equal((await h.step(a, 1, 2)).messages.length, 1)
    assert.equal(h.denied(a), false)
    assert.equal((await h.step(a, 1, 3)).messages.length, 1)
    assert.equal((await h.step(a, 1, 4)).messages.length, 0)
    a.session.tokens = 816
    for (let step = 5; step < 13; step++) assert.equal((await h.step(a, 1, step)).messages.length, 0)
    assert.match((await h.step(a, 1, 13)).messages[0].content[0].text, /Context pressure is high/)
  } finally { h.dispose() }
})

test('AutoReviewDeniedError on compact silently suppresses all reminders and escalation for the rest of the turn', async () => {
  const h = host(true, 3); const a = h.agent(); h.setAsk(async () => answer(['确定']))
  try {
    assert.equal((await h.step(a, 1, 1)).messages.length, 1)
    assert.equal(h.denied(a), true)
    h.result(a, 'compact', undefined, true, false, false, false, Symbol('compact'), false, true)
    assert.equal((await h.step(a, 1, 2)).messages.length, 0, 'strong burst must stop after Auto review denial')
    assert.equal(h.denied(a), false, 'guard must release after Auto review denial')
    h.result(a, 'read', {})
    assert.equal((await h.step(a, 1, 3)).messages.length, 0)
    assert.equal(h.questions.length, 0, 'proactive user prompt must not fire after Auto review denial')

    // Later interval steps in the same turn stay completely silent (no contradictory "do not retry" reminder).
    a.session.tokens = 900
    for (let step = 4; step <= 15; step++) {
      assert.equal((await h.step(a, 1, step)).messages.length, 0)
    }
    assert.equal(h.questions.length, 0)

    // Next turn resets the turn-scoped Auto review denial.
    const nextTurn = await h.step(a, 2, 1)
    assert.equal(nextTurn.messages.length, 1)
    assert.match(nextTurn.messages[0].content[0].text, /Context pressure is high/)
  } finally { h.dispose() }
})

test('AutoReviewDeniedError aborts a pending userQuestions prompt and stays isolated per session', async () => {
  const h = host(true, 1)
  const a = h.agent()
  const b = h.agent()
  let aborted = false
  let release!: (value: unknown) => void
  let asked!: () => void
  const waiting = new Promise<void>(resolve => { asked = resolve })
  h.setAsk((req: { signal: AbortSignal }) => {
    req.signal.addEventListener('abort', () => { aborted = true }, { once: true })
    asked()
    return new Promise(resolve => { release = resolve })
  })
  try {
    assert.equal((await h.step(a, 1, 1)).messages.length, 1)
    assert.equal((await h.step(b, 1, 1)).messages.length, 1)
    h.result(a, 'read', {})
    const pendingStep = h.step(a, 1, 2)
    await waiting

    // Auto review denies compact on session A while its confirmation prompt is pending.
    h.result(a, 'compact', undefined, true, false, false, false, Symbol('compact'), false, true)
    assert.equal(aborted, true, 'pending userQuestions prompt must abort on Auto review denial')
    release(answer(['确定']))
    assert.equal((await pendingStep).messages.length, 0, 'aborted prompt must not inject a user message')

    // Session A stays silent while session B is completely unaffected.
    assert.equal((await h.step(a, 1, 3)).messages.length, 0)
    assert.equal(h.denied(a), false)
    assert.equal(h.denied(b), true, 'session B guard must remain active')
    assert.equal((await h.step(b, 2, 1)).messages.length, 1, 'session B reminders must remain unaffected')
  } finally { h.dispose() }
})

test('a failed pressure lookup breaks the consecutive sequence', async () => {
  const h = host(true, 3); const a = h.agent()
  try {
    assert.equal((await h.step(a, 1)).messages.length, 1)
    h.setResolver(async () => { throw new Error('model info unavailable') })
    assert.equal((await h.step(a, 1, 2)).messages.length, 0)
    h.setResolver(async () => ({ context: { contextWindow: 1_000 } }))
    for (let step = 3; step <= 5; step++) assert.equal((await h.step(a, 1, step)).messages.length, 1)
    assert.equal((await h.step(a, 1, 6)).messages.length, 0)
  } finally { h.dispose() }
})

test('successful compaction rechecks pressure and interrupts a burst only when pressure falls', async () => {
  for (const tokens of [300, 700]) {
    const h = host(true, 3); const a = h.agent()
    try {
      await h.step(a, 1)
      a.session.tokens = tokens
      h.result(a, 'compact', { ok: true })
      const decision = await h.step(a, 1, 2)
      assert.equal(decision.messages.length, tokens === 700 ? 1 : 0)
      if (tokens === 700) assert.match(decision.messages[0].content[0].text, /Context pressure is high/)
    } finally { h.dispose() }
  }
})

test('refusal interrupts the burst but preserves later interval reminders without a guard', async () => {
  const h = host(true, 3); const a = h.agent()
  try {
    await h.step(a, 1)
    h.reject(a)
    h.result(a, 'compact', undefined, true)
    a.session.tokens = 900
    for (let step = 2; step < 11; step++) assert.equal((await h.step(a, 1, step)).messages.length, 0)
    const decision = await h.step(a, 1, 11)
    assert.match(decision.messages[0].content[0].text, /Context pressure:/)
    assert.match(decision.messages[0].content[0].text, /do not retry/)
    assert.doesNotMatch(decision.messages[0].content[0].text, /Make one attempt|call compact/i)
    assert.equal(h.denied(a), false)
  } finally { h.dispose() }
})

test('pressure below the strong threshold stops the burst; the interval then follows actual occupancy', async () => {
  const h = host(true, 3); const a = h.agent()
  try {
    await h.step(a, 1)
    a.session.tokens = 300
    assert.equal((await h.step(a, 1, 2)).messages.length, 0)
    a.session.tokens = 400
    for (let step = 3; step < 11; step++) assert.equal((await h.step(a, 1, step)).messages.length, 0)
    // Actual occupancy above the interval threshold resumes after the step
    // interval; no new content is required.
    assert.match((await h.step(a, 1, 11)).messages[0].content[0].text, /Context pressure:/)
  } finally { h.dispose() }
})

test('changing burst length applies at the next step', async () => {
  const h = host(true, 3); const a = h.agent()
  try {
    await h.step(a, 1)
    h.setRepeats(1)
    assert.equal((await h.step(a, 1, 2)).messages.length, 0)
    h.setRepeats(2)
    assert.equal((await h.step(a, 2)).messages.length, 1)
    assert.equal((await h.step(a, 2, 2)).messages.length, 1)
    assert.equal((await h.step(a, 2, 3)).messages.length, 0)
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
