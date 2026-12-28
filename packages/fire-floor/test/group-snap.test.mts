// The window's row of groups when it scrolls sideways (group-snap.ts, window-group-frame.css): a group brought into view
// lands whole on a group's start, or at the row's end, which is where its groups end. No group grows past its own
// width to fill the window, so a group opened beside the others never hides them.
//   tsx --test packages/fire-floor/test/group-snap.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { snapReveal } from '@elmo/transcript/orca/components/tab-bar/tab-strip-reveal.ts';

// The iPad 11-inch in portrait: 738px for groups of 320, 320, 320 and a bot's 540 (its chat and its page).
const STARTS = [0, 320, 640, 960];
const CONTENT = 1500;
const WIDTH = 738;
const FURTHEST = CONTENT - WIDTH;

test('a focused group comes into view whole, on a group\'s start or the row\'s end', () => {
  // The bot group (960–1500) from the start: the row's end, where it ends.
  assert.equal(snapReveal(STARTS, 0, WIDTH, FURTHEST, 960, 1500), FURTHEST);
  // The second group from the far end: its own start.
  assert.equal(snapReveal(STARTS, FURTHEST, WIDTH, FURTHEST, 320, 640), 320);
  // A group already whole in view: nothing moves.
  assert.equal(snapReveal(STARTS, 320, WIDTH, FURTHEST, 640, 960), 320);
  // The third group past the end of the view at 0: the first start that shows its end (320), not its own start.
  assert.equal(snapReveal(STARTS, 0, WIDTH, FURTHEST, 640, 960), 320);
});

test('a group opened beside a wide one shows beside it, the wide one still on screen', () => {
  // A Mac window's 1080px for groups: a bot's group of two chats and its page (866), and a workspace opened beside (320).
  const starts = [0, 866];
  const width = 1080;
  const furthest = 866 + 320 - width;
  const at = snapReveal(starts, 0, width, furthest, 866, 1186);
  assert.equal(at, furthest, 'the row moves only as far as its groups go');
  assert.ok(866 - at >= width / 2, 'most of the bot group stays in view');
});

// ── the row gets narrower ───────────────────────────────────────────────────

type Watch = { row: unknown; tell: (entries: { contentRect: { width: number } }[]) => void };
const watches = new Set<Watch>();
(globalThis as Record<string, unknown>).ResizeObserver = class {
  private watch?: Watch;
  constructor(private tell: Watch['tell']) {}
  observe(row: unknown) { this.watch = { row, tell: this.tell }; watches.add(this.watch); }
  disconnect() { if (this.watch) watches.delete(this.watch); }
};
const { keepInView, revealInUse } = await import('../src/group-snap.ts');

/** A row of groups, each its panes' widths; one pane is in use. */
function window_(room: number, groups: number[][], used: [number, number]) {
  const row = Object.assign(new EventTarget(), {
    scrollLeft: 0, clientWidth: room, scrollWidth: groups.flat().reduce((a, b) => a + b, 0), clientLeft: 0,
    classList: { contains: (name: string) => name === 'fm-window-groups' },
    getBoundingClientRect: () => ({ left: 0, width: row.clientWidth }),
    querySelectorAll: () => frames,
  });
  let at = 0;
  const frames = groups.map((panes, g) => {
    const start = at;
    const width = panes.reduce((a, b) => a + b, 0);
    const pane = panes.map((wide) => { const from = at; at += wide; return { getBoundingClientRect: () => ({ left: from - row.scrollLeft, width: wide }) }; });
    return { closest: () => row, getBoundingClientRect: () => ({ left: start - row.scrollLeft, width }),
      querySelector: () => (g === used[0] ? pane[used[1]] : null) };
  });
  const narrow = (width: number) => { row.clientWidth = width; for (const one of [...watches]) if (one.row === row) one.tell([{ contentRect: { width } }]); };
  narrow(room);
  return { row, group: frames[used[0]] as unknown as Element, narrow };
}
const rest = (ms: number) => new Promise((done) => setTimeout(done, ms));

test('a side panel opens: the chat in use comes back whole, moved no further than that', () => {
  const { row, group, narrow } = window_(738, [[320], [320]], [1, 0]);
  const stop = keepInView(group);
  narrow(738);
  assert.equal(row.scrollLeft, 0, 'it all fits');
  narrow(434);
  assert.equal(row.scrollLeft, 640 - 434);
  stop();
  row.scrollLeft = 0;
  narrow(400);
  assert.equal(row.scrollLeft, 0, 'stopped');
});

test('a workspace wider than the row: its pane in use is the one that shows whole', () => {
  const { row, group, narrow } = window_(738, [[320, 320], [320]], [0, 1]);
  const stop = keepInView(group);
  narrow(738); narrow(434);
  assert.equal(row.scrollLeft, 640 - 434, 'the second pane, not the workspace\'s start');
  revealInUse(group);
  assert.equal(row.scrollLeft, 640 - 434, 'whole already: nothing moves');
  stop();
});

test('a row of panes with no workspace around it: its pane in use comes back whole', () => {
  let narrower: Watch['tell'] = () => {};
  const at = [0, 320];
  const panes = at.map((from) => ({ closest: (of: string) => (of === '.fm-panes' ? row : null),
    getBoundingClientRect: () => ({ left: from - row.scrollLeft, width: 320 }) }));
  const row = Object.assign(new EventTarget(), {
    scrollLeft: 0, clientWidth: 700, scrollWidth: 640, clientLeft: 0,
    classList: { contains: () => false }, closest: (of: string) => (of === '.fm-panes' ? row : null),
    getBoundingClientRect: () => ({ left: 0, width: row.clientWidth }), querySelectorAll: () => panes, querySelector: () => panes[1],
  }) as unknown as HTMLElement & { clientWidth: number };
  const stop = keepInView(row);
  narrower = [...watches].find((one) => one.row === row)!.tell;
  for (const width of [700, 434]) { row.clientWidth = width; narrower([{ contentRect: { width } }]); }
  assert.equal(row.scrollLeft, 640 - 434);
  stop();
});

test('a row that gets wider moves nothing', () => {
  const { row, group, narrow } = window_(400, [[320], [320]], [1, 0]);
  const stop = keepInView(group);
  narrow(400); narrow(500);
  assert.equal(row.scrollLeft, 0);
  stop();
});

test('a person scrolling the row is never moved: the chat comes back once they let go and the row rests', async () => {
  const { row, group, narrow } = window_(738, [[320], [320]], [1, 0]);
  const stop = keepInView(group);
  narrow(738);
  row.dispatchEvent(new Event('touchstart'));
  narrow(434);
  await rest(200);
  assert.equal(row.scrollLeft, 0, 'a finger is on it');
  row.dispatchEvent(new Event('touchend'));
  assert.equal(row.scrollLeft, 0, 'it still runs on');
  await rest(250);
  assert.equal(row.scrollLeft, 640 - 434);
  row.scrollLeft = 0;
  row.dispatchEvent(new Event('touchstart')); row.dispatchEvent(new Event('scroll')); row.dispatchEvent(new Event('touchend'));
  await rest(250);
  assert.equal(row.scrollLeft, 0, 'their own scroll stays where they left it');
  row.dispatchEvent(new Event('wheel'));
  narrow(420);
  assert.equal(row.scrollLeft, 0, 'a wheel is a person too');
  await rest(250);
  assert.equal(row.scrollLeft, 640 - 420);
  stop();
});

test('on touch the frame keeps its chat in use in view; with a mouse the row rests where its groups start, and only there', async () => {
  const { readFileSync } = await import('node:fs');
  const frame = readFileSync(new URL('../src/window-group-frame.tsx', import.meta.url), 'utf8');
  assert.match(frame, /if \(focused && at\.current && touchLayout\(\)\) revealInUse\(at\.current\); \}, \[at, focused, front\]\);/);
  assert.match(frame, /\(focused && at\.current && touchLayout\(\) \? keepInView\(at\.current\) : undefined\), \[at, focused\]\);/);
  assert.match(frame, /touchLayout\(\) \? revealInUse\(group\) : revealInRow\(group\)/);
  // Nothing else asks for it: a mouse's row has only the reveal of a group that takes focus.
  assert.equal(frame.match(/(?:revealInUse|keepInView)\(/g)?.length, 3);
  assert.match(frame, /useChatInView\(frame, focused, front\);/);
  assert.match(frame, /useChatInView\(panes, true, front\);/);
  const floor = readFileSync(new URL('../src/CompanionFloor.tsx', import.meta.url), 'utf8');
  assert.match(floor, /<PanesInView front=\{/);
  assert.match(floor, /<WindowGroupFrame[^>]*front=\{frontOf\(key\)\}/);
  assert.doesNotMatch(readFileSync(new URL('../src/group-snap.ts', import.meta.url), 'utf8'), /scrollSnapType/);
});
