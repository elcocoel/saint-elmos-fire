// fire host file (file handling): how anything in a chat asks for a file to open in Fire's own
// viewer, beside the chat (§5.5). A door that has a viewer provides the opener around each
// chat pane (Fire: CompanionFloor, which knows the pane and Orca's placement); without one (another app's door, a test), a
// link's ⌘-click keeps its other ways (Orca, the default app) and no "Open file" row is offered.
import { createContext } from 'react';

export type FileOpenRequest = Readonly<{
  /** The chat whose words name the file: the engine reads it by that chat's rule. */
  sessionId: string;
  /** Where it is, as the engine resolved it (absolute), or a path in Orca's attachment store. */
  path: string;
  line?: number | null;
  column?: number | null;
}>;

export type FileOpener = (request: FileOpenRequest) => void;

export const FileOpenContext = createContext<FileOpener | null>(null);
