// Fire shim at the boundary of: orca src/renderer/src/i18n/use-translate.ts
// Mode: shim
// Modifications: only the Translate type (typeof translate); Orca's React hook and locale scope are not carried.
import { translate } from './i18n'

export type Translate = typeof translate
