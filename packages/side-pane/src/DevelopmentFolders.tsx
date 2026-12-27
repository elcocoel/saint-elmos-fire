import { FolderSimple } from '@phosphor-icons/react';
import { useState } from 'react';
import { SettingsButton, SettingsDialog, SettingsList, SettingsNote } from '@elmo/ui/settings/parts';

/** The folders Orca loads plugins from: the standard list in a window of its own; each new one is asked about first. */
export function DevelopmentFolders({ paths, enabled, edit }: {
  paths: string[]; enabled: boolean; edit: (paths: string[], trigger: HTMLElement) => void;
}) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState<{ paths: string[]; path: string; trigger: HTMLElement }>();
  return <>
    <SettingsButton menu="dialog" humanOnly onClick={() => setOpen(true)}>Manage folders</SettingsButton>
    {open && <SettingsDialog title="Development folders" icon={<FolderSimple aria-hidden />} onClose={() => { setAdding(undefined); setOpen(false); }}
      confirm={adding && {
        pending: { action: { label: 'Add folder' }, trigger: adding.trigger, question: 'Trust this development folder?', preview: adding.path, cancelLabel: 'Cancel' },
        destructive: false, onClose: () => setAdding(undefined),
        onConfirm: () => { if (enabled) edit(adding.paths, adding.trigger); setAdding(undefined); },
      }}>
      <SettingsNote>Later code changes run without asking.</SettingsNote>
      <SettingsList label="development folders" items={paths} enabled={enabled} empty="Path to a plugin folder" edit={(next, trigger) => {
        if (next.length > paths.length) setAdding({ paths: next, path: next.at(-1)!, trigger });
        else edit(next, trigger);
      }} />
    </SettingsDialog>}
  </>;
}
