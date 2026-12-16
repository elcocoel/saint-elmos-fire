// Lifted from: orca src/shared/i18n/english-translate.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
// The translator for callers with no catalog (main, the CLI, agent text): the English with its
// {{slots}} filled in one pass, so a value holding "{{x}}" stays verbatim.
export type CopyTranslate = (
  key: string,
  fallback: string,
  values?: Record<string, unknown>
) => string

export const englishTranslate: CopyTranslate = (_key, fallback, values) => {
  const template =
    values?.count === 1 && typeof values.defaultValue_one === 'string'
      ? values.defaultValue_one
      : fallback
  return template.replace(/\{\{(\w+)\}\}/g, (slot, name: string) =>
    values && Object.hasOwn(values, name) ? String(values[name]) : slot
  )
}
