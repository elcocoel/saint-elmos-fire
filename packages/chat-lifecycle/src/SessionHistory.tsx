// Orca's Agent Session History pop up, where a chat that really ended opens (Orca 1.4.301:
// components/right-sidebar/ai-vault, opened by openAgentSessionHistoryModal from a bot's Chats tab; MIT, Copyright (c)
// 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md): "Indexed history", Workspace / Project / All, a search, "N sessions"
// newest first, grouped by where each ran ("bots/scout"), each row its title, its last message ("Agent: …"), its agent,
// its message count and age; a row unfolds to its last messages; ↑ ↓ select, ↵ opens.
// Changes: Fire's dialog (the lifecycle's sheet) and tokens; read from GET /api/history/sessions; Open brings the chat
// back as a tab (agentSession.reveal, as Fire's Reopen does); Orca's filters and sort menu are not offered yet.
'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, ArrowElbowDownLeft, CaretDown, CaretRight, MagnifyingGlass } from '@phosphor-icons/react';
import { agentName, relativeAge } from '@elmo/orca-client/orca-tree';
import { agentOf } from '@elmo/orca-client/offers';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';

export type HistorySession = Readonly<{
  sessionId: string;
  workspaceId: string;
  place: string;
  title: string;
  agent: string;
  messageCount: number | null;
  updatedAt: number;
  open: boolean;
  messages: readonly { role: 'user' | 'assistant'; text: string }[];
}>;

export type HistoryScope = 'workspace' | 'project' | 'all';

export async function readHistory(fetcher: typeof fetch = fetch): Promise<HistorySession[]> {
  const response = await fetcher('/api/history/sessions');
  const body = await response.json().catch(() => null) as { sessions?: HistorySession[]; error?: string } | null;
  if (!response.ok || !body?.sessions) throw new Error(body?.error ?? "Couldn't read the history.");
  return body.sessions;
}

/** The sessions a scope shows: the focused chat's workspace, its project (the place's first part), or all. */
export function historyInScope(sessions: readonly HistorySession[], focus: HistorySession | undefined, scope: HistoryScope,
  query: string): HistorySession[] {
  const words = query.trim().toLowerCase();
  const project = focus?.place.split('/')[0];
  return sessions.filter((row) => (scope === 'all' || !focus ? true
    : scope === 'workspace' ? row.workspaceId === focus.workspaceId : row.place.split('/')[0] === project)
    && (!words || `${row.title} ${row.messages.map((m) => m.text).join(' ')}`.toLowerCase().includes(words)));
}

/** A row's second line: its last message, as "Agent: …" or "You: …". */
export function lastLine(row: Pick<HistorySession, 'messages'>): string | null {
  const last = row.messages.at(-1);
  return last ? `${last.role === 'assistant' ? 'Agent' : 'You'}: ${last.text}` : null;
}

const SCOPES: readonly { id: HistoryScope; title: string }[] = [
  { id: 'workspace', title: 'Workspace' }, { id: 'project', title: 'Project' }, { id: 'all', title: 'All' },
];

export function SessionHistory({ focus, onOpen, now = Date.now(), load = readHistory }: {
  /** The chat it opened for: selected, and its workspace scopes the list. */
  focus: string;
  onOpen: (sessionId: string) => void;
  now?: number;
  load?: () => Promise<HistorySession[]>;
}) {
  const [sessions, setSessions] = useState<HistorySession[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [scope, setScope] = useState<HistoryScope>('workspace');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(focus);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set([focus]));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    load().then((rows) => { if (live) setSessions(rows); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [load]);
  const focused = sessions?.find((row) => row.sessionId === focus);
  const shown = useMemo(() => historyInScope(sessions ?? [], focused, scope, query), [sessions, focused, scope, query]);
  const groups = useMemo(() => {
    const by = new Map<string, HistorySession[]>();
    for (const row of shown) by.set(row.place, [...(by.get(row.place) ?? []), row]);
    return [...by];
  }, [shown]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-history-session="${CSS.escape(selected)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [selected, shown]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = shown.findIndex((row) => row.sessionId === selected);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = shown[Math.max(0, Math.min(shown.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (next) setSelected(next.sessionId);
    } else if (event.key === 'Enter' && at >= 0) {
      event.preventDefault();
      onOpen(shown[at]!.sessionId);
    }
  };
  const fold = (id: string) => setUnfolded((was) => {
    const next = new Set(was);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return (
    <div className="fm-history" onKeyDown={onKeyDown}>
      <p className="fm-history-sub">Indexed history</p>
      <div className="fm-history-scopes" role="tablist" aria-label="Scope">
        {SCOPES.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={scope === item.id} onClick={() => setScope(item.id)}>{item.title}</button>
        ))}
      </div>
      <label className="fm-history-search">
        <MagnifyingGlass aria-hidden="true" />
        <input type="search" value={query} placeholder="Search sessions" aria-label="Search sessions" autoFocus
          onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="fm-history-count">
        <span>{sessions ? `${shown.length} session${shown.length === 1 ? '' : 's'}` : failed ? "Couldn't read the history." : 'Loading…'}</span>
        <span>Last updated</span>
      </div>
      <div className="fm-history-list" ref={list} role="listbox" aria-label="Sessions">
        {groups.map(([place, rows]) => (
          <div key={place} className="fm-history-group">
            <div className="fm-history-group-head"><span>{place}</span><span className="fm-history-badge">{rows.length}</span></div>
            {rows.map((row) => {
              const open = unfolded.has(row.sessionId);
              const line = lastLine(row);
              return (
                <div key={row.sessionId} className="fm-history-row" role="option" aria-selected={row.sessionId === selected}
                  data-history-session={row.sessionId} onMouseEnter={() => setSelected(row.sessionId)}
                  onClick={() => onOpen(row.sessionId)}>
                  <div className="fm-history-row-top">
                    <b>{row.title}</b>
                    <button type="button" className="fm-history-fold" aria-expanded={open} aria-label={open ? `Fold ${row.title}` : `Unfold ${row.title}`}
                      onClick={(event) => { event.stopPropagation(); fold(row.sessionId); }}>
                      {open ? <CaretDown aria-hidden="true" /> : <CaretRight aria-hidden="true" />}
                    </button>
                  </div>
                  {line && !open ? <div className="fm-history-line">{line}</div> : null}
                  {open ? row.messages.map((message, index) => (
                    <div key={index} className="fm-history-line" data-full="">
                      <b>{message.role === 'assistant' ? 'Agent' : 'You'}:</b> {message.text}
                    </div>
                  )) : null}
                  <div className="fm-history-meta">
                    <span className="fm-glyph" aria-hidden="true"><AgentIcon agent={row.agent} /></span>
                    {agentName(agentOf(row.sessionId, row.agent))}
                    {row.messageCount !== null ? <span>{row.messageCount} msg{row.messageCount === 1 ? '' : 's'}</span> : null}
                    <span>· {relativeAge(row.updatedAt, now) || 'Just now'}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="fm-history-keys" data-key-hint="" aria-hidden="true">
        <kbd><ArrowUp /></kbd><kbd><ArrowDown /></kbd> Select <kbd><ArrowElbowDownLeft /></kbd> Open
      </div>
    </div>
  );
}
