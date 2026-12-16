import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { bootFireWindow } from '@elmo/composer-voice/fire-window';
import { FireSettings } from '@elmo/fire-floor/appearance/FireSettings';

bootFireWindow();

function Fixture() {
  const [open, setOpen] = useState(true);
  return <FireSettings open={open} setOpen={setOpen}
    rail={{ homes: [
      { id: 'orca', name: 'Orca', agent: 'orca', state: 'connected', settings: { commandLine: true, mcpRegistration: true } },
      { id: 'hermes', name: 'Hermes', agent: 'hermes', state: 'connected', settings: { mcpRegistration: true } },
      { id: 'gemini', name: 'Gemini CLI', agent: 'gemini', state: 'connected', settings: { mcpRegistration: true } },
    ], refresh: async () => {} }} />;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
