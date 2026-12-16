// Lab only: setup's engine answers for the surfaces page, from the setup tests' fake engine
// (packages/first-run/test/first-run.test.tsx: its chooser, plan and routes), so both setup pages draw with real options.
import { gb } from '@elmo/first-run/frames';
import type { ChooserAnswer, ChooserOption } from '@elmo/first-run/chooser';
import type { FirstRunPlan, VoiceSet } from '@elmo/first-run/voice-set';
import type { Home } from '@elmo/orca-client/homes';

// ── a fake chooser: English and Swedish, today's four boxes (the engine's rule is tested in test_box_catalog.py) ──
const LANGS = [
  { id: 'EN', code: 'en', name: 'English', english: 'English', mac: true }, { id: 'PT', code: 'pt', name: 'Português', english: 'Portuguese', mac: true },
  { id: 'ES', code: 'es', name: 'Español', english: 'Spanish', mac: false }, { id: 'FR', code: 'fr', name: 'Français', english: 'French', mac: false },
  { id: 'DE', code: 'de', name: 'Deutsch', english: 'German', mac: false }, { id: 'SV', code: 'sv', name: 'Svenska', english: 'Swedish', mac: false },
];
const BOXES: [string, string, string, number, string[]][] = [
  ['parakeet', 'ears', 'Parakeet (newest)', 2.5, ['EN', 'PT', 'ES', 'FR', 'DE']], ['whisper', 'ears', 'Whisper', 1.3, ['EN', 'PT', 'ES', 'FR', 'DE', 'SV']],
  ['chatterbox', 'voice', 'Chatterbox', 3.2, ['EN', 'PT', 'ES', 'FR', 'DE', 'SV']], ['kokoro', 'voice', 'Kokoro', 0.35, ['EN', 'ES', 'FR', 'PT']],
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
  fresh: true, mac: { chip: 'Apple M4', memoryGb: 16, languages: ['en-US'] }, pipeline: null, language: 'EN',
  speechLanguage: 'en',
  languages: [
    { group: 'EN', name: 'English', code: 'en', english: 'English', set: ENGLISH },
    { group: 'SV', name: 'Svenska', code: 'sv', english: 'Swedish', set: SWEDISH },
  ],
};


export const home = (id: string, state: string, extra: Partial<Home> = {}): Home => ({ id, name: id === 'claude-code' ? 'Claude Code' : id[0]!.toUpperCase() + id.slice(1), agent: id, state, ...extra });

export function fakeEngine(state: { homes: Home[]; installed?: string[]; plan?: Partial<FirstRunPlan> }, asked: string[]) {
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
    if (url.startsWith('/api/voice-boxes/')) return ok({ ok: true });
    if (url === '/api/homes') return ok({ homes: state.homes, setup: { message: 'Connect yourself.' } });
    if (url === '/api/homes/echo/connect') { state.homes = [home('echo', 'connected')]; return ok({ ok: true, id: 'echo', name: 'Echo' }); }
    if (url === '/api/homes/echo/tree') return ok({ projects: [] });
    if (url.startsWith('/api/workspaces/agents')) return ok({ agents: ['echo'], defaultAgent: null });
    if (url === '/api/workspaces/start') return ok({ ok: true, sessionId: 'echo~new' });
    if (url === '/api/chats/select') return ok({ ok: true, chat: { sessionId: JSON.parse(String(init?.body)).sessionId } });
    return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
  };
}
