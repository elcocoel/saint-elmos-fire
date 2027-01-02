// One latest state for every app (engine: fire_engine/continuity.py). Fire's page sends where the user is when Fire
// is left (its window loses focus or hides, the page goes to the background or closes), and asks what changed in the
// other apps when Fire is back in front. Nothing on a timer, a render, a pointer move or a stream frame.
import { isBrowserTab, isFileTab, leafIds, type SplitState } from '@elmo/transcript/orca/store/split-model';
import type { PlacedChat } from '@elmo/orca-client/orca-tree';

export type ContinuityChat = Readonly<{
  app: string; chat: string; workspace: string | null; folder: string | null; pane?: string;
}>;
export type ContinuityRecord = Readonly<{
  focused: ContinuityChat | null;
  open: readonly ContinuityChat[];
  panes: Pick<SplitState, 'groups' | 'layout' | 'focusedGroupId'>;
}>;
export type ContinuityShow = Readonly<{ app: string; chat: string; workspace?: string | null }>;

/** The record as Fire's panes hold it: the focused pane's chat, every pane's chats in order, the split itself. */
export function continuityRecord(state: SplitState, chats: ReadonlyMap<string, PlacedChat>, app: string): ContinuityRecord {
  const entry = (chat: string, pane?: string): ContinuityChat => {
    const placed = chats.get(chat);
    return { app, chat, workspace: placed?.workspace.id ?? null, folder: placed?.workspace.path ?? null, ...(pane ? { pane } : {}) };
  };
  const focusedGroup = state.focusedGroupId ? state.groups[state.focusedGroupId] : undefined;
  const focused = focusedGroup?.activeTabId && !isFileTab(focusedGroup.activeTabId) && !isBrowserTab(focusedGroup.activeTabId) ? entry(focusedGroup.activeTabId) : null;
  const open = leafIds(state.layout).flatMap(pane =>
    (state.groups[pane]?.tabOrder ?? []).filter(tab => !isFileTab(tab) && !isBrowserTab(tab)).map(tab => entry(tab, pane)));
  return { focused, open, panes: { groups: state.groups, layout: state.layout, focusedGroupId: state.focusedGroupId } };
}

type Deps = {
  record: () => ContinuityRecord;
  /** A change the user made in another app since Fire was left, to show within Fire's own model. */
  show: (show: ContinuityShow) => void;
  fetcher?: typeof fetch;
  beacon?: (url: string, body: string) => boolean;
  win?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  doc?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
};

/** Listens for the switch moments; answers the remover. */
export function installContinuity(deps: Deps): () => void {
  const fetcher = deps.fetcher ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const win = deps.win ?? window;
  const doc = deps.doc ?? document;
  const beacon = deps.beacon ?? ((url: string, body: string) =>
    typeof navigator !== 'undefined' && !!navigator.sendBeacon
      && navigator.sendBeacon(url, new Blob([body], { type: 'application/json' })));
  let away = false;
  const leave = (closing = false) => {
    if (away) return;
    away = true;
    const body = JSON.stringify(deps.record());
    if (closing && beacon('/api/continuity/leave', body)) return;
    void fetcher('/api/continuity/leave', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true,
    }).catch(() => {});
  };
  const back = () => {
    if (!away) return;
    away = false;
    void fetcher('/api/continuity/return', { method: 'POST' })
      .then(response => response.ok ? response.json() : null)
      .then((answer: { show?: ContinuityShow | null } | null) => { if (answer?.show) deps.show(answer.show); })
      .catch(() => {});
  };
  const onBlur = () => leave();
  const onFocus = () => back();
  const onVisibility = () => { if (doc.visibilityState === 'hidden') leave(); else back(); };
  const onPageHide = () => leave(true);
  win.addEventListener('blur', onBlur);
  win.addEventListener('focus', onFocus);
  win.addEventListener('pagehide', onPageHide);
  doc.addEventListener('visibilitychange', onVisibility);
  return () => {
    win.removeEventListener('blur', onBlur);
    win.removeEventListener('focus', onFocus);
    win.removeEventListener('pagehide', onPageHide);
    doc.removeEventListener('visibilitychange', onVisibility);
  };
}
