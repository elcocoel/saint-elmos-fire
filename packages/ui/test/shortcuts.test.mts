import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bindingConflicts, chordFromEvent, defaultBindings, matchShortcut, shouldCaptureShortcut,
} from '../src/shortcuts';

const key = (code: string, modifiers: Partial<KeyboardEvent> = {}) => ({ code, key: '', ...modifiers });

test('shared actions inherit Orca defaults per platform', () => {
  assert.deepEqual(defaultBindings('terminal.splitRight', 'darwin'), ['Meta+KeyD']);
  assert.deepEqual(defaultBindings('terminal.splitRight', 'linux'), ['Ctrl+Shift+KeyD']);
  assert.deepEqual(defaultBindings('terminal.splitRight', 'win32'), ['Ctrl+Shift+KeyD']);
});

test('recording and matching use physical keys and exact modifiers', () => {
  const event = key('BracketRight', { key: '»', altKey: true, metaKey: true });
  const chord = chordFromEvent(event);
  assert.equal(chord, 'Alt+Meta+BracketRight');
  const saved = { 'chat.find': [chord!] };
  assert.equal(matchShortcut('chat.find', event, 'darwin', saved)?.chord, chord);
  assert.equal(matchShortcut('chat.find', { ...event, shiftKey: true }, 'darwin', saved), undefined);
  assert.equal(matchShortcut('chat.find', { ...event, isComposing: true }, 'darwin', saved), undefined);
  assert.equal(matchShortcut('chat.find', event, 'darwin', { 'chat.find': [] }), undefined);
});

test('indexed actions resolve the pressed digit and expand it for conflicts', () => {
  assert.equal(matchShortcut('tab.selectByIndex', key('Digit8', { ctrlKey: true }), 'darwin')?.index, 7);
  assert.deepEqual(bindingConflicts('tab.rename', ['Ctrl+Digit8'], 'darwin', {}), ['tab.selectByIndex']);
});

test('a conflicting binding warns within overlapping scopes only', () => {
  assert.ok(bindingConflicts('tab.newAgent', ['Meta+KeyT'], 'darwin', {}).includes('tab.newTerminal'));
  assert.equal(bindingConflicts('chat.find', ['Meta+KeyF'], 'darwin', {}).includes('terminal.search'), false);
});

test('terminal-first still handles terminal-specific actions', () => {
  assert.equal(shouldCaptureShortcut('tab.newTerminal', true, 'terminal-first'), false);
  assert.equal(shouldCaptureShortcut('terminal.search', true, 'terminal-first'), true);
  assert.equal(shouldCaptureShortcut('tab.newTerminal', true, 'fire-first'), true);
});

test('individual agents can be recorded without inheriting another agent’s default', () => {
  assert.deepEqual(defaultBindings('tab.newAgent.codex', 'darwin'), []);
  const event = key('KeyU', { altKey: true, metaKey: true });
  const saved = { 'tab.newAgent.codex': ['Alt+Meta+KeyU'] };
  assert.equal(matchShortcut('tab.newAgent.codex', event, 'darwin', saved)?.chord, 'Alt+Meta+KeyU');
  assert.equal(matchShortcut('tab.newAgent.claude', event, 'darwin', saved), undefined);
  assert.ok(bindingConflicts('tab.newAgent.claude', saved['tab.newAgent.codex'], 'darwin', saved).includes('tab.newAgent.codex'));
  assert.equal(shouldCaptureShortcut('tab.newAgent.codex', true, 'terminal-first'), false);
});
