// fire (new): what the person rearranges the window with, drawn by the renderer (render.tsx).
//   - A stack with more than one block shown draws its tabs above it (one per block, its title); a tab shows its block.
//   - Arrange mode (layout.arrange: the Appearance menu, a key or an agent): each block wears a frame with its name, a
//     menu (move it left or right, into a tab beside its neighbour, out of its tabs, close it) and a close button, and
//     can be dragged onto another block: its edge puts it beside that one, its middle puts the two in tabs. A bar at the
//     top lists the closed blocks to bring back, Reset (the file's arrangement) and Done; Escape is Done too. On a phone
//     the blocks follow one another down the screen, so the bar lists them, each with the same menu.
// Every button here runs the window's command of the same name (layout.show, layout.hide, layout.move, layout.reset,
// layout.arrange): what the person does here an agent does by name, and the other way round.
// Where the door turns free arranging on (schema.ts allowFreeFloats, with its commands: free-actions.ts),
// a block's menu also floats it free (layout.float), and the bar has Wireframe (layout.wireframe), Save (layout.save) and
// Export (layout.export), and calls the closed blocks hidden. Elsewhere the bar and the menus are as they were.
import { createContext, useContext, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { DotsThree, Plus } from '@phosphor-icons/react';
import { CloseButton } from '@elmo/ui/CloseButton';
import { PopupMenu, type PopupMenuItem } from '@elmo/ui/PopupMenu';
import { fingerLift, FINGER_HOLD, type FingerLift } from '@elmo/ui/finger-hold';
import { useDismiss } from '@elmo/ui/dismiss';
import { commandButton, runCommand } from '@elmo/surface/commands';
import { closedBlocks, titleOf, type Where } from './arrange';
import type { Arranger } from './arranger';
import { floatsFree, freeFloatsAllowed, type BlockNode, type Layout, type LayoutNode, type StackNode } from './schema';

export type ArrangeState = { arranger: Arranger | null; arranging: boolean; wireframe?: boolean };
export const ArrangeContext = createContext<ArrangeState>({ arranger: null, arranging: false });

const shownOf = (node: Exclude<LayoutNode, BlockNode>) => node.children.filter((child) => !child.hidden);

/** A stack's tabs: one per shown child, the active one selected (layout.show on a tab shows it). */
export function StackTabs({ node, active }: { node: StackNode; active: string | undefined }) {
  return (
    <div className="ml-tabs" role="tablist" aria-label={titleOf(node)} data-layout-tabs={node.id}>
      {shownOf(node).map((child) => (
        <button key={child.id} type="button" role="tab" className="ml-tab" aria-selected={child.id === active}
          data-layout-tab={child.id} {...commandButton('layout.show', { id: child.id })}>
          {titleOf(child)}
        </button>
      ))}
    </div>
  );
}

/** What a block's menu offers where it stands: its neighbours' places, a tab with either, out of its tabs, close. */
export function blockMenu(layout: Layout, id: string): { label: string; command: string; args: Record<string, unknown> }[] {
  const items: { label: string; command: string; args: Record<string, unknown> }[] = [];
  const parentOf = (node: LayoutNode, target: string): LayoutNode | null => {
    if (node.type === 'block') return null;
    for (const child of node.children) {
      if (child.id === target) return node;
      const found = parentOf(child, target);
      if (found) return found;
    }
    return null;
  };
  const parent = parentOf(layout, id);
  if (parent && parent.type !== 'block') {
    if (parent.type === 'stack') {
      if (parentOf(layout, parent.id)) items.push({ label: 'Out of the tabs', command: 'layout.move', args: { id, to: parent.id, where: 'after' } });
    } else {
      const shown = shownOf(parent);
      const at = shown.findIndex((child) => child.id === id);
      const prev = shown[at - 1];
      const next = shown[at + 1];
      const row = parent.type === 'row';
      if (prev) items.push({ label: row ? 'Move left' : 'Move up', command: 'layout.move', args: { id, to: prev.id, where: 'before' } });
      if (next) items.push({ label: row ? 'Move right' : 'Move down', command: 'layout.move', args: { id, to: next.id, where: 'after' } });
      for (const near of [prev, next]) if (near) items.push({ label: `Tab with ${titleOf(near)}`, command: 'layout.move', args: { id, to: near.id, where: 'tab' } });
    }
  }
  const found = findNode(layout, id);
  if (parent && found?.type === 'block' && floatsFree(found.content.block)) items.push({ label: 'Float', command: 'layout.float', args: { id } });
  items.push({ label: 'Close', command: 'layout.hide', args: { id } });
  return items;
}

function findNode(node: LayoutNode, id: string): LayoutNode | null {
  if (node.id === id) return node;
  if (node.type === 'block') return null;
  for (const child of node.children) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function MenuButton({ layout, node }: { layout: Layout; node: LayoutNode }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const items: PopupMenuItem[] = blockMenu(layout, node.id).map((item) => ({
    key: `${item.command} ${JSON.stringify(item.args)}`, label: item.label, action: () => { void runCommand(item.command, item.args); },
  }));
  return <>
    <button type="button" className="fm-close fm-close--small" aria-label={`${titleOf(node)}: more`} title="More" aria-haspopup="menu"
      data-arrange-menu={node.id} onClick={(e) => { const at = e.currentTarget; setAnchor((was) => (was ? null : at)); }}>
      <DotsThree aria-hidden="true" focusable="false" />
    </button>
    {anchor && <PopupMenu anchor={anchor} point="bottom-end" label={titleOf(node)} items={items} close={() => setAnchor(null)} />}
  </>;
}

/** Where on a block the hand is: its middle is a tab with it, else its nearest edge. */
export function dropZone(rx: number, ry: number): Where {
  if (rx > 0.3 && rx < 0.7 && ry > 0.3 && ry < 0.7) return 'tab';
  const edges: [number, Where][] = [[rx, 'left'], [1 - rx, 'right'], [ry, 'above'], [1 - ry, 'below']];
  return edges.reduce((best, edge) => (edge[0] < best[0] ? edge : best))[1];
}

type Drag = { pointerId: number; x: number; y: number; moving: boolean; ghost: HTMLElement | null; target: HTMLElement | null; where: Where | null; lift: FingerLift };
/** How far the hand goes before a press becomes a drag. */
const DRAG_START = 4;

/** A block in arrange mode: its frame over its cell, its name, its menu and its close button; drag it onto another. */
export function ArrangeBlock({ layout, node, style }: { layout: Layout; node: BlockNode; style: CSSProperties }) {
  const drag = useRef<Drag | null>(null);
  const title = titleOf(node);

  const aim = (d: Drag, x: number, y: number) => {
    const hit = document.elementsFromPoint(x, y).find((el) => el instanceof HTMLElement && el.matches('.ml-arrange-block') && el.dataset.arrangeNode !== node.id) as HTMLElement | undefined;
    let where: Where | null = null;
    if (hit) {
      const box = hit.getBoundingClientRect();
      where = dropZone((x - box.left) / Math.max(1, box.width), (y - box.top) / Math.max(1, box.height));
    }
    if (d.target !== (hit ?? null) || d.where !== where) {
      d.target?.removeAttribute('data-drop');
      if (hit && where) hit.setAttribute('data-drop', where);
      d.target = hit ?? null;
      d.where = where;
    }
  };
  const end = (e: PointerEvent<HTMLElement>, drop: boolean) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    d.lift.end();
    d.ghost?.remove();
    d.target?.removeAttribute('data-drop');
    e.currentTarget.removeAttribute('data-moving');
    const to = d.target?.dataset.arrangeNode;
    if (drop && d.moving && to && d.where) void runCommand('layout.move', { id: node.id, to, where: d.where });
  };

  return (
    <div {...FINGER_HOLD} className="ml-arrange-block" data-arrange-node={node.id} style={style} aria-label={title}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as Element).closest('button')) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, moving: false, ghost: null, target: null, where: null, lift: fingerLift(e.nativeEvent) };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) return;
        if (!d.lift.carries(e)) return; // a finger rests on the block to lift it
        if (!d.moving) {
          if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_START) return;
          d.moving = true;
          e.currentTarget.setAttribute('data-moving', '');
          d.ghost = document.createElement('div');
          d.ghost.className = 'ml-arrange-ghost';
          d.ghost.textContent = title;
          document.body.append(d.ghost);
        }
        d.ghost!.style.translate = `${e.clientX}px ${e.clientY}px`;
        aim(d, e.clientX, e.clientY);
      }}
      onPointerUp={(e) => end(e, true)}
      onPointerCancel={(e) => end(e, false)}
      onLostPointerCapture={(e) => end(e, false)}>
      <div className="ml-arrange-head">
        <span className="ml-arrange-title">{title}</span>
        <MenuButton layout={layout} node={node} />
        <CloseButton small label={`Close ${title}`} onClose={() => { void runCommand('layout.hide', { id: node.id }); }} />
      </div>
    </div>
  );
}

/** Arrange mode's bar: what is closed (to bring back), Reset and Done; on a phone, the blocks with their menus. */
export function ArrangeBar({ layout, wireframe = false }: { layout: Layout; wireframe?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const free = freeFloatsAllowed();
  useDismiss(true, (how) => { if (how === 'escape') void runCommand('layout.arrange', { on: false }); }, [ref], { outside: false });
  const closed = closedBlocks(layout);
  const blocks: BlockNode[] = [];
  const walk = (node: LayoutNode) => {
    if (node.hidden) return;
    if (node.type === 'block') blocks.push(node);
    else node.children.forEach(walk);
  };
  walk(layout);
  return (
    <div className="fm-overlay ml-arrange-bar" role="toolbar" aria-label="Arrange the window" ref={ref}>
      <div className="ml-arrange-row">
        <span className="fm-overlay-label">Arrange</span>
        <span className="ml-arrange-hint">Drag a block onto another</span>
        {free && <button type="button" className="fm-overlay-item ml-arrange-action" aria-pressed={wireframe} data-arrange-wireframe=""
          {...commandButton('layout.wireframe', { on: !wireframe })}>Wireframe</button>}
        {free && <button type="button" className="fm-overlay-item ml-arrange-action" data-arrange-save="" {...commandButton('layout.save')}>Save</button>}
        {free && <button type="button" className="fm-overlay-item ml-arrange-action" data-arrange-export="" {...commandButton('layout.export')}>Export</button>}
        <button type="button" className="fm-overlay-item ml-arrange-action" {...commandButton('layout.reset')}>Reset</button>
        <button type="button" className="fm-overlay-item ml-arrange-action" {...commandButton('layout.arrange', { on: false })}>Done</button>
      </div>
      {closed.length > 0 && (
        <div className="ml-arrange-row" aria-label={free ? 'Hidden' : 'Closed'}>
          <span className="fm-overlay-label">{free ? 'Hidden' : 'Closed'}</span>
          {closed.map((block) => (
            <button key={block.id} type="button" className="fm-overlay-item ml-arrange-action" data-arrange-open={block.id}
              {...commandButton('layout.show', { id: block.id })}>
              <Plus aria-hidden="true" />{block.title}
            </button>
          ))}
        </div>
      )}
      <ul className="ml-arrange-list" aria-label="Blocks">
        {blocks.map((block) => (
          <li key={block.id} className="ml-arrange-row" data-arrange-item={block.id}>
            <span className="ml-arrange-title">{titleOf(block)}</span>
            <MenuButton layout={layout} node={block} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export const useArrange = () => useContext(ArrangeContext);
