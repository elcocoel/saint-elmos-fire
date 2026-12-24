// fire host file: Orca's queued messages in the live pane, as the last thing in
// its transcript, below the latest turn and inside its scroll (ChatFloor.tsx hands this to the transcript's `foot`).
// Orca draws them outside the transcript, above the background-task dock (NativeChatStructuredSession.tsx);
// here the queued message belongs in the transcript space, and the area above is left to the state. Only the
// place differs: the cards, their actions and words are Orca's as before. Words sent while the agent works wait as
// Orca's queued card, with its
// Steer and the shortcut. The cards come from the view model (the engine's `chat_queue` frame on the page's one event
// stream) and each action is one engine route, through the view model.
//
// The shortcuts, as Orca's composer keydown has them (use-native-chat-composer-keydown.ts @ ccd4592), on Fire's
// composer field without editing it (a capture listener on the document, before the field's own handler):
//   - Cmd/Ctrl+Enter with words: the composer's own send, marked as Orca's alternate, so while the agent works it
//     steers at once instead of queueing (the view model's `steerMessage`); idle, it is a plain send;
//   - Cmd/Ctrl+Enter on an empty composer: the head card goes now (Orca's chordSteersHead; with Orca's follow-ups
//     queueing, its default, the chord always means steer);
//   - Cmd/Ctrl+Shift+Enter: the head card goes now, whatever the composer holds; a held chord steers once.
// Plain Enter stays Fire's.
// From anywhere (the shortcut sends the highlighted pane's queued card wherever focus is, whatever
// Orca does): with focus anywhere else on the page, both chords steer the focused
// pane's head card (this list is only in that pane), except while typing in another text field, whose keys stay its
// own (the queue's edit field, the side panel's filter, a dialog's field). With no card to steer the key is left alone.
//
// Reorder and edit in place: each card's Move, edit lease and Save are engine routes (queue-writes.ts), for the
// chat the view model has selected; what Orca says as a toast is said by the lifecycle's one-line notice, Orca's toast
// form (`notify`); an edit that can no longer be saved goes into Fire's composer after the words already there (Orca's
// hand-back into the chat box). The view model itself is unchanged.
'use client';

import { useEffect, useMemo, useRef } from 'react';
import { OrcaQueuedMessageList } from '@elmo/transcript/orca/components/native-chat/queue/OrcaQueuedMessageList';
import { useOrcaQueuedMessages } from '@elmo/transcript/orca/components/native-chat/queue/use-orca-queued-messages';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import type { FloorViewModel } from './ChatFloor';
import { queueWrite } from './queue-writes';
import { useOffers } from '@elmo/orca-client/offers';
import { chordFromEvent } from '@elmo/ui/shortcuts';
import { useScopedCommands, type ScopedCommand } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';

/** The lifecycle's one-line notice (Orca's toast form), where the door has one. */
type Notify = (text: string) => void;
const QUEUE_WRITE_FAILED = 'The queue did not take that.';

/** Fire's composer field. */
const COMPOSER_FIELD = 'textarea.se-composer-textarea';

/** Fire's composer field in the same pane (or, with no pane around, the page's). */
function focusComposerNear(region: HTMLElement | null): void {
  const scope = region?.closest('[data-tab-group-id]') ?? region?.ownerDocument ?? null;
  const field = scope?.querySelector<HTMLTextAreaElement>(COMPOSER_FIELD);
  field?.focus();
}

export type QueueShortcutTarget = {
  /** Mark the keypress being handled as Orca's alternate send. */
  markAlternateSend: () => void;
  /** Steer the head card now; absent while there is no head card to steer. */
  steerHead: (() => boolean) | undefined;
  /** The composer's attachments count as words: they are something of its own to send. */
  hasAttachments: () => boolean;
};

/** Inputs that take no typing: a chord on one of them is not that field's own key. */
const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** A field the person types into (other than Fire's composer, read first): its own keys stay its own. */
export function isTypingField(element: Element | null): boolean {
  if (!element) return false;
  if ((element as HTMLElement).isContentEditable) return true;
  const tag = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag !== 'input') return false;
  return !NON_TEXT_INPUTS.has(((element as HTMLInputElement).type || 'text').toLowerCase());
}

/** Orca's composer chords (Send or Steer: `send`; Steer Queued: `steer`), on Fire's composer field, and the steer from
 *  anywhere. `take()` is called where the key becomes this chord's alone (nothing else gets it). Answers what happened:
 *  'left' (not this chord's here), 'taken', or 'passed' (marked for the composer's own Enter, which still gets the key).
 *  The page's keys run it through composer.alternateSend and composer.steerQueue; exported for the tests. */
export function queueChord(kind: 'send' | 'steer', event: Pick<KeyboardEvent, 'target' | 'shiftKey' | 'repeat'>,
  chord: string, target: QueueShortcutTarget, take: () => void): 'left' | 'taken' | 'passed' {
  const field = event.target as Element | null;
  if (!field) return 'left';
  if (typeof field.matches !== 'function' || !field.matches(COMPOSER_FIELD)) {
    // Anywhere else on the page: both chords steer the head card, unless this is another field's own typing.
    if (isTypingField(field) || !target.steerHead) return 'left';
    take();
    if (!event.repeat) target.steerHead();
    return 'taken';
  }
  // Before Shift+Enter's newline: this chord leaves the draft alone.
  if (kind === 'steer') {
    take();
    // A held chord would otherwise steer each card that becomes the head.
    if (!event.repeat) target.steerHead?.();
    return 'taken';
  }
  const value = (field as HTMLTextAreaElement).value ?? '';
  if (value.trim() !== '' || target.hasAttachments()) {
    // The other thing than the setting, for this one message: the composer's own Enter sends it.
    if (chord !== 'Enter' && (!chord.endsWith('+Enter') || event.shiftKey)) {
      take();
      if (event.repeat || !(field instanceof HTMLTextAreaElement) || !field.form) return 'taken';
      target.markAlternateSend();
      field.form.requestSubmit();
      return 'taken';
    }
    target.markAlternateSend();
    return 'passed';
  }
  // Nothing of its own to send, so the head card goes.
  take();
  if (!event.repeat) target.steerHead?.();
  return 'taken';
}

/** The composer's chords are the user's own: they send or steer the user's words. */
const COMPOSER_USER_ONLY = 'Only the user sends or steers their own words from the composer.';

export function QueuedMessages({ vm }: { vm: FloorViewModel }) {
  const vmRef = useRef(vm);
  vmRef.current = vm;
  const lifecycle = useChatLifecycle() as (ReturnType<typeof useChatLifecycle> & { notify?: Notify }) | null;
  const notifyRef = useRef<Notify>(() => {});
  notifyRef.current = (text) => lifecycle?.notify?.(text);
  const edit = useMemo(() => {
    const write = async (messageId: string, action: 'move' | 'edit' | 'update', body: Record<string, unknown>) => {
      const chat = vmRef.current.selectedOrcaChatId;
      if (!chat) return null;
      try {
        const answer = await queueWrite(chat, messageId, action, body);
        if (answer.ok) return answer.value;
        notifyRef.current(answer.error);
      } catch {
        notifyRef.current(QUEUE_WRITE_FAILED);
      }
      return null;
    };
    return {
      write,
      editHold: (messageId: string, editId: string, action: 'acquire' | 'renew' | 'release') =>
        write(messageId, 'edit', { action, editId }),
      update: (messageId: string, text: string, expectedBodyFingerprint: string) =>
        write(messageId, 'update', { text, expectedBodyFingerprint }),
      notice: (text: string) => notifyRef.current(text),
      handBack: (text: string) => {
        vmRef.current.setSelectedDraft((draft) => ({ ...draft, value: draft.value.trim() ? `${draft.value}\n${text}` : text }));
        return true;
      },
    };
  }, []);
  // Only what this chat's app can do is on its cards.
  const edits = useOffers(vm.selectedOrcaChatId, 'queueEdit');
  const controller = useOrcaQueuedMessages({
    enabled: true,
    queue: vm.selectedQueue,
    isWorking: vm.steerTarget,
    appSteers: useOffers(vm.selectedOrcaChatId, 'steer'),
    actions: {
      send: vm.sendQueued,
      remove: vm.deleteQueued,
      resume: vm.resumeQueue,
      ...(edits ? { move: (messageId, anchor) => edit.write(messageId, 'move', anchor), edit } : {}),
      notice: edit.notice,
    },
  });
  const shortcutRef = useRef<QueueShortcutTarget>({ markAlternateSend: vm.markAlternateSend, steerHead: undefined, hasAttachments: () => false });
  shortcutRef.current = {
    markAlternateSend: vm.markAlternateSend,
    steerHead: vm.stoppingTurn ? undefined : controller.steerHead,
    hasAttachments: () => (vm.readSelectedDraft().attachments?.length ?? 0) > 0,
  };
  // The chords run these commands from the page's keys (the window as data).
  const chordCommand = (kind: 'send' | 'steer'): ScopedCommand => ({
    description: kind === 'send' ? 'Send or steer, as the composer’s Send or Steer key does.' : 'Steer the queued message at the head, as Steer Queued does.',
    userOnly: COMPOSER_USER_ONLY,
    run: (_args, context) => {
      if (!context.key) return fail('unavailable', 'This is the composer’s key.');
      const event = context.key.event;
      const done = queueChord(kind, event, chordFromEvent(event) ?? '', shortcutRef.current, () => {});
      return done === 'left' ? fail('unavailable', 'Not this chord’s here.') : ok(done === 'passed' ? { passKey: true } : {});
    },
  });
  useScopedCommands('composer', () => null, { 'composer.alternateSend': chordCommand('send'), 'composer.steerQueue': chordCommand('steer') }, { anywhere: true });
  return <OrcaQueuedMessageList controller={controller} steerHeld={vm.stoppingTurn} focusComposer={focusComposerNear} />;
}
