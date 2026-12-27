'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowClockwise, ArrowUp, CaretDown, ChatText, MagnifyingGlass } from '@phosphor-icons/react';
import { OrcaTranscriptPane } from '@elmo/transcript/OrcaConversationTranscript';
import { orcaTranscript } from '@elmo/transcript/orca-transcript';
import { chatTitleText } from '@elmo/orca-client/chat-title';
import { pressedByFinger } from '@elmo/ui/finger-focus';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import type { HomeSectionViewProps } from './HomeSections';
import { PanelHead } from './PanelHead';
import { ViewTextArea } from './ViewTextArea';
import { mergeThreadItems, runThreadCommand, threadChatAction, threadCommand, type ThreadCommand, type ThreadDescription,
  type ThreadGroup, type ThreadInbox, type ThreadPage, type ThreadSummary } from './thread';
import { commandCatalogue } from './command-catalogue';
import { refusal } from './view-command';
import './thread.css';

const PAGE_SIZE = 24;
const REFRESH_INTERVAL = 3_000;
const timeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const recencyFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'narrow' });

function ThreadTime({ value, relative }: { value?: number | null; relative?: boolean }) {
  if (value == null || !Number.isFinite(value)) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const title = timeFormat.format(date);
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60_000));
  const label = minutes < 1 ? 'now' : minutes < 60 ? recencyFormat.format(-minutes, 'minute')
    : minutes < 1440 ? recencyFormat.format(-Math.floor(minutes / 60), 'hour')
    : recencyFormat.format(-Math.floor(minutes / 1440), 'day');
  return <time dateTime={date.toISOString()} title={title}>{relative ? label : title}</time>;
}

function useThreadCatalogue(home: string) {
  const [catalogue, setCatalogue] = useState<ThreadCommand[]>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    void commandCatalogue({ id: home }, { refresh: retry > 0 }).then(commands => { if (current) setCatalogue(commands); },
      () => { if (current) setCatalogue([]); });
    return () => { current = false; };
  }, [home, retry]);
  return { catalogue, reload: () => setRetry(value => value + 1) };
}

function ThreadComposer({ spec, send, disabled }: {
  spec: NonNullable<ThreadDescription['composer']>; send: (text: string) => Promise<unknown>; disabled: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const inFlight = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || inFlight.current || !draft.trim()) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(undefined);
    if (pressedByFinger()) field.current?.focus(); // the press took the cursor: iOS keeps its keyboard only if it is back within the touch
    try {
      await send(draft.trim());
      setDraft(current => current === draft ? '' : current);
    } catch (refused) {
      setFailed(refusal(refused, spec.failed));
    } finally {
      inFlight.current = false;
      setBusy(false);
      field.current?.focus();
    }
  }
  return <form className="fm-thread-composer" onSubmit={event => void submit(event)}>
    <div>
      <ViewTextArea aria-label={spec.placeholder} placeholder={spec.placeholder} ref={field} rows={1} value={draft}
        onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      <button type="submit" aria-label={spec.send} title={spec.send} disabled={disabled || busy || !draft.trim()}>
        <ArrowUp aria-hidden />
      </button>
    </div>
    {failed && <span role="alert">{failed}</span>}
  </form>;
}

function ThreadStream({ home, thread, description, history, composer }: {
  home: HomeSectionViewProps['home']; thread: string; description: ThreadDescription;
  history: ThreadCommand; composer?: ThreadCommand;
}) {
  const { states } = description;
  const [page, setPage] = useState<ThreadPage>();
  const [disconnected, setDisconnected] = useState(false);
  const [older, setOlder] = useState<'loading' | { failed: string }>();
  const [retry, setRetry] = useState(0);
  const lifetime = useRef<AbortController>();
  const earlier = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    lifetime.current = abort;
    return () => abort.abort();
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await runThreadCommand<ThreadPage>(home.id, history, thread, { limit: PAGE_SIZE }, abort.signal);
        if (abort.signal.aborted) return;
        setDisconnected(false);
        setPage(previous => !previous || !next.items.length ? next : {
          ...previous, items: mergeThreadItems(previous.items, next.items),
        });
      } catch {
        if (!abort.signal.aborted) setDisconnected(true);
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(() => void load(), REFRESH_INTERVAL);
      }
    };
    void load();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [home.id, history, thread, retry]);

  async function loadEarlier() {
    const before = page?.oldestSequence;
    if (before == null || earlier.current || disconnected) return;
    earlier.current = true;
    setOlder('loading');
    const signal = lifetime.current?.signal;
    try {
      const next = await runThreadCommand<ThreadPage>(home.id, history, thread, { before, limit: PAGE_SIZE }, signal);
      if (signal?.aborted) return;
      if (next.hasOlder && (next.oldestSequence === null || next.oldestSequence >= before)) throw new Error();
      setPage(current => ({ ...next, items: mergeThreadItems(next.items, current?.items ?? []) }));
      setOlder(undefined);
    } catch (refused) {
      if (!signal?.aborted) setOlder({ failed: refusal(refused, states.earlierFailed) });
    } finally {
      earlier.current = false;
    }
  }

  const labelFor = () => home.name;
  const items = page?.items ?? [];
  const rows = useMemo(() => orcaTranscript(items, home.id, { working: false, seenAt: new Map() }), [items, home.id]);
  return <>
    {disconnected && <div className="fm-thread-notice" role="status">{states.disconnected}
      <button type="button" onClick={() => setRetry(value => value + 1)}>{states.retry}</button>
    </div>}
    {typeof older === 'object' && <div className="fm-thread-notice" role="status">{older.failed}
      <button type="button" onClick={() => void loadEarlier()}>{states.retry}</button>
    </div>}
    <OrcaTranscriptPane turns={rows} items={items} labelFor={labelFor} runtimeBySpeaker={{}}
      notices={[]} progress={null} missions={[]} conversationKey={thread}
      loadEarlier={page?.hasOlder && !disconnected && typeof older !== 'object'
        ? { load: () => void loadEarlier(), loading: older === 'loading' } : null}
      emptyState={page || !disconnected ? <ThreadEmpty>{page ? states.empty : states.loading}</ThreadEmpty> : null} />
    {description.composer && composer && page && <ThreadComposer spec={description.composer} disabled={disconnected} send={async text => {
      await runThreadCommand(home.id, composer, thread, { text });
      setRetry(value => value + 1);
    }} />}
  </>;
}

function ThreadEmpty({ children }: { children: ReactNode }) {
  return <div className="fm-thread-empty" role="status"><ChatText aria-hidden />{children}</div>;
}

function ThreadInboxView({ props, description, binding, catalogue, reloadCatalogue, reopen, showStream }: {
  props: HomeSectionViewProps; description: ThreadDescription; binding?: ThreadCommand; catalogue?: ThreadCommand[];
  reloadCatalogue: () => void; reopen?: ThreadCommand; showStream: (thread: string) => ReactNode;
}) {
  const inbox = description.inbox!;
  const { home, centerDetail, onOpenChat, chatId, homeChats, refreshSectionTree } = props;
  const [snapshot, setSnapshot] = useState<ThreadInbox>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [pick, setPick] = useState<string>();
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState<string>();
  const openingChat = useRef<AbortController>();
  useEffect(() => () => openingChat.current?.abort(), []);
  const [group, setGroup] = useState<ThreadGroup>(inbox.groups[0].id);
  const [anchor, setAnchor] = useState<HTMLButtonElement>();
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!binding) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await runThreadCommand<ThreadInbox>(home.id, binding, undefined, {}, abort.signal);
        if (!abort.signal.aborted) { setSnapshot(next); setFailed(false); }
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(() => void load(), REFRESH_INTERVAL);
      }
    };
    void load();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [home.id, binding, retry]);

  const selected = snapshot?.threads.find(thread => thread.id === pick);
  const state = (thread: ThreadSummary) => inbox.statuses[thread.state ?? ''] ?? '';
  const agent = (thread: ThreadSummary) => inbox.agents[thread.agent ?? ''] ?? '';
  const groups = new Map<string, ThreadSummary[]>();
  for (const thread of snapshot?.threads ?? []) {
    const parts = [thread.title, thread.preview, thread.project, thread.workspace, agent(thread), state(thread)];
    if (query.trim() && !parts.some(part => part?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))) continue;
    const label = group === 'none' ? '' : group === 'state' ? state(thread) : group === 'agent' ? agent(thread) : thread[group] ?? '';
    const members = groups.get(label);
    if (members) members.push(thread); else groups.set(label, [thread]);
  }
  const rank = (entry: [string, ThreadSummary[]]) => {
    const index = inbox.statusOrder?.indexOf(entry[1][0].state ?? '') ?? -1;
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  const entries = [...groups.entries()];
  if (group === 'state') entries.sort((a, b) => rank(a) - rank(b));
  const disconnected = failed || (!!catalogue && !binding);
  const empty = !snapshot ? description.states.loading : snapshot.threads.length ? description.states.noResults : description.states.inboxEmpty;
  const detail = selected?.thread && description.history ? <section className="fm-thread-detail" aria-label={description.title}>
    <SurfaceHead title={chatTitleText(selected.title) || description.title} icon={<ChatText aria-hidden />} />
    {showStream(selected.thread)}
  </section> : null;

  async function selectThread(thread: ThreadSummary) {
    const chat = thread.chat;
    const action = threadChatAction(chat, homeChats, !!reopen);
    setOpenFailed(undefined);
    if (!chat || !action) {
      if (thread.thread && description.history) setPick(thread.id);
      return;
    }
    if (openingChat.current) return;
    if (action === 'select') {
      setPick(undefined);
      onOpenChat(chat);
      return;
    }
    if (!reopen) return;
    const request = new AbortController();
    openingChat.current = request;
    setOpening(true);
    try {
      await runThreadCommand(home.id, reopen, chat, {}, request.signal);
      await refreshSectionTree?.();
      if (!request.signal.aborted) {
        setPick(undefined);
        onOpenChat(chat);
      }
    } catch (refused) {
      if (!request.signal.aborted) setOpenFailed(refusal(refused, description.states.openFailed ?? description.states.disconnected));
    } finally {
      openingChat.current = undefined;
      if (!request.signal.aborted) setOpening(false);
    }
  }

  return <div className="fm-thread-inbox">
    <SurfaceHead title={description.title} icon={<ChatText aria-hidden />}>
      <button className="fm-ws-action" type="button" aria-label={description.states.retry} title={description.states.retry}
        onClick={() => binding ? setRetry(value => value + 1) : reloadCatalogue()}><ArrowClockwise aria-hidden /></button>
    </SurfaceHead>
    <div className="fm-thread-filters">
      <label><MagnifyingGlass aria-hidden /><input aria-label={inbox.search} placeholder={inbox.search} value={query}
        onChange={event => setQuery(event.target.value)} /></label>
      {inbox.groups.length > 1 && <div className="fm-thread-picker">
        <button type="button" className="fm-picker-trigger" aria-label={inbox.groupBy} aria-haspopup="menu"
          aria-expanded={!!anchor} onClick={event => setAnchor(anchor ? undefined : event.currentTarget)}>
          {inbox.groups.find(choice => choice.id === group)?.label}<CaretDown aria-hidden />
        </button>
        {anchor && <PopupMenu anchor={anchor} singleChoice label={inbox.groupBy} close={() => setAnchor(undefined)}
          items={inbox.groups.map(choice => ({ label: choice.label, checked: choice.id === group,
            action: () => { setGroup(choice.id); anchor.focus(); } }))} />}
      </div>}
    </div>
    {disconnected && <p className="fm-thread-note" role="status">{description.states.disconnected}</p>}
    {openFailed && <p className="fm-thread-note" role="alert">{openFailed}</p>}
    {snapshot?.truncated && <p className="fm-thread-note" role="status">{description.states.truncated}</p>}
    {!disconnected && !groups.size && <p className="fm-thread-note" role="status">{empty}</p>}
    <div className="fm-thread-inbox-list">
      {entries.map(([label, threads]) => <section key={label}>
        {label && <h3><span>{label}</span><span>{threads.length}</span></h3>}
        <ul>{threads.map(thread => {
          const available = !!threadChatAction(thread.chat, homeChats, !!reopen) || !!(thread.thread && description.history);
          return <li key={thread.id}><button type="button" aria-pressed={thread.chat ? thread.chat === chatId : thread.id === pick}
            disabled={opening || !available} title={!available ? description.states.unavailableThread : undefined}
            onClick={() => void selectThread(thread)}>
            <span className="fm-thread-status" data-state={thread.state} aria-label={state(thread)} title={state(thread)} />
            <span><strong>{chatTitleText(thread.title) || 'Agent'}</strong>
              {thread.preview && <span className="fm-thread-inbox-preview">{thread.preview}</span>}
              <small>{[agent(thread), thread.project, thread.workspace].filter(Boolean).join(' · ')}</small></span>
            <ThreadTime value={thread.updatedAt} relative />
          </button></li>;
        })}</ul>
      </section>)}
    </div>
    {centerDetail ? createPortal(detail, centerDetail) : detail}
  </div>;
}

export function ThreadView(props: HomeSectionViewProps & { description: ThreadDescription }) {
  const { home, homeChats, chatId, description } = props;
  const { catalogue, reload } = useThreadCatalogue(home.id);
  const resolved = catalogue ?? [];
  const history = threadCommand(resolved, description.families, description.history, 'chat', 'read');
  const composer = threadCommand(resolved, description.families, description.composer?.command, 'chat', 'write');
  const states = description.states;
  const showStream = (thread: string) => history
    ? <ThreadStream key={thread} home={home} thread={thread} history={history} composer={composer} description={description} />
    : <ThreadEmpty>{catalogue ? states.disconnected : states.loading}
      {catalogue && <button type="button" onClick={reload}>{states.retry}</button>}
    </ThreadEmpty>;
  if (description.inbox) {
    const inbox = threadCommand(resolved, description.families, description.inbox.command, 'none', 'read');
    const reopen = threadCommand(resolved, description.families, description.inbox.reopen, 'chat', 'write');
    return <ThreadInboxView props={props} description={description} binding={inbox} catalogue={catalogue}
      reloadCatalogue={reload} reopen={reopen} showStream={showStream} />;
  }
  const sessions = homeChats?.filter(chat => chat.selectable) ?? [];
  return <div className="fm-thread-inbox">
    <PanelHead home={home} title={description.title} />
    {sessions.length ? <div className="fm-thread-inbox-list"><ul>
      {sessions.map(chat => <li key={chat.sessionId}><button type="button" aria-pressed={chat.sessionId === chatId}
        onClick={() => props.onOpenChat(chat.sessionId)}>
        <ChatText aria-hidden /><span><strong>{chatTitleText(chat.title)}</strong></span>
      </button></li>)}
    </ul></div> : <p className="fm-thread-note" role="status">{states.select}</p>}
  </div>;
}
