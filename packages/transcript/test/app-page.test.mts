// A chart or small page a tool gives back: what it may reach, and that its row stays in sight.
import assert from 'node:assert/strict';
import test from 'node:test';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { appPagePolicy } from '../src/orca/components/native-chat/media/visuals/visual-document.ts';
import { pageOfItem, toolCallFromItem } from '../src/orca/shared/native-chat-tool-run.ts';

test('a page reaches nothing but what its app declared', () => {
  assert.match(appPagePolicy(), /default-src 'none'/);
  assert.match(appPagePolicy(), /connect-src 'none'/);
  const policy = appPagePolicy({ connectDomains: ['https://example.com'] });
  assert.match(policy, /connect-src https:\/\/example\.com(;|$)/);
  assert.match(policy, /frame-src 'none'/);
});

test('a call carries its page, and one without a page none', () => {
  const row = (body: object) => ({ itemId: 't', sequence: 1, kind: 'tool-call', turnItemId: null,
    orca: { body: { kind: 'tool-call', name: 'show', state: 'completed', ...body } } }) as unknown as ItemView;
  assert.deepEqual(toolCallFromItem(row({ page: { id: 'p' } }))?.page, { id: 'p' });
  assert.equal(pageOfItem(row({})), undefined);
  assert.equal(pageOfItem(row({ page: { version: '1' } })), undefined);
});
