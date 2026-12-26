/** Integration regression for Settings and Config Editor using an isolated profile.
 * Run after building: node --test test/settings-integration.test.ts
 * Requires dsh-app-boot, dsh-settings, and dsh-config-editor in the test environment.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const packagePath = (name: string) => require.resolve(`@deepseek-ai/${name}`)
const { boot, readProfilePatches } = await import(pathToFileURL(packagePath('dsh-app-boot')).href)
const project = dirname(dirname(fileURLToPath(import.meta.url)))

test('built plugin saves through real settings and profile editor', { timeout: 15000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-save-investigation-'))
  const dir = join(home, 'profile')
  await mkdir(dir)
  const patchPath = join(dir, 'cordis.patch.yml')
  const rootPath = join(dir, 'cordis.yml')
  const context = { name: 'isolated', dir, home, patchPath, installAnchor: join(project, 'package.json'), overlayPaths: [] }
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'isolated', private: true, dsh: { profile: { bundles: [] } } }))
  await writeFile(rootPath, '[]\n')
  const initial = { auto: false, takeoverPresets: false }
  const rows = [
    { id: 'config-editor', name: packagePath('dsh-config-editor') },
    { id: 'settings', name: packagePath('dsh-settings') },
    { id: 'span-compaction', name: join(project, 'dists/index.js'), config: initial },
  ]
  await writeFile(patchPath, JSON.stringify([{ insert: rows }, { id: 'span-compaction', config: initial }]))
  let ctx: any
  try {
    ctx = await boot('dsh', rootPath, readProfilePatches('dsh', context), (scope: any) => {
      scope.provide('profileContext', context)
      scope.provide('llm', {})
      scope.provide('tokenMeter', {})
      scope.provide('sessions', {})
      scope.provide('sessionProjections', { register: async () => ({}) })
    })
    const entry = ctx.configEditor.entries().find((row: any) => row.options.id === 'span-compaction')
    assert.equal(entry?.fiber?.state, 2, 'built span entry must be active')
    const describe = () => ctx.settings.describe().find((row: any) => row.ns === 'span-compaction')
    const initialForm = describe()
    assert.ok(initialForm, 'span settings must be exposed')
    assert.equal(JSON.stringify(entry.fiber.runtime.Config.toJSON()), JSON.stringify(entry.fiber.runtime.Config.toJSON()), 'unchanged schema must serialize identically')
    assert.equal(describe().revision, initialForm.revision, 'unchanged schema must not advance revision')
    await ctx.settings.mutate('span-compaction', [{ op: 'set', path: ['spanBudgetTokens'], value: 123456 }], initialForm.revision)
    assert.equal(describe().value.spanBudgetTokens, 123456)
    await ctx.configEditor.edit(entry, (raw: Record<string, unknown>) => ({ ...raw, nudgeEnabled: false }))
    assert.equal(describe().value.nudgeEnabled, false)
    assert.equal(describe().value.nudgeStrongRepeats, 3)
    assert.equal(describe().value.nudgeInlineTargets, false)
    await ctx.settings.mutate('span-compaction', [{ op: 'set', path: ['nudgeInlineTargets'], value: true }], describe().revision)
    assert.equal(describe().value.nudgeInlineTargets, true)
    await ctx.settings.mutate('span-compaction', [{ op: 'set', path: ['nudgeStrongRepeats'], value: 10 }], describe().revision)
    assert.equal(describe().value.nudgeStrongRepeats, 10)
    for (const value of [0, 11, 1.5]) {
      await assert.rejects(ctx.settings.mutate('span-compaction', [{ op: 'set', path: ['nudgeStrongRepeats'], value }], describe().revision))
      assert.equal(describe().value.nudgeStrongRepeats, 10)
    }
    const rule = { maxWindowTokens: 100, ratio: 0.2, strongRatio: 0.8, minTokens: 10 }
    await ctx.settings.mutate('span-compaction', [{ op: 'set', path: ['nudgeWindowRules'], value: [rule] }], describe().revision)
    assert.deepEqual(describe().value.nudgeWindowRules, [rule])
    const before = await readFile(patchPath, 'utf8')
    await assert.rejects(ctx.settings.mutate('span-compaction', [{ op: 'set', path: ['nudgeWindowRules'], value: [{ ...rule, strongRatio: 0.1 }] }], describe().revision), /Invalid or duplicate nudge window rule/)
    assert.equal(await readFile(patchPath, 'utf8'), before, 'rejected edit must not change the profile')
    assert.deepEqual(describe().value.nudgeWindowRules, [rule])
  } finally {
    await ctx?.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})
