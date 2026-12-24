import {
  SettingsButton, SettingsCard, SettingsControls, SettingsLine, SettingsNote, SettingsOpen, SettingsPage, SettingsPicker, SettingsRow, SettingsSwitch,
} from '@elmo/ui/settings/parts';
import { SettingsRows } from '@elmo/ui/settings/described';
import { SearchField } from '@elmo/ui/SearchField';
// Orca Agent Session Search, ccd4592. MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';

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
    <SettingsCard><SettingsRows rows={[
      { kind: 'control', name: 'Search inside sessions', help: 'Fire makes a searchable copy of conversation text on this computer.',
        control: ({ helpId }) => <SettingsControls>
          <output role="status">{busy || label}</output>
          <SettingsSwitch label="Search inside sessions" describedBy={helpId} humanOnly checked={status?.enabled ?? false} disabled={!status || !!busy}
            onToggle={() => void change(status?.enabled ? 'disable' : 'enable')} />
        </SettingsControls> },
      status?.enabled && { kind: 'own', id: 'query', piece: <SettingsRow label="Find in sessions" stack onSubmit={search}><SettingsControls>
        <SearchField label="Search sessions" value={query} maxLength={512}
          change={value => { setQuery(value); setHits(undefined); }} disabled={!!busy} />
        <SettingsPicker label="Search scope" display={scope === 'all' ? 'All computers' : 'This computer'} editable={!busy}
          options={(['local', 'all'] as const).map(value => ({ label: value === 'all' ? 'All computers' : 'This computer',
            checked: scope === value, action: () => { setScope(value); setHits(undefined); },
          }))} />
        <SettingsButton type="submit" icon={<MagnifyingGlass aria-hidden />} disabled={!query.trim() || !!busy}>Search</SettingsButton>
      </SettingsControls></SettingsRow> },
      { kind: 'fold', name: 'Advanced', help: 'Clear the search copy.', rows: [
        { kind: 'action', name: 'Clear search data', help: 'Turns search off and removes Fire’s searchable copy.', verb: 'Clear',
          off: !status || !!busy || (!status.enabled && !status.indexedAt), run: event => setClearTrigger(event.currentTarget) },
      ] },
    ]} /></SettingsCard>
    {error && <SettingsNote tone="error">{error}</SettingsNote>}
    {hits && (hits.length ? <SettingsCard label="Session search results">
      {hits.map(hit => <SettingsRow key={JSON.stringify([hit.home, hit.host, hit.id])} label={hit.title} description={<>
        <SettingsLine>{homes.find(home => home.id === hit.home)?.name ?? hit.home}{hit.host !== 'local' ? ` · ${hit.host}` : ''}</SettingsLine>
        {hit.snippet && <SettingsLine>{hit.snippet}</SettingsLine>}
      </>}>{hit.chat ? <SettingsOpen label={hit.title} onOpen={() => { if (hit.chat) open(hit.chat, hit.closed); }} /> : null}</SettingsRow>)}
    </SettingsCard> : <SettingsNote live>No results</SettingsNote>)}

    {clearTrigger && <ActionConfirm
      pending={{ action: { label: 'Clear' }, trigger: clearTrigger, question: 'Clear search data on this computer?',
        preview: 'Turns off search and removes Fire’s searchable copy.' }}
      onClose={() => setClearTrigger(undefined)} onConfirm={() => void change('clear')} />}
  </SettingsPage>;
}
