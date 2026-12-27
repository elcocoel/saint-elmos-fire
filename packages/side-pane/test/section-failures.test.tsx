// An app's list says why an action failed: the engine's own plain reason, in the same line. The general sentence stays
// for a failure without one, with the connection's name in it, and raw technical text never shows. Adding a project is
// Fire's one dialog, whichever app the list belongs to.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { LifecycleContext, type ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { WorldTreeView, type WorldTreeDescription } from '../src/WorldTreeView';

const HOMES = new URL('../../saint-elmo-contract/world/homes/', import.meta.url);
const trees = readdirSync(HOMES, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((app) =>
  readdirSync(new URL(`${app.name}/`, HOMES)).map((file) => JSON.parse(readFileSync(new URL(`${app.name}/${file}`, HOMES), 'utf8')) as WorldTreeDescription))
  .filter((row) => row.kind === 'tree' && row.source.kind === 'world');
const projects = JSON.parse(readFileSync(new URL('./fixtures/projects-tree.json', import.meta.url), 'utf8')) as WorldTreeDescription;
const NAME = 'Nimbus Nine';

const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setImmediate(done)); }); };
const text = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(text).join(''));

async function list(answer: () => Response, use: (page: { press: (label: string) => Promise<void>; shown: () => string; reads: () => number; asked: Record<string, unknown>[];
  view: TestRenderer.ReactTestRenderer }) => Promise<void>) {
  const before = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    if (path.startsWith('/api/world')) {
      reads++;
      const kind = new URL(path, 'http://127.0.0.1').searchParams.get('kind');
      return Response.json({ unavailable: [], entities: kind === 'project' ? [{ ref: { home: 'made-up', kind, id: 'p' }, entity: { name: 'work', native: true, primaryWorkspace: 'made-up~/work' } }] : [] });
    }
    if (String(init?.body ?? '').includes('"invoke"')) return answer();
    return Response.json({ ok: true, result: { commands: [{ name: 'projects.codex.add', family: 'workspaces', target: 'none', effect: 'write', support: { state: 'supported' } },
      { name: 'chats.start', family: 'chats', target: 'workspace', effect: 'write', support: { state: 'supported' } }] },
      commands: [{ name: 'projects.codex.add', family: 'workspaces', target: 'none', effect: 'write', support: { state: 'supported' } },
        { name: 'chats.start', family: 'chats', target: 'workspace', effect: 'write', support: { state: 'supported' } }] });
  }) as typeof fetch;
  const asked: Record<string, unknown>[] = [];
  const life = { pending: new Set(), startIn: (target: Record<string, unknown>) => void asked.push(target) } as unknown as ChatLifecycle;
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(<LifecycleContext.Provider value={life}>
      <WorldTreeView home={{ id: 'made-up', name: NAME, agent: 'made-up', state: 'connected' }} section={{ id: 'projects' } as never}
        description={{ ...projects, home: 'made-up' }} onOpenChat={() => {}} onActivateWorkspace={() => {}} /></LifecycleContext.Provider>); });
    await settle();
    await use({ view, asked, reads: () => reads, shown: () => text(view.root), async press(label) {
      const button = view.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === label)[0];
      assert.ok(button, `${label} is there: ${text(view.root)}`);
      await act(async () => { button.props.onClick({ currentTarget: {}, stopPropagation() {}, preventDefault() {} }); });
      await settle();
    } });
    await act(async () => view.unmount());
  } finally { globalThis.fetch = before; }
}

test('the plain reason shows; without one the general sentence, with the connection’s name', async () => {
  const general = `${NAME} couldn’t complete the project action.`;
  const said: [() => Response, string][] = [
    [() => Response.json({ ok: false, code: 'invalid_arguments', message: 'The working directory does not exist.' }), 'The working directory does not exist.'],
    [() => Response.json({ ok: false, message: 'Choose a chat first.' }, { status: 409 }), 'Choose a chat first.'],
    [() => Response.json({ ok: false, message: 'Internal error' }), general],
    [() => Response.json({ ok: false, message: 'Invalid request: unknown variant `thread/start`' }), general],
    [() => Response.json({ ok: false }), general],
    [() => new Response('<html>', { status: 502 }), general],
  ];
  for (const [answer, line] of said) {
    await list(answer, async ({ press, shown }) => {
      await press('New chat');
      assert.ok(shown().includes(line), `${line} · ${shown()}`);
      if (line !== general) assert.ok(!shown().includes(general));
    });
  }
});

test('Add project opens Fire’s dialog for this app, and the list is read again once the folder is in', async () => {
  await list(() => assert.fail('the list sends no folder itself'), async ({ press, asked, reads, view }) => {
    await press('Add project');
    assert.equal(view.root.findAllByType('form').length, 0);
    const { onlyAdd, ...target } = asked[0] as { onlyAdd: () => void };
    assert.deepEqual(target, { worktreeId: '', name: '', path: null, app: 'made-up' });
    const before = reads();
    act(() => onlyAdd());
    await settle();
    assert.ok(reads() > before);
  });
});

test('no list has an app’s name written into its failure line', () => {
  assert.ok(trees.length > 5);
  const names = /\b(Orca|Codex|Claude|Gemini|Hermes|OpenCode|Copilot|Pi|Nod|Cursor|Grok Build)\b/;
  assert.deepEqual(trees.filter((row) => names.test(row.states.actionFailed)).map((row) => `${row.home}/${row.section}`), []);
});
