import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { SetupCheck } from '@elmo/first-run/frames';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { X } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { openSetup } from '@elmo/first-run/setup-store';
import { SettingsRow } from '@elmo/ui/SettingsPage';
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

async function request<T>(path: string, data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(routes + path, data ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  } : { signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || 'The report is unavailable.');
  return result;
}
function Button({ children, run, disabled }: {
  children: ReactNode; run: (trigger: HTMLButtonElement) => void; disabled?: boolean;
}) {
  return <button type="button" className="fm-overlay-control" disabled={disabled}
    onClick={event => { if (event.nativeEvent.isTrusted) run(event.currentTarget); }}>{children}</button>;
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
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement>(null);
  const reportText = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const reviewPanel = useRef<HTMLElement>(null);
  const active = !!kind || !!review;
  const images = review?.payload.attachments.filter(file => 'base64' in file).length ?? 0;
  const imagePreview = preview?.id === review?.id ? preview : undefined;
  const previewReady = images === 0 || imagePreview?.ready === true;
  useLayoutEffect(() => {
    if (!active) return;
    const frame = dialog.current;
    frame?.showModal();
    return () => { frame?.close(); opener.current?.focus(); };
  }, [active]);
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
    opener.current = trigger;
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
    event.preventDefault();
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

  return <div className="fm-support" data-surface-human-only="">
    <SettingsRow label="Setup" description="Voices, apps and permissions, from the start.">
      <Button run={() => { leave(); openSetup(); }}>Open</Button>
    </SettingsRow>
    <SettingsRow label="Diagnostic file" description={report?.status === 'ready'
      ? <><code>{report.name}</code> · {new TextEncoder().encode(report.contents).length} B</>
      : report?.status === 'sent' ? `Diagnostics sent${report.reference ? ` · ${report.reference}` : ''}`
      : 'A file of Fire’s state for support. You review it before it is sent.'}>
      <span className="fm-support-buttons">
        {!report && <Button disabled={busy || report === undefined} run={trigger => diagnosticAction('create', 'Create diagnostic file', trigger)}>Create</Button>}
        {report?.status === 'ready' && <>
          <Button disabled={busy} run={() => setOpened(report.revision)}>Open review file</Button>
          {destination ? <Button disabled={busy || opened !== report.revision} run={trigger => {
            begin('diagnostics', trigger);
            void run(() => reviewReport('diagnostics', { message: 'Fire diagnostics', reference: '', attach: true }, []));
          }}>Send to support</Button> : <Button disabled={busy || opened !== report.revision} run={trigger => setPending({
            label: 'Download diagnostic file', detail: report.name, trigger, work: async () => download(report.name, report.contents),
          })}>Download</Button>}
          <Button disabled={busy} run={trigger => diagnosticAction('discard', 'Discard diagnostic file', trigger)}>Discard</Button>
        </>}
        {report?.status === 'sent' && <>
          {report.reference && <Button disabled={busy || !navigator.clipboard} run={() =>
            void run(async () => { await navigator.clipboard.writeText(report.reference!); setNotice('Reference copied.'); })}>
            Copy reference ID
          </Button>}
          {report.reference && destination === report.destination
            ? <Button disabled={busy} run={trigger => diagnosticAction('delete', 'Delete sent file', trigger)}>Delete sent file</Button>
            : <Button disabled={busy} run={trigger => diagnosticAction('deleteLocal', 'Delete local file', trigger)}>Delete local file</Button>}
        </>}
      </span>
    </SettingsRow>
    {report?.status === 'ready' && opened === report.revision && <pre className="fm-support-file">{report.contents}</pre>}
    <SettingsRow label="Feedback" description={receipt ? (receipt.reference ? `Sent · ${receipt.reference}` : 'Sent.') : 'A note, or what happened before a crash.'}>
      <span className="fm-support-buttons">
        <Button disabled={busy || active} run={trigger => begin('feedback', trigger)}>Send feedback</Button>
        <Button disabled={busy || active} run={trigger => begin('crash', trigger)}>Report crash</Button>
      </span>
    </SettingsRow>
    {active && <dialog className="fm-support-dialog" ref={dialog} aria-label={kind ? titles[kind] : 'Review report'}
      data-surface-human-only="" onCancel={event => { event.stopPropagation(); event.preventDefault(); if (!busy && !pending) closeReport(); }}>
      <header><h2>{kind ? titles[kind] : 'Review report'}</h2>
        <button type="button" className="fm-icon" aria-label="Close report" disabled={busy}
          onClick={event => { if (event.nativeEvent.isTrusted) closeReport(); }}><X aria-hidden /></button>
      </header>
      {kind && kind !== 'diagnostics' && !review && <form className="fm-support-form" aria-label={titles[kind]} onSubmit={event => void submitReview(event)}>
        <label>{kind === 'feedback' ? 'Feedback' : 'What happened?'}
          <textarea className="fr-setup-message" ref={reportText} required rows={4} maxLength={8000} value={form.message}
            onChange={event => setForm({ ...form, message: event.currentTarget.value })} />
        </label>
        <label>Reference ID <input className="fm-setting-field" value={form.reference} maxLength={120} onChange={event => setForm({ ...form, reference: event.currentTarget.value })} /></label>
        {report?.status === 'ready' && <label className="fm-support-toggle">Attach diagnostic file <SetupCheck checked={form.attach} onChange={() => setForm({ ...form, attach: !form.attach })} /></label>}
        <div>Attachments <Button disabled={busy} run={() => fileInput.current?.click()}>Choose files</Button>
          <input hidden ref={fileInput} type="file" accept=".txt,.json,.log,.md,image/png,image/jpeg,image/webp" multiple disabled={busy}
            onChange={event => { void run(() => pickFiles(Array.from(event.currentTarget.files ?? []))); }} /></div>
        {attachmentRejected && <div className="fm-support-buttons">
          <Button disabled={busy} run={() => updateAttachments([])}>Clear attachments</Button>
        </div>}
        {files.map((file, index) => <div key={index} className="fm-support-attachment-row">
          <span>{file.name} · {attachmentBytes(file)} B</span>
          <Button disabled={busy} run={() => updateAttachments(files.filter((_, at) => index !== at))}>Remove {file.name}</Button>
        </div>)}
        <div className="fm-support-buttons">
          <Button disabled={busy} run={closeReport}>Cancel</Button>
          <button className="fm-overlay-control" type="submit" disabled={busy || attachmentRejected || !form.message.trim()}>Review</button>
        </div>
      </form>}
      {review && <section className="fm-support-review" ref={reviewPanel} tabIndex={-1} aria-label="Review report">
        <p>{review.destination || 'Feedback destination unavailable.'}</p>
        <pre className="fm-support-file" aria-label="Report text">{review.payload.message}</pre>
        {review.payload.reference && <p>Reference ID · {review.payload.reference}</p>}
        {review.payload.attachments.map((file, index) => <details key={index} open>
          <DisclosureSummary>{file.name} · {attachmentBytes(file)} B</DisclosureSummary>
          {'contents' in file
            ? <pre className="fm-support-file">{file.contents}</pre>
            : <img className="fm-support-attachment" hidden={!previewReady} src={`data:${file.mediaType};base64,${file.base64}`} alt={file.name} />}
        </details>)}
        {images > 0 && !previewReady && <p role="status">{imagePreview
          ? 'Image preview failed. Go back and remove or replace the image.'
          : 'Loading image preview…'}</p>}
        <div className="fm-support-buttons">
          <Button disabled={busy} run={() => kind === 'diagnostics' ? closeReport() : setReview(undefined)}>Back</Button>
          {review.destination
            ? <Button disabled={busy || !previewReady} run={() => void run(send)}>Send</Button>
            : <Button disabled={busy || !previewReady} run={trigger => setPending({ label: 'Download report', trigger,
              work: async () => download('fire-feedback.json', JSON.stringify(review.payload, null, 2) + '\n') })}>Download report</Button>}
        </div>
      </section>}
      {!review && kind === 'diagnostics' && busy && <p role="status">Preparing review…</p>}
      {notice && <p role="status">{notice}</p>}
    </dialog>}
    {!active && notice && <p role="status">{notice}</p>}
    {pending && <ActionConfirm portal={pending.trigger.closest('dialog') ?? undefined}
      pending={{ action: { label: pending.label }, title: pending.detail, preview: pending.preview, trigger: pending.trigger, cancelLabel: 'Cancel' }}
      onClose={() => setPending(undefined)} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setPending(undefined);
        void run(pending.work);
      }} />}
  </div>;
}
