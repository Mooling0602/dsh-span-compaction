import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Presentation of this bundle's one pressure-confirmation question. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
export const PRESSURE_CONFIRM_ID = 'span-compaction-pressure-confirm';
/** Select only our complete, single, two-choice approval; everything else falls through. */
export function selectPressureApproval(owner) {
    const pending = owner.pendingInteraction;
    if (!pending || pending.kind !== 'question' || !Array.isArray(pending.questions) || pending.questions.length !== 1 || pending.review !== undefined)
        return null;
    const item = pending.questions[0];
    const intent = item?.intent;
    if (!item || item.id !== PRESSURE_CONFIRM_ID || intent?.kind !== 'approval' || item.multiSelect === true
        || intent.approve !== '确定' || intent.reject !== '不用了' || intent.always !== undefined || intent.remember !== undefined
        || item.options?.length !== 2 || !item.options.some((option) => option.label === intent.approve)
        || !item.options.some((option) => option.label === intent.reject)
        || typeof pending.answer !== 'function' || typeof pending.subscribe !== 'function' || typeof pending.getSnapshot !== 'function')
        return null;
    return { pending, item };
}
/** Remount on request change so a late result cannot affect a different question. */
export function PressureApproval({ matched }) {
    return _jsx(PressureApprovalCard, { matched: matched }, matched.pending.key);
}
/** Exactly two decision actions, using the existing question's own answer channel. */
function PressureApprovalCard({ matched: { pending, item } }) {
    const snapshot = useSyncExternalStore(pending.subscribe, pending.getSnapshot, pending.getSnapshot);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const inFlight = useRef(false);
    const mounted = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const submit = async (label) => {
        const current = pending.getSnapshot();
        if (inFlight.current || current.closed || current.channel === 'none')
            return;
        inFlight.current = true;
        setBusy(true);
        setFailed(false);
        try {
            await pending.answer({ answers: [{ id: item.id, selected: [label] }] });
        }
        catch {
            if (mounted.current)
                setFailed(true);
        }
        finally {
            inFlight.current = false;
            if (mounted.current)
                setBusy(false);
        }
    };
    const disabled = busy || snapshot.closed || snapshot.channel === 'none';
    return _jsxs("section", { "aria-label": item.question, style: { padding: '16px', border: '1px solid var(--dsh-border, #888)', borderRadius: '12px', background: 'var(--dsh-bg, inherit)' }, children: [_jsx("p", { children: item.question }), failed && !snapshot.closed && _jsx("p", { role: "alert", children: "\u63D0\u4EA4\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002" }), _jsxs("div", { style: { display: 'flex', gap: '8px' }, children: [_jsx("button", { type: "button", disabled: disabled, onClick: () => { void submit('不用了'); }, children: "\u4E0D\u7528\u4E86" }), _jsx("button", { type: "button", disabled: disabled, onClick: () => { void submit('确定'); }, children: "\u786E\u5B9A" })] })] });
}
/** Mount only when the question UI's session service exists; Cordis owns cleanup. */
export function mountPressureApproval(ctx) {
    ctx.inject(['slots', 'uiSession'], scope => {
        // Also protects minimal runtimes that do not enforce inject admission.
        if (!scope.get('uiSession'))
            return;
        const slots = scope.slots;
        slots.inject('conversation.composer', () => slots.register({
            name: 'conversation.composer', priority: -1, select: selectPressureApproval,
        }, PressureApproval));
    });
}
