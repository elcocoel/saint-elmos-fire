// Lifted from: orca src/shared/plugins/manifest/plugin-json-object.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
/** A parsed JSON object or zod metadata record, read by key while walking unvalidated input. */
export function isPluginJsonObject(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === 'object' && value !== null
}
