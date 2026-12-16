// Orca's composer chords on Fire's composer field (packages/composer-voice/src/QueuedMessages.tsx
// queueChord, run by the page's keys; Orca's use-native-chat-composer-keydown.ts @ ccd4592). Plain Enter stays Fire's.
// With focus anywhere else on the page, both chords steer the focused pane's head card, except in another
// text field.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

// The list's module chain imports no CSS today; keep a CSS import from ever breaking this test.
register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { queueChord } = await import('../src/QueuedMessages.tsx');
const { matchShortcut } = await import('@elmo/ui/shortcuts');

const field = (value: string) => ({ value, matches: (selector: string) => selector === 'textarea.se-composer-textarea' });
const element = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, matches: () => false, ...extra });
const otherField = element('TEXTAREA', { value: 'x' });

function press(target: unknown, keys: { meta?: boolean; ctrl?: boolean; shift?: boolean; repeat?: boolean; key?: string } = {}) {
  const log: string[] = [];
  const event = {
    key: keys.key ?? 'Enter', isComposing: false, target,
    metaKey: !!keys.meta, ctrlKey: !!keys.ctrl, shiftKey: !!keys.shift, repeat: !!keys.repeat,
    preventDefault: () => log.push('preventDefault'), stopPropagation: () => log.push('stopPropagation'),
  } as unknown as KeyboardEvent;
  return { event, log };
}
function handle(target: unknown, keys: Parameters<typeof press>[1], mac = true, attachments = false, head = true) {
  const { event, log } = press(target, keys);
  // The page's keys pick the row (keys.ts runKey): Steer Queued's chord first, then Send or Steer's.
  const platform = mac ? 'darwin' : 'linux';
  const steer = matchShortcut('chat.steerQueue', event, platform);
  const send = matchShortcut('chat.alternateSend', event, platform);
  const pressed = steer ?? send;
  if (!pressed) return log;
  queueChord(steer ? 'steer' : 'send', event, pressed.chord, {
    markAlternateSend: () => log.push('alternate'),
    steerHead: head ? () => { log.push('steerHead'); return true; } : undefined,
    hasAttachments: () => attachments,
  }, () => { event.preventDefault(); event.stopPropagation(); });
  return log;
}

test('Cmd+Enter with words marks the composer\'s own send as Orca\'s alternate, and leaves the key to it', () => {
  assert.deepEqual(handle(field('steer this'), { meta: true }), ['alternate']);
  assert.deepEqual(handle(field(''), { meta: true }, true, true), ['alternate'], 'attachments are something to send');
  assert.deepEqual(handle(field('steer this'), { ctrl: true }, false), ['alternate'], 'Ctrl off a Mac');
  assert.deepEqual(handle(field('steer this'), { ctrl: true }, true), [], 'Ctrl+Enter on a Mac is not the chord');
});

test('Cmd+Enter on an empty composer, and Cmd+Shift+Enter always, steer the head card once', () => {
  assert.deepEqual(handle(field('   '), { meta: true }), ['preventDefault', 'stopPropagation', 'steerHead']);
  assert.deepEqual(handle(field('my draft stays'), { meta: true, shift: true }), ['preventDefault', 'stopPropagation', 'steerHead']);
  assert.deepEqual(handle(field(''), { ctrl: true, shift: true }, false), ['preventDefault', 'stopPropagation', 'steerHead']);
  assert.deepEqual(handle(field(''), { meta: true, shift: true, repeat: true }), ['preventDefault', 'stopPropagation'], 'a held chord steers once');
});

test('plain Enter, Shift+Enter, other keys and other fields are Fire\'s', () => {
  assert.deepEqual(handle(field('words'), {}), []);
  assert.deepEqual(handle(field('words'), { shift: true }), []);
  assert.deepEqual(handle(field('words'), { meta: true, key: 'a' }), []);
  assert.deepEqual(handle(otherField, { meta: true }), []);
  assert.deepEqual(handle(null, { meta: true }), []);
});

const STEER = ['preventDefault', 'stopPropagation', 'steerHead'];

test('from anywhere else on the page, both chords steer the head card once', () => {
  for (const [name, target] of [['a button', element('BUTTON')], ['the page', element('BODY')], ['the transcript', element('SECTION')],
    ['a checkbox', element('INPUT', { type: 'checkbox' })], ['a queued card\'s Steer', element('BUTTON', { value: '' })]] as const) {
    assert.deepEqual(handle(target, { meta: true }), STEER, `${name}: Cmd+Enter`);
    assert.deepEqual(handle(target, { meta: true, shift: true }), STEER, `${name}: Cmd+Shift+Enter`);
  }
  assert.deepEqual(handle(element('BODY'), { ctrl: true }, false), STEER, 'Ctrl off a Mac');
  assert.deepEqual(handle(element('BODY'), { meta: true, repeat: true }), ['preventDefault', 'stopPropagation'], 'a held chord steers once');
});

test('outside the composer: another text field keeps its keys, and with no card the key is left alone', () => {
  for (const [name, target] of [['a textarea', otherField], ['a text input', element('INPUT', { type: 'text' })],
    ['a search input', element('INPUT', { type: 'search' })], ['an input of no type', element('INPUT')],
    ['a select', element('SELECT')], ['an editable region', element('DIV', { isContentEditable: true })]] as const) {
    assert.deepEqual(handle(target, { meta: true }), [], name);
    assert.deepEqual(handle(target, { meta: true, shift: true }), [], `${name}, with Shift`);
  }
  assert.deepEqual(handle(element('BODY'), { meta: true }, true, false, false), [], 'no head card: nothing');
  assert.deepEqual(handle(element('BODY'), {}), [], 'plain Enter');
  assert.deepEqual(handle(element('BODY'), { ctrl: true }, true), [], 'Ctrl+Enter on a Mac is not the chord');
});
