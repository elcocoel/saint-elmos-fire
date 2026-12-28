// The demo in Fire for iPhone: Fire's own page, with no computer. Run in the page before any of its own scripts
// (DemoScreen.swift), it answers everything the page asks from answers.json, recorded from Fire's engine about two
// made-up chats (record.mjs), and a message with one of the answers in words.json. Nothing leaves the phone, there is
// no microphone, and no agent runs. What needs a computer keeps its place and is greyed as Fire greys any button: it is
// disabled.
(function (answers) {
  const { stored, http, sockets, answers: replies } = answers;
  const streams = sockets['/api/streams'];
  const wait = (then) => setTimeout(then, 0);
  if (!crypto.randomUUID) crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (+c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> +c / 4).toString(16));

  const plain = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href);
    if (!/^\/(api|ws)\//.test(url.pathname)) return plain(input, init);
    const method = (init?.method ?? input.method ?? 'GET').toUpperCase();
    const asked = method === 'POST' && typeof init?.body === 'string' ? JSON.parse(init.body || '{}') : {};
    if (method === 'POST' && url.pathname === '/api/chats/select') return json(select(asked.sessionId));
    if (method === 'POST' && url.pathname === '/api/turn') return json(turn(asked.text ?? ''));
    if (method === 'POST' && url.pathname === '/api/settings/shared') return json(set(asked.values ?? {}));
    const path = decodeURIComponent(url.pathname), chat = path.match(/^\/api\/chats\/([^/]+)\/outline$/);
    if (chat) return json(outline(chat[1]));
    const said = http[`${method} ${path}${decodeURIComponent(url.search)}`] ?? http[`${method} ${path} ${asked.operation} ${asked.action ?? ''}`]
      ?? http[`${method} ${path}`] ?? http[`${method} ${path.replace('demo~demo', 'demo~menu')}`];
    return said ? json(said.body, said.status) : json({ ok: false, error: 'This is a demo.' }, 404);
  };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  navigator.sendBeacon = () => true;

  // The look the person picks, kept by the page itself; here it only has to be answered.
  const shared = http['GET /api/settings/shared']?.body ?? { ok: true, revision: 0, values: {} };
  const set = (values) => {
    Object.assign(shared.values, values);
    shared.revision += 1;
    return shared;
  };

  // The chats as they stand on this phone, until the demo is closed.
  const chats = http['GET /api/chats'].body.chats;
  const items = {};
  for (const { sessionId } of chats) items[sessionId] = JSON.parse(streams[`/api/chats/${sessionId}/watch`][0].data).items;
  let selected = 'demo~demo', sent = 0;
  const held = new Set();
  /** Says something on every stream of that name that is open. */
  const tell = (path, said) => { for (const one of held) one.says(path, said); };
  const both = (chat, said) => { tell('/api/events', said); tell(`/api/chats/${chat}/watch`, said); };
  const state = (chat, turnItemId = null) => ({ event: 'chat_state', sessionId: chat, working: !!turnItemId, actionablePromptIds: [], turnItemId });

  const select = (sessionId) => {
    const chat = chats.find((one) => one.sessionId === sessionId) ?? null;
    selected = chat?.sessionId ?? null;
    wait(() => {
      tell('/api/events', { event: 'chat_selected', chat, items: items[selected] ?? [] });
      tell('/api/events', state(selected));
    });
    return { ok: true, chat };
  };

  const outline = (sessionId) => ({ sessionId, omittedEntries: 0, entries: (items[sessionId] ?? []).filter((one) => one.role === 'user')
    .map((one) => ({ itemId: one.turnItemId, sequence: one.sequence, preview: one.text, imageCount: 0 })) });

  /** A message is sent: it is answered here, a few words at a time, in the form Fire's engine says it. */
  const turn = (text) => {
    const chat = selected, all = items[chat], id = `demo-sent-${sent += 1}`, at = Date.now(), sequence = all.length;
    const { demo } = replies.find((one) => new RegExp(one.when, 'i').test(text));
    let revision = 0;
    const put = (item) => {
      const now = { ...item, revision: revision += 1, observedAt: at, orca: { ...item.orca, observedAt: at } };
      const known = all.findIndex((one) => one.itemId === now.itemId);
      if (known < 0) all.push(now); else all[known] = now;
      both(chat, { event: 'chat_item', sessionId: chat, item: now });
    };
    const whole = (stands, outcome, more) => put({ itemId: id, sequence, kind: 'turn', turnItemId: null, turn: { state: stands, outcome },
      orca: { body: { kind: 'turn', state: stands, outcome, startedAt: at, ...more } } });
    const words = (role, itemId, place, said, more) => put({ itemId, sequence: sequence + place, kind: 'message', turnItemId: id, role, text: said, ...more,
      orca: { body: { kind: 'message', role, blocks: [{ type: 'text', text: said }] }, turnScope: { kind: 'turn', turnItemId: id } } });
    const parts = demo.split(/(?<= )/);
    wait(() => {
      whole('running', null);
      words('user', `${id}:user`, 1, text, { origin: 'typed' });
      both(chat, state(chat, id));
    });
    const next = (count) => {
      words('assistant', `${id}:answer`, 2, parts.slice(0, count).join(''));
      if (count < parts.length) return void setTimeout(next, 60, count + 2);
      whole('completed', 'success', { completedAt: Date.now() });
      both(chat, state(chat));
    };
    setTimeout(next, 900, 2);
    return { ok: true, userItemId: `${id}:user` };
  };
  const watched = (path) => {
    const chat = path.match(/^\/api\/chats\/([^/]+)\/watch$/)?.[1];
    if (!chat || !items[decodeURIComponent(chat)]) return streams[path] ?? [];
    return [{ type: 'message', data: JSON.stringify({ ...JSON.parse(streams[decodeURIComponent(path)][0].data), items: items[decodeURIComponent(chat)] }) }];
  };

  // A stream the page holds open: it opens, says what was recorded, and stays.
  class Held extends EventTarget {
    constructor(url) {
      super();
      this.url = String(new URL(url, location.href));
      this.readyState = 0;
      this.path = new URL(this.url).pathname;
      this.tab = new URL(this.url).searchParams.get('tab');
      held.add(this);
      wait(() => { if (this.readyState === 0) { this.readyState = 1; this.tell(new Event('open')); this.begin(); } });
    }
    tell(event) { this[`on${event.type}`]?.(event); this.dispatchEvent(event); }
    hear(data) { this.tell(new MessageEvent('message', { data: typeof data === 'string' ? data : JSON.stringify(data) })); }
    // The page's own tab is the one that has the chat.
    mine(said, tab) { return tab && said.tab ? { ...said, tab } : said; }
    begin() {}
    says() {}
    close() { this.readyState = this.constructor.CLOSED; held.delete(this); }
  }
  window.EventSource = class EventSource extends Held {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 2;
    begin() { for (const one of watched(this.path)) this.hear(this.mine(JSON.parse(one.data), this.tab)); }
    says(path, said) { if (decodeURIComponent(this.path) === path) this.hear(this.mine(said, this.tab)); }
  };
  window.WebSocket = class WebSocket extends Held {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    begin() { if (this.path !== '/api/streams') for (const one of sockets[this.path] ?? []) this.hear(this.mine(one, this.tab)); }
    open = new Map();
    says(path, said) { for (const [id, at] of this.open) if (at === path) this.hear({ id, type: 'message', data: JSON.stringify(said) }); }
    send(text) {
      if (this.path !== '/api/streams') return;
      const said = JSON.parse(text);
      if (said.op === 'close') this.open.delete(said.id);
      if (said.op !== 'open') return;
      const url = new URL(said.url, location.href);
      wait(() => {
        this.open.set(said.id, decodeURIComponent(url.pathname));
        this.hear({ id: said.id, type: 'open' });
        for (const one of watched(url.pathname)) {
          this.hear({ id: said.id, type: one.type, data: JSON.stringify(this.mine(JSON.parse(one.data), url.searchParams.get('tab'))) });
        }
      });
    }
  };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('The demo has no microphone.', 'NotAllowedError'));

  // The one chat open, and the app's own message box, whatever the default is.
  try {
    for (const key in stored) localStorage.setItem(key, stored[key]);
    localStorage.setItem('fire.message-box.v1', 'iphone');
  } catch { /* none */ }

  // What works without a computer: moving about, reading, writing, the look, and what the page itself keeps in
  // Settings. The rest is greyed where it stands.
  const WORKS = ['.fm-phone-sheet-button', '.fm-icon--home', '.fm-shead-button', '.fm-row', '.fm-close', '.fm-icon[aria-label$=" panel"]',
    '.fm-icon[aria-label="Appearance"]', '.fm-appearance button:not(.fm-menu-item)', '[role="tab"]', '.fm-transcript-viewport button:not([aria-label="Play"])',
    '.fm-message-rail-tick', '.se-composer-send', '.fm-chat-gear-button', '.fm-chat-gear button',
    '.fm-icon[aria-label="Settings"]', '.fm-settings-page-links button', ':root:has(.fm-settings-page-links) .fm-overlay-item'].join();
  // Fire's page keeps what these pages of Settings choose, so they work; the apps a workspace opens in are the computer's.
  const KEPT = ['Daily use', 'Appearance'], CHOICES = '[role="switch"], [role="radio"], .fm-picker-trigger, .fm-volume-slider, .fm-settings-field';
  const kept = (part) => part.matches(CHOICES) && part.closest('.fm-settings-fold')?.querySelector('.fr-row-name')?.textContent !== 'Open in'
    && KEPT.includes(part.closest('.fm-settings-page-content, .fm-settings-page-layout')?.querySelector('h1')?.textContent);
  const grey = () => {
    for (const part of document.querySelectorAll('button, .fm-settings-page-content :is(input, textarea)')) {
      if (!part.disabled && !part.matches(WORKS) && !kept(part)) part.disabled = true;
    }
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
