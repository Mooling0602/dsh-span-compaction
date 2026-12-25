export const PRESSURE_CONFIRM_ID = 'span-compaction-pressure-confirm';
/** Select only our complete, single, two-choice approval; everything else falls through. */
export function selectPressureApproval(owner) {
    const pending = owner.pendingInteraction;
    if (!pending || pending.kind !== 'question' || !Array.isArray(pending.questions) || pending.questions.length !== 1 || pending.review !== undefined)
        return null;
    const item = pending.questions[0];
    const intent = item?.intent;
    if (!item || item.id !== PRESSURE_CONFIRM_ID || intent?.kind !== 'approval'
        || item.multiSelect === true || intent.always !== undefined || intent.remember !== undefined
        || typeof pending.answer !== 'function' || typeof pending.getSnapshot !== 'function')
        return null;
    const { approve, reject } = intent;
    const options = item.options ?? [];
    if (approve !== '确定' || reject !== '不用了'
        || options?.length !== 2
        || !options.some(option => option.label === approve)
        || !options.some(option => option.label === reject))
        return null;
    return { pending, item, approve, reject };
}
/**
 * Reuse the official shared approval card without starting another approval
 * request or adopting the tool-approval policy. The pending question keeps
 * owning the answer channel and the original option labels.
 */
export function PressureApproval({ matched: { pending, item, approve, reject }, renderFactorySlot, resolveText }) {
    const display = item.intent?.display;
    const localize = resolveText ?? ((text) => text.en);
    const title = display?.question === undefined ? item.question : localize(display.question);
    const description = display?.detail === undefined ? item.detail : localize(display.detail);
    const allowLabel = display?.approve === undefined ? approve : localize(display.approve);
    const answer = (label) => pending.answer({ answers: [{ id: item.id, selected: [label] }] });
    return renderFactorySlot('conversation.approval.card', {
        requestKey: pending.key,
        title,
        ...(description === undefined ? {} : { description }),
        allowLabel,
        canAnswer: () => {
            const snapshot = pending.getSnapshot();
            return snapshot.channel !== 'none' && !snapshot.closed;
        },
        onAllow: () => answer(approve),
        onReject: () => answer(reject),
    });
}
/** Mount only when the question UI's session service exists; Cordis owns cleanup. */
export function mountPressureApproval(ctx) {
    ctx.inject(['slots', 'uiSession', 'locale'], scope => {
        // Also protects minimal runtimes that do not enforce inject admission.
        if (!scope.get('uiSession'))
            return;
        const slots = scope.slots;
        slots.inject('conversation.composer', () => slots.register({
            name: 'conversation.composer',
            priority: -1,
            select: selectPressureApproval,
            inject: () => ({ resolveText: (text) => scope.locale.resolveText(text) }),
        }, PressureApproval));
    });
}
