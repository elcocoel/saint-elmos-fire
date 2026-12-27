// An Orca chat's "/" list (composer_menu_e2e.mjs): the page's own LiveComposer over a plain message box, with a made-up
// journal, modes and Orca commands, since only a running Orca has those. What it asks of the engine is kept in `window.asked`.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { bootFireWindow } from '@elmo/composer-voice/fire-window';
import type { FloorViewModel } from '@elmo/composer-voice/ChatFloor';
import { createDraftStore, useSelectedDraft } from '@elmo/composer-voice/draft-store';
import { LiveComposer } from '@elmo/composer-voice/LiveChatControls';

const CHAT = 'made-up-chat';
const asked: { path: string; body: unknown }[] = [], sent: string[] = [];
Object.assign(window, { asked, sent });
const options = { sessionId: CHAT, agent: 'codex', model: 'made-up', models: [], permissionModes: [], permissionMode: null, planSupported: true, interactionMode: 'default' };
window.fetch = async (input, init) => {
  const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  if (body) asked.push({ path, body });
  if (path.endsWith('/options') && body) Object.assign(options, { [body.key]: body.value });
  return new Response(JSON.stringify(path.endsWith('/options') ? (body ? { ok: true, options: { ...options } } : options) : { ok: true, state: 'completed' }), { headers: { 'Content-Type': 'application/json' } });
};

const journal = { commands: [
  { name: 'review', kind: 'command' as const, description: 'Review the changes', argumentHint: '<path>' },
  { name: 'compact', kind: 'command' as const, description: 'The app\'s own, behind Orca\'s' },
  { name: 'notes', kind: 'skill' as const, description: 'Write the notes', sourceTag: 'project' },
  { name: 'tidy:Notes-all', kind: 'skill' as const, description: 'Tidy every note' },
  { name: 'tidy:Notes', kind: 'skill' as const, description: 'Tidy the notes' },
  { name: 'Ship.it/v2', kind: 'command' as const, description: 'Ship it' },
  { name: 'skill:draw', kind: 'skill' as const, description: 'Draw' },
  { name: 'memory show', kind: 'command' as const, description: 'Show the memory' },
] };
const recovery = { conversationCommands: ['clear', 'compact'] as const, compactInstructions: true, threadGoal: { current: null } };

function Box({ vm }: { vm: FloorViewModel }) {
  const draft = useSelectedDraft(vm);
  return <form className="se-text-composer-widget" onSubmit={(event) => event.preventDefault()}>
    <textarea className="se-composer-textarea" aria-label="Message" value={draft.value}
      onChange={(event) => { const { value } = event.target; vm.setSelectedDraft((was) => ({ ...was, value })); }}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void vm.sendMessage(draft.value, []); } }} />
  </form>;
}

function Chat() {
  const [vm] = useState(() => {
    const empty = { value: '', attachments: [] };
    const drafts = createDraftStore<typeof empty>(empty);
    const send = async (words: string) => { sent.push(words); return true; };
    return { drafts, draftScope: CHAT, sendMessage: send, steerMessage: send,
      setSelectedDraft: (change: (draft: typeof empty) => typeof empty) => drafts.update((all) => ({ ...all, [CHAT]: change(all[CHAT] ?? empty) })) } as unknown as FloorViewModel;
  });
  return <div style={{ position: 'absolute', left: 120, bottom: 80, width: 640 }}>
    <LiveComposer chat={CHAT} journal={journal} vm={vm} options={recovery} render={(now) => <Box vm={now} />} />
  </div>;
}

bootFireWindow();
createRoot(document.getElementById('root')!).render(<Chat />);
