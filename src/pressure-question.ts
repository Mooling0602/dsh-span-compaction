/**
 * The confirmation question shared by the real pressure reminder and its
 * no-side-effect debug preview.
 *
 * Keeping one builder guarantees `/span-compaction-debug` shows the exact
 * official approval card payload users see when a real reminder asks for
 * consent.
 *
 * @module dsh-span-compaction/pressure-question
 */

/** Question identifier the client approval selector recognizes. */
export const PRESSURE_CONFIRM_ID = 'span-compaction-pressure-confirm'

/** Option label that approves the reminder. */
export const PRESSURE_CONFIRM_APPROVE = '确定'

/** Option label that declines the reminder (presented as Reject by the card). */
export const PRESSURE_CONFIRM_REJECT = '不用了'

/** One approval-intent question consumed by `userQuestions.ask()`. */
export interface PressureConfirmationQuestion {
  readonly id: string
  readonly question: string
  readonly detail: string
  readonly options: Array<{ readonly label: string }>
  readonly intent: {
    readonly kind: 'approval'
    readonly approve: string
    readonly reject: string
    readonly display: {
      readonly question: { readonly en: string; readonly zh: string }
      readonly detail: { readonly en: string; readonly zh: string }
      readonly approve: { readonly en: string; readonly zh: string }
    }
  }
}

/**
 * Build a fresh confirmation question for one prompt.
 * @returns the exact question shown by both real and debug confirmations.
 */
export function pressureConfirmationQuestion(): PressureConfirmationQuestion {
  const question = '上下文压力过高，且当前智能体忽略了强提醒，是否需要发送一条用户消息进行主动提醒？'
  const detail = '由插件发送主动提醒。'
  return {
    id: PRESSURE_CONFIRM_ID,
    question,
    detail,
    options: [{ label: PRESSURE_CONFIRM_REJECT }, { label: PRESSURE_CONFIRM_APPROVE }],
    intent: {
      kind: 'approval',
      approve: PRESSURE_CONFIRM_APPROVE,
      reject: PRESSURE_CONFIRM_REJECT,
      display: {
        question: {
          en: 'Context pressure is high and the agent ignored strong reminders. Send a user message as a proactive reminder?',
          zh: question,
        },
        detail: {
          en: 'The plugin will send a proactive reminder.',
          zh: detail,
        },
        approve: { en: 'Confirm', zh: PRESSURE_CONFIRM_APPROVE },
      },
    },
  }
}
