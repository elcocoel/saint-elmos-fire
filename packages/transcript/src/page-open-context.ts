// fire host file: how a web link opens in Fire's own browser, beside the chat it belongs to (Orca's "Orca Browser", a
// link's other way next to the system's browser). The floor provides it around a pane with a chat that has a browser page
// (CompanionFloor); without it a link has the system's browser alone.
import { createContext } from 'react';

export const PageOpenContext = createContext<((url: string) => void) | null>(null);
/** Orca's words for a web link's two ways (http-link-destinations.ts), its own browser named as Fire's. */
export const SYSTEM_BROWSER = 'System Browser';
export const FIRE_BROWSER = 'Fire Browser';
