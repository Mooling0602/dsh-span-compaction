/**
 * The controls this settings page renders.
 *
 * Kept apart from the controller so the declaration stays importable without a
 * browser package: the controller builds the shared form model from these, and
 * a unit test can read them under a bare TypeScript runtime.
 *
 * A field name is the Host schema key itself — flat, one name per control,
 * because the shared form model addresses a control by its own field name
 * inside the section.
 *
 * @module dsh-span-compaction/client/fields
 */
/** One control: its Host field, its kind, and the dictionary keys for its copy. */
export const FIELDS = [
    { field: 'spanBudgetTokens', kind: 'number', label: 'budget', hint: 'budgetHint' },
    { field: 'thresholdRatio', kind: 'number', label: 'threshold', hint: 'thresholdHint' },
    { field: 'toolsEnabled', kind: 'switch', label: 'tools', hint: 'toolsHint' },
    { field: 'currentTurnCandidates', kind: 'switch', label: 'currentTurn', hint: 'currentTurnHint' },
    { field: 'currentTurnRetainSteps', kind: 'number', label: 'retainSteps', hint: 'retainStepsHint' },
    { field: 'nudgeEnabled', kind: 'switch', label: 'nudge', hint: 'nudgeHint' },
    { field: 'nudgeEnforce', kind: 'switch', label: 'enforce', hint: 'enforceHint' },
    { field: 'nudgeRatio', kind: 'number', label: 'ratio', hint: 'ratioHint' },
    { field: 'nudgeStrongRatio', kind: 'number', label: 'strongRatio', hint: 'strongRatioHint' },
    { field: 'nudgeStrongRepeats', kind: 'number', label: 'strongRepeats', hint: 'strongRepeatsHint' },
    { field: 'nudgeInlineTargets', kind: 'switch', label: 'inlineTargets', hint: 'inlineTargetsHint' },
    { field: 'nudgeMinTokens', kind: 'number', label: 'minTokens', hint: 'minTokensHint' },
    { field: 'nudgeEverySteps', kind: 'number', label: 'everySteps', hint: 'everyStepsHint' },
    { field: 'approveCompact', kind: 'switch', label: 'approval', hint: 'approvalHint' },
    { field: 'exemptTargets', kind: 'switch', label: 'targets', hint: 'targetsHint' },
    { field: 'debugEnabled', kind: 'switch', label: 'debug', hint: 'debugHint' },
];
export const RULE_FIELD = 'nudgeWindowRules';
export const RULE_COLUMNS = ['maxWindowTokens', 'ratio', 'strongRatio', 'minTokens'];
/** Validate the bounded integer before staging it for the Host. */
export function settingsStrongRepeatsField() {
    return {
        field: 'nudgeStrongRepeats',
        format: value => typeof value === 'number' ? String(value) : '',
        parse: text => {
            const trimmed = text.trim();
            if (!trimmed)
                return { kind: 'clear' };
            const value = Number(trimmed);
            return Number.isInteger(value) && value >= 1 && value <= 10 ? { kind: 'set', value } : undefined;
        },
    };
}
/** Preserve incomplete inputs in the draft; only valid rows become Host values. */
export function readRuleDrafts(text) {
    try {
        const value = JSON.parse(text);
        return Array.isArray(value) ? value : [];
    }
    catch {
        return [];
    }
}
export function settingsWindowRulesField() {
    return {
        field: RULE_FIELD,
        format: value => JSON.stringify(Array.isArray(value) ? value : []),
        parse: text => {
            let rows;
            try {
                rows = JSON.parse(text);
            }
            catch {
                return undefined;
            }
            if (!Array.isArray(rows))
                return undefined;
            const seen = new Set();
            const rules = [];
            for (const row of rows) {
                if (!row || typeof row !== 'object')
                    return undefined;
                const values = RULE_COLUMNS.map(key => {
                    const value = row[key];
                    return (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) ? Number(value) : NaN;
                });
                const [maxWindowTokens, ratio, strongRatio, minTokens] = values;
                if (!Number.isSafeInteger(maxWindowTokens) || maxWindowTokens <= 0 || seen.has(maxWindowTokens)
                    || !Number.isFinite(ratio) || ratio < 0.01 || ratio > 1
                    || !Number.isFinite(strongRatio) || strongRatio < ratio || strongRatio > 1
                    || !Number.isSafeInteger(minTokens) || minTokens < 0)
                    return undefined;
                seen.add(maxWindowTokens);
                rules.push({ maxWindowTokens, ratio, strongRatio, minTokens });
            }
            return { kind: 'set', value: rules };
        },
    };
}
/**
 * Stage a boolean field as its two-way switch.
 *
 * The shared value field edits text, so a boolean needs its own conversion: it
 * keeps the real type instead of storing the string `on` where the Host schema
 * accepts only a boolean. An absent value writes nothing, which lets the field
 * fall back to the schema default rather than forcing it off.
 *
 * @param field - field name inside the namespace section.
 * @returns the field's conversion spec.
 */
export function settingsBooleanField(field) {
    return {
        field,
        format: value => value === true ? 'on' : value === false ? 'off' : '',
        parse: text => {
            if (text === 'on')
                return { kind: 'set', value: true };
            if (text === 'off')
                return { kind: 'set', value: false };
            return undefined;
        },
    };
}
