import { askedByFinger, fingerTap } from '@elmo/ui/finger-hold';
import { keyboardWaits } from '@elmo/ui/finger-focus';
import { paste } from '@elmo/ui/paste';
import { middleClickPasteEnabled, readPrimarySelection, recordPrimarySelection } from '@elmo/ui/primary-selection';
import { useContext, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CaretDown, CaretUp, Copy, MagnifyingGlass, X } from '@phosphor-icons/react';
import { FitAddon } from '@xterm/addon-fit';
import { ImageAddon } from '@xterm/addon-image';
import { SearchAddon, type ISearchResultChangeEvent } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal, type ILink } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { shortcutPlatform, shortcutsEnabled } from '@elmo/ui/shortcuts';
import { registerScoped } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import type { CallContext } from '@elmo/surface/actions';

import { TERMINAL_PASTE_USER_ONLY } from './terminal-words';
import { Tooltip } from '@elmo/ui/Tooltip';
import { loadTerminalPreferences, usesOptionAsAlt, watchTerminalPreferences } from './terminal-preferences';
import { readTerminalAppearance, terminalDisplaySlot, terminalFont, watchTerminalAppearance } from './terminal-appearance';
import { drawsWindowTheme, terminalPalette } from './terminal-palette';
import { TERMINAL_BELL_EVENT, type TerminalBell } from './terminal-attention';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import {
  activateTerminalLink, installTerminalLinkPointerGesture, isPathInsideWorktree, resolveTerminalFileLink, toWorktreeRelativePath, resolveTerminalJisYenInput,
  resolveTerminalMinimumContrastRatio, terminalClipboardSelection, terminalContextMenuItems, terminalContextTranscript,
  terminalLinksInLine, FIRE_TERMINAL_MENU_LEAVES_OUT, TERMINAL_LINK_POPOVER_WORDS, TERMINAL_MENU_NOTICES,
  terminalAddToChatQuote, canContinueAgentSessionInNewSession, terminalContextText, ADD_TO_CHAT_WORDS, ORCA_SESSION_ID_WORDS,
  type TerminalFoundLink, type TerminalLinkActionContext, type TerminalLinkActionRequest, type TerminalMenuItemId,
} from '@elmo/orca-terminal/generated/terminal';
import { settleOrcaTerminalSettings } from './orca-terminal-settings';
import { TERMINAL_OPEN_FILE_EVENT, type TerminalOpenFile } from './terminal-open-file';
import { invokeViewCommand } from './view-command';
import { readField } from './list-with-details';
import type { TerminalLive } from './terminal-tabs';
import { FIRE_BROWSER, PageOpenContext } from '@elmo/transcript/page-open-context';
import { fileUriToFilesystemPath } from '@elmo/transcript/orca/shared/native-chat-href-routing';
import type { PopupMenuItem } from '@elmo/ui/PopupMenu';
import { workspaceAgentChoices } from '@elmo/orca-client/chat-lifecycle-api';
import {
  addToChatItems, fetchAgentFacts, ForkDialog, prepareFork, resolveOrcaSessionId, TerminalHandOff, type AddToChatChat,
  type PreparedFork, type TerminalAgentFacts,
} from './terminal-agent-session';

const textEncoder = new TextEncoder();
const inputLimit = 64 * 1024;
// Orca's pane attaches again on its own when its socket drops: an Orca restart keeps the
// shell alive in its terminal daemon. Fire waits a little longer each time, about a minute
// in all, before it shows "Terminal disconnected" with a Reconnect button.
const reconnectDelays = [500, 1000, 2000, 4000, 8000, 15000, 30000];
const knownLigatureFont = /fira (?:code|mono)|jetbrains\s?mono|cascadia (?:code|mono)|iosevka|victor mono|hasklig|monoid|dank mono|pragmatapro|recursive|monolisa|commit mono|geist mono|maple mono|departure mono/i;
const commonLigatures = /<[-=]+>|[-=]+>|<[-=]+|={2,3}|!={1,2}|~[=~>]|[<>]=|:[=:]|\/{2,3}|\+{2,3}|\*\//g;
type State = 'connecting' | 'ready' | 'read-only' | 'stopped' | 'unavailable';
type Size = { cols: number; rows: number };


function openUrl(uri: string) {
  try {
    const url = new URL(uri);
    if (url.protocol === 'https:' || url.protocol === 'http:') window.open(url.href, '_blank', 'noopener,noreferrer');
  } catch { /* A malformed terminal link is inert. */ }
}

/** The logical line (its wrapped rows joined) that buffer row `row` (0-based) belongs to, with its first row. */
function logicalLine(term: Terminal, row: number) {
  const buffer = term.buffer.active;
  let first = row;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
  let last = row;
  while (buffer.getLine(last + 1)?.isWrapped) last++;
  let text = '';
  for (let index = first; index <= last; index++) {
    text += buffer.getLine(index)?.translateToString(index === last, 0, term.cols) ?? '';
  }
  return { first, text };
}

/** Each link's range, from string offsets to the wrapped rows' cells (one cell a character, as the rows were read). */
function linkRange(first: number, cols: number, start: number, end: number): ILink['range'] {
  return {
    start: { x: (start % cols) + 1, y: first + Math.floor(start / cols) + 1 },
    end: { x: ((end - 1) % cols) + 1, y: first + Math.floor((end - 1) / cols) + 1 },
  };
}

/** A path an OSC 7 report names (file://host/path), the shell's working folder. */
function osc7Folder(data: string) {
  try {
    const url = new URL(data);
    url.hostname = ''; // the shell names its own machine here: the folder is on it, never a share
    return fileUriToFilesystemPath(url) ?? undefined;
  } catch { return undefined; }
}

/** What a terminal's pane hands its menu (Orca's TerminalPaneSurface props): its panes, and the pane's own actions. */
export type TerminalPaneMenu = {
  count: number; anyExpanded: boolean; expanded: boolean; canSplit: boolean; hasCustomTitle: boolean;
  canToggleChat: boolean; chatView: boolean; canQuickCommands: boolean;
  /** The pane's agent's own session id (the provider session Orca's hooks report), for Copy Session ID. */
  agentSessionId: string | null;
  run: (id: TerminalMenuItemId) => void;
};

function terminalSocket(home: string, handle: string) {
  const address = new URL('/api/terminals/ws', window.location.href);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  address.search = new URLSearchParams({ home, terminal: handle }).toString();
  const socket = new WebSocket(address);
  socket.binaryType = 'arraybuffer';
  return socket;
}

function copy(text: string) {
  if (text) return navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('No clipboard'));
  return Promise.resolve();
}

function colorClipboardSequence(data: string) {
  const [target, encoded] = data.split(';', 2);
  if ((target !== 'c' && target !== '') || !encoded || encoded === '?' || encoded.length > 128 * 1024) return true;
  try { void copy(new TextDecoder().decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0)))).catch(() => {}); } catch { /* Invalid OSC 52 */ }
  return true;
}

const usLayout = {
  KeyQ: 'q', KeyW: 'w', KeyA: 'a', KeyZ: 'z', Semicolon: ';', Quote: "'", Backquote: '`', BracketLeft: '[', BracketRight: ']',
};

async function automaticallyUseOptionAsAlt() {
  const keyboard = (navigator as Navigator & { keyboard?: { getLayoutMap: () => Promise<ReadonlyMap<string, string>> } }).keyboard;
  const layout = await keyboard?.getLayoutMap();
  return !!layout && Object.entries(usLayout).every(([code, key]) => layout.get(code) === key);
}

/** Text to type into one terminal as if the user typed it (a drop's quoted paths); `n` makes each request new. */
export type TypeRequest = { n: number; handle: string; text: string };

export function TerminalEmulator({ home, handle, title, focused, hidden, findRequest, typeRequest = null, onFocus, onStopped, workspace, pane, onLive }: {
  home: string; handle: string; title: string; focused: boolean; hidden?: boolean; findRequest: number;
  typeRequest?: TypeRequest | null;
  onFocus: () => void;
  /** The terminal ended; `untouched` when nothing was typed in it here (Orca keeps such a sole fresh pane open). */
  onStopped: (untouched: boolean) => void;
  /** The terminal's workspace, which its bell names. */
  workspace?: string;
  /** Its pane's part of the context menu; none: the terminal's own rows only. */
  pane?: TerminalPaneMenu;
  /** Its live title and agent state as its app reports them, asked again each time the PTY sets its title. */
  onLive?: (live: TerminalLive) => void;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const textbox = useRef<HTMLInputElement>(null);
  const emulator = useRef<Terminal>();
  const search = useRef<SearchAddon>();
  const [state, setState] = useState<State>('connecting');
  const [find, setFind] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ISearchResultChangeEvent>();
  const [attempt, retry] = useState(0);
  const autoRetries = useRef(0);
  const [context, setContext] = useState<{ x: number; y: number }>();
  const [linkRequest, setLinkRequest] = useState<TerminalLinkActionRequest>();
  const [notice, setNotice] = useState('');
  // The menu's agent-session rows: the pane's agent as Orca's host reports it (read when the menu opens), Add to chat's
  // target list at the menu's point, and the fork and hand-off dialogs.
  const [agentFacts, setAgentFacts] = useState<TerminalAgentFacts | null>(null);
  const [addToChat, setAddToChat] = useState<{ point: { x: number; y: number }; items: PopupMenuItem[] }>();
  const [fork, setFork] = useState<PreparedFork>();
  const [handOff, setHandOff] = useState(false);
  const shown = useRef<{ paneKey?: string; worktreePath?: string }>({});
  const contextPoint = useRef<{ x: number; y: number }>();
  const platform = shortcutPlatform();
  const [preferences, setPreferences] = useState(() => loadTerminalPreferences(platform));
  const inFire = useContext(PageOpenContext);
  const callbacks = useRef({ onFocus, onStopped, title, workspace, onLive, inFire });
  callbacks.current = { onFocus, onStopped, title, workspace, onLive, inFire };
  const say = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(current => current === text ? '' : current), 2400); };
  const selectionText = () => terminalClipboardSelection(emulator.current?.getSelection() ?? '', preferences.copyTrimsGutter);

  function openFind() {
    setContext(undefined);
    setQuery(emulator.current?.getSelection() ?? '');
    setFind(true);
    findOpened(count => count + 1);
  }
  // The keyboard goes into the box once it is drawn: a call that isn't a key press (an agent's terminal.search) draws it
  // a moment later, after the frame a key's call would have used, and WebKit's select() alone doesn't move the keyboard.
  const [opened, findOpened] = useState(0);
  useEffect(() => {
    if (!opened) return;
    textbox.current?.focus();
    textbox.current?.select();
  }, [opened]);

  function closeFind() {
    setFind(false);
    setQuery('');
    search.current?.clearDecorations();
    emulator.current?.focus();
  }

  useEffect(() => { if (focused && findRequest) openFind(); }, [findRequest]);
  useEffect(() => {
    if (!typeRequest?.text || !emulator.current) return;
    emulator.current.input(typeRequest.text);
    emulator.current.focus();
  }, [typeRequest?.n]);
  // Orca's own facts about this terminal: its pane key (Copy Pane ID) and its worktree (where file links resolve).
  useEffect(() => {
    if (home !== 'orca') return;
    const abort = new AbortController();
    void invokeViewCommand('terminals.show', { home, kind: 'terminal', id: handle }, {}, abort.signal).then(answer => {
      const tab = readField(answer, 'terminal.tabId');
      const leaf = readField(answer, 'terminal.leafId');
      const path = readField(answer, 'terminal.worktreePath');
      shown.current = {
        paneKey: typeof tab === 'string' && typeof leaf === 'string' ? `${tab}:${leaf}` : undefined,
        worktreePath: typeof path === 'string' ? path : undefined,
      };
    }, () => {});
    return () => abort.abort();
  }, [home, handle]);

  useEffect(() => {
    if (!context || home !== 'orca') return;
    const abort = new AbortController();
    void fetchAgentFacts(handle, abort.signal).then(setAgentFacts, () => {});
    return () => abort.abort();
  }, [context, home, handle]);

  /** Orca's Add to chat: the selection quoted under the tab's title, offered to the workspace's live agents and to a
   *  new one, at the point the menu was opened. */
  async function openAddToChat(point: { x: number; y: number }) {
    const quote = terminalAddToChatQuote(selectionText(), title);
    const worktree = agentFacts?.worktreeId ?? workspace;
    if (!quote || !worktree) return;
    const [tree, choices] = await Promise.all([
      fetch('/api/tree').then(response => response.json()).catch(() => null),
      workspaceAgentChoices(worktree).catch(() => ({ agents: [] as string[], defaultAgent: null })),
    ]);
    const chats: AddToChatChat[] = [];
    for (const project of tree?.projects ?? []) for (const place of project.workspaces ?? []) {
      if (place.id !== worktree) continue;
      for (const chat of place.chats ?? []) {
        if (chat.selectable === false || chat.terminalAgent?.handle === handle) continue;
        chats.push({ sessionId: chat.sessionId, title: chat.title ?? '', agent: chat.agent, state: chat.state, lastActiveAt: chat.lastActiveAt });
      }
    }
    const agents = choices.defaultAgent ? [choices.defaultAgent, ...choices.agents.filter(agent => agent !== choices.defaultAgent)] : choices.agents;
    const { notice: removed, items } = addToChatItems(quote, worktree, chats, agents);
    if (removed) say(removed);
    setAddToChat({ point, items });
  }

  /** One row of Orca's menu, run on this terminal (Orca's use-terminal-pane-context-menu); the pane's rows go to it. */
  async function runMenu(id: TerminalMenuItemId) {
    const term = emulator.current;
    const focusBack = () => term?.focus();
    const target = { home, kind: 'terminal', id: handle };
    switch (id) {
      case 'copy': await copy(selectionText()).catch(() => {}); focusBack(); return;
      case 'selectAll': term?.selectAll(); focusBack(); return;
      case 'paste':
        focusBack();
        if (document.activeElement instanceof HTMLElement) void paste(document.activeElement, value => emulator.current?.paste(value)).catch(() => {});
        return;
      case 'copyContext': {
        const transcript = term ? terminalContextTranscript(term) : null;
        if (!transcript) { say(TERMINAL_MENU_NOTICES.contextEmpty); focusBack(); return; }
        await copy(transcript).then(() => say(TERMINAL_MENU_NOTICES.contextCopied), () => say(TERMINAL_MENU_NOTICES.contextFailed));
        focusBack();
        return;
      }
      case 'copyTerminalId':
        await copy(handle).then(() => say(TERMINAL_MENU_NOTICES.terminalIdCopied), () => say(TERMINAL_MENU_NOTICES.terminalIdFailed));
        focusBack();
        return;
      case 'copySessionId': {
        const id = pane?.agentSessionId;
        if (!id) { say(TERMINAL_MENU_NOTICES.sessionIdMissing); focusBack(); return; }
        await copy(id).then(() => say(TERMINAL_MENU_NOTICES.sessionIdCopied), () => say(TERMINAL_MENU_NOTICES.sessionIdFailed));
        focusBack();
        return;
      }
      case 'copyPaneId': {
        const key = shown.current.paneKey;
        await (key ? copy(key) : Promise.reject()).then(() => say(TERMINAL_MENU_NOTICES.paneIdCopied), () => say(TERMINAL_MENU_NOTICES.paneIdFailed));
        focusBack();
        return;
      }
      case 'clearScreen':
        // Orca's onClearPaneScrollback: clear, follow the output, and clear the host's buffer too.
        term?.clear();
        term?.scrollToBottom();
        if (home === 'orca') void invokeViewCommand('terminals.clearBuffer', target, {}).catch(() => {});
        focusBack();
        return;
      case 'addToChat':
        if (contextPoint.current) void openAddToChat(contextPoint.current);
        return;
      case 'fork': {
        const facts = agentFacts;
        const prepared = term && facts ? prepareFork(facts, terminalContextText(term), facts.worktreeName, facts.branch ?? '') : null;
        if (typeof prepared === 'string') { say(prepared); focusBack(); return; }
        if (prepared) setFork(prepared);
        return;
      }
      case 'handOff': setHandOff(true); return;
      case 'copyOrcaSessionId':
        await resolveOrcaSessionId(handle, agentFacts?.paneKey ?? shown.current.paneKey ?? null)
          .then(id => id ? copy(id).then(() => say(ORCA_SESSION_ID_WORDS.copied)) : say(ORCA_SESSION_ID_WORDS.failed))
          .catch(() => say(ORCA_SESSION_ID_WORDS.failed));
        focusBack();
        return;
      case 'resetTerminal':
        // Orca's resetTerminalInputModes: the host resets the PTY's input modes (mouse, bracketed paste, keys).
        if (home === 'orca') void invokeViewCommand('terminals.resetInputModes', target, {}).catch(() => {});
        focusBack();
        return;
      default: pane?.run(id);
    }
  }

  function menuRows() {
    const items = terminalContextMenuItems({
      paneCount: pane?.count ?? 1, anyPaneExpanded: pane?.anyExpanded ?? false, menuPaneExpanded: pane?.expanded ?? false,
      showSplitButton: pane?.canSplit ?? false, isTabPinned: false, hasSelection: !!emulator.current?.hasSelection(),
      canContinueInNewSession: home === 'orca' && canContinueAgentSessionInNewSession(agentFacts?.agent), canToggleNativeChat: pane?.canToggleChat ?? false, isNativeChatView: pane?.chatView ?? false,
      canResumeInNewNativeChat: false, hasCustomPaneTitle: pane?.hasCustomTitle ?? false, canCopyAgentSessionId: !!pane?.agentSessionId,
      canCopyOrcaSessionId: home === 'orca' && !!agentFacts?.orcaSessionIdOffered,
    });
    const paneRow = (id: TerminalMenuItemId) => ['splitRight', 'splitDown', 'equalize', 'expand', 'setTitle', 'clearPaneTitle',
      'closePane', 'toggleChat', 'quickCommands'].includes(id);
    let separator = false;
    return items.flatMap(item => {
      separator ||= !!item.separatorBefore;
      if (FIRE_TERMINAL_MENU_LEAVES_OUT[item.id] || (paneRow(item.id) && !pane)
        || ((item.id === 'addToChat' || item.id === 'fork') && home !== 'orca')
        || (item.id === 'quickCommands' && !pane?.canQuickCommands)
        || ((item.id === 'splitRight' || item.id === 'splitDown') && !pane?.canSplit)) return [];
      const row = { key: item.id, label: item.label, separatorBefore: separator,
        disabled: ((item.id === 'copy' || item.id === 'addToChat') && !emulator.current?.hasSelection()) || (item.id === 'paste' && state !== 'ready'),
        action: () => { setContext(undefined); void runMenu(item.id); } };
      separator = false;
      return [row];
    });
  }
  // A finger's keyboard waits until this terminal can be typed in: iOS puts it away for a field that is read-only, as a
  // terminal's is while it connects.
  const isFocused = useRef(focused);
  isFocused.current = focused;
  useEffect(() => { if (focused && !keyboardWaits()) emulator.current?.focus(); }, [focused]);
  useEffect(() => { emulator.current?.textarea?.setAttribute('aria-label', title); }, [title]);
  useEffect(() => {
    if (!find || !query) { search.current?.clearDecorations(); setResults(undefined); return; }
    search.current?.findNext(query, { incremental: true, decorations: decoration() });
  }, [find, query]);

  function decoration() {
    const styles = screen.current && getComputedStyle(screen.current);
    const accent = styles?.getPropertyValue('--accent').trim() || '#b7a38b';
    const border = styles?.getPropertyValue('--text-tertiary').trim() || '#777777';
    return { matchBorder: border, matchOverviewRuler: border, activeMatchBackground: accent,
      activeMatchColorOverviewRuler: accent };
  }

  function step(backward: boolean) {
    if (!query || !search.current) return;
    if (backward) search.current.findPrevious(query, { decorations: decoration() });
    else search.current.findNext(query, { decorations: decoration() });
  }

  useEffect(() => {
    const node = screen.current;
    if (!node) return;
    let disposed = false;
    let terminalEnded = false;
    let ready = false;
    let sent: Size | undefined;
    let animation = 0;
    let reconnectTimer = 0;
    let pastePending: Uint8Array[] | undefined;
    let prefs = loadTerminalPreferences(platform);
    let automaticAlt = false;
    const optionKeys = new Set<'left' | 'right'>();
    const root = document.documentElement;
    const font = () => getComputedStyle(node).getPropertyValue('--font-mono').trim();
    let look = readTerminalAppearance();
    let ligatureJoiner: number | undefined;
    const term = new Terminal({
      allowProposedApi: true, allowTransparency: true,
      theme: terminalPalette(node, look, terminalDisplaySlot(root)), fontFamily: terminalFont(look, font()),
      fontSize: look.fontSize, fontWeight: look.fontWeight, fontWeightBold: look.fontWeightBold,
      lineHeight: look.lineHeight, cursorStyle: look.cursorShape, cursorBlink: look.cursorBlink, cursorInactiveStyle: 'outline',
      scrollback: prefs.scrollback, wordSeparator: prefs.wordSeparator,
      scrollSensitivity: prefs.scrollSpeed, fastScrollSensitivity: prefs.fastScrollSpeed, scrollOnUserInput: prefs.scrollOnUserInput,
      macOptionIsMeta: false, macOptionClickForcesSelection: true, scrollbar: { width: 7 },
      vtExtensions: { kittyKeyboard: true },
      // OSC 8 links take the same gestures as the links Orca's providers find (terminal-osc-link-routing).
      linkHandler: { allowNonHttpProtocols: true, activate: (event, uri) => { activateLink(event, oscLink(uri)); } },
      disableStdin: true,
    });
    if (home === 'orca') void settleOrcaTerminalSettings(platform);
    emulator.current = term;
    const finder = new SearchAddon();
    search.current = finder;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(finder);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.open(node);
    // Links: Orca's detection (URLs, then file paths outside them) over each logical line, and Orca's gestures:
    // Cmd/Ctrl-click opens; a plain click shows the actions (or opens, or does nothing, by Plain click); a middle click
    // on a URL opens it (by Middle click). terminal-pane/links/ in Orca 1.4.309, carried in @elmo/orca-terminal.
    const pointerGesture = installTerminalLinkPointerGesture(term);
    let folder: string | undefined;
    let linkTookMiddle = false;
    const linkContext = (): TerminalLinkActionContext => ({
      paneId: 0, pointerGesture, claimPtyMouse: () => true, request: setLinkRequest, focusTerminal: () => term.focus(),
      plainClickBehavior: prefs.linkClickBehavior, middleClickBehavior: prefs.urlMiddleClickBehavior,
    });
    function openFile(path: string, line: number | null, column: number | null) {
      const cwd = folder ?? shown.current.worktreePath ?? '';
      const resolved = resolveTerminalFileLink({ pathText: path, line, column, startIndex: 0, endIndex: path.length, displayText: path }, cwd, null);
      const root = shown.current.worktreePath;
      const place = callbacks.current.workspace;
      // Fire's file viewer shows a workspace's files; Orca opens a path outside it in its editor too (not built here).
      if (!resolved || !root || !place || !isPathInsideWorktree(resolved.absolutePath, root)) {
        say('Not in this workspace');
        return;
      }
      const relative = toWorktreeRelativePath(resolved.absolutePath, root);
      if (relative === null) return;
      window.dispatchEvent(new CustomEvent<TerminalOpenFile>(TERMINAL_OPEN_FILE_EVENT, { detail: {
        workspace: place, path: relative, line: resolved.line, column: resolved.column,
      } }));
    }
    function activateLink(event: MouseEvent | undefined, link: TerminalFoundLink) {
      const took = activateTerminalLink(event, link, linkContext(), { url: openUrl, file: openFile,
        fire: callbacks.current.inFire && { label: FIRE_BROWSER, open: callbacks.current.inFire } });
      if (took && event?.button === 1) linkTookMiddle = true;
      if (took) term.clearSelection();
      return took;
    }
    function oscLink(uri: string): TerminalFoundLink {
      const path = uri.startsWith('file:') ? osc7Folder(uri) : undefined;
      return path ? { kind: 'file', text: uri, start: 0, end: uri.length, path, line: null, column: null }
        : { kind: 'url', text: uri, start: 0, end: uri.length, url: uri };
    }
    const linkProvider = term.registerLinkProvider({
      provideLinks(row, callback) {
        const { first, text } = logicalLine(term, row - 1);
        const links = terminalLinksInLine(text).map((link): ILink => ({
          range: linkRange(first, term.cols, link.start, link.end), text: link.text,
          decorations: { pointerCursor: true, underline: true },
          activate: event => { activateLink(event, link); },
        })).filter(link => link.range.start.y <= row && link.range.end.y >= row);
        callback(links.length ? links : undefined);
      },
    });
    term.textarea?.setAttribute('aria-label', title);
    let image: ImageAddon | undefined;
    let webgl: import('@xterm/addon-webgl').WebglAddon | undefined;
    let webglRevision = 0;

    function syncImages() {
      if (prefs.inlineImages && !image) {
        image = new ImageAddon({ storageLimit: 24 });
        term.loadAddon(image);
      } else if (!prefs.inlineImages && image) {
        image.dispose();
        image = undefined;
      }
    }

    function syncGpu() {
      const revision = ++webglRevision;
      webgl?.dispose();
      webgl = undefined;
      if (prefs.gpu === 'off' || typeof WebGL2RenderingContext === 'undefined') return;
      void import('@xterm/addon-webgl').then(({ WebglAddon }) => {
        if (disposed || revision !== webglRevision) return;
        const renderer = new WebglAddon();
        renderer.onContextLoss(() => {
          renderer.dispose();
          if (webgl === renderer) webgl = undefined;
        });
        term.loadAddon(renderer);
        webgl = renderer;
      }).catch(() => {});
    }

    function syncOption() {
      if (platform !== 'darwin') return;
      term.options.macOptionIsMeta = optionKeys.size
        ? Array.from(optionKeys).some(side => usesOptionAsAlt(prefs.optionAsAlt, automaticAlt, side))
        : usesOptionAsAlt(prefs.optionAsAlt, automaticAlt, null);
    }

    const trackOption = (event: globalThis.KeyboardEvent) => {
      const side = event.code === 'AltLeft' ? 'left' : event.code === 'AltRight' ? 'right' : null;
      if (!side) return;
      if (event.type === 'keydown') optionKeys.add(side);
      else optionKeys.delete(side);
      syncOption();
    };
    const clearOption = () => { optionKeys.clear(); syncOption(); };
    if (platform === 'darwin') {
      window.addEventListener('keydown', trackOption, true);
      window.addEventListener('keyup', trackOption, true);
      window.addEventListener('blur', clearOption);
      void automaticallyUseOptionAsAlt().then(value => { if (!disposed) { automaticAlt = value; syncOption(); } }).catch(() => {});
    }
    syncOption();
    syncImages();
    syncGpu();
    const unwatch = watchTerminalPreferences(platform, next => {
      setPreferences(next);
      const gpuChanged = prefs.gpu !== next.gpu;
      prefs = next;
      term.options.scrollback = prefs.scrollback;
      term.options.wordSeparator = prefs.wordSeparator;
      term.options.scrollOnUserInput = prefs.scrollOnUserInput;
      refreshTheme();
      term.options.scrollSensitivity = prefs.scrollSpeed;
      term.options.fastScrollSensitivity = prefs.fastScrollSpeed;
      syncOption();
      syncImages();
      if (gpuChanged) syncGpu();
    });
    let liveTimer = 0;
    function askLive() {
      if (home !== 'orca' || !callbacks.current.onLive) return;
      window.clearTimeout(liveTimer);
      liveTimer = window.setTimeout(() => {
        const target = { home, kind: 'terminal', id: handle };
        // Each read stands alone: a host without agent status still names the tab.
        void Promise.all([invokeViewCommand('terminals.show', target, {}).catch(() => null),
          invokeViewCommand('terminals.agentStatus', target, {}).catch(() => null)])
          .then(([shownAnswer, statusAnswer]) => {
            if (disposed || (!shownAnswer && !statusAnswer)) return;
            const liveTitle = readField(shownAnswer, 'terminal.title');
            const status = readField(statusAnswer, 'agentStatus.status');
            callbacks.current.onLive?.({
              title: typeof liveTitle === 'string' && liveTitle.trim() ? liveTitle.trim() : undefined,
              agentStatus: status === 'working' || status === 'permission' || status === 'idle' ? status : null,
            });
          }, () => {});
      }, 250);
    }
    setState('connecting');
    const socket = terminalSocket(home, handle);
    let typed = false; // Orca's lastTerminalInputAt: the user typed or pasted here

    function send(data: Uint8Array) {
      if (!ready || socket.readyState !== WebSocket.OPEN) return;
      if (pastePending) { pastePending.push(data); return; }
      for (let offset = 0; offset < data.byteLength; offset += inputLimit) {
        socket.send(data.subarray(offset, offset + inputLimit) as Uint8Array<ArrayBuffer>);
      }
    }

    function pasteFromClipboard() {
      if (!ready || pastePending || !navigator.clipboard) return;
      const queued: Uint8Array[] = [];
      pastePending = queued;
      function flush(value?: string) {
        pastePending = undefined;
        if (disposed || !ready || socket.readyState !== WebSocket.OPEN) return;
        if (value) term.paste(value);
        queued.forEach(send);
      }
      void navigator.clipboard.readText().then(value => flush(value), () => flush());
    }

    function fitScreen() {
      const size = fit.proposeDimensions();
      if (!size || size.cols < 2 || size.rows < 1 || !node?.clientWidth || !node.clientHeight) return;
      if (!ready || socket.readyState !== WebSocket.OPEN) return;
      fit.fit();
      if (sent?.cols === size.cols && sent.rows === size.rows) return;
      socket.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows }));
      sent = size;
    }

    function scheduleFit() {
      cancelAnimationFrame(animation);
      animation = requestAnimationFrame(fitScreen);
    }

    function writeComplete(callback: () => void) {
      term.write('', () => { if (!disposed) callback(); });
    }

    socket.onmessage = ({ data }) => {
      if (disposed) return;
      if (data instanceof ArrayBuffer) { term.write(new Uint8Array(data)); return; }
      const frame = JSON.parse(data);
      if (frame.type === 'reset') {
        if (!ready) {
          term.reset();
          term.resize(frame.cols, frame.rows);
        } else {
          // A different controlling pane changed geometry. Resize in output order before displaying its checkpoint.
          term.write('\x1bc', () => { if (!disposed) term.resize(frame.cols, frame.rows); });
        }
      } else if (frame.type === 'ready') {
        autoRetries.current = 0;
        writeComplete(() => {
          ready = frame.writable !== false;
          term.options.disableStdin = !ready;
          if (isFocused.current && keyboardWaits()) term.focus();
          setState(ready ? 'ready' : 'read-only');
          if (ready) { sent = undefined; scheduleFit(); }
          askLive();
        });
      } else if (frame.type === 'size') {
        // The terminal's own size, as its app keeps it. Ready, it can differ from the fit: the app keeps a floor (20
        // columns in Orca) and another window can size it. The screen follows it, so the shell's lines wrap where its
        // screen does (a narrower fit garbled every wrapped line).
        writeComplete(() => {
          if (term.cols !== frame.cols || term.rows !== frame.rows) term.resize(frame.cols, frame.rows);
          if (ready) sent = { cols: frame.cols, rows: frame.rows };
        });
      } else if (frame.type === 'stopped') {
        ready = false;
        terminalEnded = true;
        term.options.disableStdin = true;
        setState('stopped');
        callbacks.current.onStopped(!typed);
      } else if (frame.type === 'unavailable') socket.close();
    };
    socket.onclose = () => {
      if (disposed || terminalEnded) return;
      ready = false;
      term.options.disableStdin = true;
      const delay = reconnectDelays[autoRetries.current];
      if (delay === undefined) {
        setState('unavailable');
        return;
      }
      autoRetries.current += 1;
      setState('connecting');
      reconnectTimer = window.setTimeout(() => { if (!disposed) retry(value => value + 1); }, delay);
    };
    const handles = [
      term.onData(value => { typed = true; send(textEncoder.encode(value)); }),
      term.onBinary(value => send(Uint8Array.from(value, byte => byte.charCodeAt(0)))),
      term.onSelectionChange(() => {
        const selection = term.getSelection();
        if (!selection || textbox.current === document.activeElement) return;
        recordPrimarySelection(selection);
        if (prefs.copyOnSelect) void copy(terminalClipboardSelection(selection, prefs.copyTrimsGutter)).catch(() => {});
      }),
      term.parser.registerOscHandler(7, data => { folder = osc7Folder(data) ?? folder; return false; }),
      // The PTY set its title (OSC 0/2): ask the app what it shows now (Orca's host keeps the title and the agent's state).
      term.onTitleChange(() => askLive()),
      term.parser.registerOscHandler(52, data => prefs.osc52 ? colorClipboardSequence(data) : true),
      finder.onDidChangeResults(setResults),
      // Its bell goes to the window's notifications (Orca's TerminalPane rings its own the same way).
      term.onBell(() => {
        const { title: name, workspace: place } = callbacks.current;
        window.dispatchEvent(new CustomEvent<TerminalBell>(TERMINAL_BELL_EVENT, { detail: { home, handle, workspace: place, title: name } }));
      }),
    ];
    // The terminal's keys run these commands from the page's keys (the window as data), on the terminal that
    // holds the key; the pane's own (close, split, focus) are its pane's (TerminalPane).
    const keysOn = (context: CallContext) => !context.key || shortcutsEnabled;
    const commandsOff = [
      registerScoped('terminal.clear', { where: 'terminal', description: 'Clear the terminal’s screen and scrollback (Clear active pane). The user’s own: its output goes.', userOnly: 'Only the user clears a terminal: its output goes.' }, { root: () => node,
        run: (_args, context) => { if (!keysOn(context)) return fail('unavailable', 'Terminal keys are off.'); term.clear(); return ok({ said: 'The terminal is clear.' }); } }),
      registerScoped('terminal.search', { where: 'terminal', description: 'Open the terminal’s find bar (Search Terminal Output).' }, { root: () => node,
        run: (_args, context) => { if (!keysOn(context)) return fail('unavailable', 'Terminal keys are off.'); openFind(); return ok({ said: 'The terminal’s find bar is open.' }); } }),
      registerScoped('terminal.selectAll', { where: 'terminal', description: 'Select the terminal’s whole output (Select Terminal Output).' }, { root: () => node,
        run: (_args, context) => { if (!keysOn(context)) return fail('unavailable', 'Terminal keys are off.'); term.selectAll(); return ok({ said: 'The output is selected.' }); } }),
      registerScoped('terminal.copy', { where: 'terminal', description: 'Copy the terminal’s selection (Copy Terminal Selection).' }, { root: () => node,
        run: (_args, context) => {
          if (!keysOn(context) || !term.hasSelection()) return fail('unavailable', 'Nothing is selected in the terminal.');
          void copy(terminalClipboardSelection(term.getSelection(), prefs.copyTrimsGutter)).catch(() => {});
          return ok({ said: 'The selection is copied.' });
        } }),
      registerScoped('terminal.paste', { where: 'terminal', description: 'Paste the clipboard into the terminal (Paste into Terminal).', userOnly: TERMINAL_PASTE_USER_ONLY }, { root: () => node,
        run: (_args, context) => {
          if (!keysOn(context) || !ready || !navigator.clipboard) return fail('unavailable', 'The terminal can’t take a paste now.');
          pasteFromClipboard();
          return ok({ said: 'The clipboard is pasted.' });
        } }),
    ];
    const focus = () => callbacks.current.onFocus();
    const hover = () => {
      if (prefs.focusFollowsMouse && !node.closest('[inert]')) term.focus();
    };
    const replayedWheel = new WeakSet<WheelEvent>();
    const tuiWheel = (event: WheelEvent) => {
      const mode = term.modes.mouseTrackingMode;
      const count = prefs.tuiScrollSpeed;
      if (count === 1 || mode === 'none' || mode === 'x10' || event.shiftKey || !event.deltaY ||
          replayedWheel.has(event) || !event.target) return;
      const legacy = event as WheelEvent & { wheelDeltaY?: number };
      // A trackpad already has a continuous rate. Scale only wheel notches.
      if (event.deltaMode === 0 && Math.abs(legacy.wheelDeltaY ?? 0) < 100) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const init = {
        bubbles: true, cancelable: true, deltaMode: 1, deltaY: Math.sign(event.deltaY),
        clientX: event.clientX, clientY: event.clientY, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
      };
      for (let report = 0; report < count; report++) {
        const wheel = new WheelEvent('wheel', init);
        replayedWheel.add(wheel);
        event.target.dispatchEvent(wheel);
      }
    };
    const middle = (event: MouseEvent) => {
      if (linkTookMiddle) { linkTookMiddle = false; event.preventDefault(); return; }
      const primarySelection = event.button === 1 && middleClickPasteEnabled(platform) ? readPrimarySelection() : '';
      if (primarySelection && ready) {
        event.preventDefault();
        term.paste(primarySelection);
      }
    };
    const menu = (event: MouseEvent) => {
      if (event.shiftKey) return;
      event.preventDefault();
      if (prefs.rightClickPaste && !event.ctrlKey && !askedByFinger(event) && ready && navigator.clipboard) {
        pasteFromClipboard();
      } else {
        setLinkRequest(undefined);
        setContext({ x: event.clientX, y: event.clientY });
        contextPoint.current = { x: event.clientX, y: event.clientY };
      }
    };
    // Native copy (Cmd/Ctrl-C, Edit › Copy) writes the trimmed selection, as Orca's installTerminalNativeCopyGutterTrim.
    const nativeCopy = (event: ClipboardEvent) => {
      if (!term.hasSelection() || !event.clipboardData) return;
      event.clipboardData.setData('text/plain', terminalClipboardSelection(term.getSelection(), prefs.copyTrimsGutter));
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    term.element?.addEventListener('copy', nativeCopy, { capture: true });
    // The JIS Yen key sends a backslash when asked (Orca's terminal-pane-pane-input: resolveTerminalJisYenInput).
    term.attachCustomKeyEventHandler(event => {
      const yen = resolveTerminalJisYenInput(event, { enabled: prefs.jisYenToBackslash, isMac: platform === 'darwin' });
      if (!yen) return true;
      if (yen.type === 'input') term.input(yen.data);
      return false;
    });
    const observe = new ResizeObserver(scheduleFit);
    observe.observe(node);
    const refreshTheme = () => {
      const slot = terminalDisplaySlot(root);
      const palette = terminalPalette(node, look, slot);
      term.options.theme = palette;
      // Orca's contrast floor (terminal-contrast-correction): 4.5 on a light background, 3 on a dark one, unless set
      // or the window's theme sets its own terminal colours.
      term.options.minimumContrastRatio = resolveTerminalMinimumContrastRatio(palette.background, slot,
        prefs.minimumContrast ?? (drawsWindowTheme(node, look, slot) ? 1 : undefined));
      scheduleFit();
    };
    const applyLook = () => {
      const style = node.parentElement?.style;
      style?.setProperty('--fm-terminal-pad-x', look.paddingX + 'px');
      style?.setProperty('--fm-terminal-pad-y', look.paddingY + 'px');
      style?.setProperty('--fm-terminal-dim', String(look.inactivePaneOpacity));
      node.parentElement?.toggleAttribute('data-translucent', look.backgroundOpacity < 1);
      const firstKey = look.hidePointer && node.classList.contains('fm-terminal-typing');
      node.classList.toggle('fm-terminal-typing', firstKey);
      Object.assign(term.options, { fontFamily: terminalFont(look, font()), fontSize: look.fontSize,
        fontWeight: look.fontWeight, fontWeightBold: look.fontWeightBold, lineHeight: look.lineHeight,
        cursorStyle: look.cursorShape, cursorBlink: look.cursorBlink });
      const ligatures = look.ligatures === 'on'
        || look.ligatures === 'auto' && knownLigatureFont.test((look.fontFamily || font()).split(',')[0] ?? '');
      term.element?.style.setProperty('font-feature-settings', ligatures ? '"calt" on' : '"calt" off');
      if (ligatures && ligatureJoiner === undefined) {
        ligatureJoiner = term.registerCharacterJoiner(text => Array.from(text.matchAll(commonLigatures), match =>
          [match.index!, match.index! + match[0].length]));
      } else if (!ligatures && ligatureJoiner !== undefined) {
        term.deregisterCharacterJoiner(ligatureJoiner);
        ligatureJoiner = undefined;
      }
      refreshTheme();
    };
    applyLook();
    const unwatchLook = watchTerminalAppearance(() => { look = readTerminalAppearance(); applyLook(); });
    const keydown = () => { if (look.hidePointer) node.classList.add('fm-terminal-typing'); };
    const mousemove = () => node.classList.remove('fm-terminal-typing');
    node.addEventListener('keydown', keydown, true);
    node.addEventListener('pointermove', mousemove);
    const appearance = new MutationObserver(refreshTheme);
    appearance.observe(root, { attributes: true, attributeFilter: ['data-constellation-theme', 'data-constellation-mode', 'data-theme', 'style'] });
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    system.addEventListener('change', refreshTheme);
    void document.fonts.ready.then(() => { if (!disposed) scheduleFit(); });
    node.addEventListener('focusin', focus);
    node.addEventListener('pointerenter', hover);
    node.addEventListener('auxclick', middle);
    node.addEventListener('contextmenu', menu);
    // The screen keeps a finger's touches to scroll with, so no click comes of a tap: the tap gives it the keyboard.
    const untap = fingerTap(node, () => term.focus());
    node.addEventListener('wheel', tuiWheel, { capture: true, passive: false });
    if (focused && !keyboardWaits()) term.focus();
    return () => {
      disposed = true;
      window.clearTimeout(reconnectTimer);
      socket.close();
      observe.disconnect();
      appearance.disconnect();
      unwatch();
      unwatchLook();
      node.removeEventListener('keydown', keydown, true);
      node.removeEventListener('pointermove', mousemove);
      system.removeEventListener('change', refreshTheme);
      window.removeEventListener('keydown', trackOption, true);
      window.removeEventListener('keyup', trackOption, true);
      window.removeEventListener('blur', clearOption);
      node.removeEventListener('focusin', focus);
      node.removeEventListener('pointerenter', hover);
      node.removeEventListener('auxclick', middle);
      node.removeEventListener('contextmenu', menu);
      untap();
      node.removeEventListener('wheel', tuiWheel, true);
      term.element?.removeEventListener('copy', nativeCopy, { capture: true });
      linkProvider.dispose();
      pointerGesture.dispose();
      cancelAnimationFrame(animation);
      window.clearTimeout(liveTimer);
      handles.forEach(item => item.dispose());
      commandsOff.forEach(off => off());
      term.dispose();
      emulator.current = undefined;
      search.current = undefined;
    };
  }, [home, handle, attempt, platform]);

  function findKey(event: KeyboardEvent) {
    if (event.key === 'Escape') { event.preventDefault(); closeFind(); }
    if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey); }
  }

  const status = {
    connecting: 'Connecting…', ready: '', 'read-only': 'Read-only', stopped: 'Terminal stopped', unavailable: 'Terminal disconnected',
  }[state];
  return <section className="fm-terminal-emulator" hidden={hidden} data-active={focused ? '' : undefined}>
    <div className="fm-terminal-grid" ref={screen} data-terminal-state={state} />
    {find && <div className="fm-terminal-find" role="search" onKeyDown={findKey}>
      <MagnifyingGlass aria-hidden size={14} />
      <input ref={textbox} aria-label="Find in terminal" value={query} onChange={event => setQuery(event.target.value)} />
      {query && <output aria-live="polite">{results?.resultCount ? `${results.resultIndex + 1} of ${results.resultCount}` : 'No matches'}</output>}
      <Tooltip label="Find previous"><button type="button" className="fm-icon" aria-label="Find previous" onClick={() => step(true)}><CaretUp aria-hidden size={14} /></button></Tooltip>
      <Tooltip label="Find next"><button type="button" className="fm-icon" aria-label="Find next" onClick={() => step(false)}><CaretDown aria-hidden size={14} /></button></Tooltip>
      <Tooltip label="Close search"><button type="button" className="fm-icon" aria-label="Close search" onClick={closeFind}><X aria-hidden size={14} /></button></Tooltip>
    </div>}
    {context && screen.current && <PopupMenu anchor={screen.current} point={context} label="Terminal actions" items={menuRows()}
      close={() => { setContext(undefined); emulator.current?.focus(); }} />}
    {addToChat && screen.current && <PopupMenu anchor={screen.current} point={addToChat.point} label={ADD_TO_CHAT_WORDS.label}
      items={addToChat.items.map(item => ({ ...item, action: () => { setAddToChat(undefined); item.action(); } }))}
      close={() => { setAddToChat(undefined); emulator.current?.focus(); }} />}
    {fork && <ForkDialog fork={fork} copy={copy} say={say} onClose={() => { setFork(undefined); emulator.current?.focus(); }} />}
    {handOff && <TerminalHandOff terminal={handle} say={say}
      capture={() => emulator.current ? terminalContextText(emulator.current) : ''}
      onClose={() => { setHandOff(false); emulator.current?.focus(); }} />}
    {linkRequest && <TerminalLinkActions request={linkRequest} close={() => setLinkRequest(undefined)} />}
    {(status || notice) && <div className="fm-terminal-status" role="status">{status || notice}{state === 'unavailable' &&
      <button type="button" onClick={() => { autoRetries.current = 0; retry(value => value + 1); }}>Reconnect</button>}</div>}
  </section>;
}

/** Orca's link popover (components/link-actions/LinkActionPopover.tsx) in Fire's overlay: the destination with its copy
 *  button, then the primary row (⌘/Ctrl Click), the alternate (⇧⌘/Ctrl Click) and the rest. */
function TerminalLinkActions({ request, close }: { request: TerminalLinkActionRequest; close: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const mac = shortcutPlatform() === 'darwin';
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!(event.target instanceof Node && box.current?.contains(event.target))) close(); };
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') { close(); request.restoreFocus(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); };
  }, [request]);
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    node.style.left = Math.max(8, Math.min(request.anchorX, window.innerWidth - node.offsetWidth - 8)) + 'px';
    node.style.top = Math.max(8, request.anchorY - node.offsetHeight - 6) + 'px';
  }, [request]);
  const run = (action: { run: () => void | Promise<void> }) => { close(); request.restoreFocus(); void action.run(); };
  const copyable = request.kind === 'file' || request.kind === 'url';
  const copyLabel = copied ? TERMINAL_LINK_POPOVER_WORDS.copied
    : request.kind === 'file' ? TERMINAL_LINK_POPOVER_WORDS.copyFilePath : TERMINAL_LINK_POPOVER_WORDS.copyLink;
  const keys = (shortcut: 'primary' | 'alternate' | null) => shortcut === 'alternate' ? `⇧${mac ? '⌘' : 'Ctrl'} Click`
    : shortcut === 'primary' ? `${mac ? '⌘' : 'Ctrl'} Click` : null;
  const row = (action: TerminalLinkActionRequest['primary'], shortcut: 'primary' | 'alternate' | null) =>
    <button type="button" key={action.label} className="fm-overlay-item" role="menuitem" onClick={() => run(action)}>
      <span className="fm-overlay-item-name">{action.label}</span>{keys(shortcut) && <kbd data-key-hint="">{keys(shortcut)}</kbd>}
    </button>;
  return <div ref={box} className="fm-overlay fm-overlay--menu fm-popup-menu fm-terminal-link-actions" role="menu"
    aria-label={request.destination} data-terminal-link-action-popover="">
    <div className="fm-terminal-link-head">
      <span data-terminal-link-destination="" title={request.destination}>{request.destination}</span>
      {copyable && <Tooltip label={copyLabel}><button type="button" className="fm-icon" aria-label={copyLabel}
        onClick={() => void copy(request.copyValue ?? request.destination).then(() => setCopied(true), () => {})}>
        <Copy aria-hidden size={13} /></button></Tooltip>}
    </div>
    {row(request.primary, 'primary')}
    {request.alternate && row(request.alternate, 'alternate')}
    {request.secondaryActions?.map(action => row(action, null))}
  </div>;
}
