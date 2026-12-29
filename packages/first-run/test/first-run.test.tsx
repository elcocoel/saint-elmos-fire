// fire tests (the four pages, the chooser, the
// panel's keys and edges): the first run wired in. The engine names the Mac and the
// sets (GET /api/first-run); the page reads them, starts the set's downloads at once through the downloads seam, sets
// Voice settings' box, keeps the theme, connects the ticked apps through the one-click route, and hands over to the
// first connected app's own new chat. A fake engine answers here; the first-run e2e drives the real one.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import acp from '../../../engine/connections/acp/agents.json' with { type: 'json' };
import updates from '../../saint-elmo-contract/world/homes/update-sources.json' with { type: 'json' };

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

import { testAppSteps } from '../../orca-client/test/app-steps.fixture';
import { fakeViewFeed } from '../../ui/test/view-feed.fixture';

const store = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
scope.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
scope.window = globalThis;
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
scope.cancelAnimationFrame ??= (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
// The window's listeners, kept so a test can press keys (the first run's arrows, Return and Escape).
const listeners = new Map<string, Set<(event: unknown) => void>>();
scope.addEventListener = (type: string, fn: (event: unknown) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); };
scope.removeEventListener = (type: string, fn: (event: unknown) => void) => { listeners.get(type)?.delete(fn); };
const press = (key: string, target: Record<string, unknown> = { tagName: 'DIV' }) => {
  let prevented = false;
  const event = { key, target, defaultPrevented: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false,
    preventDefault() { prevented = true; }, stopPropagation() {} };
  for (const fn of [...(listeners.get('keydown') ?? [])]) fn(event);
  return prevented;
};
scope.MutationObserver ??= class { observe() {} disconnect() {} };
const attrs = new Map<string, string>();
scope.document = {
  documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v), getAttribute: (k: string) => attrs.get(k) ?? null },
  body: {}, getElementById: () => null, querySelector: () => null, visibilityState: 'visible', addEventListener() {}, removeEventListener() {},
};
scope.location = { search: '', href: 'http://127.0.0.1/', pathname: '/', hash: '' };
const viewFeed = fakeViewFeed(scope);
const CATALOG = ['nemotron_pvad_candidate', 'chatterbox_parakeet_pvad', 'chatterbox_whisper_pvad', 'parakeet_unified_pvad', 'kokoro_parakeet_pvad']
  .map((id) => ({ id, label: id, description: '', components: [] }));
// The voice preferences' catalog read (its stored box is kept only if the engine serves it).
scope.fetch = async (url: string) => ({ ok: url === '/api/speech-pipelines', status: url === '/api/speech-pipelines' ? 200 : 404, json: async () => ({ pipelines: CATALOG }) });
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true });

const { setProgress, inFlight, NOT_HERE, startDownload } = await import('../src/downloads.ts');
const { RequestError } = await import('@elmo/orca-client/request-error');
const { appFailure, appInstalls, appRows, agentApp, FirstRun, keyMove } = await import('../src/FirstRun.tsx');
const { pillWords } = await import('../src/DownloadsList.tsx');
const { AppsFrame, SettleFrame, COPY, setName, gb, agentState } = await import('../src/frames.tsx');
const { SETUP_LINE } = await import('../src/setup-line.ts');
const { APP_STEPS, actionLabel } = await import('@elmo/orca-client/homes');
const { PlainSetup, PLAIN_COPY, plainRow } = await import('../src/PlainSetup.tsx');
const { edgeAt, FirstRunPanel, FirstRunOverlay } = await import('../src/FirstRunPanel.tsx');
const { chooserQuery, selectLanguages, listed } = await import('../src/chooser.ts');
const { openSetup } = await import('../src/setup-store.ts');
const { clipFor } = await import('../src/welcome-clips.ts');
const { fetchFirstRun } = await import('../src/voice-set.ts');
const { closeSetup, setupOpen } = await import('../src/setup-store.ts');
const { RunSetupCard, RUN_SETUP_COPY } = await import('../src/RunSetupInVoiceSettings.tsx');
const { VoicePreferencesProvider } = await import('@/lib/voice/voice-preferences');
type VoiceSet = import('../src/voice-set.ts').VoiceSet;
type FirstRunPlan = import('../src/voice-set.ts').FirstRunPlan;
type Home = import('@elmo/orca-client/homes').Home;
type AppDownload = import('@elmo/orca-client/homes').AppDownload;
type ChooserAnswer = import('../src/chooser.ts').ChooserAnswer;
type ChooserOption = import('../src/chooser.ts').ChooserOption;
type AppRow = import('../src/frames.tsx').AppRow;

// ── a fake chooser: English and Swedish, today's four boxes (the engine's rule is tested in test_box_catalog.py) ──
const LANGS = [{ id: 'EN', code: 'en', name: 'English', english: 'English', mac: true }, { id: 'SV', code: 'sv', name: 'Svenska', english: 'Swedish', mac: false }];
const BOXES: [string, string, string, number, string[]][] = [
  ['parakeet', 'ears', 'Parakeet (newest)', 2.5, ['EN']], ['whisper', 'ears', 'Whisper', 1.3, ['EN', 'SV']],
  ['chatterbox', 'voice', 'Chatterbox', 3.2, ['EN', 'SV']], ['kokoro', 'voice', 'Kokoro', 0.35, ['EN']],
];
const LEVELS = [['conservative', 'Small', 4], ['medium', 'Medium', 8], ['big', 'Large', 12], ['unlimited', 'All', 16]] as const;
/** The chats' language the fake engine keeps: the system's (English) until the user chooses one (its own control). */
function fakeChooser(url: string, installed: readonly string[] = []): ChooserAnswer {
  const q = new URL(url, 'http://x').searchParams;
  const list = (key: string, fallback: string[]) => (q.has(key) ? q.get(key)!.split(',').filter(Boolean) : fallback);
  const need = list('need', ['EN']);
  const nice = list('nice', []);
  const level = q.get('level') ?? 'medium';
  const mode = (q.get('mode') ?? 'optimize') as ChooserAnswer['mode'];
  const first = need[0] ?? nice[0];
  const optimized = need.includes('SV') ? ['whisper', 'chatterbox'] : level === 'conservative' ? ['parakeet', 'kokoro'] : ['parakeet', 'chatterbox'];
  const base = mode === 'mine' ? list('picked', [...installed]) : mode === 'all' ? BOXES.map((b) => b[0]) : optimized;
  const picked = [...new Set(base)];
  const chosen = [...need, ...nice];
  const best = (lang: string, kind: string) => BOXES.find((b) => b[1] === kind && picked.includes(b[0]) && b[4].includes(lang))?.[0] ?? null;
  const used = [...new Set(chosen.flatMap((l) => [best(l, 'ears'), best(l, 'voice')]).filter((x): x is string => !!x))];
  const options: ChooserOption[] = BOXES.map(([id, kind, label, size, covers]) => ({
    id, kind, label, built: true, coming: false, installed: installed.includes(id), picked: picked.includes(id), used: used.includes(id), rank: 1,
    covers: covers.filter((c) => chosen.includes(c)), grades: {}, download: gb(size), downloadGb: size, memory: '1 GB', memoryGb: 1,
    speed: kind === 'ears' ? '49 ms a turn' : 'starts in 0.1 s', clones: id === 'chatterbox', voices: id === 'chatterbox' ? 'Clones voices' : '36 voices',
    licence: 'MIT', licenceLine: null, line: '', fits: true, fitLine: null,
  }));
  const ears = used.filter((id) => BOXES.find((b) => b[0] === id)![1] === 'ears');
  const voices = used.filter((id) => BOXES.find((b) => b[0] === id)![1] === 'voice');
  const downloads = picked.filter((id) => !installed.includes(id));
  return {
    mac: { chip: 'Apple M4', memoryGb: 16, languages: ['en-US'] }, budget: `${LEVELS.find((l) => l[0] === level)![2]} GB`,
    budgetGb: LEVELS.find((l) => l[0] === level)![2], level, levels: LEVELS.map(([id, label, n]) => ({ id, label, budget: `${n} GB`, budgetGb: n })),
    need, nice, mode, languages: LANGS.map((row) => ({ ...row, want: need.includes(row.id) ? 'need' : nice.includes(row.id) ? 'nice' : null,
      ears: chosen.includes(row.id) ? best(row.id, 'ears') : null, voice: chosen.includes(row.id) ? best(row.id, 'voice') : null })),
    optimized, picked, options,
    choice: { ears, voices, pipeline: ears[0] && voices[0] ? `${voices[0]}_${ears[0]}_pvad` : null, language: 'en', languageChosen: false,
      download: downloads.length ? gb(downloads.reduce((n, id) => n + BOXES.find((b) => b[0] === id)![3], 0)) : null,
      downloadGb: 0, downloads, peak: '7.5 GB', peakGb: 7.5, fits: true, missing: [] },
  } as ChooserAnswer;
}

const box = (id: string, kind: string, label: string, sizeGb: number, installed = false) => ({ id, kind, label, sizeGb, installed });
const makeSet = (ears: string, voice: string, boxes: VoiceSet['boxes'], pipeline: string, current = false): VoiceSet => {
  const missing = boxes.filter((b) => !b.installed).reduce((n, b) => n + b.sizeGb, 0);
  return { ears, voice, name: `${boxes[0]!.label.split(' (')[0]} + ${boxes[1]!.label}`, pipeline, boxes, sizeGb: 4.8, size: '4.8 GB',
    download: missing ? `${missing.toFixed(1)} GB` : null, downloadGb: missing, installed: !missing, current };
};
const ENGLISH = makeSet('parakeet', 'chatterbox', [box('parakeet', 'ears', 'Parakeet (newest)', 1.7), box('chatterbox', 'voice', 'Chatterbox', 3.1)], 'chatterbox_parakeet_pvad');
const SWEDISH = makeSet('whisper', 'chatterbox', [box('whisper', 'ears', 'Whisper', 1.6), box('chatterbox', 'voice', 'Chatterbox', 3.1)], 'chatterbox_whisper_pvad');
const PLAN: FirstRunPlan = {
  fresh: true, mac: { chip: 'Apple M4', memoryGb: 16, languages: ['en-US'] }, home: '/Users/friend', pipeline: null, language: 'EN',
  speechLanguage: 'en',
  languages: [
    { group: 'EN', name: 'English', code: 'en', english: 'English', set: ENGLISH },
    { group: 'SV', name: 'Svenska', code: 'sv', english: 'Swedish', set: SWEDISH },
  ],
};

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join(''))
    .join(' ').replace(/\s+/g, ' ').trim();
}
const primaryOf = (root: TestRenderer.ReactTestInstance) => root.find((n) => n.type === 'button' && n.props.className?.split(' ').includes('fr-button--primary'));
const settle = async (ms = 30) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

// ── the downloads, as one line ──────────────────────────────────────────────

test('a set already installed downloads nothing and says so', () => {
  const installed = makeSet('whisper', 'chatterbox', [box('whisper', 'ears', 'Whisper', 1.6, true), box('chatterbox', 'voice', 'Chatterbox', 3.1, true)], 'x', true);
  assert.deepEqual(setProgress(installed, []), { state: 'installed', percent: 100, words: 'Installed' });
});

test('the set’s progress counts every missing box, in bytes, and names the step', () => {
  const half = setProgress(ENGLISH, [
    { id: 'parakeet', state: 'downloading', bytesDone: 1.7e9, bytesTotal: 1.7e9 },
    { id: 'chatterbox', state: 'downloading', bytesDone: 0.7e9, bytesTotal: 3.1e9 },
  ]);
  assert.deepEqual(half, { state: 'working', percent: 50, words: '50%' });
  assert.equal(setProgress(ENGLISH, []).words, 'Waiting');
  assert.equal(setProgress(ENGLISH, [{ id: 'parakeet', state: 'ready', bytesDone: 1, bytesTotal: 1 }, { id: 'chatterbox', state: 'verifying', bytesDone: 3, bytesTotal: 3 }]).words, 'Checking');
  assert.equal(setProgress(ENGLISH, [{ id: 'parakeet', state: 'ready', bytesDone: 1, bytesTotal: 1 }, { id: 'chatterbox', state: 'setting-up', bytesDone: 3, bytesTotal: 3 }]).words, 'Setting up');
  assert.deepEqual(setProgress(ENGLISH, [{ id: 'parakeet', state: 'ready', bytesDone: 1, bytesTotal: 1 }, { id: 'chatterbox', state: 'ready', bytesDone: 3, bytesTotal: 3 }]),
    { state: 'ready', percent: 100, words: 'Ready' });
});

test('a failed download says what the engine said, where it happened', () => {
  const failed = setProgress(ENGLISH, [{ id: 'chatterbox', state: 'failed', bytesDone: 0, bytesTotal: 0, error: 'The disk is full.' }]);
  assert.deepEqual(failed, { state: 'failed', percent: 0, words: 'The disk is full.', error: 'The disk is full.' });
  assert.equal(setProgress(ENGLISH, [], { parakeet: NOT_HERE }).words, NOT_HERE);
  assert.equal(inFlight([{ id: 'parakeet', state: 'ready', bytesDone: 1, bytesTotal: 1 }], ['parakeet', 'chatterbox']), true);
  assert.equal(inFlight([{ id: 'parakeet', state: 'failed', bytesDone: 0, bytesTotal: 0 }], ['parakeet']), false);
});

test('an engine without the downloads runner yet answers in words', async () => {
  const fetcher = async () => ({ ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) }) as unknown as Response;
  await assert.rejects(startDownload('parakeet', fetcher), new RegExp(NOT_HERE.replace(/[.']/g, '.')));
  const unknown = async () => ({ ok: false, status: 404, json: async () => ({ error: "there is no voice box 'x'" }) }) as unknown as Response;
  await assert.rejects(startDownload('x', unknown), /there is no voice box 'x'/, 'the runner’s own words win');
});

test('the plan is asked with the box chosen now and, for the preview, another Mac’s memory', async () => {
  const asked: string[] = [];
  const fetcher = async (url: string) => { asked.push(url); return { ok: true, status: 200, json: async () => PLAN } as unknown as Response; };
  await fetchFirstRun({ pipeline: 'chatterbox_parakeet_pvad', memoryGb: 8 }, fetcher);
  await fetchFirstRun({}, fetcher);
  assert.deepEqual(asked, ['/api/first-run?pipeline=chatterbox_parakeet_pvad&memoryGb=8', '/api/first-run']);
});

// ── the apps and the agent ──────────────────────────────────────────────────

const home = (id: string, state: string, extra: Partial<Home> = {}): Home => ({ id, name: id === 'claude-code' ? 'Claude Code' : id[0]!.toUpperCase() + id.slice(1), agent: id, state, ...extra });

test('the apps: on this Mac and not connected are offered; connected say so; others say where they stand', () => {
  const homes = [home('orca', 'not connected', { reason: "Orca is closed. Open it" }), home('codex', 'available'),
    home('claude-code', 'connected'), home('hermes', 'starting')];
  const rows = appRows(homes, new Set(), {});
  assert.deepEqual(rows.map((r) => [r.id, r.offered, r.connected, r.words ?? null]), [
    ['orca', false, false, "Orca is closed. Open it"],
    ['codex', true, false, null],
    ['claude-code', false, true, null],
    ['hermes', false, false, 'connecting'],
  ]);
  const asked = appRows(homes, new Set(['codex']), {});
  assert.equal(asked[1]!.words, 'Connecting');
  assert.equal(asked[1]!.offered, false);
  assert.equal(appRows(homes, new Set(['codex']), { codex: "Codex isn't on this Mac." })[1]!.error, "Codex isn't on this Mac.");
  assert.equal(agentApp(rows, new Set())!.id, 'claude-code');
  assert.equal(agentApp(appRows([home('codex', 'available')], new Set(['codex']), {}), new Set(['codex']))!.id, 'codex');
  // A found built-in app (the engine's "connect": the "+" card's one click) is no step here: offered, ticked, connected.
  const found = appRows([home('codex', 'available', { action: 'connect' })], new Set(), {})[0]!;
  assert.deepEqual([found.offered, found.action, found.words], [true, undefined, undefined]);
  const joining = appRows([home('codex', 'available', { action: 'connect' })], new Set(['codex']), {})[0]!;
  assert.deepEqual([joining.offered, joining.words], [false, 'Connecting']);
  assert.equal(agentApp([joining], new Set(['codex']))!.id, 'codex');
  assert.equal(agentApp(appRows([home('codex', 'available')], new Set(), {}), new Set()), null);
});

// ── the chooser's pieces ────────────────────────────────────────────────────

test('a language toggles on and off, including an old optional pick', () => {
  assert.deepEqual(selectLanguages(['EN'], [], ['SV'], true), { need: ['EN', 'SV'], nice: [] });
  assert.deepEqual(selectLanguages(['EN', 'SV'], [], ['EN'], false), { need: ['SV'], nice: [] });
  assert.deepEqual(selectLanguages(['SV'], ['EN'], ['EN'], false), { need: ['SV'], nice: [] });
  assert.deepEqual(selectLanguages(['EN'], ['FR'], ['FR', 'DA', 'SV', 'DA', 'EN'], true), { need: ['EN', 'DA', 'SV'], nice: ['FR'] });
  assert.deepEqual(selectLanguages(['EN', 'DA', 'SV'], ['FR'], ['SV', 'FR'], false), { need: ['EN', 'DA'], nice: [] });
  assert.equal(listed(['English', 'Svenska', 'Dansk']), 'English, Svenska and Dansk');
});

test('the chooser is asked with the languages, the level, the mode and, mixing, the ticks', () => {
  assert.equal(chooserQuery({}), '');
  assert.equal(chooserQuery({ need: ['EN', 'SV'], nice: [], level: 'big', mode: 'optimize', picked: ['x'] }),
    '?need=EN%2CSV&nice=&level=big&mode=optimize');
  assert.equal(chooserQuery({ need: ['EN'], mode: 'mine', picked: ['unified', 'kitten'], pipeline: 'p', memoryGb: 8 }),
    '?need=EN&mode=mine&picked=unified%2Ckitten&pipeline=p&memoryGb=8');
  assert.equal(chooserQuery({ mode: 'mine', picked: [] }), '?mode=mine&picked=');
});

test('the keys: arrows move, Return moves on unless a button would press, Escape closes, typing is the field’s', () => {
  assert.equal(keyMove('ArrowRight', { tagName: 'DIV' }), 'next');
  assert.equal(keyMove('ArrowLeft', { tagName: 'BODY' }), 'back');
  assert.equal(keyMove('Escape', { tagName: 'TEXTAREA' }), 'close');
  assert.equal(keyMove('ArrowRight', { tagName: 'TEXTAREA' }), null);
  assert.equal(keyMove('Enter', { tagName: 'DIV' }), 'next');
  assert.equal(keyMove('Enter', { tagName: 'INPUT', type: 'checkbox' }), 'next');
  assert.equal(keyMove('Enter', { tagName: 'BUTTON', getAttribute: () => null }), null, 'a button presses');
  const chosen = { tagName: 'BUTTON', getAttribute: (k: string) => (k === 'role' ? 'radio' : 'true') };
  assert.equal(keyMove('Enter', chosen), 'next', 'a choice already made: Return moves on');
  assert.equal(keyMove('a', { tagName: 'DIV' }), null);
});

test('the panel’s edges, like a story: the outer tenth (at least 48 px), never on a control', () => {
  assert.equal(edgeAt(790, 800, false), 'next');
  assert.equal(edgeAt(10, 800, false), 'back');
  assert.equal(edgeAt(400, 800, false), null);
  assert.equal(edgeAt(790, 800, true), null, 'a control keeps its own click');
  assert.equal(edgeAt(40, 300, false), 'back', 'a narrow panel still has 48 px');
  let moved = '';
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<FirstRunPanel title="t" step={1} steps={4} actions={null} onEdge={{ back: () => { moved = 'back'; }, next: () => { moved = 'next'; } }} />);
  });
  const panel = renderer.root.find((n) => n.props.className === 'fr-panel');
  const at = (clientX: number, control = false) => ({ clientX, detail: 0, currentTarget: { getBoundingClientRect: () => ({ left: 100, width: 800 }) },
    target: { closest: () => (control ? {} : null) } });
  act(() => panel.props.onClick(at(890)));
  assert.equal(moved, 'next');
  act(() => panel.props.onClick(at(110)));
  assert.equal(moved, 'back');
  moved = '';
  act(() => panel.props.onClick(at(890, true)));
  assert.equal(moved, '', 'on a control: nothing moves');
  act(() => panel.props.onMouseMove(at(890)));
  assert.equal(renderer.root.find((n) => n.props.className === 'fr-panel').props['data-edge'], 'next', 'the quiet cue shows where a click goes');
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fr-edge').length, 2);
});

test('a click outside the panel closes it, one inside doesn’t', () => {
  let closed = 0;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<FirstRunOverlay onOutside={() => { closed += 1; }}><span /></FirstRunOverlay>); });
  const overlay = renderer.root.find((n) => n.props.className === 'fr-overlay');
  const self = {};
  overlay.props.onClick({ target: self, currentTarget: self });
  overlay.props.onClick({ target: {}, currentTarget: self });
  assert.equal(closed, 1);
});

// ── the pages, drawn ────────────────────────────────────────────────────────

const nav = { step: 0, steps: 4, onNext: () => {}, onLater: () => {} };

test('page 1 settles everything: the line, the machine, the languages, how much to use, and the set downloading', () => {
  const answer = fakeChooser('/api/first-run/chooser?need=EN&nice=SV&level=medium');
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<SettleFrame mac={answer.mac} answer={answer} onSelect={() => {}} onPreset={() => {}} onToggle={() => {}}
      progress={{ state: 'working', percent: 42, words: '42%' }} nav={nav} />);
  });
  const all = texts(renderer.root);
  assert.match(all, /Welcome to Fire/);
  assert.match(all, /Apple M4 16 GB memory/);
  assert.match(all, /Your machine/);
  assert.match(all, /Your languages/);
  assert.equal(renderer.root.findAll((n) => n.props['data-change'] === 'languages').length, 0);
  assert.equal(renderer.root.find((n) => n.props['data-language'] === 'EN').props['data-want'], 'need');
  assert.equal(renderer.root.find((n) => n.props['data-language'] === 'SV').props['data-want'], 'nice');
  assert.ok(all.indexOf('Your languages') < all.indexOf('Your machine'));
  assert.match(all, /Estimated peak 7\.5 GB/);
  assert.match(all, /5\.7 GB/);
  assert.match(all, /Hears English/);
  assert.match(all, /Speaks English and Svenska/);
  assert.doesNotMatch(all, /\bMac\b/);
  assert.equal(renderer.root.findAll((n) => n.props['data-level']).length, 0);
  const segment = (name: string) => renderer.root.findAllByProps({ 'data-ram-segment': name })[0];
  assert.equal(segment('peak').props.style.width, '46.875%');
  assert.equal(segment('spare').props.style.width, '3.125%');
  assert.equal(segment('over'), undefined);
  assert.equal(setName(answer), 'Parakeet (newest) + Chatterbox');
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fr-scene').length, 0);
  act(() => renderer.update(<SettleFrame mac={answer.mac} answer={{ ...answer, budgetGb: 5, choice: { ...answer.choice, fits: false } }}
    onSelect={() => {}} onPreset={() => {}} onToggle={() => {}} progress={null} nav={nav} />));
  assert.equal(segment('peak').props.style.width, '31.25%');
  assert.equal(segment('over').props.style.width, '15.625%');
  assert.equal(segment('spare'), undefined);
  assert.match(texts(renderer.root), /2\.5 GB over/);
  assert.doesNotMatch(texts(renderer.root), /\bMac\b/);
  act(() => renderer.unmount());
});

test('page 1 keeps all options and the allowance visible for installed, partial and setup-only models', () => {
  const base = fakeChooser('/api/first-run/chooser?need=EN&mode=mine&picked=parakeet,kokoro', ['parakeet', 'chatterbox']);
  const answer: ChooserAnswer = { ...base, options: base.options.map((o) => o.id === 'kokoro'
    ? { ...o, cached: true, remainingBytes: 43e6 } : o.id === 'whisper' ? { ...o, remainingBytes: 0 } : o),
    installation: { ids: ['kokoro'], bytes: 43e6, runtimes: [], rows: [{ id: 'kokoro', label: 'Kokoro', bytes: 43e6 }],
      localRows: [{ id: 'parakeet', label: 'Parakeet', bytes: 2.5e9 }, { id: 'runtime:core', label: 'Core Python environment', bytes: 1e9 }] } };
  const toggled: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<SettleFrame mac={answer.mac} answer={answer}
    onSelect={() => {}} onPreset={() => {}} onToggle={(id) => toggled.push(id)} nav={nav} />); });
  try {
    const root = renderer.root;
    assert.equal(root.findAll((n) => n.type === 'details').length, 0);
    const options = root.findAll((n) => typeof n.type === 'string' && n.props['data-model-option']);
    assert.equal(options.length, BOXES.length);
    const option = (id: string) => options.find((n) => n.props['data-model-option'] === id)!;
    assert.match(texts(option('kokoro')), /Partly on disk · 43 MB to get/);
    assert.match(texts(option('whisper')), /Files on disk · Setup needed/);
    // An installed box is ticked and can't be unticked; its Remove uninstalls it.
    const oldVoice = option('chatterbox').findByType('input');
    assert.equal(oldVoice.props.checked, true);
    assert.equal(oldVoice.props.disabled, true);
    const newVoice = option('kokoro').findByType('input');
    assert.equal(newVoice.props.disabled, false);
    act(() => newVoice.props.onChange());
    assert.deepEqual(toggled, ['kokoro']);
    const receipt = () => texts(renderer.root.findByProps({ 'aria-label': 'Installation summary' }));
    assert.match(receipt(), /Total to download 43 MB.*Kokoro 43 MB.*Already on this machine 3\.5 GB.*Parakeet 2\.5 GB/);
    assert.equal(root.findByProps({ id: 'fr-ram' }).props.value, 8);
    assert.match(texts(root.findByProps({ id: 'fr-peak' })), /of 8 GB allowed/);
    act(() => renderer.update(<SettleFrame mac={answer.mac} answer={{ ...answer, installation: { ...answer.installation!, ids: [], rows: [], bytes: 0 } }}
      onSelect={() => {}} onPreset={() => {}} onToggle={() => {}} nav={nav} />));
    assert.match(receipt(), /Total to download No new downloads.*Already on this machine 3\.5 GB/);
  } finally { act(() => renderer.unmount()); }
});

test('page 1: four cumulative presets, the engine\'s lines, and Portugal kept on a Brazilian voice where VoxCPM2 isn\'t in the pick', () => {
  // Small · Medium · Large · All keep the selected languages. Português (Portugal) without VoxCPM2 stays chosen,
  // speaks with a Brazilian voice, and
  // one line says what its own accent needs.
  const PORTUGAL = 'Português (Portugal) speaks with a Brazilian voice. Its own accent needs Medium: 6.6 GB RAM, 2.3 GB download.';
  const base = fakeChooser('/api/first-run/chooser?need=EN&mode=standard');
  const answer: ChooserAnswer = { ...base, need: ['EN', 'PT'], mode: 'standard', held: ['PT'], languages: [...base.languages,
    { id: 'PT', code: 'pt', name: 'Português (Portugal)', english: 'Portuguese', mac: false, want: 'need', ears: 'whisper', voice: 'kokoro' },
    { id: 'BR', code: 'pt', name: 'Português (Brasil)', english: 'Portuguese', mac: false, want: null, ears: null, voice: null }],
    notices: ['Polski needs Medium for a voice.', PORTUGAL] };
  const presets: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<SettleFrame mac={answer.mac} answer={answer}
    advice={new Map([['PT', PORTUGAL]])}
    onSelect={() => {}} onPreset={(id) => presets.push(id)} onToggle={() => {}} nav={nav} />); });
  try {
    const buttons = renderer.root.findAll((n) => n.type === 'button' && n.props['data-preset']);
    assert.deepEqual(buttons.map((b) => texts(b)), ['Small', 'Medium', 'Large', 'All']);
    assert.deepEqual(buttons.map((b) => b.props['aria-pressed']), [false, true, false, false]);
    assert.ok(buttons.every((b) => b.props.title === undefined), 'names only');
    act(() => buttons[3].props.onClick());
    assert.deepEqual(presets, ['all']);
    const lines = renderer.root.findAll((n) => n.type === 'p' && n.props['data-setup-notice']).map((n) => texts(n));
    assert.deepEqual(lines, answer.notices);
    const portugal = renderer.root.find((n) => n.type === 'button' && n.props['data-language'] === 'PT');
    assert.equal(portugal.props.disabled, undefined, 'never refused');
    assert.equal(portugal.props['aria-pressed'], true, 'kept chosen');
    assert.ok(portugal.props['data-tip'].includes(PORTUGAL));
  } finally { act(() => renderer.unmount()); }
});

test('page 1 shows all 24 native names, marks system languages, and applies a selection', () => {
  const greetings: Record<string, string> = {
    EN: 'Hello', PT: 'Olá', BR: 'Oi', ES: 'Hola', SV: 'Hej', DA: 'Hej', FR: 'Bonjour', DE: 'Hallo', IT: 'Ciao', NL: 'Hallo', FI: 'Hei', PL: 'Cześć',
    NO: 'Hei', HI: 'नमस्ते', AR: 'مرحبا', ZH: '你好', EL: 'Γεια σου', HE: 'שלום', JA: 'こんにちは', KO: '안녕하세요', MS: 'Helo', RU: 'Привет', SW: 'Habari', TR: 'Merhaba',
  };
  const answer = fakeChooser('/api/first-run/chooser');
  const languages = Object.keys(greetings).map((id) => ({ id, code: id.toLowerCase(), name: `Native ${id}`, english: id, mac: id === 'EN',
    want: id === 'EN' ? 'need' as const : id === 'SV' ? 'nice' as const : null, ears: null, voice: null }));
  const moved: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<SettleFrame mac={answer.mac} answer={{ ...answer, nice: ['SV'], languages }} advice={new Map([['AR', 'With your picks: up to 7.5 GB RAM, 3.2 GB download']])} onSelect={(ids) => moved.push(...ids)} onPreset={() => {}} onToggle={() => {}}
    progress={null} nav={nav} />); });
  const tiles = renderer.root.findAll((n) => n.type === 'button' && n.props['data-language']);
  assert.equal(tiles.length, 24);
  // Advice, never a lock: a language over the allowance is pickable and says what it needs.
  const arabic = tiles.find((n) => n.props['data-language'] === 'AR')!;
  assert.equal(arabic.props.disabled, undefined);
  assert.ok(arabic.props['data-tip'].includes('With your picks: up to 7.5 GB RAM, 3.2 GB download'));
  act(() => arabic.props.onClick());
  assert.deepEqual(moved, ['AR']);
  moved.length = 0;
  for (const tile of tiles) {
    const id = tile.props['data-language'];
    assert.equal(texts(tile.find((n) => n.props.dir === 'auto')), `Native ${id}`);
    assert.ok(tile.props['data-tip'].startsWith(greetings[id]), id);
    assert.ok(texts(tile).includes(`Native ${id}`), id);
    assert.equal(tile.props['aria-pressed'], id === 'EN' || id === 'SV');
  }
  assert.match(tiles[0]!.props['aria-label'], /this machine/);
  act(() => tiles.find((n) => n.props['data-language'] === 'JA')!.props.onClick());
  assert.deepEqual(moved, ['JA']);
  act(() => renderer.update(<SettleFrame mac={answer.mac} answer={{ ...answer, languages: [{ ...languages[0]!, id: 'XX', name: 'Fallback' }] }}
    onSelect={() => {}} onPreset={() => {}} onToggle={() => {}} progress={null} nav={nav} />));
  assert.equal(texts(renderer.root.find((n) => n.props.dir === 'auto')), 'Fallback');
  act(() => renderer.unmount());
});

test('page 2: one button connects the ticked apps, and is Done once an app is connected; connected apps have nothing to tick', () => {
  const apps = appRows([home('orca', 'connected'), home('codex', 'available'), home('claude-code', 'available')], new Set(), {});
  const pressed: string[] = [];
  const render = (ticked: string[], rows = apps) => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<AppsFrame apps={rows} ticked={new Set(ticked)} onToggle={() => {}} onConnect={() => pressed.push('connect')}
        appearance={{ themes: [], current: 'pitch', modes: [], mode: 'system', onTheme() {}, onMode() {} }}
        nav={{ ...nav, step: 1, onLater: () => pressed.push('later'), onNext: () => pressed.push('next') }} />);
    });
    return renderer.root;
  };
  const has = (root: TestRenderer.ReactTestInstance, mark: string) => root.findAll((n) => n.type === 'button' && n.props[mark] !== undefined);
  for (const ticked of [['codex', 'claude-code'], ['codex']]) {
    assert.equal(texts(primaryOf(render(ticked))), COPY.next);
    assert.equal(has(render(ticked), 'data-later').length, 1);
  }
  const ticked = render(['codex']);
  act(() => primaryOf(ticked).props.onClick());
  const done = render([]);
  assert.equal(has(done, 'data-later').length, 0, 'Orca is connected and nothing is ticked: Done alone');
  act(() => has(done, 'data-done')[0]!.props.onClick());
  const none = render([], appRows([home('codex', 'available')], new Set(), {}));
  assert.deepEqual([has(none, 'data-done').length, has(none, 'data-later').length], [0, 1], 'nothing connected: set up later');
  assert.deepEqual(pressed, ['connect', 'next']);
  const root = render(['codex', 'claude-code']);
  assert.match(texts(root), new RegExp(COPY.appsTitle));
  assert.equal(root.findAll((n) => n.type === 'input').length, 2, 'Orca is connected: nothing to tick');
  assert.match(texts(root.find((n) => n.props['data-app'] === 'orca')), /Orca Connected/);
  assert.match(texts(root.findByProps({ 'aria-label': 'Ready to connect' })), /Codex.*Claude/);
});

test('page 2: the agent’s connection is the main line, in the engine’s words', () => {
  const [connected] = appRows([home('codex', 'connected')], new Set(), {});
  const [joining] = appRows([home('codex', 'available')], new Set(['codex']), {});
  const [failed] = appRows([home('codex', 'available')], new Set(['codex']), { codex: "Codex isn't on this Mac." });
  const [found] = appRows([home('codex', 'available')], new Set(), {});
  assert.deepEqual(agentState(connected!), { line: 'Codex · Connected', state: 'connected' });
  assert.deepEqual(agentState(joining!), { line: 'Codex · Connecting', state: 'connecting' });
  assert.deepEqual(agentState(failed!), { line: "Codex · Codex isn't on this Mac.", state: 'failed' });
  assert.deepEqual(agentState(found!), { line: 'Codex', state: 'offered' });
  assert.deepEqual(agentState(null), { line: COPY.noAgent, state: 'none' });
});

test('a connected app says on its tile what its settings didn’t take, and nothing otherwise', () => {
  const note = 'Fire couldn’t add fire_window to OpenCode’s settings, so only chats started in Fire can use Fire’s window.';
  const [told, fine] = appRows([home('opencode', 'connected', { note, noteShort: 'Window control is off', details: 'opencode: said no' }), home('codex', 'connected')], new Set(), {});
  assert.deepEqual(plainRow(told!, false), { state: 'connected', line: note });
  assert.deepEqual([told!.short![note], told!.details], ['Window control is off', 'opencode: said no']);
  assert.deepEqual(plainRow(fine!, false), { state: 'connected' });
});

test('the recorded welcome plays for the language where a clip exists, a Brazilian one falling back to Portuguese', () => {
  const clips = { en: '/w-en.m4a', pt: '/w-pt.m4a' };
  assert.equal(clipFor({ group: 'EN', code: 'en' }, clips), '/w-en.m4a');
  assert.equal(clipFor({ group: 'BR', code: 'pt' }, clips), '/w-pt.m4a');
  assert.equal(clipFor({ group: 'SV', code: 'sv' }, clips), null);
  assert.equal(clipFor(undefined, clips), null);
});

test('Voice settings’ card runs the setup again', () => {
  let ran = 0;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<RunSetupCard onRun={() => { ran += 1; }} />); });
  const button = renderer.root.find((n) => n.type === 'button');
  assert.equal(texts(button), RUN_SETUP_COPY.run);
  act(() => button.props.onClick());
  assert.equal(ran, 1);
});

/** What starts a chat, opens one or sends a message. */
const CHAT_OR_MESSAGE = /^POST \/api\/(workspaces|chats|homes\/[^/]+\/answer)/;

// ── the whole first run on a fake engine ────────────────────────────────────

function fakeEngine(state: { homes: Home[]; installed?: string[]; plan?: Partial<FirstRunPlan>; downloads?: AppDownload[];
  onDownload?: (id: string) => void }, asked: string[]) {
  // The engine's one queue, as GET /api/voice-boxes/downloads lists it: every box started, waiting (nothing runs).
  const queue: { id: string; label: string; kind: string; group: string; state: 'queued'; bytesDone: number; bytesTotal: number }[] = [];
  return async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url}${init?.body ? ` ${init.body}` : ''}`);
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
    if (url.startsWith('/api/first-run/chooser')) return ok(fakeChooser(url, state.installed));
    if (url === '/api/first-run/language') return ok({ ok: true });
    if (url.startsWith('/api/first-run')) return ok({ ...PLAN, ...state.plan });
    if (url === '/api/voice-boxes/downloads') return ok(queue);
    const box = /^\/api\/voice-boxes\/([^/]+)\/(download|cancel)$/.exec(url);
    if (box && box[2] === 'download' && !queue.some((row) => row.id === box[1])) {
      queue.push({ id: box[1], label: box[1], kind: 'ears', group: 'ears', state: 'queued', bytesDone: 0, bytesTotal: 1e9 });
    }
    if (box && box[2] === 'cancel') queue.splice(queue.findIndex((row) => row.id === box[1]) >>> 0, 1);
    if (url.startsWith('/api/voice-boxes/')) {
      viewFeed.emit('downloads', queue);
      return ok({ ok: true });
    }
    if (url === '/api/homes') return ok({ homes: state.homes, downloads: state.downloads ?? [], setup: { message: 'Connect yourself.' } });
    const app = /^\/api\/homes\/([^/]+)\/download$/.exec(url);
    if (app) { state.onDownload?.(app[1]!); viewFeed.emit('homes'); return ok({ ok: true, id: app[1] }); }
    if (url === '/api/homes/echo/connect') { state.homes = [home('echo', 'connected')]; viewFeed.emit('homes'); return ok({ ok: true, id: 'echo', name: 'Echo' }); }
    return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
  };
}

test('a fresh Fire: page 1 settles and downloads at once; the keys and edges move it; the app connects, setup stays, and no chat starts', async () => {
  const state = { homes: [home('echo', 'available', { action: 'connect' })] }; // found, as the engine says it (Codex trap)
  const asked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <VoicePreferencesProvider><FirstRun fetcher={fakeEngine(state, asked)} /></VoicePreferencesProvider>,
    );
  });
  await settle();
  assert.equal(setupOpen(), true, 'a fresh install opens it by itself');
  const root = renderer.root;
  const title = () => texts(root.find((n) => n.type === 'h2' && String(n.props.className ?? '').includes('fm-surface-title')));
  assert.equal(title(), COPY.welcome);
  assert.match(texts(root), /Hears English/);
  assert.equal(asked.some((r) => r.endsWith('/download')), false);
  assert.equal(store.get('switchboard:speech-pipeline'), 'chatterbox_parakeet_pvad', "the set is Voice settings' box");
  assert.ok(asked.includes('POST /api/first-run/language {"need":["EN"],"nice":[],"level":"medium"}'),
    'the languages and the level are kept for next time, never the chats’ language');

  // The languages: Swedish selected, English removed; its set, and what it no longer needs cancelled.
  await act(async () => { root.find((n) => n.props['data-language'] === 'SV').props.onClick(); });
  await act(async () => { root.find((n) => n.props['data-language'] === 'EN').props.onClick(); });
  await settle();
  assert.ok(asked.some((a) => a.startsWith('GET /api/first-run/chooser?need=SV&nice=&level=medium&mode=standard')));
  assert.equal(asked.some((r) => r.endsWith('/download')), false);
  assert.equal(store.get('switchboard:speech-pipeline'), 'chatterbox_whisper_pvad');
  assert.ok(asked.includes('POST /api/first-run/language {"need":["SV"],"nice":[],"level":"medium"}'));
  // Setup never writes a chat's language or voice, nor "All chats", and has no control for them.
  const chatWrites = () => asked.filter((r) => /^POST \/api\/(first-run\/speech|chats\/[^/]+\/(speech|voice))|^POST \/api\/first-run\/language \{"language"/.test(r));
  assert.equal(root.findAll((n) => n.type === 'select' && n.props['data-chat-language'] !== undefined).length, 0);
  // Bulk picks (All, Select all) and presets write nothing of the chats either.
  await act(async () => { root.find((n) => n.type === 'button' && n.props['data-preset'] === 'all').props.onClick(); });
  await settle();
  await act(async () => { root.find((n) => n.type === 'button' && n.props.className?.includes('fr-bulk')).props.onClick(); });
  await settle();
  await act(async () => { root.find((n) => n.type === 'button' && n.props['data-preset'] === 'light').props.onClick(); });
  await settle();
  assert.deepEqual(chatWrites(), []);
  await act(async () => { root.find((n) => n.type === 'button' && n.props['data-preset'] === 'standard').props.onClick(); });
  await act(async () => { root.find((n) => n.props['data-language'] === 'EN').props.onClick(); });
  await settle();
  // → page 2 with the right arrow; moving on connects what is ticked (nothing waits on a button).
  await act(async () => { root.find((n) => n.type === 'button' && texts(n) === 'Download').props.onClick(); });
  await settle();
  assert.ok(asked.includes('POST /api/voice-boxes/whisper/download'));
  assert.equal(title(), COPY.appsTitle);
  assert.match(texts(root), /Echo/);
  await settle(1100); // the homes' first answer: Echo, ticked
  const primary = () => primaryOf(root);
  assert.equal(texts(primary()), COPY.next);
  await act(async () => { root.find((n) => n.props['data-theme-choice'] === 'saint-elmo').props.onClick(); });
  await act(async () => { root.find((n) => n.props['data-mode-choice'] === 'dark').props.onClick(); });
  assert.equal(store.get('constellation.appearance.themeId'), 'saint-elmo');
  assert.equal(store.get('constellation.appearance.mode'), 'dark');
  await settle(1100);
  assert.match(texts(root.findByProps({ 'aria-label': 'Downloads' })), /whisper.*Waiting/, 'the pill lists the engine’s queue');
  const panel = () => root.find((n) => n.props.className === 'fr-panel');
  const edge = (clientX: number) => ({ clientX, detail: 0, currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 800 }) }, target: { closest: () => null } });
  await act(async () => { panel().props.onClick(edge(10)); });
  assert.equal(title(), COPY.welcome, 'the left edge goes back');
  await act(async () => { primary().props.onClick(); });
  await settle();
  assert.equal(title(), COPY.appsTitle);
  assert.match(texts(root.findByProps({ 'aria-label': 'Downloads' })), /whisper/);
  assert.equal(asked.includes('POST /api/homes/echo/connect'), false, 'nothing connects before moving on');
  // A navigation key cannot connect an app.
  await act(async () => { press('Enter'); });
  assert.ok(!asked.includes('POST /api/homes/echo/connect'));
  await act(async () => { press('ArrowLeft'); });
  await settle(850);
  await act(async () => { primary().props.onClick(); });
  await settle(850);
  assert.equal(title(), COPY.appsTitle);
  await act(async () => { press('ArrowRight'); });
  await act(async () => { panel().props.onClick(edge(795)); });
  assert.ok(!asked.includes('POST /api/homes/echo/connect'), 'neither the arrows nor the edge connect an app');
  assert.equal(setupOpen(), true);
  // The button connects Echo; setup stays open and says so, and its button is Done.
  await act(async () => { primary().props.onClick(); });
  assert.ok(asked.includes('POST /api/homes/echo/connect'));
  await settle(1100);
  assert.equal(setupOpen(), true, 'setup stays, for another app');
  assert.match(texts(root.find((n) => n.props['data-app'] === 'echo')), /Echo Connected/);
  const done = root.find((n) => n.type === 'button' && n.props['data-done'] !== undefined);
  assert.equal(texts(done), COPY.done);
  await act(async () => { done.props.onClick(); });
  await settle(60);
  assert.equal(setupOpen(), false);
  assert.deepEqual(chatWrites(), [], 'nothing of the chats written, page one to Done');
  assert.deepEqual(asked.filter((a) => CHAT_OR_MESSAGE.test(a)), [], 'no chat and no message, then or after Done');
  // Opened again after Done: from the top.
  await act(async () => { openSetup(); });
  await settle();
  assert.equal(title(), COPY.welcome);
  await act(async () => { closeSetup(); });
  act(() => renderer.unmount());
});

test('other apps: listed under the found ones, selected, installed only by Continue, followed in the downloads list', async () => {
  closeSetup();
  const codex: AppDownload = { id: 'codex', name: 'Codex', agent: 'codex', what: 'Command line', bytes: 450e6 };
  const state: Parameters<typeof fakeEngine>[0] = {
    homes: [home('echo', 'available', { action: 'connect' })], plan: { fresh: false }, installed: ['parakeet', 'chatterbox'],
    downloads: [codex, { id: 'orca', name: 'Orca', agent: 'orca', what: 'Desktop app' }],
    onDownload: (id) => {
      state.downloads = state.downloads!.filter((row) => row.id !== id);
      state.homes = [...state.homes.filter((h) => h.id !== id), home(id, 'available', { action: 'installing', reason: 'Installing.' })];
    },
  };
  const asked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun fetcher={fakeEngine(state, asked)} /></VoicePreferencesProvider>);
  });
  await act(async () => { openSetup(); });
  await settle();
  const root = renderer.root;
  await act(async () => { press('ArrowRight'); });
  await settle(1100);
  const section = root.findByProps({ 'data-section': 'downloads' });
  assert.match(texts(section), /Other apps/);
  assert.match(texts(section.findByProps({ 'data-app': 'codex' })), /Codex.*Command line · 450 MB/);
  assert.match(texts(section.findByProps({ 'data-app': 'orca' })), /Orca.*Desktop app/);
  const box = (id: string) => section.findByProps({ 'data-app': id }).findByType('input');
  assert.equal(box('codex').props.checked, false, 'nothing is selected for the user');
  await settle(850);
  await act(async () => { box('codex').props.onChange(); });
  assert.equal(root.findByProps({ 'data-section': 'downloads' }).findByProps({ 'data-app': 'codex' }).findByType('input').props.checked, true);
  await act(async () => { press('ArrowRight'); });
  assert.equal(asked.some((a) => a.endsWith('/download') && a.includes('/api/homes/')), false, 'a key never starts a download');
  assert.equal(setupOpen(), true);
  // Continue is the consent: the selected app's installer starts, once, and setup stays open.
  await act(async () => { primaryOf(root).props.onClick(); });
  await settle();
  assert.deepEqual(asked.filter((a) => a.startsWith('POST /api/homes/') && a.endsWith('/download')), ['POST /api/homes/codex/download']);
  assert.ok(asked.includes('POST /api/homes/echo/connect'));
  assert.equal(setupOpen(), true);
  await act(async () => { press('Escape'); });
  const pill = () => texts(root.findByProps({ 'aria-label': 'Downloads' }));
  assert.match(pill(), /Installing.*Codex.*450 MB.*Installing/, 'closed, the pill follows the install');
  // The installer fails: one line says so, with Try again; the others carry on.
  state.homes = state.homes.map((h) => h.id === 'codex' ? { ...h, action: 'retry-install', reason: 'The installer didn’t finish.' } : h);
  await act(async () => { viewFeed.emit('homes'); });
  assert.match(pill(), /^Codex · Try again/);
  // Setup is closed, and it goes on following: the list says what the tile says now.
  const stopped = state.homes;
  state.homes = stopped.map((h) => h.id === 'codex' ? { ...h, reason: 'Codex didn’t start. Get it again.' } : h);
  await act(async () => { viewFeed.emit('homes'); });
  assert.match(pill(), /Codex didn’t start\. Get it again\./);
  state.homes = stopped;
  await act(async () => { viewFeed.emit('homes'); });
  const retry = root.find((n) => n.type === 'button' && n.props.className === 'fr-download-retry');
  assert.equal(retry.props.title, 'The installer didn’t finish.');
  await act(async () => { retry.props.onClick(); });
  await settle();
  assert.equal(asked.filter((a) => a === 'POST /api/homes/codex/download').length, 2);
  // Installed: it connects like a found app (here it asks for its sign-in, behind its own button).
  state.homes = state.homes.map((h) => h.id === 'codex' ? { ...h, action: 'sign-in', reason: 'Signed out' } : h);
  await act(async () => { viewFeed.emit('homes'); });
  assert.equal(root.findAll((n) => n.props['aria-label'] === 'Downloads').length, 0, 'nothing on its way: the pill goes');
  act(() => renderer.unmount());
});

test('the pill follows the tile of an app that was asked for, whatever stopped it', async () => {
  const codex = new Map([['codex', { id: 'codex', name: 'Codex', agent: 'codex', what: 'Command line' }]]);
  const pill = (more: object, errors = {}) => pillWords(appInstalls(codex, [home('codex', 'available', more)], errors), null);
  assert.equal(pill({ action: 'installing' }), 'Installing');
  for (const reason of ['Codex needs a part. Press Try again, then choose Yes when Windows asks.', 'The installer didn’t finish.', 'Codex didn’t start. Get it again.'])
    assert.equal(pill({ action: 'retry-install', reason }), 'Codex · Try again', reason);
  assert.equal(pill({}, { codex: 'Fire didn’t answer' }), 'Codex · Try again');
  for (const action of ['sign-in', 'retry', 'quota', 'update']) assert.equal(pill({ action }), null, action);
  assert.equal(pillWords(appInstalls(codex, [home('codex', 'connected')], {}), null), 'Installed');
});

test('Escape and a click outside close it, as "Set up later" does, and it opens again where it was', async () => {
  closeSetup();
  const state = { homes: [home('echo', 'connected')], plan: { fresh: false }, installed: ['parakeet', 'chatterbox'] };
  const asked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun fetcher={fakeEngine(state, asked)} /></VoicePreferencesProvider>);
  });
  await act(async () => { openSetup(); });
  await settle();
  const root = renderer.root;
  const title = () => texts(root.find((n) => n.type === 'h2' && String(n.props.className ?? '').includes('fm-surface-title')));
  await act(async () => { press('ArrowRight'); });
  assert.equal(title(), COPY.appsTitle);
  await act(async () => { assert.equal(press('Escape'), true); });
  assert.equal(setupOpen(), false, 'Escape closes it');
  await act(async () => { openSetup(); });
  await settle();
  assert.equal(title(), COPY.appsTitle, 'the rail’s button opens it where it was');
  const overlay = root.find((n) => n.props.className === 'fr-overlay');
  await act(async () => { overlay.props.onClick({ target: 'x', currentTarget: 'x' }); });
  assert.equal(setupOpen(), false, 'a click outside closes it');
  assert.equal(press('ArrowRight'), false, 'closed, the keys are the window’s again');
  assert.deepEqual(asked.filter((a) => a.startsWith('POST')), [], 'an install that has things: nothing changes until the person changes something');
  act(() => renderer.unmount());
});

test('an install that is set up never opens it by itself, and keeps its box', async () => {
  closeSetup();
  const asked: string[] = [];
  const fetcher = fakeEngine({ homes: [home('echo', 'connected')], plan: { fresh: false } }, asked);
  store.set('switchboard:speech-pipeline', 'parakeet_unified_pvad');
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun fetcher={fetcher} /></VoicePreferencesProvider>);
  });
  await settle();
  assert.equal(setupOpen(), false);
  assert.deepEqual(asked.filter((a) => a.startsWith('POST')), []);
  assert.equal(store.get('switchboard:speech-pipeline'), 'parakeet_unified_pvad');
  act(() => renderer.unmount());
});

test('setup run again only installs and removes: every preset, the languages and Remove leave the box in use', async () => {
  // A fresh install takes setup's box (nothing else is there yet); run again, setup never switches it.
  closeSetup();
  const asked: string[] = [];
  const fetcher = fakeEngine({ homes: [home('echo', 'connected')], installed: ['parakeet', 'kokoro', 'chatterbox'], plan: { fresh: false } }, asked);
  store.set('switchboard:speech-pipeline', 'parakeet_unified_pvad');
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={fetcher} /></VoicePreferencesProvider>);
    });
    await settle();
    const root = renderer.root;
    const proposed = new Set<string>();
    const look = () => { const box = root.findByType(SettleFrame).props.answer.choice.pipeline; if (box) proposed.add(box); };
    for (const preset of ['light', 'standard', 'premium', 'all']) {
      await act(async () => { root.find((n) => n.type === 'button' && n.props['data-preset'] === preset).props.onClick(); });
      await settle();
      look();
      assert.equal(store.get('switchboard:speech-pipeline'), 'parakeet_unified_pvad', preset);
    }
    await act(async () => { root.find((n) => n.props['data-language'] === 'SV').props.onClick(); });
    await settle();
    look();
    await act(async () => { root.find((n) => n.type === 'button' && n.props.className?.includes('fr-bulk')).props.onClick(); });
    await settle();
    await act(async () => { await root.findByType(SettleFrame).props.onRemove('chatterbox'); });
    await settle();
    look();
    assert.ok([...proposed].some((box) => box !== 'parakeet_unified_pvad'), 'the engine proposed other boxes');
    assert.equal(store.get('switchboard:speech-pipeline'), 'parakeet_unified_pvad', 'the box in use is kept');
    assert.ok(asked.includes('POST /api/voice-boxes/chatterbox/remove {"confirm":true}'));
  } finally { act(() => renderer.unmount()); }
});

test('reopening with a saved allowance keeps the current setup until a preset is requested', async () => {
  const asked: string[] = [];
  const base = fakeEngine({ homes: [], installed: ['parakeet', 'kokoro', 'chatterbox'], plan: { fresh: false } }, asked);
  const fetcher = async (url: string, init?: RequestInit) => {
    const response = await base(url, init);
    if (!url.startsWith('/api/first-run/chooser')) return response;
    const answer = await response.json();
    return { ...response, json: async () => ({ ...answer, explicitBudgetGb: 12, budgetGb: 12 }) };
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={fetcher} /></VoicePreferencesProvider>);
    });
    await settle();
    assert.equal(renderer.root.findByType(SettleFrame).props.answer.mode, 'mine');
    assert.equal(asked.some((line) => line.startsWith('POST /api/first-run/language')), false, 'reopening must not change speech preferences');
    assert.equal(asked.some((line) => line.endsWith('/download')), false);
  } finally { act(() => renderer.unmount()); }
});

test('Select all keeps every language, even past the allowance, and saves the whole set', async () => {
  const requests: string[] = [];
  const engine = fakeEngine({ homes: [] }, requests);
  const fetcher = async (url: string, init?: RequestInit) => {
    const response = await engine(url, init);
    if (!url.startsWith('/api/first-run/chooser')) return response;
    const plan: ChooserAnswer = await response.json();
    return { ...response, json: async () => ({ ...plan, choice: { ...plan.choice, fits: plan.need.length < 2 } }) };
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={fetcher} /></VoicePreferencesProvider>);
    });
    await settle();
    await act(async () => renderer.root.findByProps({ 'data-language': 'EN' }).props.onClick());
    await settle();
    requests.length = 0;
    await act(async () => renderer.root.find((n) => n.type === 'button' && n.props.className?.split(' ').includes('fr-bulk')).props.onClick());
    await settle();
    assert.equal(renderer.root.findByProps({ 'data-language': 'EN' }).props['aria-pressed'], true);
    assert.equal(renderer.root.findByProps({ 'data-language': 'SV' }).props['aria-pressed'], true, 'never undone');
    assert.equal(renderer.root.findAllByProps({ role: 'alert' }).length, 0);
    assert.equal(primaryOf(renderer.root).props.disabled, false, 'over the allowance is advice: Continue stays on');
    const writes = requests.filter((line) => line.startsWith('POST /api/first-run/language '));
    assert.equal(writes.length, 1);
    assert.deepEqual(JSON.parse(writes[0]!.slice('POST /api/first-run/language '.length)).need, ['EN', 'SV']);
  } finally {
    act(() => renderer.unmount());
  }
});

test('only the Claude handoff button starts the Desktop download', () => {
  const calls: string[] = [];
  const apps = appRows([home('claude-code', 'available', { action: 'open-code', reason: 'Open Code once to connect Claude.' })], new Set(), {});
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<AppsFrame apps={apps} ticked={new Set()} onToggle={() => {}}
      onConnect={() => {}} onAction={(id) => calls.push(id)} appearance={{ themes: [], current: '', onTheme() {},
        modes: [], mode: '', onMode() {} }} nav={nav} />);
  });
  const row = renderer.root.findByProps({ 'data-app': 'claude-code' });
  assert.equal(row.findAllByType('input').length, 0);
  const button = row.findByType('button');
  assert.equal(texts(button), 'Open');
  assert.equal(button.props['aria-label'], 'Open Code in Claude');
  assert.deepEqual(calls, []);
  act(() => button.props.onClick());
  assert.deepEqual(calls, ['claude-code']);
});

test('each first-use row offers only its applicable action', async () => {
  for (const [action, name, expected] of [
    ['connect', 'Claude Code', 'Connect Claude Code'], ['reconnect', 'Orca', 'Reconnect Orca'],
    ['open-code', 'Claude Code', 'Open Code in Claude'], ['open-claude', 'Claude Code', 'Open Claude'],
    ['open-orca', 'Orca', 'Open Orca'], ['waiting-code', 'Claude Code', 'Open Code in Claude'],
    ['signing-in', 'Codex', 'Try again'],
    ['sign-in', 'Claude Code', 'Continue in Claude'], ['sign-in', 'Codex', 'Sign in with ChatGPT'],
    ['access', 'Codex', 'View access in ChatGPT'], ['quota', 'Claude Code', 'View access in Claude'],
    ['update', 'Codex', 'Update Codex'], ['install', 'Orca', 'Install Orca'],
  ] as const) assert.equal(actionLabel(action, name), expected);
  for (const action of ['installing', 'updating']) assert.equal(actionLabel(action, 'Codex'), undefined);
});

test('with no agent, the primary button installs Orca and the page edge only navigates', () => {
  const calls: string[] = [];
  const apps = appRows([home('orca', 'available', {action:'install', reason:'Install Orca first'})], new Set(), {});
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<AppsFrame apps={apps} ticked={new Set()} onToggle={() => {}}
      onAction={(id) => calls.push(id)} onConnect={() => {}} appearance={{themes:[], current:'',onTheme(){},modes:[],
        mode:'',onMode(){}}} nav={{...nav,onNext:() => calls.push('next')}} />);
  });
  assert.equal(texts(primaryOf(tree.root)), 'Install Orca');
  assert.deepEqual(calls, []);
  act(() => primaryOf(tree.root).props.onClick());
  assert.deepEqual(calls, ['orca']);
});

// ── a failure before the first answer says what failed ──────────────────────

test('the first read failing shows the named failure, never a trace, and Try again asks the engine again', async () => {
  closeSetup();
  const asked: string[] = [];
  const opaque = async (url: string) => {
    asked.push(url);
    if (url.startsWith('/api/homes')) return new Response(JSON.stringify({ homes: [] }));
    return new Response('Traceback (most recent call last):\n  File "/srv/e.py"', { status: 500 });
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={opaque as never} /></VoicePreferencesProvider>);
  });
  await settle();
  const said = texts(renderer.root);
  assert.match(said, /Setup didn’t load\./);
  assert.doesNotMatch(said, /Traceback|srv/);
  const before = asked.filter((u) => u.startsWith('/api/first-run')).length;
  await act(async () => { renderer.root.find((n) => n.type === 'button' && texts(n) === 'Try again').props.onClick(); });
  await settle();
  assert.ok(asked.filter((u) => u.startsWith('/api/first-run')).length > before, 'Try again asks again');
  act(() => renderer.unmount());
  closeSetup();
});

test('a route reason on the first read is kept as the engine wrote it, and offline says so', async () => {
  closeSetup();
  const refuse = async (url: string) => url.startsWith('/api/homes') ? new Response(JSON.stringify({ homes: [] }))
    : new Response(JSON.stringify({ detail: [{ loc: ['query', 'memoryGb'], msg: 'Input should be a valid integer', input: 'x' }] }), { status: 422 });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={refuse as never} /></VoicePreferencesProvider>);
  });
  await settle();
  assert.match(texts(renderer.root), /memoryGb: Input should be a valid integer/);
  act(() => renderer.unmount());
  closeSetup();
  const down = async (url: string) => { if (url.startsWith('/api/homes')) return new Response(JSON.stringify({ homes: [] })); throw new TypeError('Failed to fetch'); };
  await act(async () => {
    renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={down as never} /></VoicePreferencesProvider>);
  });
  await settle();
  assert.match(texts(renderer.root), /Fire isn’t answering/);
  act(() => renderer.unmount());
  closeSetup();
});

// ── setup never refuses a choice: fit is advice; manual ticks survive the slider, late replies and a reload ──

/** The fake engine with an allowance and a memory of what was saved, as the real one has (first_run.remember). */
function rememberingEngine(saved: { models?: string[]; budgetGb?: number }, asked: string[], slow: Record<number, number> = {}) {
  const engine = fakeEngine({ homes: [] }, asked);
  return async (url: string, init?: RequestInit) => {
    if (url === '/api/first-run/language') Object.assign(saved, JSON.parse(String(init?.body)));
    if (url.startsWith('/api/first-run?') || url === '/api/first-run') {
      asked.push(`GET ${url}`);
      return { ok: true, status: 200, json: async () => ({ ...PLAN, manualModels: saved.models ?? null }) } as unknown as Response;
    }
    const response = await engine(url, init);
    if (!url.startsWith('/api/first-run/chooser')) return response;
    const q = new URL(url, 'http://x').searchParams;
    const budget = q.has('budgetGb') ? Number(q.get('budgetGb')) : saved.budgetGb ?? null;
    if (budget != null && slow[budget]) await new Promise((r) => setTimeout(r, slow[budget]));
    const answer: ChooserAnswer = await response.json();
    const peakGb = answer.picked.includes('chatterbox') ? 7.5 : 2.9;
    return { ...response, json: async () => ({ ...answer, ...(budget != null ? { explicitBudgetGb: budget, budgetGb: budget, budget: gb(budget) } : {}),
      choice: { ...answer.choice, peakGb, peak: gb(peakGb), fits: budget == null || peakGb <= budget } }) };
  };
}
const chatterboxTick = (root: TestRenderer.ReactTestInstance) =>
  root.find((n) => n.props['data-model-option'] === 'chatterbox').find((n) => n.type === 'input');
const slide = async (root: TestRenderer.ReactTestInstance, value: number) => {
  await act(async () => root.find((n) => n.type === 'input' && n.props.id === 'fr-ram').props.onPointerUp({ currentTarget: { valueAsNumber: value } }));
};

test('Chatterbox ticked by hand stays ticked through every allowance, a late reply and a reload; Continue stays on', async () => {
  const saved: { models?: string[]; budgetGb?: number } = {};
  const asked: string[] = [];
  const fetcher = rememberingEngine(saved, asked, { 2: 60 }); // the 2 GB answer arrives after the 16 GB one
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={fetcher} /></VoicePreferencesProvider>);
    });
    await settle();
    const root = renderer.root;
    await act(async () => chatterboxTick(root).props.onChange()); // off (the preset had it)
    await settle();
    assert.equal(chatterboxTick(root).props.checked, false);
    await act(async () => chatterboxTick(root).props.onChange()); // chosen by hand
    await settle();
    assert.equal(root.findByType(SettleFrame).props.answer.mode, 'mine');
    for (const budget of [4, 0.5, 16, 7]) {
      await slide(root, budget);
      await settle();
      const frame = root.findByType(SettleFrame);
      assert.equal(chatterboxTick(root).props.checked, true, `${budget} GB`);
      assert.deepEqual(frame.props.answer.picked, ['parakeet', 'chatterbox'], `${budget} GB`);
      assert.equal(primaryOf(root).props.disabled, false, `Continue at ${budget} GB`);
      assert.equal(root.find((n) => n.props.id === 'fr-peak').props['data-fit'], budget < 7.5 ? 'over' : undefined, `${budget} GB`);
    }
    // A late reply never wins over the latest question.
    await slide(root, 2);
    await slide(root, 16);
    await settle(120);
    assert.equal(root.findByType(SettleFrame).props.answer.explicitBudgetGb, 16);
    assert.equal(chatterboxTick(root).props.checked, true);
    await slide(root, 2);
    await settle(120);
    assert.deepEqual(saved, { need: ['EN'], nice: [], level: 'medium', budgetGb: 2, models: ['parakeet', 'chatterbox'] });
  } finally { act(() => renderer.unmount()); }
  // A reload: the saved ticks and allowance come back, over the line, and Continue is on.
  try {
    await act(async () => {
      renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={fetcher} /></VoicePreferencesProvider>);
    });
    await settle(120);
    const root = renderer.root;
    assert.equal(root.findByType(SettleFrame).props.answer.mode, 'mine');
    assert.equal(chatterboxTick(root).props.checked, true);
    assert.equal(root.find((n) => n.props.id === 'fr-peak').props['data-fit'], 'over');
    assert.equal(primaryOf(root).props.disabled, false);
  } finally { act(() => renderer.unmount()); }
});

test('the allowance reaches the whole machine; All and a pick over the allowance both keep Continue on', () => {
  const every = fakeChooser('/api/first-run/chooser?need=EN&mode=all');
  const full: ChooserAnswer = { ...every, budgetGb: 16, explicitBudgetGb: 16 };
  const over: ChooserAnswer = { ...every, choice: { ...every.choice, peakGb: 30, peak: '30 GB', fits: false } };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<SettleFrame mac={full.mac} answer={full} onSelect={() => {}} onPreset={() => {}} onToggle={() => {}} nav={nav} />); });
  try {
    const slider = renderer.root.find((n) => n.type === 'input' && n.props.id === 'fr-ram');
    assert.equal(slider.props.max, 16);
    assert.equal(slider.props.value, 16);
    assert.equal(primaryOf(renderer.root).props.disabled, false);
    act(() => renderer.update(<SettleFrame mac={over.mac} answer={over} allowance={16} onSelect={() => {}} onPreset={() => {}} onToggle={() => {}} nav={nav} />));
    assert.equal(primaryOf(renderer.root).props.disabled, false, 'over the allowance is advice');
    assert.match(texts(renderer.root.find((n) => n.props.id === 'fr-peak')), /14 GB over/);
  } finally { act(() => renderer.unmount()); }
});

test('any box can be ticked: one outside the languages, and one that cannot start here says why, never its memory', () => {
  const REASON = "Fish Audio Drama 3 can't start on this machine: Windows doesn't find vulkan-1.dll, which it needs.";
  const base = fakeChooser('/api/first-run/chooser?need=SV&mode=standard');
  const fish: ChooserOption = { ...base.options.find((o) => o.id === 'chatterbox')!, id: 'fish', label: 'Fish Audio Drama 3', picked: false,
    used: false, fits: false, fitLine: 'About 29 GB while it speaks: more than the 8 GB you chose.', installError: REASON };
  const answer: ChooserAnswer = { ...base, options: [...base.options, fish] };
  const toggled: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<SettleFrame mac={answer.mac} answer={answer} onSelect={() => {}} onPreset={() => {}} onToggle={(id) => toggled.push(id)} nav={nav} />); });
  try {
    const row = (id: string) => renderer.root.find((n) => n.props['data-model-option'] === id);
    const tick = (id: string) => row(id).find((n) => n.type === 'input');
    assert.equal(tick('parakeet').props.disabled, false, 'Parakeet hears none of the languages: still tickable');
    assert.equal(tick('fish').props.disabled, false, 'a box that cannot start is still tickable');
    const status = texts(row('fish').find((n) => n.props.className === 'fr-option-status'));
    assert.equal(status, REASON);
    act(() => { tick('fish').props.onChange(); tick('parakeet').props.onChange(); });
    assert.deepEqual(toggled, ['fish', 'parakeet']);
  } finally { act(() => renderer.unmount()); }
});

/** Chatterbox chosen by hand, from Medium's pick: off, then on again (the pick is the person's own from then on). */
async function chooseChatterboxByHand(root: TestRenderer.ReactTestInstance) {
  await act(async () => chatterboxTick(root).props.onChange());
  await settle();
  await act(async () => chatterboxTick(root).props.onChange());
  await settle();
  assert.equal(root.findByType(SettleFrame).props.answer.mode, 'mine');
}
const language = (root: TestRenderer.ReactTestInstance, id: string) => root.findByProps({ 'data-language': id });

test('a language edit never drops a box ticked by hand nor leaves the person’s own pick', async () => {
  const asked: string[] = [];
  const fetcher = rememberingEngine({}, asked);
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={fetcher} /></VoicePreferencesProvider>);
    });
    await settle();
    const root = renderer.root;
    await chooseChatterboxByHand(root);
    for (const [id, on] of [['SV', true], ['SV', false]] as const) {
      asked.length = 0;
      await act(async () => language(root, id).props.onClick());
      await settle();
      const answer = root.findByType(SettleFrame).props.answer as ChooserAnswer;
      assert.equal(language(root, 'SV').props['aria-pressed'], on);
      assert.equal(answer.mode, 'mine', `${on ? 'adding' : 'removing'} Svenska keeps the person's own pick`);
      assert.deepEqual(answer.picked, ['parakeet', 'chatterbox']);
      assert.equal(chatterboxTick(root).props.checked, true);
      const ask = asked.find((line) => line.startsWith('GET /api/first-run/chooser'))!;
      assert.match(ask, /mode=mine/);
      assert.match(decodeURIComponent(ask), /picked=parakeet,chatterbox/);
    }
  } finally { act(() => renderer.unmount()); }
});

test('a failed refresh keeps the person’s draft and its error, never acts on the stale plan, and Try again repairs it', async () => {
  const asked: string[] = [];
  const engine = rememberingEngine({}, asked);
  let failing = false;
  const fetcher = async (url: string, init?: RequestInit) => {
    if (failing && url.startsWith('/api/first-run/chooser')) {
      asked.push(`GET ${url} (failed)`);
      return { ok: false, status: 500, json: async () => ({ detail: 'The engine stopped.' }) } as unknown as Response;
    }
    return engine(url, init);
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun alwaysOpen fetcher={fetcher} /></VoicePreferencesProvider>);
    });
    await settle();
    const root = renderer.root;
    await chooseChatterboxByHand(root);
    failing = true;
    await act(async () => language(root, 'SV').props.onClick());
    await slide(root, 3);
    await settle();
    // The draft stays as the person left it: Svenska chosen, 3 GB, Chatterbox ticked, their own pick.
    const frame = root.findByType(SettleFrame);
    assert.equal(language(root, 'SV').props['aria-pressed'], true);
    assert.equal(root.find((n) => n.type === 'input' && n.props.id === 'fr-ram').props.value, 3);
    assert.equal(chatterboxTick(root).props.checked, true);
    assert.deepEqual(frame.props.draftModels, ['parakeet', 'chatterbox']);
    assert.ok(root.findAllByProps({ role: 'alert' }).length > 0, 'the error stays visible');
    // The plan on screen is stale: the button asks again, and no key or edge starts its downloads.
    assert.equal(texts(primaryOf(root)), 'Try again');
    assert.equal(press('Enter'), true);
    await settle();
    assert.equal(root.findAllByType(SettleFrame).length, 1, 'still on page one');
    assert.equal(asked.some((line) => line.endsWith('/download')), false);
    // Repaired: the same draft is asked again and answered.
    failing = false;
    asked.length = 0;
    await act(async () => primaryOf(root).props.onClick());
    await settle();
    const ask = decodeURIComponent(asked.find((line) => line.startsWith('GET /api/first-run/chooser'))!);
    assert.match(ask, /need=EN,SV/);
    assert.match(ask, /budgetGb=3/);
    assert.match(ask, /mode=mine/);
    assert.match(ask, /picked=parakeet,chatterbox/);
    const answer = root.findByType(SettleFrame).props.answer as ChooserAnswer;
    assert.deepEqual([answer.need, answer.explicitBudgetGb, answer.mode, answer.picked], [['EN', 'SV'], 3, 'mine', ['parakeet', 'chatterbox']]);
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
    assert.notEqual(texts(primaryOf(root)), 'Try again');
    assert.equal(primaryOf(root).props.disabled, false);
  } finally { act(() => renderer.unmount()); }
});

test('page 2 with many apps: every row named, the recommended app first, and the waiting line while its sign-in is open', () => {
  const row = (id: string, name: string, extra: Partial<AppRow> = {}): AppRow => ({ id, name, agent: id, offered: true, connected: false, ...extra });
  const signIn = { action: 'sign-in', reason: 'Signed out' };
  const apps = [row('cursor', 'Grok Build', signIn), row('claude-code', 'Claude Code', signIn), row('gemini', 'Gemini CLI'),
    row('orca', 'Orca', { offered: false, connected: true })];
  const appearance = { themes: [], current: 'fire', onTheme: () => {}, modes: [], mode: 'system', onMode: () => {} };
  let renderer!: TestRenderer.ReactTestRenderer;
  const draw = (waiting: string | null) => <AppsFrame apps={apps} agent={waiting ? apps[1] : apps[3]} recommended="claude-code" waiting={waiting}
    ticked={new Set(['gemini'])} onToggle={() => {}} onConnect={() => {}} appearance={appearance}
    downloads={[{ id: 'goose', name: 'Goose', agent: 'goose', what: 'Command line' }]} nav={{ ...nav, step: 1, steps: 2 }} />;
  act(() => { renderer = TestRenderer.create(draw(null)); });
  const order = renderer.root.findAll((n) => typeof n.type === 'string' && n.props['data-app'] !== undefined).map((n) => n.props['data-app']);
  assert.deepEqual(order, ['claude-code', 'cursor', 'gemini', 'orca', 'goose']);
  const cursor = renderer.root.find((n) => n.props['data-app'] === 'cursor' && typeof n.type === 'string');
  assert.match(texts(cursor), /^Grok Build Signed out Sign in$/);
  assert.match(texts(renderer.root.findByProps({ role: 'status' })), /Orca · Connected/);
  act(() => renderer.update(draw('claude-code')));
  assert.equal(texts(renderer.root.findByProps({ role: 'status' })), 'Sign in to Claude Code');
  act(() => renderer.unmount());
});

// ── alpha (engine/fire_engine/editions.json): one plain page, who to talk to and the voice ──

const CHOICES = [
  { id: 'light', label: 'Light', kind: 'voice', box: 'kokoro', boxes: ['parakeet', 'kokoro'], peakGb: 2.9, runs: 'well', canRun: true },
  { id: 'better', label: 'Better', kind: 'voice', box: 'chatterbox', boxes: ['chatterbox'], peakGb: 7.5, runs: 'well', canRun: true },
  { id: 'more', label: 'More languages', kind: 'ears', box: 'whisper', boxes: ['whisper'], peakGb: 4, runs: 'well', canRun: true },
] as const;
/** English: the base hears and speaks it. Svenska: the second listener hears it, the base speaks it. Japanese needs the
 *  second listener and Better. */
const COVER: Record<string, { hears: string[]; speaks: string[] }> = {
  EN: { hears: ['parakeet', 'whisper'], speaks: ['kokoro', 'chatterbox'] }, SV: { hears: ['whisper'], speaks: ['kokoro', 'chatterbox'] },
  JA: { hears: ['whisper'], speaks: ['chatterbox'] },
};
type AlphaMachine = { language?: string; better?: Partial<(typeof CHOICES)[1]>; installed?: string[]; addOn?: boolean };
/** An alpha answer: the fake chooser's, with its parts, what hears and speaks each language, and the size to download. */
function alphaAnswer(picked: string[], { language = 'en', better = {}, installed = [], addOn }: AlphaMachine = {}): ChooserAnswer {
  const base = fakeChooser('/api/first-run/chooser?need=EN&mode=mine');
  const ids = picked.filter((id) => !installed.includes(id));
  const bytes = ids.reduce((n, id) => n + Math.round(BOXES.find((b) => b[0] === id)![3] * 1e9), 0);
  const languages = [...base.languages, { id: 'JA', code: 'ja', name: '日本語', english: 'Japanese', mac: false, want: null, ears: null, voice: null }];
  const languageAddOn = addOn === undefined ? null : { codes: ['ja'], languages: ['Japanese'], box: 'whisper', on: false, installed: false, ticked: addOn };
  return { ...base, mode: 'mine', picked, languageAddOn, voiceChoices: [CHOICES[0], { ...CHOICES[1], ...better }, CHOICES[2]],
    languages: languages.map((row) => ({ ...row, ...COVER[row.id] })),
    options: base.options.map((o) => ({ ...o, picked: picked.includes(o.id), installed: installed.includes(o.id) })),
    installation: { ids, rows: ids.map((id) => ({ id, label: id, bytes: 1 })), bytes, runtimes: [], runtimeBytes: 0, totalBytes: bytes },
    choice: { ...base.choice, language, pipeline: `${picked.includes('chatterbox') ? 'chatterbox' : 'kokoro'}_parakeet_pvad`, downloads: ids },
  } as unknown as ChooserAnswer;
}

test('alpha: the voice Fire picks, and the languages every choice speaks', async () => {
  const { languagesIncluded, pickedVoice } = await import('../src/plain-voice.ts');
  const of = (machine: AlphaMachine) => alphaAnswer(['parakeet', 'kokoro'], machine);
  assert.deepEqual(languagesIncluded(of({})), ['English', 'Swedish'], 'what Light speaks: Japanese is Better’s alone');
  const svAddOn = { ...of({}), languageAddOn: { codes: ['sv'], languages: ['Swedish'], box: 'whisper', on: true, installed: true, ticked: true } };
  assert.deepEqual(languagesIncluded(svAddOn), ['English'], 'the add-on’s languages are its own, ticked or not');
  const pick = (machine: AlphaMachine, plan: Partial<FirstRunPlan> = {}, pipeline: string | null = null) => pickedVoice(of(machine), { ...PLAN, ...plan }, pipeline);
  const slow = { runs: 'slowly' } as never;
  assert.equal(pick({}), 'better', 'it runs well here');
  assert.equal(pick({ better: slow }), 'light');
  assert.equal(pick({ better: slow, language: 'ja' }), 'better', 'only Better speaks it');
  assert.equal(pick({ better: { canRun: false, runs: 'no' } as never, language: 'ja' }), 'light');
  assert.equal(pick({ installed: ['kokoro', 'chatterbox'] }, { fresh: false, manualModels: ['chatterbox'] }, 'kokoro_parakeet_pvad'), 'light', 'the voice in use stays');
  assert.equal(pick({}, { fresh: false, manualModels: ['parakeet', 'kokoro'] }), 'light', 'the one chosen before');
});

test('alpha: one rule says what the engine’s rating of a voice means, and nothing where it runs well or is here', async () => {
  const { ratingWords, VOICE_COPY } = await import('../src/plain-voice.ts');
  const part = (runs: 'well' | 'slowly' | 'no') => ({ ...CHOICES[1], runs, canRun: runs !== 'no' });
  assert.deepEqual((['well', 'slowly', 'no'] as const).map((runs) => ratingWords(part(runs), false)), [undefined, VOICE_COPY.slow, VOICE_COPY.cantRun]);
  assert.deepEqual([ratingWords(part('slowly'), true), ratingWords(part('no'), true), ratingWords(undefined, false)], [undefined, undefined, undefined]);
});

test('alpha: a press Fire never answered, or refused without words, is a short sentence on its tile, and the request is for Copy', () => {
  const said = (status: number, reason: string) => appFailure('Echo', new RequestError(`Connecting Echo (POST /api/first-run/start): ${reason}`, status, reason));
  assert.equal(said(0, "couldn't reach the engine.").errorShort, 'Fire didn’t answer');
  assert.equal(said(500, 'the engine answered 500 and gave no reason. Its log has the details.').errorShort, 'Hasn’t connected. Ask your AI why');
  assert.match(said(0, "couldn't reach the engine.").errorDetails, /POST \/api\/first-run\/start/);
  assert.deepEqual([said(409, 'The app couldn’t open.').error, said(409, 'The app couldn’t open.').errorShort], ['The app couldn’t open.', undefined], 'its own words when it has some');
});

test('alpha: the apps are in order of where they stand when setup opens, and none moves while it is open', async () => {
  const app = (id: string, extra: object = {}) => home(id, 'available', { action: 'connect', ...extra });
  const engine: Parameters<typeof fakeEngine>[0] = { homes: [app('failed', { action: 'retry', reason: 'It didn’t start.' }), app('signin', { action: 'sign-in' }), app('ready'), home('here', 'connected'), app('ready2')] };
  const renderer = await alphaSetup(alphaEngine(engine, []));
  const order = () => renderer.root.findAll((n) => n.type === 'div' && n.props['data-app']).map((n) => n.props['data-app']);
  assert.deepEqual(order(), ['here', 'ready', 'ready2', 'signin', 'failed']);
  engine.homes = [app('new'), home('failed', 'connected'), app('ready2', { action: 'retry', reason: 'It didn’t start.' }), app('signin'), app('ready'), home('here', 'connected')];
  await act(async () => { viewFeed.emit('homes'); });
  await settle();
  assert.deepEqual(order(), ['here', 'ready', 'ready2', 'signin', 'failed', 'new']);
  act(() => renderer.unmount());
});

test('alpha: an app’s tile stays where it was pressed, from Get to Connected', () => {
  const get = (id: string): AppDownload => ({ id, name: id, agent: id, what: 'Command line' });
  const here = (id: string, extra: Partial<AppRow> = {}): AppRow => ({ id, name: id, agent: id, offered: true, connected: false, ...extra });
  const draw = (apps: AppRow[], downloads: AppDownload[]) => <PlainSetup apps={apps} downloads={downloads} getting={new Set()} errors={{}} pressed={new Set()} voices={[]} voice={null} languages={[]}
    onPress={() => {}} onAction={() => {}} onGet={() => {}} onVoice={() => {}} />;
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(draw([here('codex')], [get('orca'), get('hermes'), get('pi')])); });
  const order = () => r.root.findAll((n) => n.type === 'div' && n.props['data-app']).map((n) => n.props['data-app']).join();
  assert.equal(order(), 'codex,orca,hermes,pi');
  for (const pi of [here('pi', { action: 'installing', reason: 'Installing.' }), here('pi', { action: 'retry-install', reason: 'Stopped.' }), here('pi', { action: 'sign-in' }), here('pi', { offered: false, connected: true })]) {
    act(() => r.update(draw([here('codex'), pi], [get('orca'), get('hermes')])));
    assert.equal(order(), 'codex,orca,hermes,pi');
  }
  act(() => r.update(draw([here('codex'), here('pi', { action: 'installing' })], [get('orca'), get('hermes'), get('pi')])));
  assert.equal(order(), 'codex,orca,hermes,pi', 'listed as both for a moment: one tile');
  act(() => r.unmount());
});

test('no step button repeats an app or product name, even in part', () => {
  const names = [...updates.apps.map(({ name }) => name), ...acp.agents.flatMap(({ name, namesBefore }) => [name, ...(namesBefore ?? [])])];
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  // “Codex in ChatGPT” names two products. The word “in” also belongs in “Sign in”.
  const products = new Set(names.flatMap(name => words(name.replace(' in ', ' '))));
  for (const [action, label] of Object.entries(APP_STEPS)) {
    for (const word of words(label)) assert.ok(!products.has(word), `${action}: “${label}” includes “${word}”`);
  }
});

test('both setup pages take their app buttons from the shared steps and keep the full accessible name', (t) => {
  const apps = testAppSteps(t).map(({ key: id, action, step }): AppRow => ({
    id, action, step, name: 'Example', agent: 'example', offered: true, connected: false,
    secondaryAction: id === 'start-orca' ? 'open-orca' : undefined,
  }));
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(<>
      <AppsFrame apps={apps} ticked={new Set()} onToggle={() => {}} onConnect={() => {}}
        appearance={{ themes: [], current: '', onTheme() {}, modes: [], mode: '', onMode() {} }} nav={nav} />
      <PlainSetup apps={apps} downloads={[]} getting={new Set()} errors={{}} pressed={new Set()} voices={[]}
        voice={null} languages={[]} onPress={() => {}} onAction={() => {}} onGet={() => {}} onVoice={() => {}} />
    </>);
  });
  try {
    for (const app of apps) {
      const row = view.root.findByProps({ 'data-app': app.id, className: 'fr-row' });
      const [button, secondary] = row.findAllByType('button');
      assert.equal(texts(button), APP_STEPS[app.id], app.id);
      assert.equal(button.props['aria-label'], actionLabel(app.action!, app.name, app.step));
      if (app.secondaryAction) {
        assert.equal(texts(secondary), APP_STEPS[app.secondaryAction]);
        assert.equal(secondary.props['aria-label'], actionLabel(app.secondaryAction, app.name));
      }
      const tile = view.root.findByProps({ 'data-app': app.id, className: 'fr-tile' });
      assert.equal(texts(tile.findByType('button')), APP_STEPS[app.id], app.id);
    }
  } finally { act(() => view.unmount()); }
});

test('alpha: an app’s row says one thing, with one button', () => {
  const row = (extra: Partial<AppRow> = {}): AppRow => ({ id: 'claude-code', name: 'Claude Code', agent: 'claude', offered: true, connected: false, ...extra });
  assert.deepEqual(plainRow(row(), false), { button: { label: 'Connect', does: 'press' } }, 'nothing known yet: its name and Connect');
  assert.deepEqual(plainRow(row({ offered: false, words: 'Connecting' }), true), { state: 'connecting' });
  assert.deepEqual(plainRow(row({ action: 'joining', offered: true, reason: 'Connecting to the app.' }), true), { state: 'connecting' });
  assert.deepEqual(plainRow(row({ action: 'sign-in', reason: 'Signed out' }), true),
    { line: 'Signed out', button: { label: 'Sign in', full: 'Continue in Claude', does: 'act' } }, 'short on its tile, whole in its name');
  assert.deepEqual(plainRow(row({ action: 'waiting-code', reason: 'Open Code in Claude' }), true),
    { line: 'Open Code in Claude', button: { label: 'Open', full: 'Open Code in Claude', does: 'act' } });
  assert.deepEqual(plainRow(row({ action: 'open-code', reason: 'Open Code in Claude' }), false),
    { line: 'Open Code in Claude', button: { label: 'Open', full: 'Open Code in Claude', does: 'act' } });
  assert.equal(plainRow(row({ action: 'open-claude' }), false).button?.label, 'Open');
  assert.equal(plainRow(row({ id: 'orca', name: 'Orca', agent: 'orca', action: 'open-orca' }), false).button?.label, 'Open');
  assert.equal(plainRow(row({ id: 'hermes', name: 'Hermes', agent: 'hermes', action: 'repair-hermes', reason: 'Hermes needs a repair' }), false).line,
    undefined, 'too long for a tile: its button says it');
  assert.deepEqual(plainRow(row({ id: 'goose', name: 'Goose', agent: 'goose', action: 'sign-in', step: 'Set up', reason: 'Choose a provider in Goose.' }), true),
    { line: 'Choose a provider in Goose.', button: { label: 'Set up', full: 'Set up Goose', does: 'act' } }, 'an app with a setup of its own names it');
  assert.deepEqual(plainRow(row({ action: 'access', reason: 'This account has no access' }), true),
    { line: 'This account has no access', button: { label: 'View access', full: 'View access in Claude', does: 'act' } });
  assert.deepEqual(plainRow(row({ action: 'retry', reason: 'Codex didn’t answer. Check that it opens by itself, then press Try again.' }), true),
    { line: 'Codex didn’t answer. Check that it opens by itself, then press Try again.', failed: true, button: { label: 'Try again', full: 'Try again', does: 'act' } },
    'a failure says why');
  assert.deepEqual(plainRow(row({ action: 'retry-install', step: 'Get', reason: 'Claude Code didn’t start. Get it again.' }), true),
    { line: 'Claude Code didn’t start. Get it again.', failed: true, button: { label: 'Get', full: 'Get Claude Code', does: 'act' } },
    'a program alone: the button does what the line says');
  assert.deepEqual(plainRow(row({ action: 'start-orca', reason: 'Orca didn’t start.' }), false),
    { line: 'Orca didn’t start.', failed: true, button: { label: 'Try again', full: 'Try again', does: 'act' } });
  assert.deepEqual(plainRow(row({ action: 'installing', reason: 'Installing.' }), false), { line: 'Installing.' });
  assert.deepEqual(plainRow(row({ action: 'signing-in', reason: 'Finish signing in' }), true),
    { line: 'Finish signing in', button: { label: 'Try again', full: 'Try again', does: 'act' } });
  assert.deepEqual(plainRow(row({ error: 'It didn’t start.' }), false), { line: 'It didn’t start.', failed: true, button: { label: 'Try again', does: 'press' } });
  assert.deepEqual(plainRow(row({ offered: false, connected: true }), false), { state: 'connected' });
  assert.deepEqual(plainRow(row({ offered: false, connected: true, error: 'Claude Code hasn’t connected.' }), false), { state: 'connected' }, 'it connected after all');
  assert.deepEqual(plainRow(row({ offered: false, words: 'Orca isn’t open.' }), false), { line: 'Orca isn’t open.', button: { label: 'Try again', does: 'press' } });
});

test('alpha: an app whose window is here says that it needs its command-line tool, with the size', () => {
  const app = (extra: Partial<AppRow>): AppRow => ({ id: 'cursor', name: 'Grok Build', agent: 'cursor', offered: true, connected: false, action: 'install', ...extra });
  const words = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(words).join(''));
  const tile = (row: AppRow) => {
    let r!: TestRenderer.ReactTestRenderer;
    act(() => { r = TestRenderer.create(<PlainSetup apps={[row]} downloads={[]} getting={new Set()} errors={{}} pressed={new Set()} voices={[]} voice={null} languages={[]}
      onPress={() => {}} onAction={() => {}} onGet={() => {}} onVoice={() => {}} />); });
    const said = words(r.root.find((n) => n.props['data-app'] === 'cursor' && n.type === 'div'));
    act(() => r.unmount());
    return said;
  };
  assert.equal(tile(app({ reason: 'Needs its command-line tool', bytes: 329_000_000 })), 'Grok BuildNeeds its command-line tool\u00a0· 329\u00a0MBGet');
  assert.equal(tile(app({ reason: 'Needs its command-line tool' })), 'Grok BuildNeeds its command-line toolGet');
  assert.equal(tile(app({ reason: 'Needs Microsoft Visual C++', bytes: 42_000_000 })), 'Grok BuildNeeds Microsoft Visual C++\u00a0· 42\u00a0MBGet');
  assert.equal(tile(app({ reason: 'Install Grok Build to connect it here.' })), 'Grok BuildGet', 'nothing of it is here: as it was');
  assert.equal(tile(app({ reason: 'Install it to connect it here.', with: ['Node.js'], bytes: 349_000_000 })), 'Grok BuildWith Node.js\u00a0· 349\u00a0MBGet', 'what comes along is said before the press');
  assert.match(tile(app({ action: 'retry-install', step: 'Get', reason: 'It didn’t start. Get it again.', with: ['Node.js'], bytes: 349_000_000 })), /It didn’t start\. Get it again\..*With Node\.js\u00a0· 349\u00a0MBGet$/, 'also when it is got again');

  const area = (reason: string) => {
    let r!: TestRenderer.ReactTestRenderer;
    act(() => { r = TestRenderer.create(<PlainSetup apps={[app({ reason })]} downloads={[{ id: 'pi', name: 'Pi', agent: 'pi', what: 'Command line' }]} getting={new Set()} errors={{}} pressed={new Set()} voices={[]} voice={null} languages={[]}
      onPress={() => {}} onAction={() => {}} onGet={() => {}} onVoice={() => {}} />); });
    const tiles = r.root.findAll((n) => n.type === 'div' && n.props['data-app']).map((n) => n.props['data-app']);
    const none = /No apps found/.test(words(r.root));
    act(() => r.unmount());
    return { tiles, none };
  };
  assert.deepEqual(area('Needs its command-line tool'), { tiles: ['cursor', 'pi'], none: false }, 'an app that is here comes first, and one was found');
  assert.deepEqual(area('Install Grok Build to connect it here.'), { tiles: ['pi', 'cursor'], none: true });
});

test('alpha: the page holds the line for an AI, the apps, the voices and one line, and nothing of the old setup', () => {
  const app = (id: string, name: string): AppRow => ({ id, name, agent: id, offered: true, connected: false });
  const goose: AppDownload = { id: 'goose', name: 'Goose', agent: 'goose', what: 'Command line', bytes: 100e6 };
  const pressed: string[] = [];
  const base = alphaAnswer(['parakeet', 'kokoro', 'chatterbox']);
  const receipt = { ...base, installation: { ...base.installation!, runtimeBytes: 200e6, totalBytes: 4600e6, rows: [{ id: 'core', label: 'x', bytes: 100e6 },
    { id: 'parakeet', label: 'x', bytes: 700e6 }, { id: 'kokoro', label: 'x', bytes: 100e6 }, { id: 'chatterbox', label: 'x', bytes: 3500e6 }] } } as ChooserAnswer;
  const look = { themes: [{ id: 'pitch', name: 'Fire' }, { id: 'meridian', name: 'Windlass' }], current: 'pitch', onTheme: (id: string) => pressed.push(`theme:${id}`),
    modes: [{ id: 'system', label: 'System' }, { id: 'dark', label: 'Dark' }], mode: 'system', onMode: (id: string) => pressed.push(`mode:${id}`) };
  const draw = (apps: AppRow[], on: string[] = []) => <PlainSetup apps={apps} downloads={[goose]} getting={new Set()} errors={{}} pressed={new Set(on)}
    voices={[{ id: 'light', label: 'Light', detail: '500 MB download', memory: '3 GB RAM', blocked: false }, { id: 'better', label: 'Better', detail: '3 GB download', memory: '8 GB RAM', blocked: false }]}
    answer={receipt} appearance={look} voice="better" languages={['English', 'Swedish']} machine={{ mac: { chip: 'Apple M4', memoryGb: 16, languages: [] }, peakGb: 8, comfortable: true }} onPress={(id) => pressed.push(`press:${id}`)} onAction={(id) => pressed.push(`act:${id}`)} onGet={(id) => pressed.push(`get:${id}`)}
    onVoice={(id) => pressed.push(`voice:${id}`)} onLater={() => pressed.push('later')} onDone={() => pressed.push('done')} />;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(draw([app('claude-code', 'Claude Code'), app('codex', 'Codex')])); });
  const root = renderer.root;
  const all = texts(root);
  assert.match(all, /^Set up Fire/);
  assert.ok(all.indexOf(SETUP_LINE) < all.indexOf('Or connect an app here'), 'the line for the person’s AI comes first');
  assert.match(all, /Or connect an app here Connecting adds Fire to that app’s settings and downloads the voice\. Claude Code/);
  assert.match(all, /Claude Code Connect Codex Connect Goose 100 MB Get/, 'one grid: those on this machine first, then the rest');
  assert.equal(root.findAll((n) => typeof n.props.className === 'string' && typeof n.type === 'string' && n.props.className.split(' ').includes('fr-tile')).length, 5, 'the apps and the voices are the same tile');
  assert.match(all, /Voice .*Light 3 GB RAM 500 MB download .*Better 8 GB RAM 3 GB download/);
  assert.match(all, /Connecting adds Fire to that app’s settings and downloads the voice\./);
  assert.match(all, /Set up later/);
  // To read, with nothing to press: the languages, the machine and the memory the voice uses.
  assert.match(texts(root.findByProps({ 'data-voice-languages': '' })), /^2 languages: English, Swedish$/);
  const machine = root.findByProps({ 'data-row': 'mac' });
  assert.match(texts(machine), /Apple M4.*16 GB.*Memory 8 GB/);
  assert.equal(machine.find((n) => n.props['data-ram-segment'] !== undefined).props.style.width, '50%');
  assert.equal(machine.findAll((n) => ['button', 'input'].includes(n.type)).length, 0);
  // What it downloads: closed, by plain name.
  const downloads = root.findByType('details');
  assert.ok(!downloads.props.open);
  assert.match(texts(downloads), /^To download 4\.6 GB Listening 800 MB Light voice 100 MB Better voice 3\.5 GB Software 200 MB$/);
  assert.match(all, /Appearance System Dark Fire .*Fire .*Windlass/);
  for (const gone of ['Other apps', 'allowance', 'Guide', 'Step']) assert.doesNotMatch(all, new RegExp(gone, 'i'), gone);
  const button = (label: string) => root.find((n) => n.type === 'button' && n.props['aria-label'] === label);
  act(() => button('Connect Codex').props.onClick());
  act(() => button('Get Goose').props.onClick());
  act(() => root.find((n) => n.props['data-voice-choice'] === 'light').props.onClick());
  act(() => root.find((n) => n.props['data-theme-choice'] === 'meridian').props.onClick());
  act(() => root.find((n) => n.props['data-mode-choice'] === 'dark').props.onClick());
  assert.deepEqual(pressed, ['press:codex', 'get:goose', 'voice:light', 'theme:meridian', 'mode:dark']);
  act(() => renderer.update(draw([{ ...app('codex', 'Codex'), offered: false, words: 'Connecting' }], ['codex'])));
  assert.match(texts(root), /Codex Connecting .*Set up later/);
  act(() => renderer.update(draw([app('claude-code', 'Claude Code'), { ...app('codex', 'Codex'), offered: false, connected: true }])));
  assert.match(texts(root), /Claude Code Connect Codex Connected .*Done/);
  assert.doesNotMatch(texts(root), /Set up later/);
  act(() => root.find((n) => n.type === 'button' && n.props['data-done'] !== undefined).props.onClick());
  assert.equal(pressed.at(-1), 'done');
  act(() => renderer.unmount());
  act(() => { renderer = TestRenderer.create(draw([])); });
  assert.match(texts(renderer.root), /No apps found/);
  assert.match(texts(renderer.root), /Goose/);
  act(() => renderer.unmount());
});

/** The fake engine in alpha: its plan and its chooser; `connect` overrides what Echo's connection does. */
function alphaEngine(state: Parameters<typeof fakeEngine>[0], asked: string[], machine: AlphaMachine = {}, connect?: () => Response | undefined) {
  const engine = fakeEngine({ ...state, plan: { edition: 'alpha', ...state.plan } }, asked);
  const shared = state;
  return async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/first-run/chooser')) {
      asked.push(`GET ${url}`);
      const query = new URL(url, 'http://x').searchParams;
      const ears = query.get('addOn') === 'true' || machine.language === 'sv' ? ['whisper'] : [];
      const picked = ['parakeet', 'kokoro', ...(query.get('voice') === 'light' ? [] : ['chatterbox']), ...ears];
      const answer = alphaAnswer(picked, machine);
      return { ok: true, status: 200, json: async () => ({ ...answer, need: ears.length ? ['EN', 'SV', 'JA'] : answer.need, mode: query.get('voice') ? 'mine' : 'standard' }) } as unknown as Response;
    }
    if (url === '/api/homes') {
      asked.push('GET /api/homes');
      return { ok: true, status: 200, json: async () => ({ homes: shared.homes, downloads: shared.downloads ?? [], setup: null }) } as unknown as Response;
    }
    if (url === '/api/first-run/start') {
      const { home: app, boxes = [], languageAddOn } = JSON.parse(String(init?.body)) as { home: string; boxes?: string[]; languageAddOn?: boolean };
      asked.push(`POST ${url} ${app} ${boxes.join(',')}${languageAddOn === undefined ? '' : ` add-on ${languageAddOn}`}`.trim());
      const answer = connect?.();
      if (answer) return answer;
      shared.homes = shared.homes.map((row) => (row.id === app ? home(app, 'connected') : row));
      viewFeed.emit('homes');
      return { ok: true, status: 200, json: async () => ({ ok: true, home: { ok: true, id: app }, boxes: boxes.map((id) => ({ id, state: 'queued' })) }) } as unknown as Response;
    }
    return engine(url, init);
  };
}
const writes = (asked: readonly string[]) => asked.filter((line) => line.startsWith('POST'));
const connectEcho = (root: TestRenderer.ReactTestInstance) => root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Connect Echo');
const alphaSetup = async (engine: ReturnType<typeof alphaEngine>) => {
  closeSetup();
  store.delete('switchboard:speech-pipeline');
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<VoicePreferencesProvider><FirstRun fetcher={engine as never} /></VoicePreferencesProvider>);
  });
  await act(async () => { openSetup(); });
  await settle(60);
  return renderer;
};

test('alpha: Connect connects the app and starts the voice; setup stays until Done; no chat, no message', async () => {
  const asked: string[] = [];
  const renderer = await alphaSetup(alphaEngine({ homes: [home('echo', 'available', { action: 'connect' }), home('found', 'available', { action: 'connect' })] }, asked));
  const root = renderer.root;
  assert.match(texts(root), /Set up Fire/);
  assert.equal(root.find((n) => n.props['data-voice-choice'] === 'better').props['aria-checked'], true, 'Fire picked Better here');
  await act(async () => { press('Enter'); press('ArrowRight'); });
  assert.deepEqual(writes(asked), [], 'nothing is saved, downloaded or connected before the press');
  assert.equal(store.get('switchboard:speech-pipeline'), undefined);
  await act(async () => { root.find((n) => n.props['data-voice-choice'] === 'light').props.onClick(); });
  assert.deepEqual(writes(asked), [], 'nor by choosing a voice');
  await act(async () => { connectEcho(root).props.onClick(); });
  await settle(60);
  await settle(60);
  const done = writes(asked);
  assert.deepEqual(done.filter((line) => /start|connect|download/.test(line)), ['POST /api/first-run/start echo parakeet,kokoro'],
    'one request: this app, and Light’s downloads, not Better’s');
  assert.ok(done.some((line) => line.startsWith('POST /api/first-run/language') && line.includes('"models":["parakeet","kokoro"]')));
  assert.equal(store.get('switchboard:speech-pipeline'), 'kokoro_parakeet_pvad');
  assert.equal(setupOpen(), true, 'setup stays, for another app');
  assert.match(texts(root), /Echo Connected .*Found Connect /);
  // A second app: it connects, and the voice already on its way is not asked for again.
  await act(async () => { root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Connect Found').props.onClick(); });
  await settle(60);
  assert.equal(writes(asked).filter((line) => line.startsWith('POST /api/first-run/start')).at(-1), 'POST /api/first-run/start found');
  assert.match(texts(root), /Echo Connected .*Found Connected/);
  await act(async () => { root.find((n) => n.type === 'button' && n.props['data-done'] !== undefined).props.onClick(); });
  await settle(60);
  assert.equal(setupOpen(), false);
  assert.deepEqual(asked.filter((line) => /voice-boxes\/.+\/(download|cancel)/.test(line)), [], 'the voice was asked for once');
  assert.deepEqual(asked.filter((line) => CHAT_OR_MESSAGE.test(line)), [], 'no chat, no message');
  act(() => renderer.unmount());
});

test('alpha: an app installed in another window is there when the user comes back to setup, not minutes later', async () => {
  const asked: string[] = [];
  const shared: { homes: Home[] } = { homes: [] };
  const renderer = await alphaSetup(alphaEngine(shared, asked));
  assert.match(texts(renderer.root), /No apps found/);
  shared.homes = [home('echo', 'available', { action: 'connect' })];
  await act(async () => { for (const fn of [...(listeners.get('focus') ?? [])]) fn({ type: 'focus' }); });
  await settle(60);
  assert.ok(connectEcho(renderer.root));
  // Closed, setup asks nothing when the window comes forward.
  await act(async () => { closeSetup(); });
  await settle(60);
  const before = asked.length;
  await act(async () => { for (const fn of [...(listeners.get('focus') ?? [])]) fn({ type: 'focus' }); });
  await settle(60);
  assert.deepEqual(asked.slice(before).filter((line) => line.includes('/api/homes')), []);
  act(() => renderer.unmount());
});

test('alpha: an app that needs a sign-in says so on its row; once done it goes on by itself', async () => {
  const asked: string[] = [];
  const state: Parameters<typeof fakeEngine>[0] = { homes: [home('echo', 'available', { action: 'connect' })] };
  const asksSignIn = () => {
    if (state.homes[0]!.action !== 'connect') return undefined;
    state.homes = [home('echo', 'available', { action: 'sign-in', reason: 'Signed out' })];
    viewFeed.emit('homes');
    return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
  };
  const renderer = await alphaSetup(alphaEngine(state, asked, {}, asksSignIn));
  await act(async () => { connectEcho(renderer.root).props.onClick(); });
  await settle(60);
  assert.equal(setupOpen(), true, 'setup stays until the app has connected');
  assert.match(texts(renderer.root), /Echo Signed out /);
  // Signed in, in the app itself: the engine lists it ready, and setup connects it.
  state.homes = [home('echo', 'available')];
  await act(async () => { viewFeed.emit('homes'); });
  await settle(60);
  await settle(60);
  assert.deepEqual(asked.filter((line) => line.startsWith('POST /api/first-run/start')), ['POST /api/first-run/start echo parakeet,kokoro,chatterbox', 'POST /api/first-run/start echo']);
  assert.equal(setupOpen(), true);
  assert.match(texts(renderer.root), /Echo Connected/);
  act(() => renderer.unmount());
});

test('alpha: a row says Connecting for as long as the engine is at work on the press, and gives up a minute after its answer', async t => {
  // Codex's first start puts every old chat in its index, which took 87 s with 24,000 chats. The minute is 100 ms here.
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run: () => void, ms?: number, ...rest: unknown[]) => real(run, ms === 60_000 ? 100 : ms, ...rest));
  let answer!: (value: Response) => void;
  const working = new Promise<Response>((done) => { answer = done; });
  const state: Parameters<typeof fakeEngine>[0] = { homes: [home('echo', 'available', { action: 'connect' })] };
  const renderer = await alphaSetup(alphaEngine(state, [], {}, () => working as never));
  await act(async () => { connectEcho(renderer.root).props.onClick(); });
  await settle(300);
  assert.match(texts(renderer.root), /Echo Connecting/);
  assert.doesNotMatch(texts(renderer.root), /hasn’t connected/i);
  answer({ ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response);
  await settle();
  await act(async () => { viewFeed.emit('homes'); });
  await settle();
  assert.match(texts(renderer.root), /Echo Connecting/, 'answered: it joins in a moment');
  await settle(300);
  assert.match(texts(renderer.root), /Echo Hasn’t connected\. Ask your AI why .*Try again/);
  act(() => renderer.unmount());
});

test('alpha: when the minute is over and the engine knows why the app isn’t connected, the row says that, and Copy takes the rest', async t => {
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run: () => void, ms?: number, ...rest: unknown[]) => real(run, ms === 60_000 ? 100 : ms, ...rest));
  const copied: string[] = [];
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  const reason = 'Echo didn’t start. Check that it opens by itself, then press Try again.';
  const engine: Parameters<typeof fakeEngine>[0] = { homes: [home('echo', 'available', { action: 'connect' })] };
  const renderer = await alphaSetup(alphaEngine(engine, []));
  await act(async () => { connectEcho(renderer.root).props.onClick(); });
  engine.homes = [home('echo', 'waiting', { reason, short: 'Didn’t start. Check it opens', details: 'echo waiting: exit 1\nFire 1, here' })];
  await act(async () => { viewFeed.emit('homes'); });
  await settle(400);
  const said = texts(renderer.root);
  assert.ok(said.includes('Echo Didn’t start. Check it opens') && !said.includes(reason) && !/hasn’t connected/i.test(said));
  await act(async () => { renderer.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Copy error').props.onClick(); });
  assert.deepEqual(copied, [`${reason}\n\necho waiting: exit 1\nFire 1, here`]);
  act(() => renderer.unmount());
});

test('alpha: an app that fails says why on its row, with Try again, and setup stays', async () => {
  const asked: string[] = [];
  let fails = true;
  const refused = () => (fails ? { ok: false, status: 409, json: async () => ({ ok: false, home: { error: 'Echo isn’t answering.' }, boxes: [] }) } as unknown as Response : undefined);
  const renderer = await alphaSetup(alphaEngine({ homes: [home('echo', 'available', { action: 'connect' })] }, asked, {}, refused));
  await act(async () => { connectEcho(renderer.root).props.onClick(); });
  await settle(60);
  assert.equal(setupOpen(), true);
  assert.match(texts(renderer.root), /Echo isn’t answering\./);
  fails = false;
  await act(async () => { renderer.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Try again Echo').props.onClick(); });
  await settle(60);
  await settle(60);
  assert.equal(setupOpen(), true);
  assert.match(texts(renderer.root), /Echo Connected/);
  act(() => renderer.unmount());
});

test('alpha: Set up later keeps the voice for next time and connects and downloads nothing', async () => {
  const asked: string[] = [];
  const renderer = await alphaSetup(alphaEngine({ homes: [home('echo', 'available', { action: 'connect' })] }, asked, { language: 'sv' }));
  await act(async () => { renderer.root.find((n) => n.type === 'button' && n.props['data-later'] !== undefined).props.onClick(); });
  await settle();
  assert.equal(setupOpen(), false);
  assert.deepEqual(writes(asked), ['POST /api/first-run/language {"need":["EN","SV","JA"],"nice":[],"level":"medium","models":["parakeet","kokoro","chatterbox","whisper"]}']);
  act(() => renderer.unmount());
});

test('alpha: an app that only needed its sign-in brings the voice when it connects, not before', async () => {
  const asked: string[] = [];
  const state: Parameters<typeof fakeEngine>[0] = { homes: [home('echo', 'available', { action: 'sign-in', reason: 'Signed out' })] };
  const engine = alphaEngine(state, asked);
  const renderer = await alphaSetup((async (url: string, init?: RequestInit) => url === '/api/homes/echo/action/sign-in'
    ? { ok: true, status: 200, json: async () => ({ ok: true, id: 'echo' }) } as unknown as Response : engine(url, init)) as typeof engine);
  const downloads = () => asked.filter((line) => /voice-boxes\/.+\/download$/.test(line));
  await act(async () => { renderer.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Sign in to Echo').props.onClick(); });
  await settle(60);
  assert.deepEqual(downloads(), [], 'nothing downloads before the app connects');
  state.homes = [home('echo', 'connected')]; // the engine connects it once it sees the sign-in done
  await act(async () => { viewFeed.emit('homes'); });
  await settle(60);
  assert.match(texts(renderer.root), /Echo Connected/);
  assert.deepEqual(downloads(), ['parakeet', 'kokoro', 'chatterbox'].map((id) => `POST /api/voice-boxes/${id}/download`));
  act(() => renderer.unmount());
});

test('alpha: a voice picked after connecting is the one that comes, on Done', async () => {
  const asked: string[] = [];
  const renderer = await alphaSetup(alphaEngine({ homes: [home('echo', 'available', { action: 'connect' })] }, asked));
  await act(async () => { connectEcho(renderer.root).props.onClick(); });
  await settle(60);
  await act(async () => { renderer.root.find((n) => n.props['data-voice-choice'] === 'light').props.onClick(); });
  await act(async () => { renderer.root.find((n) => n.type === 'button' && n.props['data-done'] !== undefined).props.onClick(); });
  await settle(60);
  assert.equal(store.get('switchboard:speech-pipeline'), 'kokoro_parakeet_pvad');
  assert.ok(asked.includes('POST /api/voice-boxes/chatterbox/cancel'), 'the other voice stops downloading');
  act(() => renderer.unmount());
});

const tickOf = (root: TestRenderer.ReactTestInstance) => root.findByProps({ 'data-language-add-on': '' }).findByType('input');
const sizesOf = (root: TestRenderer.ReactTestInstance) => texts(root.findByProps({ 'data-voice-choice': 'light' }));

test('alpha: the language add-on ticks itself for the computer’s languages, changes the sizes, and downloads with Connect', async () => {
  const asked: string[] = [];
  const renderer = await alphaSetup(alphaEngine({ homes: [home('echo', 'available', { action: 'connect' })] }, asked, { addOn: true }));
  const root = renderer.root;
  assert.equal(tickOf(root).props.checked, true);
  const withIt = sizesOf(root);
  assert.match(texts(root.findByProps({ 'data-row': 'mac' })), /Language add-on/, 'its own row among the downloads');
  await act(async () => { tickOf(root).props.onChange(); });
  assert.equal(tickOf(root).props.checked, false);
  assert.notEqual(sizesOf(root), withIt, 'the voices’ sizes follow the tick');
  assert.doesNotMatch(texts(root.findByProps({ 'data-row': 'mac' })), /Language add-on/);
  assert.deepEqual(writes(asked), [], 'a tick asks for nothing');
  await act(async () => { tickOf(root).props.onChange(); });
  await act(async () => { connectEcho(root).props.onClick(); });
  await settle(60);
  const start = asked.find((line) => line.startsWith('POST /api/first-run/start'))!;
  assert.match(start, /whisper add-on true$/);
  act(() => renderer.unmount());
});

test('alpha: unticked, the add-on stays away: the choice goes with the press and with Set up later', async () => {
  const asked: string[] = [];
  const renderer = await alphaSetup(alphaEngine({ homes: [home('echo', 'available', { action: 'connect' })] }, asked, { addOn: true }));
  await act(async () => { tickOf(renderer.root).props.onChange(); });
  await act(async () => { renderer.root.find((n) => n.type === 'button' && n.props['data-later'] !== undefined).props.onClick(); });
  await settle();
  assert.equal(writes(asked).length, 1);
  assert.match(writes(asked)[0]!, /language .*"languageAddOn":false/);
  act(() => renderer.unmount());
});

test('alpha: the add-on ticked after connecting comes on Done, its languages with it', async () => {
  const asked: string[] = [];
  const engine = alphaEngine({ homes: [home('echo', 'available', { action: 'connect' })] }, asked, { addOn: false });
  const renderer = await alphaSetup((async (url: string, init?: RequestInit) => {
    if (url !== '/api/language-add-on') return engine(url, init);
    asked.push(`POST ${url} ${String(init?.body)}`);
    return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
  }) as typeof engine);
  await act(async () => { connectEcho(renderer.root).props.onClick(); });
  await settle(60);
  assert.ok(!asked.some((line) => line.includes('whisper')));
  await act(async () => { tickOf(renderer.root).props.onChange(); });
  await act(async () => { renderer.root.find((n) => n.type === 'button' && n.props['data-done'] !== undefined).props.onClick(); });
  await settle(60);
  assert.ok(asked.includes('POST /api/language-add-on {"on":true}'), writes(asked).join('\n'));
  assert.ok(asked.includes('POST /api/voice-boxes/whisper/download'));
  act(() => renderer.unmount());
});

test('alpha: the line is the same whatever is chosen, and the setup it begins shows on this page', async () => {
  const { keepOutside, followingHere } = await import('../src/setup-store.ts');
  assert.equal(SETUP_LINE, 'Set up Fire on this computer using https://www.elementarycomplexity.com/fire/install.md');
  const asked: string[] = [];
  const renderer = await alphaSetup(alphaEngine({ homes: [home('echo', 'available', { action: 'connect' })] }, asked, { addOn: false }));
  const root = renderer.root;
  const band = () => root.find((n) => n.type === 'section' && n.props['aria-label'] === PLAIN_COPY.useAi);
  const copied: string[] = [];
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text: string) => { copied.push(text); } } } });
  const press = async () => act(async () => { await band().findByType('button').props.onClick(); });
  const copyLabel = () => band().findAll((n: TestRenderer.ReactTestInstance) => n.type === 'span' && n.props['aria-hidden'] === false).map(texts);
  assert.deepEqual(copyLabel(), [PLAIN_COPY.copy]);
  await press();
  assert.deepEqual(copyLabel(), [PLAIN_COPY.copied]);
  await act(async () => { root.find((n) => n.props['data-voice-choice'] === 'light').props.onClick(); });
  await act(async () => { tickOf(root).props.onChange(); });
  await press();
  if (was) Object.defineProperty(globalThis, 'navigator', was);
  assert.deepEqual(copied, [SETUP_LINE, SETUP_LINE]);
  assert.ok(texts(band()).includes(SETUP_LINE), 'and it shows whole');
  assert.equal(followingHere(), true);
  // Their AI ran Fire's setup, with the other voice: the page shows its app on the way, its voice, and asks for nothing itself.
  await act(async () => { keepOutside({ state: 'going', at: 3, app: { id: 'echo', name: 'Echo' }, voice: 'better', addOn: false }); });
  await settle(60);
  assert.equal(setupOpen(), true);
  assert.match(texts(root), /Echo Connecting/);
  assert.equal(root.find((n) => n.props['data-voice-choice'] === 'better').props['aria-checked'], true);
  assert.ok(texts(band()).includes(SETUP_LINE));
  assert.deepEqual(writes(asked), []);
  act(() => renderer.unmount());
  keepOutside(null);
});
