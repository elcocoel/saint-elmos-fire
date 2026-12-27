// A menu stands whole in the window, also when rows come after it opened (PopupMenu.tsx).
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const listeners = { addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { window: Object.assign(globalThis, { innerWidth: 402, innerHeight: 566, ...listeners }), document: { ...listeners } });

const { PopupMenu } = await import('../src/PopupMenu.tsx');

test('a menu that gets more rows once it is open is placed again: its last rows stay above the window\'s lower edge', () => {
  // The terminal's menu opens with the rows it knows and gets its agent's rows with the host's answer. Placed once, it
  // grew past the lower edge by those rows: under the keyboard on an iPhone, past the window's edge on a computer.
  const menu = { offsetWidth: 240, offsetHeight: 464, style: {} as Record<string, string>, querySelector: () => null,
    getBoundingClientRect() { return { left: parseFloat(this.style.left), top: parseFloat(this.style.top) }; } };
  const anchor = { getBoundingClientRect: () => ({ left: 100, right: 300, top: 280, bottom: 300, width: 200 }), closest: () => null, focus() {} };
  const row = (label: string) => ({ label, action() {} });
  const draw = (rows: string[]) => <PopupMenu anchor={anchor as unknown as HTMLElement} label="Terminal actions" items={rows.map(row)} close={() => {}} />;
  const rows = Array.from({ length: 14 }, (_, index) => `Row ${index}`);
  let renderer!: { update(element: unknown): void; unmount(): void };
  act(() => { renderer = TestRenderer.create(draw(rows), { createNodeMock: (element: { type: string }) => element.type === 'div' ? menu : {} }); });
  assert.equal(menu.style.top, '94px', 'at the lower edge with the rows it opened with: 566 - 464 - 8');
  menu.offsetHeight = 528; // two more rows
  act(() => renderer.update(draw([...rows, 'Continue in chat', 'Copy Orca Session ID'])));
  assert.equal(menu.style.top, '30px', 'whole again: 566 - 528 - 8');
  // The same rows drawn again move nothing: a menu stays where it opened.
  menu.offsetHeight = 400;
  act(() => renderer.update(draw([...rows, 'Continue in chat', 'Copy Orca Session ID'])));
  assert.equal(menu.style.top, '30px');
  act(() => renderer.unmount());
});
