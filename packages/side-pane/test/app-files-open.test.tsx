// A file on an app's page opens in Fire's own file viewer (packages/files): its row gives the window the file's whole path,
// and the app is asked nothing. Every page that lists files does it the same way, from its description alone.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { WorldTreeView, type WorldTreeDescription } from '../src/WorldTreeView';

const page = (name: string) => JSON.parse(readFileSync(new URL(`../../saint-elmo-contract/world/homes/${name}.json`, import.meta.url), 'utf8')) as WorldTreeDescription;
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setImmediate(done)); }); };
const text = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(text).join(''));

const PAGES = [
  ['claude-code/memory', { type: 'memory', fileName: 'CLAUDE.md', path: '/home/.claude/CLAUDE.md', origin: 'user' }, 'CLAUDE.md', '/home/.claude/CLAUDE.md'],
  ['gemini/context', { type: 'memory', path: '/work/garden/GEMINI.md', origin: 'project' }, 'GEMINI.md', '/work/garden/GEMINI.md'],
  ['opencode/files', { entryType: 'file', basename: 'README.md', relativePath: 'docs/README.md' }, 'README.md', '/work/garden/docs/README.md'],
] as const;

for (const [name, entity, label, whole] of PAGES) {
  test(`${name}: a file's row opens the file by its whole path`, async () => {
    const description = page(name), before = globalThis.fetch, opened: string[] = [], sent: string[] = [];
    const home = description.home, place = { home, kind: 'workspace', id: 'w' };
    globalThis.fetch = (async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push(String(init.body));
      if (!path.startsWith('/api/world')) return Response.json({ ok: true, result: { commands: [] }, commands: [] });
      const kind = new URL(path, 'http://127.0.0.1').searchParams.get('kind');
      return Response.json({ ok: true, unavailable: [], entities: kind === 'workspace' ? [{ ref: place, entity: { name: 'garden', path: '/work/garden/' } }]
        : [{ ref: { home, kind, id: 'f' }, entity: { id: 'f', workspace: 'w', ...entity } }] });
    }) as typeof fetch;
    let view!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => { view = TestRenderer.create(<WorldTreeView home={{ id: home, name: 'Nimbus Nine', agent: home, state: 'connected' }}
        section={{ id: description.section } as never} workspace={{ id: 'w', name: 'garden' } as never} description={description}
        onOpenChat={() => {}} onActivateWorkspace={() => {}} onOpenFile={(path) => void opened.push(path)} />); });
      await settle();
      const row = view.root.findAll((node) => node.type === 'button' && text(node).includes(label))[0];
      assert.ok(row, `${label} is there: ${text(view.root)}`);
      await act(async () => { row.props.onClick({ currentTarget: {}, stopPropagation() {}, preventDefault() {} }); });
      assert.deepEqual(opened, [whole]);
      assert.deepEqual(sent, []);
      await act(async () => view.unmount());
    } finally { globalThis.fetch = before; }
  });
}
