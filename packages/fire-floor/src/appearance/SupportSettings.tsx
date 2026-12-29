import { useEffect, useState } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { openSetup } from '@elmo/first-run/setup-store';
import {
  SettingsButton, SettingsDialog, SettingsField, SettingsFormField, SettingsLinkButton, SettingsNote, SettingsPage, SettingsTextArea,
} from '@elmo/ui/settings/parts';
import { SettingsRows } from '@elmo/ui/settings/described';
import { MarkdownView, MarkdownViewHostContext, type MarkdownViewHost } from '@/shared/transcript-widgets/MarkdownView';
import { changelog } from './release';
import { closeReport, HAPPENED_MAX, openReport, useReport, writeReport, type Draft } from './report';

/** `report`: the Markdown that goes with the person's words, made by the engine and drawn as it is. */
type Opened = { id: string; destination?: string | null; report: string };
/** A line's value is quieter than its label, which the report's Markdown makes bold. */
const VALUES: MarkdownViewHost = { components: { li: ({ children }) => <li className="text-[var(--text-secondary)]">{children}</li> } };

async function request<T>(path: string, data: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/help/report' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Didn’t load');
  return result;
}
const why = (error: unknown) => error instanceof Error ? error.message : 'Didn’t load';

/** What a browser says of the microphone, without asking for it. In the desktop app the engine asks the system. */
async function microphone(): Promise<{ microphone?: string }> {
  if (window.fireShell) return {};
  try { return { microphone: (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state }; }
  catch { return {}; }
}

function download(contents: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: 'text/markdown' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'fire-report.md';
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
    try { setOpened(await request<Opened>('', await microphone(), signal)); }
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
  const answers = <>
    <SettingsButton trusted disabled={busy || !opened} onClick={() => opened && download([draft.happened.trim(),
      written.answerTo && `Answer to: ${written.answerTo}`, opened.report].filter(Boolean).join('\n\n'))}>Download</SettingsButton>
    {opened?.destination && <SettingsButton trusted tone="primary" disabled={busy || !draft.happened.trim()} onClick={() => void send()}>Send</SettingsButton>}
  </>;
  return <SettingsDialog title="Report a problem" hold footer={!sent && answers} onClose={() => { if (!busy) closeReport(); }}>
    {sent ? <SettingsNote live>Sent</SettingsNote> : <>
      <SettingsFormField label="What happened?">
        <SettingsTextArea required rows={4} maxLength={HAPPENED_MAX} value={draft.happened} disabled={busy}
          onChange={event => writeReport({ happened: event.currentTarget.value })} />
      </SettingsFormField>
      <SettingsFormField label="Email for an answer" description="Optional">
        <SettingsField type="email" width="wide" autoComplete="email" maxLength={254} value={draft.answerTo} disabled={busy}
          onChange={event => writeReport({ answerTo: event.currentTarget.value })} />
      </SettingsFormField>
      {opened ? <div><MarkdownViewHostContext.Provider value={VALUES}><MarkdownView>{opened.report}</MarkdownView></MarkdownViewHostContext.Provider></div>
        : !notice && <SettingsNote live>Loading…</SettingsNote>}
      {notice && <SettingsNote tone="error">{notice}</SettingsNote>}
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
