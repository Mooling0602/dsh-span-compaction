/** Isolated Client tests; bundle in memory without changing shipped artifacts. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

type LocalizedText = { en: string; [locale: string]: string }
type Snapshot = { channel: 'waterfall' | 'rpc' | 'none'; closed: boolean }
const result = await build({ entryPoints: ['src/client/pressure-approval.tsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/jsx-runtime'] })
const module = { exports: {} as any }
new Function('module', 'exports', 'require', result.outputFiles[0]!.text)(module, module.exports, (id: string) => {
  throw new Error(`unexpected module ${id}`)
})
const { PRESSURE_CONFIRM_ID, selectPressureApproval, PressureApproval, mountPressureApproval } = module.exports

function question(overrides: Record<string, unknown> = {}) {
  return {
    id: PRESSURE_CONFIRM_ID,
    question: '中文问题',
    detail: '中文说明',
    options: [{ label: '不用了' }, { label: '确定' }],
    intent: {
      kind: 'approval' as const,
      approve: '确定',
      reject: '不用了',
      display: {
        question: { en: 'Confirm the reminder?', zh: '中文问题' },
        detail: { en: 'English detail', zh: '中文说明' },
        approve: { en: 'Confirm', zh: '确定' },
      },
    },
    ...overrides,
  }
}

function fixture(itemOverrides: Record<string, unknown> = {}) {
  let snapshot: Snapshot = { channel: 'waterfall', closed: false }
  const calls: any[] = []
  let action: (value: any) => Promise<void> = async () => {}
  const pending = {
    kind: 'question', key: 'test-question',
    questions: [question(itemOverrides)],
    getSnapshot: () => snapshot,
    answer: (value: any) => { calls.push(value); return action(value) },
  }
  return { pending, calls, setSnapshot: (value: Snapshot) => { snapshot = value }, setAction: (value: typeof action) => { action = value } }
}

function renderCard(pending: ReturnType<typeof fixture>['pending'], resolveText?: (text: LocalizedText) => string) {
  const calls: { name: string; props: Record<string, any> }[] = []
  const matched = selectPressureApproval({ pendingInteraction: pending })
  assert.ok(matched)
  const tree = PressureApproval({
    matched,
    ...(resolveText === undefined ? {} : { resolveText }),
    renderFactorySlot: (name: string, props: Record<string, any>) => {
      calls.push({ name, props })
      return 'official-card'
    },
  })
  return { tree, calls }
}

test('only the exact single two-choice question is admitted', () => {
  const f = fixture()
  const match = selectPressureApproval({ pendingInteraction: f.pending })
  assert.ok(match)
  assert.equal(match.approve, '确定')
  assert.equal(match.reject, '不用了')
  const original = f.pending.questions[0]!
  for (const item of [
    { ...original, id: 'someone-else' }, { ...original, multiSelect: true },
    { ...original, intent: { ...original.intent, kind: 'plan-review' } },
    { ...original, intent: { ...original.intent, always: 'always' } },
    { ...original, intent: { ...original.intent, remember: { approve: '确定', reject: '不用了' } } },
    { ...original, intent: { ...original.intent, reject: '拒绝' } },
    { ...original, options: [...original.options, { label: '其他' }] },
    { ...original, options: [{ label: '不用了' }] },
  ]) assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, questions: [item] } }), null)
  assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, questions: [original, original] } }), null)
  assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, review: [] } }), null)
  assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, kind: 'approval' } }), null)
  assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, getSnapshot: undefined } }), null)
  assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, answer: undefined } }), null)
})

test('delegates to the official shared approval card instead of drawing its own controls', () => {
  const { tree, calls } = renderCard(fixture().pending, text => text.zh ?? text.en)
  assert.equal(tree, 'official-card')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.name, 'conversation.approval.card')
  const props = calls[0]!.props
  assert.deepEqual(Object.keys(props).sort(), ['allowLabel', 'canAnswer', 'description', 'onAllow', 'onReject', 'requestKey', 'title'])
  assert.equal(props.requestKey, 'test-question')
  assert.equal(props.title, '中文问题')
  assert.equal(props.description, '中文说明')
  assert.equal(props.allowLabel, '确定')
  assert.equal(typeof props.canAnswer, 'function')
  assert.equal(typeof props.onAllow, 'function')
  assert.equal(typeof props.onReject, 'function')
})

test('the official card receives copy in the active UI locale', () => {
  const { calls } = renderCard(fixture().pending, text => text.en)
  assert.equal(calls[0]!.props.title, 'Confirm the reminder?')
  assert.equal(calls[0]!.props.description, 'English detail')
  assert.equal(calls[0]!.props.allowLabel, 'Confirm')
})

test('without localized intent copy the card falls back to the question text', () => {
  const { calls } = renderCard(fixture({ intent: { kind: 'approval', approve: '确定', reject: '不用了' } }).pending, text => text.en)
  assert.equal(calls[0]!.props.title, '中文问题')
  assert.equal(calls[0]!.props.description, '中文说明')
  assert.equal(calls[0]!.props.allowLabel, '确定')
})

test('answer actions keep the original labels and follow the question channel', async () => {
  const f = fixture()
  const { calls } = renderCard(f.pending)
  const props = calls[0]!.props
  assert.equal(props.canAnswer(), true)
  f.setSnapshot({ channel: 'none', closed: false })
  assert.equal(props.canAnswer(), false)
  f.setSnapshot({ channel: 'rpc', closed: false })
  assert.equal(props.canAnswer(), true)
  f.setSnapshot({ channel: 'waterfall', closed: true })
  assert.equal(props.canAnswer(), false)
  f.setSnapshot({ channel: 'waterfall', closed: false })
  await props.onAllow()
  await props.onReject()
  assert.deepEqual(f.calls, [
    { answers: [{ id: PRESSURE_CONFIRM_ID, selected: ['确定'] }] },
    { answers: [{ id: PRESSURE_CONFIRM_ID, selected: ['不用了'] }] },
  ])
})

test('a rejected answer reaches the official card so it can re-enable', async () => {
  const f = fixture()
  f.setAction(() => Promise.reject(new Error('disconnected')))
  const { calls } = renderCard(f.pending)
  await assert.rejects(calls[0]!.props.onAllow(), /disconnected/)
  assert.equal(f.calls.length, 1)
})

test('Cordis registers the official-card handoff only with session UI', () => {
  let registered: any
  let disposed = false
  const slots = {
    register(options: any, component: unknown) { registered = { options, component }; return () => { disposed = true } },
    inject(name: string, callback: () => () => void) { assert.equal(name, 'conversation.composer'); release = callback(); return release },
  }
  let release: (() => void) | undefined
  const ctx = {
    get: (name: string) => name === 'uiSession' ? {} : undefined,
    locale: { resolveText: (text: LocalizedText) => text.zh ?? text.en },
    slots,
    inject(names: string[], callback: (ctx: any) => void) { assert.deepEqual(names, ['slots', 'uiSession', 'locale']); callback(ctx) },
  }
  mountPressureApproval(ctx)
  assert.equal(registered.options.priority, -1)
  assert.equal(registered.options.select, selectPressureApproval)
  assert.equal(registered.component, PressureApproval)
  const face = registered.options.inject()
  assert.equal(face.resolveText({ en: 'Confirm', zh: '确定' }), '确定')
  release?.()
  assert.ok(disposed)
})

test('no registration happens without the session UI service', () => {
  let registered: any
  const slots = {
    register(options: any) { registered = options },
    inject(_name: string, callback: () => () => void) { callback() },
  }
  const ctx = {
    get: () => undefined,
    locale: { resolveText: (text: LocalizedText) => text.zh ?? text.en },
    slots,
    inject(_names: string[], callback: (ctx: any) => void) { callback(ctx) },
  }
  mountPressureApproval(ctx)
  assert.equal(registered, undefined)
})
