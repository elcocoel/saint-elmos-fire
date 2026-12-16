// Fire shim at the boundary of: orca src/renderer/src/i18n/i18n.ts
// Mode: shim
// Modifications: Orca's translate() for English only, without i18next (not in Fire's packages): the key's value in Orca's own English catalog (en-runtime-required.json, copied beside this file), with a count its English plural form first (key_one / key_other, as i18next picks them), else the caller's fallback with Orca's English plural default (withEnglishPluralDefault, src/shared/i18n/i18n-plural-family.ts:13-25); then {{name}} filled from the options, unescaped (Orca's interpolation.escapeValue false).
import english from './en-runtime-required.json'

type Options = Readonly<Record<string, unknown>>

const ENGLISH_PLURAL_RULES = new Intl.PluralRules('en')

function catalogValue(key: string): string | undefined {
  let node: unknown = english
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined
    node = (node as Record<string, unknown>)[part]
  }
  return typeof node === 'string' && node !== '' ? node : undefined
}

function interpolate(text: string, options: Options): string {
  return text.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (whole, name: string) =>
    name in options && options[name] !== undefined ? String(options[name]) : whole
  )
}

export function translate(key: string, fallback: string, options?: Options): string {
  const count = options?.count
  const plural = typeof count === 'number' ? ENGLISH_PLURAL_RULES.select(count) : null
  const one = options?.defaultValue_one
  const found =
    (plural ? catalogValue(`${key}_${plural}`) : undefined) ??
    catalogValue(key) ??
    (typeof one === 'string' && plural === 'one' ? one : fallback)
  return options ? interpolate(found, options) : found
}
