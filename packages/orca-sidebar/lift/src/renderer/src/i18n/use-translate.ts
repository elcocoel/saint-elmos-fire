// Fire shim at the boundary of: orca src/renderer/src/i18n/use-translate.ts
// Mode: shim
// Modifications: only the Translate type, as Orca's file declares it (line 4: typeof translate). Orca's file is the React
// hook (createContext, useContext); the carried Agents-list code reads the type only.
import type { translate } from './i18n'

export type Translate = typeof translate
