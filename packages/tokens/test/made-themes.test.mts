// A theme the user makes: read, built on its base, gated, nudged, compiled with the
// roster's own code. Nothing is refused; what moved and what was read differently is said.
import assert from 'node:assert/strict';
import test from 'node:test';

import { validateThemeFamily } from '../src/fire/theme-factory/compiler.ts';
import { CODE_ROLES, codeColours } from '../src/code-colours.ts';
import { themeCss } from '../src/css.ts';
import { CONTRAST_MINIMUM, glassContrast, RULE_MINIMUM, ruleContrast, THEMES, themeBlock } from '../src/layer.ts';
import { compileMadeTheme, madeThemeId, MATERIAL_ROLES, readColour } from '../src/made-themes.ts';
import { contrast, parsePaint, rgbOf } from '../src/paint.ts';

const COKE = {
  name: 'Coca-Cola',
  base: 'pitch',
  from: 'the Coca-Cola brand: its red, white and a little black',
  modes: {
    dark: { core: { background: '#1a0002', surfaceCard: '#2a0306', surfaceElevated: '#3a080c', accent: '#F40009', accentText: '#ff4d55',
      actionPrimary: '#F40009', actionPrimaryForeground: '#ffffff', accentForeground: '#ffffff', textPrimary: '#fff5f5', textSecondary: '#f0c8ca', textTertiary: '#c98e92' } },
    light: { core: { background: '#ffffff', surfaceCard: '#fff7f7', accent: '#F40009', accentText: '#F40009', actionPrimary: '#F40009',
      actionPrimaryForeground: '#fff', accentForeground: '#ffffff', textPrimary: '#1a0002', textSecondary: '#5c1a1e', textTertiary: '#8a4a4e' } },
  },
};

/** A block's declarations as name → value. */
function declared(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, `no ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return new Map(body.split(';').map((line) => line.trim()).filter(Boolean).map((line) => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()] as const;
  }));
}

test('a made theme with nothing changed draws exactly its base: the roster code, the roster values', () => {
  for (const base of THEMES) {
    const made = compileMadeTheme({ name: 'Same as base', base: base.id });
    assert.deepEqual(made.nudged, [], `${base.id} needed no nudge`);
    const roster = themeCss(themeBlock(base)).join('\n\n');
    for (const mode of ['light', 'dark']) {
      const want = declared(roster, `html[data-constellation-theme='${base.id}'][data-constellation-mode='${mode}']`);
      const got = declared(made.css, `html[data-constellation-theme='same-as-base'][data-constellation-mode='${mode}']`);
      for (const [name, value] of want) assert.equal(got.get(name), value, `${base.id}.${mode} ${name}`);
      // Plus the material layer, off: nothing more is drawn.
      assert.equal(got.get('--texture-layer'), 'none');
      assert.equal(got.get('--texture-grain'), '0');
      assert.equal(got.get('--material-edge-lit-opacity'), String(base.modes[mode as 'light'].material.materialEdgeLitOpacity));
    }
  }
});

test('a tour theme can name its pane working light in one mode and inherit the accent in the other', () => {
  const made = compileMadeTheme({ name: 'Lamp', modes: { dark: { expressive: { workingLight: '#abc' } } } });
  assert.deepEqual(made.notes, []);
  assert.equal(made.theme.modes.dark.expressive?.workingLight, '#aabbcc');
  const saved = compileMadeTheme(made.theme);
  const mode = (kind: string) => declared(saved.css, `html[data-constellation-theme='lamp'][data-constellation-mode='${kind}']`);
  assert.equal(mode('dark').get('--working-light'), '#aabbcc');
  assert.equal(mode('light').has('--working-light'), false);
});

test('Coca-Cola: every gate passes after the smallest nudges, and the brand stays itself', () => {
  const made = compileMadeTheme(COKE);
  assert.equal(made.theme.id, 'coca-cola');
  assert.deepEqual(validateThemeFamily(made.family), []);
  const weak = glassContrast([made.family]).filter((c) => c.ratio < CONTRAST_MINIMUM);
  assert.deepEqual(weak, []);
  assert.ok(made.nudged.length > 0, 'white on the brand red is 4.33:1, so something moved');
  // White words stay white: the red moved (a few lightness steps), as Brush Legacy's accent did.
  for (const mode of ['light', 'dark'] as const) {
    assert.equal(made.family.modes[mode].core.accentForeground, '#ffffff');
    const red = parsePaint(made.family.modes[mode].core.accent).rgb;
    assert.ok(red[0] >= 0xd0 && red[1] < 0x10, `${mode} accent is still a strong red: ${made.family.modes[mode].core.accent}`);
  }
  // The saved theme says what the window draws (the nudged red), and keeps its provenance.
  assert.equal(made.theme.modes.light.core?.accent, made.family.modes.light.core.accent);
  assert.equal(made.theme.from, COKE.from);
  assert.equal(made.entry.made, true);
  assert.equal(made.entry.name, 'Coca-Cola');
  assert.match(made.entry.description, /Coca-Cola brand/);
});

test("the faint rule over the composer reads: a border-subtle lost in the card moves by the smallest step, the card stays", () => {
  // Rose Pine dark as the user made it: its rule was 1.01:1 on the card, so the line over the composer was gone.
  const made = compileMadeTheme({ name: 'Rose Pine', base: 'pitch',
    modes: { dark: { core: { background: '#191724', surfaceCard: '#1f1d2e', borderSubtle: '#21202e' } } } });
  const rule = ruleContrast([made.family]).find((c) => c.mode === 'dark')!;
  assert.ok(rule.ratio >= RULE_MINIMUM, `the rule is ${rule.ratio.toFixed(3)}:1`);
  assert.equal(made.family.modes.dark.core.surfaceCard, '#1f1d2e', 'the card does not move');
  assert.ok(made.nudged.some((line) => line.startsWith('dark borderSubtle #21202e')), made.nudged.join('\n'));
  // Every roster theme already reads, so none of them moves.
  assert.deepEqual(ruleContrast().filter((c) => c.ratio < RULE_MINIMUM), []);
});

test('never a refusal: what can not be read is said, and the base stays', () => {
  for (const input of [null, 'red', 42, [], {}]) {
    const made = compileMadeTheme(input);
    assert.ok(made.css.includes('[data-constellation-theme='), `compiled ${JSON.stringify(input)}`);
    assert.equal(made.theme.name, 'My theme');
  }
  const made = compileMadeTheme({
    name: 'Odd', base: 'nonesuch',
    modes: { dark: { core: { accent: 'chartreuse', background: '#123', notARole: '#fff' }, typography: { fontSans: 'Spencerian' } } },
  });
  assert.equal(made.theme.base, 'pitch');
  assert.equal(made.family.modes.dark.core.background, '#112233');
  assert.equal(made.family.modes.dark.core.accent, THEMES[0]!.modes.dark.core.accent);
  const said = made.notes.join(' | ');
  assert.match(said, /no roster theme “nonesuch”/);
  assert.match(said, /chartreuse/);
  assert.match(said, /notARole is not a role/);
  assert.match(said, /typography is not something a theme can set yet/);
});

test('ids: from the name, never a roster id', () => {
  assert.equal(madeThemeId('Coca-Cola'), 'coca-cola');
  assert.equal(madeThemeId('Pitch'), 'pitch-mine');
  assert.equal(madeThemeId('Café Crème  Metal!'), 'cafe-creme-metal');
  assert.equal(madeThemeId('***'), 'my-theme');
  assert.equal(compileMadeTheme({ name: 'Saint Elmo', base: 'saint-elmo' }).theme.id, 'saint-elmo-mine');
});

test('material: off by default; on when a texture is set, held to what reads well', () => {
  const metallic = compileMadeTheme({
    ...COKE, name: 'Coca-Cola metal',
    material: { textureBrushed: 0.12, textureSheen: 0.1, textureGrain: 2, materialEdgeLitOpacity: 0.3, glitter: 1 },
  });
  const dark = declared(metallic.css, "html[data-constellation-theme='coca-cola-metal'][data-constellation-mode='dark']");
  assert.equal(dark.get('--texture-layer'), 'block');
  assert.equal(dark.get('--texture-brushed'), '0.12');
  assert.equal(dark.get('--texture-grain'), String(MATERIAL_ROLES.textureGrain.most));
  assert.equal(dark.get('--material-edge-lit-opacity'), '0.3');
  assert.ok(dark.get('--texture-light-rgb'), 'the sheen has its light');
  const said = metallic.notes.join(' | ');
  assert.match(said, /textureGrain 2 is past what reads well/);
  assert.match(said, /glitter is not a material role/);
});

test('a sheen that would wash the words out is turned down, and said', () => {
  const made = compileMadeTheme({
    name: 'Foggy', base: 'pitch',
    modes: { light: { core: { textSecondary: '#6a6a6a' }, material: { textureSheen: 0.25 } } },
  });
  const sheen = made.theme.modes.light.material?.textureSheen ?? 0;
  assert.ok(sheen < 0.25, `sheen turned down: ${sheen}`);
  assert.ok(made.nudged.some((line) => line.startsWith('light sheen 0.25 →')), made.nudged.join(' | '));
});

test('colours an agent may write', () => {
  assert.equal(readColour('#F40009'), '#f40009');
  assert.equal(readColour('#fff'), '#ffffff');
  assert.equal(readColour('#ff000080'), 'rgb(255 0 0 / 0.502)');
  assert.equal(readColour('rgb(255, 0, 9)'), '#ff0009');
  assert.equal(readColour('rgba(255,0,0,0.5)'), 'rgb(255 0 0 / 0.5)');
  assert.equal(readColour('hsl(0 100% 50%)'), '#ff0000');
  assert.equal(readColour('hsl(210deg, 50%, 40%)'), '#336699');
  assert.equal(readColour('red'), null);
  assert.equal(readColour('url(x)'), null);
});

test('a name can not break out of its CSS', () => {
  const made = compileMadeTheme({ name: 'x */ } body { display: none } /*', base: 'pitch' });
  assert.ok(!made.css.includes('*/ }'), 'the name stays inside its comment');
  assert.equal(made.css.split('{').length, made.css.split('}').length);
  assert.match(made.theme.id, /^[a-z0-9-]+$/);
});

// Gruvbox's own values (morhetz/gruvbox, gruvbox.vim): a known palette whose comments are quiet on purpose.
const GRUVBOX = {
  name: 'Gruvbox', base: 'pitch',
  modes: {
    dark: { core: { background: '#282828', textPrimary: '#ebdbb2' }, expressive: { codeText: '#ebdbb2', codeComment: '#928374',
      codeKeyword: '#fb4934', codeString: '#b8bb26', codeNumber: '#d3869b', codeFunction: '#b8bb26', codeType: '#fabd2f', codeProperty: '#83a598' } },
    light: { core: { background: '#fbf1c7', textPrimary: '#3c3836' }, expressive: { codeText: '#3c3836', codeComment: '#928374',
      codeKeyword: '#9d0006', codeString: '#79740e', codeNumber: '#8f3f71', codeFunction: '#79740e', codeType: '#b57614', codeProperty: '#076678' } },
  },
} as const;

test("a theme's own code colours are drawn and saved exactly; the faint ones are reported", () => {
  const made = compileMadeTheme(GRUVBOX);
  const again = compileMadeTheme(JSON.parse(JSON.stringify(made.theme)));
  for (const mode of ['light', 'dark'] as const) {
    const want = GRUVBOX.modes[mode].expressive;
    for (const role of CODE_ROLES) {
      assert.equal(made.theme.modes[mode].expressive?.[role], want[role], `${mode} ${role} is saved`);
      assert.equal(codeColours(again.family.modes[mode])[role], want[role], `${mode} ${role} is drawn`);
    }
    assert.ok(made.notes.some((note) => note.startsWith(`${mode}.expressive.codeComment #928374 is `)), made.notes.join(' | '));
  }
  const dark = declared(again.css, "html[data-constellation-theme='gruvbox'][data-constellation-mode='dark']");
  assert.equal(dark.get('--code-keyword'), '#fb4934');
  assert.ok(!made.nudged.some((line) => line.includes('code')), made.nudged.join(' | '));
});

test('a theme that says nothing about code gets readable code colours from its own, and its file gains none', () => {
  const quiet = compileMadeTheme(COKE);
  for (const mode of ['light', 'dark'] as const) assert.ok(!Object.keys(quiet.theme.modes[mode].expressive ?? {}).some((role) => role.startsWith('codeT')));
  for (const family of [...THEMES, quiet.family]) {
    for (const mode of ['light', 'dark'] as const) {
      const { core } = family.modes[mode];
      const colours = codeColours(family.modes[mode]);
      assert.equal(colours.codeText, core.textPrimary);
      for (const role of CODE_ROLES) {
        assert.ok(contrast(rgbOf(colours[role]), rgbOf(core.background)) >= CONTRAST_MINIMUM, `${family.id} ${mode} ${role} ${colours[role]}`);
      }
    }
  }
});

test('a code colour that is not a colour is left out and said; one mode may set a role alone', () => {
  const made = compileMadeTheme({ name: 'Odd code', modes: { dark: { expressive: { codeKeyword: 'reddish', codeString: '#0f0', codeBanana: '#fff' } } } });
  assert.deepEqual(made.theme.modes.dark.expressive, { codeString: '#00ff00' });
  assert.deepEqual(made.nudged, []);
  const said = made.notes.join(' | ');
  assert.match(said, /dark\.expressive\.codeKeyword “reddish” is not a colour/);
  assert.match(said, /codeBanana is not a role/);
});

test('terminal colours: kept as written when a theme sets them, and not emitted when it sets none', () => {
  const made = compileMadeTheme({ name: 'Shell', modes: { dark: { expressive: {
    terminalBackground: '#282828', terminalForeground: '#504945', terminalBrightBlue: '#83a598', terminalRed: 'reddish', terminalPink: '#f0f' } } } });
  const again = compileMadeTheme(JSON.parse(JSON.stringify(made.theme)));
  assert.deepEqual(again.theme.modes.dark.expressive, { terminalBackground: '#282828', terminalForeground: '#504945', terminalBrightBlue: '#83a598' });
  const block = (mode: string) => declared(again.css, `html[data-constellation-theme='shell'][data-constellation-mode='${mode}']`);
  assert.equal(block('dark').get('--terminal-bright-blue'), '#83a598');
  assert.equal(block('light').has('--terminal-bright-blue'), false);
  const said = made.notes.join(' | ');
  assert.match(said, /terminalRed “reddish” is not a colour/);
  assert.match(said, /terminalPink is not a role/);
  assert.match(said, /dark\.expressive\.terminalForeground #504945 is 1\.\d+:1 on the terminal's background/);
  assert.ok(!compileMadeTheme(COKE).css.includes('--terminal-'));
});

test('the theme picker: a group of its own, held to a heading’s length, and a tiny window whose parts stand apart', () => {
  assert.equal(compileMadeTheme({ name: 'Sea', group: `  ${'Harbour '.repeat(9)}` }).entry.group?.length, 40);
  assert.equal(compileMadeTheme({ name: 'Sea', group: 7 }).entry.group, undefined);
  const flat = compileMadeTheme({ name: 'Flat', modes: { light: { core: { background: '#ffffff', surfaceElevated: '#FFFFFF', surfaceCard: '#eef2fa' } } } });
  assert.match(flat.css, /--miniature-side: #eef2fa/, 'a sidebar the background’s own colour gives way to the card');
  assert.match(flat.css, /--miniature-field: #eef2fa/);
});
