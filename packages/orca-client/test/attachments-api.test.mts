// The engine's image route as the page names it.
import assert from 'node:assert/strict';
import test from 'node:test';

import { chatIdOfEndpoint, chatImageUrl } from '../src/attachments-api.ts';

test('an image URL encodes the chat and the path', () => {
  assert.equal(
    chatImageUrl('codex_1', '/Users/someone/Library/Application Support/orca/agent-session-attachments/u/orca-paste-1.png'),
    '/api/chats/codex_1/image?path=%2FUsers%2Fsomeone%2FLibrary%2FApplication%20Support%2Forca%2Fagent-session-attachments%2Fu%2Forca-paste-1.png',
  );
});

test('a runtime door names its chat', () => {
  assert.equal(chatIdOfEndpoint('http://127.0.0.1:8848/runtime-doors/claude_25e1e0f9'), 'claude_25e1e0f9');
  assert.equal(chatIdOfEndpoint('http://127.0.0.1:8848/runtime-doors/a%20b?x=1'), 'a b');
  assert.equal(chatIdOfEndpoint('http://127.0.0.1:8848/agents/x'), null);
  assert.equal(chatIdOfEndpoint(null), null);
});
