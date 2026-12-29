// The workers' prompts of a chat (WorkerApprovals.tsx) over a message box, in a made-up world: `#<how many wait>`, and with
// `/arrives` a new one comes as one is answered. request_card_e2e.mjs clicks them; `window.answered` is what was sent.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { WorkerApprovalEntry } from '@elmo/orca-chat/generated/chat.js';

const [many, arrives] = location.hash.slice(1).split('/');
const entry = (n: number) => ({ at: new Date(1e12 + n * 1000).toISOString(), askedAt: new Date(1e12 + n * 1000).toISOString(),
  worker: { label: `Worker ${n}` }, approval: { v: 1, approvalId: `ask-${n}`, state: 'open',
    worker: { handle: `w${n}`, dispatchId: `d${n}`, taskId: `t${n}` }, summary: { title: 'Run a command?', detail: `touch /tmp/${n}`, reason: null },
    allowedActions: ['allow', 'deny'], outcome: null } }) as unknown as WorkerApprovalEntry;
const answered: string[] = [];
Object.assign(window, { answered });
let answer = (_prompt: string) => {};
const world = window.fetch;
window.fetch = async (input, init) => {
  const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
  if (!path.startsWith('/api/')) return world(input, init);
  if (!path.endsWith('/worker-approvals/answer')) return new Response('{}', { status: 404 });
  const { prompt, decision } = JSON.parse(String(init?.body));
  answered.push(`${decision} ${prompt}`);
  setTimeout(() => answer(prompt), 20);
  return new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const { bootFireWindow } = await import('@elmo/composer-voice/fire-window');
bootFireWindow();
const { OrcaLiveContext } = await import('@elmo/orca-client/orca-live');
const { WorkerApprovals } = await import('@elmo/composer-voice/WorkerApprovals');

function Chat() {
  const [waiting, setWaiting] = useState(() => Array.from({ length: Number(many) }, (_, n) => entry(n + 1)));
  useEffect(() => { answer = (prompt) => setWaiting((now) => [...now.filter((one) => one.approval.approvalId !== prompt),
    ...(arrives ? [entry(answered.length + 100)] : [])]); }, []);
  return <OrcaLiveContext.Provider value={{ crew: {}, workerApprovals: { chat: waiting } } as never}>
    <div className="fm-floor-pane" style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ flex: 1 }} /><WorkerApprovals sessionId="chat" /><div style={{ height: 120, flex: 'none' }} />
    </div>
  </OrcaLiveContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<Chat />);
