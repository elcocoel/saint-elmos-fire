// Typing on the iPhone (packages/side-pane/src/typing-motion.ts). Headless WebKit as a phone, with the app's side of it
// played here (apps/ios/Sources/Typing.swift): the keyboard's word, and the page's height once the page says it is still.
// The message box, the voice controls and the chat's newest words move as one, and the voice bar over the box shrinks away
// and comes back on the way, in the page all along; a chat scrolled up keeps its place; a
// finger down the chat or a tap on it lets the keyboard go, a tap on a link does not; the usage line and the group bar
// stay away. Then the same phone without the app, as in Safari. Run by test_phone_typing.py. Shots in <out> when given.
import assert from 'node:assert/strict';
import { webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base, out] = process.argv.slice(2);
assert.ok(base, 'Provide the fixture engine URL.');
const FULL = 667, KEYBOARD = 260, SPACE = FULL - KEYBOARD, WIDTH = 375;

const look = () => {
  const edge = (selector, side) => {
    const node = document.querySelector(selector);
    const rect = node?.getBoundingClientRect();
    return rect && rect.height > 0 ? rect[side] : null;
  };
  const chat = document.querySelector('.fm-transcript-viewport');
  return { box: edge('.se-composer-textarea', 'bottom'), voice: edge('[data-widget="voice-controls"]', 'top'),
    dock: edge('.se-control-dock', 'top'), strip: edge('.se-status-bar-widget', 'height'),
    stripKept: document.querySelector('.se-status-bar-widget') === (window.__strip ??= document.querySelector('.se-status-bar-widget')),
    words: chat?.lastElementChild?.getBoundingClientRect().bottom ?? null, top: chat?.scrollTop ?? null,
    usage: edge('.fm-usage-strip', 'top'), bar: edge('.fm-window-group-head', 'top'),
    typing: document.activeElement?.matches('.se-composer-textarea') ?? false };
};

const browser = await launchBrowser(webkit);
try {
  for (const app of [true, false]) {
    const name = app ? 'Fire for iPhone' : 'a browser';
    const context = await browser.newContext({ viewport: { width: WIDTH, height: FULL }, screen: { width: WIDTH, height: FULL },
      deviceScaleFactor: 1, hasTouch: true, isMobile: true, colorScheme: 'dark' });
    await context.addInitScript((withApp) => {
      localStorage.setItem('fire.last-chat', 'claude_coord');
      window.said = [];
      if (withApp) window.webkit = { messageHandlers: { fireTyping: { postMessage: (word) => window.said.push(word) } } };
      window.touch = (name, y, target = document.querySelector('.fm-transcript-viewport')) => {
        const event = new Event(name, { bubbles: true, cancelable: true });
        const finger = [{ clientX: 180, clientY: y }];
        Object.defineProperty(event, 'touches', { value: name === 'touchend' ? [] : finger });
        Object.defineProperty(event, 'changedTouches', { value: finger });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
    }, app);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    await page.goto(base);
    const field = page.locator('.se-composer-textarea').first();
    await field.waitFor();
    // The page draws its message box a second time as it finishes loading: it must have stood for a second first.
    await page.waitForFunction(() => {
      const box = document.querySelector('.se-composer-textarea');
      const held = (window.__box ??= { box: null, since: 0 });
      if (held.box !== box) Object.assign(held, { box, since: performance.now() });
      return !!box && performance.now() - held.since > 1000;
    });
    // A chat long enough to scroll.
    await page.evaluate(() => {
      const room = document.createElement('div');
      room.style.height = '1500px';
      const chat = document.querySelector('.fm-transcript-viewport');
      chat.lastElementChild.prepend(room);
      chat.scrollTop = chat.scrollHeight;
    });
    /** The app's keyboard: its word, every frame of the movement, then the page's new height. */
    const keyboard = async (up) => {
      if (!app) { // Safari covers the page's foot itself; the field's focus is all the page has
        await page.waitForTimeout(100);
        return [];
      }
      if (!up) await page.setViewportSize({ width: WIDTH, height: FULL }); // the app holds the page at its full height
      const frames = await page.evaluate(async ([height, full]) => {
        window.said.length = 0;
        dispatchEvent(new CustomEvent('fire:typing', { detail: { keyboard: height, full, duration: 400, at: Date.now() } }));
        const seen = [];
        const spot = (selector, side) => document.querySelector(selector)?.getBoundingClientRect()[side] ?? 0;
        while (!window.said.includes('still')) {
          await new Promise(requestAnimationFrame);
          seen.push({ box: spot('.se-composer-textarea', 'bottom'), voice: spot('[data-widget="voice-controls"]', 'top'),
            dock: spot('.se-control-dock', 'top'),
            words: document.querySelector('.fm-transcript-viewport').lastElementChild.getBoundingClientRect().bottom });
          if (seen.length > 400) throw new Error('the page never said it was still');
        }
        return seen;
      }, [up ? KEYBOARD : 0, FULL]);
      if (up) await page.setViewportSize({ width: WIDTH, height: SPACE });
      await page.waitForTimeout(400);
      return frames;
    };
    const near = (a, b, words) => assert.ok(a !== null && b !== null && Math.abs(a - b) <= 1, `${name}: ${words} (${a}, ${b})`);
    /** One way, every frame: the box never turns back, the voice controls keep their distance to it and the words theirs to
     * the block's top edge, and the voice bar between that edge and the box only shrinks, or only grows. */
    const asOne = (frames, rest, down, words) => {
      const moving = frames.slice(0, -1); // the last is the layout it arrived at
      assert.ok(moving.length > 3, `${name}: ${words} is a movement (${moving.length} frames)`);
      moving.forEach((frame, i) => {
        near(frame.words - frame.dock, rest.words - rest.dock, `${words}: the newest words keep to the block`);
        near(frame.voice - frame.box, rest.voice - rest.box, `${words}: the voice controls keep to the box`);
        const step = i ? frame.box - moving[i - 1].box : 0;
        assert.ok(down ? step >= -0.5 : step <= 0.5, `${name}: ${words}: the box goes one way (${step})`);
        const gave = i ? (frame.box - frame.dock) - (moving[i - 1].box - moving[i - 1].dock) : 0;
        assert.ok(down ? gave >= -0.5 : gave <= 0.5, `${name}: ${words}: the voice bar goes one way (${gave})`);
      });
      const gaps = moving.map((frame) => rest.box - rest.dock - (frame.box - frame.dock));
      assert.ok(gaps.some((gap) => gap > 2 && gap < rest.strip - 2), `${name}: ${words}: the voice bar shrinks on the way, not at once (${gaps})`);
    };

    const rest = await page.evaluate(look);
    assert.ok(rest.usage !== null && rest.voice !== null && rest.strip > 0, `${name}: at rest the usage line, the voice controls and the voice bar show`);
    assert.equal(rest.bar, null, `${name}: no group bar`);

    await field.focus();
    const opening = await keyboard(true);
    const typing = await page.evaluate(look);
    if (out) await page.screenshot({ path: `${out}/${app ? 'app' : 'browser'}-typing.png` });
    assert.deepEqual([typing.usage, typing.voice], [null, null], `${name}: no usage line and no voice controls while typing`);
    assert.equal(typing.strip, null, `${name}: no voice bar while typing`);
    assert.ok(typing.stripKept, `${name}: the voice bar is only out of sight`);
    near(typing.box - typing.dock, rest.box - rest.dock - rest.strip, 'its space goes with it');
    if (app) {
      asOne(opening, rest, false, 'opening');
      near(typing.words - typing.dock, rest.words - rest.dock, 'the newest words stay by the block');
      assert.ok(typing.box < SPACE, `${name}: the box stands over the keyboard`);
    }

    // a tap on a link is the link's, a tap on the words lets the keyboard go
    assert.equal(await page.evaluate(() => {
      const link = document.createElement('a');
      document.querySelector('.fm-transcript-viewport').lastElementChild.append(link);
      window.touch('touchstart', 100, link);
      const taken = window.touch('touchend', 100, link);
      link.remove();
      return taken;
    }), false, `${name}: a tap on a link is left alone`);
    assert.equal((await page.evaluate(look)).typing, true, `${name}: and keeps the keyboard`);
    // a finger up the chat reads on, with the keyboard
    await page.evaluate(() => { window.touch('touchstart', 200); window.touch('touchmove', 120); window.touch('touchend', 120); });
    assert.equal((await page.evaluate(look)).typing, true, `${name}: a finger up the chat keeps the keyboard`);
    await page.evaluate(() => { window.touch('touchstart', 100); window.touch('touchend', 100); });
    assert.equal((await page.evaluate(look)).typing, false, `${name}: a tap on the chat lets the keyboard go`);
    const closing = await keyboard(false);
    const back = await page.evaluate(look);
    if (app) asOne(closing, rest, true, 'closing');
    assert.ok(back.stripKept, `${name}: the voice bar that comes back is the one that went`);
    for (const part of ['box', 'voice', 'dock', 'strip', 'usage', ...(app ? ['words'] : [])]) near(back[part], rest[part], `${part} is back where it was`);

    // a finger down the chat: it keeps the words under it, and the chat is right once it is up
    await field.focus();
    await keyboard(true);
    await page.evaluate(() => {
      window.touch('touchstart', 100);
      document.querySelector('.fm-transcript-viewport').scrollTop -= 20;
      window.touch('touchmove', 120);
    });
    assert.equal((await page.evaluate(look)).typing, false, `${name}: a finger down the chat lets the keyboard go`);
    await keyboard(false);
    const held = await page.evaluate(look);
    await page.evaluate(() => window.touch('touchend', 120));
    await page.waitForTimeout(400);
    const let_go = await page.evaluate(look);
    if (app) {
      near(held.words, rest.words + 20, 'under the finger the words are where it took them');
      near(let_go.words, held.words, 'and stay there as it lifts');
      near(let_go.top, rest.top - 20, "the chat's scroll has taken it over");

      // scrolled up: the same words, whatever the keyboard does
      await page.evaluate(() => { document.querySelector('.fm-transcript-viewport').scrollTop = 600; });
      await field.focus();
      await keyboard(true);
      near((await page.evaluate(look)).top, 600, 'scrolled up, the chat keeps its place as the keyboard comes');
      await page.evaluate(() => document.activeElement.blur());
      await keyboard(false);
      near((await page.evaluate(look)).top, 600, 'and as it goes');
      assert.equal(await page.evaluate(() => document.querySelector('.fm-shell').style.height), '', `${name}: the window has its own height again`);

      // another field (a bot's page): the app resizes the page for it, and its word about the keyboard can still come late
      const late = await page.evaluate(async ([height, full]) => {
        const other = document.body.appendChild(document.createElement('input'));
        window.said.length = 0;
        other.focus();
        dispatchEvent(new CustomEvent('fire:typing', { detail: { keyboard: height, full, duration: 400, at: Date.now() } }));
        await new Promise((done) => setTimeout(done, 700));
        other.remove();
        return { height: document.querySelector('.fm-shell').style.height, said: [...window.said] };
      }, [KEYBOARD, FULL]);
      assert.deepEqual(late, { height: '', said: ['follow', 'still'] }, `${name}: another field leaves no height behind`);
      await page.evaluate(() => { const chat = document.querySelector('.fm-transcript-viewport'); chat.scrollTop = chat.scrollHeight; });
      await field.focus();
      asOne(await keyboard(true), rest, false, 'the message box after another field');
    }
    await context.close();
    console.log(`ok ${name}`);
  }
} finally {
  await browser.close();
}
