// Keys run commands (the window as data; keys.ts): every row of fire-shortcuts.json, pressed with its own
// macOS key, reaches its command with its arguments through the page's one key listener; the most particular place
// answers first, a command that says "not here" leaves the key to the next row, `when` and held keys are respected, and
// the HUD's page answers only its own row.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const scope = globalThis as Record<string, unknown>;
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel' }, configurable: true });
let open: string[] = [];
scope.document = { querySelector: (selector: string) => (open.some((s) => selector.includes(s)) ? {} : null), querySelectorAll: () => [] };
scope.window = globalThis;

const { runKey } = await import('../src/keys.ts');
const { defaultBindings, shortcuts } = await import('@elmo/ui/shortcuts');

type Row = { id: string; scope: string; command?: string; args?: Record<string, unknown>; indexed?: boolean; when?: string[]; repeat?: boolean; unavailable?: boolean; lifted?: boolean };
const ROWS: Row[] = JSON.parse(readFileSync(new URL('../../saint-elmo-contract/world/fire-shortcuts.json', import.meta.url), 'utf8'));
const SCOPES = ['terminal', 'comment', 'explorer', 'editor', 'viewer', 'settings', 'chat', 'tabs', 'agent', 'global'];
const rank = (r: Row & { early?: boolean }) => (r.early ? -1 : SCOPES.indexOf(r.scope));
const ordered = (page: 'window' | 'hud') => (shortcuts as Row[]).filter((r) => r.command && (page === 'hud' ? r.scope === 'hud' : r.scope !== 'hud'))
  .sort((a, b) => rank(a) - rank(b)) as never;

/** A keydown for a canonical chord ("Meta+Shift+KeyE"). */
function key(chord: string, extra: Record<string, unknown> = {}) {
  const parts = chord.split('+');
  const code = parts.pop()!;
  const log: string[] = [];
  return {
    log,
    event: {
      code, key: code, metaKey: parts.includes('Meta'), ctrlKey: parts.includes('Ctrl'), altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift'),
      repeat: false, isComposing: false, defaultPrevented: false, target: null, getModifierState: () => false,
      preventDefault() { log.push('preventDefault'); }, stopImmediatePropagation() { log.push('stop'); }, ...extra,
    } as unknown as KeyboardEvent,
  };
}

test('every row names a command (or runs nothing: unavailable, lifted), and its macOS key runs it with its arguments', () => {
  assert.ok(ROWS.length >= 88);
  assert.deepEqual(ROWS.filter((r) => !r.command && !r.unavailable && !r.lifted).map((r) => r.id), []);
  for (const row of ROWS) {
    if (!row.command) continue;
    const chords = defaultBindings(row.id, 'darwin');
    if (!chords.length) continue; // no key by default (Checks, the board, the dashboard, tasks): the command is still named
    const chord = row.indexed ? chords[0]!.replace(/Digit1$/, 'Digit3') : chords[0]!;
    const wanted = { ...row.args, ...(row.indexed ? { index: 3 } : {}) };
    const calls: { action: string; arguments: unknown; origin: string }[] = [];
    const { event, log } = key(chord);
    const took = runKey(event, ordered(row.scope === 'hud' ? 'hud' : 'window'), (request: { action: string; arguments: unknown; origin: string }) => {
      calls.push(request);
      // Only this row's own command takes it: every other row it also presses says "not here".
      return request.action === row.command && JSON.stringify(request.arguments) === JSON.stringify(wanted)
        ? { ok: true, code: 'ok', message: '' } : { ok: false, code: 'unavailable', message: '' };
    });
    assert.ok(took, `${row.id} (${chord}) reaches ${row.command}`);
    assert.deepEqual(calls.at(-1), { operation: 'invoke', action: row.command, arguments: wanted, origin: 'page', key: { event, target: null } }, row.id);
    assert.deepEqual(log, ['preventDefault', 'stop'], `${row.id}: the key goes no further`);
  }
});

test('the most particular place answers first, and "not here" leaves the key to the next', () => {
  const asked: string[] = [];
  const { event } = key('Meta+KeyF');
  runKey(event, ordered('window'), (request: { action: string }) => { asked.push(request.action); return { ok: false, code: 'unavailable', message: '' }; });
  assert.deepEqual(asked, ['terminal.search', 'editor.find', 'settings.search', 'chat.find'], 'Mod+F: terminal, file, Settings, chat');
  const first: string[] = [];
  runKey(key('Meta+KeyB').event, ordered('window'), (request: { action: string }) => { first.push(request.action); return { ok: true, code: 'ok', message: '' }; });
  assert.deepEqual(first, ['comment.format'], 'Mod+B in a comment is bold; the panel key is not asked');
  const { event: none, log } = key('Meta+KeyB');
  assert.equal(runKey(none, ordered('window'), () => ({ ok: false, code: 'unavailable', message: '' })), false);
  assert.deepEqual(log, [], 'a key nothing took goes on as it was');
});

test('the window\'s early keys come before the place: in a terminal, Mod+D splits the panes first, as it always did', () => {
  const asked: string[] = [];
  runKey(key('Meta+KeyD').event, ordered('window'), (request: { action: string }) => { asked.push(request.action); return { ok: false, code: 'unavailable', message: '' }; });
  assert.deepEqual(asked, ['pane.split', 'terminal.split']);
});

test('`when` keeps a key from a moment it leaves alone; a held key runs only rows that repeat', () => {
  const asked: string[] = [];
  const ask = (request: { action: string }) => { asked.push(request.action); return { ok: true, code: 'ok', message: '' }; };
  open = ['dialog[open]'];
  runKey(key('Meta+KeyB').event, ordered('window').filter((r: Row) => r.scope !== 'comment') as never, ask);
  assert.deepEqual(asked, [], 'a dialog is open: the panel key leaves it');
  open = [];
  runKey(key('Meta+KeyB', { target: { closest: (s: string) => (s.startsWith('input') ? {} : null) } }).event,
    ordered('window').filter((r: Row) => r.scope !== 'comment') as never, ask);
  assert.deepEqual(asked, [], 'typing in a field: the panel key leaves it');
  runKey(key('Meta+KeyB', { repeat: true }).event, ordered('window').filter((r: Row) => r.scope !== 'comment') as never, ask);
  assert.deepEqual(asked, [], 'held: the panel key runs once');
  runKey(key('Meta+Equal', { repeat: true }).event, ordered('window'), ask);
  assert.deepEqual(asked, ['viewer.zoom'], 'held: the zoom repeats');
});

test('in a browser page Mod+[ is the page\'s Back, not the pane before', () => {
  const ran = (target: unknown) => {
    const calls: string[] = [];
    runKey(key('Meta+BracketLeft', { target }).event, ordered('window'), ((request: { action: string }) => { calls.push(request.action); return { ok: false, code: 'unavailable', message: '' }; }) as never);
    return calls.includes('pane.prev');
  };
  assert.equal(ran(null), true);
  assert.equal(ran({ closest: (s: string) => (s === '.fm-browser' ? {} : null) }), false);
});

test('a command can do its part and pass the key on (the composer\'s Enter still sends)', () => {
  const { event, log } = key('Meta+Enter');
  const took = runKey(event, ordered('window'), (request: { action: string }) => (request.action === 'composer.alternateSend'
    ? { ok: true, code: 'ok', message: '', result: { passKey: true } } : { ok: false, code: 'unavailable', message: '' }));
  assert.equal(took, false);
  assert.deepEqual(log, []);
});

test('the HUD\'s page answers only its own key; the window never runs the HUD\'s', () => {
  const window: string[] = [];
  runKey(key('Meta+KeyW').event, ordered('window'), (request: { action: string }) => { window.push(request.action); return { ok: false, code: 'unavailable', message: '' }; });
  assert.ok(!window.includes('hud.hide') && window.includes('tab.close'));
  const hud: string[] = [];
  runKey(key('Meta+KeyW').event, ordered('hud'), (request: { action: string }) => { hud.push(request.action); return { ok: true, code: 'ok', message: '' }; });
  assert.deepEqual(hud, ['hud.hide']);
});
