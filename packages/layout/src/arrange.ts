// fire (new): the person's arrangement of a layout, apart from its file. Every split resizes, and a block
// can be closed, brought back, moved or put in a stack as a tab, by the person (a sash, arrange mode) or an agent
// (layout.resize, layout.hide, layout.show, layout.move, layout.reset). What they changed is a short list of edits, kept
// per door and layout (store.ts), and replayed over the file each time it is drawn: the file stays the truth, a file
// edit keeps the person's sizes where its nodes are still there, and reset (an empty list) brings back the file.
//   size   {id, size}          a node's size, {px} or {weight}; null: the file's size again (a sash's double-click)
//   close  {id}                hidden (the file's `hidden`): takes no track; brought back where it was
//   open   {id}                shown again
//   move   {id, to, where}     before / after `to` among its siblings, left / right / above / below it (a new row or
//                              column around it when its own runs the other way), or `tab`: in a stack with it
//   tab    {id}                the stack it is in shows it
//   float  {id, at}            a block taken out of its place to float free over the window at `at`
//                              ({x, y, w, h} px), or a free float moved or resized; where the door turns free floating
//                              on (schema.ts allowFreeFloats). A free float is moved back in (docked) by `move`, closed
//                              and opened as any block is.
// Each edit is checked as the file is (checkLayout): one that would make a layout that can't be drawn is refused with
// the reason and changes nothing; one that names a node the file no longer has is skipped and forgotten.
import { blockSpec, checkLayout, FREE_LEAST, isFree, LIMITS, NODE_ID, reasonLine, type At, type FreeFloat, type Layout, type LayoutFloat, type LayoutNode, type Size } from './schema';

export type Where = 'before' | 'after' | 'left' | 'right' | 'above' | 'below' | 'tab';
export const WHERE: readonly Where[] = ['before', 'after', 'left', 'right', 'above', 'below', 'tab'];

export type Edit =
  | { readonly op: 'size'; readonly id: string; readonly size: Size | null }
  | { readonly op: 'close'; readonly id: string }
  | { readonly op: 'open'; readonly id: string }
  | { readonly op: 'move'; readonly id: string; readonly to: string; readonly where: Where }
  | { readonly op: 'tab'; readonly id: string }
  | { readonly op: 'float'; readonly id: string; readonly at: At };

/** At most this many edits are kept; the oldest go first (sizes are folded, so it takes a lot of moves to get here). */
export const MAX_EDITS = 64;

export type Applied = { readonly ok: true; readonly layout: Layout } | { readonly ok: false; readonly code: 'layout_node_unavailable' | 'layout_refused'; readonly reason: string };

// ── the tree as plain data, changed in place on a copy ──────────────────────────────────────────────────────────────

type Mut = { id: string; type: LayoutNode['type']; size?: Size; min?: number; max?: number; hidden?: boolean; active?: string; children?: Mut[]; [key: string]: unknown };

const copy = (layout: Layout): Mut => JSON.parse(JSON.stringify(layout)) as Mut;

type Found = { node: Mut; parent: Mut | null; index: number };

function find(root: Mut, id: string): Found | null {
  if (root.id === id) return { node: root, parent: null, index: -1 };
  const walk = (node: Mut): Found | null => {
    for (const [index, child] of (node.children ?? []).entries()) {
      if (child.id === id) return { node: child, parent: node, index };
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(root);
}

function contains(node: Mut, id: string): boolean {
  return node.id === id || (node.children ?? []).some((child) => contains(child, id));
}

function ids(root: Mut, into = new Set<string>()): Set<string> {
  into.add(root.id);
  for (const child of root.children ?? []) ids(child, into);
  for (const float of (root.floating as { id: string }[] | undefined) ?? []) into.add(float.id);
  return into;
}

/** An id no node has: `<base>-<kind>`, then -2, -3… (within NODE_ID's 48 characters). */
function freshId(root: Mut, base: string, kind: string): string {
  const taken = ids(root);
  const stem = `${base}-${kind}`.slice(0, 40).replace(/-+$/, '');
  if (!taken.has(stem) && NODE_ID.test(stem)) return stem;
  for (let n = 2; ; n += 1) {
    const next = `${stem}-${n}`;
    if (!taken.has(next) && NODE_ID.test(next)) return next;
  }
}

const sizeOf = (node: Mut): Size | undefined => node.size;

/** Where `to` sits for an edge move: a stack's child is the stack (a tab's neighbours are the stack's). */
function edgeTarget(root: Mut, found: Found): Found {
  if (found.parent?.type === 'stack') return find(root, found.parent.id) ?? found;
  return found;
}

type MutFloat = { id: string; title?: string; content: unknown; at?: At; hidden?: boolean; [key: string]: unknown };
type FoundFloat = { float: MutFloat; holder: Mut; index: number };

/** A float by id, in whichever node holds it. */
function findFloat(root: Mut, id: string): FoundFloat | null {
  const walk = (node: Mut): FoundFloat | null => {
    const floats = (node.floating as MutFloat[] | undefined) ?? [];
    const index = floats.findIndex((f) => f.id === id);
    if (index >= 0) return { float: floats[index]!, holder: node, index };
    for (const child of node.children ?? []) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(root);
}

/** A free float's place, held to the schema's bounds. */
function placeAt(at: At): At {
  const n = (v: number, least: number) => Math.max(least, Math.min(LIMITS.px, Math.round(Number.isFinite(v) ? v : least)));
  return { x: n(at.x, 0), y: n(at.y, 0), w: n(at.w, FREE_LEAST.w), h: n(at.h, FREE_LEAST.h) };
}

/** Float a block free, or move or resize a free float. */
function floatFree(root: Mut, id: string, at: At): string | null {
  const floating = findFloat(root, id);
  if (floating) {
    if (!isFree(floating.float as unknown as LayoutFloat)) return `${id} floats at an edge; only a free float takes a place.`;
    floating.float.at = placeAt(at);
    delete floating.float.hidden;
    return null;
  }
  const found = find(root, id);
  if (!found) return `No node is called “${id}”.`;
  if (!found.parent) return "The root can't float.";
  if (found.node.type !== 'block') return `${id} is a ${found.node.type}; only a block floats free.`;
  if (root.type === 'block') return "The window's root is a block; nothing floats over it.";
  const from = found.parent.id;
  const free: MutFloat = { id, ...(typeof found.node.title === 'string' ? { title: found.node.title } : {}), content: found.node.content, at: placeAt(at) };
  detach(root, id);
  if (from !== root.id) tidy(root, from);
  root.floating = [...((root.floating as MutFloat[] | undefined) ?? []), free];
  return null;
}

/** A free float docked: out of the floats, a block again, placed as a move places it. */
function dock(root: Mut, id: string, to: string, where: Where): string | null {
  const floating = findFloat(root, id)!;
  if (!isFree(floating.float as unknown as LayoutFloat)) return `${id} floats at an edge; it stays there.`;
  if (findFloat(root, to)) return `${to} floats; dock beside a block in the window.`;
  if (!find(root, to)) return `No node is called “${to}”.`;
  const floats = floating.holder.floating as MutFloat[];
  floats.splice(floating.index, 1);
  if (!floats.length) delete floating.holder.floating;
  const node: Mut = { id, type: 'block', ...(floating.float.title ? { title: floating.float.title } : {}), content: floating.float.content };
  return place(root, node, to, where, undefined);
}

/** Take a node out of its parent; a container left empty goes too. */
function detach(root: Mut, id: string): void {
  const found = find(root, id);
  if (!found?.parent) return;
  const parent = found.parent;
  parent.children!.splice(found.index, 1);
  if (parent.type === 'stack' && parent.active === id) delete parent.active;
  if (parent !== root && parent.children!.length === 0) detach(root, parent.id);
}

/** A container a move left with a single child gives way to it (the child takes its place and its size), so moves
 *  don't leave rows of one behind. */
function tidy(root: Mut, id: string): void {
  const place = find(root, id);
  if (!place?.parent || place.node.children?.length !== 1 || place.node.floating) return;
  const only = place.node.children[0]!;
  const next: Mut = { ...only };
  if (place.node.size) next.size = place.node.size;
  else delete next.size;
  if (place.node.size && 'weight' in place.node.size) delete next.max;
  if (place.node.hidden) next.hidden = true;
  place.parent.children!.splice(place.index, 1, next);
  if (place.parent.type === 'stack' && place.parent.active === id) place.parent.active = next.id;
}

const AXIS: Record<'left' | 'right' | 'above' | 'below', { axis: 'row' | 'column'; after: boolean }> = {
  left: { axis: 'row', after: false },
  right: { axis: 'row', after: true },
  above: { axis: 'column', after: false },
  below: { axis: 'column', after: true },
};

function move(root: Mut, id: string, to: string, where: Where): string | null {
  if (id === to) return `${id} can't be moved beside itself.`;
  if (id === root.id) return "The root can't be moved.";
  if (findFloat(root, id)) return dock(root, id, to, where);
  if (findFloat(root, to)) return `${to} floats; move ${id} beside a block in the window.`;
  const moving = find(root, id);
  if (!moving) return `No node is called “${id}”.`;
  if (!find(root, to)) return `No node is called “${to}”.`;
  if (contains(moving.node, to)) return `${to} is inside ${id}; a node can't go inside itself.`;
  const fromAxis = moving.parent?.type;
  const from = moving.parent?.id;
  const node: Mut = { ...moving.node };
  delete node.hidden;
  detach(root, id);
  const refused = place(root, node, to, where, fromAxis);
  if (!refused && from) tidy(root, from);
  return refused;
}

function place(root: Mut, node: Mut, to: string, where: Where, fromAxis: string | undefined): string | null {
  const id = node.id;
  const target = find(root, to);
  if (!target) return `${to} went away with ${id}; pick another place.`;

  if (where === 'tab') {
    const holder = target.node.type === 'stack' ? target : target.parent?.type === 'stack' ? find(root, target.parent.id)! : null;
    if (holder) {
      holder.node.children!.push(node);
      holder.node.active = node.id;
      return null;
    }
    if (!target.parent) return "The root can't take a tab; name a node inside it.";
    const stack: Mut = { id: freshId(root, to, 'tabs'), type: 'stack', children: [], active: node.id };
    const size = sizeOf(target.node);
    if (size) stack.size = size;
    const inner: Mut = { ...target.node };
    delete inner.size;
    delete inner.max;
    stack.children = [inner, node];
    target.parent.children!.splice(target.index, 1, stack);
    if (target.parent.type === 'stack' && target.parent.active === to) target.parent.active = stack.id;
    return null;
  }

  const at = edgeTarget(root, target);
  let axis: 'row' | 'column';
  let after: boolean;
  if (where === 'before' || where === 'after') {
    if (!at.parent) return "Nothing goes before or after the root; name a node inside it.";
    axis = at.parent.type === 'column' ? 'column' : 'row';
    after = where === 'after';
  } else {
    ({ axis, after } = AXIS[where]);
  }
  if (fromAxis !== axis) {
    delete node.size;
    delete node.max;
  }
  if (!at.parent) {
    if (at.node.type !== axis) return `The window's root is a ${at.node.type}; ${where} of it is not a place. Name a node inside it.`;
    at.node.children![after ? 'push' : 'unshift'](node);
    return null;
  }
  if (at.parent.type === axis) {
    at.parent.children!.splice(at.index + (after ? 1 : 0), 0, node);
    return null;
  }
  // its own runs the other way: a new row or column takes its place, with both in it
  const line: Mut = { id: freshId(root, at.node.id, axis), type: axis, children: [] };
  const size = sizeOf(at.node);
  if (size) line.size = size;
  const inner: Mut = { ...at.node };
  delete inner.size;
  delete inner.max;
  line.children = after ? [inner, node] : [node, inner];
  const parent = at.parent;
  parent.children!.splice(at.index, 1, line);
  if (parent.type === 'stack' && parent.active === at.node.id) parent.active = line.id;
  return null;
}

/** The file's own size of a node, by id (undefined: none). */
function fileSize(file: Layout, id: string): Size | undefined {
  return (find(copy(file), id)?.node.size);
}

/** One edit on a layout (the file, or the file with earlier edits), checked as a file is. */
export function applyEdit(layout: Layout, edit: Edit, file: Layout = layout): Applied {
  const root = copy(layout);
  const floating = edit.op === 'float' || edit.op === 'move' ? null : findFloat(root, edit.id);
  if (floating && (edit.op === 'close' || edit.op === 'open')) {
    if (edit.op === 'close') floating.float.hidden = true;
    else delete floating.float.hidden;
    return checked(root);
  }
  if (edit.op === 'float' || (edit.op === 'move' && findFloat(root, edit.id))) {
    const refused = edit.op === 'float' ? floatFree(root, edit.id, edit.at) : move(root, edit.id, edit.to, edit.where);
    if (refused) return { ok: false, code: refused.startsWith('No node') ? 'layout_node_unavailable' : 'layout_refused', reason: refused };
    return checked(root);
  }
  const found = find(root, edit.id);
  if (!found) return { ok: false, code: 'layout_node_unavailable', reason: `No node is called “${edit.id}” in this layout.` };
  const node = found.node;
  let refused: string | null = null;
  switch (edit.op) {
    case 'size': {
      const size = edit.size ?? fileSize(file, edit.id);
      if (!size) delete node.size;
      else if ('px' in size) {
        if (node.max !== undefined && size.px > node.max) refused = `${edit.id} is at most ${node.max} px (its max).`;
        else if (node.min !== undefined && size.px < node.min) refused = `${edit.id} is at least ${node.min} px (its min).`;
        else node.size = { px: Math.max(0, Math.min(LIMITS.px, Math.round(size.px))) };
      } else {
        const weight = Math.round(Math.min(LIMITS.weight, size.weight) * 1000) / 1000;
        if (!(weight > 0)) refused = 'A weight is more than 0.';
        else {
          node.size = { weight };
          // a weighted node shares what is left: a max belongs to a px size (the file's checker says the same)
          delete node.max;
        }
      }
      break;
    }
    case 'close':
      if (!found.parent) refused = "The root can't be closed.";
      else {
        node.hidden = true;
        if (found.parent.type === 'stack' && found.parent.active === node.id) delete found.parent.active;
      }
      break;
    case 'open': {
      // shown again, and anything around it that was closed with it
      let at: Found | null = found;
      while (at) {
        delete at.node.hidden;
        at = at.parent ? find(root, at.parent.id) : null;
      }
      break;
    }
    case 'tab':
      if (found.parent?.type !== 'stack') refused = `${edit.id} is not a tab: it isn't in a stack.`;
      else {
        delete node.hidden;
        found.parent.active = node.id;
      }
      break;
    case 'move':
      refused = move(root, edit.id, edit.to, edit.where);
      break;
  }
  if (refused) return { ok: false, code: refused.startsWith('No node') ? 'layout_node_unavailable' : 'layout_refused', reason: refused };
  return checked(root);
}

function checked(root: Mut): Applied {
  const answer = checkLayout(root);
  if (!answer.ok) return { ok: false, code: 'layout_refused', reason: reasonLine(answer) };
  return { ok: true, layout: answer.layout };
}

/** The file with the person's edits on it; an edit that no longer applies (its node gone, or refused now) is left out
 *  of `kept`, so it is forgotten the next time the list is written. */
export function applyEdits(file: Layout, edits: readonly Edit[]): { layout: Layout; kept: Edit[] } {
  let layout = file;
  const kept: Edit[] = [];
  for (const edit of edits) {
    const applied = applyEdit(layout, edit, file);
    if (!applied.ok) continue;
    layout = applied.layout;
    kept.push(edit);
  }
  return { layout, kept };
}

/** Add edits to a list: a node's newer size replaces its older one when nothing moved in between, a close and an open
 *  of the same node cancel, and the list keeps its last MAX_EDITS. */
export function addEdits(list: readonly Edit[], more: readonly Edit[]): Edit[] {
  const out = [...list];
  for (const edit of more) {
    if (edit.op === 'size' || edit.op === 'tab' || edit.op === 'float') {
      const last = out.findLastIndex((e) => e.op === 'move' || (e.op === edit.op && e.id === edit.id));
      if (last >= 0 && out[last]!.op === edit.op) out.splice(last, 1);
    }
    if (edit.op === 'open') {
      const last = out.findLastIndex((e) => e.op === 'move' || (e.op === 'close' && e.id === edit.id));
      if (last >= 0 && out[last]!.op === 'close') {
        out.splice(last, 1);
        continue;
      }
    }
    out.push(edit);
  }
  return out.slice(-MAX_EDITS);
}

/** Edits read back from storage: known shapes only, anything else dropped (as a layout file is, data only). */
export function checkEdits(input: unknown): Edit[] {
  if (!Array.isArray(input)) return [];
  const out: Edit[] = [];
  const id = (value: unknown) => typeof value === 'string' && NODE_ID.test(value);
  for (const raw of input.slice(-MAX_EDITS)) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    if (!id(e.id)) continue;
    const at = e.id as string;
    if (e.op === 'close' || e.op === 'open' || e.op === 'tab') out.push({ op: e.op, id: at });
    else if (e.op === 'move' && id(e.to) && WHERE.includes(e.where as Where)) out.push({ op: 'move', id: at, to: e.to as string, where: e.where as Where });
    else if (e.op === 'float' && e.at && typeof e.at === 'object') {
      const p = e.at as Record<string, unknown>;
      const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
      if (n(p.x) && n(p.y) && n(p.w) && n(p.h)) out.push({ op: 'float', id: at, at: { x: p.x as number, y: p.y as number, w: p.w as number, h: p.h as number } });
    }
    else if (e.op === 'size') {
      const size = e.size as Record<string, unknown> | null;
      if (size === null) out.push({ op: 'size', id: at, size: null });
      else if (size && typeof size.px === 'number' && Number.isFinite(size.px) && size.px >= 0) out.push({ op: 'size', id: at, size: { px: size.px } });
      else if (size && typeof size.weight === 'number' && Number.isFinite(size.weight) && size.weight > 0) out.push({ op: 'size', id: at, size: { weight: size.weight } });
    }
  }
  return out;
}

// ── reading it back ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A node as an agent reads it: its id, kind, block, title, size (the file's, or the person's when they changed it). */
export type NodeView = {
  id: string;
  type: LayoutNode['type'];
  block?: string;
  title?: string;
  size: Size | 'own';
  file: Size | 'own';
  px?: number;
  min?: number;
  max?: number;
  closed?: true;
  active?: string;
  resizable?: false;
  children?: NodeView[];
  /** Its free floats (where the door turns free floating on): id, block, place and size. */
  free?: { id: string; block: string; title?: string; at: At; closed?: true }[];
};

/** The arranged tree, each node with its size now, the file's, and (from the page) its length on screen in px. */
export function describe(layout: Layout, file: Layout, measured: ReadonlyMap<string, number> = new Map()): NodeView {
  const fileRoot = copy(file);
  const view = (node: LayoutNode): NodeView => {
    const own = node.type === 'block' && blockSpec(node.content.block)?.size === 'own';
    const fileNode = find(fileRoot, node.id)?.node;
    const out: NodeView = {
      id: node.id,
      type: node.type,
      ...(node.type === 'block' ? { block: node.content.block } : {}),
      ...(node.title ? { title: node.title } : {}),
      size: node.size ?? (own ? 'own' : { weight: 1 }),
      file: fileNode?.size ?? (own ? 'own' : { weight: 1 }),
      ...(measured.has(node.id) ? { px: measured.get(node.id)! } : {}),
      ...(node.min !== undefined ? { min: node.min } : {}),
      ...(node.max !== undefined ? { max: node.max } : {}),
      ...(node.hidden ? { closed: true as const } : {}),
    };
    if (node.type === 'stack' && node.active) out.active = node.active;
    if ((node.type === 'row' || node.type === 'column') && node.resizable === false) out.resizable = false;
    if (node.type !== 'block') out.children = node.children.map(view);
    const free = (node.floating ?? []).filter(isFree);
    if (free.length) out.free = free.map((f) => ({ id: f.id, block: f.content.block, ...(f.title ? { title: f.title } : {}), at: f.at, ...(f.hidden ? { closed: true as const } : {}) }));
    return out;
  };
  return view(layout);
}

/** The blocks closed now (the person's or the file's), to bring back: id, block and title. */
export function closedBlocks(layout: Layout): { id: string; block: string; title: string }[] {
  const out: { id: string; block: string; title: string }[] = [];
  const walk = (node: LayoutNode, closed: boolean) => {
    const off = closed || !!node.hidden;
    if (node.type === 'block') {
      if (off) out.push({ id: node.id, block: node.content.block, title: titleOf(node) });
      return;
    }
    for (const child of node.children) walk(child, off);
    for (const float of (node.floating ?? []).filter(isFree)) {
      if (off || float.hidden) out.push({ id: float.id, block: float.content.block, title: floatTitle(float) });
    }
  };
  walk(layout, false);
  return out;
}

/** A node's name for a person: its title, else its block's name, capitalised ("Chart"). */
export function titleOf(node: LayoutNode): string {
  if (node.title) return node.title;
  const name = node.type === 'block' ? node.content.block : node.id;
  return name.charAt(0).toUpperCase() + name.slice(1).replace(/[-_]/g, ' ');
}

/** A float's name for a person: its title, else its block's name, capitalised. */
export function floatTitle(float: LayoutFloat): string {
  if (isFree(float) && float.title) return float.title;
  const name = float.content.block;
  return name.charAt(0).toUpperCase() + name.slice(1).replace(/[-_]/g, ' ');
}

/** A free float by id or by the block it shows, with the node holding it; null when there is none. */
export function freeIn(layout: Layout, name: string): { float: FreeFloat; holder: LayoutNode } | null {
  const walk = (node: LayoutNode): { float: FreeFloat; holder: LayoutNode } | null => {
    if (node.type === 'block') return null;
    const float = (node.floating ?? []).filter(isFree).find((f) => f.id === name) ?? (node.floating ?? []).filter(isFree).find((f) => f.content.block === name);
    if (float) return { float, holder: node };
    for (const child of node.children) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(layout);
}

/** A node by id, with its parent (null for the root). */
export function nodeIn(layout: Layout, id: string): { node: LayoutNode; parent: LayoutNode | null } | null {
  if (layout.id === id) return { node: layout, parent: null };
  const walk = (node: LayoutNode): { node: LayoutNode; parent: LayoutNode } | null => {
    if (node.type === 'block') return null;
    for (const child of node.children) {
      if (child.id === id) return { node: child, parent: node };
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(layout);
}

/** A node by id or by the block it shows ("chart"): the id an agent meant. */
export function resolveNode(layout: Layout, name: string): string | null {
  if (nodeIn(layout, name)) return name;
  const free = freeIn(layout, name);
  if (free && free.float.id === name) return name;
  let hit: string | null = null;
  const walk = (node: LayoutNode) => {
    if (hit) return;
    if (node.type === 'block' && node.content.block === name) hit = node.id;
    else if (node.type !== 'block') node.children.forEach(walk);
  };
  walk(layout);
  return hit ?? free?.float.id ?? null;
}
