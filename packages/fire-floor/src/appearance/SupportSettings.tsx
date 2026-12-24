import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { openSetup } from '@elmo/first-run/setup-store';
import {
  SettingsButton, SettingsCode, SettingsControls, SettingsDialog, SettingsField, SettingsFold, SettingsForm, SettingsFormField, SettingsLinkButton, SettingsNote, SettingsPage,
  SettingsRow, SettingsSwitchRow, SettingsTextArea,
} from '@elmo/ui/settings/parts';
import { SettingsRows } from '@elmo/ui/settings/described';
import './support-settings.css';

type Kind = 'feedback' | 'crash' | 'diagnostics';
type TextAttachment = { name: string; contents: string };
type ImageAttachment = { name: string; mediaType: string; base64: string };
type Attachment = TextAttachment | ImageAttachment;
type Diagnostic = TextAttachment & { revision: string; status: 'ready' | 'sent'; reference?: string; destination?: string };
type Reviewed = { id: string; destination?: string; payload: { kind: Kind; message: string; reference: string; attachments: Attachment[] } };
type Pending = { label: string; detail?: string; preview?: string; trigger: HTMLElement; work: () => Promise<void> };
const titles = { feedback: 'Send feedback', crash: 'Report crash', diagnostics: 'Send to support' };
const routes = '/api/help';
const changelog = 'https://github.com/elcocoel/fire-releases/releases';

async function request<T>(path: string, data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(routes + path, data ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  } : { signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || 'The report is unavailable.');
  return result;
}
function download(name: string, contents: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
// Keep a leading BOM in contents so encoding it back to UTF-8 restores the file bytes.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
async function loadText(file: File): Promise<TextAttachment> {
  const bytes = await file.arrayBuffer();
  try {
    const contents = utf8.decode(bytes);
    if (!contents.includes('\0')) return { name: file.name, contents };
  } catch {
    // A malformed sequence cannot round-trip through the JSON payload.
  }
  throw new Error('Choose UTF-8 text files.');
}

function loadImage(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = typeof reader.result === 'string' ? reader.result.split(',', 2)[1] : undefined;
      if (data) resolve({ name: file.name, mediaType: file.type, base64: data });
      else reject(new Error('Could not read the image.'));
    };
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.readAsDataURL(file);
  });
}
function attachmentBytes(file: Attachment): number {
  if ('contents' in file) return new TextEncoder().encode(file.contents).length;
  const padding = file.base64.endsWith('==') ? 2 : file.base64.endsWith('=') ? 1 : 0;
  return file.base64.length * 3 / 4 - padding;
}
export default function SupportSettings({ leave }: { leave: () => void }) {
  const [report, setReport] = useState<Diagnostic | null>();
  const [destination, setDestination] = useState<string>();
  const [opened, setOpened] = useState<string>();
  const [kind, setKind] = useState<Kind>();
  const [form, setForm] = useState({ message: '', reference: '', attach: false });
  const [files, setFiles] = useState<Attachment[]>([]);
  const [attachmentRejected, setAttachmentRejected] = useState(false);
  const [review, setReview] = useState<Reviewed>();
  const [preview, setPreview] = useState<{ id: string; ready: boolean }>();
  const [receipt, setReceipt] = useState<{ reference?: string }>();
  const [pending, setPending] = useState<Pending>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const reportText = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const reviewPanel = useRef<HTMLElement>(null);
  const active = !!kind || !!review;
  const images = review?.payload.attachments.filter(file => 'base64' in file).length ?? 0;
  const imagePreview = preview?.id === review?.id ? preview : undefined;
  const previewReady = images === 0 || imagePreview?.ready === true;
  useLayoutEffect(() => {
    if (review) reviewPanel.current?.focus();
    else if (active) reportText.current?.focus();
  }, [active, review]);
  useEffect(() => {
    if (!review || images === 0) return;
    const rendered = Array.from(reviewPanel.current?.querySelectorAll('img') ?? []);
    let current = true;
    async function checkPreview() {
      try {
        if (rendered.length !== images) return false;
        await Promise.all(rendered.map(image => image.decode()));
        return true;
      } catch {
        return false;
      }
    }
    void checkPreview().then(ready => {
      if (current) setPreview({ id: review.id, ready });
    });
    return () => { current = false; };
  }, [images, review]);

  async function refresh(signal?: AbortSignal) {
    const detail = await request<{ report: Diagnostic | null; destination?: string }>('/diagnostics', undefined, signal);
    setReport(detail.report);
    setDestination(detail.destination);
  }
  useEffect(() => {
    const abort = new AbortController();
    void refresh(abort.signal).catch(() => { if (!abort.signal.aborted) setNotice('Could not read diagnostic files.'); });
    return () => abort.abort();
  }, []);
  async function run(job: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    try { await job(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'The report is unavailable.'); }
    finally { setBusy(false); }
  }
  function diagnosticAction(action: string, label: string, trigger: HTMLElement) {
    const deletePreview = action === 'delete' && report?.destination && report.reference
      ? `${report.destination}\n${report.reference}`
      : undefined;
    setPending({ label, trigger, detail: deletePreview ? undefined : report?.name, preview: deletePreview, work: async () => {
      await request('/diagnostics', { action, revision: report?.revision, confirmed: true });
      setOpened(undefined);
      await refresh();
    } });
  }
  async function reviewReport(type: Kind, fields: typeof form, attached: Attachment[]) {
    const data = await request<Reviewed>('/feedback/review', { kind: type, message: fields.message, reference: fields.reference,
      attachments: attached, ...(fields.attach && report && { diagnosticRevision: report.revision }) });
    setReview(data);
  }
  async function pickFiles(selection: File[]) {
    try {
      if (selection.length > 2) throw new Error('Choose up to two attachments.');
      const next = await Promise.all(selection.map(async file => {
        if (imageTypes.includes(file.type)) {
          if (file.size > 256 * 1024) throw new Error('Image attachments must be under 256 KB.');
          return loadImage(file);
        }
        if (!/\.(txt|json|log|md)$/i.test(file.name) || file.size > 32 * 1024)
          throw new Error('Choose a text file under 32 KB or a PNG, JPEG or WebP image.');
        return loadText(file);
      }));
      setFiles(next);
      setAttachmentRejected(false);
    } catch (error) {
      setFiles([]);
      setAttachmentRejected(true);
      throw error;
    }
  }
  function updateAttachments(next: Attachment[]) {
    if (fileInput.current) {
      fileInput.current.value = '';
      fileInput.current.focus();
    }
    setFiles(next);
    setAttachmentRejected(false);
    setNotice('');
  }
  function begin(type: Kind, trigger: HTMLElement) {
    trigger.focus();
    setForm({ message: '', reference: '', attach: false });
    setFiles([]);
    setAttachmentRejected(false);
    setReceipt(undefined);
    setNotice('');
    setKind(type);
  }
  function closeReport() {
    setKind(undefined);
    setReview(undefined);
    setNotice('');
  }
  async function submitReview(event: FormEvent<HTMLFormElement>) {
    if (!event.nativeEvent.isTrusted || !kind || busy || attachmentRejected) return;
    await run(() => reviewReport(kind, form, files));
  }
  async function send() {
    if (!review?.destination || !previewReady) return;
    const result = await request<{ sent: true; reference?: string }>('/feedback/send', { id: review.id, confirmed: true });
    setReceipt(result);
    setReview(undefined);
    setKind(undefined);
    await refresh();
  }

  type Trigger = { currentTarget: HTMLButtonElement };
  const act = (verb: string, off: boolean, work: (trigger: HTMLButtonElement) => void) =>
    ({ verb, off, trusted: true, run: (event: Trigger) => work(event.currentTarget) });
  const ready = report?.status === 'ready', sent = report?.status === 'sent', reference = report?.reference;
  const unread = busy || opened !== report?.revision;
  const confirm = pending && {
    pending: { action: { label: pending.label }, title: pending.detail, preview: pending.preview, trigger: pending.trigger, cancelLabel: 'Cancel' },
    onClose: () => setPending(undefined),
    onConfirm: (event: MouseEvent) => {
      if (!event.nativeEvent.isTrusted) return;
      setPending(undefined);
      void run(pending.work);
    },
  };
  return <SettingsPage title="Help" humanOnly card>
    <SettingsRows rows={[
      { kind: 'action', name: 'Setup', help: 'Voices, apps and permissions, from the start.', ...act('Open', false, () => { leave(); openSetup(); }) },
      { kind: 'actions', name: 'Diagnostic file', help: ready ? <><code>{report.name}</code> · {new TextEncoder().encode(report.contents).length} B</>
        : sent ? `Diagnostics sent${reference ? ` · ${reference}` : ''}`
        : 'A file of Fire’s state for support. You review it before it is sent.', actions: [
          !report && act('Create', busy || report === undefined, trigger => diagnosticAction('create', 'Create diagnostic file', trigger)),
          ready && act('Open review file', busy, () => setOpened(report.revision)),
          ready && (destination ? act('Send to support', unread, trigger => {
            begin('diagnostics', trigger);
            void run(() => reviewReport('diagnostics', { message: 'Fire diagnostics', reference: '', attach: true }, []));
          }) : act('Download', unread, trigger => setPending({
            label: 'Download diagnostic file', detail: report.name, trigger, work: async () => download(report.name, report.contents),
          }))),
          ready && act('Discard', busy, trigger => diagnosticAction('discard', 'Discard diagnostic file', trigger)),
          sent && !!reference && act('Copy reference ID', busy || !navigator.clipboard, () =>
            void run(async () => { await navigator.clipboard.writeText(reference); setNotice('Reference copied.'); })),
          sent && (reference && destination === report.destination
            ? act('Delete sent file', busy, trigger => diagnosticAction('delete', 'Delete sent file', trigger))
            : act('Delete local file', busy, trigger => diagnosticAction('deleteLocal', 'Delete local file', trigger))),
        ] },
      ready && opened === report.revision && { kind: 'own', id: 'file', piece: <SettingsCode>{report.contents}</SettingsCode> },
      { kind: 'actions', name: 'Feedback', help: receipt ? (receipt.reference ? `Sent · ${receipt.reference}` : 'Sent.') : 'A note, or what happened before a crash.',
        actions: [act('Send feedback', busy || active, trigger => begin('feedback', trigger)), act('Report crash', busy || active, trigger => begin('crash', trigger))] },
      !active && !!notice && { kind: 'own', id: 'notice', piece: <SettingsNote live>{notice}</SettingsNote> },
      { kind: 'control', name: 'Changelog', help: 'What changed in each release.',
        control: <SettingsLinkButton href={changelog} label="Changelog">Open<ArrowSquareOut aria-hidden /></SettingsLinkButton> },
    ]} />
    {active && <SettingsDialog title={kind ? titles[kind] : 'Review report'} hold onClose={() => { if (!busy) closeReport(); }}
      confirm={confirm}>
      {kind && kind !== 'diagnostics' && !review && <SettingsForm label={titles[kind]} submit="Review" busy={busy}
        disabled={attachmentRejected || !form.message.trim()} onCancel={closeReport} onSubmit={event => void submitReview(event)}>
        <SettingsFormField label={kind === 'feedback' ? 'Feedback' : 'What happened?'}>
          <SettingsTextArea ref={reportText} required rows={4} maxLength={8000} value={form.message}
            onChange={event => setForm({ ...form, message: event.currentTarget.value })} />
        </SettingsFormField>
        <SettingsFormField label="Reference ID">
          <SettingsField value={form.reference} maxLength={120} onChange={event => setForm({ ...form, reference: event.currentTarget.value })} />
        </SettingsFormField>
        {report?.status === 'ready' && <SettingsSwitchRow label="Attach diagnostic file" checked={form.attach} onToggle={() => setForm({ ...form, attach: !form.attach })} />}
        <SettingsRow label="Attachments"><SettingsControls>
          {attachmentRejected && <SettingsButton trusted disabled={busy} onClick={() => updateAttachments([])}>Clear attachments</SettingsButton>}
          <SettingsButton trusted disabled={busy} onClick={() => fileInput.current?.click()}>Choose files</SettingsButton>
          <input hidden ref={fileInput} type="file" accept=".txt,.json,.log,.md,image/png,image/jpeg,image/webp" multiple disabled={busy}
            onChange={event => { void run(() => pickFiles(Array.from(event.currentTarget.files ?? []))); }} />
        </SettingsControls></SettingsRow>
        {files.map((file, index) => <SettingsRow key={index} label={file.name} description={`${attachmentBytes(file)} B`}>
          <SettingsButton trusted label={`Remove ${file.name}`} disabled={busy} onClick={() => updateAttachments(files.filter((_, at) => index !== at))}>Remove</SettingsButton>
        </SettingsRow>)}
      </SettingsForm>}
      {review && <section ref={reviewPanel} tabIndex={-1} aria-label="Review report">
        <SettingsNote>{review.destination || 'Feedback destination unavailable.'}</SettingsNote>
        <SettingsCode label="Report text">{review.payload.message}</SettingsCode>
        {review.payload.reference && <SettingsNote>Reference ID · {review.payload.reference}</SettingsNote>}
        {review.payload.attachments.map((file, index) => <SettingsFold key={index} open label={file.name} description={`${attachmentBytes(file)} B`}>
          {'contents' in file
            ? <SettingsCode>{file.contents}</SettingsCode>
            : <img className="fm-support-attachment" hidden={!previewReady} src={`data:${file.mediaType};base64,${file.base64}`} alt={file.name} />}
        </SettingsFold>)}
        {images > 0 && !previewReady && <SettingsNote live>{imagePreview
          ? 'Image preview failed. Go back and remove or replace the image.'
          : 'Loading image preview…'}</SettingsNote>}
        <SettingsControls>
          <SettingsButton trusted disabled={busy} onClick={() => kind === 'diagnostics' ? closeReport() : setReview(undefined)}>Back</SettingsButton>
          {review.destination
            ? <SettingsButton trusted tone="primary" disabled={busy || !previewReady} onClick={() => void run(send)}>Send</SettingsButton>
            : <SettingsButton trusted disabled={busy || !previewReady} onClick={event => setPending({ label: 'Download report', trigger: event.currentTarget,
              work: async () => download('fire-feedback.json', JSON.stringify(review.payload, null, 2) + '\n') })}>Download report</SettingsButton>}
        </SettingsControls>
      </section>}
      {!review && kind === 'diagnostics' && busy && <SettingsNote live>Preparing review…</SettingsNote>}
      {notice && <SettingsNote live>{notice}</SettingsNote>}
    </SettingsDialog>}
    {confirm && !active && <ActionConfirm {...confirm} />}
  </SettingsPage>;
}
