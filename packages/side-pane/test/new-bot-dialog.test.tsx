// New bot asks what Orca offers when it opens. With no agent there, one installed since is offered without closing it.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const reactDom = pathToFileURL(`${process.cwd()}/node_modules/react-dom/index.js`).href;
register('data:text/javascript,' + encodeURIComponent([
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
  `export async function resolve(specifier, context, next) { return specifier === 'react-dom' ? { url: 'data:text/javascript,' + encodeURIComponent("import RD from '${reactDom}'; export const createPortal = (children) => children; export const flushSync = RD.flushSync; export default { ...RD, createPortal };"), shortCircuit: true } : next(specifier, context); }`,
].join('\n')));
Object.assign(globalThis, {
  document: { body: {}, addEventListener() {}, removeEventListener() {}, querySelector: () => null },
  window: { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} },
});
const { NewBotDialog } = await import('../src/bot-page/NewBotDialog.tsx');
const { ASK_AGAIN_MS } = await import('@elmo/orca-client/ask-again.ts');

test('an agent installed while New bot is open is offered there', async (t) => {
  let agents: string[] = [];
  let reads = 0;
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url !== '/api/bots-new') return Response.json({});
    reads += 1;
    return Response.json({ projects: [], hosts: [], agentChoices: { agents, ...(agents[0] ? { defaultAgent: agents[0] } : {}), unavailable: {} } });
  });
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<NewBotDialog onClose={() => {}} onCreated={() => {}} />); });
  await settle();
  const field = () => JSON.stringify(view.root.find((n) => typeof n.type === 'string' && n.props['data-new-bot-agent'] !== undefined).children
    .map((child) => (typeof child === 'string' ? child : child.findAll((n) => typeof n.children[0] === 'string').map((n) => n.children.join('')))));
  const none = field();
  agents = ['claude'];
  await act(async () => { t.mock.timers.tick(ASK_AGAIN_MS); });
  await settle();
  assert.notEqual(field(), none);
  assert.match(field(), /Chat default/);
  await act(async () => { t.mock.timers.tick(ASK_AGAIN_MS); });
  await settle();
  assert.equal(reads, 2, 'answered: it is not asked again');
  await act(async () => { view.unmount(); });
});
