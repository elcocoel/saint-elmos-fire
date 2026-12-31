// Every element with a right-click menu, and every drag of Fire's own, answers a resting finger the same way
// (@elmo/ui/finger-hold): it wears FINGER_HOLD, so iOS doesn't select its text instead; and Fire's windows send the
// finger's menu. An `onContextMenu` that opens no menu says so here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const NO_MENU: Record<string, number> = {
  'packages/chat-lifecycle/src/ChatMenu.tsx': 1, // the menu itself keeps the browser's away
  'packages/transcript/src/orca/components/native-chat/ChatContextUsage.tsx': 1, // closes its card
  'packages/transcript/src/orca/components/tab-group/TabGroupPanel.tsx': 1, // hands the handler to SortableTab
  'packages/fire-floor/src/WorkspaceExplorer.tsx': 1, // the empty room below the files: no text to select
};
const files = execFileSync('git', ['ls-files', 'packages'], { encoding: 'utf8' }).split('\n')
  .filter((path) => /\/src\/.*\.tsx$/.test(path) && !/\/lift\//.test(path));

test('every right-click menu opens for a held finger too, without its text being selected', () => {
  const missing: string[] = [];
  for (const path of files) {
    const text = readFileSync(path, 'utf8');
    // A field's own handler only keeps the row's menu away from it.
    const menus = (text.match(/ onContextMenu=\{/g) ?? []).length - (text.match(/ onContextMenu=\{\(event\) => event\.stopPropagation\(\)\}/g) ?? []).length;
    if (!menus) continue;
    const held = (text.match(/\.\.\.[^{}\n]*FINGER_HOLD/g) ?? []).length;
    if (held + (NO_MENU[path] ?? 0) < menus) missing.push(`${path}: ${menus} menus, ${held} held`);
  }
  assert.deepEqual(missing, []);
});

test('Fire\'s windows send a held finger\'s menu', () => {
  assert.match(readFileSync('packages/fire-floor/src/fire-boot.ts', 'utf8'), /\binstallFingerMenus\(\)/);
});

test('each of Fire\'s own drags lifts for a finger through the one gesture', () => {
  for (const path of ['packages/fire-floor/src/window-group-drag.ts', 'packages/fire-floor/src/terminal-voice.tsx',
    'packages/layout/src/free-view.tsx', 'packages/layout/src/arrange-view.tsx']) {
    const text = readFileSync(path, 'utf8');
    assert.match(text, /fingerLift\(/, path);
    assert.match(text, /lift\??\.carries\(/, path);
    assert.match(text, /lift\??\.end\(\)/, path);
  }
  assert.match(readFileSync('packages/transcript/src/orca/components/tab-group/tab-drag-pointer-sensor.ts', 'utf8'), /ownFinger\(/);
});

test('each drag that begins at once (an edge, a divider, a corner) is its finger\'s from the press on, and gives it back', () => {
  const edges: Record<string, RegExp> = {
    'packages/transcript/src/orca/components/tab-group/TabGroupSplitNodeTree.tsx': /releaseFinger\(\)/,
    'packages/side-pane/src/panel-width.ts': /held\.finger\(\)/,
    'packages/layout/src/sash.tsx': /h\.finger\?\.\(\)/,
    'packages/side-pane/src/ChangeHistory.tsx': /drag\.current\?\.finger\(\)/,
    'packages/layout/src/free-view.tsx': /d\.edge\?\.\(\)/,
  };
  for (const [path, gives] of Object.entries(edges)) {
    const text = readFileSync(path, 'utf8');
    assert.match(text, /fingerEdge\(/, path);
    assert.match(text, gives, path);
  }
});

test('a finger that rests on a control or a strip selects no text', () => {
  const css = readFileSync('packages/ui/src/finger-hold.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/@media \(pointer: coarse\) \{\s*([^{]*)\{([^}]*)\}/);
  assert.match(rule?.[2] ?? '', /-webkit-user-select: none/);
  for (const part of ['button', 'summary', 'nav', "[role='button']", "[role='tab']", "[role='menuitem']", '[data-finger-hold]']) assert.ok(rule![1]!.includes(part), part);
  // Nor under a lifted thing or a menu that just opened, whatever lies there.
  assert.match(css, /:root:is\(\[data-finger-menu\], \[data-finger-lift\]\) \{ -webkit-user-select: none; user-select: none; \}/);
  // The tabs' strip past its last tab.
  const strip = readFileSync('packages/transcript/src/orca/components/tab-group/TabGroupPanel.tsx', 'utf8');
  assert.match(strip, /data-tab-group-strip-id=\{groupId\}\s+\{\.\.\.FINGER_HOLD\}/);
});

test('what opens when a pointer rests on it opens for no finger, nor for the mouse iOS makes up after one', () => {
  const card = readFileSync('packages/side-pane/src/bot-page/BotHoverCard.tsx', 'utf8');
  assert.match(card, /onPointerEnter=\{\(event\) => \{ if \(hovers\(event\)\) show\(\); \}\}/, 'a bot\'s and a worker\'s card');
  assert.match(card, /onFocus=\{\(\) => \{ if \(!pressedByFinger\(\)\) show\(\); \}\}/, 'nor from the focus a finger\'s press gives');
  assert.doesNotMatch(card, /onPointerEnter=\{show\}|onFocus=\{show\}/);
  const tip = readFileSync('packages/ui/src/Tooltip.tsx', 'utf8');
  assert.equal((tip.match(/\bhovers\(/g) ?? []).length, 2, 'the tooltip, and the one for markup with a title');
  assert.doesNotMatch(tip, /pointerType !== 'touch'/);
  // A chat's workers list opens when a pointer comes over its chip and folds when it leaves. A finger's tap on a row left
  // at once: the list folded under it, and no worker could be opened, stopped or cleared (iPad, 27 December).
  const chip = readFileSync('packages/composer-voice/src/WorkerChip.tsx', 'utf8');
  assert.match(chip, /onPointerEnter=\{\(event\) => \{ if \(!hovers\(event\)\) return; setHovered\(true\);/, 'the workers list opens by hover for a pointer that hovers');
  assert.match(chip, /onPointerLeave=\{\(event\) => \{ if \(!hovers\(event\)\) return; setHovered\(false\);/, 'and folds by leaving only for such a pointer');
  assert.doesNotMatch(chip, /onPointer(Enter|Leave)=\{\(\) =>/);
});

test('every field on the iPhone has 16 point words, so iOS does not zoom the window into it', () => {
  // One rule for all of them, over any size a field sets for itself (shell.css; the phone typing suite reads the real sizes).
  assert.match(readFileSync('packages/side-pane/src/shell.css', 'utf8'),
    /^:root\[data-phone\] :where\(input:not\([^{\n]*textarea, \[contenteditable='true'\]\) \{ font-size: var\(--font-size-lg\) !important; \}$/m);
});

test('the page on an iPhone or iPad never zooms: its viewport says so, for a small field, two quick taps and two fingers', () => {
  const tag = /<meta name="viewport" content="([^"]*)"/.exec(readFileSync('apps/fire/index.html', 'utf8'))?.[1] ?? '';
  const words = tag.split(',').map((word) => word.trim());
  // iOS zooms into a field with words under 16 points, and on two quick taps or two fingers, unless the page says no.
  assert.ok(words.includes('user-scalable=no'), tag);
  assert.ok(words.includes('width=device-width') && words.includes('initial-scale=1'), tag);
});

test('iOS carries away nothing a finger holds for its menu, such as a file link; the page\'s own drags keep their lift', () => {
  const css = readFileSync('packages/ui/src/finger-hold.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));
  assert.match(coarse, /\[data-finger-hold\]:not\(\[draggable='true'\]\) \{ -webkit-user-drag: none; \}/);
  const link = readFileSync('packages/transcript/src/orca/components/native-chat/links/NativeChatMarkdownLink.tsx', 'utf8');
  assert.match(link, /<a\s+href=\{createNativeChatFileHref\(target\.pathText\)\}[^>]*\{\.\.\.FINGER_HOLD\}/, 'a file link in a chat is such a thing');
});

test('a terminal takes the keyboard from a finger\'s tap, and its find bar brings the keyboard with the tap that opens it', () => {
  // The screen keeps every touch to scroll with (xterm cancels touchstart), so iOS sends it no click: without the tap
  // nothing gives it the cursor. The find bar is drawn a moment after the tap, too late for iOS's keyboard.
  const screen = readFileSync('packages/side-pane/src/TerminalEmulator.tsx', 'utf8');
  assert.match(screen, /const untap = fingerTap\(node, \(\) => term\.focus\(\)\);/);
  assert.match(screen, /^\s*untap\(\);$/m, 'and lets go of it');
  const pane = readFileSync('packages/side-pane/src/TerminalPane.tsx', 'utf8');
  assert.match(pane, /aria-label="Find in terminal"[^>]*onClick=\{\(\) => \{ holdKeyboard\(\); setFindRequest\(/);
});

test('a menu opened at a point inside a modal dialog is drawn in that dialog, where a mouse and a finger reach it', () => {
  // In the window's body it lies behind the dialog and takes no press (the terminal's menu in the Floating Workspace).
  assert.match(readFileSync('packages/ui/src/PopupMenu.tsx', 'utf8'),
    /createPortal\(menu, portal \?\? anchor\.closest<HTMLElement>\('dialog:modal'\) \?\? document\.body\)/);
});

test('on a phone the settings\' pages picker shows its whole list: the strip it hangs in cuts nothing while a menu is open in it', () => {
  // iOS cuts a fixed menu at the edge of a scrolling ancestor; the strip is 80 points tall, so one row of six showed
  // and no other page of Settings could be chosen.
  const css = readFileSync('packages/ui/src/settings/settings.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const phone = css.slice(css.indexOf('@media (max-width: 40rem)'));
  assert.match(phone, /:root\[data-phone\] \.fm-settings-page-sidebar:has\(\.fm-popup-menu\) \{ overflow: visible; \}/);
  assert.match(css, /\.fm-settings-page-sidebar, \.fm-settings-page-scroll \{[^}]*overflow: auto;/, 'the strip scrolls otherwise, as it did');
});

test('a control that shows on hover swallows no tap of a finger: where there is no hover it waits unseen, not at nothing', () => {
  // iOS gives a tap a hover first; a control that this hover brings out of opacity 0 ends the tap there, with no click
  // (WebKit's ContentChangeObserver). The first tap on a file link in a message only showed the message's Copy button.
  const shared = readFileSync('packages/ui/src/finger-hover.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(shared, /^:root \{ --unseen-opacity: 0; --unseen-events: auto; \}$/m, 'a mouse: as it was');
  const finger = /@media \(hover: none\) \{\s*:root \{ --unseen-opacity: ([\d.]+); --unseen-events: none; \}\s*\}/.exec(shared);
  assert.ok(finger, 'a finger: its own values');
  assert.ok(Number(finger![1]) > 0 && Number(finger![1]) <= 0.001, 'more than nothing, and nothing an eye sees');
  assert.match(readFileSync('packages/ui/src/finger-hover.ts', 'utf8'), /^import '\.\/finger-hover\.css';$/m);
  const waits = /opacity: var\(--unseen-opacity, 0\);\s*pointer-events: var\(--unseen-events, auto\);/;
  for (const [path, thing, shown] of [
    ['packages/transcript/src/orca/components/native-chat/message-actions.css', '.fm-message-copy', '.fm-message-copy[data-copied]'],
    ['packages/transcript/src/orca/native-chat-notices.css', '.fm-rewind-action', '[data-rail-item]:focus-within .fm-rewind-action'],
    // one tap on a model's row in New chat only showed the row's pin, and the model was not chosen (iPad, 27 December)
    ['packages/transcript/src/orca/native-chat.css', '.fm-model-pin', ".fm-model-pin[aria-pressed='true']"],
  ] as const) {
    const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const body = (selector: string) => {
      const at = css.indexOf(`${selector} {`);
      return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
    };
    assert.match(body(thing), waits, `${thing} waits unseen, and takes no touch until it shows`);
    assert.doesNotMatch(body(thing), /opacity: 0;/, `${thing} waits at nothing`);
    assert.match(body(shown), /opacity: 1;\s*pointer-events: auto;/, `${thing} shown takes the touch again`);
  }
});

test('every thing a hover over its row brings out is known: how a finger meets it is written here', () => {
  // A rule `row:hover thing { shown }` outside `@media (hover: hover)` also runs for a finger's tap. When the thing is a
  // control that comes out of nothing, iOS ends that tap as a hover: the row's own press takes a second tap.
  const found = new Set<string>();
  for (const path of execFileSync('git', ['ls-files', 'packages', 'apps/fire/src'], { encoding: 'utf8' }).split('\n')) {
    if (!path.endsWith('.css') || path.includes('generated') || path.includes('/lift/')) continue;
    const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const open: string[] = [];
    for (const rule of css.matchAll(/([^{}]*)\{|\}/g)) {
      if (rule[0] === '}') { open.pop(); continue; }
      const selector = rule[1].trim();
      const mouseOnly = open.some((outer) => outer.includes('hover: hover'));
      open.push(selector);
      if (selector.startsWith('@') || mouseOnly) continue;
      const body = css.slice(rule.index + rule[0].length, css.indexOf('}', rule.index));
      if (!/\b(opacity:\s*(1|var)|display:\s*(?!none)[a-z]|visibility:\s*visible)/.test(body)) continue;
      for (const part of selector.split(',')) {
        const shown = /:hover[^,]*[\s>+~]+.*?\.([\w-]+)[^.\s]*$/.exec(part.trim());
        if (shown) found.add(`${path.split('/').pop()} .${shown[1]}`);
      }
    }
  }
  assert.deepEqual([...found].sort(), [
    'first-run.css .fr-remove',                         // a control: a finger's first tap on the row shows it, by decision (27 December): shown always it hid the row's RAM figure
    'lifecycle.css .fm-glyph',                          // no control: a closed row's mark, from dim to plain
    'lifecycle.css .fm-label',                          // no control: a closed row's name, from dim to plain
    'message-actions.css .fm-message-copy',             // a control: waits unseen
    'native-chat-notices.css .fm-rewind-action',        // a control: waits unseen
    'native-chat-queue.css .fm-queue-grip-slot',        // a control: always shown where there is no hover
    'native-chat-turns.css .fm-reasoning-caret',        // no control: the mark inside the row's own button
    'native-chat.css .fm-model-pin',                    // a control: waits unseen
    'shell.css .fm-dot',                                // no control: a row's dot while its name is written
    'shell.css .fm-sash-line',                          // no control: an edge's line
  ], 'a new thing shown by hover: make it wait unseen (finger-hover.css) or show it always without hover, then name it here');
  // A worker's Stop or Clear in a chat's workers list: shown by hover only where a pointer hovers, and always where none
  // does, as a bot's worker keeps its Stop. A tap on the row only showed it, and the worker's chat took a second tap.
  const dock = readFileSync('packages/transcript/src/orca/native-chat-worker-dock.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(dock, /@media \(hover: hover\) \{\s*\.fm-worker-row:hover \.fm-worker-row-action \{ display: inline-flex; \}\s*\.fm-worker-row\[data-has-action\]:hover \.fm-notice-task-status \{ visibility: hidden; \}\s*\}/);
  assert.match(dock, /@media \(hover: none\) \{\s*\.fm-worker-row-action \{ display: inline-flex; \}\s*\.fm-worker-row\[data-has-action\] \.fm-worker-row-open \{ padding-inline-end: var\(--space-8\); \}/, 'it stands beside the state and the time');
  const bots = readFileSync('packages/side-pane/src/bot-page/bot-page.css', 'utf8');
  assert.match(bots, /@media \(hover: none\) \{ \.fm-bot-worker-stop \{ display: inline-flex; \} \}/, 'the rule it follows');
});

test('a window keeps clear of the status bar, so a finger reaches its close button', () => {
  // New chat on an iPhone is as tall as the screen: 16 px from the top its head lay under the status bar, where iOS
  // gives the page no tap, and its close button could not be pressed (27 December). A desktop has no safe area.
  const css = readFileSync('packages/ui/src/overlay.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`), css.indexOf('}', css.indexOf(`\n${selector} {`)));
  const backdrop = rule('.fm-backdrop');
  assert.match(backdrop, /--fm-window-clear-top: max\(var\(--space-4\), var\(--fm-safe-top, env\(safe-area-inset-top\)\)\);/);
  assert.match(backdrop, /--fm-window-clear-bottom: max\(var\(--space-4\), var\(--fm-safe-bottom, env\(safe-area-inset-bottom\)\)\);/);
  assert.match(backdrop, /padding: var\(--fm-window-clear-top\) var\(--space-4\) var\(--fm-window-clear-bottom\);/);
  assert.match(rule('.fm-window'), /max-height: calc\(100dvh - var\(--fm-window-clear-top, var\(--space-4\)\) - var\(--fm-window-clear-bottom, var\(--space-4\)\)\);/,
    'and is no taller than what is left; a window outside a backdrop (Settings) keeps its 16 px');
});

test('every edge a finger grabs across 44 points passes a tap on to the control under it', () => {
  // The 44 points lie over the controls beside the edge. With the list of commits open, its sash lay over the list's own
  // header: a tap on its title or on "Git Graph" only gave the sash the focus (iPad, 27 December).
  const tracked = execFileSync('git', ['ls-files', 'packages'], { encoding: 'utf8' }).split('\n').filter((path) => /\/src\//.test(path) && !/\/lift\//.test(path));
  const wide = new Set<string>();
  for (const path of tracked.filter((name) => name.endsWith('.css') && !name.includes('generated'))) {
    const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, edge] of css.matchAll(/\.([\w-]*(?:sash|resize-handle))(?:\[[^\]]*\]|\.[\w-]+)*::before \{[^}]*var\(--size-touch\)/g)) wide.add(edge);
  }
  assert.deepEqual([...wide].sort(), ['fm-history-sash', 'fm-sash', 'tab-group-split-resize-handle'], 'a new wide edge: pass its taps on, then name it here');
  const known = /const EDGES = '([^']+)';/.exec(readFileSync('packages/ui/src/edge-tap.ts', 'utf8'))![1].split(', ');
  assert.deepEqual(known.sort(), [...wide].sort().map((edge) => `.${edge}`), 'an open menu asks what a press on an edge meant');
  const drawn = tracked.filter((path) => /\.tsx?$/.test(path)).filter((path) => {
    const text = readFileSync(path, 'utf8');
    return [...wide].some((edge) => new RegExp(`['"\`]${edge}['" ]`).test(text)) && /setPointerCapture\(/.test(text);
  });
  assert.deepEqual(drawn.sort(), [
    'packages/layout/src/sash.tsx',
    'packages/side-pane/src/ChangeHistory.tsx',
    'packages/side-pane/src/bot-page/BotGroupSurface.tsx',
    'packages/transcript/src/orca/components/tab-group/TabGroupSplitNodeTree.tsx',
  ]);
  // panel-width.ts holds the panel's and the tools' edges, drawn by panel-parts.tsx
  for (const path of [...drawn, 'packages/side-pane/src/panel-width.ts']) {
    const text = readFileSync(path, 'utf8');
    assert.match(text, /edgeTap\(/, `${path}: a press on the edge may be a tap`);
    assert.match(text, /\.dragging\(/, `${path}: the edge moves only once the finger has left its spot`);
    assert.match(text, /\.pass\(/, `${path}: a tap goes to the control under the edge`);
  }
});
