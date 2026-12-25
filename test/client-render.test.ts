/**
 * Load the shipped settings page, render it headlessly, and assert what a reader sees.
 *
 * The page must look like an official settings page, so it renders through the
 * shared primitives rather than its own chrome. Those primitives import CSS and
 * cannot load in Node, so this file stubs them with the same prop contract and
 * checks the page's own wiring: every field is drawn with its copy and its value,
 * the booleans render as switches, and a namespace the Host does not serve says
 * so instead of drawing controls nothing would accept.
 *
 * Run with `node --test test/client-render.test.ts` after building.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createElement as h } from 'react'
import type { ChangeEvent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { build } from 'esbuild'
import type { SettingsFieldSpec, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from '../src/client/contracts.ts'
import type { SpanCardState, SpanFieldStates } from '../src/client/settings-controller.ts'
import type { SpanSettingsProps } from '../src/client/settings-page.tsx'
import { settingsWindowRulesField } from '../src/client/fields.ts'

type ClientExports = Pick<typeof import('../src/client/index.ts'), 'SpanSettingsPage' | 'zh'>
type Primitives = typeof import('@deepseek-ai/dsh-client-ui-primitives')

const require = createRequire(import.meta.url)
const fieldSpec = (field: string): SettingsFieldSpec => ({ field, format: () => '', parse: () => undefined })

/** The prop contract of the shared primitives, rendered as plain markup. */
const controls = {
  SettingsForm: ({ labels, state, onSave, children }) => {
    if (!state.available) return h('p', { role: 'status' }, labels.unavailable)
    return h('div', null,
      state.writable ? null : h('p', { role: 'status' }, labels.readOnly),
      children,
      h('div', null,
        state.failed ? h('p', { role: 'status' }, labels.saveFailed) : null,
        h('button', { type: 'button', 'data-save': '', disabled: !state.dirty || state.invalid || state.saving, onClick: onSave },
          state.saving ? labels.saving : labels.save)))
  },
  SettingsValueField: props => h('div', { 'data-field': props.id },
    h('label', { htmlFor: props.id }, props.label),
    h('input', { id: props.id, value: props.text, readOnly: true, disabled: props.disabled }),
    h('p', null, props.invalid ? props.invalidLabel : props.hint),
    props.overridden ? h('button', { type: 'button', 'data-reset': props.id, onClick: props.onReset }, props.resetLabel) : null),
  Switch: ({ checked, label, disabled, onChange }) => h('input', {
    type: 'checkbox', 'aria-label': label, checked, readOnly: true, disabled,
    onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.currentTarget.checked),
  }),
} satisfies Pick<Primitives, 'SettingsForm' | 'SettingsValueField' | 'Switch'>

const primitives = {
  ...controls,
  settingsNumberField: fieldSpec,
  settingsTextField: fieldSpec,
}

const loader: { definition?: { id: string; factory: (resolve: (id: string) => unknown) => ClientExports }; load(definition: NonNullable<typeof loader.definition>): void } = {
  load(definition) { this.definition = definition },
}
Object.defineProperty(globalThis, 'window', { value: { __ModuleLoader__: loader }, configurable: true })
const bundle = new URL('../dist/client.js', import.meta.url)
assert.ok(existsSync(bundle), 'the browser half is not built: run npm run build')
await import(bundle.href)
assert.ok(loader.definition, 'shipped bundle did not register a factory')
assert.equal(loader.definition.id, 'dsh-span-compaction')
const resolve = (id: string) => {
  if (id === 'react') return require('react')
  if (id === 'react/jsx-runtime') return require('react/jsx-runtime')
  if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`unexpected require ${id}`)
}
const client = loader.definition.factory(resolve)

const t: Translate = key => client.zh[key] ?? key

/** Store values a saved page reports. */
const FIELDS: SpanFieldStates = {
  spanBudgetTokens: { text: '160000', overridden: false, invalid: false },
  thresholdRatio: { text: '0.8', overridden: false, invalid: false },
  toolsEnabled: { text: 'on', overridden: false, invalid: false },
  currentTurnCandidates: { text: 'off', overridden: false, invalid: false },
  currentTurnRetainSteps: { text: '3', overridden: false, invalid: false },
  nudgeEnabled: { text: 'off', overridden: true, invalid: false },
  nudgeEnforce: { text: 'off', overridden: false, invalid: false },
  nudgeRatio: { text: '0.7', overridden: false, invalid: false },
  nudgeStrongRatio: { text: '0.25', overridden: false, invalid: false },
  nudgeStrongRepeats: { text: '2', overridden: false, invalid: false },
  nudgeInlineTargets: { text: 'off', overridden: false, invalid: false },
  nudgeMinTokens: { text: '50000', overridden: false, invalid: false },
  nudgeEverySteps: { text: '8', overridden: false, invalid: false },
  approveCompact: { text: 'on', overridden: false, invalid: false },
  exemptTargets: { text: 'on', overridden: false, invalid: false },
  debugEnabled: { text: 'off', overridden: false, invalid: false },
  nudgeWindowRules: { text: '[]', overridden: false, invalid: false },
}

type Overrides = { shell?: Partial<SettingsFormShell>; fields?: Partial<SpanFieldStates> }

/** Props the renderer binds for this page, over fixed state. */
function propsFor(over: Overrides = {}): SpanSettingsProps {
  const state: SpanCardState = {
    available: true,
    writable: true,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    ...FIELDS,
    ...over.fields,
    ...over.shell,
  }
  return {
    t,
    edit: () => {},
    resetField: () => {},
    save: () => {},
    discard: () => {},
    hooks: { spanCard: { getSnapshot: () => state, subscribe: () => () => {}, set: () => {}, update: () => {} } },
    useSpanCard: select => select(state),
  }
}

const render = (overrides?: Overrides) => renderToStaticMarkup(h(client.SpanSettingsPage, propsFor(overrides)))

test('the summary view renders the one-line description', () => {
  const markup = renderToStaticMarkup(h(client.SpanSettingsPage, { ...propsFor(), view: 'summary' }))
  assert.match(markup, /重放预算、模型压缩工具与上下文压力提醒/)
})

test('every field is drawn with its own copy', () => {
  const markup = render()
  assert.match(markup, /重放预算（token）/)
  assert.match(markup, /自动压缩阈值/)
  assert.match(markup, /压缩工具/)
  assert.match(markup, /推荐当前轮次较早片段/)
  assert.match(markup, /当前轮次保留的最近步数/)
  assert.match(markup, /结构完整不代表内容安全/)
  assert.match(markup, /上下文压力提醒/)
  assert.match(markup, /强提醒工具拦截/)
  assert.match(markup, /候选查询结束、压缩结束或首次拦截后，下一步解除/)
  assert.match(markup, /不保证一定执行压缩/)
  assert.match(markup, /提醒上下文比例/)
  assert.match(markup, /连续强提醒次数/)
  assert.match(markup, /首条提醒计入总次数/)
  assert.match(markup, /提醒内联候选快照/)
  assert.match(markup, /结构边界已由插件初步校验/)
  assert.match(markup, /触发提醒的最少 token/)
  assert.match(markup, /提醒间隔步数/)
  assert.match(markup, /压缩前请求确认/)
  assert.match(markup, /候选列表免审查/)
  assert.match(markup, /打开调试功能/)
  assert.match(markup, /只预览压力确认弹窗/)
  assert.match(markup, /默认 160,000/)
})

test('numbers render as inputs holding the stored value', () => {
  const markup = render()
  for (const field of ['spanBudgetTokens', 'thresholdRatio', 'currentTurnRetainSteps', 'nudgeRatio', 'nudgeStrongRatio', 'nudgeStrongRepeats', 'nudgeMinTokens', 'nudgeEverySteps']) {
    assert.match(markup, new RegExp(`id="plugin-config-span-${field}"`))
  }
  assert.match(markup, /value="160000"/)
  assert.match(markup, /value="0.7"/)
  assert.match(markup, /value="50000"/)
})

test('booleans render as switches reflecting the staged value', () => {
  const markup = render()
  assert.equal((markup.match(/type="checkbox"/g) ?? []).length, 8)
  assert.match(markup, /aria-label="推荐当前轮次较早片段" readOnly=""\/>/)
  assert.match(markup, /aria-label="强提醒工具拦截" readOnly=""\/>/)
  assert.match(markup, /aria-label="提醒内联候选快照" readOnly=""\/>/)
  const onMarkup = render({ fields: { nudgeEnforce: { text: 'on', overridden: true, invalid: false } } })
  assert.match(onMarkup, /aria-label="强提醒工具拦截" readOnly="" checked=""/)
  assert.match(markup, /aria-label="压缩工具" readOnly="" checked=""/)
  assert.match(markup, /aria-label="上下文压力提醒" readOnly=""\/>/)
  assert.doesNotMatch(markup, /aria-label="上下文压力提醒" readOnly="" checked/)
  assert.match(markup, /aria-label="打开调试功能" readOnly=""\/>/)
  assert.doesNotMatch(markup, /aria-label="打开调试功能" readOnly="" checked/)
})

test('an overridden switch offers the same badge and reset as a field', () => {
  const markup = render()
  assert.match(markup, /已覆盖/)
  assert.match(markup, />恢复继承值</)
})

test('the form draws the official save control and blocks a clean save', () => {
  const markup = render()
  assert.match(markup, /data-save=""/)
  assert.match(markup, /data-save="" disabled=""/)
  assert.match(markup, />保存</)
})

test('a staged edit enables the save', () => {
  const markup = render({ shell: { dirty: true } })
  assert.doesNotMatch(markup, /data-save="" disabled=""/)
})

test('an unavailable namespace says so instead of drawing controls', () => {
  const markup = render({ shell: { available: false, writable: false } })
  assert.match(markup, /此插件当前未加载，无法配置。/)
  assert.doesNotMatch(markup, /type="checkbox"/)
})

test('a read-only deployment still draws the fields and says why', () => {
  const markup = render({ shell: { writable: false } })
  assert.match(markup, /此部署的配置为只读。/)
  assert.match(markup, /type="checkbox"/)
})

test('the approval hint explains Full access and ordering limits', () => {
  const markup = render()
  assert.match(markup, /“完全权限”档无需确认/)
  assert.ok(markup.includes('Auto 审查若先执行（包括重载后），仍可能触发'))
})

test('a zero budget explains unlimited replay and one retry with the default', () => {
  const markup = render({ fields: { spanBudgetTokens: { text: '0', overridden: true, invalid: false } } })
  assert.match(markup, /value="0"/)
  assert.match(markup, /设为 0 时，自动压缩不限制重放长度/)
  assert.match(markup, /失败后用默认预算重试一次/)
})

test('an invalid draft shows the invalid copy', () => {
  const markup = render({ fields: { spanBudgetTokens: { text: 'abc', overridden: true, invalid: true } } })
  assert.match(markup, /请输入数字；留空表示使用默认值。/)
})

test('window rules show rows, validation, and read-only controls', () => {
  const markup = render({ fields: { nudgeWindowRules: { text: '[{"maxWindowTokens":128000,"ratio":0.2,"strongRatio":0.3,"minTokens":100}]', overridden: true, invalid: true } }, shell: { writable: false } })
  assert.match(markup, /分窗口提醒规则/)
  assert.match(markup, /规则窗口 token/)
  assert.match(markup, /不超过规则窗口值的 10%/)
  assert.match(markup, /value="128000"/)
  assert.match(markup, /规则窗口值须为不重复的正整数/)
  assert.match(markup, /disabled=""[^>]*>＋ 添加规则/)
  assert.match(markup, /删除规则/)
  assert.match(markup, /<ul[^>]*><li/)
  assert.doesNotMatch(markup, /<table/)
  assert.match(markup, /规则 1/)
  assert.match(markup, /grid-template-columns:repeat\(auto-fit/)
  assert.match(markup, /aria-label="规则窗口 token 1"/)
  assert.match(markup, /aria-describedby="span-window-rules-error"/)
  assert.match(markup, /id="span-window-rules-error" role="alert"/)
})

test('window rule cards wire add, edit and remove to staged edits', () => {
  const edits: Array<[string, string]> = []
  const props = { ...propsFor({ fields: { nudgeWindowRules: { text: '[{"maxWindowTokens":128000,"ratio":0.2,"strongRatio":0.3,"minTokens":100}]', overridden: false, invalid: false } } }), edit: (field: string, text: string) => { edits.push([field, text]) } }
  type Element = { type: string | ((props: never) => Element); props: { children?: unknown; [key: string]: unknown } }
  const page = client.SpanSettingsPage(props) as unknown as Element
  const children = page.props.children as Element[]
  const editorElement = children[1]!
  const editor = (editorElement.type as (props: unknown) => Element)(editorElement.props)
  const descendants = (node: unknown): Element[] => {
    if (Array.isArray(node)) return node.flatMap(descendants)
    if (!node || typeof node !== 'object' || !('props' in node)) return []
    const element = node as Element
    return [element, ...descendants(element.props.children)]
  }
  const nodes = descendants(editor)
  const input = nodes.find(node => node.type === 'input' && node.props['aria-label'] === '提醒比例 1')!
  ;(input.props.onChange as (event: unknown) => void)({ currentTarget: { value: '0.4' } })
  assert.equal(edits[0]?.[0], 'nudgeWindowRules')
  assert.equal(JSON.parse(edits[0]![1])[0].ratio, '0.4')
  const remove = nodes.find(node => node.type === 'button' && node.props['aria-label'] === '删除规则 1')!
  ;(remove.props.onClick as () => void)()
  assert.deepEqual(JSON.parse(edits[1]![1]), [])
  const add = nodes.find(node => node.type === 'button' && Array.isArray(node.props.children) && node.props.children.includes('添加规则'))!
  ;(add.props.onClick as () => void)()
  assert.equal(JSON.parse(edits[2]![1]).length, 2)
})

test('window rule conversion accepts empty and valid lists and rejects malformed rules', () => {
  const spec = settingsWindowRulesField()
  assert.equal(spec.format(undefined), '[]')
  assert.deepEqual(spec.parse('[]'), { kind: 'set', value: [] })
  const row = { maxWindowTokens: '128000', ratio: '0.2', strongRatio: '0.3', minTokens: '0' }
  assert.deepEqual(spec.parse(JSON.stringify([row])), { kind: 'set', value: [{ maxWindowTokens: 128000, ratio: 0.2, strongRatio: 0.3, minTokens: 0 }] })
  for (const rows of [
    [row, row], [{ ...row, maxWindowTokens: '0' }], [{ ...row, maxWindowTokens: '1.5' }],
    [{ ...row, ratio: '' }], [{ ...row, ratio: '0.009' }], [{ ...row, strongRatio: '0.1' }],
    [{ ...row, strongRatio: '1.1' }], [{ ...row, minTokens: '-1' }], [{ ...row, minTokens: '1.5' }],
  ]) assert.equal(spec.parse(JSON.stringify(rows)), undefined)
  assert.equal(spec.parse('{'), undefined)
})

test('window rules share atomic save, discard, and revision-fenced failure with scalar fields', async () => {
  const compiled = await build({
    entryPoints: ['node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/form-model.ts'],
    bundle: true, write: false, format: 'esm', platform: 'node',
    plugins: [{ name: 'test-store', setup(build) {
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-store$/ }, () => ({ path: 'store', namespace: 'test' }))
      build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export function createSnapshotStore(value) { return { getSnapshot: () => value, set: next => { value = next }, subscribe: () => () => {} } }', loader: 'js' }))
    } }],
  })
  const source = compiled.outputFiles[0]!.text
  const { SettingsFormModel, settingsNumberField } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  let revision = 4
  let accept = true
  let storedRules: unknown[] = []
  const calls: { ops: unknown; revision: number | undefined }[] = []
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { nudgeWindowRules: storedRules, nudgeRatio: 0.2 }, base: {}, user: {}, writable: true, revision }),
    subscribe: () => () => {},
    mutate: async (ops: unknown, expectedRevision: number | undefined) => { calls.push({ ops, revision: expectedRevision }); return accept },
  }
  const model = new SettingsFormModel(scope, [settingsWindowRulesField(), settingsNumberField('nudgeRatio')])
  const actions = model.actions()
  const rules = [{ maxWindowTokens: 128000, ratio: 0.2, strongRatio: 0.3, minTokens: 0 }]
  actions.edit('nudgeWindowRules', JSON.stringify(rules))
  actions.edit('nudgeRatio', '0.4')
  revision = 5
  accept = false
  await model.save()
  assert.equal(calls[0]?.revision, 4)
  assert.deepEqual(calls[0]?.ops, [
    { op: 'set', path: ['nudgeWindowRules'], value: rules },
    { op: 'set', path: ['nudgeRatio'], value: 0.4 },
  ])
  assert.equal(model.shell().failed, true)
  assert.equal(model.field('nudgeWindowRules').text, JSON.stringify(rules))
  actions.discard()
  assert.equal(model.field('nudgeWindowRules').text, '[]')
  storedRules = rules
  actions.edit('nudgeWindowRules', '[]')
  accept = true
  await model.save()
  assert.deepEqual(calls[1]?.ops, [{ op: 'set', path: ['nudgeWindowRules'], value: [] }])
  assert.equal(calls[1]?.revision, 5)
  assert.equal(model.shell().dirty, false)
  model.dispose()
})
