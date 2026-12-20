import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { bootFireWindow } from '@elmo/composer-voice/fire-window';
import { FireSettings } from '@elmo/fire-floor/appearance/FireSettings';

bootFireWindow();

const orca = { id: 'orca', name: 'Orca', agent: 'orca', state: 'connected', settings: { commandLine: true, mcpRegistration: true } };
const codex = { id: 'codex', name: 'Codex', agent: 'codex', state: 'connected', settings: { mcpRegistration: true } };
const claude = { id: 'claude-code', name: 'Claude Code', agent: 'claude-code', state: 'connected' };
const homes = location.hash === '#no-apps' ? [] : location.hash === '#codex' ? [codex]
  : location.hash === '#both' ? [codex, claude, orca] : [
    orca,
    { id: 'hermes', name: 'Hermes', agent: 'hermes', state: 'connected', settings: { mcpRegistration: true } },
    { id: 'gemini', name: 'Gemini CLI', agent: 'gemini', state: 'connected', settings: { mcpRegistration: true } },
  ];

function Fixture() {
  const [open, setOpen] = useState(true);
  return <FireSettings open={open} setOpen={setOpen} rail={{ homes, refresh: async () => {} }} />;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
