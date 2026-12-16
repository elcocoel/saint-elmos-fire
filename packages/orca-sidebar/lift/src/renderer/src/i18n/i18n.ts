// Fire shim at the boundary of: orca src/renderer/src/i18n/i18n.ts
// Mode: shim
// Modifications: Orca's renderer i18n in its default-locale form. Orca's file starts i18next over every locale json and
// plugin language packs; the carried Agents-list code (activity-thread-presentation.ts, activity-thread-grouping.ts,
// activity-standalone-worktree.ts) calls translate(key, fallback, options) for its English words. Here translate returns
// the fallback with its {{name}} values filled, as i18next does for a key the English catalog lacks; the locale is 'en'.
type TOptions = Record<string, unknown>

export const i18n = { language: 'en', languages: ['en'], isInitialized: true } as const

export function getTranslationScope(): string {
  return 'true\0en\x000'
}

export function subscribeTranslationScope(_listener: () => void): () => void {
  return () => {}
}

export function translate(_key: string, fallback: string, options?: TOptions): string {
  if (!options) return fallback
  return fallback.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => (name in options ? String(options[name]) : whole))
}

export function getIntlLocale(): string {
  return 'en'
}

export function getIntlLocaleForCopy(_key: string): string {
  return 'en'
}
