import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { registerCompressTools } from '../src/compress-tool.ts'

// Resolve the real host packages from an optional isolated DSH project. Running
// without the variable exercises the project's locked, older tool service.
const requireHost = createRequire(process.env.DSH_TEST_RUNTIME_MANIFEST ?? import.meta.url)
const loadHost = (name: string) => import(pathToFileURL(requireHost.resolve(name)).href)
const { Context } = await loadHost('@deepseek-ai/cordis')
const hostTools = await loadHost('@deepseek-ai/dsh-tools')

for (const initial of [true, false]) test(`actual host registry follows live enablement, initially ${initial}`, async () => {
  const ctx = new Context()
  ctx.provide('systemPrompt', { tools: () => () => {} })
  const tools = new hostTools.ToolsService(ctx)
  const modern = typeof tools.include === 'function'
  if (modern) {
    // A minimal root forwards to the service's real scoped registrations.
    let source: any
    tools.setRoot({
      include: (value: any) => { source = value; return () => { source = undefined } },
      get: (name: string, scope: object) => source?.get(name, scope),
      getAll: (scope: object) => source?.getAll(scope) ?? [],
    })
  }
  let enabled = initial
  const agent = {}
  const visible = async () => {
    if (modern) return ['compact_targets', 'compact'].filter(name => tools.get(name, agent) !== undefined)
    const admission = await tools.resolve({ agent, modelSelection: { provider: 'p', model: 'm' }, signal: new AbortController().signal })
    try { return ['compact_targets', 'compact'].filter(name => tools.executable(name, agent, admission) !== undefined) }
    finally { admission.dispose() }
  }
  const dispose = registerCompressTools(ctx, () => enabled)
  try {
    assert.deepEqual(await visible(), initial ? ['compact_targets', 'compact'] : [])
    enabled = true
    ctx.emit('loader/volatile-update')
    assert.deepEqual(await visible(), ['compact_targets', 'compact'])
    enabled = false
    ctx.emit('loader/volatile-update')
    assert.deepEqual(await visible(), [])
    enabled = true
    ctx.emit('loader/volatile-update')
    assert.deepEqual(await visible(), ['compact_targets', 'compact'])
    // Unrelated updates must not create duplicate registrations.
    ctx.emit('loader/volatile-update')
    assert.deepEqual(await visible(), ['compact_targets', 'compact'])
  } finally { dispose() }
  assert.deepEqual(await visible(), [])
  enabled = true
  ctx.emit('loader/volatile-update')
  assert.deepEqual(await visible(), [])
})

for (const modern of [false, true]) test(`registration failure rolls back the first tool, modern=${modern}`, () => {
  const names = new Set<string>()
  const tools = {
    ...(modern ? { include: () => () => {} } : {}),
    register: (tool: { name: string }) => {
      if (tool.name === 'compact') throw new Error('duplicate compact')
      names.add(tool.name)
      return () => { names.delete(tool.name) }
    },
  }
  assert.throws(() => registerCompressTools({ tools } as never), /duplicate compact/)
  assert.deepEqual([...names], [])
})
