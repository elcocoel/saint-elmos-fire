// The demo in Fire for iPhone and iPad (apps/ios/demo): what it holds, and that its question, approval, message and new chat go on.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const demo = (name: string) => new URL(`../demo/${name}`, import.meta.url);
const read = (name: string) => readFileSync(demo(name), 'utf8');
const recorded = JSON.parse(read('answers.json')), story = JSON.parse(read('story.json'));

test('nothing of a computer, an account or a person is in it', () => {
  for (const name of ['answers.json', 'story.json', 'voice/voice.json']) {
    assert.deepEqual(read(name).match(/127\.0\.0\.1|localhost|\/Users\/|["\s]\/home\/\w|\/private\/|\/var\/folders|[\w.]+@[\w-]+\.(com|net|org|gg)\b|sk-\w{8}/g) ?? [], [], name);
  }
});

test("every word in a chat is the story's", () => {
  const told = new Set<string>();
  const hear = (value: unknown) => {
    if (typeof value === 'string') told.add(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(hear);
  };
  hear(story);
  const said: string[] = [];
  const look = (value: any) => {
    if (!value || typeof value !== 'object') return;
    if (value.kind === 'message' && typeof value.text === 'string') said.push(value.text);
    Object.values(value).forEach(look);
  };
  look(recorded.chats);
  assert.ok(said.length > 20);
  assert.deepEqual(said.filter((text) => !told.has(text)), []);
});

test('every sound and picture it names is a file in the app', () => {
  const phrases = Object.values(recorded.speech).flat() as { file: string }[];
  assert.ok(phrases.length);
  for (const { file } of phrases) assert.ok(existsSync(demo(file)), file);
  for (const [, name] of JSON.stringify(recorded.chats).matchAll(/([\w-]+)\.png/g)) assert.ok(existsSync(demo(`pictures/${name}.webp`)), name);
});

/** demo.js in a page with nothing in it: its clock is ours, and any request it lets out is a failure. */
function opened() {
  const timers: { at: number; then: () => void; id: number }[] = [];
  let now = 0, id = 0;
  class Node extends EventTarget { setAttribute() {} }
  class Picture extends Node { get src() { return ''; } set src(_: string) {} }
  const window: any = {
    FIRE_DEMO: recorded, location: { href: 'fire-demo://demo/' }, navigator: {}, screen: { width: 402, height: 874 }, localStorage: { setItem() {} }, crypto: globalThis.crypto,
    document: new EventTarget(), Element: Node, HTMLImageElement: Picture, MutationObserver: class { observe() {} },
    URL, Response, Event, EventTarget, MessageEvent, Blob, DOMException, atob, Date, console,
    setTimeout: (then: () => void, ms = 0) => { timers.push({ at: now + ms, then, id: id += 1 }); return id; },
    clearTimeout: (which: number) => { const at = timers.findIndex((one) => one.id === which); if (at >= 0) timers.splice(at, 1); },
    fetch: (url: string) => { throw new Error(`left the page: ${url}`); },
  };
  window.window = window;
  vm.runInNewContext(read('demo.js'), window);
  const pass = (seconds: number) => {
    for (const end = now + seconds * 1000; ;) {
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      if (!timers.length || timers[0].at > end) { now = end; return; }
      const next = timers.shift()!;
      now = next.at;
      next.then();
    }
  };
  const ask = async (path: string, body?: object) => {
    const answer = await window.fetch(path, body ? { method: 'POST', body: JSON.stringify(body) } : undefined);
    return { status: answer.status, body: await answer.json() };
  };
  const chat = (title: string) => {
    const [key] = [...window.fireDemo.rows].find(([, row]: any) => row.title === title);
    return window.fireDemo.chats.get(key);
  };
  const last = (one: any) => [...one.items.values()].filter((item: any) => item.kind === 'message').at(-1).text;
  return { ask, pass, chat, last, page: window };
}

test('a question is answered, and the work goes on to the end of that answer', async () => {
  for (const [at, option] of story.chats.find((one: any) => one.id === 'phone').asks.options.entries()) {
    const { ask, pass, chat, last } = opened(), phone = chat('Phone fix');
    const item = phone.actionable[0], { status } = await ask(`/api/chats/${phone.id}/requests/${item}/answer`, { answers: [{ optionIds: [`o${at}`] }] });
    assert.equal(status, 200);
    pass(120);
    assert.equal(phone.working, false);
    assert.equal(last(phone), option.says);
  }
});

test('an approval: yes ends with its words, no with Fire\'s own refused state and no words', async () => {
  const { says } = story.chats.find((one: any) => one.id === 'release').wants;
  for (const [optionId, end] of [['once', says], ['reject', null]] as const) {
    const { ask, pass, chat, last } = opened(), release = chat('Release'), words = last(release);
    const options = release.items.get(release.actionable[0]).approval.options.map((one: any) => one.id);
    const pick = options.find((one: string) => one.includes(optionId));
    assert.equal((await ask(`/api/chats/${release.id}/approvals/${release.actionable[0]}`, { optionId: pick })).status, 200);
    pass(120);
    assert.equal(release.working, false);
    assert.equal(last(release), end ?? words);
  }
});

test('the rest of the work goes on by itself, and the coordinator has the last word', () => {
  const { pass, chat, last } = opened();
  pass(600);
  assert.equal(last(chat('Coordinator')), story.chats[0].when.says);
});

test('every chat can be asked what the page asks', async () => {
  const { ask, page } = opened();
  for (const id of page.fireDemo.chats.keys()) for (const what of ['options', 'where', 'speech', 'outline', 'handoff']) {
    assert.equal((await ask(`/api/chats/${encodeURIComponent(id)}/${what}`)).status, 200, `${id} ${what}`);
  }
});

test('a message is answered with the demo\'s one line, in a chat of the story and in a new one', async () => {
  const { ask, pass, chat, last, page } = opened(), tokens = chat('Theme tokens');
  assert.equal((await ask('/api/turn', { sessionId: tokens.id, text: 'Hello' })).status, 200);
  pass(30);
  assert.equal(last(tokens), story.typed);
  const post = chat('Launch post');
  await ask('/api/turn', { sessionId: post.id, text: 'Hello' });
  pass(600);
  assert.equal(post.working, false);
  assert.equal(last(post), story.typed);
  const { body } = await ask(`/api/chats/${tokens.id}/handoff`), made = await ask(`/api/chats/${tokens.id}/handoff`, { agent: body.agents[0], prompt: 'Hello' });
  pass(30);
  assert.equal(last(page.fireDemo.chats.get(made.body.sessionId)), story.typed);
});

test('a finished reply of the story can be heard', async () => {
  const { ask, chat } = opened();
  for (const title of ['Theme tokens', 'Coordinator']) {
    const { id, items } = chat(title), { body } = await ask(`/api/sessions/${id}/speech?after_sequence=0`);
    const replies = [...items.values()].filter((item: any) => item.role === 'assistant').map((item: any) => item.itemId);
    assert.deepEqual([...new Set(body.speech.map((one: any) => one.messageId))], replies);
  }
});
