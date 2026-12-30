// The page and Fire's app say the same of the room there is (packages/side-pane/src/phone.ts, apps/ios/Sources/Typing.swift):
// one edge between the phone's layout and the tablet's, and where a folding phone's clock and camera stand, which the page
// marks for its rules and its menus. The pixels are the room-layout e2e suite's.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const swift = readFileSync(new URL('../../apps/ios/Sources/Typing.swift', import.meta.url), 'utf8');

const attributes = new Map<string, string>(), named = new Map<string, string>(), heard: object[] = [];
const root = {
  style: { setProperty: (name: string, value: string) => named.set(name, value), removeProperty: (name: string) => named.delete(name), getPropertyValue: (name: string) => named.get(name) ?? '' },
  setAttribute: (name: string, value: string) => attributes.set(name, value), removeAttribute: (name: string) => attributes.delete(name),
  matches: () => attributes.get('data-side-strip') === 'right' || attributes.has('data-top-signs'),
};
const window = Object.assign(new EventTarget(), {
  innerWidth: 0,
  matchMedia: (query: string) => ({ matches: query.includes('hover') ? true : window.innerWidth <= 640, addEventListener() {}, removeEventListener() {} }),
  webkit: { messageHandlers: { fireBox: { postMessage: (word: object) => heard.push(word) } } },
});
Object.assign(globalThis, { window, document: { documentElement: root } });
const { PHONE_EDGE, NARROW_QUERY, phoneNow } = await import('../../packages/side-pane/src/phone.ts');
const { menuEnd } = await import('../../packages/ui/src/signs-edge.ts');

function room(width: number, height: number, low: boolean, strip?: object): void {
  window.innerWidth = width;
  window.dispatchEvent(Object.assign(new Event('fire:box'), { detail: { word: 'room', width, height, low, ...(strip ? { strip } : {}) } }));
}

// An app from before the folding phone says no room, and keeps the layout it always had.
test('the page and the app part phone and tablet at the same width', { skip: !swift.includes('struct Room') && 'this app says no room yet' }, () => {
  assert.equal(Number(/static let edge: CGFloat = (\d+)/.exec(swift)?.[1]), PHONE_EDGE);
});

test('the page asks for the phone at one width', () => {
  assert.equal(Number(/max-width: (\d+)rem/.exec(NARROW_QUERY)?.[1]) * 16, PHONE_EDGE);
});

test('a folding phone is the phone closed and the tablet open, and the app hears which', () => {
  heard.length = 0;
  room(466, 678, false, { side: 'right', left: 2, right: 17, wide: 84, high: 174 });
  assert.equal(phoneNow(), true);
  room(951, 669, false, { side: 'right', left: 16, right: 16, wide: 84, high: 124 });
  assert.equal(phoneNow(), false);
  room(678, 466, true, { side: 'left', left: 17, right: 2, wide: 84, high: 82 });
  assert.equal(phoneNow(), true);
  assert.deepEqual(heard, ['phone', 'pad', 'phone'].map((layout) => ({ word: 'layout', layout })));
});

test('one number for the curve, the clock where the app says it is, and nothing left when it is gone', () => {
  room(678, 466, true, { side: 'left', left: 17, right: 2, wide: 84, high: 82 });
  assert.deepEqual([...attributes], [['data-side-strip', 'left']]);
  assert.deepEqual(Object.fromEntries(named), { '--fm-curve': '17px', '--fm-signs-wide': '84px', '--fm-signs-high': '82px', '--fm-camera-wide': '84px', '--fm-camera-high': '82px' }, 'an app from before the camera had its own place: all of the signs');
  room(678, 466, true, { side: 'left', left: 17, right: 2, wide: 84, high: 82, camera: { wide: 62, high: 61 } });
  assert.deepEqual([named.get('--fm-camera-wide'), named.get('--fm-camera-high'), named.get('--fm-signs-wide')], ['62px', '61px', '84px']);
  room(669, 951, false, { side: 'right', left: 16, right: 16, top: true, wide: 144, high: 82 });
  assert.deepEqual([...attributes.keys()], ['data-top-signs']);
  assert.equal(named.get('--fm-curve'), '16px');
  room(440, 956, false);
  assert.deepEqual([attributes.size, named.size], [0, 0], 'any other phone or tablet has no mark and no number');
});

test('a menu ends before the clock only as high as the clock stands', () => {
  room(669, 951, false, { side: 'right', left: 16, right: 16, top: true, wide: 144, high: 82 });
  assert.deepEqual([menuEnd(60), menuEnd(82)], [525, 669]);
  room(678, 466, true, { side: 'left', left: 17, right: 2, wide: 84, high: 82 });
  assert.equal(menuEnd(60), 678, 'the clock is at the other end');
  room(834, 1210, false);
  assert.equal(menuEnd(0), 834);
});
