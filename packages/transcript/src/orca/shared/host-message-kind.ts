// Fire host file: the one place that says how Fire draws a message Orca wrote into a chat itself.
//
// Orca writes some rows of a chat on its own: an automation's run, a message it delivered from Slack or GitHub, the
// first turn to a new bot, a card's answer, the turn that hands a bot a workspace, and cards for what a bot did
// through Orca (an automation saved, a wait, a run that couldn't start, a tool added, an item changed). Orca 1.4.309
// draws each its own way (NativeChatMessageRow.tsx); Fire draws each with one of the few drawings it already has:
//   - 'card'   Fire's agent message card (OrcaAgentMessageCard): a mark, a heading, who, the words folded;
//   - 'notice' Fire's notice row (OrcaNoticeRow): a divider, a line, or the event row "lead · name · after";
//   - 'owner'  the owner's own row with only the owner's words (a took-over goal, a prompt Orca wrapped);
//   - 'agent'  the agent's row with the words Orca shows in place of its text (an envelope it unwraps);
//   - 'none'   nothing, where Orca draws nothing.
// Orca's words come from its own code (@elmo/orca-chat, src/host-message.ts). Whatever the kind, a host-written
// turn never reads as the owner's message: an origin this build cannot name is a card headed "Orca".
import { hostMessageContext, hostMessageWords, type HostMessageContext, type HostMessageWords } from '@elmo/orca-chat/generated/chat.js';
import type { ItemView } from '@elmo/orca-client/companion-api';
import type { OrcaNotice, OrcaEventIcon } from './native-chat-notice';

/** The mark a host card wears in place of an agent's avatar: an automation's, a connector's, or Orca's. */
export type HostCardMark = Readonly<{ kind: 'automation' | 'connector' | 'orca'; icon: string }>;

/** A host card's facts, drawn by OrcaAgentMessageCard. */
export type HostCard = Readonly<{
  mark: HostCardMark;
  heading: string;
  /** Beside the heading, where an agent card names its senders. */
  sender: string;
  /** The body; '' when there is none to open. */
  text: string;
  /** Orca shows these words openly (a person's message from a connector); an automation's prompt stays folded. */
  open: boolean;
}>;

export type HostDrawing =
  | Readonly<{ drawing: 'card'; card: HostCard }>
  | Readonly<{ drawing: 'notice'; notice: OrcaNotice }>
  /** The owner's row with these words; `divider` goes above it. */
  | Readonly<{ drawing: 'owner'; text: string; divider?: OrcaNotice }>
  | Readonly<{ drawing: 'agent'; text: string }>
  | Readonly<{ drawing: 'none' }>;

export const HOST_CARD_FALLBACK_HEADING = 'Orca';

const EVENT_ICONS: Record<Extract<HostMessageWords, { kind: 'event' }>['icon'], OrcaEventIcon> = {
  automation: 'automation',
  wait: 'wait',
  failed: 'failed',
  tool: 'tool',
  item: 'item',
};

/** Orca's words as one of Fire's drawings. */
export function hostDrawingOfWords(words: HostMessageWords): HostDrawing {
  switch (words.kind) {
    case 'automation-run':
      return { drawing: 'card', card: { mark: { kind: 'automation', icon: words.mark }, heading: words.lead, sender: words.name, text: words.instructions, open: false } };
    case 'connector':
      return { drawing: 'card', card: { mark: { kind: 'connector', icon: words.source }, heading: words.sender, sender: words.label, text: words.text, open: true } };
    case 'unknown-origin':
      return { drawing: 'card', card: { mark: { kind: 'orca', icon: 'orca' }, heading: HOST_CARD_FALLBACK_HEADING, sender: '', text: words.text, open: false } };
    case 'event': {
      const [first, ...rest] = words.lines.map((line) => ({ heading: line.lead, recipient: line.name, subject: line.after, icon: EVENT_ICONS[words.icon] }));
      // It went wrong: Fire's one box for that (@elmo/ui/NoticeLine), with the row's words.
      if (words.tone === 'error') {
        return { drawing: 'notice', notice: { look: 'line', tone: 'error',
          text: words.lines.map((l) => [[l.lead, l.name].filter(Boolean).join(' '), l.after].filter(Boolean).join(' · ')).join('\n') } };
      }
      return {
        drawing: 'notice',
        notice: { look: 'request', tone: words.tone ?? null, text: words.lines.map((l) => [l.lead, l.name, l.after].filter(Boolean).join(' ')).join('\n'), request: first!, ...(rest.length ? { moreRequests: rest } : {}) },
      };
    }
    case 'divider': {
      const divider: OrcaNotice = { look: 'divider', tone: null, text: words.label };
      return words.goal ? { drawing: 'owner', text: words.goal, divider } : { drawing: 'notice', notice: divider };
    }
    case 'line':
      return { drawing: 'notice', notice: { look: 'line', tone: null, text: words.text } };
    case 'text':
      return { drawing: 'owner', text: words.text };
    case 'hidden':
      return { drawing: 'none' };
  }
}

const journalItemOf = (item: ItemView): Record<string, unknown> | null =>
  item.orca ? { itemId: item.itemId, revision: item.revision ?? 0, sequence: item.sequence ?? 0, ...item.orca } : null;

/** null: Orca draws it as an ordinary message or row, and so does Fire. */
function classify(item: ItemView, context?: HostMessageContext): HostDrawing | null {
  const journal = journalItemOf(item);
  const words = journal ? hostMessageWords(journal, context) : null;
  if (!words) return null;
  const drawing = hostDrawingOfWords(words);
  // An agent's words Orca unwraps stay the agent's row.
  if (drawing.drawing === 'owner' && item.kind === 'message' && item.role === 'assistant') return { drawing: 'agent', text: drawing.text };
  return drawing;
}

const drawn = new WeakMap<ItemView, HostDrawing | null>();
const read = new WeakMap<readonly ItemView[], true>();

/** Classify a chat's items once (each row needs the others: the first kickoff, the waits that ended, the runs). */
export function readHostDrawings(items: readonly ItemView[]): void {
  if (read.has(items)) return;
  read.set(items, true);
  const journal = items.flatMap((item) => {
    const record = journalItemOf(item);
    return record ? [record] : [];
  });
  const context = hostMessageContext(journal);
  for (const item of items) drawn.set(item, classify(item, context));
}

/** How Fire draws this item when Orca wrote it itself; null for an ordinary message or row. */
export function hostDrawingOf(item: ItemView): HostDrawing | null {
  if (drawn.has(item)) return drawn.get(item)!;
  const drawing = classify(item);
  drawn.set(item, drawing);
  return drawing;
}
