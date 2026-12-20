import { CaretDown } from '@phosphor-icons/react';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { SettingsFoldLabel, SettingsRow } from '@elmo/ui/SettingsPage';
import { useEffect, useState } from 'react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import {
  getShortcutState, loadShortcutState, nativeShortcutChord, saveShortcut, shortcutPlatform, shortcuts,
} from '@elmo/ui/shortcuts';

const fileRoute = '/api/shortcuts/file';
type FileDescription = { name: string; contents?: string; signature?: string; actions: Record<string, string>; error?: string };
type Pending = { label: string; trigger: HTMLButtonElement; title: string; run: () => Promise<void>; preview?: string };

async function fileRequest(method = 'GET', body?: object): Promise<FileDescription> {
  const response = await fetch(fileRoute, body
    ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || 'Keybindings are unavailable.');
  return result;
}

async function nativeLegacy() {
  const response = await fetch('/api/world?home=orca&kind=shortcutSource');
  const body = await response.json();
  if (!response.ok) throw new Error('Could not read legacy shortcuts.');
  const legacy = body.entities?.find((row: { ref: { id: string } }) => row.ref.id === 'shortcut-settings')?.entity?.bindings?.legacy;
  return legacy && !Array.isArray(legacy) && typeof legacy === 'object' ? legacy as Record<string, unknown> : {};
}

export default function ShortcutFileActions({ onPendingChange }: { onPendingChange?: (dirty: boolean, busy: boolean) => void }) {
  const [file, setFile] = useState<FileDescription>();
  const [draft, setDraft] = useState<string>();
  const [pending, setPending] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [menu, setMenu] = useState<HTMLButtonElement>();
  useEffect(() => {
    let mounted = true;
    void fileRequest().then(value => { if (mounted) setFile(value); }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    try { await action(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'The file action failed.'); }
    finally { setBusy(false); }
  }

  const dirty = draft !== undefined && draft !== file?.contents;
  useEffect(() => { onPendingChange?.(dirty, busy); }, [dirty, busy, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false, false), [onPendingChange]);
  function discard(trigger: HTMLButtonElement, action: Pending['run']) {
    if (!dirty) { void run(action); return; }
    setPending({ label: 'Discard Changes', title: file!.name, trigger, run: action });
  }

  async function reload() {
    const current = await fileRequest();
    setFile(current);
    if (current.error) {
      setDraft(current.contents);
      setNotice(current.error);
      return;
    }
    await loadShortcutState(true);
    setDraft(undefined);
    setNotice('Reloaded keybindings.');
  }

  function prepareImport(trigger: HTMLButtonElement) {
    void run(async () => {
      const native = await nativeLegacy();
      const platform = shortcutPlatform();
      const imported: Record<string, string[]> = {};
      const labels: string[] = [];
      for (const row of shortcuts) {
        if (!row.reference || row.fixed || row.unavailable || !Object.hasOwn(native, row.reference) || Object.hasOwn(imported, row.id)) continue;
        const raw = native[row.reference];
        const values = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : raw === false ? [] : null;
        if (!values || values.length > 8) continue;
        const keys = values.map(value => typeof value === 'string' ? nativeShortcutChord(value, platform) : undefined);
        const unsafe = ['global', 'tabs', 'agent'].includes(row.scope)
          && keys.some(key => key && /^(?:Key[A-Z]|Digit[0-9]|Space|Tab|Enter|Escape|Backspace)$/.test(key));
        if (unsafe || keys.some(key => !key || row.indexed && !key.endsWith('Digit1'))) continue;
        imported[row.id] = [...new Set(keys as string[])];
        labels.push(row.label);
      }
      if (!labels.length) { setNotice('No legacy shortcuts to import.'); return; }
      const expectedRevision = getShortcutState().revision;
      const count = labels.length;
      setPending({ label: 'Import Legacy Shortcuts', trigger, title: `${count} shortcuts`,
        preview: labels.slice(0, 6).join(', ') + (count > 6 ? ` +${count - 6}` : ''),
        run: async () => {
          await saveShortcut({ platform, expectedRevision, imported, confirmed: true });
          setFile(await fileRequest());
          setNotice(`Imported ${count} shortcuts.`);
        },
      });
    });
  }

  return <section className="fm-shortcut-file-actions" aria-label="Keybindings file" data-surface-human-only="">
    <SettingsRow label="Keybindings file" description={file?.name ?? 'Reading…'}>
      <div className="fm-shortcut-file-buttons">
        <button type="button" className="fm-overlay-control" disabled={busy || typeof file?.contents !== 'string' || draft !== undefined} onClick={() => void run(async () => {
          const latest = await fileRequest();
          if (typeof latest.contents !== 'string') throw new Error(latest.error || 'Could not read the keybindings file.');
          setFile(latest);
          setDraft(latest.contents);
          if (latest.error) setNotice(latest.error);
        })}>Edit in Fire</button>
        <button type="button" className="fm-overlay-control" aria-haspopup="menu" aria-expanded={!!menu} disabled={busy}
          onClick={event => setMenu(menu ? undefined : event.currentTarget)}>Open <CaretDown aria-hidden /></button>
      </div>
    </SettingsRow>
    {menu && <PopupMenu anchor={menu} point="bottom-end" label="Keybindings file actions" close={() => setMenu(undefined)}
      portal={menu.closest<HTMLElement>('dialog, [role="dialog"]') ?? undefined} items={[
        ...Object.entries(file?.actions ?? {}).map(([key, label]) => ({ key, label,
          action: () => setPending({ label, title: file!.name, trigger: menu,
            run: async () => { await fileRequest('POST', { action: key, confirmed: true }); } }) })),
        { key: 'reload', label: 'Reload from disk', action: () => discard(menu, reload) },
      ]} />}
    <details className="fm-reading-advanced">
      <DisclosureSummary><SettingsFoldLabel label="Import shortcuts" description="Review older bindings before copying them into this file." /></DisclosureSummary>
      <SettingsRow label="Legacy shortcuts" description="Copy shortcuts kept in Orca’s earlier format into this file.">
        <button type="button" className="fm-overlay-control" disabled={busy || draft !== undefined} onClick={event => prepareImport(event.currentTarget)}>Import</button>
      </SettingsRow>
    </details>
    {draft !== undefined && <div className="fm-shortcut-file-editor">
      <label>{file?.name}<textarea aria-label="Keybindings file contents" rows={10} value={draft} spellCheck={false}
        maxLength={128 * 1024} onChange={event => setDraft(event.currentTarget.value)} /></label>
      <button type="button" className="fm-overlay-control" disabled={busy || draft === file?.contents} onClick={event => setPending({
        label: 'Save File', title: file!.name, trigger: event.currentTarget,
        run: async () => { await fileRequest('PUT', { signature: file?.signature, contents: draft, confirmed: true }); await reload(); },
      })}>Save File</button>
      <button type="button" className="fm-overlay-control" disabled={busy} onClick={event =>
        discard(event.currentTarget, async () => { setDraft(undefined); })}>Cancel</button>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {pending && <ActionConfirm portal={pending.trigger.closest('dialog') ?? undefined} destructive={false}
      pending={{ action: { label: pending.label }, title: pending.title, preview: pending.preview, trigger: pending.trigger, cancelLabel: 'Cancel' }}
      onClose={() => setPending(undefined)} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setPending(undefined);
        void run(pending.run);
      }} />}
  </section>;
}
