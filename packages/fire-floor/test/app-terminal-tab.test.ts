// A terminal an app's page opened is a tab like Orca's. Its ✕ asks first, then closes it with the app's own command: that
// app has none of Orca's (a tab to close, a process to look at, a name to give).
import assert from 'node:assert/strict';
import test from 'node:test';
import { useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { groupOfTab } from '@elmo/transcript/orca/store/split-model';
import { ORCA_TERMINAL_BINDING, rememberTerminalTab, renameTerminalTab, terminalTabFacts } from '@elmo/side-pane/terminal-tabs';
import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { lastClosedTerminalAt, requestTerminalClose } from '../src/terminal-tabs';

const OWN = { handle: 'terminal.handle', send: 'terminals.some-app.send', stop: 'terminals.some-app.close' };

async function during(use: (sent: string[]) => Promise<void>) {
  const before = globalThis.fetch, sent: string[] = [];
  globalThis.fetch = (async (_path: string, init: RequestInit) => {
    const { action, target } = JSON.parse(String(init.body));
    sent.push(`${action} ${target.home}/${target.id}`);
    if (target.home === 'some-app' && !action.startsWith('terminals.some-app.')) return Response.json({ ok: false, code: 'action_unavailable' });
    return Response.json({ ok: true, result: { view: { process: { hasChildProcesses: false } } } });
  }) as typeof fetch;
  try { await use(sent); } finally { globalThis.fetch = before; }
}

const open = (home: string, handle: string, binding: typeof OWN | typeof ORCA_TERMINAL_BINDING) => {
  const id = rememberTerminalTab({ home, handle, workspace: `${home}~/work`, title: 'Terminal', binding, canSplit: false });
  useSplitStore.getState().openTerminal(id);
  assert.ok(groupOfTab(useSplitStore.getState(), id), 'it is a tab in a pane');
  return id;
};

test('an app’s own terminal closes with the app’s command, after the question', async () => {
  await during(async (sent) => {
    const id = open('some-app', 'one', OWN);
    let ask: (() => void) | undefined;
    const life = { askConfirm: (_title: string, _text: string, _label: string, yes: () => void) => { ask = yes; } } as unknown as ChatLifecycle;
    const closing = requestTerminalClose(id, life);
    await new Promise((done) => setTimeout(done, 5));
    assert.ok(ask, 'the app can’t say what runs in it, so the user is asked');
    assert.ok(!sent.some((line) => line.includes('close')));
    ask();
    assert.equal(await closing, true);
    assert.deepEqual(sent.filter((line) => line.includes('close')), ['terminals.some-app.close some-app/one']);
    assert.equal(groupOfTab(useSplitStore.getState(), id), null);
    assert.equal(terminalTabFacts(id), undefined);
    assert.equal(lastClosedTerminalAt(), null, 'Reopen Closed Tab makes Orca’s terminals only');
  });
});

test('its name is the tab’s own; Orca’s terminals still go through Orca', async () => {
  await during(async (sent) => {
    const id = open('some-app', 'two', OWN);
    await renameTerminalTab(id, ' Server ');
    assert.equal(terminalTabFacts(id)?.live?.two?.title, 'Server');
    assert.deepEqual(sent, []);
    const orca = open('orca', 'three', ORCA_TERMINAL_BINDING);
    await renameTerminalTab(orca, 'Server');
    await requestTerminalClose(orca, null);
    assert.deepEqual(sent, ['terminals.rename orca/three', 'terminals.inspectProcess orca/three', 'terminals.closeTab orca/three']);
    assert.notEqual(lastClosedTerminalAt(), null);
  });
});
