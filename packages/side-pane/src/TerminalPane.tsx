import { useEffect, useRef, useState } from 'react';
import { Columns, MagnifyingGlass, Rows, Stop, TerminalWindow, X } from '@phosphor-icons/react';
import { shortcutsEnabled } from '@elmo/ui/shortcuts';
import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import type { CallContext } from '@elmo/surface/actions';
import { Tooltip } from '@elmo/ui/Tooltip';
import { holdKeyboard } from '@elmo/ui/finger-focus';
import { TerminalQuickCommands } from './TerminalQuickCommands';
import { TerminalEmulator, type TerminalPaneMenu, type TypeRequest } from './TerminalEmulator';
import { dropText, shellDroppedPaths } from './terminal-drop';
import { terminalShellKind } from '@elmo/ui/client-platform';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { readField, type TerminalResultBinding } from './list-with-details';
import { invokeViewCommand, refusal } from './view-command';
import { clearTerminalAttention, useTerminalAttention } from './terminal-attention';
import { readTerminalAppearance, terminalDisplaySlot, terminalSlot, watchTerminalAppearance } from './terminal-appearance';
import type { TerminalLive, TerminalSplit } from './terminal-tabs';
import './terminal-pane.css';

type TerminalPaneLayout = TerminalSplit;

/** What a terminal pane runs in its app: the handle's field, the send (quick commands) and, when it has one, the stop. */
export type TerminalPaneBinding = Pick<TerminalResultBinding, 'handle' | 'send' | 'stop'>;

export type TerminalPaneTarget = {
  home: string;
  handle: string;
  workspace?: string;
  binding: TerminalPaneBinding;
  title: string;
  canSplit: boolean;
  /** A terminal ended; `untouched` when nothing was typed in it here. */
  onStopped: (handle?: string, untouched?: boolean) => void;
  /** A terminal's live title and agent state changed, as its app reports them. */
  onLive?: (handle: string, live: TerminalLive) => void;
  /** Where focus goes back to when the window-wide terminal closes; a pane's tab has none. */
  trigger?: HTMLButtonElement;
  memory?: { layout?: TerminalPaneLayout };
};

/** `chrome`: 'window', the terminal over the window with its own title and ✕ (a door without terminal tabs, the floating workspace); 'tab', a
 *  pane's tab (Fire's floor), whose strip carries the title and the ✕. In a tab, a split's ✕ closes that terminal in its
 *  app (`closeOne`, which asks first while a process runs), as Orca's pane close does. */
/** Orca's words for files whose paths the page can't read (its title, then its description). */
export const DROP_UNRESOLVED = 'Orca couldn’t read a path for the dropped files. Save them to disk first, then drop the saved files.';

export default function TerminalPane({ target, dismiss, stepTab, chrome = 'window', closeOne, leave, agentChat, agentSessionId = null }: {
  target: TerminalPaneTarget; dismiss: () => void; stepTab?: (step: number) => boolean;
  chrome?: 'window' | 'tab'; closeOne?: (handle: string) => Promise<boolean>;
  /** In a tab: show the pane's chat (Switch between Chat UI and terminal); false when the pane has none. */
  leave?: () => boolean;
  /** A terminal agent's tab: its menu offers Continue in chat, as Orca's does for an agent's terminal. */
  agentChat?: boolean;
  /** The agent's own session id, when the terminal runs an agent whose hooks reported one (Copy Session ID). */
  agentSessionId?: string | null;
}) {
  const { home, binding, title, canSplit, onStopped, workspace, memory } = target;
  const frame = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const root = document.documentElement;
    const update = () => {
      const look = readTerminalAppearance();
      const slot = terminalSlot(look, terminalDisplaySlot(root));
      element.style.setProperty('--fm-terminal-divider', look[`${slot}Divider`]);
      element.style.setProperty('--fm-terminal-divider-width', look.dividerThickness + 'px');
    };
    const unwatch = watchTerminalAppearance(update);
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ['data-constellation-mode'] });
    const system = matchMedia('(prefers-color-scheme: dark)');
    system.addEventListener('change', update);
    update();
    return () => { unwatch(); observer.disconnect(); system.removeEventListener('change', update); };
  }, []);
  const attention = useTerminalAttention(home, workspace);
  const acknowledge = () => { if (workspace && attention) clearTerminalAttention(home, workspace); };
  const [layout, setLayout] = useState<TerminalPaneLayout>(() => memory?.layout ?? {
    handles: [target.handle], active: target.handle, paneTitles: {}, direction: 'vertical', stopped: [],
  });
  const latestLayout = useRef(layout);
  const { handles, active, expanded, paneTitles, direction, stopped } = layout;
  const [titleEdit, setTitleEdit] = useState<string>();
  const shownTitle = paneTitles[active] || title;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [findRequest, setFindRequest] = useState(0);
  const [typeRequest, setTypeRequest] = useState<TypeRequest | null>(null);
  const [quick, setQuick] = useState(false);
  const [confirm, setConfirm] = useState<HTMLButtonElement>();
  const commandTarget = { home, kind: 'terminal', id: active };
  const isStopped = stopped.includes(active);

  function changeLayout(change: (current: TerminalPaneLayout) => TerminalPaneLayout) {
    const current = memory?.layout ?? latestLayout.current;
    const next = change(current);
    latestLayout.current = next;
    if (memory) memory.layout = next;
    setLayout(next);
  }

  function focus(handle: string) {
    changeLayout(current => handle === current.active ? current : {
      ...current, active: handle, expanded: current.expanded ? handle : undefined,
    });
  }

  function stopNotice(handle: string, untouched: boolean) {
    changeLayout(current => current.stopped.includes(handle) ? current : {
      ...current, stopped: [...current.stopped, handle],
    });
    onStopped(handle, untouched);
  }

  async function stop() {
    if (!binding.stop) return;
    setConfirm(undefined);
    setBusy(true);
    setError('');
    try {
      const answer = await invokeViewCommand(binding.stop, commandTarget, {});
      if (readField(answer, 'close.ptyKilled') !== true) throw new Error('Stop was not acknowledged');
      stopNotice(active, false);
    } catch (refused) { setError(refusal(refused, 'Not stopped')); }
    finally { setBusy(false); }
  }

  async function split(nextDirection: typeof direction) {
    if (busy || isStopped) return;
    const letGo = holdKeyboard(); // a finger's tap brings the keyboard now; the new terminal takes it when it is there
    setBusy(true);
    setError('');
    try {
      const answer = await invokeViewCommand('terminals.split', commandTarget, { direction: nextDirection });
      const created = readField(answer, 'split.handle') ?? readField(answer, 'split.terminal.handle');
      if (typeof created !== 'string' || !created) throw new Error('Missing terminal handle');
      changeLayout(current => ({ ...current, direction: nextDirection, expanded: undefined, active: created,
        handles: [...new Set([...current.handles, created])] }));
    } catch (refused) { letGo(); setError(refusal(refused, 'Didn’t split')); }
    finally { setBusy(false); }
  }

  function drop(handle: string) {
    changeLayout(current => {
      const remaining = current.handles.filter(row => row !== handle);
      return { ...current, handles: remaining, expanded: undefined, stopped: current.stopped.filter(row => row !== handle),
        active: current.active !== handle ? current.active : remaining[Math.max(0, current.handles.indexOf(handle) - 1)]! };
    });
  }

  function close() {
    if (handles.length === 1) { dismiss(); return; }
    const handle = active;
    if (!closeOne || stopped.includes(handle)) { drop(handle); return; }
    void closeOne(handle).then(closed => { if (closed) drop(handle); });
  }

  // The pane's keys run these commands (the window as data), for the pane that holds the key; Close Tab in a
  // terminal closes its view too (tab.close hands it here). A key reaches them from inside a terminal of the pane (its
  // xterm), as the terminal handed them on before.
  const usable = (context: CallContext) => (!context.key || shortcutsEnabled && !!context.key.target?.closest('.xterm')) && !busy && !confirm && !context.key?.event.repeat;
  const busyNow = () => fail('unavailable', 'The terminal is busy.');
  useScopedCommands('terminal pane', frame, {
    'terminal.close': { description: 'Close the terminal (Close Terminal View): in a pane’s tab it closes in its app, asking first while a process runs; over the window only its view closes and it keeps running in its app.', run: (_args, context) => {
      if (!usable(context)) return busyNow();
      if (chrome === 'tab' && !context.key) return fail('unavailable', 'Only the user closes a terminal.');
      close();
      return ok({ said: chrome === 'tab' ? 'The terminal is closing.' : 'The terminal’s view is closed.' });
    } },
    'terminal.split': { description: 'Split the terminal right or down with a new one (Split Terminal Right, Split Terminal Down).',
      properties: { direction: { type: 'string', enum: ['right', 'down'], description: 'Where the new terminal goes.' } }, required: ['direction'],
      run: (args, context) => {
        if (!usable(context) || !canSplit) return fail('unavailable', 'This terminal can’t split.');
        void split(args.direction === 'down' ? 'horizontal' : 'vertical');
        return ok({ said: 'The terminal is split.' });
      } },
    'terminal.focus': { description: 'Focus the next (step 1) or previous (step -1) terminal of the split (Focus Next and Previous Terminal Pane).',
      properties: { step: { type: 'number', description: '1: the next; -1: the previous.' } }, required: ['step'],
      run: (args, context) => {
        if (!usable(context) || handles.length < 2) return fail('unavailable', 'The terminal has one pane.');
        const step = Number(args.step) < 0 ? -1 : 1;
        focus(handles[(handles.indexOf(active) + step + handles.length) % handles.length]);
        return ok({ said: 'The other terminal has the keyboard.' });
      } },
    'terminal.expand': { description: 'Show the focused terminal of a split alone, or the split again (Expand / collapse pane).', run: (_args, context) => {
      if (!usable(context) || handles.length < 2) return fail('unavailable', 'The terminal has one pane.');
      changeLayout(current => ({ ...current, expanded: current.expanded === active ? undefined : active }));
      return ok({ said: expanded === active ? 'The split shows again.' : 'The terminal shows alone.' });
    } },
    'terminal.equalize': { description: 'Show every terminal of the split again, sized alike (Equalize pane sizes).', run: (_args, context) => {
      if (!usable(context)) return busyNow();
      changeLayout(current => ({ ...current, expanded: undefined }));
      return ok({ said: 'The split shows every terminal.' });
    } },
    'terminal.setTitle': { description: 'Open the focused terminal’s title for the user to type (Set Title…).', run: (_args, context) => {
      if (!usable(context)) return busyNow();
      setTitleEdit(paneTitles[active] ?? '');
      return ok({ said: 'The terminal’s title is open to type.' });
    } },
    'terminal.clearTitle': { description: 'Give the focused terminal its own title back (Clear Pane Title).', run: (_args, context) => {
      if (!usable(context)) return busyNow();
      changeLayout(current => {
        const next = { ...current.paneTitles };
        delete next[active];
        return { ...current, paneTitles: next };
      });
      return ok({ said: 'The terminal has its own title.' });
    } },
    'terminal.tab': { description: 'Show the next (step 1) or previous (step -1) terminal tab of this workspace (Next terminal tab, Previous terminal tab).',
      properties: { step: { type: 'number', description: '1: the next; -1: the previous.' } }, required: ['step'],
      run: (args, context) => {
        if (!usable(context) || !stepTab?.(Number(args.step) < 0 ? -1 : 1)) return fail('unavailable', 'This workspace has one terminal tab.');
        return ok({ said: 'The other terminal tab shows.' });
      } },
    'terminal.toggleChat': { description: 'Leave the terminal for the chat it was opened over (Switch between Chat UI and terminal).', run: (_args, context) => {
      if (!usable(context)) return busyNow();
      if (chrome === 'tab') return leave?.() ? ok({ said: 'The chat shows.' }) : fail('unavailable', 'This pane has no chat.');
      dismiss();
      return ok({ said: 'The chat shows.' });
    } },
    'terminal.quickCommands': { description: 'Open or close the terminal’s quick commands (Toggle Quick Commands menu). The user’s own: they run in the terminal.',
      userOnly: 'Only the user runs quick commands in a terminal.', run: (_args, context) => {
        if (!usable(context) || home !== 'orca' || (context.key && !context.key.event.isTrusted)) return fail('unavailable', 'This terminal has no quick commands.');
        setQuick(value => !value);
        return ok({ said: quick ? 'Quick commands are closed.' : 'Quick commands are open.' });
      } },
  });

  // The pane's rows of the terminal's context menu (Orca's TerminalContextMenu), for the terminal right-clicked: its
  // right-click focused it first, so `active` is that terminal.
  const paneMenu = (handle: string): TerminalPaneMenu => ({
    count: handles.length, anyExpanded: expanded !== undefined, expanded: expanded === handle, canSplit: canSplit && !isStopped,
    hasCustomTitle: !!paneTitles[handle], canToggleChat: chrome === 'tab' && !!agentChat && !!leave, chatView: false,
    canQuickCommands: home === 'orca', agentSessionId: handle === target.handle ? agentSessionId : null,
    run: id => {
      if (id === 'splitRight') void split('vertical');
      else if (id === 'splitDown') void split('horizontal');
      else if (id === 'equalize') changeLayout(current => ({ ...current, expanded: undefined }));
      else if (id === 'expand') changeLayout(current => ({ ...current, expanded: current.expanded === handle ? undefined : handle }));
      else if (id === 'setTitle') setTitleEdit(paneTitles[handle] ?? '');
      else if (id === 'clearPaneTitle') changeLayout(current => {
        const next = { ...current.paneTitles };
        delete next[handle];
        return { ...current, paneTitles: next };
      });
      else if (id === 'closePane') close();
      else if (id === 'toggleChat') leave?.();
      else if (id === 'quickCommands') setQuick(true);
    },
  });

  return <section ref={frame} className="fm-terminal-pane" data-fire-terminal="" data-attention={attention || undefined} aria-label={shownTitle}
    onPointerDownCapture={acknowledge} onKeyDownCapture={acknowledge}
    // Files dropped from the system: their paths are typed into the terminal, quoted, as Orca's desktop does
    // (terminal-drop.ts). The page gets no path for a dropped file; the app around it hands them over. Where it can't
    // (a browser, an older app), nothing is typed and Orca's words say why, as Orca's web client does
    // (use-os-file-drop-owner.ts, native-file-drop-rejection-message.ts).
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      const into = active;
      void shellDroppedPaths([...event.dataTransfer.files]).then(paths => {
        if (!paths) { setError(DROP_UNRESOLVED); return; }
        setError('');
        setTypeRequest(last => ({ n: (last?.n ?? 0) + 1, handle: into, text: dropText(paths, terminalShellKind()) }));
      });
    }}>
    <header className="fm-terminal-bar" data-chrome={chrome}>
      {chrome === 'window' ? <div className="fm-terminal-title"><TerminalWindow size={15} aria-hidden /><span>{shownTitle}</span></div>
        : <div className="fm-terminal-title" />}
      <div className="fm-terminal-tools">
        <Tooltip label="Find in terminal"><button type="button" className="fm-icon" aria-label="Find in terminal"
          // The bar is drawn a moment after the tap: for a finger the keyboard comes now and passes to its field.
          onClick={() => { holdKeyboard(); setFindRequest(value => value + 1); }}><MagnifyingGlass aria-hidden size={15} /></button></Tooltip>
        {canSplit && <>
          <Tooltip label="Split right"><button type="button" className="fm-icon" aria-label="Split right" disabled={busy || isStopped}
            onClick={() => void split('vertical')}><Columns aria-hidden size={15} /></button></Tooltip>
          <Tooltip label="Split down"><button type="button" className="fm-icon" aria-label="Split down" disabled={busy || isStopped}
            onClick={() => void split('horizontal')}><Rows aria-hidden size={15} /></button></Tooltip>
        </>}
        {binding.stop && <Tooltip label="Stop terminal"><button type="button" className="fm-icon" aria-label="Stop terminal" disabled={busy || isStopped}
          onClick={event => setConfirm(event.currentTarget)}><Stop aria-hidden size={15} /></button></Tooltip>}
        {chrome === 'window' ? <Tooltip label="Close terminal view"><button type="button" className="fm-icon" aria-label="Close terminal view" onClick={close}><X aria-hidden size={15} /></button></Tooltip>
          : handles.length > 1 ? <Tooltip label="Close terminal"><button type="button" className="fm-icon" aria-label="Close terminal" onClick={close}><X aria-hidden size={15} /></button></Tooltip>
          : null}
      </div>
    </header>
    {quick && <TerminalQuickCommands key={active} home={home} workspace={workspace} handle={active} binding={binding}
      close={() => {
        setQuick(false);
        frame.current?.querySelector<HTMLElement>('.fm-terminal-emulator[data-active] .xterm-helper-textarea')?.focus();
      }} />}
    {titleEdit !== undefined && <form className="fm-terminal-title-form" data-surface-human-only="" onSubmit={event => {
      event.preventDefault();
      if (!event.nativeEvent.isTrusted) return;
      const name = titleEdit.trim();
      changeLayout(current => ({ ...current, paneTitles: { ...current.paneTitles, [active]: name } }));
      setTitleEdit(undefined);
    }}>
      <label>Pane Title<input value={titleEdit} maxLength={100}
        autoFocus onChange={event => setTitleEdit(event.target.value)} /></label>
      <button type="submit" className="fm-overlay-control">Save</button>
      <button type="button" className="fm-overlay-control" onClick={() => setTitleEdit(undefined)}>Cancel</button>
    </form>}
    {error && <p className="fm-terminal-error" role="alert">{error}</p>}
    <div className="fm-terminal-split" data-direction={direction}>
      {handles.map((handle, index) => <TerminalEmulator key={handle} title={paneTitles[handle] || (index ? `${title}, pane ${index + 1}` : title)}
        workspace={workspace}
        hidden={expanded !== undefined && expanded !== handle}
        home={home} handle={handle} focused={active === handle} findRequest={findRequest}
        typeRequest={typeRequest?.handle === handle ? typeRequest : null}
        onFocus={() => focus(handle)} onStopped={(untouched) => stopNotice(handle, untouched)} pane={paneMenu(handle)}
        onLive={target.onLive && (live => target.onLive?.(handle, live))} />)}
    </div>
    {confirm && <WorldCommandConfirm portal={confirm.closest('dialog') ?? undefined} pending={{ action: { label: 'Stop terminal' }, trigger: confirm, cancelLabel: 'Cancel' }}
      onClose={() => setConfirm(undefined)} onConfirm={event => { if (event.nativeEvent.isTrusted) void stop(); }} />}
  </section>;
}
