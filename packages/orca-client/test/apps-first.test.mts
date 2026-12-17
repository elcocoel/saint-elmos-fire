// The engine connects the app on screen first: the page says which apps those are, once per change.
import assert from 'node:assert/strict';
import test from 'node:test';
import { appsOnScreen, connectNow } from '../src/homes.ts';

test('what is on screen is sent once per change, a click puts its app ahead of it', () => {
  const sent: unknown[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    sent.push([url, JSON.parse(String(init?.body))]);
    return new Response('{}');
  };
  appsOnScreen([], fetcher);
  appsOnScreen(['hermes', 'orca', 'hermes', 'codex'], fetcher);
  appsOnScreen(['hermes', 'orca', 'codex'], fetcher);
  connectNow('codex', fetcher);
  connectNow('pi', fetcher);
  appsOnScreen(['orca'], fetcher);
  assert.deepEqual(sent, [
    ['/api/homes/front', { apps: ['hermes', 'orca', 'codex'] }],
    ['/api/homes/front', { apps: ['codex', 'hermes', 'orca'], clicked: true }],
    ['/api/homes/front', { apps: ['pi', 'hermes', 'orca', 'codex'], clicked: true }],
    ['/api/homes/front', { apps: ['orca'] }],
  ]);
});

test('an engine that does not know the order, or is gone, breaks nothing', async () => {
  appsOnScreen(['pi'], async () => new Response('', { status: 404 }));
  connectNow('pi', async () => { throw new Error('gone'); });
  await new Promise((resolve) => setTimeout(resolve, 5));
});
