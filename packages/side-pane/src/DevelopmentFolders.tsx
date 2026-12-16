import { FolderSimple } from '@phosphor-icons/react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { useDismiss } from '@elmo/ui/dismiss';

export function DevelopmentFolders({ paths, enabled, edit }: {
  paths: string[]; enabled: boolean; edit: (paths: string[], trigger: HTMLElement) => void;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement>();
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<{ path: string; button: HTMLButtonElement }>();
  const frame = useRef<HTMLDialogElement>(null);
  const contents = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const resume = useRef<HTMLElement | null>(null);
  const title = useId();
  const path = input.trim();

  useLayoutEffect(() => {
    const dialog = frame.current;
    if (!trigger || !dialog) return;
    dialog.showModal();
    if (field.current && !field.current.readOnly) field.current.focus({ preventScroll: true });
    return () => { if (dialog.open) dialog.close(); };
  }, [trigger]);

  useLayoutEffect(() => {
    if (contents.current) contents.current.inert = !!pending;
    if (pending) return;
    resume.current?.focus({ preventScroll: true });
    resume.current = null;
  }, [pending]);

  function close() {
    frame.current?.close();
    resume.current = null;
    setPending(undefined);
    setInput('');
    setTrigger(undefined);
    trigger?.focus({ preventScroll: true });
  }

  function wrapTab(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled')]
      .filter(control => !control.closest('[inert]'));
    const first = controls[0];
    const last = controls.at(-1);
    const active = document.activeElement;
    if (active instanceof HTMLElement && controls.includes(active) && active !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }

  useDismiss(!!trigger, close, [frame]);
  return <>
    <button className="fm-overlay-control" type="button" aria-haspopup="dialog"
      data-surface-human-only="" onClick={event => setTrigger(event.currentTarget)}>Manage folders</button>
    {trigger && createPortal(<dialog className="fm-window fm-development-folders" role="dialog" aria-modal="true" aria-labelledby={title}
      ref={frame} data-surface-human-only="" onKeyDown={wrapTab}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div ref={contents}>
        <SurfaceHead id={title} title="Development folders" icon={<FolderSimple aria-hidden />} onClose={close} />
        <div className="fm-window-body">
          <p className="fm-settings-meta">Later code edits run without asking.</p>
          {paths.map((folder, index) => <div className="fm-development-path" key={`${folder}-${index}`}>
            <code title={folder}>{folder}</code>
            <button className="fm-overlay-control" type="button" disabled={!enabled} aria-label={`Remove ${folder}`}
              onClick={event => {
                edit(paths.filter((_, item) => item !== index), event.currentTarget);
                field.current?.focus({ preventScroll: true });
              }}>Remove</button>
          </div>)}
          <form className="fm-settings-edit" onSubmit={event => {
            event.preventDefault();
            const button = event.currentTarget.querySelector('button');
            if (enabled && path && paths.length < 100 && button) setPending({ path, button });
          }}>
            <input aria-label="Development plugin folder path" placeholder="Path to a plugin folder" ref={field}
              value={input} autoFocus={enabled} maxLength={4096} spellCheck={false} readOnly={!enabled}
              onChange={event => setInput(event.target.value)} />
            <button className="fm-overlay-control" type="submit" disabled={!enabled || !path || paths.length >= 100}>Add path</button>
          </form>
        </div>
      </div>
      {pending && frame.current && <ActionConfirm portal={frame.current}
        pending={{ action: { label: 'Add folder' }, trigger: pending.button,
          question: 'Trust this development folder?', preview: pending.path, cancelLabel: 'Cancel' }} destructive={false}
        onClose={() => { resume.current = pending.button; setPending(undefined); }} onConfirm={() => {
          if (enabled && paths.length < 100) edit([...paths, pending.path], pending.button);
          resume.current = field.current;
          setPending(undefined);
          setInput('');
        }} />}
    </dialog>, document.body)}
  </>;
}
