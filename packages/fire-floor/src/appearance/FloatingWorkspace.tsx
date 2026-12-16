import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowsIn, ArrowsOut, Plus, TerminalWindow, X } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { useCommand } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import type { CallContext } from '@elmo/surface/actions';
import type { TerminalSplit } from '@elmo/side-pane/terminal-tabs';
import { invokeViewCommand } from '@elmo/side-pane/view-command';
import { confirmWindowAction, useWindowPreferences } from './window-preferences';

const TerminalPane = lazy(() => import('@elmo/side-pane/TerminalPane'));
const terminalBinding = { handle: 'terminal.handle', send: 'terminals.send', stop: 'terminals.close' };
/** Orca's floating workspace (FLOATING_TERMINAL_WORKTREE_ID): one per host, no repo; its terminals start in its folder. */
const FLOATING_WORKSPACE = 'global-floating-terminal';
/** Orca keeps the floating workspace's tabs per client (never mirrored from the host); Fire keeps its own, here. */
const TABS_KEY = 'fire.floating.tabs';
type FloatingTab = { handle: string; title: string; layout?: TerminalSplit };

function loadTabs(): FloatingTab[] {
  try {
    const rows = JSON.parse(localStorage.getItem(TABS_KEY) ?? '[]');
    return Array.isArray(rows) ? rows.filter((row): row is FloatingTab => typeof row?.handle === 'string' && !!row.handle
      && typeof row.title === 'string').slice(0, 50) : [];
  } catch { return []; }
}
function saveTabs(tabs: FloatingTab[]) {
  try { localStorage.setItem(TABS_KEY, JSON.stringify(tabs)); } catch { /* storage full or off: the tabs live this session */ }
}

/** `status`: where its button goes (the right rail's foot, or the status strip); null, no button (its key still opens it).
 *  Orca's floating workspace: terminal tabs, each splittable, in Orca's own floating scope on the host (not the selected
 *  workspace), starting in the floating folder (Orca's floatingTerminalCwd, '~' unless the user picks one). */
export function FloatingWorkspace({ status }: { status: HTMLElement | null }) {
  const prefs = useWindowPreferences();
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [tabs, setTabs] = useState<FloatingTab[]>(loadTabs);
  const [current, setCurrent] = useState<string | undefined>(() => tabs[0]?.handle);
  const [pending, setPending] = useState<{ trigger: HTMLButtonElement; path: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const visible = prefs.floatingEnabled && open;

  useEffect(() => {
    if (!visible) return;
    const frame = dialog.current;
    frame?.showModal();
    return () => { frame?.close(); button.current?.focus(); };
  }, [visible]);
  // Its keys run these commands (the window as data). The floating workspace is the user's own, as its button is.
  const usable = (context: CallContext) => !(context.key && !context.key.event.isTrusted)
    && !document.querySelector('.fm-connected-settings, .fm-settings-dialog[open]');
  const own = 'Only the user opens the floating workspace.';
  useCommand('floating.toggle', 'Open or close the floating workspace (Toggle Floating Terminal). The user’s own.', {}, [], (_args, context) => {
    if (!usable(context)) return fail('unavailable', 'Settings are open.');
    setOpen(previous => !previous);
    return ok({ said: visible ? 'The floating workspace is closed.' : 'The floating workspace is open.' });
  }, { userOnly: own, enabled: prefs.floatingEnabled });
  useCommand('floating.maximize', 'Make the open floating workspace large (Maximize Floating Workspace Panel). The user’s own.', {}, [], (_args, context) => {
    if (!usable(context) || !visible) return fail('unavailable', 'The floating workspace is not open.');
    setExpanded(true);
    return ok({ said: 'The floating workspace is large.' });
  }, { userOnly: own, enabled: prefs.floatingEnabled });
  useCommand('floating.minimize', 'Make the open floating workspace its usual size (Minimize Floating Workspace Panel). The user’s own.', {}, [], (_args, context) => {
    if (!usable(context) || !visible) return fail('unavailable', 'The floating workspace is not open.');
    setExpanded(false);
    return ok({ said: 'The floating workspace is its usual size.' });
  }, { userOnly: own, enabled: prefs.floatingEnabled });

  // The tabs and their splits are kept as they change (a tab opens, closes or is left; never per key or pointer move).
  useEffect(() => saveTabs(tabs), [tabs]);
  const memories = useRef(new Map<string, { layout?: TerminalSplit }>());
  const memoryOf = (tab: FloatingTab) => {
    let memory = memories.current.get(tab.handle);
    if (!memory) memories.current.set(tab.handle, memory = { layout: tab.layout });
    return memory;
  };
  const keepLayouts = () => setTabs(rows => rows.map(row => ({ ...row, layout: memories.current.get(row.handle)?.layout ?? row.layout })));
  const active = tabs.find(tab => tab.handle === current) ?? tabs[0];

  async function create({ trigger, path }: NonNullable<typeof pending>) {
    setPending(undefined);
    setBusy(true);
    setError('');
    try {
      const { handle } = await confirmWindowAction<{ handle: string }>('terminal', { path });
      if (typeof handle !== 'string' || !handle) throw new Error('No terminal handle.');
      keepLayouts();
      setTabs(rows => [...rows, { handle, title: tabTitle(rows.length) }]);
      setCurrent(handle);
      trigger.blur();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not open a floating terminal.'); }
    finally { setBusy(false); }
  }
  function forget(handle: string) {
    memories.current.delete(handle);
    setTabs(rows => {
      const index = rows.findIndex(row => row.handle === handle);
      const next = rows.filter(row => row.handle !== handle);
      if (current === handle) setCurrent(next[Math.max(0, index - 1)]?.handle);
      return next;
    });
  }
  /** A tab's ✕: its terminals close in Orca (as closing a tab does there); a stopped one is only forgotten. */
  async function closeTab(tab: FloatingTab) {
    const handles = memories.current.get(tab.handle)?.layout?.handles ?? tab.layout?.handles ?? [tab.handle];
    await Promise.all(handles.map(handle => invokeViewCommand('terminals.close', { home: 'orca', kind: 'terminal', id: handle }, {})
      .catch(() => undefined)));
    forget(tab.handle);
  }
  const ask = (trigger: HTMLButtonElement) => setPending({ trigger, path: prefs.floatingDirectory });

  if (!prefs.floatingEnabled) return null;
  const control = <button type="button" className="fm-icon" ref={button}
    aria-label="Floating Workspace" title="Floating Workspace" aria-expanded={visible} data-surface-human-only=""
    onClick={event => { if (event.nativeEvent.isTrusted && !document.querySelector('.fm-connected-settings, .fm-settings-dialog[open]')) setOpen(true); }}>
    <TerminalWindow size={17} aria-hidden />
  </button>;
  return <>
    {status ? createPortal(control, status) : null}
    {visible && createPortal(<dialog onClose={keepLayouts} className="fm-floating-workspace" ref={dialog} data-expanded={expanded || undefined}
      aria-label="Floating Workspace" data-surface-human-only="" onCancel={event => { event.preventDefault(); if (!pending) setOpen(false); }}>
      <header><h2>Floating Workspace</h2>
        <button type="button" className="fm-icon" aria-label={expanded ? 'Restore Floating Workspace' : 'Maximize Floating Workspace'} onClick={() => setExpanded(!expanded)}>
          {expanded ? <ArrowsIn aria-hidden /> : <ArrowsOut aria-hidden />}
        </button>
        <button type="button" className="fm-icon" aria-label="Close Floating Workspace" onClick={() => setOpen(false)}><X aria-hidden /></button>
      </header>
      {error && <p role="alert">{error}</p>}
      {tabs.length > 0 && <div className="fm-floating-tabs" role="tablist" aria-label="Floating Workspace tabs">
        {tabs.map(tab => <div key={tab.handle} className="fm-floating-tab" data-active={tab === active || undefined}>
          <button type="button" role="tab" aria-selected={tab === active} onClick={() => { keepLayouts(); setCurrent(tab.handle); }}>
            <TerminalWindow aria-hidden size={14} /><span>{tab.title}</span></button>
          <button type="button" className="fm-icon" aria-label={`Close ${tab.title}`} onClick={() => void closeTab(tab)}><X aria-hidden size={12} /></button>
        </div>)}
        <button type="button" className="fm-icon" aria-label="New Terminal Tab" title="New Terminal Tab" disabled={busy}
          onClick={event => ask(event.currentTarget)}><Plus aria-hidden /></button>
      </div>}
      {active
        ? <Suspense fallback={<p role="status">Opening terminal…</p>}><TerminalPane key={active.handle} chrome="tab"
          target={{ home: 'orca', binding: terminalBinding, handle: active.handle, workspace: FLOATING_WORKSPACE, title: active.title,
            canSplit: true, memory: memoryOf(active), trigger: button.current ?? undefined,
            onStopped: (handle, untouched) => { if (handle === active.handle && untouched) forget(active.handle); },
            // The tab is named as its terminal names itself (Orca's live title), as the floor's tabs are.
            onLive: (handle, live) => { if (handle === active.handle && live.title && live.title !== active.title) {
              const title = live.title;
              setTabs(rows => rows.map(row => row.handle === handle ? { ...row, title } : row));
            } } }}
          closeOne={handle => invokeViewCommand('terminals.close', { home: 'orca', kind: 'terminal', id: handle }, {}).then(() => true, () => false)}
          dismiss={() => void closeTab(active)} /></Suspense>
        : <div className="fm-floating-empty">
          <button type="button" className="fm-overlay-control" disabled={busy} onClick={event => ask(event.currentTarget)}>
            <Plus aria-hidden /> New Terminal</button>
          {busy && <p role="status">Opening terminal…</p>}
        </div>}
      {pending && <ActionConfirm portal={dialog.current ?? undefined} pending={{ action: { label: 'New Terminal Tab' },
        title: pending.path || '~', trigger: pending.trigger, cancelLabel: 'Cancel' }}
        destructive={false} onClose={() => setPending(undefined)} onConfirm={event => {
          if (event.nativeEvent.isTrusted) void create(pending);
        }} />}
    </dialog>, document.body)}
  </>;
}

/** Orca's names for the floating workspace's terminals: Terminal, then Terminal 2, 3… */
function tabTitle(count: number) { return count ? `Terminal ${count + 1}` : 'Terminal'; }
