import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import React from 'react';
import { SidePanel, SidePanelToggle } from '../src/SidePanel';
import { BotPageButton } from '../src/bot-page/BotPageButton';

const { act, create } = createRequire(import.meta.url)('react-test-renderer');

function browser(phone: boolean) {
  const keys = new EventTarget();
  Object.assign(globalThis, { window: Object.assign(keys, {
    innerWidth: 400,
    matchMedia: () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }),
  }) });
  return keys;
}

test('the bot button supplies its own words and marker to the same toggle', () => {
  let presses = 0;
  let stops = 0;
  const onPress = () => { presses++; };
  const button = create(<SidePanelToggle label="Show navigation" open={false} onPress={onPress} />);
  const trigger = button.root.findByType('button');
  assert.equal(trigger.props['aria-label'], 'Show navigation');
  assert.equal(trigger.props['aria-pressed'], false);
  assert.equal(trigger.props['data-bot-page-toggle'], undefined);
  const event = { stopPropagation() { stops++; } };
  trigger.props.onPointerDown(event);
  trigger.props.onClick(event);
  assert.equal(presses, 1);
  assert.equal(stops, 2);
  button.update(<BotPageButton open onPress={onPress} bot={{ id: 'b', name: 'Scout', agent: null, paused: false,
    homeChat: null, avatar: { kind: 'initial', color: 'blue' }, status: 'active', line: null }} />);
  const bot = button.root.findByType(SidePanelToggle).findByType('button');
  assert.equal(bot.props['aria-label'], "Hide Scout's page");
  assert.equal(bot.props['aria-pressed'], true);
  assert.equal(bot.props['data-bot-page-toggle'], 'b');
  button.unmount();
});

test('the standalone right panel keeps Fire’s header, body and tools sash', () => {
  browser(false);
  let closes = 0;
  const panel = (open: boolean) => <SidePanel title="Navigation" open={open} onClose={() => { closes++; }}>
    <nav>Shop</nav>
  </SidePanel>;
  const view = create(panel(false));
  assert.equal(view.root.findAllByType('aside').length, 0);
  act(() => view.update(panel(true)));
  const frame = view.root.findByProps({ className: 'fm-context-frame' });
  assert.equal(frame.findByType('aside').props['aria-label'], 'Navigation');
  assert.deepEqual(frame.findByType('h2').children, ['Navigation']);
  assert.deepEqual(frame.findByProps({ className: 'fm-home-section-body' }).findByType('nav').children, ['Shop']);
  const sash = frame.findByProps({ 'data-sash-size': 'tools-width' });
  assert.equal(sash.props['data-sash-side'], 'end');
  assert.equal(typeof sash.props.onPointerDown, 'function');
  assert.equal(view.root.findAllByProps({ className: 'fm-phone-scrim' }).length, 0);
  frame.findByProps({ 'aria-label': 'Close' }).props.onClick();
  assert.equal(closes, 1);
  act(() => view.unmount());
});

for (const side of [undefined, 'right'] as const) {
  test(`phone sheet from the ${side ?? 'default left'} edge dismisses only toward that edge`, () => {
    const keys = browser(true);
    const sign = side ? 1 : -1;
    let closes = 0;
    const panel = (open: boolean) => <SidePanel title="Navigation" open={open} sheetSide={side}
      onClose={() => { closes++; }}>Shop</SidePanel>;
    const view = create(panel(false));
    act(() => view.update(panel(true)));
    const root = view.root.findByProps({ className: 'fm-shell' }).props;
    assert.equal(root['data-sheet'], 'open');
    assert.equal(root['data-sheet-side'], side);
    assert.equal(view.root.findAllByProps({ 'data-sash-size': 'tools-width' }).length, 0);
    let offset: string | undefined;
    const sheet = {
      style: { setProperty(_key: string, value: string) { offset = value; }, removeProperty() { offset = undefined; } },
      getBoundingClientRect: () => side ? { left: 100, right: 400 } : { left: 0, right: 300 },
    };
    const shell = {
      closest: () => shell, querySelectorAll: () => [sheet], querySelector: () => sheet,
      hasAttribute: () => false, setAttribute() {}, removeAttribute() {},
    };
    function swipe(dx: number, dy = 0, time = 500) {
      const touch = { clientX: 200 + dx * sign, clientY: 100 + dy };
      root.onTouchStart({ touches: [{ clientX: 200, clientY: 100 }], timeStamp: 0 });
      root.onTouchMove({ currentTarget: shell, touches: [touch] });
      const held = offset;
      root.onTouchEnd({ currentTarget: shell, changedTouches: [touch], timeStamp: time });
      assert.equal(offset, undefined);
      return held;
    }
    assert.equal(swipe(80, 120), undefined);
    assert.equal(swipe(-150), '0px');
    assert.equal(swipe(90), `${90 * sign}px`);
    assert.equal(closes, 0);
    swipe(110);
    assert.equal(closes, 1);
    swipe(30, 0, 40);
    assert.equal(closes, 2);
    view.root.findByProps({ className: 'fm-phone-scrim' }).props.onClick();
    assert.equal(closes, 3);
    const escape = Object.assign(new Event('keydown'), { key: 'Escape' });
    keys.dispatchEvent(escape);
    assert.equal(closes, 4);
    act(() => view.update(panel(false)));
    assert.equal(view.root.findByProps({ className: 'fm-shell' }).props['data-sheet'], 'closed');
    keys.dispatchEvent(escape);
    assert.equal(closes, 4);
    act(() => view.unmount());
  });
}
