/** Isolated Client tests; bundle in memory without changing shipped artifacts. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

type Element = { type: string; props: Record<string, any> }
type Snapshot = { channel: 'waterfall' | 'rpc' | 'none'; closed: boolean }
const hooks: any[] = []
let cursor = 0
let cleanup: (() => void) | undefined
const react = {
  useState(initial: unknown) {
    const i = cursor++
    if (!(i in hooks)) hooks[i] = initial
    return [hooks[i], (value: unknown) => { hooks[i] = value }]
  },
  useRef(initial: unknown) {
    const i = cursor++
    if (!(i in hooks)) hooks[i] = { current: initial }
    return hooks[i]
  },
  useEffect(callback: () => () => void) { cursor++; if (!cleanup) cleanup = callback() },
  useSyncExternalStore(_subscribe: unknown, getSnapshot: () => Snapshot) { cursor++; return getSnapshot() },
}
const jsx = { jsx: (type: string, props: object) => ({ type, props }), jsxs: (type: string, props: object) => ({ type, props }) }
const result = await build({ entryPoints: ['src/client/pressure-approval.tsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/jsx-runtime'] })
const module = { exports: {} as any }
new Function('module', 'exports', 'require', result.outputFiles[0]!.text)(module, module.exports, (id: string) => {
  if (id === 'react') return react
  if (id === 'react/jsx-runtime') return jsx
  throw new Error(`unexpected module ${id}`)
})
const { PRESSURE_CONFIRM_ID, selectPressureApproval, PressureApproval, mountPressureApproval } = module.exports

function fixture() {
  let snapshot: Snapshot = { channel: 'waterfall', closed: false }
  const calls: any[] = []
  let action: (value: any) => Promise<void> = async () => {}
  const pending = {
    kind: 'question', key: 'test-question',
    questions: [{ id: PRESSURE_CONFIRM_ID, question: '中文问题', detail: '不得展示的英文正文', options: [{ label: '不用了' }, { label: '确定' }], intent: { kind: 'approval', approve: '确定', reject: '不用了' } }],
    subscribe: () => () => {}, getSnapshot: () => snapshot,
    answer: (value: any) => { calls.push(value); return action(value) },
  }
  return { pending, calls, setSnapshot: (value: Snapshot) => { snapshot = value }, setAction: (value: typeof action) => { action = value } }
}
function render(pending: ReturnType<typeof fixture>['pending']): Element {
  cursor = 0
  const wrapper = PressureApproval({ matched: selectPressureApproval({ pendingInteraction: pending }) })
  return wrapper.type(wrapper.props)
}
function buttons(element: Element): Element[] {
  const nodes: Element[] = []
  const visit = (value: any) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) return value.forEach(visit)
    if (value.type === 'button') nodes.push(value)
    visit(value.props?.children)
  }
  visit(element)
  return nodes
}
function reset() { cleanup?.(); cleanup = undefined; hooks.length = 0; cursor = 0 }

test('only the exact single two-choice question is admitted', () => {
  const f = fixture()
  assert.ok(selectPressureApproval({ pendingInteraction: f.pending }))
  const original = f.pending.questions[0]!
  for (const item of [
    { ...original, id: 'someone-else' }, { ...original, multiSelect: true },
    { ...original, intent: { ...original.intent, kind: 'plan-review' } },
    { ...original, intent: { ...original.intent, always: 'always' } },
    { ...original, options: [...original.options, { label: '其他' }] },
  ]) assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, questions: [item] } }), null)
  assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, questions: [original, original] } }), null)
  assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, review: [] } }), null)
  assert.equal(selectPressureApproval({ pendingInteraction: { ...f.pending, kind: 'approval' } }), null)
})

test('the card renders only the question and exactly the two requested buttons', () => {
  reset()
  const tree = render(fixture().pending)
  const text = JSON.stringify(tree)
  assert.match(text, /中文问题/)
  assert.doesNotMatch(text, /不得展示的英文正文/)
  assert.deepEqual(buttons(tree).map(button => button.props.children), ['不用了', '确定'])
  reset()
})

test('submissions map to original labels, block duplicates and allow retry after failure', async () => {
  reset()
  const f = fixture()
  let reject!: (error: Error) => void
  f.setAction(() => new Promise((_, fail) => { reject = fail }))
  let tree = render(f.pending)
  buttons(tree)[1]!.props.onClick(); buttons(tree)[0]!.props.onClick()
  assert.deepEqual(f.calls, [{ answers: [{ id: PRESSURE_CONFIRM_ID, selected: ['确定'] }] }])
  assert.ok(buttons(render(f.pending)).every(button => button.props.disabled))
  reject(new Error('disconnected'))
  await new Promise(resolve => setImmediate(resolve))
  tree = render(f.pending)
  assert.match(JSON.stringify(tree), /提交失败/)
  f.setAction(async () => {})
  buttons(tree)[0]!.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.calls[1], { answers: [{ id: PRESSURE_CONFIRM_ID, selected: ['不用了'] }] })
  f.setSnapshot({ channel: 'none', closed: false })
  tree = render(f.pending)
  assert.ok(buttons(tree).every(button => button.props.disabled))
  buttons(tree)[1]!.props.onClick()
  f.setSnapshot({ channel: 'waterfall', closed: false })
  assert.ok(buttons(render(f.pending)).every(button => !button.props.disabled))
  f.setSnapshot({ channel: 'waterfall', closed: true })
  buttons(render(f.pending))[1]!.props.onClick()
  assert.equal(f.calls.length, 2)
  reset()
})

test('a rejected submission after unmount does not update a removed card', async () => {
  reset()
  const f = fixture()
  let reject!: (error: Error) => void
  f.setAction(() => new Promise((_, fail) => { reject = fail }))
  buttons(render(f.pending))[1]!.props.onClick()
  cleanup?.()
  const before = [hooks[1], hooks[2]]
  reject(new Error('request withdrawn'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([hooks[1], hooks[2]], before)
  reset()
})

test('Cordis registers a disposable, early composer contribution only with session UI', () => {
  let registered: any
  let disposed = false
  const slots = {
    register(options: any, component: unknown) { registered = { options, component }; return () => { disposed = true } },
    inject(name: string, callback: () => () => void) { assert.equal(name, 'conversation.composer'); release = callback(); return release },
  }
  let release: (() => void) | undefined
  const ctx = { get: () => true, slots, inject(names: string[], callback: (ctx: any) => void) { assert.deepEqual(names, ['slots', 'uiSession']); callback(ctx) } }
  mountPressureApproval(ctx)
  assert.equal(registered.options.priority, -1)
  assert.equal(registered.options.select, selectPressureApproval)
  assert.equal(registered.component, PressureApproval)
  release?.()
  assert.ok(disposed)
})
