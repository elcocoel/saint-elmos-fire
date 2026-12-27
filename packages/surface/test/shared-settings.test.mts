// Fire's own settings on every device (shared-settings.ts): before the first draw the engine's values are in the page's
// storage (the first time, this device's own go up instead); a write to a shared key goes to the engine; another
// device's change arrives on the socket in order and is put in place with a storage event; a gap reads it all again.
import assert from 'node:assert/strict';
import test from 'node:test';

class FakeStorage {
  map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
}
const scope = globalThis as Record<string, unknown>;
scope.Storage = FakeStorage;
const local = new FakeStorage();
const heard: { key: string; newValue: string | null }[] = [];
const listeners: Record<string, (() => void)[]> = {};
scope.window = Object.assign(globalThis, {
  localStorage: local,
  dispatchEvent: (event: { key: string; newValue: string | null }) => { heard.push({ key: event.key, newValue: event.newValue }); return true; },
  addEventListener: (type: string, listener: () => void) => { (listeners[type] ??= []).push(listener); },
  removeEventListener: () => {},
});
scope.StorageEvent = class { key: string; newValue: string | null; constructor(_type: string, init: { key: string; newValue: string | null }) { this.key = init.key; this.newValue = init.newValue; } };
scope.location = { href: 'http://127.0.0.1:8848/' };
scope.document = { visibilityState: 'visible', addEventListener: () => {} };

let engine: { revision: number; values: Record<string, string> } = { revision: 0, values: {} };
const posted: Record<string, string | null>[] = [];
const keptAlive: boolean[] = [];
let away: 'no' | 'gone' | 'full' = 'no';
scope.fetch = async (_url: string, init?: { method?: string; body?: string; keepalive?: boolean }) => {
  if (init?.method === 'POST') {
    if (away === 'gone') throw new TypeError('fetch failed');
    if (away === 'full') return { ok: false, json: async () => ({ ok: false, error: 'Disk full' }) };
    keptAlive.push(!!init.keepalive);
    const { values } = JSON.parse(init.body!) as { values: Record<string, string | null> };
    posted.push(values);
    for (const [k, v] of Object.entries(values)) { if (v === null) delete engine.values[k]; else engine.values[k] = v; }
    engine = { revision: engine.revision + 1, values: { ...engine.values } };
  }
  return { ok: true, json: async () => ({ ok: true, ...engine }) };
};

const { loadSharedSettings, installSharedSettings } = await import('../src/shared-settings.ts');
const { createSurfaceBridge } = await import('../src/bridge.ts');
const socket = { onmessage: null as ((e: { data: string }) => void) | null, onopen: null, onclose: null, readyState: 1, send() {}, close() {} };
const bridge = createSurfaceBridge({ tab: 't', connect: () => socket as never, execute: async () => ({ ok: true, code: 'ok', message: '' }) });
const push = (frame: unknown) => bridge.handle(JSON.stringify(frame));
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

test('the first time, this device\'s settings go up, with what it wrote while it started; the engine keeps them', async () => {
  installSharedSettings();
  local.setItem('switchboard:speech-pipeline', 'kokoro');
  local.setItem('fire.panel-width', '300'); // not a shared setting: it stays this device's
  const loading = loadSharedSettings();
  window.localStorage.setItem('fire:made-themes:v1', '[]'); // a part of the page writing while it starts
  await loading;
  await settle();
  assert.deepEqual(posted, [{ 'switchboard:speech-pipeline': 'kokoro', 'fire:made-themes:v1': '[]' }], 'one upload, nothing before it');
  assert.equal(engine.values['switchboard:speech-pipeline'], 'kokoro');
});

test('after that the engine wins: its values are in place, and a key it doesn\'t hold goes back to its default', async () => {
  engine = { revision: 4, values: { 'switchboard:speech-pipeline': 'kitten-nano', 'constellation.appearance.mode': 'dark' } };
  local.map.set('switchboard:voice-mode', 'push-to-talk'); // in storage, as a page left it (not written now)
  heard.length = 0;
  await loadSharedSettings();
  assert.equal(local.getItem('switchboard:speech-pipeline'), 'kitten-nano');
  assert.equal(local.getItem('constellation.appearance.mode'), 'dark');
  assert.equal(local.getItem('switchboard:voice-mode'), null);
  assert.equal(local.getItem('fire.panel-width'), '300', 'what differs by device is left alone');
  assert.deepEqual(heard.map((e) => e.key).sort(), ['constellation.appearance.mode', 'fire:made-themes:v1', 'switchboard:speech-pipeline', 'switchboard:voice-mode']);
});

test('a write to a shared key goes to the engine; any other stays here', async () => {
  posted.length = 0;
  window.localStorage.setItem('switchboard:speech-pipeline', 'kokoro');
  window.localStorage.setItem('fire.panel-width', '320');
  window.localStorage.removeItem('constellation.appearance.mode');
  await settle();
  assert.deepEqual(posted, [{ 'switchboard:speech-pipeline': 'kokoro', 'constellation.appearance.mode': null }]);
  assert.equal(engine.revision, 5);
});

test('another device\'s change arrives in order and is put in place; a gap reads everything again', async () => {
  heard.length = 0;
  posted.length = 0;
  await push({ event: 'shared_settings', revision: 6, values: { 'constellation.appearance.themeId': 'pitch' }, writer: 'ipad' });
  assert.equal(local.getItem('constellation.appearance.themeId'), 'pitch');
  assert.deepEqual(heard, [{ key: 'constellation.appearance.themeId', newValue: 'pitch' }]);
  window.localStorage.setItem('constellation.appearance.themeId', 'pitch'); // a part of the page answering the change
  await settle();
  assert.deepEqual(posted, [], 'what arrives is not sent back, nor a part of the page writing the same value again');
  await push({ event: 'shared_settings', revision: 6, values: { 'constellation.appearance.themeId': 'old' } });
  assert.equal(local.getItem('constellation.appearance.themeId'), 'pitch', 'already in place');
  engine = { revision: 9, values: { 'switchboard:speech-pipeline': 'kokoro', 'fire.chat-width': 'wide' } };
  await push({ event: 'shared_settings', revision: 9, values: { 'fire.chat-width': 'wide' } });
  await settle();
  assert.equal(local.getItem('fire.chat-width'), 'wide');
  assert.equal(local.getItem('constellation.appearance.themeId'), null, 'the gap was read whole: the engine holds no theme now');
});

test('a change made just before the page goes away still reaches the engine (a reload at once)', async () => {
  posted.length = 0;
  keptAlive.length = 0;
  window.localStorage.setItem('switchboard:speech-pipeline', 'chatterbox_parakeet_pvad');
  for (const listener of listeners.pagehide ?? []) listener(); // before the write's timer: the page is reloading
  await settle();
  assert.deepEqual(posted, [{ 'switchboard:speech-pipeline': 'chatterbox_parakeet_pvad' }], 'sent once, at once');
  assert.deepEqual(keptAlive, [true], 'with keepalive, so it outlives the page');
  assert.equal(engine.values['switchboard:speech-pipeline'], 'chatterbox_parakeet_pvad');
});

test('a setting the engine couldn\'t save says so and is sent again when it can be; an engine that is away says nothing', async () => {
  const { onSayLine } = await import('@elmo/ui/say-line');
  const said: string[] = [];
  const dispatch = window.dispatchEvent;
  const stop = onSayLine((text) => said.push(text));
  window.dispatchEvent = ((event: CustomEvent) => { for (const listener of listeners['fire:say-line'] ?? []) (listener as unknown as (e: unknown) => void)(event); return true; }) as never;
  try {
    away = 'full';
    window.localStorage.setItem('constellation.appearance.themeId', 'riso');
    await settle();
    assert.deepEqual(said, ['Setting not saved']);
    assert.equal(local.getItem('constellation.appearance.themeId'), 'riso', 'the window keeps what was picked');
    away = 'gone';
    await push({ event: 'surface_ready' });
    await settle();
    assert.equal(said.length, 1);
    away = 'no';
    posted.length = 0;
    await push({ event: 'surface_ready' });
    await settle();
    assert.deepEqual(posted, [{ 'constellation.appearance.themeId': 'riso' }]);
    assert.equal(engine.values['constellation.appearance.themeId'], 'riso');
  } finally { away = 'no'; stop?.(); window.dispatchEvent = dispatch; }
});
