// End-to-end: the REAL companion server + the REAL built page (web/dist) in headless
// bundled Chromium, with a Kokoro WAV as the microphone. Sends only into the allowlisted
// throwaway chat and asserts the server has it selected before anything is spoken.
//
//   node browser_e2e.mjs <base url> <clips dir> [scenario ...]
//   scenarios: load conversation swedish barge stop steer queue queue_keys queue_voice queue_edit ptt dictation approval approval_voice enrol   (default: all)
//
// The server must run with FIRE_ALLOWED_CHATS=<THROWAWAY> and a scratch
// FIRE_STATE (the enrol scenario writes a Voice ID there). See test_e2e.py.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:8849';
const clips = process.argv[3];
const wanted = process.argv.slice(4);
// The test chat: FIRE_E2E_CHAT, from e2e_chats.py (a fresh Codex chat per run, or the caller's own).
const THROWAWAY = process.env.FIRE_E2E_CHAT;
if (!THROWAWAY) {
  console.log('FAIL needs FIRE_E2E_CHAT (e2e_chats.py launches a fresh chat per run)');
  process.exit(2);
}
/**
 * A command every test agent must ask before running (the e2e moved to a Codex chat). Codex runs
 * `date` without asking even in "ask", as a known-safe read; a write is never one. A fresh name each time, so no
 * agent can answer from memory. The file is empty and in /tmp.
 */
const askingCommand = () =>
  `Run the shell command \`touch /tmp/fire-e2e-approval-${Date.now()}\` once, then say done in one sentence.`;
/** The throwaway chat's row in the Orca panel. */
const PANEL_ROW = `[data-session-id="${THROWAWAY}"]`;
const OTHER = 'claude_00000000_0000_0000_0000_000000000000';
const ALL = ['load', 'conversation', 'swedish', 'barge', 'stop', 'steer', 'queue', 'queue_keys', 'queue_voice', 'queue_edit', 'ptt', 'dictation', 'approval', 'approval_voice', 'enrol'];
const scenarios = wanted.length ? wanted : ALL;

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path) => (await fetch(`${base}${path}`)).json();

async function waitFor(predicate, timeoutMs, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}

/** Fire's own store of the box chosen in Voice settings (voice-preferences.tsx). */
const PIPELINE_KEY = 'switchboard:speech-pipeline';

/** One browser, one page, one fake mic. Records every voice-socket frame and request. `pipeline`: a box already chosen
 *  in Voice settings (Fire's stored preference), as a user who picked one has it. Fire's own settings are the same on
 *  every device (engine/fire_engine/fire_settings.py): the engine holds them and a page takes the engine's, so each
 *  scenario starts from the defaults there, with its box (or none: the default), as a fresh browser did. */
async function open(wav, { pipeline = null } = {}) {
  // A fresh browser: every shared setting an earlier scenario left (the voice mode, the box…) back to its default.
  const held = (await api('/api/settings/shared')).values ?? {};
  await fetch(`${base}/api/settings/shared`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ values: { ...Object.fromEntries(Object.keys(held).map((key) => [key, null])), [PIPELINE_KEY]: pipeline } }) });
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required'];
  if (wav) args.push(`--use-file-for-fake-audio-capture=${clips}/${wav}`);
  const browser = await launchTestBrowser(chromium, { headless: true, args });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
  const page = await context.newPage();
  if (pipeline) {
    await page.addInitScript(([key, box]) => {
      try { if (location.protocol.startsWith('http') && !window.localStorage.getItem(key)) window.localStorage.setItem(key, box); } catch {}
    }, [PIPELINE_KEY, pipeline]);
  }
  // When the page opened the mic: the fake file plays from there.
  await page.addInitScript(() => {
    // Companion notices the page receives on its one /api/events stream, which rides its stream socket (/api/streams).
    window.__notices = [];
    window.__queues = []; // Orca's queue as the engine forwards it (chat_queue)
    const WS = window.WebSocket;
    if (WS) {
      window.WebSocket = class extends WS {
        constructor(url, protocols) {
          super(url, protocols);
          if (new URL(url, location.href).pathname !== '/api/streams') return;
          const events = new Set(); // the ids the page gave its /api/events stream
          const send = this.send;
          this.send = (data) => {
            try {
              const f = JSON.parse(data);
              if (f.op === 'open' && new URL(f.url, location.href).pathname === '/api/events') events.add(f.id);
            } catch {}
            return send.call(this, data);
          };
          this.addEventListener('message', (m) => {
            try {
              const f = JSON.parse(m.data);
              if (f.type !== 'message' || !events.has(f.id)) return;
              const d = JSON.parse(f.data);
              if (d.event === 'hermes' && d.data?.type === 'notice') window.__notices.push(d.data);
              if (d.event === 'chat_queue') window.__queues.push(d);
            } catch {}
          });
        }
      };
    }
    const md = navigator.mediaDevices;
    if (!md) return; // about:blank
    const original = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      const stream = await original(c);
      window.__micOpenedAt = performance.now();
      return stream;
    };
  });
  const s = { browser, page, errors: [], warnings: [], requests: [], sent: [], received: [], sockets: [] };
  page.on('console', (m) => {
    // After endConversation the tab is about:blank (origin null, not a secure context): Chrome blocks that blank page's
    // own requests to the loopback page it left (the favicon, Private Network Access). Not the page's errors.
    if (m.type() === 'error' && !s.left) s.errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`);
    if (m.type() === 'warning') s.warnings.push(m.text());
  });
  page.on('pageerror', (e) => s.errors.push(`pageerror: ${e.message}`));
  page.on('request', (r) => s.requests.push(r.url()));
  page.on('websocket', (ws) => {
    s.sockets.push(ws.url());
    const at = () => Date.now();
    ws.on('framesent', (f) => {
      try { s.sent.push({ at: at(), url: ws.url(), data: JSON.parse(f.payload) }); } catch {}
    });
    ws.on('framereceived', (f) => {
      try {
        const data = JSON.parse(f.payload);
        if (data.event === 'media' || data.event === 'media_chunk') delete data.audio;
        s.received.push({ at: at(), url: ws.url(), data });
      } catch {}
    });
  });
  await page.goto(`${base}/`);
  await page.locator(PANEL_ROW).first().waitFor();
  return s;
}

async function selectThrowaway(s) {
  await idle(120000); // start every scenario on a quiet chat
  // Chats are picked from the Orca panel (the chat may be listed in Now and in its project)
  await s.page.locator(PANEL_ROW).first().click();
  await s.page.locator('.floor-conversation').waitFor({ timeout: 8000 });
  // Split panes: the pane opens at once and the lane follows it, so wait for the selection
  let health = await api('/api/health');
  for (let i = 0; i < 40 && health.selected !== THROWAWAY; i++) {
    await new Promise((r) => setTimeout(r, 200));
    health = await api('/api/health');
  }
  if (health.selected !== THROWAWAY) throw new Error(`server selected ${health.selected}, not the throwaway`);
  // ...and for the page to draw the connected chat (Fire's dock comes with it); checks that follow still assert it
  await s.page.locator('.se-control-dock').waitFor({ timeout: 8000 }).catch(() => {});
}

const got = (s, pred) => s.received.filter((f) => pred(f.data));
const out = (s, pred) => s.sent.filter((f) => pred(f.data));
const conv = (f) => !f.url.includes('voice-id-setup');
const userFinal = (d) => d.event === 'text' && d.role === 'user' && d.complete === true;

/** Orca's own record of the throwaway chat (through the companion's SSE snapshot). */
async function orcaItems() {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, { signal: controller.signal });
  const reader = response.body.getReader();
  let text = '';
  while (!text.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  controller.abort();
  const frame = JSON.parse(text.split('\n\n')[0].replace(/^data: /, ''));
  return frame.items ?? [];
}
const orcaUser = async (fragment) => (await orcaItems()).filter(
  (i) => i.kind === 'message' && i.role === 'user' && (i.text ?? '').toLowerCase().includes(fragment.toLowerCase()),
);
const orcaTurns = async () => (await orcaItems()).filter((i) => i.kind === 'turn');
const idle = async (ms = 120000) => waitFor(async () => (await api('/api/health')) && !(await chatWorking()), ms, 500);
async function chatWorking() {
  const response = await fetch(`${base}/api/events`);
  const reader = response.body.getReader();
  let text = '';
  while ((text.match(/\n\n/g) ?? []).length < 2) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.cancel().catch(() => {});
  const state = JSON.parse(text.split('\n\n')[1].replace(/^data: /, ''));
  return !!state.working;
}

/** Fire's dock has no "end" control (the orb tap mutes); leaving the page ends the session. */
async function endConversation(s) {
  s.left = true;
  await s.page.goto('about:blank');
  await sleep(400);
}

async function finish(s, label) {
  const foreign = s.requests.filter((u) => !u.startsWith(base) && !u.startsWith('data:'));
  const unexpected = s.errors.filter((e) => !(e.includes('403') && e.includes('/api/chats/select')));
  check(`${label}: no console errors`, unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
  check(`${label}: no request leaves the companion origin`, foreign.length === 0, foreign.slice(0, 3).join(', '));
  await s.browser.kill();
}

// ── scenarios ─────────────────────────────────────────────────────────────

const run = {
  async load() {
    const s = await open(null);
    // A fresh browser has no remembered chat, so nothing is chosen until a row is clicked
    check('load: no chat chosen on a fresh browser', (await s.page.locator('.floor-conversation').count()) === 0
      && (await s.page.locator('.fm-row[aria-current="true"]').count()) === 0);
    const rows = await s.page.locator('[data-session-id]').count();
    const selectable = await s.page.locator('[data-session-id]:not([aria-disabled="true"])').count();
    check('load: the Orca panel lists chats; only the allowlisted one is selectable', rows >= 1 && selectable >= 1
      && (await s.page.locator(`[data-session-id]:not([aria-disabled="true"]):not(${PANEL_ROW})`).count()) === 0,
      `${rows} rows, ${selectable} selectable`);
    // A chat outside the allowlist is refused by the real server.
    const refused = await s.page.evaluate(async (other) => (await fetch('/api/chats/select', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: other }),
    })).status, OTHER);
    check('load: server refuses a chat outside the allowlist (403)', refused === 403, String(refused));
    await selectThrowaway(s);
    check('load: Fire DOM landmark .se-control-dock', (await s.page.locator('.se-control-dock').count()) >= 1);
    check('load: transcript pane (.floor-conversation)', (await s.page.locator('.floor-conversation').count()) === 1);
    const pipelines = await api('/api/speech-pipelines');
    // v1's ears with the light voice: Nemotron Unified + Kitten is the default; every box from before stays listed.
    check('load: /api/speech-pipelines default kitten_unified_pvad', pipelines.default === 'kitten_unified_pvad',
      pipelines.pipelines.map((p) => p.id).join(','));
    check('load: every box still served is listed', ['unified_pvad',
      'parakeet_unified_pvad', 'chatterbox_parakeet_pvad'].every((id) => pipelines.pipelines.some((p) => p.id === id)));
    check('load: nobody picked here, so nothing is stored for the user',
      (await s.page.evaluate((key) => window.localStorage.getItem(key), PIPELINE_KEY)) === null);
    await s.page.getByRole('button', { name: 'Voice settings' }).click();
    // The voice boxes' list stands in Fire's "Speech pipeline" card's place and the card stays in the
    // page, hidden (voice-boxes.css): the list is what shows, and the card still names Fire's pipeline. Waiting for the
    // card's label to be visible only passed when it won the race against the swap.
    const boxes = await s.page.locator('.fm-voice-boxes-host').getByText('Nemotron Unified').first().waitFor({ timeout: 4000 })
      .then(() => true, () => false);
    const card = await s.page.locator("[data-fm-replaced='voice-boxes']").getByText('Nemotron Unified + pVAD').count();
    check('load: voice settings shows the voice boxes in the Speech pipeline card\'s place', boxes && card >= 1,
      `boxes ${boxes}, hidden card ${card}`);
    const chosen = (await s.page.locator('.fm-voice-boxes-host .fm-voice-box-pick[aria-pressed="true"] .fm-voice-box-name')
      .allInnerTexts()).map((t) => t.trim()).join(' + ');
    // The default box is Unified + Kitten, and a row is marked chosen only once its box is installed (VoiceBoxes.tsx
    // aria-pressed = selected && installed), so a machine that has not downloaded Kitten shows only the ears marked.
    const served = await api('/api/voice-boxes');
    const defaults = served.boxes.filter((b) => b.selected);
    check('load: the default box is Nemotron Unified + KittenTTS 2 mini',
      defaults.map((b) => b.label).join(' + ') === 'Nemotron Unified + KittenTTS 2 mini', defaults.map((b) => b.label).join(' + '));
    check('load: on a fresh browser Voice settings marks the default box\'s installed rows chosen',
      chosen === defaults.filter((b) => b.installed).map((b) => b.label).join(' + '), chosen);
    await s.page.keyboard.press('Escape');
    // A pick already stored (Parakeet (newest) + Chatterbox) is kept across a reload, against the real catalog.
    await s.page.evaluate((key) => window.localStorage.setItem(key, 'chatterbox_parakeet_pvad'), PIPELINE_KEY);
    await s.page.reload();
    await s.page.locator(PANEL_ROW).first().waitFor();
    await waitFor(() => s.requests.filter((u) => u.endsWith('/api/speech-pipelines')).length >= 2, 8000);
    await sleep(500);
    check("load: a pick already stored (Parakeet (newest) + Chatterbox) is kept, not moved to the new default",
      (await s.page.evaluate((key) => window.localStorage.getItem(key), PIPELINE_KEY)) === 'chatterbox_parakeet_pvad');
    const paths = [...new Set(s.requests.filter((u) => u.startsWith(`${base}/api/`)).map((u) => new URL(u).pathname))];
    check('load: the allowlisted door skips the notifications socket',
      !s.sockets.some((u) => new URL(u).pathname === '/api/notifications/socket'));
    console.log('  api paths:', paths.join(' '));
    await finish(s, 'load');
  },

  /** Conversation mode: the spoken question reaches Orca, the reply streams back and is spoken. */
  async conversation() {
    const s = await open('ask.wav');
    await selectThrowaway(s);
    const before = (await orcaUser('capital of France')).length;
    await s.page.getByRole('button', { name: 'Start conversation' }).click();
    const opened = await waitFor(() => s.sockets.find((u) => u.includes(`conversation_id=${THROWAWAY}`)), 8000);
    check('conversation: voice socket dials the selected chat with the default box, kitten_unified_pvad',
      opened && opened.includes('speech_pipeline=kitten_unified_pvad'), opened?.replace(/^.*\?/, '?'));
    const auto = await waitFor(() => got(s, (d) => d.event === 'dispatch_state' && d.mode === 'auto').length, 8000);
    check('conversation: dispatch auto acknowledged', auto);
    const heard = await waitFor(() => got(s, (d) => d.event === 'speech_start').length, 15000);
    check('conversation: server VAD speech_start', heard);
    const final = await waitFor(() => got(s, (d) => userFinal(d) && /capital of France/i.test(d.text ?? ''))[0], 25000);
    check('conversation: committed user text', final, JSON.stringify(final?.data.text));
    check('conversation: Nemotron Unified heard it (its worker is the one warm)',
      (await api('/api/health')).warm?.unified_pvad === 'ready', JSON.stringify((await api('/api/health')).warm));
    const partial = got(s, (d) => d.event === 'text' && d.role === 'user' && d.partial === true).length;
    check('conversation: partial transcript frames', partial >= 1, `x${partial}`);
    const recorded = await waitFor(async () => (await orcaUser('capital of France')).length > before, 20000, 400);
    check('conversation: the utterance reached the Orca chat (user item)', recorded);
    const reply = await waitFor(() => got(s, (d) => d.event === 'hermes' && d.data?.type === 'text').length, 60000);
    check('conversation: reply text streams back (hermes text)', reply);
    const media = await waitFor(() => got(s, (d) => d.event === 'media' || d.event === 'media_start')[0], 60000);
    check('conversation: playback media frames arrive', media, media && `mime=${media.data.mime} generation=${media.data.generation}`);
    await waitFor(() => got(s, (d) => d.event === 'output_end').length, 60000);
    check('conversation: output_end', got(s, (d) => d.event === 'output_end').length >= 1);
    const shown = await s.page.waitForFunction(() => /paris/i.test(document.body.innerText), null, { timeout: 20000 })
      .then(() => true, () => false);
    check('conversation: the reply shows on the page', shown);
    // Audio replay (an observation, not a check): Fire's speech controls under the replies.
    const controls = await s.page.locator('[aria-label="Message speech controls"]')
      .evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.innerText).join(' ').trim()));
    console.log(`OBSERVE conversation: ${controls.length} speech control row(s) ${JSON.stringify(controls)}`);
    const turns = await orcaTurns();
    check('conversation: Orca turn ended success', turns.at(-1)?.turn?.outcome === 'success' || turns.at(-1)?.turn?.state === 'completed',
      JSON.stringify(turns.at(-1)?.turn));
    // Orca reports context after the first turn. The readout lives beside the model slot.
    check('conversation: context wheel from Orca in the composer', await s.page.locator('.se-control-dock .fm-context-wheel')
      .waitFor({ timeout: 15000 }).then(() => true, () => false));
    await endConversation(s);
    await finish(s, 'conversation');
  },

  /** v1's ears: a Swedish chat on Nemotron Unified's box is heard by Whisper, with no setting for the
   *  user: the box chosen stays the same, the chat's language picks the ears. Chatterbox speaks the reply (Kokoro speaks
   *  no Swedish). The question is macOS's Swedish voice (test_e2e.py makes ask_sv.wav). */
  async swedish() {
    if (!fs.existsSync(`${clips}/ask_sv.wav`)) {
      check("swedish: macOS's Swedish voice (Alva) made the clip", false, 'no ask_sv.wav');
      return;
    }
    const BOX = 'chatterbox_unified_pvad';
    const s = await open('ask_sv.wav', { pipeline: BOX });
    await selectThrowaway(s);
    const speech = (body) => s.page.evaluate(async ([chat, box, b]) => (await fetch(`/api/chats/${chat}/speech?pipeline=${box}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
    })).json(), [THROWAWAY, BOX, body]);
    try {
      const set = await speech({ scope: 'chat', language: 'sv' });
      check('swedish: the chat in Swedish is heard on Whisper\'s box, the box chosen unchanged',
        set.ok && set.language === 'sv' && set.pipeline === 'chatterbox_whisper_pvad', JSON.stringify({ ok: set.ok, pipeline: set.pipeline, error: set.error }));
      const before = (await orcaUser('Frankrike')).length;
      await s.page.getByRole('button', { name: 'Start conversation' }).click();
      const opened = await waitFor(() => s.sockets.find((u) => u.includes(`conversation_id=${THROWAWAY}`)), 8000);
      check('swedish: the voice socket dials the box chosen in Voice settings', opened && opened.includes(`speech_pipeline=${BOX}`),
        opened?.replace(/^.*\?/, '?'));
      const whisper = await waitFor(async () => (await api('/api/health')).warm?.whisper_pvad === 'ready', 120000, 500);
      check('swedish: Whisper is loaded for it', whisper, JSON.stringify((await api('/api/health')).warm));
      const final = await waitFor(() => got(s, userFinal)[0], 90000);
      const words = final?.data.text ?? '';
      check('swedish: committed user text is the Swedish question, word for word where it counts',
        /huvudstad/i.test(words) && /frankrike/i.test(words), JSON.stringify(words));
      const recorded = await waitFor(async () => (await orcaUser('Frankrike')).length > before, 20000, 400);
      check('swedish: the utterance reached the Orca chat (user item)', recorded);
      const reply = await waitFor(() => got(s, (d) => d.event === 'hermes' && d.data?.type === 'text').length, 90000);
      check('swedish: reply text streams back', reply);
      const media = await waitFor(() => got(s, (d) => d.event === 'media' || d.event === 'media_start')[0], 240000);
      check('swedish: the reply is spoken (Chatterbox, in Swedish)', media, media && `mime=${media.data.mime}`);
      await waitFor(() => got(s, (d) => d.event === 'output_end').length, 120000);
    } finally {
      await speech({ scope: 'chat', language: 'en' }).catch(() => null); // the scenarios after this one are in English
    }
    await endConversation(s);
    await finish(s, 'swedish');
  },

  /** Barge-in: speech during playback stops this generation's audio; the Orca turn carries on. */
  async barge() {
    const s = await open('barge.wav');
    await selectThrowaway(s);
    await s.page.getByRole('button', { name: 'Start conversation' }).click();
    const final = await waitFor(() => got(s, userFinal)[0], 30000);
    check('barge: committed the long-reply question', final, JSON.stringify(final?.data.text));
    const firstMedia = await waitFor(() => got(s, (d) => d.event === 'media' || d.event === 'media_start')[0], 60000);
    check('barge: reply is speaking (media)', firstMedia, `generation=${firstMedia?.data.generation}`);
    const barge = await waitFor(() => out(s, (d) => d.event === 'stop' && d.target === 'playback' && d.source === 'barge')[0], 40000);
    check('barge: the page sends stop target=playback on speech over the reply', barge, JSON.stringify(barge?.data));
    if (barge && firstMedia) {
      const gen = firstMedia.data.generation;
      await sleep(4000);
      const late = got(s, (d) => (d.event === 'media' || d.event === 'media_start') && d.generation === gen)
        .filter((f) => f.at > barge.at + 600);
      check('barge: no media of the barged generation afterwards', late.length === 0, `late x${late.length}`);
    }
    const cancelled = s.requests.some((u) => u.endsWith('/api/cancel'));
    check('barge: stop speech never cancels the work (no /api/cancel)', !cancelled);
    await idle(120000);
    const turns = await orcaTurns();
    const outcomes = turns.slice(-2).map((t) => `${t.turn?.state}/${t.turn?.outcome}`);
    check('barge: the Orca turn still completed', outcomes.some((o) => o.includes('success') || o.startsWith('completed')), outcomes.join(' '));
    await endConversation(s);
    await finish(s, 'barge');
  },

  /** "Stop audio" (speech only) and the composer Stop (the work) are different verbs. */
  async stop() {
    const s = await open('barge.wav');
    await selectThrowaway(s);
    await s.page.getByRole('button', { name: 'Start conversation' }).click();
    await waitFor(() => got(s, userFinal)[0], 30000);
    const media = await waitFor(() => got(s, (d) => d.event === 'media' || d.event === 'media_start')[0], 60000);
    check('stop: reply is speaking', media);
    const stopAudio = s.page.getByRole('button', { name: 'Stop audio' });
    const visible = await stopAudio.waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('stop: "Stop audio" action shows while the reply speaks', visible);
    if (visible) {
      const n = s.sent.length;
      await stopAudio.click();
      const sent = await waitFor(() => s.sent.slice(n).find((f) => f.data.event === 'stop' || f.data.event === 'interrupt'), 3000);
      check('stop: Stop audio sends a speech-only stop', sent, JSON.stringify(sent?.data));
      check('stop: Stop audio does not call /api/cancel', !s.requests.some((u) => u.endsWith('/api/cancel')));
    }
    // Now the work: a typed turn with voice off (POST /api/turn), then the composer Stop.
    await s.page.reload();
    await s.page.locator(PANEL_ROW).first().waitFor();
    check('stop: a reload comes back to the last chat', await s.page.locator('.floor-conversation').waitFor({ timeout: 8000 }).then(() => true, () => false));
    await selectThrowaway(s);
    await idle(120000);
    const turnPost = s.page.waitForRequest((r) => r.url().endsWith('/api/turn'), { timeout: 8000 }).catch(() => null);
    const textarea = s.page.locator('textarea.se-composer-textarea');
    await textarea.fill('Without using any tools, write the numbers from one to two hundred in words, comma separated.');
    await textarea.press('Enter');
    check('stop: typed text with voice off goes through POST /api/turn', await turnPost);
    const working = await waitFor(() => chatWorking(), 20000, 300);
    check('stop: the typed turn is working in Orca', working);
    const stopWork = s.page.getByRole('button', { name: 'Stop current turn' });
    const ready = await stopWork.waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('stop: composer Stop button present while working', ready);
    const cancelBody = s.page.waitForRequest((r) => r.url().endsWith('/api/cancel'), { timeout: 8000 }).catch(() => null);
    const cancelResp = s.page.waitForResponse((r) => r.url().endsWith('/api/cancel'), { timeout: 8000 }).catch(() => null);
    if (ready) await stopWork.click();
    const req = await cancelBody;
    const resp = await cancelResp;
    const body = req ? JSON.parse(req.postData() || '{}') : null;
    check('stop: Stop posts Fire\'s body {endpoint, conversationId, turnId}',
      body && body.conversationId === THROWAWAY && typeof body.turnId === 'string' && typeof body.endpoint === 'string', JSON.stringify(body));
    const respBody = resp ? await resp.json().catch(() => null) : null;
    check('stop: /api/cancel 200 {cancelled:true}', resp?.status() === 200 && respBody?.cancelled === true, `${resp?.status()} ${JSON.stringify(respBody)}`);
    const ended = await waitFor(async () => {
      const t = (await orcaTurns()).at(-1)?.turn;
      return t && (t.outcome === 'cancellation' || t.state === 'interrupted') ? t : null;
    }, 15000, 400);
    check('stop: Orca turn ended interrupted/cancellation', ended, JSON.stringify(ended));
    const notice = await s.page.getByText(/Stopped\. The turn was cancelled\./i).first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('stop: Fire\'s "Stopped. The turn was cancelled." notice', notice);
    await finish(s, 'stop');
  },

  /** Typed words while the chat is working go into the running turn (Fire's steer notice). */
  /**
   * Words typed while the chat works (emulate Orca). With Orca's follow-up setting on (its
   * default), they wait as Orca's queued card and go as the next prompt once the turn ends; the alternate
   * (`steer: true`, Orca's Cmd/Ctrl+Enter) goes into the running turn at once, with Fire's steer notice.
   */
  async steer() {
    const s = await open(null);
    await selectThrowaway(s);
    const textarea = s.page.locator('textarea.se-composer-textarea');
    const long = 'Without using any tools, write the numbers from one to one hundred in words, comma separated.';
    await textarea.fill(long);
    await textarea.press('Enter');
    const working = await waitFor(() => chatWorking(), 20000, 200);
    check('steer: first typed turn is working', working);
    const resp = s.page.waitForResponse(
      (r) => r.url().endsWith('/api/turn') && (r.request().postData() ?? '').includes('finish with the word done'),
      { timeout: 8000 },
    ).catch(() => null);
    await textarea.fill('Then finish with the word done.');
    await textarea.press('Enter');
    const r = await resp;
    const body = r ? await r.json().catch(() => null) : null;
    check('steer: POST /api/turn answers Orca\'s queued card', body?.ok === true && typeof body?.queued?.messageId === 'string', JSON.stringify(body));
    const carded = await waitFor(() => s.page.evaluate((id) => window.__queues.some((q) => (q.queuedMessages ?? []).some((m) => m.messageId === id)), body?.queued?.messageId), 8000);
    check('steer: the page receives Orca\'s queue over /api/events (chat_queue)', carded);
    const recorded = await waitFor(async () => (await orcaUser('finish with the word done')).length > 0, 120000, 500);
    check('steer: Orca sends the queued words once the turn ends', recorded);
    await idle(120000);
    // The alternate: into the running turn at once.
    await textarea.fill(long);
    await textarea.press('Enter');
    await waitFor(() => chatWorking(), 20000, 200);
    const steered = await s.page.evaluate(async () => {
      const response = await fetch('/api/turn', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Then say finished.', steer: true }) });
      return response.json().catch(() => null);
    });
    check('steer: the alternate (steer: true) answers Fire\'s steer notice', steered?.notice?.code === 'steer' && steered?.notice?.delivered === true, JSON.stringify(steered?.notice));
    await idle(120000);
    await finish(s, 'steer');
  },

  /**
   * Orca's queued card on the page: words typed while the chat works show as the card at the end of the
   * transcript, below the latest turn and in view above the dock (in the transcript space, not the dock's
   * state row); its Delete removes them unsent; its Steer sends them into the running turn at once, and the card leaves.
   */
  async queue() {
    const s = await open(null);
    await selectThrowaway(s);
    const pane = s.page.locator('[data-tab-group-id][data-focused]');
    const textarea = pane.locator('textarea.se-composer-textarea');
    const cardOf = (words) => pane.locator('.fm-queue-card').filter({ hasText: words });
    await textarea.fill('Without using any tools, write the numbers from one to two hundred in words, comma separated.');
    await textarea.press('Enter');
    check('queue: the first typed turn is working', await waitFor(() => chatWorking(), 20000, 200));
    await textarea.fill('Then finish with the word done.');
    await textarea.press('Enter');
    const shown = await cardOf('finish with the word done').first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    const place = await s.page.evaluate(() => {
      const root = document.querySelector('[data-tab-group-id][data-focused]');
      const queue = root?.querySelector('.fm-queue');
      const dock = root?.querySelector('.se-control-dock');
      if (!queue || !dock) return null;
      const content = queue.closest('.compact-transcript-content');
      const latest = [...(content?.querySelectorAll('[data-rail-item]') ?? [])].at(-1);
      const box = queue.getBoundingClientRect();
      return { inTranscript: !!content && !!queue.closest('section'),
        last: !!content && content.lastElementChild === queue.closest('.fm-queue-region'),
        belowLatest: !!latest && latest.getBoundingClientRect().bottom <= box.top + 1,
        before: !!(queue.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING),
        above: box.bottom <= dock.getBoundingClientRect().top + 1,
        head: queue.querySelector('.fm-queue-head')?.textContent?.replace(/\s+/g, '') };
    });
    check('queue: Orca\'s queued card shows at the end of the transcript, below the latest turn and in view above the dock, under "Queued · 1"',
      shown && place?.inTranscript && place?.last && place?.belowLatest && place?.before && place?.above && place?.head === 'Queued·1', JSON.stringify(place));
    // A second card, deleted: it leaves the page and never reaches Orca.
    await textarea.fill('Also say goodbye in French.');
    await textarea.press('Enter');
    const second = await cardOf('goodbye in French').first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    const deleted = s.page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().includes('/queue/'), { timeout: 8000 }).catch(() => null);
    await cardOf('goodbye in French').getByRole('button', { name: 'Delete' }).click();
    const del = await deleted;
    const gone = await cardOf('goodbye in French').waitFor({ state: 'detached', timeout: 10000 }).then(() => true, () => false);
    check('queue: Delete removes a queued card', second && del?.status() === 200 && gone, `${del?.status()}`);
    // Steer: into the running turn at once.
    const steerButton = cardOf('finish with the word done').getByRole('button', { name: 'Steer' });
    const label = await steerButton.getAttribute('title').catch(() => null);
    const sent = s.page.waitForResponse((r) => r.request().method() === 'POST' && /\/queue\/[^/]+\/send$/.test(r.url()), { timeout: 8000 }).catch(() => null);
    const stillWorking = await chatWorking();
    await steerButton.click();
    const steer = await sent;
    check('queue: Steer ("Submit without interrupting the model") while the turn runs', stillWorking && steer?.status() === 200
      && (label ?? '').startsWith('Submit without interrupting the model'), `${steer?.status()} working=${stillWorking} title=${label}`);
    const left = await cardOf('finish with the word done').waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false);
    check('queue: the steered card leaves the queue', left);
    const recorded = await waitFor(async () => (await orcaUser('finish with the word done')).length > 0, 60000, 500);
    check('queue: Orca has the steered words', recorded);
    await idle(120000);
    check('queue: the deleted words never reached Orca', (await orcaUser('goodbye in French')).length === 0);
    check('queue: no card is left once the chat is idle', (await pane.locator('.fm-queue-card').count()) === 0);
    await finish(s, 'queue');
  },

  /**
   * Orca's shortcuts on Fire's composer: while the chat works, Cmd/Ctrl+Enter steers the words in at once
   * (no card); Cmd/Ctrl+Shift+Enter on the composer steers the head card. Plain Enter queues (the queue scenario).
   * From anywhere: with focus off the composer, Cmd/Ctrl+Enter steers the head card too, and the
   * composer's own words stay there, unsent.
   */
  async queue_keys() {
    const s = await open(null);
    await selectThrowaway(s);
    const mod = await s.page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control'));
    const pane = s.page.locator('[data-tab-group-id][data-focused]');
    const textarea = pane.locator('textarea.se-composer-textarea');
    const cardOf = (words) => pane.locator('.fm-queue-card').filter({ hasText: words });
    await textarea.fill('Without using any tools, write the numbers from one to two hundred in words, comma separated.');
    await textarea.press('Enter');
    check('queue_keys: the first typed turn is working', await waitFor(() => chatWorking(), 20000, 200));
    const turn = s.page.waitForResponse((r) => r.url().endsWith('/api/turn') && (r.request().postData() ?? '').includes('say finished'), { timeout: 8000 }).catch(() => null);
    await textarea.fill('Then say finished.');
    await textarea.press(`${mod}+Enter`);
    const r = await turn;
    const sentBody = r ? JSON.parse(r.request().postData() ?? '{}') : null;
    const answer = r ? await r.json().catch(() => null) : null;
    await sleep(1500);
    check(`queue_keys: ${mod}+Enter steers at once (POST /api/turn {steer: true}, Fire's steer notice), no card`,
      sentBody?.steer === true && answer?.notice?.code === 'steer' && answer?.notice?.delivered === true
      && (await cardOf('say finished').count()) === 0 && (await textarea.inputValue()) === '',
      `${JSON.stringify(sentBody)} -> ${JSON.stringify(answer?.notice)}, draft ${JSON.stringify(await textarea.inputValue())}`);
    await textarea.fill('Then finish with the word done.');
    await textarea.press('Enter');
    const carded = await cardOf('finish with the word done').first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    const sent = s.page.waitForResponse((resp) => resp.request().method() === 'POST' && /\/queue\/[^/]+\/send$/.test(resp.url()), { timeout: 8000 }).catch(() => null);
    await textarea.fill('a draft that stays');
    await textarea.press(`${mod}+Shift+Enter`);
    const steer = await sent;
    const left = await cardOf('finish with the word done').waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false);
    check(`queue_keys: ${mod}+Shift+Enter steers the head card; the draft stays`, carded && steer?.status() === 200 && left
      && (await textarea.inputValue()) === 'a draft that stays', JSON.stringify({ carded, status: steer?.status(), left, draft: await textarea.inputValue() }));
    // From outside the composer: a card, the composer holding words of its own, focus on the page, the chord.
    await textarea.fill('Then also say thank you.');
    await textarea.press('Enter');
    const carded2 = await cardOf('also say thank you').first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    await textarea.fill('words that stay in the composer');
    await textarea.evaluate((node) => node.blur());
    const focus = await s.page.evaluate(() => document.activeElement?.tagName ?? null);
    const working = await chatWorking();
    const turnsBefore = s.requests.filter((u) => u.endsWith('/api/turn')).length;
    const sent2 = s.page.waitForResponse((resp) => resp.request().method() === 'POST' && /\/queue\/[^/]+\/send$/.test(resp.url()), { timeout: 8000 }).catch(() => null);
    await s.page.keyboard.press(`${mod}+Enter`);
    const steer2 = await sent2;
    const left2 = await cardOf('also say thank you').waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false);
    check(`queue_keys: ${mod}+Enter with focus off the composer steers the head card; the composer's words stay unsent`,
      carded2 && focus === 'BODY' && steer2?.status() === 200 && left2 && (await textarea.inputValue()) === 'words that stay in the composer'
      && s.requests.filter((u) => u.endsWith('/api/turn')).length === turnsBefore,
      JSON.stringify({ focus, working, carded: carded2, left: left2, status: steer2?.status(), draft: await textarea.inputValue() }));
    await textarea.fill('');
    await idle(120000);
    await finish(s, 'queue_keys');
  },

  /**
   * A spoken utterance while the chat works: Orca holds it as a queued card, and it shows once, as the
   * card, not also as a heard row; once Orca sends it, its own user row shows it, once.
   */
  async queue_voice() {
    const s = await open('ask.wav');
    await selectThrowaway(s);
    const pane = s.page.locator('[data-tab-group-id][data-focused]');
    const textarea = pane.locator('textarea.se-composer-textarea');
    await textarea.fill('Without using any tools, write the numbers from one to three hundred in words, comma separated.');
    await textarea.press('Enter');
    check('queue_voice: the first typed turn is working', await waitFor(() => chatWorking(), 20000, 200));
    // The conversation scenario asks the same question, so earlier rows may hold these words: count from here.
    const count = () => s.page.evaluate(() => {
      const root = document.querySelector('[data-tab-group-id][data-focused]');
      const matchingRows = (selector) => [...(root?.querySelectorAll(selector) ?? [])]
        .filter((row) => /capital of France/i.test(row.textContent ?? '')).length;
      return { inQueue: matchingRows('.fm-queue-card-line'), elsewhere: matchingRows('[data-rail-item]') };
    });
    const base = await count();
    const sentBefore = (await orcaUser('capital of France')).length;
    await s.page.getByRole('button', { name: 'Start conversation' }).click();
    const final = await waitFor(() => got(s, userFinal).find((f) => /capital/i.test(f.data.text ?? '')), 30000);
    const card = await pane.locator('.fm-queue-card').filter({ hasText: /capital of France/i }).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
    await sleep(800);
    const whileQueued = await count();
    // QUEUE_SHOTS=<dir> keeps the pane while the words are queued (the before/after sheet).
    if (process.env.QUEUE_SHOTS) await pane.screenshot({ path: `${process.env.QUEUE_SHOTS}/queue-voice-queued.png` }).catch(() => {});
    check('queue_voice: the spoken words show once, as the queued card (no heard row)', final && card && whileQueued.inQueue === 1
      && whileQueued.elsewhere === base.elsewhere, `${JSON.stringify(final?.data?.text)} ${JSON.stringify(whileQueued)} before ${JSON.stringify(base)}`);
    const sentByOrca = await waitFor(async () => (await orcaUser('capital of France')).length > sentBefore, 180000, 1000);
    await sleep(1500);
    const after = await count();
    if (process.env.QUEUE_SHOTS) await pane.screenshot({ path: `${process.env.QUEUE_SHOTS}/queue-voice-sent.png` }).catch(() => {});
    check('queue_voice: once Orca sends them, its own row shows them, once', sentByOrca && after.inQueue === 0
      && after.elsewhere === base.elsewhere + 1, `${JSON.stringify(after)} before ${JSON.stringify(base)}`);
    await idle(120000);
    await endConversation(s);
    await finish(s, 'queue_voice');
  },

  /**
   * Orca's reorder and edit in place: two cards queued while the chat works; Up on the second card's grip
   * moves it to the head (Orca's queue order follows); "More actions" → "Edit message" opens the editor on its text,
   * and Save changes the card in Orca's queue; then both are deleted, so nothing is sent.
   */
  async queue_edit() {
    const s = await open(null);
    await selectThrowaway(s);
    const pane = s.page.locator('[data-tab-group-id][data-focused]');
    const textarea = pane.locator('textarea.se-composer-textarea');
    const cardOf = (words) => pane.locator('.fm-queue-card').filter({ hasText: words });
    const queueOrder = () => s.page.evaluate(() => {
      const last = [...window.__queues].reverse().find(Boolean);
      return (last?.queuedMessages ?? []).slice().sort((a, b) => a.position - b.position)
        .map((m) => (m.body?.blocks ?? []).map((b) => b.text ?? '').join(' '));
    });
    await textarea.fill('Without using any tools, write the numbers from one to three hundred in words, comma separated.');
    await textarea.press('Enter');
    check('queue_edit: the first typed turn is working', await waitFor(() => chatWorking(), 20000, 200));
    await textarea.fill('First queued: say alpha.');
    await textarea.press('Enter');
    await cardOf('say alpha').first().waitFor({ timeout: 10000 });
    await textarea.fill('Second queued: say beta.');
    await textarea.press('Enter');
    await cardOf('say beta').first().waitFor({ timeout: 10000 });
    const moved = s.page.waitForResponse((r) => r.request().method() === 'POST' && /\/queue\/[^/]+\/move$/.test(r.url()), { timeout: 8000 }).catch(() => null);
    const grip = cardOf('say beta').getByRole('button', { name: 'Reorder message' });
    await cardOf('say beta').hover();
    await grip.focus();
    await grip.press('ArrowUp');
    const move = await moved;
    const reordered = await waitFor(async () => {
      const order = await queueOrder();
      return order.length === 2 && /beta/.test(order[0]) && /alpha/.test(order[1]) ? order : null;
    }, 10000, 200);
    const shown = await pane.locator('.fm-queue-card-line').allInnerTexts();
    check('queue_edit: Up on the grip moves the card to the head, in Orca\'s queue and on the page', move?.status() === 200 && reordered
      && /beta/.test(shown[0] ?? '') && /alpha/.test(shown[1] ?? ''), `${move?.status()} ${JSON.stringify(reordered)} ${JSON.stringify(shown)}`);
    const held = s.page.waitForResponse((r) => r.request().method() === 'POST' && /\/queue\/[^/]+\/edit$/.test(r.url()), { timeout: 8000 }).catch(() => null);
    await cardOf('say alpha').getByRole('button', { name: 'More actions' }).click();
    await s.page.getByRole('menuitem', { name: 'Edit message' }).click();
    const lease = await held;
    const leaseBody = lease ? await lease.json().catch(() => null) : null;
    const field = pane.locator('.fm-queue-editor-field');
    await field.waitFor({ timeout: 8000 });
    const before = await field.inputValue();
    check('queue_edit: Edit message opens Orca\'s editor on the card\'s text, with Orca\'s lease held', before === 'First queued: say alpha.'
      && leaseBody?.status === 'held', `${JSON.stringify(leaseBody)} ${JSON.stringify(before)}`);
    await s.page.waitForFunction(() => !document.querySelector('.fm-queue-editor-field')?.disabled, null, { timeout: 8000 }).catch(() => {});
    await field.fill('First queued: say gamma.');
    const saved = s.page.waitForResponse((r) => r.request().method() === 'PUT' && /\/queue\/[^/]+$/.test(r.url()), { timeout: 8000 }).catch(() => null);
    await pane.getByRole('button', { name: 'Save' }).click();
    const save = await saved;
    const saveBody = save ? await save.json().catch(() => null) : null;
    const edited = await waitFor(async () => ((await queueOrder()).some((t) => /say gamma/.test(t)) ? true : null), 10000, 200);
    const onPage = await cardOf('say gamma').first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('queue_edit: Save changes the card in Orca\'s queue and on the page; the editor closes', saveBody?.status === 'updated' && edited && onPage
      && (await pane.locator('.fm-queue-editor-field').count()) === 0, JSON.stringify(saveBody));
    // Leave nothing queued: both cards are deleted, so the chat sends neither.
    for (const words of ['say beta', 'say gamma']) {
      await cardOf(words).getByRole('button', { name: 'Delete' }).click().catch(() => {});
      await cardOf(words).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
    }
    await idle(120000);
    check('queue_edit: the deleted cards never reached Orca', (await orcaUser('say beta')).length === 0 && (await orcaUser('say gamma')).length === 0
      && (await orcaUser('say alpha')).length === 0);
    await finish(s, 'queue_edit');
  },

  /** Push to talk: orb hold routes the mic; release sends flush; one turn reaches Orca. */
  async ptt() {
    const s = await open('ptt.wav');
    await selectThrowaway(s);
    await idle(60000);
    const before = (await orcaUser('pineapple')).length;
    await s.page.getByRole('button', { name: 'Start conversation' }).click();
    await waitFor(() => got(s, (d) => d.event === 'dispatch_state').length, 8000);
    await s.page.getByRole('button', { name: 'Push to talk', exact: true }).click();
    const release = await waitFor(() => got(s, (d) => d.event === 'dispatch_state' && d.mode === 'release').length, 5000);
    check('ptt: mode rail -> dispatch release acknowledged', release);
    const micAt = await s.page.evaluate(() => window.__micOpenedAt ?? null);
    const now = await s.page.evaluate(() => performance.now());
    // The words start 6 s after the mic opened; hold from 1 s before until well after.
    await sleep(Math.max(0, micAt + 5000 - now));
    const orb = s.page.locator('button.se-voice-orb');
    const box = await orb.boundingBox();
    const mediaBefore = out(s, (d) => d.event === 'media').length;
    await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await s.page.mouse.down();
    await sleep(6000);
    await s.page.mouse.up();
    const mediaDuring = out(s, (d) => d.event === 'media').length - mediaBefore;
    check('ptt: mic media flows during the hold', mediaDuring > 50, `media x${mediaDuring}`);
    const flush = await waitFor(() => out(s, (d) => d.event === 'flush')[0], 3000);
    check('ptt: release sends flush', flush, JSON.stringify(flush?.data));
    const receipt = await waitFor(() => got(s, (d) => d.event === 'flush_complete')[0], 15000);
    check('ptt: server answers flush_complete', receipt, JSON.stringify(receipt?.data));
    const final = await waitFor(() => got(s, userFinal)[0], 15000);
    check('ptt: committed user text on release', final, JSON.stringify(final?.data.text));
    // Live words: a hold shows its words while it is spoken, a tentative tail first, and its last line before
    // the final is settled (no tail).
    const partials = got(s, (d) => d.event === 'text' && d.role === 'user' && d.partial === true);
    check('ptt: the hold\'s words are live (a tentative tail while held, settled before the final)',
      partials.some((f) => f.data.tentative) && partials.length > 0 && !partials.at(-1).data.tentative,
      `x${partials.length}, ${partials.filter((f) => f.data.tentative).length} with a tail`);
    const recorded = await waitFor(async () => (await orcaUser('pineapple')).length > before, 20000, 400);
    check('ptt: the held utterance reached Orca', recorded);
    await waitFor(() => got(s, (d) => d.event === 'media' || d.event === 'media_start').length, 60000);
    check('ptt: the reply is spoken (media)', got(s, (d) => d.event === 'media' || d.event === 'media_start').length >= 1);
    await idle(60000);
    await endConversation(s);
    await finish(s, 'ptt');
  },

  /** Dictation: finals fill the composer, nothing is sent until Enter (text_input). */
  async dictation() {
    const s = await open('dictate.wav');
    await selectThrowaway(s);
    await idle(60000);
    const before = (await orcaUser('banana')).length;
    await s.page.getByRole('button', { name: 'Start conversation' }).click();
    await waitFor(() => got(s, (d) => d.event === 'dispatch_state').length, 8000);
    await s.page.getByRole('button', { name: 'Dictation', exact: true }).click();
    const manual = await waitFor(() => got(s, (d) => d.event === 'dispatch_state' && d.mode === 'manual').length, 5000);
    check('dictation: mode rail -> dispatch manual acknowledged', manual);
    const final = await waitFor(() => got(s, userFinal)[0], 30000);
    check('dictation: committed transcript', final, JSON.stringify(final?.data.text));
    await sleep(2500);
    const sentEarly = (await orcaUser('banana')).length > before;
    check('dictation: nothing reaches Orca before Send', !sentEarly);
    const textarea = s.page.locator('textarea.se-composer-textarea');
    const drafted = await waitFor(async () => {
      const v = await textarea.inputValue();
      return /banana/i.test(v) ? v : null;
    }, 5000);
    check('dictation: the transcript fills the composer', drafted, JSON.stringify(drafted));
    await textarea.press('Enter');
    const typed = await waitFor(() => out(s, (d) => d.event === 'text_input')[0], 4000);
    check('dictation: Enter sends text_input on the voice socket', typed, JSON.stringify(typed?.data.text));
    const recorded = await waitFor(async () => (await orcaUser('banana')).length > before, 20000, 400);
    check('dictation: the dictated text reached Orca', recorded);
    await idle(60000);
    await endConversation(s);
    await finish(s, 'dictation');
  },

  /**
   * A tool approval in the throwaway chat, answered by tap on the approval card. The card is Orca's
   * approval card in the inter-agent card's language, the transcript's newest item (before any queued messages), and
   * the dock stays anchored when it comes; it keeps Fire's consent card's mark and behaviour.
   */
  async approval() {
    const s = await open(null);
    await selectThrowaway(s);
    await idle(60000);
    const textarea = s.page.locator('textarea.se-composer-textarea');
    // The composer changes height as the turn controls settle. The dock's
    // bottom edge is the anchor that an approval in the transcript must keep.
    const dockBottom = () => s.page.evaluate(() =>
      document.querySelector('[data-tab-group-id][data-focused] .se-control-dock')?.getBoundingClientRect().bottom ?? null);
    await textarea.fill(askingCommand());
    await textarea.press('Enter');
    await waitFor(() => chatWorking(), 20000, 200);
    const bottomBefore = await dockBottom();
    const card = s.page.locator('[data-widget-body="consent-approval"]');
    const shown = await card.waitFor({ timeout: 90000 }).then(() => true, () => false);
    check('approval: Fire consent card [data-widget-body="consent-approval"] appears', shown,
      shown ? (await card.innerText()).replace(/\s+/g, ' ').slice(0, 100) : '');
    if (shown) {
      const place = await s.page.evaluate(() => {
        const root = document.querySelector('[data-tab-group-id][data-focused]');
        const node = root?.querySelector('[data-widget-body="consent-approval"]');
        const content = node?.closest('.compact-transcript-content');
        const queue = content?.querySelector('.fm-queue-region');
        return { inTranscript: !!content && !!node?.closest('section'), card: node?.className ?? null,
          beforeQueue: !!queue && !!(node.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING),
          buttons: [...(node?.querySelectorAll('button') ?? [])].map((b) => b.textContent?.trim()) };
      });
      const bottomAfter = await dockBottom();
      check('approval: the card is the transcript\'s newest item (Orca\'s approval card, before the queue), and the dock stayed anchored',
        place.inTranscript && place.beforeQueue && /fm-agent-card/.test(place.card ?? '') && bottomBefore !== null && bottomAfter !== null && Math.abs(bottomAfter - bottomBefore) <= 1,
        JSON.stringify({ ...place, bottomBefore, bottomAfter }));
      const consentReq = s.page.waitForRequest((r) => r.url().endsWith('/api/consent'), { timeout: 8000 }).catch(() => null);
      const consentResp = s.page.waitForResponse((r) => r.url().endsWith('/api/consent'), { timeout: 8000 }).catch(() => null);
      // The one-time allow: "Allow once" (OpenCode), "Allow" (Claude, Codex); never the session-wide one.
      await card.getByRole('button', { name: /^\s*allow( once)?\s*$/i }).first().click();
      const req = await consentReq;
      const resp = await consentResp;
      const body = req ? JSON.parse(req.postData() || '{}') : null;
      // The agent's own one-time allow id: once (OpenCode), allow (Claude), accept (Codex).
      check('approval: tap posts Fire\'s consent body (the one-time allow)', ['once', 'allow', 'accept'].includes(body?.choice) && body?.requestId, JSON.stringify(body));
      check('approval: /api/consent 200', resp?.status() === 200, String(resp?.status()));
      const gone = await card.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false);
      check('approval: the card goes once Orca resolves it', gone);
      await idle(90000);
      const turns = await orcaTurns();
      check('approval: the approved turn completed', turns.at(-1)?.turn?.outcome === 'success', JSON.stringify(turns.at(-1)?.turn));
    }
    await finish(s, 'approval');
  },

  /** The same approval answered by voice: Fire's phrase list, a text-only notice. */
  async approval_voice() {
    const s = await open('approve.wav');
    await selectThrowaway(s);
    const textarea = s.page.locator('textarea.se-composer-textarea');
    await textarea.fill(askingCommand());
    await textarea.press('Enter');
    const card = s.page.locator('[data-widget-body="consent-approval"]');
    const shown = await card.waitFor({ timeout: 90000 }).then(() => true, () => false);
    check('approval_voice: consent card appears', shown);
    if (!shown) return finish(s, 'approval_voice');
    // The mic opens now; "Go ahead." arrives 3 s later.
    await s.page.getByRole('button', { name: 'Start conversation' }).click();
    const final = await waitFor(() => got(s, userFinal)[0], 30000);
    check('approval_voice: heard the answer', final, JSON.stringify(final?.data.text));
    const notice = await waitFor(() => got(s, (d) => d.event === 'hermes' && d.data?.type === 'notice')[0], 15000);
    check('approval_voice: Fire\'s text notice "Approved." (code consent)', notice?.data.data.text === 'Approved.' && notice?.data.data.code === 'consent',
      JSON.stringify(notice?.data.data));
    check('approval_voice: no /api/consent call (the voice lane answered)', !s.requests.some((u) => u.endsWith('/api/consent')));
    const gone = await card.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false);
    check('approval_voice: the card goes once Orca resolves it', gone);
    // The spoken answer's row resolves as the answer it was (never a stuck "sent" bubble).
    const answered = await waitFor(() => s.page.evaluate(() => [...document.querySelectorAll('[data-tab-group-id][data-focused] [data-heard]')]
      .map((row) => `${row.getAttribute('data-heard')}:${row.innerText.replace(/\s+/g, ' ')}`).find((row) => /^answered:.*go ahead/i.test(row))), 5000);
    check('approval_voice: the spoken answer\'s row says answered', answered, String(answered));
    if (process.env.FIRE_SHOTS_DIR) await s.page.screenshot({ path: `${process.env.FIRE_SHOTS_DIR}/7-answered-approval.png` });
    await idle(90000);
    const turns = await orcaTurns();
    check('approval_voice: the approved turn completed', turns.at(-1)?.turn?.outcome === 'success', JSON.stringify(turns.at(-1)?.turn));
    const answer = (await orcaUser('go ahead')).length;
    check('approval_voice: the answer was not sent to the agent as a message', answer === 0, `user items x${answer}`);
    await endConversation(s);
    await finish(s, 'approval_voice');
  },

  /** Voice ID setup from the page: Fire's dialog, its own socket, the fake mic. */
  async enrol() {
    const status0 = await api('/api/voice-id');
    check('enrol: scratch state starts not enrolled', status0.enrolled === false, JSON.stringify(status0));
    const s = await open('enrol.wav');
    await selectThrowaway(s);
    await s.page.getByRole('button', { name: 'Voice settings' }).click();
    await s.page.getByRole('button', { name: 'Begin setup' }).click();
    const start = s.page.getByRole('button', { name: 'Start speaking' });
    await start.waitFor({ timeout: 10000 });
    await s.page.waitForFunction(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.trim() === 'Start speaking');
      return b && !b.disabled;
    }, null, { timeout: 10000 });
    await start.click();
    const done = await s.page.getByRole('heading', { name: 'Fire knows your voice.' }).waitFor({ timeout: 40000 }).then(() => true, () => false);
    check('enrol: Fire\'s dialog confirms the voice is enrolled', done);
    const setup = s.sockets.filter((u) => u.includes('voice-id-setup'));
    check('enrol: used its own new:voice-id-setup:* socket', setup.length === 1, setup[0]?.replace(/^.*\?/, '?'));
    check('enrol: no turn opened while enrolling', got(s, (d) => d.event === 'speech_start' || userFinal(d)).length === 0);
    const status = await api('/api/voice-id');
    check('enrol: GET /api/voice-id enrolled + enabled + active', status.enrolled && status.enabled && status.active, JSON.stringify(status));
    await finish(s, 'enrol');
  },
};

try {
  const health = await api('/api/health');
  if (!health.orca?.reachable) throw new Error('Orca is not reachable from the companion');
  for (const name of scenarios) {
    if (!run[name]) throw new Error(`unknown scenario ${name}`);
    console.log(`\n== ${name}`);
    try {
      await run[name]();
    } catch (error) {
      check(`${name}: scenario completed`, false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' '));
    }
  }
} catch (error) {
  check('run completed', false, String(error?.stack ?? error));
} finally {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  for (const f of failed) console.log(`  failed: ${f.name}`);
  process.exit(failed.length ? 1 : 0);
}
