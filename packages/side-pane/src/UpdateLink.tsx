// The rail's update link (update-link.ts says the behaviour). Codex's rail pattern, in Fire's tokens: at the foot of the
// rail, above its bottom buttons, a rail cell holding a small filled accent circle with the download glyph, labelled
// "Update available". It appears only once a newer release is ready; one click applies it.
// An app too old to replace itself (Windows, Linux, up to 0.2.10) opens the newer one's download with that same click.
// An app update that didn't go through is told in the window's failure notice (ChatLifecycle's `notifyFailure`).
// Offered releases download by themselves, quietly: the app looks at launch and daily; the page asks it to look again
// only while Fire is in use (update-link.ts: on a return to the window, and with a sent message), never on a timer.
'use client';

import { useEffect, useRef, useState } from 'react';
import { DownloadSimple } from '@phosphor-icons/react';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { surfaceActions } from '@elmo/surface/actions';
import { commandButton } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import {
  applyUpdate, checkDue, heldAllows, lookForUpdate, MESSAGE_SENT, newerAppDownload, heldCheck, heldUrl, GETTING_LABEL, LINK_LABEL, readyKind, seenFailure, shouldInstall, type Host, type UpdateHeld, type UpdateStatus,
} from './update-link';
import { UpdatingLine } from './UpdatingLine';

export function UpdateLink() {
  const [state, setState] = useState<UpdateStatus>({});
  const [busy, setBusy] = useState(false);
  const [getting, setGetting] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState('');
  const [download, setDownload] = useState<string | null>(null);
  const installing = useRef(false);
  const tell = useChatLifecycle()?.notifyFailure;
  const notifyFailure = useRef(tell);
  notifyFailure.current = tell;
  const host = typeof window === 'undefined' ? undefined : (window as { fireShell?: Host }).fireShell;

  useEffect(() => {
    if (!host?.capabilities.includes('update.status')) return;
    let active = true;
    // `appChecked`: this status came with the app's own event, sent when its update check has just run.
    const install = async (next: UpdateStatus, appChecked: boolean) => {
      if (!shouldInstall(next, host.capabilities) || installing.current) return;
      installing.current = true;
      try {
        if (heldCheck(host.capabilities)) {
          const answer = await fetch(heldUrl(appChecked), { cache: 'no-store' }).catch(() => null);
          const held = answer?.ok ? await answer.json() as UpdateHeld : null;
          if (!heldAllows(held)) return;  // the release on offer failed here before: not again
        }
        const after = await host.send({ type: 'update.install' }) as UpdateStatus;
        if (active && after) setState(after);
      } catch { /* tries again at the next check */ }
      finally { installing.current = false; }
    };
    const refresh = async (event?: Event) => {
      const next = await host.send({ type: 'update.status' }) as UpdateStatus;
      if (!active) return;
      setState(next);
      notifyFailure.current?.(next.failed ?? null, () => void seenFailure(host).catch(() => {}));
      void install(next, !!event);
      const file = await newerAppDownload(host);
      if (active && file !== undefined) setDownload(file);
    };
    const onEvent = (event: Event) => void refresh(event).catch(() => {});
    void refresh().catch(() => {});
    // No timer: a look when Fire is in use. A return to the window (focus, or the page turning visible) looks at once;
    // a sent message looks too, at most every ten minutes. Hidden, nothing. The link shows when the look finds a release.
    let last: number | null = null;
    const look = async (trigger: 'focus' | 'send') => {
      if (installing.current || !checkDue(trigger, Date.now(), last, document.hidden)) return;
      last = Date.now();
      installing.current = true;
      try { await lookForUpdate(host); } catch { /* the next return */ } finally { installing.current = false; }
      if (active) await refresh().catch(() => {});
    };
    const onReturn = () => void look('focus');
    const onSend = () => void look('send');
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener(MESSAGE_SENT, onSend);
    window.addEventListener('fire:update.status', onEvent);
    return () => {
      active = false;
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener(MESSAGE_SENT, onSend);
      window.removeEventListener('fire:update.status', onEvent);
    };
  }, [host]);

  const kind = readyKind(state) ?? (state.download ?? download ? 'download' as const : null);
  // The link as a command (the window as data): app.update, as Herdr names it. Fire restarts into the
  // update, so it is the user's own.
  const opens = useRef(false);
  opens.current = kind === 'download';
  const applyNow = useRef<() => string | null>(() => null);
  applyNow.current = () => {
    if (!host || !kind) return 'No update is ready.';
    if (busy) return 'Already updating';
    if (kind === 'download') {
      setError('');
      void host.send({ type: 'openExternal', url: state.download ?? download }).catch(() => setError('The download didn’t open'));
      return null;
    }
    setBusy(true);
    setError('');
    void applyUpdate(host, kind, undefined, undefined, setGetting, setUpdating).then((problem) => {
      if (problem !== null) { setError(problem); setBusy(false); }
    });
    return null;
  };
  useEffect(() => surfaceActions.register(action('app.update', 'Restart Fire into the update it downloaded (the rail’s update link, shown once one is ready).', {}, [], () => {
    const refused = applyNow.current();
    return refused ? fail('unavailable', refused) : ok({ said: opens.current ? 'The download is open.' : 'Fire is restarting into the update.' });
  }, { userOnly: 'Only the user can restart Fire into an update.' })), []);
  if (!host || !kind) return null;
  const label = error || (getting ? GETTING_LABEL : LINK_LABEL);
  return (<>
    <button type="button" className="fm-icon fm-update-link" aria-label={label} title={label} aria-busy={busy || undefined}
      disabled={busy} data-update-link={kind} {...commandButton('app.update')}>
      <span className="fm-update-link-mark" aria-hidden="true"><DownloadSimple weight="bold" focusable="false" /></span>
    </button>
    {updating && <UpdatingLine />}
  </>);
}
