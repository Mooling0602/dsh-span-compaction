/** Presentation of this bundle's one pressure-confirmation question. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ClientContext } from './contracts.ts'

export const PRESSURE_CONFIRM_ID = 'span-compaction-pressure-confirm'

interface QuestionItem {
  id: string
  question: string
  detail?: string
  multiSelect?: boolean
  options?: readonly { label: string }[]
  intent?: { kind: string; approve?: string; reject?: string; always?: string; remember?: unknown }
}

interface QuestionSnapshot { channel: 'waterfall' | 'rpc' | 'none'; closed: boolean }
export interface PressurePending {
  kind: string
  key: string
  questions: readonly QuestionItem[]
  review?: unknown
  subscribe(listener: () => void): () => void
  getSnapshot(): QuestionSnapshot
  answer(answer: { answers: { id: string; selected: string[] }[] }): Promise<void>
}

export interface PressureMatch { pending: PressurePending; item: QuestionItem }

/** Select only our complete, single, two-choice approval; everything else falls through. */
export function selectPressureApproval(owner: { pendingInteraction?: unknown }): PressureMatch | null {
  const pending = owner.pendingInteraction as PressurePending | undefined
  if (!pending || pending.kind !== 'question' || !Array.isArray(pending.questions) || pending.questions.length !== 1 || pending.review !== undefined) return null
  const item = pending.questions[0]
  const intent = item?.intent
  if (!item || item.id !== PRESSURE_CONFIRM_ID || intent?.kind !== 'approval' || item.multiSelect === true
    || intent.approve !== '确定' || intent.reject !== '不用了' || intent.always !== undefined || intent.remember !== undefined
    || item.options?.length !== 2 || !item.options.some((option: { label: string }) => option.label === intent.approve)
    || !item.options.some((option: { label: string }) => option.label === intent.reject)
    || typeof pending.answer !== 'function' || typeof pending.subscribe !== 'function' || typeof pending.getSnapshot !== 'function') return null
  return { pending, item }
}

/** Remount on request change so a late result cannot affect a different question. */
export function PressureApproval({ matched }: { matched: PressureMatch }) {
  return <PressureApprovalCard key={matched.pending.key} matched={matched} />
}

/** Exactly two decision actions, using the existing question's own answer channel. */
function PressureApprovalCard({ matched: { pending, item } }: { matched: PressureMatch }) {
  const snapshot = useSyncExternalStore(pending.subscribe, pending.getSnapshot, pending.getSnapshot)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const submit = async (label: string) => {
    const current = pending.getSnapshot()
    if (inFlight.current || current.closed || current.channel === 'none') return
    inFlight.current = true
    setBusy(true)
    setFailed(false)
    try {
      await pending.answer({ answers: [{ id: item.id, selected: [label] }] })
    } catch {
      if (mounted.current) setFailed(true)
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const disabled = busy || snapshot.closed || snapshot.channel === 'none'
  return <section aria-label={item.question} style={{ padding: '16px', border: '1px solid var(--dsh-border, #888)', borderRadius: '12px', background: 'var(--dsh-bg, inherit)' }}>
    <p>{item.question}</p>
    {failed && !snapshot.closed && <p role="alert">提交失败，请重试。</p>}
    <div style={{ display: 'flex', gap: '8px' }}>
      <button type="button" disabled={disabled} onClick={() => { void submit('不用了') }}>不用了</button>
      <button type="button" disabled={disabled} onClick={() => { void submit('确定') }}>确定</button>
    </div>
  </section>
}

/** Mount only when the question UI's session service exists; Cordis owns cleanup. */
export function mountPressureApproval(ctx: ClientContext): void {
  ctx.inject(['slots', 'uiSession'], scope => {
    // Also protects minimal runtimes that do not enforce inject admission.
    if (!scope.get('uiSession')) return
    const slots = scope.slots as unknown as {
      inject(name: string, callback: () => () => void): () => void
      register(options: object, component: typeof PressureApproval): () => void
    }
    slots.inject('conversation.composer', () => slots.register({
      name: 'conversation.composer', priority: -1, select: selectPressureApproval,
    }, PressureApproval))
  })
}
