// Live chat controls adapted from Orca's slash picker, goal bar and restart-resume modal
// (stablyai/orca @ ccd45926, MIT, Copyright (c) 2026 Lovecast Inc.). `/plan <prompt>` follows Orca 1.4.309
// (native-chat-structured-composer-dispatch.ts :53-74, :136-147; use-native-chat-structured-composer-send.ts :122-129).
'use client';

import { flushSync } from 'react-dom';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowCounterClockwise } from '@phosphor-icons/react';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { chatAction, interactionSlashMode, type LiveRequest, type RecoveryOptions, type ThreadGoal } from '@elmo/orca-client/chat-requests';
import { useChatSettings } from '@elmo/orca-client/chat-settings';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { appNameOf } from '@elmo/orca-client/homes';
import type { LiveJournal, LiveSlashCommand, LiveStatus } from '@elmo/orca-client/orca-live';
import { OrcaQuestionCard } from '@elmo/transcript/orca/components/native-chat/prompts/OrcaQuestionCard';
import { OrcaNoticeRow } from '@elmo/transcript/orca/components/native-chat/OrcaNoticeRow';
import { RequestActions, RequestButton, RequestNote, RequestText, TranscriptRequestCard } from '@elmo/transcript/orca/components/native-chat/prompts/RequestCard';
import { NoticeLine } from '@elmo/ui/NoticeLine';
import { useDismiss } from '@elmo/ui/dismiss';
import { COMPOSER_MENU_WIDTH, ComposerMenu } from '@elmo/ui/ComposerMenu';
import { usePopover } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';
import type { FloorViewModel } from './ChatFloor';
import { useCopyFailure } from './copy-failure';
import { useSelectedDraft } from './draft-store';
import { interactionSend } from '@elmo/orca-chat/generated/chat.js';

export function cancelRequest(chat: string, request: LiveRequest) {
  return async () => {
    const result = await chatAction<{ cancelled: boolean }>(chat,
      `requests/${encodeURIComponent(request.itemId)}/cancel`, { expectedRevision: request.revision });
    if (!result.cancelled) throw new Error(`${appNameOf(chat)} didn’t cancel this`);
  };
}

export function LiveQuestions({ chat, requests, atComposer = false }: { chat: string; requests?: readonly LiveRequest[]; atComposer?: boolean }) {
  const request = requests?.find((entry) => entry.body.kind === 'question');
  if (!request) return null;
  const card = <OrcaQuestionCard key={`${request.itemId}:${request.revision}`} app={appNameOf(chat)} request={request}
    onCancel={cancelRequest(chat, request)}
    onAnswer={async (answers) => { await chatAction(chat, `requests/${encodeURIComponent(request.itemId)}/answer`, {
      expectedRevision: request.revision, answers,
    }); }} />;
  return atComposer ? <div className="fm-composer-question">{card}</div> : card;
}

export function ChatConfirmation({ title, children, action, pending, disabled, close, confirm }: {
  title: string;
  children: ReactNode;
  action: string;
  pending: boolean;
  disabled?: boolean;
  close: () => void;
  confirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useDismiss(true, () => { if (!pending) close(); }, [ref], { outside: false });
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className="fm-live-chat-dialog" aria-label={title}
    onCancel={(event) => { event.preventDefault(); if (!pending) close(); }}>
    <h2>{title}</h2>
    <div>{children}</div>
    <RequestActions>
      <RequestButton disabled={pending} onClick={close}>Cancel</RequestButton>
      <RequestButton primary disabled={pending || disabled} onClick={confirm}>{action}</RequestButton>
    </RequestActions>
  </dialog>;
}

type Command = { name: 'clear' | 'compact' | 'goal'; argument?: string };

function localCommand(text: string): Command | null {
  const match = text.trim().match(/^\/(clear|compact|goal)(?:\s+([\s\S]+))?$/);
  if (!match || (match[1] === 'clear' && match[2])) return null;
  return { name: match[1] as Command['name'], argument: match[2] };
}

const LOCAL_COMMANDS: readonly LiveSlashCommand[] = [
  { name: 'clear', kind: 'command', description: 'Clear the current conversation' },
  { name: 'compact', kind: 'command', description: 'Compact the conversation context' },
  { name: 'goal', kind: 'command', description: 'Set a goal for this conversation', argumentHint: '<objective>' },
];

/** A draft that is a slash command being typed (`/`, `/pla`, `/plugin:ski`): the only words the slash menu acts on. A space
 *  closes it, as in Orca (LEADING_SLASH_TRIGGER, native-chat-picker-triggers.ts), also in a name of several words. */
const SLASH_TYPED = /^\/\S*$/u;
/** In an Orca chat `/skill:` opens the workspace's skills instead (files' FileMentions.tsx). */
const ORCA_TYPED = /^\/(?!skill:)\S*$/u;

/** The one matching rule, for every chat: the letters in their order, in any case (ranked below: whole, start, middle, scattered). */
function matchesPrompt(name: string, query: string) {
  let position = 0;
  const lower = name.toLowerCase();
  for (const character of query) {
    const match = lower.indexOf(character, position);
    if (match === -1) return false;
    position = match + 1;
  }
  return true;
}

export function LiveComposer({ chat, journal, promptHome, vm, options, render, openChat }: {
  chat: string;
  journal?: LiveJournal;
  promptHome?: string;
  vm: FloorViewModel;
  options?: RecoveryOptions;
  render: (vm: FloorViewModel) => ReactNode;
  openChat?: (chat: string) => void;
}) {
  const settings = useChatSettings(promptHome ? null : chat);
  const [commands, setCommands] = useState<readonly LiveSlashCommand[]>([]);
  const [selection, setSelection] = useState(0);
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copyError = useCopyFailure(error);
  const [clear, setClear] = useState<((confirmed: boolean) => void) | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const popover = usePopover(anchor, 'start', COMPOSER_MENU_WIDTH, { refocus: false });
  const marker = useRef<HTMLSpanElement>(null);
  const confirmClear = useRef<((confirmed: boolean) => void) | null>(null);
  useEffect(() => () => confirmClear.current?.(false), []);
  // The slash menu reads the words only while they are a command being typed, so other keystrokes don't render it.
  const pattern = promptHome ? SLASH_TYPED : ORCA_TYPED;
  const value = useSelectedDraft(vm, (draft) => pattern.test(draft.value) ? draft.value : '');
  const prefix = value.startsWith('/') ? value.slice(1).toLowerCase() : undefined;
  const source = journal?.commands ?? commands;
  const agent = settings.options?.agent ?? '';
  const supportsPlan = settings.options?.planSupported === true;
  const modes: LiveSlashCommand[] = [];
  if (interactionSlashMode(agent, '/plan', supportsPlan)) modes.push({ name: 'plan', kind: 'command', description: 'Switch to Plan mode' });
  if (interactionSlashMode(agent, '/default', supportsPlan)) modes.push({ name: 'default', kind: 'command', description: 'Switch to Build mode' });
  const local = LOCAL_COMMANDS.filter((entry) => entry.name === 'goal' ? options?.threadGoal !== undefined
    : options?.conversationCommands?.includes(entry.name as 'clear' | 'compact'));
  // Another app lists its own /goal, in its own words.
  const entries = prefix === undefined || closedFor === value ? [] : [...modes, ...(promptHome ? [] : local), ...source]
    .filter((entry, i, rows) => matchesPrompt(entry.name, prefix)
      && rows.findIndex((row) => row.name === entry.name) === i);
  if (prefix) {
    const rank = (name: string) => name === prefix ? 0 : name.startsWith(prefix) ? 1 : name.includes(prefix) ? 2 : 3;
    entries.sort((a, b) => rank(a.name.toLowerCase()) - rank(b.name.toLowerCase()));
  }
  const active = entries[selection % entries.length];

  useEffect(() => {
    if (prefix === undefined || journal?.commands !== undefined) return;
    const controller = new AbortController();
    const read = chatAction<{ commands?: LiveSlashCommand[] }>(chat, 'commands', undefined, controller.signal);
    if (promptHome) { setCommands([]); setError(null); }
    read.then((data) => { if (!controller.signal.aborted) setCommands(data.commands ?? []); }, () => {
      if (promptHome && !controller.signal.aborted) setError('Prompts didn’t load');
    });
    return () => controller.abort();
  }, [chat, promptHome, prefix !== undefined, journal?.commands]);

  useEffect(() => {
    anchor.current = marker.current?.parentElement?.querySelector<HTMLElement>('.se-text-composer-widget') ?? null;
  }, []);

  // Other words, another list: the first row, the best match, is the chosen one.
  useEffect(() => setSelection(0), [value]);

  useEffect(() => {
    popover.setOpen(active !== undefined);
  }, [active !== undefined, value, popover.setOpen]);

  async function setMode(mode: 'plan' | 'default') {
    if (settings.pending) return false;
    setError(null);
    const accepted = await settings.set('interactionMode', mode);
    if (!accepted) setError(`${appNameOf(chat)} didn’t change the mode`);
    return accepted;
  }

  function choose(entry: LiveSlashCommand) {
    const mode = entry.kind === 'command' ? interactionSlashMode(agent, `/${entry.name}`, supportsPlan) : null;
    if (mode) {
      popover.close(false);
      setClosedFor(value);
      void setMode(mode).then((accepted) => {
        if (accepted) vm.setSelectedDraft((draft) => draft.value === value ? { ...draft, value: '' } : draft);
      });
      return;
    }
    vm.setSelectedDraft((draft) => ({ ...draft, value: `/${entry.name}${promptHome || entry.argumentHint ? ' ' : ''}` }));
    setClosedFor(`/${entry.name}`);
    popover.close(false);
    anchor.current?.querySelector('textarea')?.focus();
  }

  useEffect(() => {
    const form = anchor.current;
    if (!form || !active || !popover.open) return;
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || !(event.target instanceof HTMLTextAreaElement)) return;
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      // Pi's Enter accepts and submits. Commit the completion before the composer's
      // normal key handler reads the draft (including its attachments and queue state).
      if (promptHome && event.key === 'Enter') {
        flushSync(() => choose(active));
        return;
      }
      const selects = event.key === 'Tab' || (event.key === 'Enter' && value.trim() !== `/${active.name}`);
      if (!selects && !['ArrowDown', 'ArrowUp', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') setClosedFor(value);
      else if (selects) choose(active);
      else setSelection((previous) => (previous + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length);
    };
    form.addEventListener('keydown', key, true);
    return () => form.removeEventListener('keydown', key, true);
  });

  const wrap = (send: FloorViewModel['sendMessage']): FloorViewModel['sendMessage'] => async (text, attachments) => {
    // Orca 1.4.309 (interaction-command.ts in @elmo/orca-chat): `/plan` alone sets the mode; `/plan <prompt>` sets it,
    // confirmed, then sends the prompt with its attachments. A command alone sends no message, so attachments refuse.
    const interaction = interactionSend(agent, text, supportsPlan);
    if (interaction?.prompt === null && attachments?.length) {
      setError('Remove the attachments first');
      return false;
    }
    if (interaction) {
      if (!(await setMode(interaction.mode))) return false;
      return interaction.prompt === null ? true : send(interaction.prompt, attachments);
    }
    const command = !attachments?.length ? localCommand(text) : null;
    if (!command || !local.some((entry) => entry.name === command.name)) return send(text, attachments);
    // Another app takes its own /goal as a message; what changes a goal that runs doesn't wait for the turn to end.
    if (promptHome && !['pause', 'resume', 'clear'].includes(command.argument?.toLowerCase() ?? '')) return send(text, attachments);
    if (command.name === 'compact' && command.argument && !options?.compactInstructions) {
      setError('/compact takes no words here');
      return false;
    }
    setError(null);
    try {
      if (command.name === 'clear') {
        const confirmed = await new Promise<boolean>((resolve) => { confirmClear.current = resolve; setClear(() => resolve); });
        confirmClear.current = null;
        setClear(null);
        if (!confirmed) return false;
      }
      if (command.name === 'goal') {
        if (!command.argument) {
          setError('Add the goal after /goal');
          return false;
        }
        const action = command.argument.toLowerCase();
        const change = action === 'clear' ? { kind: 'clear' }
          : action === 'pause' || action === 'resume' ? { kind: 'status', status: action === 'pause' ? 'paused' : 'active' }
            : { kind: 'set', objective: command.argument };
        await chatAction(chat, 'goal', { change });
      } else {
        const result = await chatAction<{ state?: string; replacementSessionId?: string }>(chat,
          'conversation-command', {
            command: command.name, confirm: command.name === 'clear',
            ...(command.argument ? { instructions: command.argument } : {}),
          });
        if (result.replacementSessionId) openChat?.(result.replacementSessionId);
        if (result.state === 'unknown') throw new Error('Orca could not confirm the result.');
      }
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : 'That didn’t work');
      return false;
    }
  };

  return <>
    {error && <NoticeLine tone="error" className="fm-attention-line" onCopy={copyError} onClose={() => setError(null)}>{error}</NoticeLine>}
    {render({ ...vm, sendMessage: wrap(vm.sendMessage), steerMessage: wrap(vm.steerMessage) })}
    <span hidden ref={marker} />
    {popover.open && entries.length > 0 && <ComposerMenu place={popover.place} panel={popover.panel} label="Slash commands"
      field={anchor.current?.querySelector('textarea') ?? null} chosen={entries.indexOf(active!)} onChoose={(index) => choose(entries[index]!)}
      rows={entries.map((entry) => ({ key: entry.name, name: `/${entry.name}`,
        detail: [entry.sourceTag && `[${entry.sourceTag}]`, entry.description].filter(Boolean).join(' ') }))} />}
    {clear && <ChatConfirmation title="Clear conversation?" action="Clear" pending={false}
      close={() => clear(false)} confirm={() => clear(true)}>Clear this conversation’s context?</ChatConfirmation>}
  </>;
}

export function LiveGoal({ chat, items, options }: { chat: string; items: readonly ItemView[]; options?: RecoveryOptions }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = items.findLast((item) => item.kind === 'status' &&
    (item.orca?.body.threadGoal !== undefined || item.orca?.body.presentation === 'context-cleared'));
  const transition = latest?.orca?.body.threadGoal as { state?: string; goal?: ThreadGoal } | undefined;
  const goal = latest ? (transition?.state === 'set' ? transition.goal : undefined)
    : (options?.threadGoal?.current ?? options?.reportedThreadGoal?.current);
  if (!goal?.objective) return null;
  async function change(change: object) {
    setPending(true);
    setError(null);
    try { await chatAction(chat, 'goal', { change }); }
    catch { setError('Goal not changed'); }
    finally { setPending(false); }
  }
  const canPause = goal.status === 'active';
  const canResume = goal.status === 'paused' || goal.status === 'blocked' || goal.status === 'usageLimited';
  return <TranscriptRequestCard title="Goal" aria-label="Thread goal" answers={<>
    {error && <RequestNote alert>{error}</RequestNote>}
    <RequestActions>
      {options?.threadGoal && (canPause || canResume) && <RequestButton disabled={pending}
        onClick={() => void change({ kind: 'status', status: canPause ? 'paused' : 'active' })}>{canPause ? 'Pause' : 'Resume'}</RequestButton>}
      {options?.threadGoal && <RequestButton disabled={pending} onClick={() => void change({ kind: 'clear' })}>Clear goal</RequestButton>}
    </RequestActions>
  </>}>
    <RequestText>{goal.objective}</RequestText>
  </TranscriptRequestCard>;
}

export function LiveRecovery({ chat, usage }: { chat: string; usage?: LiveStatus['usageLimitContinue'] }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!usage || usage.state === 'off') return null;
  const scheduled = usage.state === 'scheduled';
  return <OrcaNoticeRow notice={{ look: 'line', tone: null, text: scheduled
    ? `Continues at ${new Date(usage.resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : usage.state === 'cancelled' ? 'Won’t continue' : 'Didn’t continue after the usage limit' }}
    actions={scheduled ? <RequestButton disabled={pending}
      onClick={async () => {
        setPending(true);
        setError(null);
        try {
          await chatAction(chat, 'cancel-usage-continuation', { turnItemId: usage.turnItemId, resetsAt: usage.resetsAt });
        } catch {
          setError('Not cancelled');
        } finally {
          setPending(false);
        }
      }}>Don’t continue</RequestButton> : null}
    actionError={error} />;
}

type RestartRow = { sessionId: string; agent: string; latestPrompt: string; retryable?: boolean };
type RestartOffers = { sessions?: RestartRow[]; failed?: RestartRow[] };
type RestartResult = RestartOffers & { continued?: { sessionId: string; outcome: string }[] };

export function LiveRestartOffer({ connected, runtimeId }: { connected: boolean; runtimeId?: string | null }) {
  const notify = useChatLifecycle()?.notify;
  const [offers, setOffers] = useState<RestartOffers>({});
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    chatAction<RestartOffers>('', 'restart-offers', undefined, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setOffers(value); }, () => undefined);
    return () => controller.abort();
  }, [connected, runtimeId]);
  const offersList = [...(offers.sessions ?? []), ...(offers.failed ?? [])];
  if (!offersList.length || !connected) return null;

  async function act(action: 'continue' | 'dismiss') {
    const ids = action === 'dismiss' ? offersList.map((row) => row.sessionId) : [...selected];
    if (ids.length === 0) return;
    setPending(true);
    try {
      const value = await chatAction<RestartResult>('', `restart-offers/${action}`, { sessionIds: ids });
      const refreshed = value.sessions ? value : await chatAction<RestartOffers>('', 'restart-offers');
      setOffers(refreshed);
      setShown(false);
      if (action === 'continue') {
        const continued = value.continued?.filter((row) => row.outcome === 'continued').length ?? 0;
        notify?.(continued === ids.length ? 'Chats continued'
          : continued ? `${continued} of ${ids.length} chats continued` : 'The chats may not have continued');
      }
    } catch {
      notify?.('That didn’t work');
    } finally {
      setPending(false);
    }
  }

  return <>
    <button type="button" className="fm-usage-trigger fm-status-note" aria-haspopup="dialog"
      aria-expanded={shown} disabled={pending} onClick={() => {
        setSelected(new Set(offers.sessions?.map((row) => row.sessionId)));
        setShown(true);
      }}><ArrowCounterClockwise aria-hidden="true" />
      {`${offersList.length} ${offersList.length === 1 ? 'chat' : 'chats'} to resume`}
    </button>
    {shown && <ChatConfirmation title="Resume chats" action="Continue selected" pending={pending} disabled={selected.size === 0}
      close={() => setShown(false)} confirm={() => void act('continue')}>
      <div className="fm-live-restart-rows">
        {offersList.map((row) => <label key={row.sessionId}>
          <input type="checkbox" checked={selected.has(row.sessionId)} disabled={pending || row.retryable === false}
            onChange={(event) => {
              const checked = event.target.checked;
              setSelected((before) => {
                const after = new Set(before);
                if (checked) after.add(row.sessionId);
                else after.delete(row.sessionId);
                return after;
              });
            }} />
          <span>{row.latestPrompt || 'Interrupted chat'}</span>
        </label>)}
        <RequestButton disabled={pending} onClick={() => void act('dismiss')}>Dismiss all</RequestButton>
      </div>
    </ChatConfirmation>}
  </>;
}
