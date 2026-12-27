// The launch screen both shells share (apps/mac/Resources/fire-splash): the eight prints as data, the colours from the
// saved theme, and what the Windows and Linux shell hands the page before the engine is up.
//   tsx --test apps/desktop/test/splash.test.mts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { splashThemes } from '../../mac/scripts/splash-themes.mjs';
import { compileMadeTheme } from '../../../packages/tokens/src/made-themes.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const folder = path.join(here, '../../mac/Resources/fire-splash');
const read = (file: string) => fs.readFileSync(path.join(folder, file), 'utf8');
const { fireLaunch } = createRequire(import.meta.url)(path.join(folder, 'launch.js'));
const eight = JSON.parse(read('eight.json')) as { id: string; caption: string; base: string; mask: string; width: number; height: number; focus: { x: number; y: number } }[];
const themes = JSON.parse(read('themes.json'));
const settings = (values: Record<string, string>) => JSON.stringify({ revision: 1, values });
const look = (values: Record<string, string>, dark = false) => fireLaunch(settings(values), read('themes.json'), read('eight.json'), dark);
const THEME = 'constellation.appearance.themeId', MODE = 'constellation.appearance.mode', MADE = 'fire:made-themes:v1';
const made = compileMadeTheme({
  id: 'night-market', name: 'Night Market', base: 'pitch',
  modes: { light: { core: { background: '#fff4e0', accent: 'rgb(179 38 30)' } }, dark: { core: { background: '#012', accent: '#FF7A59' } } },
});
const role = (mode: string, name: string) =>
  new RegExp(`\\[data-constellation-theme='${made.entry.id}'\\]\\[data-constellation-mode='${mode}'\\] \\{[^}]*?--${name}: ([^;]+);`).exec(made.css)![1];

test('eight.json is the whole list of prints: every file it names is here, matches its sum, and nothing else is', () => {
  assert.equal(new Set(eight.map((p) => p.id)).size, eight.length);
  for (const print of eight) assert(print.caption && print.base && print.mask && print.width && print.height, print.id);
  for (const { id, focus } of eight) assert(focus.x >= 0 && focus.x <= 100 && focus.y >= 0 && focus.y <= 100, `${id} has its focus for a narrow window`);
  assert.deepEqual(fs.readdirSync(path.join(folder, 'art')).map((f) => 'art/' + f).sort(), eight.flatMap((p) => [p.base, p.mask]).sort());
  const sums = read('SHA256SUMS').trim().split('\n').map((line) => line.split(/\s+/));
  for (const [sum, file] of sums) {
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, file))).digest('hex'), sum, file);
  }
  for (const print of eight) for (const file of [print.base, print.mask]) assert(sums.some(([, f]) => f === file), `${file} has a sum`);
});

test('a launch takes its caption and both images from one entry of the list it is given', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 400; i++) {
    const { print } = look({});
    assert.deepEqual(print, eight.find((p) => p.id === print.id));
    seen.add(print.id);
  }
  assert.equal(seen.size, eight.length, 'every print comes up');
  const other = [{ id: 'new', caption: 'NEW', base: 'art/new.webp', mask: 'art/new-ink.webp' }];
  assert.deepEqual(fireLaunch('', read('themes.json'), JSON.stringify(other), false).print, other[0]);
  for (const broken of ['', '{', '[]', '{}', '[null]']) assert.equal(fireLaunch('', read('themes.json'), broken, false).print, null);
});

test('themes.json is the token layer\'s own colours (node apps/mac/scripts/splash-themes.mjs writes it)', () => {
  assert.equal(read('themes.json'), splashThemes());
  const page = read('index.html');
  const [light, dark] = [...page.matchAll(/:root\{--background:(#\w+);--text:(#\w+);--status:(#\w+);--accent:(#\w+)/g)]
    .map(([, background, text, status, accent]) => ({ background, text, status, accent }));
  assert.deepEqual({ light, dark }, themes.themes[themes.default], 'the page\'s own fallback is the default theme');
});

test('the saved theme and mode give the colours; System follows the machine', () => {
  for (const id of Object.keys(themes.themes)) for (const mode of ['light', 'dark']) {
    assert.deepEqual(look({ [THEME]: id, [MODE]: mode }, mode === 'light').colours, themes.themes[id][mode]);
    assert.deepEqual(look({ [THEME]: id, [MODE]: 'system' }, mode === 'dark').colours, themes.themes[id][mode]);
    assert.deepEqual(look({ [THEME]: id }, mode === 'dark').colours, themes.themes[id][mode]);
    assert.equal(look({ [THEME]: id, [MODE]: mode }, mode === 'light').mode, mode, 'the Mac\'s buttons follow the theme, not the system');
  }
});

test('a theme the user made gives its own colours, light and dark', () => {
  for (const mode of ['light', 'dark']) {
    assert.deepEqual(look({ [THEME]: made.entry.id, [MODE]: mode, [MADE]: JSON.stringify([{ entry: made.entry, css: made.css }]) }).colours, {
      background: role(mode, 'background'), text: role(mode, 'text-primary'), status: role(mode, 'text-secondary'), accent: role(mode, 'accent'),
    });
  }
});

test('every theme file that ships gives its own colours, light and dark', () => {
  const files = path.join(here, '../../../engine/fire_engine/themes');
  const names = fs.readdirSync(files).filter((name) => name.endsWith('.json'));
  assert(names.length, 'the themes are there');
  for (const name of names) {
    const { entry, css } = compileMadeTheme(JSON.parse(fs.readFileSync(path.join(files, name), 'utf8')));
    for (const mode of ['light', 'dark']) {
      const block = css.split(`[data-constellation-theme='${entry.id}'][data-constellation-mode='${mode}'] {`)[1]!.split('}')[0]!;
      const colour = (token: string) => new RegExp(`--${token}: ([^;]+);`).exec(block)![1];
      assert.deepEqual(look({ [THEME]: entry.id, [MODE]: mode, [MADE]: JSON.stringify([{ entry, css }]) }, mode === 'light').colours, {
        background: colour('background'), text: colour('text-primary'), status: colour('text-secondary'), accent: colour('accent'),
      }, `${name}, ${mode}`);
    }
  }
});

test('appearance that can\'t be read is Fire\'s default theme in the machine\'s mode', () => {
  const fallback = themes.themes[themes.default];
  for (const text of ['', '{', 'null', '[]', '{"values":null}', settings({ [THEME]: 'gone' }), settings({ [THEME]: '__proto__' }),
    settings({ [THEME]: 'constructor' }), settings({ [THEME]: 'x', [MADE]: '{' }),
    settings({ [THEME]: 'x', [MADE]: '[null,{"entry":{"id":"x"},"css":"--background: url(x);"}]' })]) {
    assert.deepEqual(fireLaunch(text, read('themes.json'), read('eight.json'), false).colours, fallback.light, text);
    assert.deepEqual(fireLaunch(text, read('themes.json'), read('eight.json'), true).colours, fallback.dark, text);
  }
});

test('the page draws the mark brand/Fire.svg holds, and the Mac\'s buttons use the page\'s own layout', () => {
  const paths = (text: string) => [...text.matchAll(/<path[^>]* d="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(paths(read('index.html')), paths(read('brand/Fire.svg')));
  const swift = fs.readFileSync(path.join(here, '../../mac/Sources/LaunchScreen.swift'), 'utf8');
  const page = read('index.html');
  assert(page.includes('width:calc((100vh - var(--strip))*.66667)') && page.includes('max-aspect-ratio:1099/1000'));
  assert(swift.includes('bounds.width - bounds.height * 2 / 3') && swift.includes('bounds.width * 10 >= bounds.height * 11'));
  assert(page.includes('bottom:calc(5vh + var(--under) + var(--room))') && page.includes('--foot:max(16px,2.5vh)') && page.includes('bottom:calc(var(--foot) + var(--under) + var(--room))'));
  assert(swift.includes('(wide ? 0.05 : 0.025)'));
});

test('the iPhone and iPad bundle this folder itself, and their still launch screen is the default theme\'s ground', () => {
  const ios = path.join(here, '../../ios');
  assert.match(fs.readFileSync(path.join(ios, 'project.yml'), 'utf8'), /- path: \.\.\/mac\/Resources\/fire-splash\n\s+type: folder\n/);
  assert.match(fs.readFileSync(path.join(ios, 'Info.plist'), 'utf8'), /<key>UIColorName<\/key>\s*<string>LaunchGround<\/string>/);
  const { colors } = JSON.parse(fs.readFileSync(path.join(ios, 'Resources/Assets.xcassets/LaunchGround.colorset/Contents.json'), 'utf8'));
  const hex = colors.map((c: any) => '#' + ['red', 'green', 'blue'].map((k) => c.color.components[k].slice(2).toLowerCase()).join(''));
  const { light, dark } = themes.themes[themes.default];
  assert.deepEqual(hex, [light.background, dark.background]);
});

test('on the iPhone and iPad the print runs to the screen\'s edges, with nothing over it', () => {
  const page = read('index.html');
  const touch = page.split('@supports (-webkit-touch-callout:none){')[1]?.split('\n  }\n')[0];
  assert(touch?.includes('.print canvas{animation-name:fill}') && !/--strip|\.print\{/.test(touch));
  assert(!page.includes('.print::after') && !page.includes('.print::before'));
});

test('the page takes its colours in the head, so no frame paints in another theme', () => {
  const head = read('index.html').split('</head>')[0];
  assert(head.includes('window.FIRE_LAUNCH') && head.includes('dress(launch.colours)'));
});

// main.cjs itself under the stand-in Electron (shell-fixture.cjs), in a scratch home.
function splash(platform: string, saved: string | null, resourcesThere = true) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-splash-')));
  try {
    fs.mkdirSync(path.join(root, 'resources'));
    if (resourcesThere) fs.cpSync(folder, path.join(root, 'resources/fire-splash'), { recursive: true });
    const state = path.join(root, platform === 'win32' ? 'local' : 'share', 'Fire/state');
    fs.mkdirSync(state, { recursive: true });
    if (saved != null) fs.writeFileSync(path.join(state, 'fire_settings.json'), saved);
    const env = { PATH: process.env.PATH!, HOME: root, SHELL_FIXTURE: platform, SHELL_ROOT: root, LOCALAPPDATA: path.join(root, 'local'),
      XDG_DATA_HOME: path.join(root, 'share'), XDG_STATE_HOME: path.join(root, 'state'), XDG_CACHE_HOME: path.join(root, 'cache') };
    const out = execFileSync(process.execPath, [path.join(here, 'shell-fixture.cjs')], { encoding: 'utf8', env, timeout: 30000 });
    const seen = JSON.parse(out.trim().split('\n').at(-1)!);
    assert.equal(seen.windows.length, platform === 'linux' ? 1 : 2, 'the splash, then the page; on Linux a cover on the page\'s own window');
    return { window: seen.windows[0], page: seen.windows.at(-1), given: JSON.parse(decodeURIComponent(seen.windows[0].hash)) };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

for (const platform of ['win32', 'linux']) {
  test(`${platform}: the window opens in the saved theme, before the engine, with one print`, () => {
    const { window, page, given } = splash(platform, settings({ [THEME]: 'saint-elmo', [MODE]: 'dark' }));
    assert.deepEqual(given.colours, themes.themes['saint-elmo'].dark);
    assert.equal(window.backgroundColor, themes.themes['saint-elmo'].dark.background);
    const { background, text } = given.colours;
    assert.deepEqual(window.bar, platform === 'win32' ? { color: background, symbolColor: text, height: given.strip } : null,
      'on Windows the splash\'s own bar is its colours; on Linux the desktop draws it');
    const [x, y, width, height] = page.bounds, edge = platform === 'win32' ? 8 : 0;
    assert.deepEqual(window.bounds, [x + edge, y, width - 2 * edge, height - edge], 'the page\'s window shows up exactly where the splash was');
    assert.deepEqual(given.print, eight.find((p) => p.id === given.print.id));
    assert.deepEqual(splash(platform, null).given.colours, themes.themes[themes.default].light);
    assert.equal(splash(platform, null, false).given.print, null, 'a broken splash folder never stops the launch');
  });
}
