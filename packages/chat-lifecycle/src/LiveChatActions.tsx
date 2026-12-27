// Tab menu actions adapted from Orca's SortableTabContextMenu and CrewRowMenu (ccd4592, MIT).
'use client';

import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowBendDownRight, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClockCounterClockwise, Copy, GitFork, PushPin as Pin, PushPinSlash as PinSlash, Timer, Warning, X } from '@phosphor-icons/react';
import { useDismiss } from '@elmo/ui/dismiss';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { MarkdownView, MarkdownViewHostContext } from '@/shared/transcript-widgets/MarkdownView';
import { WEB_PICTURE_HOST } from '@elmo/transcript/web-pictures';
import { OrcaAgentMessageCard } from '@elmo/transcript/orca/components/native-chat/OrcaAgentMessageCard';
import { agentMessageOfItem } from '@elmo/transcript/orca/shared/agent-message-presentation';
import { displayCrewReferenceText } from '@elmo/orca-client/crew-reference';
import { chatTitleText } from '@elmo/orca-client/chat-title';
import { agentOf } from '@elmo/orca-client/offers';
import { agentName } from '@elmo/orca-client/orca-tree';
import type { CrewRow } from '@elmo/orca-client/crew';
import type { LiveStatus } from '@elmo/orca-client/orca-live';
import {
  allowWorkerAutoClose, closedChatPreview, crewAddress, forkChat, openCrewParty, regenerateName, revealSavedLocation,
  setTabProps, splitChatTab, workerAutoClose, type ChatTabFacts, type ClosedChatPreview, type SplitDirection,
} from '@elmo/orca-client/live-chat-controls';
import type { ChatMenuEntry } from './ChatMenu';
import { SessionHistory } from './SessionHistory';
import type { ChatMenuOptions } from './lifecycle-context';

export type LiveTabControls = {
  tab: (id: string) => ChatTabFacts | undefined;
  status: (id: string) => LiveStatus | undefined;
  onSplit: (id: string, groupId: string, direction: SplitDirection) => void;
  mention: (rows: readonly CrewRow[]) => void;
  canMention: boolean;
};

export type TabPreferences = { order: 'mru' | 'strip'; confirmPinned: boolean; confirmActive: boolean };

const SavedFileViewer = lazy(() => import('@elmo/files/FileViewer').then((module) => ({ default: module.FileViewer })));

const PREFERENCES = 'fire.chat-tab-preferences';

function readPreferences(): TabPreferences {
  try {
    const stored = JSON.parse(localStorage.getItem(PREFERENCES) ?? '{}');
    return {
      order: stored?.order === 'strip' ? 'strip' : 'mru',
      confirmPinned: stored?.confirmPinned !== false,
      confirmActive: stored?.confirmActive !== false,
    };
  } catch {
    return { order: 'mru', confirmPinned: true, confirmActive: true };
  }
}

const colors = [
  ['None', null], ['Blue', '#3b82f6'], ['Purple', '#a855f7'], ['Pink', '#ec4899'], ['Red', '#ef4444'],
  ['Orange', '#f97316'], ['Yellow', '#eab308'], ['Green', '#22c55e'], ['Teal', '#14b8a6'], ['Gray', '#9ca3af'],
] as const;

const splits = [['right', ArrowRight], ['left', ArrowLeft], ['up', ArrowUp], ['down', ArrowDown]] as const;

/** `always`: shown without the live tabs too (the others are theirs, and go with them). */
type Sheet = { title: string; icon: ReactNode; render: (dismiss: () => void) => ReactNode; always?: boolean };
type Menu = { sessionId: string; options: ChatMenuOptions } | null;

export function useLiveChatActions({
  controls, menu, say, refreshTree, onOpened, reopen, closeOthers,
}: {
  controls?: LiveTabControls;
  menu: Menu;
  say: (text: string) => void;
  refreshTree: () => Promise<void>;
  onOpened: (id: string, groupId?: string | null) => void;
  reopen: (id: string) => void;
  closeOthers: (ids: readonly string[]) => Promise<void>;
}) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [prefs, setPrefs] = useState(readPreferences);
  const [keptWorker, setKeptWorker] = useState<string | null>(null);
  const inFlight = useRef(new Set<string>());
  const savePreferences = (next: TabPreferences) => {
    setPrefs(next);
    try { localStorage.setItem(PREFERENCES, JSON.stringify(next)); } catch { /* private storage */ }
  };

  const menuId = controls && menu ? menu.sessionId : null;
  useEffect(() => {
    if (!menuId) return;
    let current = true;
    setKeptWorker(null);
    void workerAutoClose(menuId).then(({ autoClose }) => {
      if (current && autoClose?.kept) setKeptWorker(menuId);
    }).catch(() => {});
    return () => { current = false; };
  }, [menuId]);

  const safely = async (operation: () => Promise<unknown>) => {
    try { await operation(); return true; }
    catch (error) { say(error instanceof Error ? error.message : "Orca couldn't complete that action."); return false; }
  };
  const refreshAfter = async (operation: Promise<unknown>) => {
    await operation;
    await refreshTree();
  };
  const copy = (value: string, message: string) => safely(async () => {
    await navigator.clipboard.writeText(value);
    say(message);
  });
  const openParty = (address: string) => safely(async () => {
    const { sessionId } = await openCrewParty(address);
    await refreshTree();
    onOpened(sessionId);
  });
  const fork = (id: string, groupId?: string) => {
    if (inFlight.current.has(id)) return Promise.resolve(false);
    return safely(async () => {
      inFlight.current.add(id);
      try {
        const { sessionId } = await forkChat(id);
        await refreshTree();
        onOpened(sessionId, groupId);
      } finally {
        inFlight.current.delete(id);
      }
    });
  };
  const preview = (id: string) => setSheet({
    title: 'Conversation Preview', icon: <ClockCounterClockwise aria-hidden />,
    render: (dismiss) => <ClosedPreview id={id} onReopen={() => { dismiss(); reopen(id); }} copy={copy} reveal={(kind) => safely(() => revealSavedLocation(id, kind))} />,
  });
  // A chat that really ended, from an Orca bot's Chats: Orca's Agent Session History, on that chat (SessionHistory.tsx).
  const history = (id: string) => setSheet({
    title: 'Agent Session History', icon: <ClockCounterClockwise aria-hidden />,
    render: (dismiss) => <SessionHistory focus={id} onOpen={(sessionId) => { dismiss(); reopen(sessionId); }} />,
  });
  // A question before an action, in the window's own dialog (Orca's confirmation dialog: an Orca bot's New Home Chat).
  const askConfirm = (title: string, text: string, label: string, onConfirm: () => void) => setSheet({
    title, icon: <Warning aria-hidden />, always: true,
    render: (dismiss) => <Confirmation text={text} label={label} tone="primary" onCancel={dismiss} onConfirm={() => { dismiss(); onConfirm(); }} />,
  });
  const askPinned = (onConfirm: () => void) => setSheet({
    title: 'Close pinned tab?', icon: <Pin aria-hidden />,
    render: (dismiss) => <Confirmation
      text="This tab is pinned. Are you sure you want to close it?"
      label="Close Tab"
      onCancel={dismiss}
      onConfirm={() => { dismiss(); onConfirm(); }}
    />,
  });

  const closeSplitPane = (ids: readonly string[]) => setSheet({
    title: 'Close split pane?', icon: <X aria-hidden />,
    render: (dismiss) => <Confirmation text="The selected tabs will close. Pinned tabs will stay open. Active agents in the selected tabs will stop."
      label="Close tabs" onCancel={dismiss} onConfirm={() => {
        dismiss();
        void safely(() => closeOthers(ids));
      }} />,
  });

  function entries(id: string, options: ChatMenuOptions): ChatMenuEntry[] {
    const facts = controls?.tab(id);
    if (!facts) return [];
    const status = controls?.status(id);
    const others = options.otherTabs?.filter((other) => {
      const tab = controls?.tab(other);
      return tab && !tab.pinned;
    }) ?? [];
    const rows: ChatMenuEntry[] = [
      'separator',
      { key: 'fork', label: 'Fork from latest response', icon: <GitFork />, onSelect: () => { void fork(id, options.groupId); } },
      { key: 'regenerate-name', label: 'Regenerate name', icon: <ClockCounterClockwise />, onSelect: () => { void safely(() => refreshAfter(regenerateName(id))); } },
      { key: 'pin', label: facts.pinned ? 'Unpin Tab' : 'Pin Tab', icon: facts.pinned ? <PinSlash /> : <Pin />,
        onSelect: () => { void safely(() => refreshAfter(setTabProps(id, { pinned: !facts.pinned }))); } },

    ];
    if (status?.namingError) rows.push({
      key: 'naming-error', label: 'View naming error', icon: <Warning />,
      onSelect: () => setSheet({
        title: 'Chat auto-name failed', icon: <Warning aria-hidden />,
        render: (dismiss) => <>
          <p>{status.namingError?.message}</p>
          <div className="fm-live-chat-buttons">
            <button type="button" className="fm-overlay-control" onClick={() => { void copy(status.namingError!.message, 'Copied error.'); }}>Copy error</button>
            <button type="button" className="fm-overlay-control" onClick={() => {
              dismiss();
              void safely(() => refreshAfter(regenerateName(id)));
            }}>Regenerate name</button>
          </div>
        </>,
      }),
    });
    if (others.length) rows.push({
      key: 'close-others', label: 'Close Others', icon: <X />, onSelect: () => setSheet({
        title: 'Close other tabs?', icon: <X aria-hidden />,
        render: (dismiss) => <Confirmation text="The selected tabs will be closed. Pinned tabs will stay open. Active agents in the selected tabs will stop."
          label="Close tabs" onCancel={dismiss} onConfirm={() => { dismiss(); void safely(() => closeOthers(others)); }} />,
      }),
    });
    if (options.groupId && options.otherTabs?.length) rows.push({
      key: 'move-tab-to-split', label: 'Move Tab to Split', icon: <ArrowBendDownRight />,
      onSelect: () => setSheet({
        title: 'Move Tab to Split', icon: <ArrowBendDownRight aria-hidden />,
        render: (dismiss) => <div className="fm-live-tab-colors">{splits.map(([direction, Icon]) =>
          <button key={direction} type="button" className="fm-overlay-control" onClick={() => {
            dismiss();
            void safely(async () => {
              await splitChatTab(id, direction);
              controls?.onSplit(id, options.groupId!, direction);
            });
          }}><Icon aria-hidden /> {direction[0].toUpperCase()}{direction.slice(1)}</button>)}</div>,
      }),
    });
    if (keptWorker === id) rows.push({
      key: 'allow-auto-close', label: 'Allow Auto-Close', icon: <Timer />,
      onSelect: () => { void safely(() => refreshAfter(allowWorkerAutoClose(id))); },
    });
    rows.push(
      'separator',
      { key: 'copy-orca-session', label: 'Copy Orca Session ID', icon: <Copy />, onSelect: () => { void copy(id, 'Copied Orca session ID.'); } },
      { key: 'copy-tab-id', label: 'Copy Tab ID', icon: <Copy />, onSelect: () => { void copy(facts.id, 'Copied tab ID.'); } },
    );
    if (status?.providerSession?.id) {
      const providerId = status.providerSession.id;
      rows.push({ key: 'copy-provider-session', label: 'Copy Provider Session ID', icon: <Copy />,
        onSelect: () => { void copy(providerId, 'Copied provider session ID.'); } });
    }
    if (options.crewParty?.sendAddress) {
      const party = options.crewParty;
      const address = options.crewParty.sendAddress;
      rows.push(
        'separator',
        ...(controls?.canMention ? [{
          key: 'mention-crew', label: 'Mention in message', icon: <ArrowBendDownRight />,
          onSelect: () => queueMicrotask(() => controls.mention([party])),
        }] : []),
        { key: 'open-crew-chat', label: 'Open its chat', icon: <ArrowBendDownRight />, onSelect: () => { void openParty(address); } },
        { key: 'copy-crew-address', label: 'Copy address', icon: <Copy />, onSelect: () => {
          void safely(async () => {
            const { orcaSessionId } = await crewAddress(id);
            await copy(orcaSessionId, 'Copied Crew address.');
          });
        } },
      );
    }
    const mentionable = options.crewMembers?.filter((row) => row.sendAddress && row.task &&
      !['completed', 'failed'].includes(row.task.state) &&
      (row.task.state === 'dispatched' || ['working', 'waiting', 'blocked'].includes(row.status))) ?? [];
    if (controls?.canMention && mentionable.length) rows.push({
      key: 'mention-crew-all', label: 'Mention all', icon: <ArrowBendDownRight />,
      onSelect: () => queueMicrotask(() => controls.mention(mentionable)),
    });
    if (options.splitPane) rows.push({
      key: 'close-split', label: 'Close split pane', icon: <X />,
      onSelect: () => closeSplitPane([id, ...(options.otherTabs ?? [])]),
    });
    rows.push({
      key: 'tab-color', palette: colors, color: facts.color,
      onSelect: (color) => { void safely(() => refreshAfter(setTabProps(id, { color }))); },
    });
    return rows;
  }

  return {
    prefs, savePreferences, entries, openParty, preview, history, askPinned, askConfirm, fork, closeSplitPane,
    dialog: sheet && (controls || sheet.always) ? <ActionDialog sheet={sheet} onClose={() => setSheet(null)} /> : null,
  };
}

function ActionDialog({ sheet, onClose }: { sheet: Sheet; onClose: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const id = useId();
  useDismiss(true, onClose, [ref]);
  useEffect(() => { ref.current?.focus(); }, []);
  return createPortal(
    <div className="fm-backdrop">
      <section ref={ref} tabIndex={-1} className="fm-live-chat-dialog fm-window" role="dialog" aria-modal="true" aria-labelledby={id}>
        <SurfaceHead id={id} icon={sheet.icon} title={sheet.title} onClose={onClose} />
        <div className="fm-live-chat-body">{sheet.render(onClose)}</div>
      </section>
    </div>,
    document.body,
  );
}

function Confirmation({ text, label, onCancel, onConfirm, tone = 'danger' }: {
  text: string; label: string; onCancel: () => void; onConfirm: () => void; tone?: 'danger' | 'primary';
}) {
  return <>
    <p>{text}</p>
    <div className="fm-live-chat-buttons">
      <button type="button" className="fm-overlay-control" onClick={onCancel}>Cancel</button>
      <button type="button" className={`fm-overlay-control fm-overlay-control--${tone}`} data-surface-human-only="" onClick={onConfirm}>{label}</button>
    </div>
  </>;
}

function ClosedPreview({ id, onReopen, copy, reveal }: {
  id: string;
  onReopen: () => void;
  copy: (value: string, message: string) => void;
  reveal: (kind: 'log' | 'workspace' | 'artifacts') => void;
}) {
  const [data, setData] = useState<ClosedChatPreview>();
  const [error, setError] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void closedChatPreview(id).then((preview) => { if (current) setData(preview); },
      () => { if (current) setError(true); });
    return () => { current = false; };
  }, [id]);
  if (error) return <p>Couldn't load this conversation.</p>;
  if (!data) return <p role="status">Loading conversation…</p>;
  if (file) return <>
    <div className="fm-live-chat-buttons">
      <button type="button" className="fm-overlay-control" onClick={() => setFile(null)}>Back to Conversation</button>
    </div>
    <div className="fm-live-preview-file">
      <Suspense fallback={<p role="status">Loading file…</p>}>
        <SavedFileViewer sessionId={id} path={file} onOpenFile={setFile} />
      </Suspense>
    </div>
  </>;
  const metadata = [
    ['Agent', data.agent && agentName(agentOf(id, data.agent))], ['Model', data.model], ['Branch', data.branch],
    ['Created', dateLabel(data.createdAt)], ['Last active', dateLabel(data.updatedAt)],
    ['Tokens', data.totalTokens ? data.totalTokens.toLocaleString() : null],
  ];
  const copies = [
    ['Copy First Prompt', data.firstPrompt && displayCrewReferenceText(data.firstPrompt)],
    ['Copy Latest Prompt', data.recentPrompt && displayCrewReferenceText(data.recentPrompt)],
    ['Copy Session ID', data.providerSessionId], ['Copy Resume Command', data.resumeCommand],
    ['Copy Log Path', data.logPath], ['Copy Working Directory', data.cwd],
  ];
  const subagentNames = new Map(data.subagents?.map((row) => [row.id, row.name]));
  const messages = data.items.flatMap((item) => {
    const message = agentMessageOfItem(item, undefined, { includeOrchestrationPayload: false });
    if (message) return [<OrcaAgentMessageCard key={item.itemId} message={message}
      renderBody={(text) => <MarkdownView>{text}</MarkdownView>} />];
    if (item.kind !== 'message' || !item.text || (item.role !== 'user' && item.role !== 'assistant')) return [];
    return [<section key={item.itemId}>
      <strong>{item.role === 'user' ? 'You' : subagentNames.get(item.orca?.agentId ?? '') ?? agentName(agentOf(id, data.agent ?? ''))}</strong>
      <MarkdownView>{item.role === 'user' ? displayCrewReferenceText(item.text) : item.text}</MarkdownView>
    </section>];
  });
  return <>
    {data.title ? <h3>{chatTitleText(data.title)}</h3> : null}
    <dl className="fm-live-chat-facts">{metadata.filter(([, value]) => value).map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <div className="fm-live-preview-messages">{messages.length ? <MarkdownViewHostContext.Provider value={WEB_PICTURE_HOST}>{messages}</MarkdownViewHostContext.Provider> : <p>This conversation has no saved messages.</p>}</div>
    <div className="fm-live-chat-buttons">
      {copies.flatMap(([label, value]) => value
        ? [<button key={label} type="button" className="fm-overlay-control" onClick={() => copy(value, 'Copied.')}>{label}</button>]
        : [])}
      {data.localFiles && data.logPath ? <button type="button" className="fm-overlay-control" onClick={() => setFile(data.logPath)}>Open Log</button> : null}
      {data.localFiles && data.logPath ? <button type="button" className="fm-overlay-control" onClick={() => reveal('log')}>Reveal Log</button> : null}
      {data.localFiles && data.cwd ? <button type="button" className="fm-overlay-control" onClick={() => reveal('workspace')}>Reveal Working Directory</button> : null}
      {data.localFiles && data.artifactPath ? <button type="button" className="fm-overlay-control" onClick={() => reveal('artifacts')}>Reveal Artifacts Folder</button> : null}
      {data.localFiles && data.artifactPath ? <button type="button" className="fm-overlay-control" onClick={() => setFile(data.artifactPath)}>Open Artifact</button> : null}
      <button type="button" className="fm-overlay-control" onClick={onReopen}>Reopen Chat</button>
    </div>
  </>;
}

function dateLabel(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
}
