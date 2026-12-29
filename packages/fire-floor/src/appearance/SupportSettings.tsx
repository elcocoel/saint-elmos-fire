import { useEffect, useState } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { openSetup } from '@elmo/first-run/setup-store';
import {
  SettingsButton, SettingsCode, SettingsControls, SettingsDialog, SettingsField, SettingsFold, SettingsFormField, SettingsLinkButton,
  SettingsNote, SettingsPage, SettingsTextArea,
} from '@elmo/ui/settings/parts';
import { SettingsRows } from '@elmo/ui/settings/described';
import { changelog } from './release';
import { closeReport, factsText, HAPPENED_MAX, openReport, useReport, writeReport, type Draft, type Facts } from './report';

type Opened = { id: string; destination?: string | null; facts: Facts };

async function request<T>(path: string, data: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/help/report' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Didn’t load');
  return result;
}
const why = (error: unknown) => error instanceof Error ? error.message : 'Didn’t load';

function download(contents: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'fire-report.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** The report, over whatever is on screen. */
export function Report() {
  const draft = useReport();
  return draft ? <ReportDialog draft={draft} /> : null;
}

function ReportDialog({ draft }: { draft: Draft }) {
  const [opened, setOpened] = useState<Opened>();
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const load = async (signal?: AbortSignal) => {
    try { setOpened(await request<Opened>('', {}, signal)); }
    catch (error) { if (!signal?.aborted) setNotice(why(error)); }
  };
  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    return () => abort.abort();
  }, []);
  const written = { message: draft.happened, ...(draft.answerTo.trim() && { answerTo: draft.answerTo.trim() }) };
  async function send() {
    if (!opened) return;
    setBusy(true);
    setNotice('');
    try { await request('/send', { id: opened.id, confirmed: true, ...written }); setSent(true); }
    catch (error) {
      setNotice(why(error));
      await load(); // a report is tried once: the next try sends what is read from now on
    }
    finally { setBusy(false); }
  }
  return <SettingsDialog title="Report a problem" hold onClose={() => { if (!busy) closeReport(); }}>
    {sent ? <SettingsNote live>Sent</SettingsNote> : <>
      <SettingsFormField label="What happened?">
        <SettingsTextArea required rows={4} maxLength={HAPPENED_MAX} value={draft.happened} disabled={busy}
          onChange={event => writeReport({ happened: event.currentTarget.value })} />
      </SettingsFormField>
      <SettingsFormField label="Email for an answer" description="Optional">
        <SettingsField type="email" width="wide" autoComplete="email" maxLength={254} value={draft.answerTo} disabled={busy}
          onChange={event => writeReport({ answerTo: event.currentTarget.value })} />
      </SettingsFormField>
      {opened ? <SettingsFold open label="Sent with it"><SettingsCode label="Sent with it">{factsText(opened.facts)}</SettingsCode></SettingsFold>
        : !notice && <SettingsNote live>Loading…</SettingsNote>}
      {notice && <SettingsNote tone="error">{notice}</SettingsNote>}
      <SettingsControls>
        <SettingsButton trusted disabled={busy || !opened}
          onClick={() => opened && download(JSON.stringify({ ...written, facts: opened.facts }, null, 2) + '\n')}>Download</SettingsButton>
        {opened?.destination && <SettingsButton trusted tone="primary" disabled={busy || !draft.happened.trim()} onClick={() => void send()}>Send</SettingsButton>}
      </SettingsControls>
    </>}
  </SettingsDialog>;
}

export default function SupportSettings({ leave }: { leave: () => void }) {
  return <SettingsPage title="Help" humanOnly card>
    <SettingsRows rows={[
      { kind: 'action', name: 'Setup', verb: 'Open', trusted: true, run: () => { leave(); openSetup(); } },
      { kind: 'action', name: 'Report a problem', verb: 'Open', trusted: true, run: () => openReport() },
      { kind: 'control', name: 'Changelog',
        control: <SettingsLinkButton href={changelog} label="Changelog">Open<ArrowSquareOut aria-hidden /></SettingsLinkButton> },
    ]} />
  </SettingsPage>;
}
