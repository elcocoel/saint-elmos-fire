// Fire (new; the window as data): the window's one list of commands, from the page's side.
// The registry (actions.ts) is the list: an agent reaches it through the engine's relay (chats_panes_act), and the frame's
// buttons and the keys run the same commands here, so whatever the user can do in the window an agent can do too, by
// the same name, and every new thing in the window is a command (a button carries data-command, a shortcut row its
// command; test/window-commands.test.tsx holds both to it).
//   runCommand(name, args)        a button or a key runs a command (origin 'page'); inside an agent's controls.* press
//                                 (asAgent) it stays the agent's, so a user-only command is refused there too
//   beginChange(context)          a command about to change the window: done(label, revert) records it for the door's
//                                 undo when an agent asked (the user's own clicks and keys are not undone by an agent)
//   provideView(key, read)        a part of the window's state for view.read (the panel, a section, a zoomed pane)
import type { CallContext, CapabilityAnswer } from './actions';
import { surfaceActions } from './actions';

let agentPressing = 0;

/** Runs `press` (a click or key an agent's controls.* action dispatches) as the agent's own. */
export function asAgent<T>(press: () => T): T {
  agentPressing += 1;
  try {
    return press();
  } finally {
    agentPressing -= 1;
  }
}

/** A button or a key runs a command from the window's list. A failure is said on the page by the caller, if at all. */
export function runCommand(name: string, args: Record<string, unknown> = {}): Promise<CapabilityAnswer> {
  return surfaceActions.execute({ operation: 'invoke', action: name, arguments: args, origin: agentPressing ? 'agent' : 'page' });
}

/** runCommand, answered at once when the command answers at once (a button that falls back when nothing took it). */
export function runCommandNow(name: string, args: Record<string, unknown> = {}): CapabilityAnswer | Promise<CapabilityAnswer> {
  return surfaceActions.executeNow({ operation: 'invoke', action: name, arguments: args, origin: agentPressing ? 'agent' : 'page' });
}

/** Runs another command as part of this call (the same origin, and the same key): a command that hands its key on. */
export function runCommandFor(name: string, args: Record<string, unknown>, context: CallContext): CapabilityAnswer | Promise<CapabilityAnswer> {
  return surfaceActions.executeNow({ operation: 'invoke', action: name, arguments: args, origin: context.origin, key: context.key });
}

/** A button's command, for its props: `data-command` (what the window-commands test reads) and the click. */
export function commandButton(name: string, args: Record<string, unknown> = {}) {
  return { 'data-command': name, onClick: () => { void runCommand(name, args); } };
}

/** `hid`: the chats the change hid, which undo shows again (the door's own way, as chats.hide's). */
export type ChangeDone = (label: string, revert?: () => unknown, changes?: { hid?: string[] }) => void;
type ChangeSink = { begin: (panes: boolean) => ChangeDone };
let sink: ChangeSink | null = null;

/** The door's undo (door-actions.ts makeDoorActions) takes the changes commands record. */
export function setChangeSink(next: ChangeSink): () => void {
  sink = next;
  return () => { if (sink === next) sink = null; };
}

/** Before a command changes the window: `done(label, revert)` afterwards records it for undo, when an agent asked.
 *  `panes: true` when the command changes the panes (a tab, a workspace's chat in front): undo puts the panes back as
 *  they were first, then runs `revert`. Otherwise undo leaves the panes as they are now (a later drag stays). */
export function beginChange(context: CallContext, options: { panes?: boolean } = {}): ChangeDone {
  if (context.origin !== 'agent' || !sink) return () => {};
  return sink.begin(options.panes === true);
}

const views = new Map<string, () => unknown>();

/** Adds a part of the window's state to view.read while mounted; returns its removal. */
export function provideView(key: string, read: () => unknown): () => void {
  views.set(key, read);
  return () => { if (views.get(key) === read) views.delete(key); };
}

/** The parts provided now, for view.read. */
export function providedViews(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, read] of views) {
    try {
      out[key] = read();
    } catch {
      // a part that can't be read now is left out
    }
  }
  return out;
}
