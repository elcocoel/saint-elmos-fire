// Fire shim at the boundary of: orca src/renderer/src/i18n/use-translate.ts
// Mode: shim
// Modifications: the Translate type only (typeof translate); Orca's React translation scope (context, hooks) is not carried, since Fire's page calls the copied functions with translate itself.
import { translate } from './i18n'

export type Translate = typeof translate
