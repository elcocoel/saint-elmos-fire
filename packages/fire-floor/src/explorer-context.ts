import { createContext, type Dispatch, type SetStateAction } from 'react';
import type { Entry } from './explorer-data';

export type ExplorerClipboard = {
  workspace: string;
  mode: 'copy' | 'cut';
  entries: Entry[];
};

export type ExplorerOpen = {
  /** '' for none: `path` is then a whole path on this machine (a file from an app's page). */
  workspace: string;
  path: string;
  line?: number;
  column?: number;
  mode?: 'preview' | 'source';
};

export const ExplorerContext = createContext<{
  open: (file: ExplorerOpen) => void;
  move: (workspace: string, from: string, to: string, root?: string) => void;
  remove: (workspace: string, path: string, root?: string) => void;
  clipboard: ExplorerClipboard | null;
  setClipboard: Dispatch<SetStateAction<ExplorerClipboard | null>>;
  addToDraft?: (path: string, workspace: string) => void;
} | null>(null);
