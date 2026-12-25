/**
 * Checks the opt-in debug command: registration follows the live setting, and
 * the preview only asks the confirmation question without any real effect.
 *
 * Run with `node --test test/debug-command.test.ts` after building.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  DEBUG_BUSY_ERROR,
  DEBUG_COMMAND_NAME,
  createDebugCommandHandler,
  installDebugCommand,
} from '../src/debug-command.ts'
import type { HooksConfig } from '../src/hooks.ts'
import {
  PRESSURE_CONFIRM_APPROVE,
  PRESSURE_CONFIRM_ID,
  PRESSURE_CONFIRM_REJECT,
  pressureConfirmationQuestion,
  type PressureConfirmationQuestion,
} from '../src/pressure-question.ts'

interface QuestionRequest {
  agent: Agent
  signal?: AbortSignal
  questions: PressureConfirmationQuestion[]
}

interface QuestionAnswer {
  answers: Array<{ id: string; selected: string[]; custom?: string }>
}

interface QuestionService {
  ask(request: QuestionRequest): Promise<QuestionAnswer>
}

interface CommandInvocation {
  agent: Agent
  rawInput: string
  signal: AbortSignal
}

interface RegisteredCommand {
  name: string
  description: string
  handler: (invocation: CommandInvocation) => Promise<{ kind: string; text?: string }>
}

type Cleanup = () => void

interface InnerContext {
  commands: { register(definition: RegisteredCommand): Cleanup }
  effect(body: () => Cleanup | void, label: string): Cleanup | void
}

interface FakeContext {
  on(event: string, listener: () => void): Cleanup
  get(name: string): QuestionService | undefined
  inject(deps: readonly string[], callback: (inner: InnerContext) => void): void
  emit(event: string): void
}

function setup(options: { withService?: boolean; ask?: (request: QuestionRequest) => Promise<QuestionAnswer> } = {}) {
  const commands = new Map<string, RegisteredCommand>()
  const cleanups: Cleanup[] = []
  const listeners = new Map<string, Set<Cleanup>>()
  const service: QuestionService | undefined = options.withService === false ? undefined : {
    ask: options.ask ?? (async () => ({ answers: [] })),
  }
  const context: FakeContext = {
    on(event, listener) {
      let set = listeners.get(event)
      if (set === undefined) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(listener)
      return () => { set.delete(listener) }
    },
    get(name) {
      return name === 'userQuestions' ? service : undefined
    },
    inject(_deps, callback) {
      const inner: InnerContext = {
        commands: {
          register(definition) {
            if (commands.has(definition.name)) throw new Error(`duplicate command ${definition.name}`)
            commands.set(definition.name, definition)
            return () => {
              if (commands.get(definition.name) === definition) commands.delete(definition.name)
            }
          },
        },
        effect(body) {
          const cleanup = body()
          if (typeof cleanup === 'function') cleanups.push(cleanup)
          return cleanup
        },
      }
      callback(inner)
    },
    emit(event) {
      for (const listener of listeners.get(event) ?? []) listener()
    },
  }
  return { context, commands, cleanups }
}

function liveDebug(initial: boolean): { config: HooksConfig; set(value: boolean): void } {
  let enabled = initial
  return {
    config: { debugEnabled: { get: () => enabled } },
    set(value) { enabled = value },
  }
}

function agentWithStatus(status: Agent['status']): Agent {
  return { status } as unknown as Agent
}

function install(context: FakeContext, config: HooksConfig): void {
  installDebugCommand(context as unknown as Context, config)
}

async function invoke(
  commands: Map<string, RegisteredCommand>,
  agent: Agent,
  rawInput = '',
  signal = new AbortController().signal,
): Promise<{ kind: string; text?: string }> {
  const command = commands.get(DEBUG_COMMAND_NAME)
  assert.ok(command, 'debug command is not registered')
  return command.handler({ agent, rawInput, signal })
}

test('registration follows debugEnabled live and never duplicates', () => {
  const { context, commands, cleanups } = setup()
  const { config, set } = liveDebug(false)
  install(context, config)
  assert.equal(commands.size, 0)
  set(true)
  context.emit('loader/volatile-update')
  assert.deepEqual([...commands.keys()], [DEBUG_COMMAND_NAME])
  const registered = commands.get(DEBUG_COMMAND_NAME)
  assert.match(registered!.description, /preview.*confirmation dialog/i)
  context.emit('loader/volatile-update')
  assert.equal(commands.size, 1)
  assert.equal(commands.get(DEBUG_COMMAND_NAME), registered)
  set(false)
  context.emit('loader/volatile-update')
  assert.equal(commands.size, 0)
  set(true)
  context.emit('loader/volatile-update')
  assert.equal(commands.size, 1)
  for (const cleanup of cleanups) cleanup()
  assert.equal(commands.size, 0)
})

test('the preview reuses the real confirmation question', () => {
  const question = pressureConfirmationQuestion()
  assert.equal(question.id, PRESSURE_CONFIRM_ID)
  assert.deepEqual(question.options, [{ label: PRESSURE_CONFIRM_REJECT }, { label: PRESSURE_CONFIRM_APPROVE }])
  assert.equal(question.intent.kind, 'approval')
  assert.equal(question.intent.approve, PRESSURE_CONFIRM_APPROVE)
  assert.equal(question.intent.reject, PRESSURE_CONFIRM_REJECT)
  assert.equal(question.intent.display.question.zh, question.question)
  assert.equal(question.intent.display.detail.zh, question.detail)
  assert.deepEqual(question.intent.display.approve, { en: 'Confirm', zh: '确定' })
})

test('reject and confirm both only close the preview and resolve without side effects', async () => {
  const requests: QuestionRequest[] = []
  let selected = [PRESSURE_CONFIRM_REJECT]
  const { context, commands } = setup({
    ask: async request => {
      requests.push(request)
      return { answers: [{ id: PRESSURE_CONFIRM_ID, selected }] }
    },
  })
  const { config } = liveDebug(true)
  install(context, config)
  const agent = agentWithStatus('idle')
  const signal = new AbortController().signal
  const rejected = await invoke(commands, agent, '', signal)
  assert.equal(rejected.kind, 'success')
  assert.match(rejected.text ?? '', /no changes were made/)
  selected = [PRESSURE_CONFIRM_APPROVE]
  const approved = await invoke(commands, agent, '', signal)
  assert.equal(approved.kind, 'success')
  assert.match(approved.text ?? '', /no changes were made/)
  assert.equal(requests.length, 2)
  assert.equal(requests[0]!.agent, agent)
  assert.equal(requests[0]!.signal, signal)
  assert.deepEqual(requests[0]!.questions, [pressureConfirmationQuestion()])
  assert.deepEqual(requests[1]!.questions, [pressureConfirmationQuestion()])
})

test('a running session is refused before any prompt with a trailing newline', async () => {
  const requests: QuestionRequest[] = []
  const { context, commands } = setup({
    ask: async request => {
      requests.push(request)
      return { answers: [] }
    },
  })
  const { config } = liveDebug(true)
  install(context, config)
  const result = await invoke(commands, agentWithStatus('running'))
  assert.deepEqual(result, { kind: 'error', text: DEBUG_BUSY_ERROR })
  assert.ok(DEBUG_BUSY_ERROR.endsWith('\n'), 'the busy error needs a newline so the command card can expand details')
  assert.equal(DEBUG_BUSY_ERROR.trim().length > 0, true)
  assert.equal(requests.length, 0)
})

test('an idle preview returns expandable errors for extra input and missing services', async () => {
  const { context, commands } = setup()
  const { config } = liveDebug(true)
  install(context, config)
  const extra = await invoke(commands, agentWithStatus('idle'), ' extra')
  assert.equal(extra.kind, 'error')
  assert.match(extra.text ?? '', /Usage: \/span-compaction-debug/)
  assert.ok((extra.text ?? '').endsWith('\n'))

  const noService = setup({ withService: false })
  const installedNoService = liveDebug(true)
  install(noService.context, installedNoService.config)
  const missing = await invoke(noService.commands, agentWithStatus('idle'))
  assert.equal(missing.kind, 'error')
  assert.match(missing.text ?? '', /user-questions service/)
  assert.ok((missing.text ?? '').endsWith('\n'))
})

test('the handler refuses a disabled race and reports user-question failures', async () => {
  const { context } = setup({
    ask: async () => { throw new Error('question transport closed') },
  })
  const { config, set } = liveDebug(false)
  const handler = createDebugCommandHandler(context as unknown as Context, config)
  const signal = new AbortController().signal
  const disabled = await handler({ agent: agentWithStatus('idle'), rawInput: '', signal })
  assert.equal(disabled.kind, 'error')
  assert.match(disabled.text ?? '', /Debug features are disabled/)
  assert.ok((disabled.text ?? '').endsWith('\n'))
  set(true)
  const failed = await handler({ agent: agentWithStatus('idle'), rawInput: '', signal })
  assert.equal(failed.kind, 'error')
  assert.match(failed.text ?? '', /question transport closed/)
  assert.ok((failed.text ?? '').endsWith('\n'))
})
