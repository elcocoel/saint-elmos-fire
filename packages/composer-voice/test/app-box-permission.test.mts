// The iPhone's and iPad's own message box has the chat's permission and how much of its context is used, read from
// today's dock (native-box/dock-state.ts); the meter is the folded box's (ComposerFit.tsx, syncMeter).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readDock } from '../src/native-box/dock-state.ts';

type Node = { attrs?: Record<string, string>; dataset?: Record<string, string>; left?: string };
const dock = (found: Record<string, Node>) => ({
  querySelector: (selector: string) => {
    const one = found[selector];
    return one ? { disabled: false, title: '', textContent: '', dataset: one.dataset ?? {}, getAttribute: (name: string) => one.attrs?.[name] ?? null,
      querySelector: (inner: string) => inner === '.se-context-window' && one.left !== undefined
        ? { style: { getPropertyValue: (name: string) => name === '--context-window-progress-offset' ? one.left : '' } } : null } : null;
  },
  querySelectorAll: () => [],
}) as unknown as Element;
const read = (found: Record<string, Node>) => readDock(dock(found), { quiet: false, files: false });

test('the permission is the trigger’s: its name, its mode and its choices', () => {
  const choices = [{ id: 'ask', name: 'Ask for approval', mode: 'ask', chosen: false, on: true }, { id: 'full-access', name: 'Full access', mode: 'full-access', chosen: true, on: true }];
  assert.deepEqual(read({ '.fm-permission-trigger': { attrs: { 'aria-label': 'Permissions Full access' }, dataset: { mode: 'full-access', choices: JSON.stringify(choices) } } }).permission,
    { name: 'Permissions Full access', mode: 'full-access', choices });
  assert.equal(read({}).permission, null, 'a chat with nothing to choose');
});

test('the context is the wheel’s own share, its own word for nearly full and its own words', () => {
  const wheel = (left: string, critical = false): Record<string, Node> => ({ '.fm-context-wheel': { attrs: { 'aria-label': 'Context' }, dataset: critical ? { critical: 'true' } : {}, left } });
  assert.deepEqual(read(wheel('0.75')).context, { part: 0.25, critical: false, name: 'Context' });
  assert.deepEqual(read(wheel('0', true)).context, { part: 1, critical: true, name: 'Context' });
  assert.equal(read(wheel('')).context, null, 'a wheel that knows nothing yet');
  assert.equal(read({}).context, null);
});
