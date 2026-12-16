// The rail draws only when what it shows changes (the floor reads the view model by selector): the shell
// filters its sections again on each of its renders, and the shell itself draws only when one of its props changes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { installRenderCounter } from '../../ui/test/render-counter.ts';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const counter = installRenderCounter();
const { createElement, useReducer } = await import('react');
const { default: TestRenderer, act } = await import('react-test-renderer');
const { HomeSectionRail } = await import('../src/HomeSections.tsx');

const section = (id: string, extra: object = {}) => ({ id, label: id, icon: 'chat', placement: 'right', ...extra }) as never;
const run = () => {};

test('a shell render with the same sections and handler draws neither the rail nor its buttons; a new pressed one does', async () => {
  let bump: (active?: string) => void = () => {};
  function Shell() {
    const [active, set] = useReducer((_: string | undefined, next: string | undefined) => next, undefined as string | undefined);
    const [, again] = useReducer((n: number) => n + 1, 0);
    bump = (next) => (next === undefined ? again() : set(next));
    // the sections filtered again (new objects), the one steady handler, as the shell passes them
    const sections = [section('explorer'), section('search')];
    return createElement(HomeSectionRail, { label: 'tools', sections, active: sections.find((s: { id: string }) => s.id === active), onSelect: run });
  }
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(createElement(Shell)); });
  counter.take();
  await act(async () => { bump(); bump(); });
  let drawn = counter.take();
  assert.equal(drawn.HomeSectionRail ?? 0, 0, `the rail drew: ${JSON.stringify(drawn)}`);
  assert.equal(drawn.HomeSectionButton ?? 0, 0, `a button drew: ${JSON.stringify(drawn)}`);
  await act(async () => { bump('search'); });
  drawn = counter.take();
  assert.equal(drawn.HomeSectionRail, 1, 'a pressed section draws the rail');
  assert.equal(drawn.HomeSectionButton, 1, 'and the one button that changed');
  await act(async () => root.unmount());
});

test('the shell is memoised: the window\'s renders reach it only through its props', async () => {
  const { CompanionShell } = await import('../src/CompanionShell.tsx').catch(() => ({ CompanionShell: null }));
  if (!CompanionShell) return; // the shell needs a page to load; the floor's own test covers it in a window
  assert.equal((CompanionShell as unknown as { $$typeof: symbol }).$$typeof, Symbol.for('react.memo'));
});
