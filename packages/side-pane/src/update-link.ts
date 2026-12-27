// The rail's update link (one behaviour, one logic). At launch the app starts on the newest
// release under its splash. While Fire is open nothing happens by itself: once a newer release is ready, the link sits
// at the foot of the rail (UpdateLink.tsx; Codex's rail pattern), and its one click applies it: a release that changes
// only the page reloads the page, anything more restarts. The app works out which from what the release contains.
// Kept apart from the component so the click path is tested on its own.

import type { Failure } from '@elmo/first-run/downloads';

/** The app's answer to `update.status`. `restart`: a payload is staged; `page`: it changes only the page; `frame`: an
 *  app update waits; `available`: a newer payload is offered (`needsShell`: only a newer app can run it). */
export type UpdateStatus = {
  available?: boolean; availableAt?: string; restart?: boolean; page?: boolean; frame?: boolean; needsShell?: boolean;
  /** A newer app that this one can't put in its own place (Windows, Linux): the address of its file. */
  download?: string;
  /** An app update that didn't go through, in this window's words until the user closes the notice (`seenFailure`). */
  failed?: Failure;
  /** Apps up to 0.1.1: set after they went back from a release that failed, in that run. */
  reason?: string;
};
/** The engine's answer to `/api/update/held`: the only release on offer is one this machine went back from. */
export type UpdateHeld = { held: boolean; left: number; latest: number | null };
/** What the click does: reload the page, restart into a payload, or let the app update itself. */
export type Ready = 'page' | 'payload' | 'frame';
/** The engine's answer to `/api/update/app`: a newer app than the one showing this page, and the file for this system. */
export type NewerApp = { version: string | null; url: string | null };
/** Windows and Linux apps up to 0.2.10 can't replace themselves: for them the engine looks, and the same link opens the
 *  download. Apps with `update.app` do it themselves (`frame`), and on the Mac the engine never names one. */
export function asksEngineForApp(capabilities: readonly string[]): boolean {
  return capabilities.includes('update.status') && capabilities.includes('openExternal') && !capabilities.includes('update.app');
}

/** The app's side of the page (window.fireShell, packages/hud/src/shell.ts), as far as updates use it. */
export type Host = { capabilities: readonly string[]; send(message: { type: string; [key: string]: unknown }): Promise<unknown> };

/** The user closed the notice of a failed update: the app forgets it, so a reload doesn't show it again. */
export const seenFailure = (host: Host) => host.send({ type: 'update.status', seen: true });

/** The newer app's file for one that can't replace itself; null when there is none, undefined when nobody could say. */
export async function newerAppDownload(host: Host): Promise<string | null | undefined> {
  if (!asksEngineForApp(host.capabilities)) return null;
  const answer = await fetch('/api/update/app', { cache: 'no-store' }).catch(() => null);
  const app = answer?.ok ? await answer.json() as NewerApp : null;
  return app ? app.url ?? null : undefined;
}

export const LINK_LABEL = 'Update available';
/** The link's words while the click fetches anything newer than what is staged (payload restarts only). */
export const GETTING_LABEL = 'Getting the newest';
/** The window's one line from the moment Fire restarts or reloads into the update until the new page is up
 *  (UpdatingLine.tsx). */
export const UPDATING_LINE = 'Updating, back in a moment';

/** What is ready to apply, if anything. An app update's restart switches a staged payload too. */
export function readyKind(state: UpdateStatus): Ready | null {
  if (state.frame) return 'frame';
  if (state.restart) return state.page ? 'page' : 'payload';
  return null;
}

/** Whether to download now: offered and runnable by this app. Apps up to 0.1.1 (no `update.apply`) forget a release
 *  they went back from and offer it again, so for them the engine says first whether it is held (`heldCheck`). */
export function shouldInstall(state: UpdateStatus, capabilities: readonly string[]): boolean {
  if (!state.available || state.availableAt || state.needsShell || !capabilities.includes('update.install')) return false;
  return capabilities.includes('update.apply') || !state.reason;
}

/** Apps without `update.apply` keep no record of a release that failed: ask the engine before downloading. */
export function heldCheck(capabilities: readonly string[]): boolean {
  return !capabilities.includes('update.apply');
}

/** The engine's held check. `appChecked` when the app has just reported its own update check: only then does the
 *  engine read the feed again (R1 of the re-check). */
export function heldUrl(appChecked: boolean): string {
  return appChecked ? '/api/update/held?fresh=1' : '/api/update/held';
}

/** A held answer lets the download go ahead only when it says so; no answer holds it. */
export function heldAllows(answer: UpdateHeld | null): boolean {
  return !!answer && !answer.held;
}

/** The page looks at the release feed only when Fire is in use (no timer): when the window comes
 *  forward or the user comes back to it (`focus`), and alongside a message the user sends (`send`). A return is checked
 *  right away, however long Fire sat unused; a send at most once every ten minutes. Hidden, never. */
export type CheckTrigger = 'focus' | 'send';
export const SEND_CHECK_FLOOR_MS = 10 * 60_000;
/** Focus and visibility fire together on a return, and a window can flicker: one look covers those seconds. */
export const FOCUS_CHECK_FLOOR_MS = 30_000;
export function checkDue(trigger: CheckTrigger, now: number, last: number | null, hidden: boolean): boolean {
  if (hidden) return false;
  if (last === null) return true;
  return now - last >= (trigger === 'send' ? SEND_CHECK_FLOOR_MS : FOCUS_CHECK_FLOOR_MS);
}
/** The page tells the rail's link a message was sent (CompanionFloor wraps the conversation's send). */
export const MESSAGE_SENT = 'fire:message-sent';

/** One look at the feed, asked the way the old timer asked: the app's `update.install` looks again first (apps with
 *  `update.apply` keep the record of a release they went back from). Skipped when the app can't, or a restart, an app
 *  update or a newer-app-only release is already pending. Answers true when it asked. */
export async function lookForUpdate(host: Host): Promise<boolean> {
  if (!host.capabilities.includes('update.install') || !host.capabilities.includes('update.apply')) return false;
  const now = await host.send({ type: 'update.status' }) as UpdateStatus;
  if (now?.restart || now?.frame || now?.needsShell) return false;
  try { await host.send({ type: 'update.install' }); } catch { /* none offered, or the next return */ }
  return true;
}

type Post = (path: string, body: object) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
const postJson: Post = (path, body) => fetch(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

/** The click. Listening stops first (the app won't restart over an open microphone). A restart arms the engine's
 *  hand-off first (its bridges stay when this update allows it, fire_engine/update_routes.py); a page reload needs none.
 *  Apps without `update.apply` (0.1.1) restart through the engine. A payload restart first asks the app for the newest
 *  release (`update.install`: it looks at the latest feed, downloads what is newer than what is staged, skipping the
 *  releases between, and returns at once when nothing is newer), so the restart lands on the newest and the link does
 *  not come back; `getting` tells the link to say so meanwhile. If that fails (offline, a bad download) the restart
 *  goes into what is already staged. `updating` turns on as the restart or reload begins (after any download) and off
 *  only if it fails: the window then shows UPDATING_LINE until the new page replaces it. Answers null, or the words of
 *  what went wrong ('' when the app opened a download instead); then listening comes back. */
export async function applyUpdate(host: Host, kind: Ready, post: Post = postJson,
  signal: (name: string) => void = (name) => window.dispatchEvent(new Event(name)),
  getting: (on: boolean) => void = () => {}, updating: (on: boolean) => void = () => {}): Promise<string | null> {
  signal('fire:sleep');
  if (host.capabilities.includes('voice.state')) {
    await host.send({ type: 'voice.state', active: false, muted: false }).catch(() => {});
  }
  try {
    if (!host.capabilities.includes('update.apply')) {
      updating(true);
      const answer = await post('/api/update/restart', {});
      if (!answer.ok) throw new Error(((await answer.json().catch(() => ({}))) as { error?: string }).error ?? '');
      return null;
    }
    if (kind === 'payload' && host.capabilities.includes('update.install')) {
      getting(true);
      try {
        await host.send({ type: 'update.install' });
        // A newer release may change only the page: then no restart (and no hand-off) is needed.
        const now = await host.send({ type: 'update.status' }).catch(() => null) as UpdateStatus | null;
        if (now && readyKind(now) === 'page') kind = 'page';
      } catch { /* offline or a failed download: restart into what is already staged */ }
      finally { getting(false); }
    }
    const restartNow = kind !== 'page';
    updating(true);
    if (restartNow) await post('/api/update/handoff', { kind: kind === 'frame' ? 'frame' : 'payload' }).catch(() => null);
    try {
      const answer = await host.send({ type: 'update.apply' }) as { stays?: boolean } | null;
      if (answer?.stays) {  // nothing changed: the user closed the password window, or the app opened the download instead
        void post('/api/update/handoff', { cancel: true }).catch(() => {});
        updating(false);
        signal('fire:wake');
        return '';
      }
    } catch (problem) {
      if (restartNow) void post('/api/update/handoff', { cancel: true }).catch(() => {});  // a plain Quit again
      throw problem;
    }
    return null;
  } catch (problem) {
    updating(false);
    signal('fire:wake');
    return problem instanceof Error && problem.message ? problem.message : 'The update didn’t go through. It’s used the next time the app opens.';
  }
}
