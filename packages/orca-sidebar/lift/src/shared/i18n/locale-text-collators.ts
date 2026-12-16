// Lifted from: orca src/shared/i18n/locale-text-collators.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
let baseSensitivityCollator: Intl.Collator | undefined
let numericCollator: Intl.Collator | undefined

export function compareBaseSensitivityLocaleText(a: string, b: string): number {
  // Resolve ICU options once, lazily like localeCompare.
  baseSensitivityCollator ??= new Intl.Collator(undefined, { sensitivity: 'base' })
  return baseSensitivityCollator.compare(a, b)
}

export function compareNumericLocaleText(a: string, b: string): number {
  numericCollator ??= new Intl.Collator(undefined, { numeric: true })
  return numericCollator.compare(a, b)
}
