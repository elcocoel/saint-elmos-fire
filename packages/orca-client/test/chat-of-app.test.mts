// An app's pages in Settings open over any app's chat: they are told of the open chat only when it is that app's own.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chatOfApp } from '../src/offers.ts';

test("an app's page never asks about another app's chat", () => {
  assert.equal(chatOfApp('gemini', 'gemini~1'), 'gemini~1');
  assert.equal(chatOfApp('gemini', 'claude-code~1'), null);
  assert.equal(chatOfApp('gemini', 'plain-id'), null);
  assert.equal(chatOfApp('orca', 'plain-id'), 'plain-id');
  assert.equal(chatOfApp('orca', null), null);
});
