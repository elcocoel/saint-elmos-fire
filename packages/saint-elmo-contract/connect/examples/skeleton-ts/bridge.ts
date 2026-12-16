// A Fire bridge skeleton, in TypeScript, on AHP's own types and reducers (@microsoft/agent-host-protocol 1.1.0).
//
// It runs as it is, on plain Node 22 with no build step: behind it is a toy "echo app" that answers every message by
// streaming it back. If you like, run the self-test against it first, and see the four core parts work before you change anything:
//
//   npm install                       # AHP's library, pinned in package.json
//   # write ~/.fire/homes/<your id>.json (see home.sample.json), then:
//   node ~/.fire/connect/check.mjs <your id>
//
// Then replace the toy with your app. Every place that is about your app is marked "your app:". host.ts and
// ws-server.ts do the rest the same way for every bridge: the socket and the token, the handshake and version
// negotiation, serverSeq, snapshots that always equal the reduced actions, the replay buffer, and listSessions.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { clearStaleLive, homesDir, Host, newToken, removeLive, ROOT, RpcError, socketPath, writeLive, type Conn } from './host.ts';

const IDLE = 1, ERROR = 2, IN_PROGRESS = 8, INPUT_NEEDED = 24; // AHP's session status bits
const DELTA_MS = 40; // a text delta at least every 250 ms: the voice reads the reply as it streams
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const fileUri = (p: string) => 'file://' + encodeURI(p);

// ═══ your app ════════════════════════════════════════════════════════════════════════════════════════════════════
// your app: everything in this section is the toy. Replace it with calls to your app's own documented local protocol
// (its service, its SDK, its JSON-RPC). Keep the shapes the bridge below reads: chats, settings, approval choices and
// the events a turn yields.

// folder: Fire joins by folder. readOnly: another program writes it (your app's own window); shown, not written.
interface AppChat { id: string; title: string; folder: string; check?: boolean; readOnly?: boolean }

type AppEvent =
  | { text: string }
  | { tool: string; name: string; input: string; state: 'running'; approval: boolean }
  | { tool: string; state: 'done' | 'denied'; result: string };

class EchoApp {
  name = 'Echo'; // your app: its name as your user knows it
  agent = 'echo'; // your app: the agent's id as Orca names it (codex, claude, opencode, hermes, pi…)
  version = '0.1.0'; // your app: its version, as you can read it
  models = [{ id: 'echo-small', name: 'Echo small' }, { id: 'echo-large', name: 'Echo large' }]; // your app: the first is the cheapest
  // your app: its own approval choices, word for word. kind: approve or deny; group 0 is "this once", 1 is "always"
  approvalChoices = [
    { id: 'yes', label: 'Yes', kind: 'approve', group: 0 },
    { id: 'always', label: 'Yes, always', kind: 'approve', group: 1 },
    { id: 'no', label: 'No', kind: 'deny', group: 0 },
  ];
  // your app: the settings a chat can change (JSON Schema; chatMutable marks the ones Fire may write)
  settings: any = { type: 'object', properties: {
    // your app: the chat's model choice (models), its ids as RootState.agents lists them
    model: { type: 'string', title: 'Model', enum: ['echo-small', 'echo-large'], enumLabels: ['Echo small', 'Echo large'], chatMutable: true, default: 'echo-small' },
    permissions: { type: 'string', title: 'Permissions', enum: ['ask'], enumLabels: ['Ask first'], chatMutable: true, default: 'ask' },
  } };
  chats: AppChat[];

  constructor(checkFolder: string, checkChat: string, setupChat?: string, talkChat?: string) {
    fs.mkdirSync(checkFolder, { recursive: true });
    this.chats = [{ id: checkChat, title: 'Fire check', folder: checkFolder, check: true },
                  { id: 'hello', title: 'Say hello to Echo', folder: checkFolder }]; // your app: your user's own chats
    // your app: the chat your user talks to first (the guide's Talk level, the entry's talk.chat). The toy can't take
    // outside messages into the chat your user pasted into, so it hosts a fresh one, drivable.
    if (talkChat && ![setupChat, 'hello', checkChat].includes(talkChat)) this.chats.push({ id: talkChat, title: 'Talk to Echo', folder: checkFolder });
    // your app: the chat your user pasted the message into (the guide's step 2). Your app runs it, so the bridge lists
    // it read-only: Fire shows it, live, and doesn't write to it.
    if (setupChat) this.chats.push({ id: setupChat, title: 'Your own chat', folder: checkFolder, readOnly: true });
  }

  listChats(): AppChat[] { return [...this.chats]; } // your app: list its chats

  /** your app: send one message to the agent and follow its reply. `await ask(tool)` asks the user to approve a tool
   * call and resolves to the chosen option's id (null when the turn was stopped). */
  async *turn(chat: AppChat, text: string, ask: (tool: { tool: string; input: string }) => Promise<string | null>): AsyncGenerator<AppEvent> {
    const lowered = text.toLowerCase();
    if (lowered.includes('list the files')) {
      const call = `ls-${randomUUID().slice(0, 6)}`;
      yield { tool: call, name: 'list', input: 'ls', state: 'running', approval: false };
      const names = fs.readdirSync(chat.folder).filter(n => !n.startsWith('.'));
      yield { tool: call, state: 'done', result: `${names.length} files` };
    }
    if (lowered.includes('run the shell command')) {
      const command = (text.split(/run the shell command/i)[1] ?? '').split(' once')[0].trim();
      const call = `sh-${randomUUID().slice(0, 6)}`;
      yield { tool: call, name: 'shell', input: command, state: 'running', approval: true };
      const choice = await ask({ tool: call, input: command });
      const argv = command.split(/\s+/);
      if ((choice === 'yes' || choice === 'always') && argv[0] === 'date') { // the toy runs nothing but date, and no shell
        const out = execFileSync('date', argv.slice(1), { cwd: chat.folder, encoding: 'utf8', timeout: 10_000 }).trim();
        yield { tool: call, state: 'done', result: out };
        text = out;
      } else {
        yield { tool: call, state: 'denied', result: 'not run' };
      }
    }
    for (const word of `ok: ${text} That is all from the echo app.`.split(' ')) {
      await sleep(DELTA_MS);
      yield { text: word + ' ' };
    }
  }
}

// ═══ the bridge ══════════════════════════════════════════════════════════════════════════════════════════════════
// The mapping from your app to the contract. Most of it stays as it is; what changes with your app is marked.

interface Live { chat: AppChat; session: string; channel: string; running?: { stop(): void }; waiting: Map<string, (choice: string | null) => void> }

class Bridge {
  live = new Map<string, Live>(); // chat channel -> Live
  host: Host;
  app: EchoApp;

  constructor(host: Host, app: EchoApp) {
    this.host = host;
    this.app = app;
    host.onDispatch = (conn, channel, action, seq) => this.onDispatch(conn, channel, action, seq);
    // your app: a new chat (start), and closing one Fire started (the check cleans up)
    host.requests.set('createSession', (conn, params) => this.createSession(params));
    host.requests.set('disposeSession', (conn, params) => this.disposeSession(params));
    host.addChannel(ROOT, { agents: [{ provider: app.agent, displayName: app.name, description: app.name,
      models: app.models.map(m => ({ ...m, provider: app.agent })) }], activeSessions: 0 });
    for (const chat of app.listChats()) this.add(chat);
  }

  static profile(app: EchoApp, id: string): any {
    // your app: declare what you offer, and give a reason for each optional capability you don't (the guide's table
    // of capabilities). These three need nothing more than what the bridge already does.
    const reason = 'Not mapped yet in this bridge.';
    const not = ['steer', 'queueEdit', 'queuePause', 'questions', 'closeReopen', 'handoff', 'reveal', 'olderHistory',
      'outline', 'attachments', 'attachmentUpload', 'files', 'search', 'git', 'backgroundWork', 'workspaces', 'items', 'where',
      'homeState', 'pace', 'crew', 'rename', 'accountUsage', 'continue'];
    return { profile: 'saint-elmo/1.0', home: { id, name: app.name, agent: app.agent, version: app.version },
      capabilities: ['usage', 'statusWords', 'agentRef', 'start', 'models'], notOffered: Object.fromEntries(not.map(c => [c, reason])),
      // your app: give FIRE_WINDOW_MCP (Fire's window tools, a stdio MCP server as JSON) to every chat you start or
      // resume, the app's own way, with env.FIRE_CHAT = '<home id>~<chat id>' (GUIDE.md). The toy echo app runs no
      // agent, so there is no chat for it to reach.
      windowTools: true,
      // your app: one writer per chat. 'none': only this bridge writes the chats it lists (the toy hosts its own);
      // 'marked': you mark a chat another program runs as interactivity 'read-only'; 'unknown': you can't tell.
      // It's for the reader: Fire shows each chat as you mark it.
      dialect: { queue: 'bridge', otherWriters: 'none' } };
  }

  // ── the tree ─────────────────────────────────────────────────────────────

  add(chat: AppChat): void {
    const live: Live = { chat, session: `ahp-session:/${chat.id}`, channel: `ahp-chat:/${chat.id}`, waiting: new Map() };
    this.live.set(live.channel, live);
    const stamp = new Date().toISOString();
    const dirs = [fileUri(chat.folder)];
    const summary = { resource: live.channel, title: chat.title, status: IDLE, modifiedAt: stamp, interactivity: chat.readOnly ? 'read-only' : 'full', workingDirectories: dirs };
    const defaults = Object.fromEntries(Object.entries<any>(this.app.settings.properties).map(([k, p]) => [k, p.default]));
    this.host.addChannel(live.channel, { ...summary, turns: [], config: { schema: this.app.settings, values: defaults } }); // your app: its past turns
    this.host.addChannel(live.session, { provider: this.app.agent, title: chat.title, status: IDLE, lifecycle: 'ready',
      activeClients: [], chats: [summary], defaultChat: live.channel, workingDirectories: dirs });
    const meta: any = { 'saint-elmo/status': 'idle', 'saint-elmo/agentRef': { agent: this.app.agent, id: chat.id } };
    if (chat.check) meta['saint-elmo/check'] = true; // your self-test's chat: Fire leaves it out of the panel
    this.host.addSession({ resource: live.session, provider: this.app.agent, title: chat.title, status: IDLE, createdAt: stamp,
      modifiedAt: stamp, workingDirectories: dirs,
      // your app: if it has projects, name the project; otherwise the folder is the project
      project: { uri: fileUri(chat.folder), displayName: path.basename(chat.folder) }, _meta: meta });
  }

  /** your app: start a chat of your agent in the folder asked for, with the model asked for (config.model), as your app
   * makes one. Fire's + uses it, and the check, which closes it after (disposeSession). */
  createSession(params: any): any {
    const channel = String(params?.channel ?? '');
    if (!channel.startsWith('ahp-session:/') || this.host.states.has(channel)) throw new RpcError(-32602, 'createSession needs a new ahp-session:/ URI.');
    const dir = params?.workingDirectories?.[0];
    const folder = dir ? decodeURIComponent(new URL(dir).pathname) : this.app.chats[0].folder;
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new RpcError(-32602, "The working directory doesn't exist.");
    const chat: AppChat = { id: channel.slice('ahp-session:/'.length), title: 'New chat', folder };
    this.app.chats.push(chat); // your app: make the chat in your app
    this.add(chat);
    const values = Object.fromEntries(Object.entries(params?.config ?? {}).filter(([k]) => k in this.app.settings.properties));
    if (Object.keys(values).length) this.host.emit(`ahp-chat:/${chat.id}`, { type: 'chat/configChanged', config: values });
    return {};
  }

  disposeSession(params: any): any {
    const live = this.live.get(String(params?.channel ?? '').replace('ahp-session:/', 'ahp-chat:/'));
    if (!live) throw new RpcError(-32008, 'No such chat.');
    if (live.chat.check) throw new RpcError(-32009, 'The check chat stays.');
    this.stop(live);
    this.live.delete(live.channel);
    this.app.chats.splice(this.app.chats.indexOf(live.chat), 1); // your app: close the chat in your app
    this.host.removeChannel(live.channel);
    this.host.removeChannel(live.session);
    this.host.removeSession(live.session);
    return {};
  }

  private status(live: Live): void {
    const state = this.host.states.get(live.channel);
    const bits = state.status;
    const word = ({ [INPUT_NEEDED]: 'blocked', [IN_PROGRESS]: 'working', [ERROR]: 'failed' } as Record<number, string>)[bits & 31]
      ?? (state.turns?.length ? 'done' : 'idle');
    this.host.emit(live.session, { type: 'session/chatUpdated', chat: live.channel, changes: { status: bits } });
    this.host.updateSession(live.session, { status: bits, modifiedAt: state.modifiedAt, _meta: { 'saint-elmo/status': word } });
  }

  // ── Fire's actions ──────────────────────────────────────────────────

  onDispatch(conn: Conn, channel: string, action: any, seq: number): void {
    const live = this.live.get(channel);
    const refuse = (why: string) => this.host.reject(conn, channel, action, seq, why);
    if (!live) return refuse(`${action.type} is not taken on this channel.`);
    if (live.chat.readOnly && action.type !== 'chat/isReadChanged' && action.type !== 'chat/isArchivedChanged') {
      return refuse("Another program runs this chat; it's read-only here."); // one writer per chat
    }
    const state = this.host.states.get(channel);
    const running = state.activeTurn;
    switch (action.type) {
      case 'chat/turnStarted':
        if (running) return refuse('A turn is already running; queue the message instead.');
        this.host.accept(conn, channel, action, seq);
        return this.run(live, action.turnId, action.message);
      case 'chat/turnCancelled':
        if (!running || running.id !== action.turnId) return refuse('No running turn.');
        this.stop(live); // your app: stop the turn in your app
        this.host.accept(conn, channel, action, seq);
        return this.status(live);
      case 'chat/pendingMessageSet':
        if (action.kind !== 'queued') return refuse('Only queued messages are taken (steer is not mapped yet).');
        this.host.accept(conn, channel, action, seq); // the bridge holds the queue, Orca's way
        if (!this.host.states.get(channel).activeTurn) this.nextQueued(live);
        return;
      case 'chat/pendingMessageRemoved':
        if (!(state.queuedMessages ?? []).some((m: any) => m.id === action.id)) return refuse('No such waiting message.');
        this.host.accept(conn, channel, action, seq);
        return;
      case 'chat/queuedMessagesReordered':
      case 'chat/isReadChanged':
      case 'chat/isArchivedChanged':
        this.host.accept(conn, channel, action, seq);
        return;
      case 'chat/toolCallConfirmed': {
        const answer = live.waiting.get(action.toolCallId);
        if (!answer) return refuse("That tool call isn't waiting for an answer.");
        this.host.accept(conn, channel, action, seq);
        answer(action.approved ? action.selectedOptionId : 'no');
        return this.status(live);
      }
      case 'chat/configChanged': {
        const props = this.app.settings.properties;
        for (const [key, value] of Object.entries<any>(action.config ?? {})) {
          if (!props[key]?.chatMutable || !props[key].enum.includes(value)) return refuse(`${key}=${JSON.stringify(value)} is not a setting this chat can take.`);
        }
        this.host.accept(conn, channel, action, seq); // your app: change the chat's settings
        return;
      }
      default:
        return refuse(`${action.type} is not taken by this bridge.`);
    }
  }

  // ── a turn ───────────────────────────────────────────────────────────────

  private run(live: Live, turnId: string, message: any): void {
    this.status(live);
    let stopped = false;
    live.running = { stop: () => { stopped = true; } };
    void this.follow(live, turnId, message, () => stopped);
  }

  private stop(live: Live): void {
    live.running?.stop();
    live.running = undefined;
    for (const answer of live.waiting.values()) answer(null);
    live.waiting.clear();
  }

  /** Your app's events for one turn, as AHP actions on the chat channel. */
  private async follow(live: Live, turnId: string, message: any, stopped: () => boolean): Promise<void> {
    const emit = (action: any) => this.host.emit(live.channel, { ...action, turnId });
    const started = Date.now();
    let part: string | null = null;
    const ask = (tool: { tool: string; input: string }) => new Promise<string | null>(resolve => {
      live.waiting.set(tool.tool, choice => { live.waiting.delete(tool.tool); resolve(choice); });
      emit({ type: 'chat/toolCallReady', toolCallId: tool.tool, invocationMessage: tool.input, toolInput: tool.input,
        confirmationTitle: `Run ${tool.input}?`, options: this.app.approvalChoices });
      this.status(live);
    });
    try {
      for await (const event of this.app.turn(live.chat, message?.text ?? '', ask)) {
        if (stopped()) return; // stopped: the bridge already said so (chat/turnCancelled)
        if ('text' in event) {
          if (part === null) { part = `${turnId}-text`; emit({ type: 'chat/responsePart', part: { kind: 'markdown', id: part, content: event.text } }); }
          else emit({ type: 'chat/delta', partId: part, content: event.text });
        } else if (event.state === 'running') {
          part = null; // text after a tool call is a new part
          emit({ type: 'chat/toolCallStart', toolCallId: event.tool, toolName: event.name, displayName: event.name });
          if (!event.approval) emit({ type: 'chat/toolCallReady', toolCallId: event.tool, invocationMessage: event.input, toolInput: event.input, confirmed: 'not-needed' });
        } else {
          emit({ type: 'chat/toolCallComplete', toolCallId: event.tool, result: { success: event.state === 'done',
            pastTenseMessage: event.result, content: [{ type: 'text', text: event.result }] } });
        }
      }
      if (stopped()) return;
      emit({ type: 'chat/usage', usage: { inputTokens: 10, outputTokens: 10, model: this.app.models[0].id } });
      emit({ type: 'chat/turnComplete', duration: Date.now() - started });
    } catch (err) {
      if (stopped()) return;
      console.error('the turn failed:', err); // the app failed: say so in the chat
      emit({ type: 'chat/error', error: { errorType: 'home', message: String((err as Error)?.message ?? err) } });
    }
    live.running = undefined;
    this.status(live);
    this.nextQueued(live);
  }

  /** When a turn ends, the first waiting message becomes the next turn. */
  private nextQueued(live: Live): void {
    const state = this.host.states.get(live.channel);
    const waiting = (state.queuedMessages ?? []).find((m: any) => (m.kind ?? 'queued') === 'queued');
    if (state.activeTurn || !waiting) return;
    const turnId = `t-${randomUUID().slice(0, 8)}`;
    this.host.emit(live.channel, { type: 'chat/pendingMessageRemoved', kind: 'queued', id: waiting.id });
    this.host.emit(live.channel, { type: 'chat/turnStarted', turnId, startedAt: new Date().toISOString(), message: waiting.message, queuedMessageId: waiting.id });
    this.run(live, turnId, waiting.message);
  }
}

// ═══ start and stop ══════════════════════════════════════════════════════════════════════════════════════════════

const id = process.env.SAINT_ELMO_HOME_ID || 'echo'; // Fire sets these three when it runs the recipe
const homes = homesDir();
let entry: any = {};
try { entry = JSON.parse(fs.readFileSync(path.join(homes, `${id}.json`), 'utf8')); } catch { /* run by hand */ }
const app = new EchoApp(entry.check?.folder ?? path.join(path.dirname(homes), 'scratch', id), entry.check?.chat ?? 'check', entry.setup?.chat, entry.talk?.chat);

fs.mkdirSync(homes, { recursive: true, mode: 0o700 });
clearStaleLive(homes, id);
const token = newToken(); // fresh at every start; it lives only in the live file, not in the log
const host = new Host({ token, serverInfo: { name: `${id}-fire-bridge`, version: '0.1.0' }, profile: Bridge.profile(app, id) });
new Bridge(host, app);
const server = await host.serve({ socketPath: socketPath(homes, id) });
writeLive(homes, id, { url: server.url, token, homeVersion: app.version });
console.log(`bridge for ${app.name} serving`);
const shutdown = () => { removeLive(homes, id); server.close(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
