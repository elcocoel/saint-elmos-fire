// fire host file: what every door offers an agent, whatever its
// layout. Fire's first slice (packages/fire-floor/src/FireSurface.tsx) is the source; these are its door-agnostic actions, so
// any other app on this engine offers the same ones. Each runs through the owner a click uses (the chat lifecycle's hide, show
// and close; the voice settings and picker controls; the engine's roles), then answers one short observed sentence
// (`said`), the screen as it now is (`view`) and, for a change, `undo`. A door supplies its own
// placement through DoorHooks (Fire: the split panes; another app: the side panel's selection) and adds its own actions
// (Fire: panes.*) with the kit.
//   view.read · chats.open/hide/show/close/rename · chats.showOnly · chats.workersOf · chats.openCoordinator ·
//   roles.set/forget · undo · voice.openSettings/closeSettings/pickBox/pickVoice
//   chats.start · appearance.read/setTheme/setMode · themes.save/remove
//   (the theme skill, connect/THEMES.md). Calls arriving while another is still in
//   flight are undone together; sequential calls stay separate.
// Who runs whom is the engine's crew (GET /api/crew: Orca's own orchestration records first, the user's words last,
// each with its source), so "show me X's workers", "talk to the coordinator" and "only the coordinators" read the same
// relationship the side panel nests by.
import { shell } from '../../hud/src/shell';
import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { allChats, allHelperChats, allHiddenChats, fetchTree, rowState, STATE_WORDS, type OrcaTree, type PlacedChat } from '@elmo/orca-client/orca-tree';
import { connectedHomes, fetchHomes, ORCA_HOME, pickedHome, pickHome } from '@elmo/orca-client/homes';
import { showChat } from '@elmo/orca-client/hidden-chats-api';
import { managerOf, workersOf, type CrewSnapshot } from '@elmo/orca-client/crew';
import { startChat, workspaceAgentChoices } from '@elmo/orca-client/chat-lifecycle-api';
import { appearanceNow, madeThemes, removeMadeTheme, saveMadeTheme } from '@elmo/ui/made-themes-page';
import { systemWord } from '@elmo/ui/client-platform';
import settingsManifest from '@/settings/manifest/constellation-settings.manifest.json';
import type { SettingsManifest } from '@/settings/manifest';
import { applyAppearance } from '@/lib/appearance/useAppearanceMode';
import type { CallContext, CapabilityAnswer, SurfaceAction } from './actions';
import { currentSurfaceBurst, keyboardAtCallStart } from './bridge';
import { putKeyboardAt, type KeyboardPlace } from './keyboard-place';
import { providedViews, setChangeSink } from './commands';
import { action, fail, ok, type Prop } from './command-kit';

export { action, fail, ok, type Prop };

/** The roster's catalog (theme-catalog.ts), as the appearance controller reads it; made themes join it at run time. */
const manifest = settingsManifest as unknown as SettingsManifest;


export type DoorHooks<Snap> = {
  /** The door's name, as the engine knows it ('fire', or another app's). */
  door: string;
  /** The door's name in a sentence ('Fire'). */
  label: string;
  tree: () => OrcaTree | null;
  refreshTree: () => Promise<void>;
  lifecycle: () => ChatLifecycle | null;
  /** Show a chat in front in this door (Fire: where it is, else in `place` or the focused pane). */
  bringToFront: (sessionId: string, place: string | null) => void;
  inFront: (sessionId: string) => boolean;
  /** Where a chat shows, for a sentence ("in pane 2"), or ''. */
  whereIs: (sessionId: string) => string;
  /** The door's own part of view.read (Fire: layout and panes). */
  layoutView: () => Record<string, unknown>;
  /** Each chat's place for view.read (Fire: its pane number). */
  chatPlace: (sessionId: string) => Record<string, unknown>;
  /** The door's layout, for undo. */
  snapshot: () => Snap;
  restore: (snap: Snap) => void;
  /** Where voice and typing go after an arrangement (Fire: the focused pane's chat), and where the lane is now. A door
   *  without its own voice target leaves these out, and its sentences don't mention the voice. */
  voiceTarget?: () => string | null;
  laneOn?: () => string | null;
  /** chats.open's optional place (Fire: a pane). */
  place?: { arg: Prop; resolve: (value: unknown) => string | null | CapabilityAnswer };
  /** A title for an id that is not a chat (Fire: a file tab). */
  titleFallback?: (id: string) => string | null;
};

type Appearance = { themeId: string; mode: string };
/** A made theme as it was before a change: its file's JSON, or null when the change made it. */
type ThemeBefore = { id: string; before: unknown | null };
type Undo<Snap> = {
  label: string; snap: Snap; hid: string[]; showed: string[];
  /** Chats this change started: undo hides them (they keep running in their app). */
  started: string[];
  /** The theme and mode before the change, when it changed them. */
  appearance?: Appearance;
  themes: ThemeBefore[];
  labels: string[];
  burst?: symbol;
  /** The app picked on the rail before this change opened a chat of another app: undo picks it again. */
  home?: string;
  /** What a command outside these actions put back (commands.ts beginChange: the panel, a section, a workspace). */
  reverts: (() => unknown)[];
  /** Only commands that leave the panes alone are in it: undo doesn't put the panes back (a drag since then stays). */
  paneless?: boolean;
  /** Where the user's keyboard was when the change began (keyboard-place.ts; null: nowhere): undo puts it back there. */
  keyboard?: KeyboardPlace | null;
};
type Extra = { started?: string[]; appearance?: Appearance; themes?: ThemeBefore[]; revert?: () => unknown; paneless?: boolean };
type Role = CrewSnapshot;

const SETTLE_MS = 8_000;
const STEP_MS = 100;
/** At most this many chats in one chats.start (each is an agent running in its app). */
export const MAX_START = 200;
/** How many chats start at once. */
const START_TOGETHER = 4;
const THEME_GUIDE = '/connect/THEMES.md (installed at ~/.fire/connect/THEMES.md)';

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(check: () => boolean, ms = SETTLE_MS): Promise<boolean> {
  for (let waited = 0; waited <= ms; waited += STEP_MS) {
    if (check()) return true;
    await sleep(STEP_MS);
  }
  return check();
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const isAnswer = (value: unknown): value is CapabilityAnswer => !!value && typeof value === 'object' && 'ok' in value && 'code' in value;
const text = (element: Element | null | undefined) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
const visible = (element: Element | null): element is HTMLElement => !!element && (element as HTMLElement).getClientRects().length > 0;

/** An action with Fire's schema check: no unknown argument, every required one present. */

export const chatArg: Prop = { type: 'string', description: 'A chat title (or a fragment naming one chat) or its id, from view.read.' };
export const chatsArg: Prop = { type: ['array', 'string'], items: { type: 'string' }, description: 'Chat titles or ids, from view.read (one chat may be a string).' };

/** The door-agnostic actions, and the kit a door's own actions use. `undos` is the door's undo stack (kept by the caller). */
export function makeDoorActions<Snap>(hooks: DoorHooks<Snap>, undos: { current: Undo<Snap>[] }) {
  const hidden = () => allHiddenChats(hooks.tree());
  const hiddenIds = () => new Set(hidden().map((chat) => chat.sessionId));
  const listed = () => {
    const ids = hiddenIds();
    return allChats(hooks.tree()).filter((chat) => !ids.has(chat.sessionId));
  };
  // An app's own helpers are no rows of the list; one is still named by its chat, when no listed chat has that name.
  const helpers = () => allHelperChats(hooks.tree());
  const byId = (id: string) => [...listed(), ...hidden(), ...helpers()].find((chat) => chat.sessionId === id);
  const titleOf = (id: string | null | undefined) => (id ? (byId(id)?.title ?? hooks.titleFallback?.(id) ?? id) : null);
  const lifecycle = () => {
    const value = hooks.lifecycle();
    if (!value) throw new Error('The chat lifecycle is not mounted on this page.');
    return value;
  };

  // Who is a coordinator and who works for whom (engine: GET /api/crew, Orca's records then the
  // user's words; each says its source). Named roles are written through /api/roles and read back here.
  let roles: Record<string, Role> = {};
  async function loadRoles(): Promise<Record<string, Role>> {
    try {
      const response = await fetch('/api/crew');
      if (response.ok) roles = ((await response.json()) as { chats?: Record<string, Role> }).chats ?? {};
    } catch {
      // the last crew read stays
    }
    return roles;
  }
  async function postRoles(path: string, body: unknown): Promise<string | null> {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const answer = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!response.ok || answer.ok === false) return answer.error || 'That didn’t work';
    await loadRoles();
    return null;
  }
  // Orca's words: a coordinator is a manager (it manages someone, or the user named it one); a worker is managed.
  const isRole = (id: string, role: 'coordinator' | 'worker') => roles[id]?.role === (role === 'coordinator' ? 'manager' : 'worker');
  const managerId = (id: string) => managerOf(roles[id]);
  const workerIds = (id: string) => workersOf(roles[id]);
  /** Who says this chat's line: its own manager row when it is a worker, else its managing rows. */
  const lineSource = (id: string) => {
    const snap = roles[id];
    const rows = snap?.role === 'worker' ? snap.sections.managedBy : snap?.sections.managing ?? [];
    return rows.length ? (rows.every((r) => r.source === 'user') ? 'user' : 'home') : snap?.role ? 'user' : null;
  };
  const sourceWords = (id: string) => (lineSource(id) === 'home' ? 'Orca says so' : lineSource(id) === 'user' ? 'as you named it' : '');

  function brief(chat: PlacedChat) {
    return {
      id: chat.sessionId,
      title: chat.title,
      agent: chat.agent,
      state: STATE_WORDS[rowState(chat)],
      working: chat.state === 'working',
      workspace: chat.workspace.name,
      ...hooks.chatPlace(chat.sessionId),
      hidden: !!chat.inHiddenFold,
      // Orca's crew shape: manager | worker | null, whom it works for, its workers, its peers, and who says so.
      role: roles[chat.sessionId]?.role ?? null,
      worksFor: managerId(chat.sessionId) ? titleOf(managerId(chat.sessionId)) : null,
      workers: workerIds(chat.sessionId).map((id) => titleOf(id)),
      talkingWith: (roles[chat.sessionId]?.sections.talkingWith ?? []).map((row) => row.label),
      roleSource: lineSource(chat.sessionId),
      task: roles[chat.sessionId]?.sections.managedBy[0]?.task?.title ?? null,
    };
  }

  /** The chats a name picks out of a pool: by id or exact title, else those whose title holds it; each chat once. */
  function matching<T>(pool: readonly T[], chatOf: (item: T) => PlacedChat, query: string): T[] {
    const wanted = query.trim().toLowerCase();
    const usable = pool.filter((item) => chatOf(item).selectable);
    const exact = usable.filter((item) => chatOf(item).sessionId.toLowerCase() === wanted || chatOf(item).title.trim().toLowerCase() === wanted);
    const found = exact.length ? exact : usable.filter((item) => chatOf(item).title.toLowerCase().includes(wanted));
    return [...new Map(found.map((item) => [chatOf(item).sessionId, item])).values()];
  }

  /** A chat by id, exact title, or a title fragment that names one chat. Only chats this door may operate. */
  function resolve(query: unknown, scope: 'listed' | 'hidden' | 'any' = 'any'): PlacedChat | CapabilityAnswer {
    if (typeof query !== 'string' || !query.trim()) return fail('invalid_arguments', 'Name the chat by its title or id.');
    const pool = scope === 'listed' ? listed() : scope === 'hidden' ? hidden() : [...listed(), ...hidden()];
    const named = matching(pool, (chat) => chat, query);
    const unique = named.length || scope !== 'any' ? named : matching(helpers(), (chat) => chat, query);
    if (unique.length === 1) return unique[0]!;
    if (!unique.length) return fail('chat_unavailable', `No ${scope === 'hidden' ? 'hidden ' : ''}chat here is called “${query}”. Read the view for the chats on screen.`);
    return fail('chat_ambiguous', `“${query}” names ${unique.length} chats; name one.`, { candidates: unique.map(brief) });
  }

  /** The app picked before a chat of another app was brought here, for the next remembered change's undo. */
  let switchedFrom: string | null = null;

  /** A chat by name in any connected app, not only the one picked on the rail (a user asking for a chat by name
   *  doesn't know or care which app it is in). The same rule as resolve, over every app's chats;
   *  several answer chat_ambiguous, each candidate with its app. A chat of another app: that app is picked on the rail
   *  (its own panes, per-app memory) and the chat is returned once its tree is here; undo picks the first app again. */
  async function reach(query: unknown): Promise<PlacedChat | CapabilityAnswer> {
    switchedFrom = null; // only this call's switch goes with the change it is part of
    if (typeof query !== 'string' || !query.trim()) return fail('invalid_arguments', 'Name the chat by its title or id.');
    const here = pickedHome();
    const pool: { home: string; chat: PlacedChat }[] = [...listed(), ...hidden()].map((chat) => ({ home: here, chat }));
    const helping = helpers().map((chat) => ({ home: here, chat }));
    let names: Record<string, string> = {};
    try {
      const apps = connectedHomes((await fetchHomes()).homes);
      names = Object.fromEntries(apps.map((app) => [app.id, app.name]));
      const others = await Promise.all(apps.filter((app) => app.id !== here).map(async (app) => {
        try {
          const tree = await fetchTree(fetch, app.id === ORCA_HOME ? undefined : app.id);
          helping.push(...allHelperChats(tree).map((chat) => ({ home: app.id, chat })));
          return [...allChats(tree), ...allHiddenChats(tree)].map((chat) => ({ home: app.id, chat }));
        } catch {
          return []; // an app that doesn't answer now: its chats can't be named this time
        }
      }));
      pool.push(...others.flat());
    } catch {
      // the apps can't be listed now: the picked app's chats alone
    }
    const named = matching(pool, (item) => item.chat, query);
    const unique = named.length ? named : matching(helping, (item) => item.chat, query);
    if (!unique.length) return fail('chat_unavailable', `No chat in any connected app is called “${query}”. Read the view for the chats on screen.`);
    if (unique.length > 1) {
      return fail('chat_ambiguous', `“${query}” names ${unique.length} chats; name one.`,
        { candidates: unique.map(({ home, chat }) => ({ ...brief(chat), app: names[home] ?? home })) });
    }
    const { home, chat } = unique[0]!;
    if (home === here) return chat;
    pickHome(home);
    await hooks.refreshTree();
    if (!await until(() => !!byId(chat.sessionId))) return fail('not_applied', `${names[home] ?? home}'s chats did not come up, so ${chat.title} isn't here yet.`);
    await sleep(STEP_MS); // the picked app's own panes follow its tree
    switchedFrom = here;
    return byId(chat.sessionId)!;
  }

  function resolveMany(values: unknown, scope: 'listed' | 'hidden' | 'any'): PlacedChat[] | CapabilityAnswer {
    if (typeof values === 'string') values = [values]; // one chat named as a string
    if (!Array.isArray(values) || !values.length) return fail('invalid_arguments', 'Name at least one chat.');
    const out: PlacedChat[] = [];
    for (const value of values) {
      const chat = resolve(value, scope);
      if (isAnswer(chat)) return chat;
      if (!out.some((c) => c.sessionId === chat.sessionId)) out.push(chat);
    }
    return out;
  }

  function openOverlays() {
    const menu = document.querySelector('[role="menu"]');
    return {
      voiceSettings: visible(document.querySelector('.se-voice-settings-surface')),
      voicePicker: visible(document.querySelector('.fm-popover--voice')),
      stopAndCloseQuestion: visible(document.querySelector('.fm-close-confirm')),
      menu: visible(menu) ? (menu.getAttribute('aria-label') || text(menu).slice(0, 80)) : null,
      newChatDialog: visible(document.querySelector('[role="dialog"][aria-label*="chat" i]')),
    };
  }

  function view() {
    const target = hooks.voiceTarget?.() ?? null;
    return {
      ...providedViews(), // the frame's parts (window, workspaces, floor): never in place of the fields below
      door: hooks.door,
      ...hooks.layoutView(),
      ...(hooks.voiceTarget ? { voiceAndTyping: { goTo: titleOf(target), chatId: target, laneOn: titleOf(hooks.laneOn?.() ?? null) } } : {}),
      chats: listed().filter((chat) => chat.selectable).map(brief),
      hidden: hidden().map(brief),
      open: openOverlays(),
      appearance: appearanceView(),
    };
  }

  /** One change, for undo. Calls arriving while an earlier call is in flight join it: the earliest layout, theme and theme files
   *  come back, and what each step hid, showed or started is undone (a chat hidden and shown again nets to nothing). */
  const remember = (label: string, before: Snap, hid: string[] = [], showed: string[] = [], extra: Extra = {}) => {
    const burst = currentSurfaceBurst();
    const last = undos.current.at(-1);
    const home = switchedFrom;
    switchedFrom = null;
    if (last && burst && last.burst === burst) {
      last.home ??= home ?? undefined;
      for (const id of hid) {
        if (last.showed.includes(id)) last.showed = last.showed.filter((x) => x !== id);
        else if (!last.hid.includes(id)) last.hid.push(id);
      }
      for (const id of showed) {
        if (last.hid.includes(id)) last.hid = last.hid.filter((x) => x !== id);
        else if (!last.showed.includes(id)) last.showed.push(id);
      }
      last.started.push(...(extra.started ?? []));
      if (extra.revert) last.reverts.push(extra.revert);
      if (!extra.paneless) last.paneless = false;
      last.appearance ??= extra.appearance;
      for (const theme of extra.themes ?? []) if (!last.themes.some((t) => t.id === theme.id)) last.themes.push(theme);
      last.labels.push(label);
      last.label = last.labels.length <= 3 ? last.labels.join(', ') : `${last.labels.slice(0, 2).join(', ')} and ${last.labels.length - 2} more`;
      return;
    }
    const keyboard = keyboardAtCallStart();
    undos.current.push({ label, labels: [label], snap: before, hid, showed, started: extra.started ?? [], appearance: extra.appearance, themes: extra.themes ?? [], burst, reverts: extra.revert ? [extra.revert] : [], ...(extra.paneless ? { paneless: true } : {}), ...(home ? { home } : {}), ...(keyboard !== undefined ? { keyboard } : {}) });
    if (undos.current.length > 20) undos.current.shift();
  };

  async function settleVoice() {
    if (!hooks.voiceTarget) return;
    await until(() => {
      const target = hooks.voiceTarget!();
      return !target || hooks.laneOn?.() === target;
    }, 4_000);
  }

  function voiceLine() {
    if (!hooks.voiceTarget) return '';
    const goTo = titleOf(hooks.voiceTarget());
    return goTo ? ` Voice is on ${goTo}.` : ' No chat has the voice.';
  }

  async function hideChats(ids: string[]) {
    for (const id of ids) lifecycle().hide?.(id);
    const seen = await until(() => ids.every((id) => hiddenIds().has(id)));
    await settleVoice();
    return seen;
  }

  /** A chat shown again reaches the panes' own list of chats a moment later; until it does, the panes' tidy-up can drop
   *  its tab and add it back at the end. Holds the panes as they were until the chats are listed and the panes stay. */
  async function keepPanes(snap: Snap, shown: string[]) {
    const same = () => {
      const now = hooks.snapshot();
      if (!now || typeof now !== 'object' || !snap || typeof snap !== 'object') return true;
      return Object.keys(now).every((key) => JSON.stringify((now as Record<string, unknown>)[key]) === JSON.stringify((snap as Record<string, unknown>)[key]));
    };
    for (let waited = 0, steady = 0; waited <= SETTLE_MS && steady < 10; waited += STEP_MS) {
      await sleep(STEP_MS);
      if (!same()) { hooks.restore(snap); steady = 0; }
      else if (shown.every((id) => listed().some((chat) => chat.sessionId === id))) steady += 1;
    }
  }

  async function showChats(ids: string[]) {
    for (const id of ids) await showChat(id);
    await hooks.refreshTree();
    return until(() => ids.every((id) => !hiddenIds().has(id)));
  }

  const where = (id: string) => {
    const words = hooks.whereIs(id);
    return words ? `, ${words}` : '';
  };

  // Commands outside these actions (the frame's: the panel, sections, workspaces, tabs) record their changes here, so one
  // undo reverses whatever an agent did last, whichever command did it (commands.ts beginChange).
  setChangeSink({ begin: (panes) => {
    const before = hooks.snapshot();
    return (label, revert, changes) => remember(label, before, changes?.hid ?? [], [], { revert, paneless: !panes });
  } });

  const actions: SurfaceAction[] = [
    ...(['hud.show', 'hud.hide', 'hud.toggle'] as const).map(type =>
      action(type, `${type.split('.')[1]} the floating HUD. Optionally name its chat.`, { chat: chatArg }, [], async args => {
        const host = shell();
        if (!host?.capabilities.includes(type)) return fail('shell_unavailable', 'needs the Fire app');
        const chat = args.chat === undefined ? undefined : type === 'hud.hide' ? resolve(args.chat) : await reach(args.chat);
        if (isAnswer(chat)) return chat;
        if (chat && type !== 'hud.hide') {
          if (hiddenIds().has(chat.sessionId) && !await showChats([chat.sessionId])) {
            return fail('not_applied', `${chat.title} is still hidden.`);
          }
          hooks.bringToFront(chat.sessionId, null);
          if (!await until(() => hooks.inFront(chat.sessionId) && (!hooks.laneOn || hooks.laneOn() === chat.sessionId))) {
            return fail('not_applied', `The voice and typing have not reached ${chat.title}.`);
          }
        }
        const result = await host.send({ type, ...(chat && { chat: chat.sessionId }) });
        return ok({ said: result.visible ? 'The HUD is open.' : 'The HUD is hidden.', ...result });
      })),
    action('read_window_below', 'Identify the frontmost app and the window directly underneath the HUD or the main window. Returns app, title when available, and bounds.', {}, [], async () => {
      const host = shell();
      if (!host?.capabilities.includes('hud.readWindowBelow')) return fail('shell_unavailable', 'needs the Fire app');
      try { return ok(await host.send({ type: 'hud.readWindowBelow' })); }
      catch (error) { return fail('window_unavailable', error instanceof Error ? error.message : String(error)); }
    }),
    action('view.read', `What this ${hooks.label} window shows now: ${hooks.place ? 'its panes (numbered from the first, left or top) and their tabs, which pane has focus and which chat voice and typing go to, ' : 'the chat in front, '}every chat listed here with its state, the hidden chats (still running), and what is open (Voice settings, the voice picker, a menu, the stop-and-close question). Each chat says its role in Orca's words (manager, worker, or null when nothing says), whom it works for, its workers, its peers (talkingWith), and who says so (home: Orca's own records of who started whom; user: what the user named). Read it before acting and to check a result.`, {}, [], async () => {
      await loadRoles();
      return ok(view());
    }),

    action('chats.open', `Show a chat in front${hooks.voiceTarget ? ' and give it the voice' : ''}${hooks.place ? ': where it already is, else in the named pane, else in the focused pane' : ''}. A hidden chat is shown again first.`,
      hooks.place ? { chat: chatArg, pane: hooks.place.arg } : { chat: chatArg }, ['chat'], async (args) => {
        const chat = await reach(args.chat);
        if (isAnswer(chat)) return chat;
        const place = hooks.place ? hooks.place.resolve(args.pane) : null;
        if (isAnswer(place)) return place;
        const before = hooks.snapshot();
        const wasHidden = hiddenIds().has(chat.sessionId);
        if (wasHidden) await showChats([chat.sessionId]);
        hooks.bringToFront(chat.sessionId, place);
        const shown = await until(() => hooks.inFront(chat.sessionId), 2_000);
        await settleVoice();
        remember(`open ${chat.title}`, before, [], wasHidden ? [chat.sessionId] : []);
        return shown
          ? ok({ said: `${chat.title} is in front${where(chat.sessionId)}.${voiceLine()}`, undo: 'undo', view: view() })
          : fail('not_applied', `${chat.title} did not come to the front.`, { view: view() });
      }),

    action('chats.hide', `Hide chats in ${hooks.label}: they leave ${hooks.place ? 'the panes and ' : ''}the chat list and keep running (nothing is stopped or sent). For “get these out of my face”. chats.show or undo brings them back.`, { chats: chatsArg }, ['chats'], async (args) => {
      const chats = resolveMany(args.chats, 'listed');
      if (isAnswer(chats)) return chats;
      const before = hooks.snapshot();
      const ids = chats.map((chat) => chat.sessionId);
      const seen = await hideChats(ids);
      const nowHidden = hidden().filter((chat) => ids.includes(chat.sessionId));
      const running = nowHidden.filter((chat) => chat.state === 'working');
      remember(`hide ${plural(ids.length, 'chat')}`, before, nowHidden.map((chat) => chat.sessionId));
      const said = `${plural(nowHidden.length, 'chat')} hidden in ${hooks.label}${running.length ? `, ${running.length === nowHidden.length ? 'still' : `${running.length}`} running` : ''}.${voiceLine()}`;
      return seen
        ? ok({ said, undo: 'undo', hidden: nowHidden.map(brief), view: view() })
        : fail('not_applied', `Only ${plural(nowHidden.length, 'chat')} of ${ids.length} came out of view.`, { said, hidden: nowHidden.map(brief), view: view() });
    }),

    action('chats.show', `Bring hidden chats back into ${hooks.label}’s list; the first comes to the front.`, { chats: chatsArg }, ['chats'], async (args) => {
      const chats = resolveMany(args.chats, 'hidden');
      if (isAnswer(chats)) return chats;
      const before = hooks.snapshot();
      const ids = chats.map((chat) => chat.sessionId);
      const seen = await showChats(ids);
      hooks.bringToFront(ids[0]!, null);
      await settleVoice();
      remember(`show ${plural(ids.length, 'chat')}`, before, [], ids);
      return seen
        ? ok({ said: `${plural(ids.length, 'chat')} back in view.${voiceLine()}`, undo: 'undo', view: view() })
        : fail('not_applied', 'Not every chat came back.', { view: view() });
    }),

    action('chats.close', `Stop and close a chat in its app (its history stays; it can be reopened). While the chat works the page asks the user first, and only the user can answer it (by voice: yes or no, or on screen): tell them, and do not try to click it.`, { chat: chatArg }, ['chat'], async (args) => {
      const chat = resolve(args.chat, 'any');
      if (isAnswer(chat)) return chat;
      const busy = ['working', 'blocked', 'waiting'].includes(chat.state);
      lifecycle().requestClose(chat.sessionId, null, chat.state);
      if (busy || (await until(() => openOverlays().stopAndCloseQuestion, 1_500))) {
        await until(() => openOverlays().stopAndCloseQuestion, 2_000);
        return ok({ asked: true, said: `${chat.title} is working, so ${hooks.label} is asking you: say yes to stop and close it, or no to keep it.`, view: view() });
      }
      const gone = await until(() => !listed().some((c) => c.sessionId === chat.sessionId));
      await settleVoice();
      return gone
        ? ok({ closed: true, said: `${chat.title} is closed; its history stays and it can be reopened.${voiceLine()}`, view: view() })
        : fail('not_applied', `${chat.title} is still listed.`, { view: view() });
    }),

    action('chats.rename', 'Rename a chat (its app’s own name for it: its tab, history and this list).', { chat: chatArg, title: { type: 'string', description: 'The new name.' } }, ['chat', 'title'], async (args) => {
      const chat = resolve(args.chat);
      if (isAnswer(chat)) return chat;
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      if (!title) return fail('invalid_arguments', 'Give the new name.');
      const response = await fetch(`/api/chats/${encodeURIComponent(chat.sessionId)}/rename`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }),
      });
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || body.ok === false) return fail('rename_refused', body.error || 'That didn’t work');
      const seen = await until(() => {
        void hooks.refreshTree();
        return byId(chat.sessionId)?.title === title;
      }, 6_000);
      return seen
        ? ok({ said: `Renamed to ${title}.`, title, view: view() })
        : ok({ said: `The app took the name ${title}; this list still shows ${byId(chat.sessionId)?.title ?? chat.title}.`, title, observed: byId(chat.sessionId)?.title ?? null });
    }),

    action('roles.set', 'Remember what the user said about who is who: chats that are coordinators, or chats that work for a coordinator. Kept for every door, so “only show the coordinators” works later without asking again.', {
      chats: chatsArg,
      role: { type: 'string', enum: ['coordinator', 'manager', 'worker'], description: 'What these chats are (a coordinator is a manager).' },
      coordinator: { ...chatArg, description: 'For workers: the chat they work for.' },
    }, ['chats', 'role'], async (args) => {
      const chats = resolveMany(args.chats, 'any');
      if (isAnswer(chats)) return chats;
      const role = args.role === 'coordinator' || args.role === 'manager' ? 'coordinator' : args.role === 'worker' ? 'worker' : null;
      if (!role) return fail('invalid_arguments', 'role is coordinator or worker.');
      let lead: PlacedChat | null = null;
      if (role === 'worker' && args.coordinator !== undefined) {
        const found = resolve(args.coordinator);
        if (isAnswer(found)) return found;
        lead = found;
      }
      const refused = await postRoles('/api/roles', { chats: chats.map((c) => c.sessionId), role, coordinator: lead?.sessionId });
      if (refused) return fail('roles_refused', refused);
      const names = chats.map((c) => c.title).join(', ');
      return ok({
        said: role === 'coordinator' ? `Remembered: ${names} ${chats.length === 1 ? 'is a coordinator' : 'are coordinators'}.`
          : `Remembered: ${names} ${chats.length === 1 ? 'works' : 'work'} for ${lead ? lead.title : 'a coordinator'}.`,
        view: view(),
      });
    }),

    action('roles.forget', 'Forget what was said about these chats’ roles.', { chats: chatsArg }, ['chats'], async (args) => {
      const chats = resolveMany(args.chats, 'any');
      if (isAnswer(chats)) return chats;
      const refused = await postRoles('/api/roles/forget', { chats: chats.map((c) => c.sessionId) });
      return refused ? fail('roles_refused', refused) : ok({ said: `Forgot the roles of ${chats.map((c) => c.title).join(', ')}.`, view: view() });
    }),

    action('chats.showOnly', `Only the coordinators in ${hooks.label}: hide every chat named a worker (they keep running) and leave the coordinators and the chats nobody named in view; or show everything hidden again. Answers the chats nobody named, so you can ask the user once what they are.`, {
      keep: { type: 'string', enum: ['coordinators', 'everything'], description: '“coordinators”, or “everything” to bring every hidden chat back.' },
    }, ['keep'], async (args) => {
      await loadRoles();
      const before = hooks.snapshot();
      if (args.keep === 'everything') {
        const ids = hidden().filter((c) => c.selectable).map((c) => c.sessionId);
        if (!ids.length) return ok({ said: 'Nothing is hidden here.', view: view() });
        await showChats(ids);
        await settleVoice();
        remember(`show ${plural(ids.length, 'chat')}`, before, [], ids);
        return ok({ said: `${plural(ids.length, 'chat')} back in view.${voiceLine()}`, undo: 'undo', view: view() });
      }
      if (args.keep !== 'coordinators') return fail('invalid_arguments', 'keep is coordinators or everything.');
      const visibleChats = listed().filter((c) => c.selectable);
      const workers = visibleChats.filter((c) => isRole(c.sessionId, 'worker'));
      const unnamed = visibleChats.filter((c) => !roles[c.sessionId]?.role);
      // The voice stays with a coordinator: if it is on a worker, the first coordinator in view comes to the front.
      const lead = visibleChats.find((c) => isRole(c.sessionId, 'coordinator'));
      const voiceChat = hooks.voiceTarget?.() ?? null;
      if (lead && voiceChat && isRole(voiceChat, 'worker')) hooks.bringToFront(lead.sessionId, null);
      const ids = workers.map((c) => c.sessionId);
      const seen = ids.length ? await hideChats(ids) : true;
      await settleVoice();
      if (ids.length) remember(`hide ${plural(ids.length, 'worker')}`, before, ids);
      const running = hidden().filter((c) => ids.includes(c.sessionId) && c.state === 'working').length;
      const ask = unnamed.length ? ` I don't know what ${unnamed.length === 1 ? 'this chat is' : 'these are'}: ${unnamed.map((c) => c.title).join(', ')}.` : '';
      const said = ids.length
        ? `${plural(ids.length, 'worker')} hidden in ${hooks.label}${running ? `, ${running} still running` : ''}.${voiceLine()}${ask}`
        : `No chat here is named a worker.${ask}`;
      return seen
        ? ok({ said, undo: ids.length ? 'undo' : undefined, hidden: workers.map(brief), unnamed: unnamed.map(brief), view: view() })
        : fail('not_applied', 'Not every worker came out of view.', { said, view: view() });
    }),

    action('chats.workersOf', 'Show a coordinator’s workers: who they are, what each is doing, and bring any hidden ones back into view. For “show me X’s workers”. Orca’s records say who started whom; otherwise what the user named.', { coordinator: chatArg }, ['coordinator'], async (args) => {
      await loadRoles();
      const lead = resolve(args.coordinator);
      if (isAnswer(lead)) return lead;
      const ids = workerIds(lead.sessionId).filter((id) => byId(id));
      if (!ids.length) {
        return ok({ said: `${lead.title} has no workers here${isRole(lead.sessionId, 'worker') ? `; it works for ${titleOf(managerId(lead.sessionId)) ?? 'another chat'}` : ''}.`, workers: [], view: view() });
      }
      const before = hooks.snapshot();
      const wereHidden = ids.filter((id) => hiddenIds().has(id));
      if (wereHidden.length) await showChats(wereHidden);
      if (wereHidden.length) remember(`show ${lead.title}'s workers`, before, [], wereHidden);
      const workers = ids.map((id) => byId(id)!).map(brief);
      const list = workers.map((w) => `${w.title} (${String(w.state).toLowerCase()})`).join(', ');
      return ok({
        said: `${lead.title} has ${plural(ids.length, 'worker')}: ${list}.${wereHidden.length ? ` ${plural(wereHidden.length, 'was', 'were')} hidden and ${wereHidden.length === 1 ? 'is' : 'are'} back.` : ''} ${sourceWords(ids[0]!) ? `(${sourceWords(ids[0]!)}.)` : ''}`.trim(),
        workers,
        undo: wereHidden.length ? 'undo' : undefined,
        view: view(),
      });
    }),

    action('chats.openCoordinator', 'Bring the coordinator to the front' + (hooks.voiceTarget ? ' and give it the voice' : '') + ': the coordinator of the named chat, else of the chat in front, else the one coordinator in view. For “talk to the coordinator”.', { chat: { ...chatArg, description: 'Whose coordinator (default: the chat in front).' } }, [], async (args) => {
      await loadRoles();
      let from: PlacedChat | null = null;
      if (args.chat !== undefined) {
        const found = resolve(args.chat);
        if (isAnswer(found)) return found;
        from = found;
      } else {
        const front = hooks.voiceTarget?.() ?? null;
        from = front ? byId(front) ?? null : null;
      }
      let leadId: string | null = null;
      if (from && isRole(from.sessionId, 'worker')) leadId = managerId(from.sessionId);
      else if (from && isRole(from.sessionId, 'coordinator')) leadId = from.sessionId;
      if (!leadId) {
        const inView = listed().filter((c) => c.selectable && isRole(c.sessionId, 'coordinator'));
        if (inView.length === 1) leadId = inView[0]!.sessionId;
        else if (inView.length > 1) return fail('coordinator_ambiguous', `There are ${inView.length} coordinators here; name one.`, { candidates: inView.map(brief) });
      }
      const lead = leadId ? byId(leadId) : undefined;
      if (!leadId || !lead) {
        return fail('coordinator_unavailable', leadId ? `The coordinator (${titleOf(leadId)}) is not open here.` : `No coordinator is known${from ? ` for ${from.title}` : ''}. Orca records one when a chat starts its workers with orca orchestration; or the user can name it (roles.set).`, { view: view() });
      }
      const before = hooks.snapshot();
      const wasHidden = hiddenIds().has(lead.sessionId);
      if (wasHidden) await showChats([lead.sessionId]);
      hooks.bringToFront(lead.sessionId, null);
      const shown = await until(() => hooks.inFront(lead.sessionId), 2_000);
      await settleVoice();
      remember(`open ${lead.title}`, before, [], wasHidden ? [lead.sessionId] : []);
      const of = from && from.sessionId !== lead.sessionId ? `, the coordinator of ${from.title}` : '';
      return shown
        ? ok({ said: `${lead.title} is in front${of}.${voiceLine()}`, undo: 'undo', view: view() })
        : fail('not_applied', `${lead.title} did not come to the front.`, { view: view() });
    }),

    action('undo', `Undo the last change made through these actions (calls made together are one change): ${hooks.place ? 'the panes come back as they were' : 'the view comes back as it was'}, chats it hid come back, chats it started are hidden (they keep running in their app), and a theme it made or changed goes back to how it was.`, {}, [], async () => {
      const last = undos.current.pop();
      if (!last) return fail('nothing_to_undo', 'Nothing done through these actions is left to undo.');
      const notes: string[] = [];
      const voiceWas = hooks.voiceTarget?.() ?? null;
      for (const theme of [...last.themes].reverse()) {
        try {
          if (theme.before) await saveMadeTheme(theme.before);
          else await removeMadeTheme(theme.id);
        } catch (error) {
          notes.push(`The theme ${theme.id} didn't go back: ${error instanceof Error ? error.message : String(error)}.`);
        }
      }
      if (last.appearance) applyAppearance(manifest, last.appearance);
      const started = last.started.filter((id) => listed().some((chat) => chat.sessionId === id));
      if (started.length) await hideChats(started);
      if (last.hid.length) await showChats(last.hid);
      if (last.showed.length) await hideChats(last.showed);
      await hooks.refreshTree();
      if (!last.paneless) {
        hooks.restore(last.snap);
        if (last.hid.length) await keepPanes(last.snap, last.hid);
      }
      // Then what the frame's commands put back (the panel, a section, the workspace picked before), in reverse order.
      for (const revert of [...last.reverts].reverse()) {
        try {
          await revert();
        } catch (error) {
          notes.push(`Part of it didn't go back: ${error instanceof Error ? error.message : String(error)}.`);
        }
      }
      if (last.home && last.home !== pickedHome()) {
        pickHome(last.home); // the change opened another app's chat: the app picked before comes back on the rail
        await hooks.refreshTree();
      }
      // And the keyboard where the user had it when the change began (the composer, a tab, a pane), or nowhere.
      if (last.keyboard !== undefined) await putKeyboardAt(last.keyboard);
      await settleVoice();
      const kept = started.length ? ` The ${plural(started.length, 'chat')} it started ${started.length === 1 ? 'is' : 'are'} hidden and still in ${started.length === 1 ? 'its' : 'their'} app; chats.close stops one.` : '';
      // The voice is said when the undo could have moved it (chats, another app), or did; a layout or panel undo says nothing of it.
      const touchedChats = started.length > 0 || last.hid.length > 0 || last.showed.length > 0 || !!last.home;
      const voice = touchedChats || (hooks.voiceTarget?.() ?? null) !== voiceWas ? voiceLine() : '';
      return ok({ said: `Undone: ${last.label}.${kept}${voice}${notes.length ? ` ${notes.join(' ')}` : ''}`, view: view() });
    }),

    ...appearanceActions(),
    ...startActions(),

    ...voiceActions(view, openOverlays),
  ];

  // ── Themes and the appearance ──

  function appearanceView() {
    const now = appearanceNow(manifest);
    const entry = themeEntries().find((t) => t.id === now.themeId);
    return { theme: entry?.name ?? now.themeId, themeId: now.themeId, mode: now.mode, made: !!entry?.made };
  }

  function themeEntries() {
    return (manifest.themeCatalog as unknown as { id: string; name?: string; made?: boolean; shipped?: boolean }[])
      .map((t) => ({ id: t.id, name: t.name ?? t.id, made: !!t.made && !t.shipped }));
  }

  function findTheme(query: unknown) {
    if (typeof query !== 'string' || !query.trim()) return fail('invalid_arguments', 'Name the theme (appearance.read lists them).');
    const wanted = query.trim().toLowerCase();
    const all = themeEntries();
    const exact = all.filter((t) => t.id === wanted || t.name.toLowerCase() === wanted);
    const found = exact.length ? exact : all.filter((t) => t.name.toLowerCase().includes(wanted) || t.id.includes(wanted));
    if (found.length === 1) return found[0]!;
    return fail(found.length ? 'theme_ambiguous' : 'theme_unavailable', found.length
      ? `“${query}” names ${found.length} themes: ${found.map((t) => t.name).join(', ')}.`
      : `No theme is called “${query}”. The themes are: ${all.map((t) => t.name).join(', ')}. To make one, themes.save (the guide: ${THEME_GUIDE}).`,
      { themes: all });
  }

  const modeWords = (mode: string) => (mode === 'system' ? `following ${systemWord('itself')}` : mode);

  function appearanceActions(): SurfaceAction[] {
    return [
      action('appearance.read', `The theme and mode ${hooks.label} shows now, and every theme there is: the shipped ones and the ones the user made (made: true).`, {}, [], () =>
        ok({ ...appearanceView(), themes: themeEntries(), modes: manifest.appearanceProjection.modes.map((m) => m.id) })),

      action('appearance.setTheme', `Show ${hooks.label} in a theme, from appearance.read's list: a shipped one or one the user made (the theme menu's own switch). undo puts the last one back.`, {
        theme: { type: 'string', description: 'The theme’s name or id.' },
      }, ['theme'], (args) => {
        const theme = findTheme(args.theme);
        if (isAnswer(theme)) return theme;
        const was = appearanceNow(manifest);
        if (was.themeId === theme.id) return ok({ said: `${hooks.label} is already in ${theme.name}.`, appearance: appearanceView() });
        applyAppearance(manifest, { themeId: theme.id });
        remember(`the ${theme.name} theme`, hooks.snapshot(), [], [], { appearance: was });
        return ok({ said: `${hooks.label} is in ${theme.name} now.`, undo: 'undo', appearance: appearanceView() });
      }),

      action('appearance.setMode', `Light, dark, or following ${systemWord('itself')} (system), in the theme shown.`, {
        mode: { type: 'string', enum: manifest.appearanceProjection.modes.map((m) => m.id), description: 'light, dark or system.' },
      }, ['mode'], (args) => {
        const mode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : '';
        if (!manifest.appearanceProjection.modes.some((m) => m.id === mode)) return fail('invalid_arguments', 'mode is light, dark or system.');
        const was = appearanceNow(manifest);
        if (was.mode === mode) return ok({ said: `${hooks.label} is already ${modeWords(mode)}.`, appearance: appearanceView() });
        applyAppearance(manifest, { mode });
        remember(`${modeWords(mode)} mode`, hooks.snapshot(), [], [], { appearance: was });
        return ok({ said: `${hooks.label} is ${modeWords(mode)} now.`, undo: 'undo', appearance: appearanceView() });
      }),

      action('themes.save', `Make a theme the user describes, or change one they made, and show it at once ("make a Coca-Cola theme", "now make it metallic"). The theme is the Theme Factory's own shape: {name, base (a shipped theme it starts from), from (what it came from), modes: {light, dark: {core, expressive, material}}}: colour roles, and a material (grain, brushed lines, sheen, edge light). The guide says which roles there are and what they draw: ${THEME_GUIDE}. It is kept for the user, so every door lists it after the shipped themes, which never change. Words stay readable: a colour that falls short moves by the smallest step, and the answer says what moved. Saving the same name again changes that theme. undo puts the last version back.`, {
        theme: { type: 'object', description: 'The theme (the guide has the shape and an example).' },
        show: { type: 'boolean', description: 'Show it now (default true).' },
        mode: { type: 'string', enum: manifest.appearanceProjection.modes.map((m) => m.id), description: 'Also switch to this mode.' },
      }, ['theme'], async (args) => {
        const before = hooks.snapshot();
        const was = appearanceNow(manifest);
        let saved: Awaited<ReturnType<typeof saveMadeTheme>>;
        try {
          saved = await saveMadeTheme(args.theme);
        } catch (error) {
          return fail('theme_not_saved', `The theme was not saved: ${error instanceof Error ? error.message : String(error)}`);
        }
        const show = args.show !== false;
        const mode = typeof args.mode === 'string' && manifest.appearanceProjection.modes.some((m) => m.id === args.mode) ? args.mode : undefined;
        if (show) applyAppearance(manifest, { themeId: saved.entry.id, ...(mode ? { mode } : {}) });
        remember(`the ${saved.entry.name} theme`, before, [], [], { appearance: was, themes: [{ id: saved.entry.id, before: saved.previous }] });
        const moved = saved.nudged.length
          ? ` To keep words readable I moved ${plural(saved.nudged.length, 'colour')} a little (nudged).`
          : '';
        return ok({
          said: `${saved.entry.name} is ${saved.previous ? 'changed' : 'made'}${show ? ` and on screen${mode ? `, ${modeWords(mode)}` : ''}` : ''}.${moved}`,
          id: saved.entry.id, theme: saved.theme, nudged: saved.nudged, notes: saved.notes, undo: 'undo', appearance: appearanceView(),
        });
      }),

      action('themes.remove', 'Remove a theme the user made (the shipped ones stay). If it is on screen, the default theme comes back. undo brings it back.', {
        theme: { type: 'string', description: 'The made theme’s name or id.' },
      }, ['theme'], async (args) => {
        const theme = findTheme(args.theme);
        if (isAnswer(theme)) return theme;
        if (!theme.made) return fail('theme_shipped', `${theme.name} is one of the shipped themes, which stay. Only themes the user made can be removed.`);
        const before = hooks.snapshot();
        const was = appearanceNow(manifest);
        const file = await fetch(`/api/themes/${encodeURIComponent(theme.id)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { theme?: unknown } | null;
        try {
          await removeMadeTheme(theme.id);
        } catch (error) {
          return fail('theme_not_removed', `${theme.name} was not removed: ${error instanceof Error ? error.message : String(error)}`);
        }
        remember(`removing ${theme.name}`, before, [], [], { appearance: was, themes: [{ id: theme.id, before: file?.theme ?? null }] });
        return ok({ said: `${theme.name} is removed.${was.themeId === theme.id ? ` ${hooks.label} is back in ${appearanceView().theme}.` : ''}`, undo: 'undo', themes: madeThemes().map((t) => t.name) });
      }),
    ];
  }

  // ── New chats ("open a hundred panes") ──

  function startActions(): SurfaceAction[] {
    return [
      action('chats.start', `Start new chats in their app, as the tab strip's "+" does: "count" of them (default 1, at most ${MAX_START}), in the folder of the chat named in "beside" (default: the chat in front, else the newest), with that place's default agent unless "agent" names another. Each opens ${hooks.place ? 'as a tab in the focused pane (panes.arrange lays many out, each in its own pane)' : 'in front'}. Each is a new agent in its app; it stays idle until someone talks to it. undo hides them (they keep running there; chats.close stops one).`, {
        count: { type: ['number', 'string'], description: `How many (1 to ${MAX_START}).` },
        beside: { ...chatArg, description: 'A chat whose folder (and app) the new chats start in (default: the chat in front).' },
        agent: { type: 'string', description: 'Which agent (default: the one that place starts by default).' },
        prompt: { type: 'string', description: 'A first message for each new chat: the user’s own, refused from an agent.' },
      }, [], async (args, context) => {
        if (args.prompt && context.origin !== 'page') {
          return fail('user_only', 'Only the user speaks into a chat. Start it without a prompt, and ask the user to send the first message.');
        }
        const wanted = Math.floor(Number(args.count ?? 1));
        if (!Number.isFinite(wanted) || wanted < 1) return fail('invalid_arguments', 'count is a number from 1.');
        const count = Math.min(wanted, MAX_START);
        let from: PlacedChat | null = null;
        if (args.beside !== undefined) {
          const found = resolve(args.beside);
          if (isAnswer(found)) return found;
          from = found;
        } else {
          const front = hooks.voiceTarget?.() ?? null;
          from = (front ? byId(front) : undefined)
            ?? listed().filter((c) => c.selectable).sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0))[0] ?? null;
        }
        const worktree = from?.workspace.id ?? hooks.tree()?.projects[0]?.workspaces[0]?.id ?? null;
        const place = from?.workspace.name ?? hooks.tree()?.projects[0]?.workspaces[0]?.name ?? '';
        if (!worktree) return fail('no_place', `There is no folder to start a chat in here yet: open the app, add a project, then try again.`);
        let agent: string;
        try {
          const { agents, defaultAgent } = await workspaceAgentChoices(worktree);
          const asked = typeof args.agent === 'string' ? args.agent.trim().toLowerCase() : '';
          const named = asked ? agents.find((a) => a.toLowerCase() === asked) ?? agents.find((a) => a.toLowerCase().includes(asked)) : undefined;
          if (asked && !named) return fail('agent_unavailable', `No agent here is called “${args.agent}”: ${agents.join(', ') || 'none'}.`, { agents });
          const pick = named ?? defaultAgent ?? agents[0];
          if (!pick) return fail('agent_unavailable', `No agent can start a chat in ${place || 'that folder'}.`);
          agent = pick;
        } catch (error) {
          return fail('agent_unavailable', error instanceof Error ? error.message : String(error));
        }
        const prompt = typeof args.prompt === 'string' && args.prompt.trim() ? args.prompt : null;
        const before = hooks.snapshot();
        const started: string[] = [];
        const errors: string[] = [];
        let next = 0;
        const worker = async () => {
          while (next < count) {
            next += 1;
            try {
              started.push(await startChat({ worktree, agent, prompt }));
            } catch (error) {
              errors.push(error instanceof Error ? error.message : String(error));
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(START_TOGETHER, count) }, worker));
        // Each opens as the "+" opens it, once the app's tree lists it.
        let asked = 0;
        const listedAll = await until(() => {
          if (Date.now() - asked > 1_000) { // the app's tree, at most once a second while they appear
            asked = Date.now();
            void hooks.refreshTree();
          }
          return started.every((id) => byId(id));
        }, Math.max(SETTLE_MS, started.length * 400));
        for (const id of started) if (byId(id)) hooks.bringToFront(id, null);
        await settleVoice();
        if (started.length) remember(`starting ${plural(started.length, 'chat')}`, before, [], [], { started });
        const capped = wanted > count ? ` (${wanted} asked; ${MAX_START} is the most at once)` : '';
        const failed = errors.length ? ` ${plural(errors.length, 'chat')} didn't start: ${[...new Set(errors)].join('; ')}.` : '';
        const shown = listedAll ? '' : ' Some are still opening in the app.';
        if (!started.length) return fail('not_started', `No chat started${capped}.${failed}`, { view: view() });
        return ok({
          said: `${plural(started.length, `new ${agent} chat`)} started in ${place}${capped}.${failed}${shown}${voiceLine()}`,
          started: started.map((id) => ({ id, title: titleOf(id) })), agent, undo: 'undo', view: view(),
        });
      }),
    ];
  }

  const kit = {
    listed, hidden, hiddenIds, byId, titleOf, resolve, reach, resolveMany, brief, view, remember, settleVoice, voiceLine,
    hideChats, showChats, openOverlays, loadRoles,
  };
  return { actions, kit };
}

/** Voice settings' boxes and the voice chip, through their own controls. */
function voiceActions(view: () => unknown, openOverlays: () => { voiceSettings: boolean }): SurfaceAction[] {
  async function openVoiceSettings(): Promise<boolean> {
    if (openOverlays().voiceSettings) return true;
    const trigger = document.querySelector<HTMLButtonElement>('.se-voice-settings-trigger');
    if (!visible(trigger)) return false;
    trigger.click();
    return until(() => openOverlays().voiceSettings, 3_000);
  }

  /** The voice boxes as listed: fire's cards ([data-voice-box]) and its rows (.fm-voice-box) when they are there, else
   *  Fire's Speech pipeline card. */
  function boxButtons() {
    const surface = document.querySelector('.se-voice-settings-surface');
    if (!surface) return [];
    const rows = [...surface.querySelectorAll<HTMLElement>('[data-voice-box], .fm-voice-box')].filter(visible);
    if (rows.length) {
      return rows.map((row) => {
        const button = row.querySelector<HTMLButtonElement>('.fr-tile-pick, .fm-voice-box-pick')!;
        const line = text(row.querySelector('.fr-option-name + span, .fm-voice-box-line'));
        const locked = row.getAttribute('data-locked') === 'true';
        return {
          button,
          name: text(row.querySelector('.fr-option-name > strong, .fm-voice-box-name')),
          selected: (button?.getAttribute('aria-checked') ?? button?.getAttribute('aria-pressed')) === 'true',
          installed: row.getAttribute('data-installed') !== 'false',
          locked,
          line,
          download: text(row.querySelector('.fm-overlay-control, .fm-voice-box-download')),
          note: locked ? line : '',
        };
      }).filter((row) => row.button);
    }
    const card = [...surface.querySelectorAll<HTMLElement>('.settings-card')].find((c) => text(c.querySelector('.settings-card__title')) === 'Speech pipeline');
    return [...(card?.querySelectorAll<HTMLButtonElement>('button[aria-pressed]') ?? [])].filter(visible).map((button) => ({
      button, name: text(button.querySelector('strong')) || text(button), selected: button.getAttribute('aria-pressed') === 'true', installed: true, locked: false,
      line: text(button.querySelector('small')), download: '', note: '',
    }));
  }

  const voiceBoxes = () => boxButtons().map(({ name, selected, installed, locked, line }) => ({ name, inUse: selected, installed, locked, line }));

  return [
    action('voice.openSettings', 'Open Voice settings (the voice engines: which engine listens and speaks). Answers the engines and which one is in use.', {}, [], async () => {
      const open = await openVoiceSettings();
      return open ? ok({ said: 'Voice settings are open.', boxes: voiceBoxes() }) : fail('control_unavailable', 'The Voice settings button is not on screen (no chat is in front?).', { view: view() });
    }),

    action('voice.closeSettings', 'Close Voice settings.', {}, [], async () => {
      if (!openOverlays().voiceSettings) return ok({ said: 'Voice settings are closed.' });
      document.querySelector<HTMLButtonElement>('.se-voice-settings-trigger')?.click();
      const closed = await until(() => !openOverlays().voiceSettings, 2_000);
      return closed ? ok({ said: 'Voice settings are closed.' }) : fail('not_applied', 'Voice settings stayed open.');
    }),

    action('voice.pickBox', 'Use a voice engine (Voice settings’ list, e.g. Kokoro or Chatterbox) for every chat. Opens Voice settings if needed. An engine not installed on this computer is not picked: the answer says why.', { box: { type: 'string', description: 'The engine’s name as listed.' } }, ['box'], async (args) => {
      const name = typeof args.box === 'string' ? args.box.trim().toLowerCase() : '';
      if (!name) return fail('invalid_arguments', 'Name the voice engine.');
      const wasOpen = openOverlays().voiceSettings;
      if (!(await openVoiceSettings())) return fail('control_unavailable', 'The Voice settings button is not on screen.', { view: view() });
      // Settings this action opened close again after the pick, as the user left them.
      const leave = async () => {
        if (!wasOpen && openOverlays().voiceSettings) {
          document.querySelector<HTMLButtonElement>('.se-voice-settings-trigger')?.click();
          await until(() => !openOverlays().voiceSettings, 2_000);
        }
      };
      const choose = () => boxButtons().filter((row) => row.name.toLowerCase() === name || row.name.toLowerCase().includes(name));
      const found = choose();
      if (found.length !== 1) {
        await leave();
        return fail(found.length ? 'box_ambiguous' : 'box_unavailable', found.length ? `“${args.box}” names ${found.length} engines.` : `No voice engine is called “${args.box}”.`, { boxes: voiceBoxes() });
      }
      const row = found[0]!;
      if (row.installed === false || row.locked) {
        await leave();
        return fail('box_not_installed', row.locked
          ? `${row.name} can’t run on this computer${row.note ? `: ${row.note.replace(/\.$/, '')}` : ''}.`
          : `${row.name} is not installed on this computer${row.download ? ` (${row.download} in Voice settings)` : ''}.`, { boxes: voiceBoxes() });
      }
      if (!row.selected) row.button.click();
      const seen = await until(() => choose()[0]?.selected === true);
      const boxes = voiceBoxes();
      await leave();
      return seen
        ? ok({ said: `${row.name} is the voice engine now.`, boxes })
        : fail('not_applied', `${row.name} did not become the voice engine.`, { boxes });
    }),

    action('voice.pickVoice', 'Pick the voice that speaks (the voice chip beside the composer): for this chat, or for all chats. Lists the voices when the name is not found.', {
      voice: { type: 'string', description: 'The voice’s name as listed.' },
      scope: { type: 'string', enum: ['this chat', 'all chats'], description: 'Who gets it (default: as the picker is set).' },
    }, ['voice'], async (args) => {
      const name = typeof args.voice === 'string' ? args.voice.trim().toLowerCase() : '';
      const chip = document.querySelector<HTMLButtonElement>('.fm-voice-chip');
      if (!visible(chip)) return fail('control_unavailable', 'The voice chip is not on screen (no chat is in front?).', { view: view() });
      if (chip.getAttribute('aria-expanded') !== 'true') chip.click();
      if (!(await until(() => visible(document.querySelector('.fm-popover--voice')), 3_000))) return fail('not_applied', 'The voice picker did not open.');
      const panel = document.querySelector('.fm-popover--voice')!;
      if (typeof args.scope === 'string') {
        const scope = [...panel.querySelectorAll<HTMLButtonElement>('.fm-segmented [role="radio"]')].find((b) => text(b).toLowerCase() === String(args.scope).toLowerCase());
        if (scope && scope.getAttribute('aria-checked') !== 'true') scope.click();
        await sleep(STEP_MS);
      }
      const voices = () => [...document.querySelectorAll<HTMLButtonElement>('.fm-popover--voice .fm-voice-pick')]
        .map((button) => ({ button, name: text(button.querySelector('.fm-overlay-item-name')) || text(button), checked: button.getAttribute('aria-checked') === 'true', disabled: button.disabled }));
      const found = voices().filter((v) => v.name.toLowerCase() === name).concat(voices().filter((v) => v.name.toLowerCase() !== name && v.name.toLowerCase().includes(name)));
      const exact = found.length && found[0]!.name.toLowerCase() === name ? [found[0]!] : found;
      if (exact.length !== 1) return fail(exact.length ? 'voice_ambiguous' : 'voice_unavailable', exact.length ? `“${args.voice}” names ${exact.length} voices.` : `No voice here is called “${args.voice}”.`, { voices: voices().map((v) => v.name) });
      const voice = exact[0]!;
      if (voice.disabled) return fail('control_disabled', `${voice.name} can’t be picked now.`);
      if (!voice.checked) voice.button.click();
      const seen = await until(() => voices().some((v) => v.name === voice.name && v.checked), 5_000);
      const label = document.querySelector('.fm-voice-chip')?.getAttribute('aria-label') ?? null;
      if (chip.getAttribute('aria-expanded') === 'true') chip.click();
      return seen
        ? ok({ said: `${voice.name} speaks now.`, chip: label })
        : fail('not_applied', `${voice.name} was not taken.`, { chip: label });
    }),
  ];
}

export type DoorKit<Snap = unknown> = ReturnType<typeof makeDoorActions<Snap>>['kit'];
export type DoorUndo<Snap> = Undo<Snap>;
