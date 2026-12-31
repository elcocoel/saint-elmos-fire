// The page's platform layer (packages/ui/src/client-platform.ts): the browser's name and agent, read in one place.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import ts from 'typescript';
import { appleKeyboard, browserAgent, browserPlatform, classicScrollbars, fireApp, hostPlatform, keyboardPlatform, localHostLabel,
  markScrollbars, systemWord } from '../src/client-platform.ts';
import { clickKey, shortcutKeys, shortcutPlatform } from '../src/shortcuts.ts';

const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const browser = (value: object | undefined) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
afterEach(() => { if (real) Object.defineProperty(globalThis, 'navigator', real); else delete (globalThis as { navigator?: unknown }).navigator; });

test('keyboard chords follow the platform name, as shortcutPlatform always did', () => {
  for (const [name, want] of [['MacIntel', 'darwin'], ['iPhone', 'darwin'], ['iPad', 'darwin'], ['Win32', 'win32'],
    ['Linux x86_64', 'linux'], ['', 'linux']] as const) {
    assert.equal(keyboardPlatform(name), want, name);
    assert.equal(shortcutPlatform(name), want, name);
  }
  browser({ platform: 'Win32', userAgent: 'x' });
  assert.equal(shortcutPlatform(), 'win32');
  assert.equal(browserPlatform(), 'Win32');
});

test("Apple's keyboard, with the agent only when asked", () => {
  browser({ platform: '', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
  assert.equal(appleKeyboard(), false);
  assert.equal(appleKeyboard(true), true);
  assert.equal(browserAgent(), 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
  browser({ platform: 'MacIntel', userAgent: '' });
  assert.equal(appleKeyboard(), true);
  browser(undefined);
  assert.equal(appleKeyboard(true), false);
  assert.equal(browserPlatform(), '');
  assert.equal(browserAgent(), '');
});

test("Fire's own iPhone and iPad app, and its build, from the web view's agent", () => {
  const ipad = 'Mozilla/5.0 (iPad; CPU OS 26_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  assert.deepEqual(fireApp(`${ipad} FirePhone/1 FireBuild/6`), { build: '6' });
  assert.deepEqual(fireApp(`${ipad} FirePhone/1`), { build: null }, 'build 5 or earlier said no build');
  assert.equal(fireApp(ipad), null, 'Safari on the iPad is not the app');
  assert.equal(fireApp('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 FireBuild/6'), null);
  browser({ platform: 'iPad', userAgent: `${ipad} FirePhone/1 FireBuild/12` });
  assert.deepEqual(fireApp(), { build: '12' });
  browser(undefined);
  assert.equal(fireApp(), null);
});

test('classic scroll bars: Windows and Linux mark the page; Apple, Android and no browser never do', () => {
  const ua = 'Mozilla/5.0';
  for (const [platform, agent, want] of [['Win32', ua, true], ['Linux x86_64', ua, true], ['Linux aarch64', ua, true],
    ['MacIntel', ua, false], ['iPhone', ua, false], ['iPad', ua, false], ['Linux armv8l', 'Mozilla/5.0 (Linux; Android 15)', false],
    ['', ua, false]] as const) {
    assert.equal(classicScrollbars(platform, agent), want, platform);
    const marks = new Map<string, string>();
    const root = { setAttribute: (name: string, value: string) => marks.set(name, value) } as unknown as Element;
    assert.equal(markScrollbars(root, platform, agent), want, platform);
    assert.equal(marks.get('data-scrollbars'), want ? 'classic' : undefined, platform);
  }
  browser(undefined);
  assert.equal(classicScrollbars(), false);
  assert.equal(markScrollbars(null), false);
});

test('words follow the computer Fire runs on, keys the device in the hand', () => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const served = (system: string | null) => { scope.document = { querySelector: () => system && { getAttribute: () => system } }; };
  try {
    browser({ platform: 'iPhone', userAgent: '' });
    served('linux');
    assert.equal(hostPlatform(), 'linux');
    assert.deepEqual([systemWord('reveal'), systemWord('openFolder'), localHostLabel(), clickKey()],
      ['Open folder', 'Open folder', 'Local Linux', '⌘']);
    served('win32');
    assert.deepEqual([systemWord('reveal'), systemWord('openFolder'), localHostLabel()], ['Reveal in Explorer', 'Open folder', 'Local Windows']);
    served('darwin');
    browser({ platform: 'Win32', userAgent: '' });
    assert.deepEqual([systemWord('reveal'), systemWord('openFolder'), systemWord('statusIcon'), localHostLabel(), clickKey()],
      ['Reveal in Finder', 'Open in Finder', 'menu bar icon', 'Local Mac', 'Ctrl']);
    for (const none of [null, 'beos']) {
      served(none);
      assert.equal(hostPlatform(), 'win32', 'a page no engine served: the browser’s');
    }
  } finally { delete scope.document; }
  assert.deepEqual((['darwin', 'win32', 'linux'] as const).map(system => shortcutKeys('Meta+KeyK', system)[0]), ['⌘', 'Win', 'Super']);
});

// Every word of the Mac's that can stand on screen has its other systems beside it: a table by system, the other side of
// a question about the system, or for_system in the engine. Shared words belong in SYSTEM_WORDS (client-platform.ts).
const MAC_WORDS = /\bFinder\b|\b[Kk]eychains?\b|\bSpotlight\b|\bLaunchpad\b|\bMission Control\b|\bSystem (?:Settings|Preferences)\b|\bmenu bar\b|\bmacOS\b|\bMac\b|\bCmd\b|\bOption (?:key|as)\b|[⌘⌥]/;
/** Where a Mac's word stands alone, and why nobody on another system reads it. */
const MAC_ALONE: Record<string, string> = {
  'packages/fire-floor/src/appearance/DeveloperPermissions.tsx': 'only where the Mac app lists its permissions',
  'packages/fire-floor/src/appearance/LocalNetworkConnectionTest.tsx': 'inside that page',
  'packages/fire-floor/src/appearance/FireSettings.tsx: macOS permissions': 'that page’s name',
  'packages/fire-floor/src/appearance/FireSettings.tsx: macOS permissions microphone camera screen recording accessibility full disk automation local network usb bluetooth':
    'what finds that page, where there is one',
  'packages/fire-floor/src/appearance/settings-organization.ts: macOS permissions': 'that page’s name',
  'packages/fire-floor/src/notifications/NotificationSettings.tsx': 'only where the Mac app asks for permission',
  'packages/fire-floor/src/notifications/SetupNotificationPermission.tsx': 'the same',
  'packages/first-run/src/FirstRunPreview.tsx': 'the maintainers’ preview of setup',
  'packages/first-run/src/fixtures.ts': 'the same',
  'packages/side-pane/src/orca/shared/rate-limit-types.ts': 'a state’s name, no words',
  'packages/side-pane/src/orca/components/status-bar/usage-error-copy.ts: keychain-unavailable': 'the same',
  'engine/connections/gemini-cli/gemini_settings.py: System Settings': 'Gemini’s own name for its system-wide settings file',
  'engine/fire_engine/computer_facts.py: macOS': 'the system’s name in a report from a Mac',
  'engine/fire_engine/orca_owned_settings.py: Local Mac': 'one of three, by the system Orca says',
  'engine/fire_engine/pane_layout.py': 'an answer to a program; the page never shows it',
};

/** The strings of a TypeScript or JavaScript file that stand without another system. */
function aloneInScript(path: string, text: string): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : undefined);
  const found: string[] = [];
  const answered = (node: ts.Node): boolean => {
    for (let child = node, up = node.parent; up; child = up, up = up.parent) {
      if (ts.isConditionalExpression(up) && child !== up.condition && /mac|darwin|apple|⌘/i.test(up.condition.getText())) return true;
      if (ts.isBinaryExpression(up) && child === up.right && up.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        && /\bmac\b|darwin/.test(up.left.getText())) return true;
      if (ts.isBinaryExpression(up) && /^[!=]==?$/.test(up.operatorToken.getText())) return true;
      if (ts.isObjectLiteralExpression(up)) {
        const keys = up.properties.map(property => property.name?.getText());
        if (['darwin', 'win32', 'linux'].every(key => keys.includes(key))) return true;
      }
    }
    return false;
  };
  const visit = (node: ts.Node) => {
    const words = ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
      ? node.text : '';
    if (MAC_WORDS.test(words) && !/Ctrl|Windows/.test(words) && !answered(node)) found.push(words.trim());
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The same for the engine's Python: every string outside a docstring, a comment and a for_system(...). */
function aloneInPython(text: string): string[] {
  const found: string[] = [];
  let depth = 0, inside = -1;
  for (const token of text.matchAll(/"""[\s\S]*?"""|'''[\s\S]*?'''|#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\bfor_system\(|[()]/g)) {
    const [part] = token;
    if (part === 'for_system(') { depth += 1; if (inside < 0) inside = depth; }
    else if (part === '(') depth += 1;
    else if (part === ')') { if (depth === inside) inside = -1; depth -= 1; }
    else if (inside < 0 && !/^(?:#|"""|''')/.test(part) && MAC_WORDS.test(part) && !/Library\/|Contents\/|Ctrl|Windows/.test(part)) found.push(part.slice(1, -1));
  }
  return found;
}

test('no word of the Mac’s stands on screen without its other systems', () => {
  // The check itself: what it finds and what it leaves.
  assert.deepEqual(aloneInScript('a.tsx', `const a = <b title="Reveal in Finder">{mac ? '⌘ K' : 'Ctrl K'} press ⌘ now</b>;`), ['Reveal in Finder', 'press ⌘ now']);
  assert.deepEqual(aloneInPython('"""Finder"""\nA = "Settings: ⌘,"  # Finder\nB = for_system(mac=("Finder"), windows="x", linux="y")\nC = "this Mac"'),
    ['Settings: ⌘,', 'this Mac']);
  const files = execFileSync('git', ['ls-files', 'packages/*/src/*', 'apps/fire/src/*', 'apps/desktop/*.cjs', 'engine/fire_engine/*.py',
    'engine/voice/*.py', 'engine/saint_elmo_kit/*.py', 'engine/connections/*.py'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')
    // Orca's own code, built as it is, asks for the system itself.
    .filter(path => /\.(?:tsx?|mts|cjs|py)$/.test(path) && !/\/generated\/|\/lift\/|\.d\.ts$|(?:^|\/)tests?\/|\.test\./.test(path));
  assert.ok(files.length > 500, `${files.length} files`);
  const alone: string[] = [], used = new Set<string>();
  for (const path of files) {
    const text = readFileSync(path, 'utf8');
    if (!MAC_WORDS.test(text)) continue;
    for (const words of path.endsWith('.py') ? aloneInPython(text) : aloneInScript(path, text)) {
      const allowed = [path, `${path}: ${words}`].find(name => name in MAC_ALONE);
      if (allowed) used.add(allowed); else alone.push(`${path}: ${words}`);
    }
  }
  assert.deepEqual(alone, []);
  assert.deepEqual(Object.keys(MAC_ALONE).filter(name => !used.has(name)), [], 'exceptions nothing needs any more');
});
