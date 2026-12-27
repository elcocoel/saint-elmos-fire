// Every place that draws a choice with a comment as setup's card, in a made-up world, each by its address: #listener (Voice
// settings: Quality, the English listener), #listener/missing, #listener/going, #engines (the full edition's list), #handoff,
// #handoff/short (a chat with no saved session). choice_cards_e2e.mjs compares them.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import catalog from '../../../../engine/fire_engine/box_catalog.json';

const [view, state] = location.hash.slice(1).split('/');
const alpha = view === 'listener';
const HERE = alpha ? ['unified', 'kitten', ...(state ? [] : ['parakeet'])] : ['unified', 'kitten', 'whisper', 'chatterbox'];
const gb = (size: number) => (size < 1 ? `${Math.round(size * 1000)} MB` : `${size.toFixed(1)} GB`);
const going = (id: string) => ({ id, state: 'downloading', bytesDone: 620e6, bytesTotal: 2474e6 });
const BOXES = [...catalog.ears, ...catalog.voices].filter(box => box.built).map(box => {
  const ears = catalog.ears.includes(box as never), installed = HERE.includes(box.id), locked = !alpha && box.id === 'voxcpm2';
  return { id: box.id, kind: ears ? 'ears' : 'voice', label: box.label, tags: [ears ? 'Ears' : 'Voice', 'offline', ...(box.rank === 1 ? ['recommended'] : [])],
    size: gb(box.downloadGb), line: box.line, installed, locked, lockReason: locked ? `${box.label} can’t start on this machine.` : null, memoryNote: null, setup: '',
    selected: ['unified', 'kitten'].includes(box.id), select: box.id,
    download: (state === 'going' || !alpha) && box.id === 'parakeet' ? going(box.id) : null };
});
const world = window.fetch;
const asked: string[] = [];
Object.assign(window, { asked });
window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href), path = url.pathname;
  if (!path.startsWith('/api/')) return world(input, init);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (init?.method === 'POST') asked.push(path);
  if (path === '/api/voice-boxes') return json({ pipeline: 'unified', ears: 'unified', voice: 'kitten', memoryGb: 24, boxes: BOXES, edition: alpha ? 'alpha' : 'dev', languageAddOn: null,
    voiceChoices: alpha ? [{ id: 'light', label: 'Light', preset: 'light', voice: 'kitten' }, { id: 'better', label: 'Better', preset: 'standard', voice: 'chatterbox' }] : null });
  if (path === '/api/voice-boxes/downloads') return json(BOXES.flatMap(box => box.download ?? []));
  if (path.endsWith('/chooser')) return json({ choice: { peakGb: url.searchParams.get('voice') === 'better' ? 7.5 : 2.9 }, voiceChoices: [] });
  return json({}, 404);
};

const { bootFireWindow } = await import('@elmo/composer-voice/fire-window');
bootFireWindow();
const { VoiceSettings } = await import('@/components/VoiceSettings');
const { VoiceBoxesInSettings } = await import('@elmo/composer-voice/VoiceBoxes');
const { AgentSessionContinuationDialog } = await import('@elmo/chat-lifecycle/orca/components/agent-session-continuation/AgentSessionContinuationDialog');
const nothing = () => {};

function Voice() {
  const [mode, setMode] = useState('conversation');
  const [pipeline, setPipeline] = useState('unified');
  return <><VoiceSettings open voiceEndpoint={null} voiceSupported={false} isListening={false} voiceMode={mode as never} onVoiceModeChange={setMode as never}
    speechPipeline={pipeline as never} onSpeechPipelineChange={nothing} voiceIdStatus={null} onPrepareEnrollment={nothing} />
    <VoiceBoxesInSettings pipeline={pipeline} onPipelineChange={next => { asked.push(`pick ${next}`); setPipeline(next); }} sessionId={null} /></>;
}
const source = { sourceKind: 'chat', sourceTitle: 'The release notes', sourceAgent: 'codex', capturedText: 'Made up', ...(state === 'short' ? {} : { transcriptPath: '/work/example/session.jsonl' }) };
const request = { source, worktreeId: 'made-up' } as never;
createRoot(document.getElementById('root')!).render(view === 'handoff'
  ? <AgentSessionContinuationDialog open request={request} agents={['claude', 'codex']} destination={{ name: 'Example', branch: 'main' }} onOpenChange={nothing} onStart={async () => true} />
  : <div style={{ position: 'fixed', inset: 'auto 0 24px', display: 'grid', placeItems: 'center' }}><Voice /></div>);
