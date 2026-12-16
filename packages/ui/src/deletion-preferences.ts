export const DELETION_PREFERENCES_KEY = 'fire.deletion-preferences';
export const DELETION_PREFERENCES = {
  workspace: 'Deleting a workspace',
  automation: 'Deleting an automation',
  artifact: 'Deleting an artifact',
} as const;

type Deletion = keyof typeof DELETION_PREFERENCES;
type Reader = Pick<Storage, 'getItem'>;
type Writer = Pick<Storage, 'getItem' | 'setItem'>;

const deletionCommands = new Map<string, Deletion>([
  ['workspaces.remove', 'workspace'],
  ['worktree.rm', 'workspace'],
  ['folderWorkspace.delete', 'workspace'],
  ['automations.delete', 'automation'],
  ['automations.nod.delete', 'automation'],
  ['automations.remove', 'automation'],
  ['artifacts.delete', 'artifact'],
]);

export function readDeletionPreferences(storage?: Reader) {
  let saved;
  try { saved = JSON.parse((storage ?? window.localStorage).getItem(DELETION_PREFERENCES_KEY) ?? 'null'); }
  catch { saved = null; }
  return {
    workspace: saved?.workspace !== false,
    automation: saved?.automation !== false,
    artifact: saved?.artifact !== false,
  };
}

export function saveDeletionPreference(kind: Deletion, ask: boolean, storage?: Writer) {
  const store = storage ?? window.localStorage;
  const settings = { ...readDeletionPreferences(store), [kind]: ask };
  store.setItem(DELETION_PREFERENCES_KEY, JSON.stringify(settings));
  return settings;
}

/** Consult this only for an action whose catalogue already asks for confirmation. */
export function asksBeforeAction(command: string, storage?: Reader) {
  const kind = deletionCommands.get(command);
  return !kind || readDeletionPreferences(storage)[kind];
}
