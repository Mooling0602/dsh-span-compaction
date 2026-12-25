/**
 * Opt-in `/span-compaction-debug` preview command.
 *
 * The command shows the exact pressure-confirmation question used by the real
 * reminder, but ignores the answer: both approve and reject merely resolve the
 * question and close the card. It performs no compaction, sends no message and
 * changes no reminder state. While the receiving session is running it refuses
 * to open, so it cannot collide with a real reminder prompt.
 *
 * @module dsh-span-compaction/debug-command
 */
import { readLive } from "./live-config.js";
import { pressureConfirmationQuestion } from "./pressure-question.js";
/** Registered slash-command name, without the leading slash. */
export const DEBUG_COMMAND_NAME = 'span-compaction-debug';
/**
 * Refusal while the session is active. The trailing newline makes the command
 * card render an expandable detail body instead of a single-line summary.
 */
export const DEBUG_BUSY_ERROR = 'The session is running. Wait for the current turn to finish before previewing the confirmation dialog.\n';
/** Wrap one preview error so its details are expandable in the command card. */
function previewError(text) {
    return { kind: 'error', text: `${text}\n` };
}
/**
 * Build the handler separately from registration so tests can exercise every
 * outcome without constructing the Cordis command runtime.
 * @param ctx - owning profile-entry context, used to reach `userQuestions`.
 * @param config - live plugin configuration carrying `debugEnabled`.
 * @returns a handler that only opens and dismisses the confirmation preview.
 */
export function createDebugCommandHandler(ctx, config) {
    return async (invocation) => {
        if (readLive(config.debugEnabled) !== true) {
            return previewError('Debug features are disabled. Turn them on in the Span compaction settings.');
        }
        if (invocation.agent.status !== 'idle') {
            return { kind: 'error', text: DEBUG_BUSY_ERROR };
        }
        if (invocation.rawInput.trim().length > 0) {
            return previewError('Usage: /span-compaction-debug');
        }
        const service = ctx.get('userQuestions');
        if (service === undefined || typeof service.ask !== 'function') {
            return previewError('Debug preview is unavailable because the user-questions service is not composed.');
        }
        try {
            await service.ask({
                agent: invocation.agent,
                signal: invocation.signal,
                questions: [pressureConfirmationQuestion()],
            });
            return { kind: 'success', text: 'Debug confirmation closed; no changes were made.' };
        }
        catch (error) {
            if (invocation.signal.aborted)
                return previewError('Debug preview cancelled.');
            const reason = error instanceof Error && error.message.length > 0 ? error.message : 'the user-questions request failed';
            return previewError(`Debug preview failed: ${reason}`);
        }
    };
}
/**
 * Offer the debug command while the live `debugEnabled` setting is on.
 *
 * Registration follows volatile updates on the owning entry fiber. The
 * `loader/volatile-update` event reaches only listeners on that fiber, so the
 * listener stays on `ctx` while the child `commands` injection owns the
 * registration and is disposed with it.
 * @param ctx - owning profile-entry context.
 * @param config - resolved plugin configuration with live values.
 */
export function installDebugCommand(ctx, config) {
    let sync;
    ctx.on('loader/volatile-update', () => { sync?.(); });
    ctx.inject(['commands'], inner => {
        inner.effect(() => {
            const commands = inner.commands;
            const handler = createDebugCommandHandler(ctx, config);
            let unregister;
            const update = () => {
                if (readLive(config.debugEnabled) === true) {
                    if (unregister !== undefined)
                        return;
                    unregister = commands.register({
                        name: DEBUG_COMMAND_NAME,
                        description: 'Preview the pressure confirmation dialog without changing state (debug only)',
                        handler,
                    });
                    return;
                }
                if (unregister === undefined)
                    return;
                const stop = unregister;
                unregister = undefined;
                stop();
            };
            sync = update;
            update();
            return () => {
                if (sync === update)
                    sync = undefined;
                const stop = unregister;
                unregister = undefined;
                stop?.();
            };
        }, 'dsh-span-compaction: debug command');
    });
}
