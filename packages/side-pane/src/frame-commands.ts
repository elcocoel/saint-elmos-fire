// Fire (new; the window as data): the frame's commands. What the rail's buttons, the
// panel's edge and the window's keys do is one list (@elmo/surface/commands): a click, a key and an agent's
// chats_panes_act run the same command here, by the same name. Herdr's names where Herdr has the same thing
// (layout.toggle/show/hide/resize, herdr-app docs/commands.md); ours otherwise. Each answers what it observed (`said`)
// and, when an agent asked, its undo puts the window back (beginChange). The shell (CompanionShell) hands its state in
// through `host()`, read at call time.
import type { CallContext, CapabilityAnswer, SurfaceAction } from '@elmo/surface/actions';
import { beginChange } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { pageArranger } from '@elmo/layout/arranger';
import { resizeNode, showNode, type NodeAnswer } from '@elmo/layout/node-commands';

export type SizeKey = 'panel-width' | 'panel-height' | 'tools-width';
export type FrameSection = { id: string; label: string; side: 'panel' | 'right' | 'settings' };
export type QuickAction = 'create-worktree' | 'delete-worktree' | 'new-terminal' | 'new-browser';
export const QUICK_ACTIONS: readonly QuickAction[] = ['create-worktree', 'delete-worktree', 'new-terminal', 'new-browser'];

/** What the frame shows and the shell's own ways to change it (the ones its buttons use). */
export type FrameHost = {
  label: string;
  /** The frame's keys work in this door (Fire's window): a key is declined where they never did. */
  keys: boolean;
  /** The panel's node in the layout, or null when the layout has no panel. */
  panelId: string | null;
  panelShown: boolean;
  showPanel: (shown: boolean) => void;
  panelAxis: 'row' | 'column';
  /** The kept sizes in px (absent: the layout's usual size). */
  size: (key: SizeKey) => number | undefined;
  resize: (key: SizeKey, px: number | undefined) => void;
  /** The workspace tools at the panes' right edge are on (Orca's right sidebar). */
  tools: boolean;
  sections: readonly FrameSection[];
  /** The section the panel shows, and the tool open on the right. */
  openSection: string | null;
  openTool: string | null;
  /** The panel's and the tools' picks, to put back. */
  sectionState: () => unknown;
  restoreSections: (state: unknown) => void;
  /** As the section's button or key: the panel shows it (again: the tree), or the tool opens (again: closes). */
  toggleSection: (id: string) => void;
  /** As sidebar.right.toggle: the tools close, or the last one opens. */
  toggleTools: () => void;
  /** As the search keys: Search opens and runs one of its quick actions; a reason when it can't now. */
  quickAction: (id: QuickAction) => string | null;
  /** The apps on the rail; null when this door picks no app (a click picks nothing). */
  apps: readonly { id: string; name: string; state: string; connecting: boolean }[] | null;
  app: string;
  /** As the app's logo: its chats in the panel, or its progress card while it connects. */
  selectApp: (id: string) => void;
  appState: () => unknown;
  restoreApp: (state: unknown) => void;
  connectCard: boolean;
  setConnectCard: (open: boolean) => void;
  appearanceMenu: boolean;
  setAppearanceMenu: (open: boolean) => void;
  /** The pairing window (null: this door has no phone pairing). */
  openPairing: (() => void) | null;
};

const idArg = { type: 'string', description: 'A layout node’s id (or its block) from layout.read (default: the panel’s).' };

/** Another node than the panel: the person's arrangement of the layout (@elmo/layout/node-commands), when
 *  this door keeps one; null leaves the call to the panel's own answer. */
function otherNode(host: FrameHost, id: unknown): string | null {
  const wanted = typeof id === 'string' ? id.trim() : '';
  return wanted && wanted !== host.panelId && wanted !== 'tools' && pageArranger() ? wanted : null;
}

function arranged(run: () => NodeAnswer, context: CallContext): CapabilityAnswer {
  const done = beginChange(context);
  const answer = run();
  const arranger = pageArranger();
  if (answer.changed && arranger) done(answer.label, () => arranger.setEdits(answer.before));
  return answer.answer;
}

function panelOf(host: FrameHost, id: unknown): string | CapabilityAnswer {
  if (!host.panelId) return fail('layout_node_unavailable', `${host.label}'s layout has no panel.`);
  const wanted = typeof id === 'string' && id.trim() ? id.trim() : host.panelId;
  if (wanted !== host.panelId) {
    return fail('layout_node_unavailable', `Only the panel (“${host.panelId}”) can be shown, hidden or sized from here for now; to move or drop another part, change the layout (layout.clone, then its file).`);
  }
  return wanted;
}

export function frameView(host: FrameHost) {
  const key: SizeKey = host.panelAxis === 'column' ? 'panel-height' : 'panel-width';
  return {
    panel: host.panelId ? { id: host.panelId, shown: host.panelShown, size: host.size(key) ?? 'usual' } : null,
    sections: { panel: host.openSection, right: host.openTool, available: host.sections },
    ...(host.tools ? { tools: { open: host.openTool, width: host.size('tools-width') ?? 'usual' } } : {}),
    ...(host.apps ? { app: host.app } : {}),
  };
}

export function frameCommands(host: () => FrameHost): SurfaceAction[] {
  const panelCommand = (name: 'layout.toggle' | 'layout.show' | 'layout.hide', words: string) =>
    action(name, `${words} a node of the window's layout (Herdr's ${name}): the panel (the default), as the rail's panel button and its key do, or any other node by its id or block from layout.read: a block closed is brought back where it was, and a tab in a stack is shown. The layout's file is not changed; undo puts it back.`, {
      id: idArg,
    }, [], (args, context) => {
      const now = host();
      if (context.key && !now.keys) return fail('unavailable', 'The frame keys are off in this window.');
      const other = otherNode(now, args.id);
      if (other) return arranged(() => showNode(pageArranger()!, name, other), context);
      const id = panelOf(now, args.id);
      if (typeof id !== 'string') return id;
      const was = now.panelShown;
      const next = name === 'layout.toggle' ? !was : name === 'layout.show';
      if (next === was) return ok({ said: `The panel is already ${was ? 'shown' : 'hidden'}.`, view: frameView(now) });
      const done = beginChange(context);
      now.showPanel(next);
      done(next ? 'showing the panel' : 'hiding the panel', () => host().showPanel(was));
      return ok({ said: next ? 'The panel is shown.' : 'The panel is hidden.', undo: 'undo' });
    });

  return [
    panelCommand('layout.toggle', 'Hide the shown, or show the hidden,'),
    panelCommand('layout.show', 'Show'),
    panelCommand('layout.hide', 'Hide'),

    action('layout.resize', "Size a node of the window's layout (Herdr's layout.resize), as dragging its edge does: the panel (its id, the default), \"tools\" (the workspace tools on the right), or any other node by its id or block from layout.read. px is the new width (or height, in a column); weight a share of what px-sized siblings leave; neither: the usual size comes back (the edge's double-click). The window keeps it within the layout's min and max. undo puts the size back.", {
      id: { type: 'string', description: 'A node’s id or block from layout.read (default: the panel), or "tools".' },
      px: { type: 'number', description: 'The size in px; left out (with no weight): the usual size.' },
      weight: { type: 'number', description: 'A share of what is left, beside weighted siblings (not for the panel or the tools).' },
    }, [], (args, context) => {
      const now = host();
      const other = otherNode(now, args.id);
      if (other) {
        const px = args.px === undefined ? undefined : Number(args.px);
        if (px !== undefined && (!Number.isFinite(px) || px < 0)) return fail('invalid_arguments', 'px is a size in pixels, 0 or more.');
        return arranged(() => resizeNode(pageArranger()!, other, px, args.weight === undefined ? undefined : Number(args.weight)), context);
      }
      if (args.weight !== undefined) return fail('invalid_arguments', 'The panel and the tools take px; weight is for the layout’s other nodes.');
      let key: SizeKey;
      if (args.id === 'tools') {
        if (!now.tools) return fail('layout_node_unavailable', 'The workspace tools are not in this window.');
        key = 'tools-width';
      } else {
        const id = panelOf(now, args.id);
        if (typeof id !== 'string') return id;
        key = now.panelAxis === 'column' ? 'panel-height' : 'panel-width';
      }
      const px = args.px === undefined ? undefined : Number(args.px);
      if (px !== undefined && (!Number.isFinite(px) || px < 0)) return fail('invalid_arguments', 'px is a size in pixels, 0 or more.');
      const was = now.size(key);
      const done = beginChange(context);
      now.resize(key, px === undefined ? undefined : Math.round(px));
      done(`sizing the ${key === 'tools-width' ? 'tools' : 'panel'}`, () => host().resize(key, was));
      const what = key === 'tools-width' ? 'The tools are' : 'The panel is';
      return ok({ said: px === undefined ? `${what} back to the usual size.` : `${what} ${Math.round(px)} px ${key === 'panel-height' ? 'high' : 'wide'}.`, undo: 'undo' });
    }),

    action('sections.toggle', "Open or close one of the app's sections, as its button on the rail or the tools' edge and its key do: section is its id from view.read's window.sections.available (search, tasks, explorer, source-control, checks…); one on the panel side fills the panel (again: back to the chats), one on the right opens beside the panes (again: closes), and one kept in Settings (side settings) opens its page there. Left out: the tools on the right close, or the last one opens again (the right sidebar's key). undo puts both back.", {
      section: { type: 'string', description: 'A section id from view.read (window.sections.available).' },
    }, [], (args, context) => {
      const now = host();
      if (context.key && !now.keys) return fail('unavailable', 'The frame keys are off in this window.');
      const wanted = typeof args.section === 'string' ? args.section.trim() : '';
      const section = wanted ? now.sections.find((s) => s.id === wanted || s.label.toLowerCase() === wanted.toLowerCase()) : undefined;
      if (wanted && !section) return fail('section_unavailable', `No section here is called “${wanted}”.`, { sections: now.sections });
      if (!section && !now.tools) return fail('section_unavailable', 'This window has no tools on the right; name a section.', { sections: now.sections });
      if (section?.side === 'settings') {
        now.toggleSection(section.id);
        return ok({ said: `Settings are open on ${section.label}.` });
      }
      const before = now.sectionState();
      const done = beginChange(context);
      if (section) now.toggleSection(section.id);
      else now.toggleTools();
      done(section ? `the section ${section.label}` : 'the tools', () => host().restoreSections(before));
      return ok({ said: section ? `Done: ${section.label}.` : 'Done: the tools on the right.', undo: 'undo' });
    }),

    action('search.quickAction', "Open Search and run one of its quick actions, as their keys do: create-worktree (a new workspace's form), delete-worktree (the current workspace's delete question), new-terminal or new-browser (in the current workspace). What it opens asks the user for anything it needs; undo closes Search.", {
      action: { type: 'string', enum: [...QUICK_ACTIONS], description: 'Which quick action.' },
    }, ['action'], (args, context) => {
      const now = host();
      if (context.key && !now.keys) return fail('unavailable', 'The frame keys are off in this window.');
      const id = String(args.action) as QuickAction;
      if (!QUICK_ACTIONS.includes(id)) return fail('invalid_arguments', `action is one of ${QUICK_ACTIONS.join(', ')}.`);
      const before = now.sectionState();
      const done = beginChange(context);
      const refused = now.quickAction(id);
      if (refused) return fail('unavailable', refused);
      done(`Search's ${id}`, () => host().restoreSections(before));
      return ok({ said: `Search is open on ${id}.`, undo: 'undo' });
    }),

    action('apps.select', "Show an app's chats in the panel, as its logo on the rail does (an app still connecting shows its progress instead). undo picks the app before.", {
      app: { type: 'string', description: "The app's name or id, from apps.list." },
    }, ['app'], (args, context) => {
      const now = host();
      if (!now.apps) return fail('unavailable', `${now.label} shows one app's chats; there is no app to pick here.`);
      const wanted = String(args.app).trim().toLowerCase();
      const app = now.apps.find((a) => a.id === wanted || a.name.toLowerCase() === wanted);
      if (!app) return fail('not_found', `No app on the rail is called ${String(args.app)}.`, { apps: now.apps.map((a) => a.name) });
      const before = now.appState();
      const done = beginChange(context);
      now.selectApp(app.id);
      done(`picking ${app.name}`, () => host().restoreApp(before));
      return ok({ said: app.connecting ? `${app.name}'s progress is open.` : `The panel shows ${app.name}'s chats.`, undo: 'undo' });
    }),

    toggleCommand('apps.add', "Open or close the + card on the rail: how to connect another agent's app (Orca again, when it's waiting).", 'the + card',
      () => host().connectCard, (open) => host().setConnectCard(open)),
    toggleCommand('appearance.menu', 'Open or close the Appearance menu on the rail (theme, mode); appearance.setTheme and appearance.setMode change them directly.', 'the Appearance menu',
      () => host().appearanceMenu, (open) => host().setAppearanceMenu(open)),

    action('phone.pair', 'Open the window that pairs a phone, as the rail’s phone button does. Opening it lets a phone on this network connect, so it is the user’s own.', {}, [], () => {
      const open = host().openPairing;
      if (!open) return fail('unavailable', 'This window has no phone pairing.');
      open();
      return ok({ said: 'Pairing is open.' });
    }, { userOnly: 'Only the user can pair a phone: opening pairing lets a phone on this network connect.' }),
  ];
}

/** A command that opens or closes one thing, with an undo that puts it back. */
export function toggleCommand(name: string, description: string, what: string, isOpen: () => boolean,
  setOpen: (open: boolean) => void, opts: { open?: boolean } = {}): SurfaceAction {
  return action(name, `${description} undo puts it back.`, {}, [], (_args, context: CallContext) => {
    const was = isOpen();
    const next = opts.open ?? !was;
    if (next === was) return ok({ said: `${capital(what)} is already ${was ? 'open' : 'closed'}.` });
    const done = beginChange(context);
    setOpen(next);
    done(`${next ? 'opening' : 'closing'} ${what}`, () => setOpen(was));
    return ok({ said: `${capital(what)} is ${next ? 'open' : 'closed'}.`, undo: 'undo' });
  });
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
