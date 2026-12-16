'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowClockwise, ArrowSquareOut, Globe } from '@phosphor-icons/react';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { readField, webLink } from './list-with-details';
import { invokeViewCommand } from './view-command';

export type ListBrowserTarget = { home: string; id: string; title: string };

export function ListBrowser({ target, close }: { target: ListBrowserTarget; close: () => void }) {
  const { home, id, title } = target;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [view, setView] = useState<{ image: string; url?: string }>();
  const [address, setAddress] = useState('');
  const [notice, setNotice] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const ref = { home, id, kind: 'screen' };
    void Promise.all([
      invokeViewCommand('browser.tabShow', ref, {}, controller.signal),
      invokeViewCommand('browser.screenshot', ref, { format: 'png' }, controller.signal),
    ]).then(([tab, shot]) => {
      const data = readField(shot, 'data');
      if (controller.signal.aborted) return;
      if (typeof data !== 'string' || !data) throw new Error('Unavailable');
      setView({ url: webLink(readField(tab, 'tab.url')), image: 'data:image/png;base64,' + data });
      setUnavailable(false);
    }).catch(() => {
      if (!controller.signal.aborted) setUnavailable(true);
    });
    return () => controller.abort();
  }, [home, id, revision]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const url = webLink(address.trim());
    if (!url || busy) return;
    setBusy(true);
    setNotice('');
    try {
      await invokeViewCommand('browser.goto', { home, id, kind: 'screen' }, { url });
      setAddress('');
      refresh(number => number + 1);
    } catch {
      setNotice('The browser could not open this address.');
    } finally {
      setBusy(false);
    }
  }

  return createPortal(<dialog ref={dialog} className="fm-native-tab" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="fm-native-tab-shell">
      <SurfaceHead id={heading} title={title} icon={<Globe aria-hidden />} onClose={close} />
      <form onSubmit={submit} className="fm-native-tab-controls">
        <input aria-label="Web address" type="url" placeholder={view?.url ?? 'Enter a web address'} value={address}
          onChange={event => setAddress(event.target.value)} />
        <button type="submit" disabled={busy || !webLink(address.trim())}>Go</button>
        {view?.url && <a href={view.url} target="_blank" rel="noopener noreferrer" aria-label="Open in browser"><ArrowSquareOut /></a>}
        <button type="button" aria-label="Refresh preview" onClick={() => refresh(number => number + 1)}><ArrowClockwise /></button>
      </form>
      <div className="fm-native-tab-content">
        {view && <img src={view.image} alt={title + ' page preview'} />}
        {unavailable ? <p className="fm-world-note" role="status">The tab is unavailable.</p>
          : !view && <p className="fm-world-note" role="status">Waiting for the tab…</p>}
      </div>
      {notice && <p className="fm-world-note" role="alert">{notice}</p>}
    </div>
  </dialog>, document.body);
}
