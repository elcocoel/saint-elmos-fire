'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { shortcutsEnabled } from '@elmo/ui/shortcuts';
import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import type { CallContext } from '@elmo/surface/actions';
import { TERMINAL_PASTE_USER_ONLY } from './terminal-words';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { invokeViewCommand, refusal } from './view-command';
import { readField, type TerminalResultBinding } from './list-with-details';

export function ListTerminal({ home, handle: initialHandle, binding, title, canSplit, onStopped, dismiss }: {
  home: string;
  handle: string;
  binding: TerminalResultBinding;
  title: string;
  canSplit: boolean;
  onStopped: () => void;
  dismiss: () => void;
}) {
  const root = useRef<HTMLDialogElement>(null);
  const output = useRef<HTMLPreElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const [handles, setHandles] = useState([initialHandle]);
  const [handle, setHandle] = useState(initialHandle);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const handleRef = useRef(initialHandle);
  handleRef.current = handle;
  const titleId = useId();
  const [lines, setLines] = useState<string[]>();
  const [status, setStatus] = useState<'opening' | 'running' | 'stopped' | 'unavailable'>('opening');
  const [confirm, setConfirm] = useState<HTMLButtonElement>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const stopped = status === 'stopped';
  const target = { home, kind: 'terminal', id: handle };

  useEffect(() => {
    const dialog = root.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    if (stopped) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let previous = '';
    let delay = 500;
    const read = async () => {
      try {
        if (document.hidden) return;
        const answer = await invokeViewCommand(binding.read, { home, kind: 'terminal', id: handle },
          { screen: true, limit: 140 }, controller.signal);
        if (controller.signal.aborted) return;
        const tail = readField(answer, 'terminal.tail');
        if (!Array.isArray(tail)) throw new Error('Unavailable');
        const next = tail.filter((line): line is string => typeof line === 'string');
        const text = JSON.stringify(next);
        if (text !== previous) setLines(next);
        delay = text === previous ? Math.min(4_000, delay * 2) : 500;
        previous = text;
        if (readField(answer, 'terminal.status') === 'exited') {
          setStatus('stopped');
          controller.abort();
          return;
        }
        setStatus('running');
      } catch {
        if (!controller.signal.aborted) setStatus('unavailable');
        delay = Math.min(8_000, delay * 2);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(read, delay);
      }
    };
    void read();
    const wake = () => { if (!document.hidden) setRefresh(value => value + 1); };
    document.addEventListener('visibilitychange', wake);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [binding.read, handle, home, refresh, stopped]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = new FormData(form).get('text');
    if (typeof text !== 'string' || !text.trim() || busy || stopped) return;
    setBusy(true);
    setError(undefined);
    try {
      const answer = await invokeViewCommand(binding.send, target, { text, enter: true });
      if (readField(answer, 'send.accepted') === false) throw new Error('Input locked');
      form.reset();
      setRefresh(value => value + 1);
    } catch (refused) {
      setError(refusal(refused, 'Could not send terminal input.'));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!binding.stop) return;
    setConfirm(undefined);
    setBusy(true);
    setError(undefined);
    try {
      const answer = await invokeViewCommand(binding.stop, target, {});
      if (readField(answer, 'close.ptyKilled') !== true) throw new Error('Stop was not acknowledged');
      setStatus('stopped');
      onStopped();
    } catch (refused) {
      setError(refusal(refused, 'Could not stop the terminal.'));
    } finally {
      setBusy(false);
    }
  }

  function focus(next: string) {
    if (handleRef.current === next) return;
    handleRef.current = next;
    setLines(undefined);
    setStatus('opening');
    setHandle(next);
    requestAnimationFrame(() => output.current?.focus());
  }

  async function split(direction: 'vertical' | 'horizontal') {
    setBusy(true);
    setError(undefined);
    try {
      const result = await invokeViewCommand('terminals.split', target, { direction });
      const created = readField(result, 'split.handle') ?? readField(result, 'split.terminal.handle');
      if (typeof created !== 'string' || !created) throw new Error('No terminal handle');
      setHandles(before => [...new Set([...before, created])]);
      focus(created);
    } catch (refused) {
      setError(refusal(refused, 'Could not split the terminal.'));
    } finally {
      setBusy(false);
    }
  }

  function searchOutput() {
    const view = output.current;
    const text = view?.firstChild;
    const selection = window.getSelection();
    if (!text || !query || !selection) return;
    const haystack = text.textContent?.toLowerCase() ?? '';
    const from = selection.anchorNode === text ? selection.anchorOffset + 1 : 0;
    const needle = query.toLowerCase();
    const found = haystack.indexOf(needle, from);
    const start = found < 0 ? haystack.indexOf(needle) : found;
    if (start === -1) return;
    selection.setBaseAndExtent(text, start, text, start + query.length);
    const bounds = selection.getRangeAt(0).getBoundingClientRect();
    if (view) view.scrollTop += bounds.top - view.getBoundingClientRect().top - view.clientHeight / 2;
  }

  // This terminal's keys run these commands (the window as data), while it holds the key (or, for an agent,
  // the keyboard). Close Tab inside it closes it too (tab.close hands it here).
  const usable = (context: CallContext) => (!context.key || shortcutsEnabled) && !busy && !confirm && !context.key?.event.repeat;
  const at = (context: CallContext) => (context.key ? context.key.target : document.activeElement);
  useScopedCommands('terminal', root, {
    'terminal.search': { description: 'Open the terminal’s find bar (Search Terminal Output).', run: (_args, context) => {
      if (!usable(context)) return fail('unavailable', 'The terminal is busy.');
      setSearch(true);
      requestAnimationFrame(() => searchBox.current?.focus());
      return ok({ said: 'The terminal’s find bar is open.' });
    } },
    'terminal.selectAll': { description: 'Select the terminal’s whole output (Select Terminal Output).', run: (_args, context) => {
      if (!usable(context) || !output.current || at(context) !== output.current) return fail('unavailable', 'The output doesn’t have the keyboard.');
      window.getSelection()?.selectAllChildren(output.current);
      return ok({ said: 'The output is selected.' });
    } },
    'terminal.copy': { description: 'Copy the terminal’s selection (Copy Terminal Selection).', run: (_args, context) => {
      const selection = window.getSelection();
      if (!usable(context) || !selection?.anchorNode || !output.current?.contains(selection.anchorNode) || selection.isCollapsed) {
        return fail('unavailable', 'Nothing is selected in the terminal.');
      }
      void navigator.clipboard.writeText(selection.toString()).catch(() => setError('Could not copy terminal output.'));
      return ok({ said: 'The selection is copied.' });
    } },
    'terminal.paste': { description: 'Paste the clipboard into the terminal’s input (Paste into Terminal).', userOnly: TERMINAL_PASTE_USER_ONLY, run: (_args, context) => {
      const field = input.current;
      if (!usable(context) || !field || field.disabled || at(context) !== field) return fail('unavailable', 'The input doesn’t have the keyboard.');
      const start = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? field.value.length;
      void navigator.clipboard.readText().then(text => {
        if (handleRef.current === handle && field.isConnected && document.activeElement === field) field.setRangeText(text, start, end, 'end');
      }).catch(() => setError('Could not paste terminal input.'));
      return ok({ said: 'The clipboard is pasted.' });
    } },
    'terminal.close': { description: 'Close the terminal (Close Terminal View).', run: (_args, context) => {
      if (!usable(context)) return fail('unavailable', 'The terminal is busy.');
      dismiss();
      return ok({ said: 'The terminal is closed.' });
    } },
    'terminal.split': { description: 'Split the terminal right or down with a new one (Split Terminal Right, Split Terminal Down).',
      properties: { direction: { type: 'string', enum: ['right', 'down'], description: 'Where the new terminal goes.' } }, required: ['direction'],
      run: (args, context) => {
        if (!usable(context) || !canSplit || status !== 'running') return fail('unavailable', 'This terminal can’t split now.');
        void split(args.direction === 'down' ? 'horizontal' : 'vertical');
        return ok({ said: 'The terminal is split.' });
      } },
    'terminal.focus': { description: 'Focus the next (step 1) or previous (step -1) terminal of the split.',
      properties: { step: { type: 'number', description: '1: the next; -1: the previous.' } }, required: ['step'],
      run: (args, context) => {
        if (!usable(context) || handles.length < 2) return fail('unavailable', 'The terminal has one pane.');
        const step = Number(args.step) < 0 ? -1 : 1;
        focus(handles[(handles.indexOf(handle) + step + handles.length) % handles.length]);
        return ok({ said: 'The other terminal has the keyboard.' });
      } },
  });

  return <dialog ref={root} className="fm-list-form fm-list-terminal" aria-labelledby={titleId} data-fire-terminal=""
    onCancel={event => { event.preventDefault(); if (!busy && !confirm) dismiss(); }}>
    <header>
      <h3 id={titleId}>{title}</h3>
      <span role="status">{{
        opening: 'Opening terminal…', running: 'Terminal', stopped: 'Terminal stopped', unavailable: 'Terminal output unavailable',
      }[status]}</span>
    </header>
    {handles.length > 1 && <div className="fm-list-action-buttons" role="group" aria-label="Terminal panes">
      {handles.map((id, index) => <button type="button" key={id} aria-pressed={id === handle} disabled={busy}
        onClick={() => focus(id)}>Pane {index + 1}</button>)}
    </div>}
    {search && <form role="search" onSubmit={event => { event.preventDefault(); searchOutput(); }}>
      <label><span>Find in terminal</span><input ref={searchBox} type="search" value={query}
        onChange={event => setQuery(event.target.value)} /></label>
      <div className="fm-list-action-buttons">
        <button type="submit">Find next</button>
        <button type="button" onClick={() => { setSearch(false); output.current?.focus(); }}>Close search</button>
      </div>
    </form>}
    <pre ref={output} aria-label="Terminal output" tabIndex={0}>{lines?.join('\n')}</pre>
    <form onSubmit={send}>
      <label><span>Terminal input</span><input ref={input} name="text" type="text" autoComplete="off" disabled={busy || status !== 'running'} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="fm-list-action-buttons">
        <button type="submit" disabled={busy || status !== 'running'}>Send</button>
        {binding.stop && <button type="button" disabled={busy || stopped} onClick={event => setConfirm(event.currentTarget)}>Stop terminal</button>}
        <button type="button" disabled={busy} onClick={dismiss}>Close</button>
      </div>
    </form>
    {confirm && <WorldCommandConfirm pending={{ action: { label: 'Stop terminal' }, trigger: confirm }}
      portal={root.current ?? undefined} onClose={() => setConfirm(undefined)} onConfirm={() => void stop()} />}
  </dialog>;
}
