// The demo in Fire for iPhone and iPad: Fire's own page, with no computer. Run in the page before any of its own scripts
// (DemoScreen.swift), it is a small made-up engine: it answers what the page asks from answers.json, which record.mjs made
// from Fire's engine and the story in story.json. The chats go on by themselves while one watches, questions and approvals
// can be answered, messages are answered with the demo's one line, and a picture stays in this page's memory. Nothing leaves the
// phone, there is no microphone, and no agent runs. What needs a computer keeps its place and is greyed as Fire greys any
// button: it is disabled.
(function (recorded) {
  const NOW = Date.now(), SOON = 40 * 864e5;
  // Every time in the recording counts from the moment the demo is opened.
  const { stored, http, sockets, chats: story, typed, speech } = JSON.parse(JSON.stringify(recorded), (key, value) =>
    (typeof value === 'number' && Math.abs(value - recorded.opened) < SOON ? value - recorded.opened + NOW : value));
  const wait = (then) => setTimeout(then, 0);
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const uuid = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (+c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> +c / 4).toString(16));
  if (!crypto.randomUUID) crypto.randomUUID = uuid;
  const unanswered = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const no = (status = 404) => json({ ok: false, error: 'This is a demo.' }, status);

  // ── the chats as they stand on this phone, until the demo is closed ──────
  const projection = sockets['/api/companion-projection'][0];
  const chats = new Map(), rows = new Map();
  let selected = null, count = 0;
  const each = (tree, then) => { for (const project of tree.projects) for (const workspace of project.workspaces) then(workspace, project); };
  const homeOf = (id) => (id.includes('~') ? id.split('~')[0] : 'orca');
  for (const tree of Object.values(projection.trees)) each(tree, ({ chats: list }) => { for (const row of list) rows.set(row.sessionId, row); });
  const mine = (id, what) => http[`GET /api/chats/${id}/${what}`]?.body;
  for (const one of story) {
    const row = rows.get(one.sessionId);
    row.lastActiveAt = one.items.findLast((item) => item.kind === 'turn')?.orca.body.startedAt ?? row.lastActiveAt;
    const chat = { ...one, id: one.sessionId, items: new Map(one.items.map((item) => [item.itemId, item])), sent: {}, timers: new Set(),
      options: mine(one.sessionId, 'options'), where: mine(one.sessionId, 'where'), speech: mine(one.sessionId, 'speech') };
    chats.set(chat.id, chat);
  }
  const list = (chat) => [...chat.items.values()].sort((a, b) => a.sequence - b.sequence);
  const facts = (chat) => { const { sessionId, title, agent, state } = rows.get(chat.id); return { sessionId, title, agent, worktree: chat.where?.path ?? '', state }; };
  const later = (chat, seconds, then) => {
    const timer = setTimeout(() => { chat.timers.delete(timer); then(); }, seconds * 1000);
    chat.timers.add(timer);
  };
  const rest = (chat) => { for (const timer of chat.timers) clearTimeout(timer); chat.timers.clear(); };

  // ── what the page holds open ─────────────────────────────────────────────
  const held = new Set();
  /** Says something on every stream of that name that is open. */
  const tell = (path, said) => { for (const one of held) one.says(path, said); };
  const standing = (chat) => ({ sessionId: chat.id, working: chat.working, actionablePromptIds: chat.actionable });
  const queue = { queuedMessages: [], queuePause: null, nextQueuedMessageId: null };
  const watched = (chat) => ({ event: 'watch_snapshot', ...standing(chat), items: list(chat), queue, error: null });
  /** The chat in front hears of itself on the window's stream, a chat in a pane on its own. */
  const stands = (chat) => {
    tell(`/api/chats/${chat.id}/watch`, { event: 'watch_state', ...standing(chat) });
    if (selected === chat.id) {
      tell('/api/events', { event: 'chat_state', ...standing(chat), turnItemId: chat.turn });
      ask(chat);
    }
  };
  /** An approval in the chat in front is asked on the window's stream. */
  const ask = (chat) => {
    const item = chat.items.get(chat.actionable[0]);
    if (item?.approval) tell('/api/events', { event: 'hermes', data: { type: 'consent', requestId: item.itemId, command: item.approval.title,
      description: item.approval.detail || item.approval.title, options: item.approval.options.map(({ id, label }) => ({ value: id, label })) } });
  };
  /** A question in one of Orca's chats comes with its journal. */
  const journals = () => ({ type: 'state', connected: true, streams: { status: 'open' }, status: {}, chats: Object.fromEntries([...chats.values()]
    .filter((chat) => chat.asks !== undefined && homeOf(chat.id) === 'orca').map((chat) => [chat.id, { sessionId: chat.id, commands: [],
      requestItems: chat.actionable.map((id) => chat.items.get(id)).filter((item) => item.kind === 'question')
        .map((item) => ({ itemId: item.itemId, revision: item.revision, body: item.orca.body })) }])) });
  const put = (chat, item) => {
    const known = chat.items.get(item.itemId), at = Date.now();
    const now = { ...item, sequence: known?.sequence ?? (chat.items.size ? Math.max(...[...chat.items.values()].map((one) => one.sequence)) + 1 : 0),
      observedAt: known?.observedAt ?? at, orca: { ...item.orca, observedAt: known?.observedAt ?? at, body: { ...item.orca.body } } };
    if (now.kind === 'turn') {
      const { startedAt } = known?.orca.body ?? {};
      now.orca.body.startedAt = startedAt ?? at;
      if (now.orca.body.completedAt) now.orca.body.completedAt = at;
    }
    chat.items.set(now.itemId, now);
    tell(`/api/chats/${chat.id}/watch`, { event: 'watch_item', sessionId: chat.id, item: now });
    if (selected === chat.id) tell('/api/events', { event: 'chat_item', sessionId: chat.id, item: now });
  };

  // ── the chat list follows ────────────────────────────────────────────────
  const listed = () => { projection.revision += 1; tell('/api/companion-projection', projection); };
  const mark = (chat, state, outcome = null) => {
    const row = rows.get(chat.id);
    Object.assign(row, { state, outcome, lastActiveAt: Date.now(), unheard: state === 'done' && selected !== chat.id });
    for (const { sections } of Object.values(projection.crew)) for (const people of Object.values(sections)) for (const one of people) {
      if (one.openTarget?.sessionId === chat.id) one.status = state;
    }
    listed();
  };

  // ── the story goes on ────────────────────────────────────────────────────
  /** One step of a chat: its new and changed items, and how it stands after. */
  const stage = (chat, step) => {
    const was = chat.working ? rows.get(chat.id).state : null;
    // A message sent into the work has had its answer: a closing "Done." after it would fold that answer away.
    for (const item of step.items) if (!(chat.steered && item.role === 'assistant' && item.text === 'Done.')) put(chat, item);
    Object.assign(chat, { working: step.working, actionable: step.actionable, turn: step.turn });
    stands(chat);
    if (chat.asks !== undefined) tell('/api/orca/live', journals());
    const turn = step.items.find((item) => item.kind === 'turn');
    const state = step.working ? 'working' : 'done';
    if (state !== was) mark(chat, state, step.working ? null : turn?.orca.body.outcome ?? 'success');
    if (!step.working) after(chat);
  };
  const play = (chat, steps, seconds, first = seconds) => {
    if (!steps.length) return;
    later(chat, first, () => { stage(chat, steps[0]); play(chat, steps.slice(1), seconds); });
  };
  /** Work with no end: the same steps come round again. */
  const round = (chat, turns = 0) => later(chat, chat.every, () => {
    const before = chat.last, step = chat.round[turns % chat.round.length], name = (item) => ({ ...item, itemId: `${chat.turn}:round-${turns}` });
    if (before) put(chat, before);
    else for (const item of list(chat)) if (item.tool?.state === 'running') put(chat, done(item));
    put(chat, name(step.runs));
    chat.last = name(step.done);
    round(chat, turns + 1);
  });
  const done = (item, state = 'completed') => ({ ...item, revision: item.revision + 1, tool: { ...item.tool, state }, orca: { ...item.orca, body: { ...item.orca.body, state } } });
  const over = new Set();
  /** When the chats it runs are done, the coordinator hears of it, and says its last words. */
  const after = (chat) => {
    over.add(chat.id);
    for (const other of chats.values()) if (other.after?.done.every((id) => over.has(id))) {
      const { then } = other.after;
      delete other.after;
      const go = () => (other.working ? later(other, 5, go) : play(other, then, 4, 3));
      go();
    }
  };
  for (const chat of chats.values()) {
    if (chat.answers) chat.asks = true;
    if (chat.then) play(chat, chat.then, chat.every, chat.every);
    if (chat.round) round(chat);
  }

  const answer = (chat, itemId, steps, seconds) => {
    if (!chat?.actionable.includes(itemId) || !steps) return no(409);
    stage(chat, steps[0]);
    play(chat, steps.slice(1), seconds);
    return json({ ok: true, value: {} });
  };
  /** The turn ends where it is. */
  const stop = (chat) => {
    if (!chat?.working) return json({ error: 'no live turn' }, 404);
    rest(chat);
    if (chat.actionable.length && chat.stops) return stage(chat, chat.stops), json({ cancelled: true });
    const items = list(chat), turn = chat.items.get(chat.turn);
    stage(chat, { working: false, actionable: [], turn: null, items: [
      ...items.filter((item) => item.tool?.state === 'running').map((item) => done(item, 'cancelled')),
      { ...turn, revision: turn.revision + 1, turn: { state: 'interrupted', outcome: 'cancellation' },
        orca: { ...turn.orca, body: { ...turn.orca.body, state: 'interrupted', outcome: 'cancellation', completedAt: 1 } } }] });
    return json({ cancelled: true });
  };

  // ── a message, answered here with the demo's one line, a few words at a time ─
  const pictures = new Map();
  const turn = (chat, text, attachments = []) => {
    const id = `sent-${count += 1}`, at = Date.now(), busy = chat.working, turnId = busy ? chat.turn : id;
    let revision = 0;
    const whole = (state, outcome, more) => put(chat, { itemId: id, revision: revision += 1, kind: 'turn', turnItemId: null, turn: { state, outcome },
      orca: { body: { kind: 'turn', state, outcome, startedAt: at, requestedAt: at, ...more } } });
    const words = (role, itemId, said, more = []) => put(chat, { itemId, revision: revision += 1, kind: 'message', turnItemId: turnId, role, text: said,
      ...(role === 'user' ? { origin: 'typed' } : {}),
      orca: { body: { kind: 'message', role, blocks: [{ type: 'text', text: said }, ...more] }, turnScope: { kind: 'turn', turnItemId: turnId } } });
    const files = attachments.map((one) => one.path ?? one).map((path) => {
      const { name = '', image = false } = pictures.get(path) ?? {};
      return image ? { type: 'image-ref', path, alt: name } : { type: 'file-ref', path, name };
    });
    const row = rows.get(chat.id);
    if (chat.fresh && text) { chat.fresh = false; row.title = text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text; }
    chat.steered = busy;
    const parts = typed.split(/(?<= )/);
    wait(() => {
      if (!busy) whole('running', null);
      words('user', `${id}:user`, text, files);
      if (busy) return;
      Object.assign(chat, { working: true, turn: id });
      stands(chat);
      mark(chat, 'working');
    });
    const next = (many) => {
      words('assistant', `${id}:answer`, parts.slice(0, many).join(''));
      if (many < parts.length) return void later(chat, 0.06, () => next(many + 2));
      if (busy) return;
      whole('completed', 'success', { completedAt: Date.now() });
      Object.assign(chat, { working: false, turn: null });
      stands(chat);
      mark(chat, 'done', 'success');
    };
    later(chat, 0.9, () => next(2));
    return json({ ok: true, userItemId: `${id}:user` });
  };

  const select = (id) => {
    const chat = chats.get(id) ?? null;
    selected = chat?.id ?? null;
    if (chat && rows.get(id).unheard) { rows.get(id).unheard = false; listed(); }
    wait(() => tell('/api/events', { event: 'chat_selected', chat: chat && facts(chat), items: chat ? list(chat) : [] }));
    if (chat) wait(() => stands(chat));
    return json({ ok: true, chat: chat && facts(chat) });
  };

  // ── a new chat, its model, and what else a chat is asked ─────────────────
  const start = ({ worktree, agent, model, effort, prompt }) => {
    const home = homeOf(worktree), like = [...chats.values()].filter((one) => homeOf(one.id) === home);
    const from = like.find((one) => rows.get(one.id).agent === agent) ?? like[0], id = home === 'orca' ? uuid() : `${home}~${uuid()}`;
    const known = http[`GET /api/workspaces/models?worktree=${worktree}&agent=${agent}`]?.body.models ?? [];
    const options = { ...copy(from.options), sessionId: id, agent, context: null, contextUsage: null };
    const row = { ...rows.get(from.id), sessionId: id, title: 'New chat', agent, state: 'idle', outcome: null, unheard: false, lastActiveAt: Date.now() };
    each(projection.trees[home], (workspace) => { if (workspace.id === worktree) workspace.chats.unshift(row); });
    rows.set(id, row);
    const chat = { id, fresh: true, items: new Map(), working: false, actionable: [], turn: null, timers: new Set(), options,
      where: { ...copy(from.where), sessionId: id }, speech: { ...copy(from.speech), sessionId: id } };
    chats.set(id, chat);
    if (model || known.length) set(chat, 'model', model ?? (known.find((one) => one.isDefault) ?? known[0]).id);
    if (effort) set(chat, 'effort', effort);
    listed();
    if (prompt?.trim()) turn(chat, prompt.trim());
    return { ok: true, sessionId: id };
  };
  const set = (chat, key, value) => {
    const { options } = chat, own = key.startsWith('default:') ? key.slice(8) : null;
    if (own) options.pinned = { ...options.pinned, [own]: value || undefined };
    else if (key === options.permission?.key) options.permission.value = options.permissionMode = value;
    else if (key === 'fastMode') options.fastMode = value === true || value === 'true' || value === 'on';
    else options[key] = value;
    if (key === 'model') {
      const model = options.models.find((one) => one.id === value);
      if (!model?.efforts.includes(options.effort)) options.effort = model?.defaultEffort ?? model?.efforts[0] ?? null;
    }
    projection.options[chat.id] = copy(options);
    return options;
  };
  /** In the list, among the hidden ones, or closed: where a chat's row stands. */
  const place = (chat, fold) => {
    const row = rows.get(chat.id);
    each(projection.trees[homeOf(chat.id)], (workspace) => {
      const known = ['chats', 'hidden', 'closed'].filter((name) => workspace[name]?.some((one) => one.sessionId === chat.id));
      if (!known.length) return;
      for (const name of known) workspace[name] = workspace[name].filter((one) => one.sessionId !== chat.id);
      workspace[fold] = [row, ...(workspace[fold] ?? [])];
      if (!workspace.hidden?.length) delete workspace.hidden;
    });
    listed();
  };
  const manage = (chat, what, asked) => {
    const row = rows.get(chat.id);
    if (what === 'rename') { row.title = asked.title; chat.fresh = false; listed(); }
    if (what === 'hide') place(chat, 'hidden');
    if (what === 'show' || what === 'reopen') place(chat, 'chats');
    if (what === 'close') {
      if (chat.working && asked.stop !== true) return json({ ok: false, needsConfirm: true, error: '' }, 409);
      if (chat.working) stop(chat);
      place(chat, 'closed');
    }
    return json({ ok: true, hidden: what === 'hide' ? ['fire'] : [], title: row.title });
  };
  for (const chat of chats.values()) projection.options[chat.id] = copy(chat.options);
  const outline = (chat) => ({ sessionId: chat.id, omittedEntries: 0, entries: list(chat).filter((one) => one.role === 'user')
    .map((one) => ({ itemId: one.turnItemId, sequence: one.sequence, preview: one.text,
      imageCount: one.orca.body.blocks.filter(({ type }) => type === 'image-ref').length })) });

  // ── what is said aloud: files in the app, one for each phrase ────────────
  const SLOTS = 100_000;  // the engine's: a phrase's place is its turn's place and its own. Zero is "nothing heard yet"
  const phrases = (chat) => list(chat).filter((item) => item.kind === 'turn' && item.orca.body.completedAt).flatMap((whole) => {
    let at = -1;
    return list(chat).filter((item) => item.turnItemId === whole.itemId && item.role === 'assistant').flatMap((item) => (speech?.[item.text] ?? [])
      .map((one) => ({ ...one, speechId: `${whole.itemId}#${at += 1}`, turnId: whole.itemId, sequence: (whole.sequence + 1) * SLOTS + at, messageId: item.itemId })));
  });

  // ── pictures: the story's are files in the app, the person's own stay here ─
  const uploads = new Map();
  const drawn = (address) => {
    const url = typeof address === 'string' && address.includes('/api/chats/') ? new URL(address, location.href) : null;
    if (!url || !/\/image$/.test(url.pathname)) return address;
    const path = url.searchParams.get('path') ?? '';
    return pictures.get(path)?.url ?? `/demo/${path.split('/').pop().replace(/\.\w+$/, '')}.webp`;
  };
  const source = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'), written = Element.prototype.setAttribute;
  Object.defineProperty(HTMLImageElement.prototype, 'src', { ...source, set(value) { source.set.call(this, drawn(value)); } });
  HTMLImageElement.prototype.setAttribute = function (name, value) { written.call(this, name, name === 'src' ? drawn(value) : value); };
  const upload = (chat, what, asked) => {
    if (what === 'start') {
      const id = uuid();
      uploads.set(id, { name: asked.name ?? asked.fileName ?? 'picture', type: asked.mimeType ?? asked.mime ?? '', parts: [], bytes: 0 });
      return { ok: true, uploadId: id };
    }
    if (what === 'stage') return { ok: true, staged: (asked.paths ?? []).length, sent: [] };
    const one = uploads.get(asked.uploadId);
    if (!one) return null;
    if (what === 'append') {
      const bytes = Uint8Array.from(atob(asked.contentBase64), (c) => c.charCodeAt(0));
      one.parts.push(bytes);
      one.bytes += bytes.length;
      return { ok: true, receivedBytes: one.bytes };
    }
    uploads.delete(asked.uploadId);
    if (what === 'abort') return { ok: true };
    const path = `/Demo/${asked.uploadId}/${one.name}`, image = /^image\//.test(one.type) || /\.(png|jpe?g|gif|webp|heic)$/i.test(one.name);
    pictures.set(path, { name: one.name, image, url: URL.createObjectURL(new Blob(one.parts, one.type ? { type: one.type } : {})) });
    return { ok: true, path, name: one.name, byteLength: one.bytes };
  };

  // ── the look and the settings the page keeps ─────────────────────────────
  const shared = http['GET /api/settings/shared']?.body ?? { ok: true, revision: 0, values: {} };
  const share = (values) => {
    Object.assign(shared.values, values);
    shared.revision += 1;
    return shared;
  };

  // ── what the page asks ───────────────────────────────────────────────────
  const command = ({ action, target = {}, arguments: given = {}, ...rest }) => {
    const chat = chats.get(target.id), view = (value) => json({ ok: true, result: { view: { ok: true, ...value } } });
    const asked = { ...rest, ...given };
    if (action === 'chats.setOption' && chat) return view({ options: set(chat, asked.key, asked.value) });
    if (target.kind === 'workspace' && asked.agent) return view(start({ ...asked, worktree: target.id }));
    return null;
  };
  const answers = (method, path, url, asked) => {
    if (method === 'GET' && path === '/api/companion-projection') return json(projection);
    if (method === 'GET' && path === '/api/chats') return json({ chats: [...chats.values()].map(facts), selected });
    if (path === '/api/chats/select') return select(asked.sessionId);
    if (path === '/api/turn') return chats.has(asked.sessionId ?? selected) ? turn(chats.get(asked.sessionId ?? selected), asked.text ?? '', asked.attachments) : no();
    if (path === '/api/cancel') return stop(chats.get(asked.conversationId ?? selected));
    if (path === '/api/consent') return answer(chats.get(selected), asked.requestId, chats.get(selected)?.choices?.[asked.choice], 12);
    if (path === '/api/workspaces/start') return json(start(asked));
    if (path === '/api/workspaces/default') {
      const body = http[`GET /api/workspaces/models?worktree=${asked.worktree}&agent=${asked.agent}`]?.body;
      if (!body) return no();
      body.pinned = { ...body.pinned, [asked.key]: asked.value || undefined };
      return json(body);
    }
    if (path === '/api/settings/shared' && method === 'POST') return json(share(asked.values ?? {}));
    // Pair a phone, wherever Fire has it, is the way out of the demo: the app opens its pairing screen (DemoScreen.swift).
    if (path === '/api/phone/pair') { window.webkit?.messageHandlers?.demoPair?.postMessage(null); return new Promise(() => {}); }
    if (path === '/api/lease') return json({ ok: true, ...JSON.parse(sockets['/api/streams']['/api/lease'][0].data) });
    if (/^\/api\/orca\/live\/chats$|^\/api\/notifications\/(seen|visible)$/.test(path)) return json({ ok: true });
    if (path === '/api/commands' && method === 'POST') return command(asked);
    const [, id, what] = path.match(/^\/api\/chats\/([^/]+)\/(.+)$/) ?? path.match(/^\/api\/sessions\/([^/]+)\/(.+)$/) ?? [];
    const chat = chats.get(id);
    if (!chat) return null;
    if (path.startsWith('/api/sessions/')) {
      if (what === 'speech') return json({ sessionId: id, afterSequence: +(url.searchParams.get('after_sequence') ?? 0), speech: phrases(chat)
        .filter((one) => one.sequence > +(url.searchParams.get('after_sequence') ?? 0))
        .map(({ speechId, turnId, sequence, messageId }) => ({ speechId, turnId, sequence, mime: 'audio/ogg; codecs=opus', bytes: 0, messageId })) });
      if (what === 'speech-text') return json({ sessionId: id, turnId: url.searchParams.get('turn'), phrases: phrases(chat)
        .filter((one) => one.turnId === url.searchParams.get('turn')).map(({ speechId, sequence, messageId, text }) => ({ speechId, sequence, messageId, text })) });
      if (/^speech-(floor|playback|failure)$/.test(what)) return new Response(null, { status: 204 });
      const one = phrases(chat).find(({ speechId }) => what === `speech/${speechId}`);
      return one ? plain(`/demo/${one.file}`) : null;
    }
    if (what === 'options') return method === 'GET' ? json(chat.options) : json({ ok: true, options: set(chat, asked.key, asked.value) });
    if (what === 'where' || (what === 'speech' && method === 'GET')) return json(chat[what]);
    if (/^(rename|hide|show|close|reopen)$/.test(what)) return manage(chat, what, asked);
    if (what === 'handoff') {
      let worktree = '';
      each(projection.trees[homeOf(id)], (workspace) => { if (workspace.chats.some((one) => one.sessionId === id)) worktree = workspace.id; });
      const known = http[`GET /api/workspaces/agents?worktree=${worktree}`]?.body, { agent, title } = rows.get(id);
      if (method === 'POST') return json({ ...start({ ...asked, worktree }), agent: asked.agent, warning: null });
      return json({ sessionId: id, agent, title, worktreeId: worktree, workingDirectory: null, status: 'current',
        capturedText: list(chat).filter((one) => one.kind === 'message').map((one) => one.text).join('\n\n'),
        transcriptPath: null, error: null, agents: known?.agents ?? [], defaultAgent: agent });
    }
    if (what === 'outline') return json(outline(chat));
    if (what === 'image') return plain(drawn(url.href));
    if (what === 'acknowledge-attention') return json({ acknowledged: true });
    if (what.startsWith('attachments/')) { const said = upload(chat, what.slice(12), asked); return said ? json(said) : no(); }
    const [, item, does] = what.match(/^(?:requests|approvals)\/(.+?)(?:\/(answer|cancel))?$/) ?? [];
    if (item && does === 'answer') return answer(chat, item, chat.answers?.[asked.answers?.[0]?.optionIds?.[0]], 8);
    if (item && does === 'cancel') return chat.actionable.includes(item) && chat.stops ? (rest(chat), stage(chat, chat.stops), json({ ok: true, value: { cancelled: true } })) : no(409);
    if (item) return answer(chat, item, chat.choices?.[asked.optionId], 12);
    return null;
  };
  const plain = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href);
    if (!/^\/(api|ws)\//.test(url.pathname)) return plain(input, init);
    const method = (init?.method ?? input.method ?? 'GET').toUpperCase(), path = decodeURIComponent(url.pathname);
    let asked = {};
    try { asked = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') ?? {}; } catch { /* bytes */ }
    const own = await answers(method, path, url, asked);
    if (own) return own;
    const said = http[`${method} ${path}${decodeURIComponent(url.search).replace('&handoff=true', '')}`] ?? http[`${method} ${path} ${asked.operation} ${asked.action ?? ''}`]
      ?? http[`${method} ${path}`];
    if (!said) unanswered.push(`${method} ${path}${asked.action ? ` ${asked.action}` : ''}`);
    return said ? json(said.body, said.status) : no();
  };
  navigator.sendBeacon = () => true;

  // A stream the page holds open: it opens, says how things stand, and stays.
  const opens = (path) => {
    const id = path.match(/^\/api\/chats\/(.+)\/watch$/)?.[1];
    if (id) return chats.has(id) ? [watched(chats.get(id))] : [];
    if (path === '/api/orca/live') return [journals()];
    if (path === '/api/events') {
      const chat = chats.get(selected);
      if (chat) wait(() => stands(chat));
      return chat ? [{ event: 'chat_selected', chat: facts(chat), items: list(chat) }, { event: 'chat_queue', sessionId: chat.id, ...queue }] : [];
    }
    return (sockets['/api/streams'][path] ?? []).map((one) => JSON.parse(one.data));
  };
  class Held extends EventTarget {
    constructor(url) {
      super();
      this.url = String(new URL(url, location.href));
      this.readyState = 0;
      this.path = decodeURIComponent(new URL(this.url).pathname);
      this.tab = new URL(this.url).searchParams.get('tab');
      held.add(this);
      wait(() => { if (this.readyState === 0) { this.readyState = 1; this.tell(new Event('open')); this.begin(); } });
    }
    tell(event) { this[`on${event.type}`]?.(event); this.dispatchEvent(event); }
    hear(data) { this.tell(new MessageEvent('message', { data: JSON.stringify(data) })); }
    // The page's own tab is the one that has the chat.
    mine(said, tab) { return tab && said.tab ? { ...said, tab } : said; }
    begin() {}
    says() {}
    close() { this.readyState = this.constructor.CLOSED; held.delete(this); }
  }
  window.EventSource = class EventSource extends Held {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 2;
    begin() { for (const one of opens(this.path)) this.hear(this.mine(one, this.tab)); }
    says(path, said) { if (this.path === path) this.hear(this.mine(said, this.tab)); }
  };
  window.WebSocket = class WebSocket extends Held {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    begin() { if (this.path !== '/api/streams') for (const one of sockets[this.path] ?? []) this.hear(this.mine(one, this.tab)); }
    open = new Map();
    says(path, said) {
      if (this.path === path) this.hear(said);
      for (const [id, at] of this.open) if (at === path) this.hear({ id, type: 'message', data: JSON.stringify(said) });
    }
    send(text) {
      if (this.path !== '/api/streams') return;
      const said = JSON.parse(text);
      if (said.op === 'close') this.open.delete(said.id);
      if (said.op !== 'open') return;
      const url = new URL(said.url, location.href), path = decodeURIComponent(url.pathname);
      wait(() => {
        this.open.set(said.id, path);
        this.hear({ id: said.id, type: 'open' });
        for (const one of opens(path)) this.hear({ id: said.id, type: 'message', data: JSON.stringify(this.mine(one, url.searchParams.get('tab'))) });
      });
    }
  };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('The demo has no microphone.', 'NotAllowedError'));

  // The window as the story opens it, and the app's own message box, whatever the default is. Two panes side by side need an
  // iPad's width: on a folding phone, which stands upright too, the first two chats stand one over the other.
  if (Math.min(screen.width, screen.height) < 700) for (const key in stored) if (key.startsWith('fire.split-layout.ws:')) {
    const { groups, focusedGroupId } = JSON.parse(stored[key]), two = Object.keys(groups).slice(0, 2);
    stored[key] = JSON.stringify({ groups: Object.fromEntries(two.map((id) => [id, groups[id]])), focusedGroupId,
      layout: { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', groupId: two[0] }, second: { type: 'leaf', groupId: two[1] } } });
  }
  try {
    for (const key in stored) localStorage.setItem(key, stored[key]);
    localStorage.setItem('fire.message-box.v1', 'iphone');
  } catch { /* none */ }
  selected = stored['fire.last-chat.orca'];
  Object.defineProperty(window, 'fireDemo', { value: { unanswered, chats, rows } });

  // What needs a computer, a microphone or an account. It stands greyed where Fire has it; all the rest works.
  const AWAY = [
    '.se-voice-orb', '[aria-label="Conversation"]', '[aria-label="Push to talk"]', '[aria-label="Dictation"]',  // talking
    '.se-voice-id-dock-toggle:not(.fm-voice-output-mute)', '.se-voice-settings-trigger', '.fm-voice-chip',  // Voice ID, voices
    '[aria-label="Continue in terminal"]', '[aria-label^="Open in "]', '.fm-add-project', '[aria-label="Run setup"]',
  ].join();
  const SAID = /^(open in\b|reveal|show in|new terminal|continue in terminal|add (a )?(project|folder)|sign in|connect\b|manage accounts|check for updates|update\b)/i;
  const ROWS = /^(setup|report a problem)$/i;  // in Settings: a row whose button only says Open
  const away = (part) => part.matches(AWAY) || SAID.test((part.getAttribute('aria-label') || part.textContent).trim())
    || ROWS.test(part.closest('.fr-row')?.querySelector('.fr-row-name')?.textContent.trim() ?? '');
  const grey = () => {
    for (const part of document.querySelectorAll('button, .fm-settings-page-content :is(input, textarea)')) if (!part.disabled && away(part)) part.disabled = true;
    // No voice here: the wheel stands as Fire draws it where there is none.
    for (const orb of document.querySelectorAll('.se-voice-orb')) if (orb.dataset.state !== 'unsupported') orb.dataset.state = 'unsupported';
  };
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = 'button:disabled{opacity:var(--opacity-disabled);cursor:default}button:disabled :disabled{opacity:1}';
    new MutationObserver(grey).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'class', 'data-state'] });
    grey();
  });
})(window.FIRE_DEMO);
