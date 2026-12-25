/** Hand the pressure confirmation to the official shared approval card. */
import type { ReactNode } from 'react'
import type { ClientContext } from './contracts.ts'

export const PRESSURE_CONFIRM_ID = 'span-compaction-pressure-confirm'

/** Caller-localized copy carried by the approval question intent. */
export interface LocalizedText {
  readonly en: string
  readonly [locale: string]: string
}

interface QuestionIntent {
  kind: 'approval'
  approve?: string
  reject?: string
  always?: string
  remember?: unknown
  display?: {
    question?: LocalizedText
    detail?: LocalizedText
    approve?: LocalizedText
  }
}

interface QuestionItem {
  id: string
  question: string
  detail?: string
  multiSelect?: boolean
  options?: readonly { label: string }[]
  intent?: QuestionIntent
}

interface QuestionSnapshot { channel: 'waterfall' | 'rpc' | 'none'; closed: boolean }
export interface PressurePending {
  kind: string
  key: string
  questions: readonly QuestionItem[]
  review?: unknown
  getSnapshot(): QuestionSnapshot
  answer(answer: { answers: { id: string; selected: string[] }[] }): Promise<void>
}

export interface PressureMatch {
  pending: PressurePending
  item: QuestionItem
  approve: string
  reject: string
}

/** Select only our complete, single, two-choice approval; everything else falls through. */
export function selectPressureApproval(owner: { pendingInteraction?: unknown }): PressureMatch | null {
  const pending = owner.pendingInteraction as PressurePending | undefined
  if (!pending || pending.kind !== 'question' || !Array.isArray(pending.questions) || pending.questions.length !== 1 || pending.review !== undefined) return null
  const item = pending.questions[0]
  const intent = item?.intent
  if (!item || item.id !== PRESSURE_CONFIRM_ID || intent?.kind !== 'approval'
    || item.multiSelect === true || intent.always !== undefined || intent.remember !== undefined
    || typeof pending.answer !== 'function' || typeof pending.getSnapshot !== 'function') return null
  const { approve, reject } = intent
  const options: readonly { label: string }[] = item.options ?? []
  if (approve !== '确定' || reject !== '不用了'
    || options?.length !== 2
    || !options.some(option => option.label === approve)
    || !options.some(option => option.label === reject)) return null
  return { pending, item, approve, reject }
}

/** Props supplied by the composer chain and our registration's inject face. */
export interface PressureApprovalProps {
  matched: PressureMatch
  renderFactorySlot: (name: string, props: Record<string, unknown>) => ReactNode
  resolveText?: (text: LocalizedText) => string
}

/**
 * Reuse the official shared approval card without starting another approval
 * request or adopting the tool-approval policy. The pending question keeps
 * owning the answer channel and the original option labels.
 */
export function PressureApproval({ matched: { pending, item, approve, reject }, renderFactorySlot, resolveText }: PressureApprovalProps): ReactNode {
  const display = item.intent?.display
  const localize = resolveText ?? ((text: LocalizedText) => text.en)
  const title = display?.question === undefined ? item.question : localize(display.question)
  const description = display?.detail === undefined ? item.detail : localize(display.detail)
  const allowLabel = display?.approve === undefined ? approve : localize(display.approve)
  const answer = (label: string) => pending.answer({ answers: [{ id: item.id, selected: [label] }] })
  return renderFactorySlot('conversation.approval.card', {
    requestKey: pending.key,
    title,
    ...(description === undefined ? {} : { description }),
    allowLabel,
    canAnswer: () => {
      const snapshot = pending.getSnapshot()
      return snapshot.channel !== 'none' && !snapshot.closed
    },
    onAllow: () => answer(approve),
    onReject: () => answer(reject),
  })
}

/** Mount only when the question UI's session service exists; Cordis owns cleanup. */
export function mountPressureApproval(ctx: ClientContext): void {
  ctx.inject(['slots', 'uiSession', 'locale'], scope => {
    // Also protects minimal runtimes that do not enforce inject admission.
    if (!scope.get('uiSession')) return
    const slots = scope.slots as unknown as {
      inject(name: string, callback: () => () => void): () => void
      register(options: object, component: typeof PressureApproval): () => void
    }
    slots.inject('conversation.composer', () => slots.register({
      name: 'conversation.composer',
      priority: -1,
      select: selectPressureApproval,
      inject: () => ({ resolveText: (text: LocalizedText) => scope.locale.resolveText(text) }),
    }, PressureApproval))
  })
}
