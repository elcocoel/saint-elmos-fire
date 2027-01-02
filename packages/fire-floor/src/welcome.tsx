// The empty middle of the window, for whichever connected app the rail shows: one card, one press, and the user is in a
// chat with the cursor in its message box. The app's name is its connection's own, the one the rail shows; nothing here
// knows one app from another. Nothing starts before the press, and the microphone stays as it is.
//
// The press is a pane's "+" (ChatLifecycle's launch): the app's own agent and default model, in the folder its tree names
// (`start`), else its workspace in use. Only when that can't work does the card say the one thing in the way, with the
// button that solves it: the app's own next step when it isn't connected, Add project when there is no folder to start in,
// the chats panel's "No app is connected" with setup's window when there is no agent to start, Try again (and Add project, whose dialog picks another folder and model) when the app refused. A folder
// or an agent that is there after all takes its sentence away by itself.
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { useAskAgain } from '@elmo/orca-client/ask-again';
import { workspaceAgentChoices } from '@elmo/orca-client/chat-lifecycle-api';
import { useCompanionValue } from '@elmo/orca-client/companion-projection';
import { actionButton, actOnHome, ORCA_HOME, useHomes, usePickedHome } from '@elmo/orca-client/homes';
import { homeOfId } from '@elmo/orca-client/offers';
import type { OrcaTree, TreeStart } from '@elmo/orca-client/orca-tree';
import { openSetup } from '@elmo/first-run/setup-store';
import { reasonForPeople } from '@elmo/orca-client/request-error';
import { getLines } from '@elmo/ui/size';
import { browseWorkspaces } from '@elmo/side-pane/workspace-sidebar';
import './welcome.css';

const MET_KEY = 'fire.met-apps';

/** The apps the user has had a chat open with in this window: the welcome names an app until then. */
export function metApps(): readonly string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(MET_KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

export function useMeetsApp(chat: string | null): void {
  const app = chat ? homeOfId(chat) ?? ORCA_HOME : null;
  useEffect(() => {
    if (!app) return;
    const met = metApps();
    if (met.includes(app)) return;
    try { localStorage.setItem(MET_KEY, JSON.stringify([...met, app])); } catch { /* the welcome names the app again */ }
  }, [app]);
}

/** Where the one press starts a chat: the group's own workspace, the folder the app's tree names, else the workspace in
 *  use or the first one. Undefined while the app's tree has not come; null when it has no place. */
export function startPlace(tree: OrcaTree | null | undefined, workspace?: string | null): TreeStart | null | undefined {
  if (!tree) return undefined;
  const all = browseWorkspaces(tree.projects).map((entry) => entry.workspace);
  const own = workspace ? all.find((entry) => entry.id === workspace) : undefined;
  if (!own && tree.start) return tree.start;
  const found = own ?? all.find((entry) => entry.id === tree.sidebar?.activeWorkspace) ?? all[0];
  return found ? { worktreeId: found.id, name: found.name, path: found.path ?? '' } : null;
}

/** How long the message box of a chat that just opened may take to be ready for the cursor. */
const BOX_MS = 10_000;

/** The cursor in the new chat's message box, once it is there; never away from something the user went to meanwhile. */
function writeInBox(): () => void {
  const from = document.activeElement;
  const until = performance.now() + BOX_MS;
  let frame = 0;
  const look = () => {
    const now = document.activeElement;
    if (now && now !== from && now !== document.body && now.isConnected) return;
    const box = document.querySelector<HTMLTextAreaElement>('textarea.se-composer-textarea:not(:disabled)');
    if (box) box.focus();
    else if (performance.now() < until) frame = requestAnimationFrame(look);
  };
  frame = requestAnimationFrame(look);
  return () => cancelAnimationFrame(frame);
}

/** `lacks`: what wasn't there when the press asked; once it is, the sentence is over. */
type Trouble = Readonly<{ reason: string; solve: 'folder' | 'setup' | 'again'; lacks?: 'folder' | 'agent' }>;

export function Welcome({ workspace }: { workspace?: string | null }) {
  const app = usePickedHome();
  const { homes, loaded } = useHomes();
  const home = homes.find((row) => row.id === app);
  const ready = home?.state === 'connected' || home?.state === 'reconnecting';
  const tree = useCompanionValue((snapshot) => snapshot?.trees[app]);
  const lifecycle = useChatLifecycle();
  const [pressed, setPressed] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [first] = useState(metApps);
  const place = startPlace(tree, workspace);
  const placeId = place?.worktreeId;
  const launch = lifecycle?.launch;
  const latest = useRef(place);
  latest.current = place;
  // The press being served (0: none). What an earlier one, or another app's, still answers is dropped.
  const press = useRef(0);
  const began = useRef(0);
  const stop = useCallback((why: Trouble | null) => { press.current = 0; setTrouble(why); setPressed(false); }, []);

  useEffect(() => () => stop(null), [app, stop]);
  // What an earlier connection answered says nothing of the next one.
  useEffect(() => { if (!ready) setTrouble(null); }, [ready]);
  useEffect(() => { if (placeId) setTrouble((now) => (now?.lacks === 'folder' ? null : now)); }, [placeId]);
  useAskAgain(ready && trouble?.lacks === 'agent' && placeId ? placeId : null, workspaceAgentChoices, ({ agents }) => {
    if (agents.length) setTrouble((now) => (now?.lacks === 'agent' ? null : now));
  });
  // One press, one start: it waits here only while the app's tree is still on its way.
  useEffect(() => {
    const at = latest.current;
    const mine = press.current;
    if (!pressed || !mine || began.current === mine || at === undefined || !launch) return;
    began.current = mine;
    if (at === null) { stop({ reason: 'Choose a folder first', solve: 'folder', lacks: 'folder' }); return; }
    const failed = (reason: string) => {
      if (press.current === mine) stop({ reason: reasonForPeople(reason) ?? 'The chat didn’t start', solve: 'again' });
    };
    workspaceAgentChoices(at.worktreeId).then(({ agents, defaultAgent }) => {
      if (press.current !== mine) return;
      const agent = defaultAgent ?? agents[0];
      if (agent) launch({ ...at, app }, agent, { opened: writeInBox, failed });
      else stop({ reason: 'No app is connected', solve: 'setup', lacks: 'agent' });
    }, (error: unknown) => failed(error instanceof Error ? error.message : ''));
  }, [pressed, placeId, app, launch, stop]);

  if (!loaded) return null;
  if (!home) return <p className="font-body text-sm text-[var(--text-secondary)]">Choose a chat</p>;
  const step = !ready ? actionButton(home.action, home.name, home.step) : undefined;
  const addFolder = () => lifecycle?.startIn({ worktreeId: '', name: '', path: null, app });
  const said = ready ? trouble?.reason : home.reason || (home.state === 'starting' ? 'Connecting…' : undefined);
  // The headline, and the one sentence under it: a reason has the ask's place.
  const welcomes = ready && !first.includes(app);
  const none = ready && trouble?.solve === 'setup' ? trouble.reason : undefined;
  const sentence = none ? undefined : said || (welcomes ? ASK : undefined);
  const start = () => { press.current = ++presses; setTrouble(null); setPressed(true); };

  return (
    <section className="fm-line fm-welcome" role="status" aria-busy={pressed || undefined} data-welcome={app}>
      <div className="fm-welcome-words">
        <h2 className="fm-welcome-title">{none ?? (!ready ? home.name : welcomes ? `Welcome to ${home.name} in Fire.` : ASK)}</h2>
        {(step ? getLines({ ...home, reason: sentence }) : [sentence]).map((line) => line && <p key={line} className="fm-welcome-sentence">{line}</p>)}
      </div>
      <div className="fm-window-actions fm-welcome-actions">
        {!ready ? step && <button type="button" className={PRIMARY} data-welcome-step="" aria-label={step.full}
          onClick={() => void actOnHome(app, home.action!).catch((error: unknown) =>
            lifecycle?.notify?.(error instanceof Error ? error.message : String(error)))}>{step.label}</button>
          : trouble?.solve === 'folder' ? <button type="button" className={PRIMARY} data-welcome-folder="" onClick={addFolder}>Add project</button>
          : none ? <button type="button" className={PRIMARY} data-welcome-setup="" onClick={openSetup}>Connect</button>
            : <>
              {trouble && <button type="button" className={OTHER} data-welcome-folder="" onClick={addFolder}>Add project</button>}
              <button type="button" className={PRIMARY} data-welcome-new-chat="" disabled={pressed} onClick={start}>
                {pressed ? 'Starting…' : trouble ? 'Try again' : 'New chat'}</button>
            </>}
      </div>
    </section>
  );
}

let presses = 0;
const ASK = 'Want to start a chat?';
const OTHER = 'fm-overlay-control fm-overlay-control--prominent';
const PRIMARY = `${OTHER} fm-overlay-control--primary`;
