'use client';

import { ListCommandForm } from './ListCommandForm';
import { readField, type ListActionForm } from './list-with-details';
import { invokeViewCommand } from './view-command';

export type WorkspaceNavigatorDescription = {
  home: string;
  open: string;
  start: string;
  create: {
    label: string;
    caption: string;
    command: string;
    resultWorkspace: string;
    form: ListActionForm;
  };
};

export function WorkspaceNavigatorAction({ description, onCreated, onClose }: {
  description: WorkspaceNavigatorDescription;
  onCreated: (workspace: string) => Promise<void>;
  onClose: () => void;
}) {
  const { home, create } = description;
  return <ListCommandForm home={home} form={create.form} label={create.label} caption={create.caption}
    unavailable="No projects available" failure="Could not create the folder workspace." onClose={onClose} onSubmit={async args => {
      const result = await invokeViewCommand(create.command, undefined, args);
      const id = readField(result, create.resultWorkspace);
      if (typeof id !== 'string' || !id) throw new Error('Missing workspace');
      onClose();
      await onCreated(id);
    }} />;
}
