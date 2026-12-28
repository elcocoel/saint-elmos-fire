// What a finger found broken on the iPhone and the iPad, each held by the line that repaired it. The ones with a rule of
// their own are tested where the rule is (tab-strip-drop, usage-meter, app-field-keyboard, finger-focus, group-snap, menu-whole).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const shell = read('packages/side-pane/src/shell.css');
const box = read('packages/composer-voice/src/native-box/AppBox.tsx');

test('a tab dropped on a phone opens no split, while it is carried and when it lands', () => {
  const drag = read('packages/transcript/src/orca/components/tab-group/useTabDragSplit.ts');
  assert.equal(drag.match(/resolveDropTarget\(\{/g)?.length, 2);
  assert.equal(drag.match(/onePane: showsOnePane\(\)/g)?.length, 2);
});

test('a phone draws one group: the one in use, also when that workspace has no chat open', () => {
  assert.match(shell, /:root\[data-phone\] \.fm-main div:has\(> \.tab-group-split-resize-handle\):has\(\[data-window-group\]\[data-focused\]\) > div:not\(\.tab-group-split-resize-handle\):not\(:has\(\[data-window-group\]\[data-focused\]\)\) \{ display: none; \}/);
});

test('the open chat\'s light gives way to its x: asked of the row itself, as WebKit does not look again at its wrap', () => {
  assert.match(shell, /\.fm-row-wrap > \.fm-row\[aria-current='true'\]:has\(\+ \.fm-row-close\) \.fm-dot \{ visibility: hidden; \}/);
  assert.doesNotMatch(shell, /\.fm-row-wrap:has\(> \.fm-row\[aria-current='true'\] \+ \.fm-row-close\) > \.fm-row \.fm-dot/);
});

test('a workspace\'s open menu lies over the other rows\' x', () => {
  const css = read('packages/chat-lifecycle/src/lifecycle.css');
  const close = Number(/\.fm-row-close \{ z-index: (\d+); \}/.exec(css)?.[1]);
  const open = Number(/\.fm-ws-actions\[data-open\] \{ z-index: (\d+); \}/.exec(css)?.[1]);
  assert.ok(close > 0 && open > close && open < 30, `the menu at ${open}, the x at ${close}, the rail at 30`);
});

test('under an agent\'s terminal the page leaves its pickers and its voice piece to the app\'s box', () => {
  const css = read('packages/composer-voice/src/native-box/app-box.css');
  assert.match(css, /\[data-agent-dock='terminal'\] \[data-widget='control-dock'\] :is\(\.se-composer-model, \.fm-composer-pickers\),/);
  assert.match(css, /\[data-agent-dock='terminal'\] \[data-widget='control-dock'\] \.se-control-dock-layout > :is\(\[data-widget='status-bar'\], \[data-widget='voice-controls'\]\) \{ visibility: hidden; \}/);
});

test('the iPad\'s box goes with its pane when the row scrolls, and steps away when its pane is partly out of the window', () => {
  assert.match(box, /const ROWS = '\.fm-window-groups, \.fm-panes';/);
  assert.match(box, /for \(const row of rows\) \{ row\.addEventListener\('scroll', soon, \{ passive: true \}\); size\.observe\(row\); \}/);
  assert.match(box, /for \(const row of rows\) row\.removeEventListener\('scroll', soon\);/);
  assert.match(box, /if \(at < 0 \|\| at >= window\.innerWidth\) return true;/);
});

test('a terminal a finger opens or splits has the keyboard, and takes it once it can be typed in', () => {
  assert.match(read('packages/fire-floor/src/terminal-tabs.tsx'), /const letGo = holdKeyboard\(\);[^]*?createTerminalTab\([^]*?catch \{\s*letGo\(\);/);
  assert.match(read('packages/side-pane/src/TerminalPane.tsx'), /const letGo = holdKeyboard\(\);[^]*?catch \(refused\) \{ letGo\(\);/);
  const terminal = read('packages/side-pane/src/TerminalEmulator.tsx');
  assert.match(terminal, /if \(focused && !keyboardWaits\(\)\) emulator\.current\?\.focus\(\)/);
  assert.match(terminal, /if \(focused && !keyboardWaits\(\)\) term\.focus\(\)/);
  assert.match(terminal, /term\.options\.disableStdin = !ready;\s*if \(isFocused\.current && keyboardWaits\(\)\) term\.focus\(\);/);
});

test('every picture the app\'s box gives goes without its place first, and the page\'s own saves are downloads', () => {
  assert.match(read('apps/ios/Sources/BoxPickers.swift'), /private func give\([^]*?PicturePlace\.remove\(from: file\)[^]*?bridge\?\.attach\(/);
  assert.equal(read('apps/ios/Sources/BoxPickers.swift').match(/\.attach\(/g)?.length, 1, 'one way out');
  assert.match(read('apps/ios/Sources/FireScreen.swift'), /Downloads\.takes\(url, saves: action\.shouldPerformDownload,[^\n]*\{ return \.download \}/);
});
