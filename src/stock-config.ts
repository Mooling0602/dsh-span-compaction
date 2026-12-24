/**
 * Remove schema-generated placeholders for fields the mounted stock engine
 * does not know. Explicit unsupported values stay in place so the stock
 * resolver can report them instead of silently ignoring the setting.
 */

function isPlaceholder(value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.keys(value).length === 0
}

export function pruneUnsupportedSchemaValues(
  config: Record<string, unknown> & { modelPolicies?: Array<Record<string, unknown>> },
  supportedKeys: ReadonlySet<string>,
): void {
  for (const key of Object.keys(config)) {
    if (!supportedKeys.has(key) && isPlaceholder(config[key])) delete config[key]
  }
  for (const policy of config.modelPolicies ?? []) {
    for (const key of Object.keys(policy)) {
      if (!supportedKeys.has(key) && key !== 'provider' && key !== 'model' && isPlaceholder(policy[key])) {
        delete policy[key]
      }
    }
  }
}
