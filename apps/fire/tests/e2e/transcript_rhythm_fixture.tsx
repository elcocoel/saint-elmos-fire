// Every kind of transcript item, drawn by Fire's own components, for the rhythm guard.
// The driver (transcript_rhythm_e2e.mjs) places them in a real .compact-transcript-content column.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { OrcaNoticeRow } from '@elmo/transcript/orca/components/native-chat/OrcaNoticeRow';
import { OrcaAgentMessageCard } from '@elmo/transcript/orca/components/native-chat/OrcaAgentMessageCard';
import { OrcaApprovalCard } from '@elmo/transcript/orca/components/native-chat/prompts/OrcaApprovalCard';
import { OrcaQueuedMessageList } from '@elmo/transcript/orca/components/native-chat/queue/OrcaQueuedMessageList';
import { OrcaToolRun } from '@elmo/transcript/orca/components/native-chat/OrcaToolRun';
import { OrcaTurnBar } from '@elmo/transcript/orca/components/native-chat/OrcaTurnRows';
import { OrcaTurnDiffCard } from '@elmo/transcript/orca/components/native-chat/OrcaEditDiff';
import { TranscriptBox } from '@elmo/transcript/orca/components/native-chat/TranscriptBox';
import { NativeChatImageAttachments } from '@elmo/transcript/orca/components/native-chat/media/images/NativeChatImageAttachments';
import { AGENT_MESSAGE_HEADING_COPY, type AgentMessageHeading } from '@elmo/transcript/orca/shared/agent-message-presentation';
import { SpeakerTurn } from '@/shared/transcript-widgets/SpeakerTurn';
import { SubagentTree } from '@/shared/transcript-widgets/SubagentTree';
import { MissionsStrip } from '@/shared/transcript-widgets/MissionsStrip';
import type { Turn } from '@/shared/transcript-widgets/types';

const turn = (id: string, content: string, operator = false): Turn => ({
  id, content, speaker: operator ? 'operator' : { endpoint: 'claude' }, createdAt: '2026-12-10T00:00:00Z', complete: true,
});
const label = () => 'Claude';
const speaker = (t: Turn) => <SpeakerTurn turn={t} labelFor={label} />;

const card = (heading: AgentMessageHeading, open = false) => {
  const message = {
    id: 'card-' + heading, heading, headingText: AGENT_MESSAGE_HEADING_COPY[heading],
    from: { kind: 'agent', senders: [{ name: 'Settings audit', party: { address: 'term_worker' }, agent: 'claude' }], orchestration: null },
    text: 'Go through every control on every Settings page.', agentStart: heading === 'started', agentHandoff: heading === 'handed-off',
    hasImages: false, timestamp: null,
  } as never;
  return <OrcaAgentMessageCard message={message} defaultOpen={open} />;
};
const headings: AgentMessageHeading[] = ['started', 'handed-off', 'started-agent', 'task', 'coordinator', 'worker', 'item-update', 'generic'];

// Each sample is one direct child of the transcript column, as OrcaConversationTranscript renders it.
export const samples: Record<string, React.ReactElement> = {
  you: <div data-rail-item="you" data-chat-find-item="you">{speaker(turn('you', 'Please check the settings.', true))}</div>,
  agent: <div data-chat-find-item="agent">{speaker(turn('agent', 'I have started a worker on the Settings audit.'))}</div>,
  agentPlain: speaker(turn('agent-plain', 'The notes are ready.')),
  turnBar: <OrcaTurnBar startedAt={null} workedSeconds={25} onToggleExpanded={() => {}} />,
  turnBarClock: <OrcaTurnBar startedAt={null} workedSeconds={25} clockAt={Date.now()} onToggleExpanded={() => {}} />,
  ...Object.fromEntries(headings.map((h) => ['card-' + h, card(h)])),
  'card-open': card('worker', true),
  turnDiff: <OrcaTurnDiffCard diff={{ added: 3, removed: 1, truncated: false, files: [
    { path: '/w/notes.txt', display: 'notes.txt', added: 3, removed: 1, truncated: false, edits: [] }] } as never} />,
  subagents: <TranscriptBox><SubagentTree subagents={[{ id: 'helper', phase: 'complete', summary: 'Ready' }] as never} /></TranscriptBox>,
  missions: <TranscriptBox><MissionsStrip missions={[{ name: 'Review', status: 'scheduled' }] as never} /></TranscriptBox>,
  imageOp: <NativeChatImageAttachments blocks={[{ type: 'image-ref', path: '/note.png', alt: 'note.png' }]} imageSrc={null} />,
  toolRun: <OrcaToolRun items={[{ itemId: 'tool', kind: 'tool-call', tool: { name: 'exec_command', state: 'completed' },
    orca: { body: { kind: 'tool-call', callId: 'tool', name: 'exec_command', state: 'completed', input: JSON.stringify({ cmd: 'npm test' }) } } } as never]} />,
  noticeLine: <OrcaNoticeRow notice={{ look: 'line', tone: 'notice', text: 'The turn was stopped.' }} />,
  noticeError: <OrcaNoticeRow notice={{ look: 'line', tone: 'error', text: 'Connection failed.', detail: 'The connection closed.' }} />,
  noticePlan: <OrcaNoticeRow notice={{ look: 'plan', tone: null, text: 'Review the notes.' }} />,
  noticeDetails: <OrcaNoticeRow notice={{ look: 'details', tone: 'warning', text: 'View details.', detail: 'Provider response' }} />,
  memoryLine: <OrcaNoticeRow notice={{ look: 'memory', tone: null, text: 'Memory updated · 1 note changed',
    memory: { botId: 'b', added: [], removed: [], topics: ['jobs'], otherChanges: 0 } }} />,
  tidiedLine: <OrcaNoticeRow notice={{ look: 'tidy', tone: null, text: 'Tidied memory · 2 changes' }} />,
  compaction: <OrcaNoticeRow notice={{ look: 'compaction', tone: null, text: 'Context compacted' }} />,
  quietAnswer: <p className="fm-notice-quiet" data-quiet-answer="">Nothing to report</p>,
  noticeAside: <OrcaNoticeRow notice={{ look: 'aside', tone: null, text: 'Codex is using a different model.' } as never} />,
  noticeDivider: <OrcaNoticeRow notice={{ look: 'divider', tone: null, text: 'Context compacted' } as never} />,
  approval: <OrcaApprovalCard consent={{ requestId: 'p', command: 'Read the notes?', description: 'notes.txt',
    options: [{ value: 'accept', label: 'Allow' }, { value: 'cancel', label: 'Stop' }] }} onAnswer={() => {}} />,
  queue: <OrcaQueuedMessageList controller={{
    cards: [{ messageId: 'q', position: 1, state: 'waiting', hold: 'turn', text: 'Check the next page.' }],
    pause: null, queuePending: null, queueCapable: true, clearCapable: true, editCapable: false, isWorking: true,
    pending: () => null, resume: async () => true, clear: async () => true, remove: async () => {}, steer: async () => {},
    editor: undefined, edit: () => {}, steerHead: undefined,
  } as never} />,
};
export const speakers = ['you', 'agent', 'agentPlain'];
export const kinds = Object.keys(samples);

export function mount(column: HTMLElement) {
  const holder = document.createElement('div');
  holder.hidden = true;
  document.body.append(holder);
  const root = createRoot(holder);
  flushSync(() => root.render(<>{kinds.map((k) => <div key={k} data-sample={k}>{samples[k]}</div>)}</>));
  // Open the details notice so both states are covered.
  const source = new Map<string, Element[]>();
  for (const k of kinds) source.set(k, [...holder.querySelector(`[data-sample="${k}"]`)!.children]);
  const detailsOpen = source.get('noticeDetails')!.map((el) => el.cloneNode(true) as HTMLElement);
  detailsOpen.forEach((el) => el.querySelector('details')?.setAttribute('open', ''));
  source.set('noticeDetailsOpen', detailsOpen);
  const all = [...source.keys()];
  return {
    all,
    render(names: string[]) {
      column.replaceChildren(...names.flatMap((n) => source.get(n)!.map((el) => {
        const c = el.cloneNode(true) as HTMLElement;
        c.dataset.specimen = n;
        return c;
      })));
    },
    // Visible gaps between neighbours: the drawn box of each child (its border, or its text for a speaker).
    gaps() {
      const kids = [...column.children] as HTMLElement[];
      const face = (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        return r;
      };
      return kids.slice(1).map((el, i) => {
        const a = face(kids[i]!), b = face(el);
        return { from: kids[i]!.dataset.specimen, to: el.dataset.specimen, gap: Math.round((b.top - a.bottom) * 100) / 100 };
      });
    },
  };
}
