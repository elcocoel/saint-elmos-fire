// fire (new): Herdr's layout.show, layout.hide, layout.toggle and layout.resize on any node of the window,
// not only the panel: the frame's commands (side-pane/frame-commands.ts) keep the panel's own (its fold, its kept width)
// and hand every other node here. Each changes the person's arrangement (arrange.ts), never the file, and answers what
// it saw; `before` is the arrangement to put back for undo.
import type { CapabilityAnswer } from '@elmo/surface/actions';
import { fail, ok } from '@elmo/surface/command-kit';
import { closedBlocks, floatTitle, freeIn, nodeIn, resolveNode, titleOf, type Edit } from './arrange';
import type { Arranger } from './arranger';
import type { Layout, LayoutNode, Size } from './schema';

export type NodeAnswer = { answer: CapabilityAnswer; changed: boolean; before: readonly Edit[]; label: string };

function closedHere(layout: Layout, id: string): boolean {
  // closed itself, or inside something closed
  let at = nodeIn(layout, id);
  while (at) {
    if (at.node.hidden) return true;
    at = at.parent ? nodeIn(layout, at.parent.id) : null;
  }
  return false;
}

function unknown(arranger: Arranger, name: string): CapabilityAnswer {
  const now = arranger.get();
  const ids: string[] = [];
  const walk = (node: LayoutNode) => {
    ids.push(node.id);
    if (node.type !== 'block') node.children.forEach(walk);
  };
  walk(now.layout);
  return fail('layout_node_unavailable', `${now.name} has no node called “${name}”.`, { nodes: ids, closed: closedBlocks(now.layout) });
}

/** layout.show, layout.hide or layout.toggle on a node: closed and brought back where it was; a tab is shown. */
export function showNode(arranger: Arranger, command: 'layout.show' | 'layout.hide' | 'layout.toggle', name: string): NodeAnswer {
  const now = arranger.get();
  const before = now.edits;
  const id = resolveNode(now.layout, name);
  if (!id) return { answer: unknown(arranger, name), changed: false, before, label: '' };
  if (!nodeIn(now.layout, id)) return showFree(arranger, command, id);
  const found = nodeIn(now.layout, id)!;
  const title = titleOf(found.node);
  if (!found.parent) return { answer: fail('layout_refused', "The window's root is always shown."), changed: false, before, label: '' };
  const closed = closedHere(now.layout, id);
  const tab = found.parent.type === 'stack' && (found.parent.active ?? found.parent.children.find((c) => !c.hidden)?.id) !== id;
  const show = command === 'layout.show' || (command === 'layout.toggle' && closed);
  let edits: Edit[];
  let said: string;
  if (show) {
    if (!closed && !tab) return { answer: ok({ said: `${title} is already shown.` }), changed: false, before, label: '' };
    edits = closed ? [{ op: 'open', id }] : [];
    if (found.parent.type === 'stack') edits.push({ op: 'tab', id });
    said = closed ? `${title} is back.` : `${title} is the tab in front.`;
  } else {
    if (closed) return { answer: ok({ said: `${title} is already closed.` }), changed: false, before, label: '' };
    edits = [{ op: 'close', id }];
    said = `${title} is closed; layout.show brings it back.`;
  }
  const done = arranger.edit(edits);
  if (!done.ok) return { answer: fail(done.code, done.reason), changed: false, before, label: '' };
  return { answer: ok({ said, undo: 'undo', node: id }), changed: done.changed, before, label: `${show ? 'showing' : 'closing'} ${title}` };
}

/** layout.show, layout.hide or layout.toggle on a free float: closed and brought back where it floated. */
function showFree(arranger: Arranger, command: 'layout.show' | 'layout.hide' | 'layout.toggle', id: string): NodeAnswer {
  const now = arranger.get();
  const before = now.edits;
  const { float, holder } = freeIn(now.layout, id)!;
  const title = floatTitle(float);
  const closed = !!float.hidden || closedHere(now.layout, holder.id);
  const show = command === 'layout.show' || (command === 'layout.toggle' && closed);
  if (show === !closed) return { answer: ok({ said: `${title} is already ${show ? 'shown' : 'closed'}.` }), changed: false, before, label: '' };
  const done = arranger.edit([{ op: show ? 'open' : 'close', id }]);
  if (!done.ok) return { answer: fail(done.code, done.reason), changed: false, before, label: '' };
  const said = show ? `${title} is back, floating where it was.` : `${title} is closed; layout.show brings it back.`;
  return { answer: ok({ said, undo: 'undo', node: id }), changed: done.changed, before, label: `${show ? 'showing' : 'closing'} ${title}` };
}

/** layout.resize on a node: px or weight, or left out for the file's size again. */
export function resizeNode(arranger: Arranger, name: string, px: number | undefined, weight: number | undefined): NodeAnswer {
  const now = arranger.get();
  const before = now.edits;
  const id = resolveNode(now.layout, name);
  if (!id) return { answer: unknown(arranger, name), changed: false, before, label: '' };
  const found = nodeIn(now.layout, id);
  if (!found) return { answer: fail('layout_refused', `${id} floats free; layout.float {id, w, h} sizes it.`), changed: false, before, label: '' };
  const title = titleOf(found.node);
  if (!found.parent) return { answer: fail('layout_refused', "The window's root fills the window; size one of its nodes."), changed: false, before, label: '' };
  if (px !== undefined && weight !== undefined) return { answer: fail('invalid_arguments', 'Give px or weight, not both.'), changed: false, before, label: '' };
  if (weight !== undefined && (!Number.isFinite(weight) || weight <= 0)) return { answer: fail('invalid_arguments', 'weight is a share, more than 0.'), changed: false, before, label: '' };
  const size: Size | null = px !== undefined ? { px: Math.round(px) } : weight !== undefined ? { weight } : null;
  const done = arranger.edit([{ op: 'size', id, size }]);
  if (!done.ok) return { answer: fail(done.code, done.reason), changed: false, before, label: '' };
  const axis = found.parent.type === 'column' ? 'high' : 'wide';
  const said = size === null ? `${title} is back to its usual size.` : 'px' in size ? `${title} is ${size.px} px ${axis}.` : `${title} takes ${size.weight} shares of what is left.`;
  return { answer: ok({ said, ...(done.changed ? { undo: 'undo' } : {}), node: id }), changed: done.changed, before, label: `sizing ${title}` };
}
