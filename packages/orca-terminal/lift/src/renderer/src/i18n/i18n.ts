// Fire shim at the boundary of: orca src/renderer/src/i18n/i18n.ts
// Mode: shim
// Modifications: Orca's i18n runtime (i18next and every locale) is not carried; translate answers Orca's English fallback, with {{name}} values filled in.
export type TOptions = Record<string, unknown>

export function translate(_key: string, fallback: string, options?: TOptions): string {
  if (!options) return fallback
  return fallback.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => (name in options ? String(options[name]) : whole))
}
