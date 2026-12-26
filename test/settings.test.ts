/**
 * Checks the settings page's field declaration against the copy and the Host
 * schema.
 *
 * The page renders one control per declared field, so a field the Host schema
 * does not have would be a draft no write could land, and a copy key missing
 * from a dictionary would show up as a raw key on the phone. Both are cheap to
 * assert here and expensive to notice on the page.
 *
 * Run with `node test/settings.test.ts`.
 */

import assert from 'node:assert/strict'
import { FIELDS, RULE_FIELD, settingsBooleanField, settingsStrongRepeatsField } from '../src/client/fields.ts'
import { en, zh, type LocaleKey } from '../src/client/locales.ts'

let passed = 0
function test(name: string, body: () => void) {
  try {
    body()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}\n${(error as Error).stack}`)
    process.exitCode = 1
  }
}

/** Flat field names the page edits. */
const NAMES = [...FIELDS.map(field => field.field), RULE_FIELD]

test('the page declares one control per setting, flat and in order', () => {
  assert.deepEqual(NAMES, [
    'spanBudgetTokens',
    'thresholdRatio',
    'toolsEnabled',
    'currentTurnCandidates',
    'currentTurnRetainSteps',
    'nudgeEnabled',
    'nudgeEnforce',
    'nudgeRatio',
    'nudgeStrongRatio',
    'nudgeStrongRepeats',
    'nudgeInlineTargets',
    'nudgeMinTokens',
    'nudgeEverySteps',
    'approveCompact',
    'exemptTargets',
    'debugEnabled',
    'nudgeWindowRules',
  ])
  assert.equal(new Set(NAMES).size, NAMES.length)
})

test('every field has copy in both dictionaries', () => {
  const keys: LocaleKey[] = ['title', 'overridden', 'reset', 'invalid', 'unavailable', 'readOnly', 'saveFailed', 'save', 'saving',
    'windowRules', 'windowRulesHint', 'windowRulesInvalid', 'windowMax', 'windowRatio', 'windowStrong', 'windowMin', 'rule', 'addRule', 'removeRule', 'noRules']
  for (const field of FIELDS) keys.push(field.label as LocaleKey, field.hint as LocaleKey)
  for (const [language, dictionary] of Object.entries({ en, zh })) {
    for (const key of keys) assert.ok((dictionary[key] ?? '').length > 0, `${language} is missing ${key}`)
  }
})

test('enforcement copy states the default is off in both languages', () => {
  assert.match(en.enforceHint, /^Default off\./)
  assert.match(zh.enforceHint, /^默认关闭。/)
  assert.match(en.enforceHint, /compaction result.*next step/)
  assert.match(zh.enforceHint, /压缩结束.*下一步解除/)
})

test('the debug switch copy names the preview command and no-op behavior', () => {
  assert.equal(zh.debug, '打开调试功能')
  assert.match(en.debugHint, /^Default off\./)
  assert.match(zh.debugHint, /^默认关闭。/)
  assert.match(en.debugHint, /span-compaction-debug.*no state changes/)
  assert.match(zh.debugHint, /span-compaction-debug.*不改变任何状态/)
})

test('both dictionaries carry exactly the same keys', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
})

test('the boolean spec keeps the Host type and stages both ways', () => {
  const spec = settingsBooleanField('nudgeEnforce')
  assert.equal(spec.field, 'nudgeEnforce')
  assert.equal(spec.format(true), 'on')
  assert.equal(spec.format(false), 'off')
  assert.equal(spec.format(undefined), '')
  assert.deepEqual(spec.parse('on'), { kind: 'set', value: true })
  assert.deepEqual(spec.parse('off'), { kind: 'set', value: false })
  assert.equal(spec.parse('yes'), undefined)
  assert.equal(spec.parse(''), undefined)
})

test('strong reminder count accepts only integers from 1 to 10 or clearing', () => {
  const spec = settingsStrongRepeatsField()
  assert.equal(spec.field, 'nudgeStrongRepeats')
  assert.equal(spec.format(3), '3')
  assert.deepEqual(spec.parse(''), { kind: 'clear' })
  for (const value of [1, 3, 10]) assert.deepEqual(spec.parse(String(value)), { kind: 'set', value })
  for (const value of ['0', '11', '1.5', 'NaN', 'Infinity']) assert.equal(spec.parse(value), undefined)
})

// The Host half needs the DSH packages; a bare checkout skips the cross-check
// instead of failing on an unrelated missing dependency.
const schemaKeys = await readSchemaKeys()

test('every page field is a Host schema key', () => {
  if (schemaKeys === undefined) {
    console.log('skip Host schema cross-check: DSH packages are absent')
    return
  }
  for (const name of NAMES) assert.ok(schemaKeys.includes(name), `Host schema has no ${name}`)
})

/**
 * Read the flat keys of the engine's configuration schema.
 * @returns the keys, or undefined when the host packages are absent.
 */
async function readSchemaKeys(): Promise<string[] | undefined> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Engine = (await import('../src/engine.ts')).default as any
    const dict = Engine.Config?.dict ?? Engine.Config?.meta?.dict
    if (dict === undefined || dict === null) return undefined
    return Object.keys(dict)
  } catch (error) {
    console.log(`note: ${(error as Error).message}`)
    return undefined
  }
}

console.log(`\n${passed} checks passed`)
