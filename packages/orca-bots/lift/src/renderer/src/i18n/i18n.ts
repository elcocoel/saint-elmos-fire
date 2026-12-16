// Fire shim at the boundary of: orca src/renderer/src/i18n/i18n.ts
// Mode: shim
// Modifications: Orca's translate reads its i18next catalogs (React, the locale files); Fire's copy has no catalogs, so it answers Orca's English fallback, with {{name}} values filled in and the defaultValue_one form for a count of one, as i18next does for English. getIntlLocale is English.

type Values = Record<string, unknown> & { count?: number; defaultValue_one?: string }

/** Orca's translate, in English: the fallback with its {{values}}. */
export function translate(_key: string, fallback: string, options?: Values): string {
  const text = options?.count === 1 && typeof options.defaultValue_one === 'string' ? options.defaultValue_one : fallback
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name: string) =>
    options && name in options ? String(options[name]) : all
  )
}

export function getIntlLocale(): string {
  return 'en-US'
}
