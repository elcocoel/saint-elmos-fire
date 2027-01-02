// The person brings their sign-ins over from another browser of theirs, as in Orca (1.4.328, browser-pane/import) and in its
// words, on the card Fire's pages ask with (PageQuestion.tsx). Cookies alone: fire_engine/browser/bring_over.py.
//   - Nothing of another browser is looked at before this card is open, and the system asks for its key only after Import.
//   - The whole card is the person's: no agent opens it, reads it or presses in it.
import { useEffect, useRef, useState } from 'react';
import { Globe } from '@phosphor-icons/react';
import { RequestActions, RequestButton, RequestCard, RequestFact, RequestField, RequestNote, RequestOption } from '@elmo/transcript/orca/components/native-chat/prompts/RequestCard';
import '@elmo/transcript/orca/native-chat-notices.css';

type Source = { id: string; browser: string; profile: string };
type Site = { site: string; cookies: number };
type Brought = { cookies: number; note: string | null };
/** Rows past this need a search, as in Orca. */
const MOST_ROWS = 6; // of a list the search goes through: the card's buttons stay in reach

const cookies = (count: number) => `${count} ${count === 1 ? 'cookie' : 'cookies'}`;

async function ask<T>(path: string, body?: BodyInit): Promise<T> {
  const answer = await (await fetch(`/api/browser/import${path}`, { method: 'POST', body })).json() as T & { error?: string };
  if (answer.error) throw new Error(answer.error);
  return answer;
}
const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function BrowserImport({ chat, onClose }: { chat: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [sources, setSources] = useState<Source[] | null>(null);
  const [page, setPage] = useState<string | null>(null);
  const [from, setFrom] = useState<Source | null>(null);
  const [scope, setScope] = useState<'all' | 'page' | 'chosen'>('all');
  const [sites, setSites] = useState<Site[] | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Brought & { from?: string } | null>(null);

  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    ask<{ sources: Source[]; site: string | null }>(`/sources?chat=${encodeURIComponent(chat)}`).then((found) => {
      setSources(found.sources);
      setPage(found.site);
      setFrom(found.sources[0] ?? null);
    }, (failed) => { setSources([]); setError(why(failed)); });
  }, [chat]);
  const listing = scope === 'chosen' ? from?.id : undefined;
  useEffect(() => {
    if (!listing) return;
    let current = true;
    setSites(null);
    ask<{ sites: Site[] }>(`/sites?source=${encodeURIComponent(listing)}`).then((found) => {
      if (!current) return;
      setSites(found.sites);
      setChosen((before) => new Set(found.sites.map((row) => row.site).filter((site) => before.has(site))));
    }, (failed) => { if (current) { setSites([]); setError(why(failed)); } });
    return () => { current = false; };
  }, [listing]);

  const run = async (work: Promise<Brought>, name?: string) => {
    setBusy(true);
    setError(null);
    try { setDone({ ...await work, from: name }); } catch (failed) { setError(why(failed)); }
    setBusy(false);
  };
  const only = scope === 'all' ? undefined : scope === 'page' ? [page!] : [...chosen];
  const pick = (next: typeof scope) => () => {
    if (next === 'chosen' && scope !== 'chosen') setChosen(new Set(page ? [page] : []));
    setScope(next);
  };
  const needle = query.trim().toLowerCase();
  const fitting = sites?.filter((row) => row.site.includes(needle)) ?? [];
  const shown = fitting.filter((row, index) => index < MOST_ROWS || chosen.has(row.site));

  return (
    <div className="fm-browser-asks" data-surface-human-only="" onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
      event.stopPropagation();
      event.preventDefault();
      if (!busy) onClose();
    }}>
      <div ref={box} className="fm-browser-question" tabIndex={-1}>
        <RequestCard mark={<Globe />} title={done ? 'Import finished' : 'Import browsing data'} answers={<><RequestActions>
          {done ? <RequestButton primary onClick={onClose}>Done</RequestButton> : <>
            <RequestButton primary disabled={busy || !from || only?.length === 0}
              onClick={() => void run(ask('', JSON.stringify({ source: from!.id, sites: only })), from!.browser)}>{busy ? 'Importing…' : 'Import'}</RequestButton>
            <RequestButton disabled={busy} onClick={onClose}>Cancel</RequestButton>
            <RequestButton disabled={busy} onClick={() => file.current?.click()}>Cookie file…</RequestButton>
          </>}
        </RequestActions></>}>
          {done ? <>
            {done.from ? <RequestFact>{`Summary for ${done.from}`}</RequestFact> : null}
            <RequestFact>{`${cookies(done.cookies)} imported`}</RequestFact>
            {done.note ? <RequestNote>{done.note}</RequestNote> : null}
          </> : <>
            {!sources ? <RequestNote>Looking for installed browsers…</RequestNote>
              : !sources.length && !error ? <RequestNote>No supported browsers found on this device.</RequestNote> : null}
            {sources?.map((row) => <RequestOption key={row.id} label={row.browser} description={row.profile} picked={row === from} disabled={busy} onClick={() => setFrom(row)} />)}
            {from ? <>
              <RequestFact>Sites</RequestFact>
              <RequestOption label="All sites" picked={scope === 'all'} disabled={busy} onClick={pick('all')} />
              {page ? <RequestOption label={page} picked={scope === 'page'} disabled={busy} onClick={pick('page')} /> : null}
              <RequestOption label="Choose…" picked={scope === 'chosen'} disabled={busy} onClick={pick('chosen')} />
              {scope === 'chosen' ? <>
                <RequestFact>Sites that sign in through another site, like Google, need that site too.</RequestFact>
                <RequestField ask={`Search sites in ${from.browser}`} value={query} disabled={busy} onText={setQuery} />
                {!sites ? <RequestNote>Reading sites…</RequestNote>
                  : !shown.length && !error ? <RequestNote>{sites.length ? 'No matching sites' : `No sites with cookies in ${from.browser}`}</RequestNote> : null}
                {sites && shown.map((row) => <RequestOption key={row.site} label={row.site} description={cookies(row.cookies)} picked={chosen.has(row.site)} disabled={busy}
                  onClick={() => setChosen((before) => { const after = new Set(before); if (!after.delete(row.site)) after.add(row.site); return after; })} />)}
                {fitting.length > shown.length ? <RequestNote>{`Showing ${shown.length} of ${fitting.length} sites. Search to find more.`}</RequestNote> : null}
              </> : null}
            </> : null}
            {error ? <RequestNote alert>{error}</RequestNote> : null}
          </>}
        </RequestCard>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(event) => {
          const [picked] = event.currentTarget.files ?? [];
          if (picked) void run(ask('/file', picked));
          event.currentTarget.value = '';
        }} />
      </div>
    </div>
  );
}
