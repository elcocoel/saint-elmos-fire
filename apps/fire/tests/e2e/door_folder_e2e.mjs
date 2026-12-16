// One engine, every door: Fire's door and a door from the data folder (<FIRE_DIR>/doors/<name>.json), opened by the
// running engine (engine/fire_engine/doors.py). The second door serves Fire's own page under another name, as a door
// the user keeps on this machine would serve its own.
//   node door_folder_e2e.mjs <Fire base> <door base> <door name> <silent.wav> <python> <window_mcp.py>
// Two browsers, so two windows. It checks:
// - the window tool: an agent's call names its chat (fire_engine/window_mcp.py), arrives on Fire's door as it always
//   does, and reaches the door whose page shows that chat; a chat shown nowhere reaches the current door, said so;
// - one voice: the mic lease moves between the two doors with the focused window, only the holder streams the mic,
//   and both doors report the one engine's ears (the same warm workers).
// The fake mic plays silence, so nothing is ever said into a chat, and no chat is sent a turn.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const [A, B, DOOR, silence, PYTHON, WINDOW_MCP] = process.argv.slice(2);
const OC = process.env.FIRE_E2E_CHAT;
const CL = process.env.FIRE_E2E_SECOND_CHAT;
if (!OC || !CL || !WINDOW_MCP) {
  console.log('FAIL needs <Fire base> <door base> <door name> <silent.wav> <python> <window_mcp.py>, FIRE_E2E_CHAT and FIRE_E2E_SECOND_CHAT');
  process.exit(2);
}
const SETTLE_MS = 2500;
const WINDOW_MS = 3000;

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs, stepMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}
const api = async (base, path) => (await fetch(`${base}${path}`)).json();

async function lease(base) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/lease?tab=e2e-probe`, { signal: controller.signal });
  const reader = response.body.getReader();
  let text = '';
  while (!text.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  controller.abort();
  return JSON.parse(text.split('\n\n')[0].replace(/^data: /, ''));
}

async function open(base, label) {
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${silence}`];
  const browser = await launchTestBrowser(chromium, { headless: true, args });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
  const page = await context.newPage();
  const s = { label, base, browser, page, errors: [], mic: [], sockets: [] };
  page.on('pageerror', (e) => s.errors.push(`pageerror: ${e.message}`));
  page.on('websocket', (ws) => {
    if (ws.url().includes('voice-id-setup')) return;
    s.sockets.push(ws.url());
    ws.on('framesent', (f) => {
      try {
        if (JSON.parse(f.payload).event === 'media') s.mic.push({ at: Date.now(), url: ws.url() });
      } catch {}
    });
  });
  await page.goto(`${base}/`);
  await page.locator(`[data-session-id="${OC}"]`).first().waitFor({ timeout: 30000 });
  return s;
}

async function select(s, chat) {
  await s.page.locator(`[data-session-id="${chat}"]`).first().click();
  await s.page.locator('.floor-conversation').waitFor({ timeout: 8000 });
  const selected = await waitFor(async () => (await api(s.base, '/api/health')).selected === chat, 8000);
  if (!selected) throw new Error(`${s.label}: the door did not select ${chat}`);
}

const micIn = (s, from, to) => s.mic.filter((f) => f.at >= from && f.at < to).length;
async function counts(...pages) {
  await sleep(SETTLE_MS);
  const from = Date.now();
  await sleep(WINDOW_MS);
  return pages.map((s) => micIn(s, from, Date.now()));
}

async function focusWindow(s) {
  await s.page.bringToFront();
  await s.page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

/** The window tool as an agent's app starts it (stdio MCP), for the chat ``chat``: one tool call, its answer. */
function windowTool(chat, name, args) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, FIRE_SURFACE_URL: A, ORCA_AGENT_SESSION_ID: chat };
    delete env.FIRE_CHAT;
    delete env.FIRE_DIR;  // no agent token here: the development engine's Host/Origin guard is the check
    const child = spawn(PYTHON, ['-I', WINDOW_MCP], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('the window tool did not answer')); }, 60000);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const lines = out.split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));  // whole lines only
      const answer = lines.find((l) => l.id === 2);
      if (answer) {
        clearTimeout(timer);
        child.stdin.end();
        resolve(answer.result?.structuredContent ?? answer);
      }
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })}\n`);
  });
}

let a, b;
try {
  a = await open(A, 'Fire');
  b = await open(B, DOOR);
  const known = await api(A, '/api/surface');
  check(`one engine: Fire's door knows the ${DOOR} door and both pages are open`,
    known.known.includes(DOOR) && known.doors.fire >= 1 && known.doors[DOOR] >= 1, JSON.stringify(known));

  // ── the window tool follows the door ─────────────────────────────────────
  await select(a, OC);
  await select(b, CL);
  let answer = await windowTool(CL, 'chats_panes_act', { action: 'view.read', arguments: {} });
  check(`window tool: a chat shown in ${DOOR} reaches ${DOOR}, through Fire's door`,
    answer.ok === true && answer.door === DOOR && !answer.note && JSON.stringify(answer.result).includes(CL),
    `door=${answer.door} ok=${answer.ok} ${answer.note ?? ''}`);
  answer = await windowTool(OC, 'chats_panes_act', { action: 'view.read', arguments: {} });
  check('window tool: a chat shown in Fire reaches Fire',
    answer.ok === true && answer.door === 'fire' && !answer.note, `door=${answer.door} ok=${answer.ok}`);
  answer = await windowTool('orca-chat-shown-nowhere', 'chats_panes_act', { action: 'view.read', arguments: {} });
  check('window tool: a chat shown nowhere reaches the current door, and the answer says so',
    answer.ok === true && ['fire', DOOR].includes(answer.door) && /not shown/.test(answer.note ?? ''),
    `door=${answer.door} note=${answer.note}`);
  answer = await windowTool(CL, 'chats_panes_act', { action: 'view.read', arguments: {}, door: 'fire' });
  check('window tool: a named door still wins', answer.ok === true && answer.door === 'fire', `door=${answer.door}`);
  answer = await windowTool(CL, 'chats_panes_view', {});
  check(`window tool: what the window offers comes from ${DOOR}'s page`,
    answer.ok === true && answer.door === DOOR && Array.isArray(answer.result?.actions) && answer.result.actions.length > 0,
    `door=${answer.door} actions=${answer.result?.actions?.length}`);

  // ── one voice across the doors ───────────────────────────────────────────
  await a.page.getByRole('button', { name: 'Start conversation' }).click();
  check('voice: Fire dials its voice socket', await waitFor(() => a.sockets.find((u) => u.includes(`conversation_id=${OC}`)), 8000));
  await waitFor(async () => (await lease(A)).door === 'fire', 5000);
  let [am, bm] = await counts(a, b);
  check('voice: Fire holds the mic lease and streams; the other door is silent',
    (await lease(B)).door === 'fire' && am > 0 && bm === 0, `Fire x${am}, ${DOOR} x${bm}`);

  await b.page.getByRole('button', { name: 'Start conversation' }).click();
  await waitFor(() => b.sockets.find((u) => u.includes(`conversation_id=${CL}`)), 8000);
  await b.page.getByRole('button', { name: 'Mute the spoken reply' }).click().catch(() => {});
  await waitFor(async () => (await lease(B)).door === DOOR, 5000);
  [am, bm] = await counts(a, b);
  check(`voice: the lease moves to ${DOOR} with the focused window: ${DOOR} streams, Fire is silent`,
    (await lease(A)).door === DOOR && bm > 0 && am === 0, `Fire x${am}, ${DOOR} x${bm}`);

  await focusWindow(a);
  await waitFor(async () => (await lease(A)).door === 'fire', 5000);
  [am, bm] = await counts(a, b);
  check('voice: focusing Fire brings the mic back to it', (await lease(B)).door === 'fire' && am > 0 && bm === 0,
    `Fire x${am}, ${DOOR} x${bm}`);

  const [ha, hb] = [await api(A, '/api/health'), await api(B, '/api/health')];
  check('voice: both doors report the one engine\'s ears and voices (the same warm workers)',
    JSON.stringify(ha.warm) === JSON.stringify(hb.warm) && Object.keys(ha.warm).length > 0, JSON.stringify(ha.warm));
  for (const s of [a, b]) check(`${s.label}: no page errors`, s.errors.length === 0, s.errors.slice(0, 3).join(' | '));
} catch (error) {
  check('the run finished', false, String(error?.stack ?? error));
} finally {
  for (const s of [a, b]) await s?.browser.close().catch(() => {});
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
