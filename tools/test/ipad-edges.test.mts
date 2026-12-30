// The iPad's edges, held in the gate (windows on iPadOS 26). The geometry itself is the
// ipad-edges e2e suite (apps/fire/tests/e2e/ipad_edges_e2e.mjs); this is the contract between the iPad app and the page
// that no screen catches until an iPad shows it: the foot's one rule, nothing of the page's own above the panes, the
// tokens and the corner variable the app reads and sets, the app built for the iPad at all, and its build number.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fireApp } from '../../packages/ui/src/client-platform.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const PAD_EDGES = read('apps/ios/Sources/PadEdges.swift');
const FIRE_SCREEN = read('apps/ios/Sources/FireScreen.swift');

/** Every innermost `selector { body }` of a stylesheet, comments out (an @media's rules come out on their own). */
function rules(css: string) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim().replace(/\s+/g, ' '), body: m[2]! }));
}
function stylesheets(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (name === 'node_modules' || name === 'lift' || name === 'dist') continue;
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...stylesheets(rel));
    else if (name.endsWith('.css') && !name.endsWith('.generated.css')) out.push(rel);
  }
  return out;
}
const SHEETS = [...readdirSync(path.join(ROOT, 'packages')).map((p) => `packages/${p}/src`), 'apps/fire/src']
  .filter((dir) => { try { return statSync(path.join(ROOT, dir)).isDirectory(); } catch { return false; } })
  .flatMap(stylesheets);
const declarations = (body: string) => body.split(';').map((d) => d.trim()).filter(Boolean);

test("the iPad's foot is one rule: in the bottom safe area, its start the corner in, its end twice the corner (the grip)", () => {
  const foot = rules(read('packages/side-pane/src/shell.css'))
    .filter((r) => r.selector === ':root:not([data-phone]) .fm-shell .fm-usage-strip');
  assert.equal(foot.length, 1, 'one iPad foot rule in shell.css');
  assert.deepEqual(declarations(foot[0]!.body).map((d) => d.replace(/\s+/g, ' ')), [
    '--fm-edge-bottom: var(--fm-safe-bottom)',
    '--fm-foot-corner: var(--fm-screen-corner, var(--fm-edge-bottom))',
    'height: max(var(--space-6), var(--fm-edge-bottom))',
    'padding-inline: max(var(--space-3), var(--fm-foot-corner)) max(var(--space-3), calc(var(--fm-foot-corner) * 2))',
  ]);
  // the bottom safe area is the system's own unless the app (or the UI gate's tablet pass) sets it on the root
  const root = rules(read('packages/side-pane/src/shell.css')).filter((r) => r.selector === ':root');
  assert.ok(root.some((r) => declarations(r.body).includes('--fm-safe-bottom: env(safe-area-inset-bottom, 0px)')),
    'shell.css declares --fm-safe-bottom on :root as the system inset');
});

test('no other rule sizes the usage line: its own look (usage.css), the iPad foot, the phone foot, and the two ends on an open folding phone, which has no grip', () => {
  const sizing = /^(height|min-height|max-height|padding|padding-inline|padding-inline-start|padding-inline-end|padding-left|padding-right|padding-bottom|bottom|position)\s*:/;
  const found: string[] = [];
  for (const sheet of SHEETS) {
    for (const r of rules(read(sheet))) {
      if (!/\.fm-usage-strip(?![\w-])/.test(r.selector) || / \.fm-usage-strip \S/.test(r.selector + ' ')) continue;
      if (r.selector.split(',').every((s) => /\.fm-usage-strip \S|\.fm-usage-strip\s*$/.test(s) && !/\.fm-usage-strip\s*$/.test(s))) continue;
      if (declarations(r.body).some((d) => sizing.test(d))) found.push(`${sheet}: ${r.selector}`);
    }
  }
  assert.deepEqual(found.sort(), [
    'packages/side-pane/src/shell.css: :root:is([data-side-strip], [data-top-signs]):not([data-phone]) .fm-shell .fm-usage-strip',
    'packages/side-pane/src/shell.css: :root:not([data-phone]) .fm-shell .fm-usage-strip',
    'packages/side-pane/src/shell.css: :root[data-phone] .fm-shell .fm-usage-strip',
    'packages/side-pane/src/usage.css: .fm-usage-strip',
  ]);
});

test("the page adds nothing above the panes outside the phone: the iPad's band is the app's own", () => {
  const window = /(^|[\s,>])(html|body|:root)([\s,.:[]|$)|\.fm-shell|\.fm-rail|\.fm-sidebar|\.fm-main/;
  const found: string[] = [];
  for (const sheet of SHEETS) {
    for (const r of rules(read(sheet))) {
      if (!window.test(r.selector) || r.selector.split(',').every((s) => s.includes('[data-phone]'))) continue;
      for (const d of declarations(r.body)) {
        if (d.startsWith('--')) continue;  // a variable declared is not a use (env() on :root for the phone's rules)
        if (/safe-area-inset-top|--fm-safe-top/.test(d)) found.push(`${sheet}: ${r.selector} { ${d} }`);
      }
    }
  }
  assert.deepEqual(found, []);
});

test("the tokens the app's band reads exist, and the page reads the corner the app sets", () => {
  const probe = /probe\.style\.cssText = ([\s\S]*?);\n/.exec(PAD_EDGES)?.[1] ?? '';
  const tokens = [...probe.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]!);
  assert.deepEqual(tokens, ['--surface-card', '--hairline', '--stroke']);
  const generated = read('packages/tokens/src/tokens.generated.css');
  for (const token of tokens) assert.match(generated, new RegExp(`${token}:`), `${token} is a token`);
  for (const swift of [PAD_EDGES]) assert.match(swift, /setProperty\('--fm-screen-corner', '\\\(\w+\)px'\)/);
  assert.match(read('packages/side-pane/src/shell.css'), /var\(--fm-screen-corner,/);
});

test('the app is built for the iPhone and the iPad, by default (not only when the release recipe passes it)', () => {
  assert.match(read('apps/ios/project.yml'), /\n\s+TARGETED_DEVICE_FAMILY: "1,2"\n/);
  const pbx = read('apps/ios/FirePhone.xcodeproj/project.pbxproj');
  const app = [...pbx.matchAll(/buildSettings = \{([^}]*PRODUCT_NAME = Fire;[^}]*)\}/g)].map((m) => m[1]!);
  assert.equal(app.length, 2, 'the app target has a Debug and a Release configuration');
  for (const settings of app) assert.match(settings, /TARGETED_DEVICE_FAMILY = "1,2";/);
});

test("the app's version follows its build (0.1.N), so iOS's own screens say which build is installed", () => {
  assert.match(read('apps/ios/project.yml'), /\n\s+MARKETING_VERSION: "0\.1\.\$\(CURRENT_PROJECT_VERSION\)"\n/);
  const pbx = read('apps/ios/FirePhone.xcodeproj/project.pbxproj');
  const app = [...pbx.matchAll(/buildSettings = \{([^}]*PRODUCT_NAME = Fire;[^}]*)\}/g)].map((m) => m[1]!);
  for (const settings of app) assert.match(settings, /MARKETING_VERSION = "0\.1\.\$\(CURRENT_PROJECT_VERSION\)";/);
  assert.match(read('apps/ios/Info.plist'), /<key>CFBundleShortVersionString<\/key>\s*<string>\$\(MARKETING_VERSION\)<\/string>/);
});

test("the build number the app sends is the one the page reads", () => {
  const name = /applicationNameForUserAgent = "([^"]+)"/.exec(FIRE_SCREEN)?.[1];
  assert.equal(name, 'FirePhone/1 FireBuild/\\(Self.build)');
  const agent = `Mozilla/5.0 (iPad; CPU OS 26_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${name!.replace('\\(Self.build)', '6')}`;
  assert.deepEqual(fireApp(agent), { build: '6' });
});
