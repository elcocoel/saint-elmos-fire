// A chat's name opened by two taps takes the cursor inside the touch, so the iPad and iPhone bring their keyboard; with
// the mouse it still waits a frame, past the menu's teardown (use-sortable-tab-rename.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const scope = globalThis as Record<string, unknown>;
const win = Object.assign(new EventTarget(), { innerWidth: 1180, innerHeight: 820 });
scope.window = win;
scope.document ??= { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null };
const frames: (() => void)[] = [];
scope.requestAnimationFrame = (run: () => void) => frames.push(run);
scope.cancelAnimationFrame = () => {};

const { useChatRename } = await import('@elmo/chat-lifecycle/orca/components/tab-bar/use-sortable-tab-rename.ts');
const { LifecycleContext } = await import('@elmo/chat-lifecycle/lifecycle-context.ts');
const { setOffers } = await import('@elmo/orca-client/offers.ts');

function Name() {
  const rename = useChatRename({ sessionId: 'claude_f1', title: 'Before' });
  return rename.isEditing ? <input ref={rename.setRenameInputElement} defaultValue="Before" />
    : <span onDoubleClick={rename.handleRenameOpen} />;
}
function open(pointerType: string) {
  const said: string[] = [];
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(<LifecycleContext.Provider value={{ rename() {} } as never}><Name /></LifecycleContext.Provider>,
      { createNodeMock: () => ({ focus: () => said.push('focus'), select: () => said.push('select') }) });
  });
  win.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType }));
  act(() => { r.root.findByType('span').props.onDoubleClick(); });
  return said;
}

test('a finger: the cursor and the selection are there as the field is drawn, no frame between', () => {
  setOffers([]);
  assert.deepEqual(open('touch'), ['focus', 'select']);
  assert.equal(frames.length, 0);
});

test('the mouse: one frame later, as before', () => {
  const said = open('mouse');
  assert.deepEqual(said, []);
  frames.pop()!();
  assert.deepEqual(said, ['focus', 'select']);
});
