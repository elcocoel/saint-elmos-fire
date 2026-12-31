// The "+" card, the empty side panel and an app's own card draw their apps as setup's tiles, and do what their buttons say.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { actionLabel, type Home } from '@elmo/orca-client/homes';
import { testAppSteps } from '../../orca-client/test/app-steps.fixture';
import { AppOffers, HomeProgressCard } from '../src/ConnectCard';

const words = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(words).join(' '));
const app = (more: Partial<Home> = {}): Home => ({ id: 'made-up', name: 'Made Up', agent: 'pi', state: 'available', builtIn: true, ...more });
const draw = (homes: readonly Home[], onDone?: () => void) => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<AppOffers homes={homes} onDone={onDone} />); });
  const tiles = () => view.root.findAll((node) => node.type === 'div' && node.props.className === 'fr-tile');
  return { view, tiles, said: () => tiles().map((tile) => words(tile).replaceAll('\u00a0', ' ').replace(/\s+/g, ' ').trim()) };
};

test('Get says what comes along, and nothing more where nothing does', () => {
  const said = (more: Partial<Home>) => draw([app({ action: 'install', ...more })]).said()[0];
  assert.equal(said({ reason: 'Install it.', with: ['Node.js', 'Git Bash'], bytes: 671e6 }), 'Made Up With Node.js and Git Bash · 671 MB Get');
  assert.equal(said({ reason: 'Needs its command-line tool', bytes: 2.107e9 }), 'Made Up Needs its command-line tool · 2.1 GB Get');
  assert.equal(said({ reason: 'Install it.' }), 'Made Up Get');
});

test('every step is the shared one, on the tile of its app', (t) => {
  for (const { key, label, action, step } of testAppSteps(t)) {
    if (action === 'connect') continue; // no step: the tile's own Connect
    const button = draw([app({ state: 'unreachable', reason: 'Reason', action, step })]).view.root.findAllByType('button').at(-1)!; // a failure has Copy before it
    assert.equal(words(button), label, key);
    if (action !== 'install') assert.equal(button.props['aria-label'], actionLabel(action, 'Made Up', step));
  }
});

test('setup’s order: ready to connect, a step first, failed; no tile moves after', () => {
  const failed = app({ id: 'c', name: 'C', action: 'retry', reason: 'No answer.' }), step = app({ id: 'b', name: 'B', action: 'sign-in', reason: 'Signed out' });
  const at = draw([failed, step, app({ id: 'a', name: 'A' })]);
  const order = () => at.tiles().map((tile) => tile.props['data-app']);
  assert.deepEqual(order(), ['a', 'b', 'c']);
  act(() => at.view.update(<AppOffers homes={[{ ...failed, action: undefined, reason: undefined }, step, app({ id: 'a', name: 'A', action: 'retry', reason: 'No answer.' })]} />));
  assert.deepEqual(order(), ['a', 'b', 'c']);
});

test('Connect says Connecting, then is done; a refusal is on the tile, with Try again', async (t) => {
  const asked: string[] = [];
  let answer!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', (url: string) => { asked.push(url); return new Promise<Response>((done) => { answer = done; }); });
  let done = 0;
  const at = draw([app()], () => { done += 1; });
  const press = () => act(async () => { at.view.root.findAllByType('button').at(-1)!.props.onClick(); });
  await press();
  assert.deepEqual(asked, ['/api/homes/made-up/connect']);
  assert.deepEqual(at.said(), ['Made Up Connecting']);
  await act(async () => { answer(Response.json({ error: 'Made Up is busy' }, { status: 409 })); });
  assert.match(at.said()[0]!, /^Made Up Made Up is busy .*Try again$/);
  assert.equal(done, 0);
  await press();
  await act(async () => { answer(Response.json({ ok: true, name: 'Made Up' })); });
  assert.equal(done, 1);
});

test('Orca that didn’t start: Try again and Open; its own card says logo, name and what is wrong once', async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => { asked.push(url); return Response.json({ ok: true }); });
  const orca = app({ id: 'orca', name: 'Orca', agent: 'orca', state: 'not connected', action: 'start-orca', secondaryAction: 'open-orca', reason: 'Orca didn’t start. Try opening it' });
  const at = draw([orca]);
  assert.match(at.said()[0]!, /^Orca Orca didn’t start\. .*Try again Open$/);
  await act(async () => { at.view.root.findAllByType('button').at(-1)!.props.onClick(); });
  assert.deepEqual(asked, ['/api/homes/orca/action/open-orca']);
  let card!: TestRenderer.ReactTestRenderer;
  act(() => { card = TestRenderer.create(<HomeProgressCard home={orca} onClose={() => {}} />); });
  const text = words(card.root);
  assert.doesNotMatch(text, /Not connected/);
  assert.equal(card.root.findAllByType('strong').length, 0);
  assert.match(text, /Orca didn’t start\./);
  act(() => card.unmount());
});
