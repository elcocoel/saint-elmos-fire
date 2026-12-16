import { SettingsFoldLabel, SettingsPage, SettingsRow } from '@elmo/ui/SettingsPage';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import { SearchField } from '@elmo/ui/SearchField';
// Orca Agent Session Search, ccd4592. MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import '@elmo/side-pane/settings-form.css';

const route = '/api/settings/session-search';
type Status = { enabled: boolean; revision: number; sessions: number; indexedAt: number | null };
type Hit = { id: string; home: string; host: string; title: string; snippet: string; chat: string | null; closed?: boolean };
type Change = 'enable' | 'disable' | 'clear';

async function request<T>(suffix = '', options?: RequestInit): Promise<T> {
  const response = await fetch(route + suffix, options);
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(typeof value?.detail === 'string' ? value.detail : 'Session search unavailable');
  return value;
}

function post(body: object): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

export default function SessionSearch({ navigation, close, homes }: {
  navigation: ReactNode; close: () => void; homes: readonly { id: string; name: string }[];
}) {
  const [status, setStatus] = useState<Status>();
  const [clearTrigger, setClearTrigger] = useState<HTMLButtonElement>();
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'local' | 'all'>('local');
  const [hits, setHits] = useState<Hit[]>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const openChat = useSplitStore(store => store.openChat);
  const lifecycle = useChatLifecycle();

  useEffect(() => {
    const controller = new AbortController();
    void request<Status>('', { signal: controller.signal }).then(setStatus).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message);
    });
    return () => controller.abort();
  }, []);

  async function run(activity: string, work: () => Promise<void>) {
    setBusy(activity);
    setError('');
    try { await work(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Session search unavailable'); }
    finally { setBusy(''); }
  }

  async function change(action: Change) {
    if (!status) return;
    setClearTrigger(undefined);
    setHits(undefined);
    await run(action === 'enable' ? 'Indexing…' : 'Saving…', async () => {
      try {
        const saved = await request<Status>('', post({ action, revision: status.revision }));
        setStatus(saved);
        if (saved.enabled && !saved.indexedAt) setStatus(await request<Status>('/refresh', post({})));
      } catch (reason) {
        setStatus(await request<Status>().catch(() => status));
        throw reason;
      }
    });
  }

  function search(event: FormEvent) {
    event.preventDefault();
    if (!status?.enabled || !query.trim() || busy) return;
    void run('Searching…', async () => {
      setHits(undefined);
      const result = await request<{ hits: Hit[]; index: Status }>('/query', post({ query: query.trim(), scope }));
      setHits(result.hits);
      setStatus(result.index);
    });
  }

  const label = !status ? 'Checking…' : status.enabled ? `${status.sessions} indexed` : 'Off';
  function open(chat: string, closed?: boolean) {
    close();
    if (closed) lifecycle?.previewClosed?.(chat);
    else openChat(chat);
  }
  return <SettingsPage title="Session search" navigation={navigation} titleId="fm-session-search-heading">
        <div className="fm-settings-page-card fm-settings-section-card">
          <div className="fm-setting-row fr-row">
            <div className="fr-row-text"><span className="fr-row-name">Search inside sessions</span>
              <span className="fr-row-detail" id="fm-session-search-copy">Fire makes a searchable copy of conversation text on this computer.</span></div>
            <span className="fm-session-state">
              <output role="status">{busy || label}</output>
              <button type="button" role="switch" className="fm-view-switch" aria-label="Search inside sessions"
                aria-describedby="fm-session-search-copy"
                aria-checked={status?.enabled ?? false} disabled={!status || !!busy} data-surface-human-only=""
                onClick={() => void change(status?.enabled ? 'disable' : 'enable')}><span aria-hidden /></button>
            </span>
          </div>
          {status?.enabled && <form className="fm-setting-row fm-session-query fr-row" onSubmit={search}>
            <SearchField label="Search sessions" value={query} maxLength={512}
              change={value => { setQuery(value); setHits(undefined); }} disabled={!!busy} />
            <SettingsPicker label="Search scope" display={scope === 'all' ? 'All computers' : 'This computer'} editable={!busy}
              options={(['local', 'all'] as const).map(value => ({ label: value === 'all' ? 'All computers' : 'This computer',
                checked: scope === value, action: () => { setScope(value); setHits(undefined); },
              }))} />
            <button type="submit" className="fm-overlay-control" disabled={!query.trim() || !!busy}><MagnifyingGlass aria-hidden />Search</button>
          </form>}
          <details className="fm-session-advanced">
            <DisclosureSummary><SettingsFoldLabel label="Advanced" description="Clear the search copy." /></DisclosureSummary>
            <SettingsRow label="Clear search data" description="Turns search off and removes Fire’s searchable copy.">
              <button type="button" className="fm-overlay-control" disabled={!status || !!busy || (!status.enabled && !status.indexedAt)}
                onClick={event => setClearTrigger(event.currentTarget)}>Clear</button>
            </SettingsRow>
          </details>
        </div>
        {error && <p role="alert">{error}</p>}
        {hits && (hits.length ? <ul className="fm-settings-page-card fm-session-hits" aria-label="Session search results">
          {hits.map(hit => <li className="fm-setting-row fr-row fr-row--stack" key={JSON.stringify([hit.home, hit.host, hit.id])}>
            {hit.chat ? <button type="button" className="fm-overlay-control" onClick={() => { if (hit.chat) open(hit.chat, hit.closed); }}>{hit.title}</button>
              : <strong>{hit.title}</strong>}
            <small>{homes.find(home => home.id === hit.home)?.name ?? hit.home}{hit.host !== 'local' ? ` · ${hit.host}` : ''}</small>
            {hit.snippet && <p>{hit.snippet}</p>}
          </li>)}
        </ul> : <p role="status">No results</p>)}

    {clearTrigger && <ActionConfirm
      pending={{ action: { label: 'Clear' }, trigger: clearTrigger, question: 'Clear search data on this computer?',
        preview: 'Turns off search and removes Fire’s searchable copy.' }}
      onClose={() => setClearTrigger(undefined)} onConfirm={() => void change('clear')} />}
  </SettingsPage>;
}
