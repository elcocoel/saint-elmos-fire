// fire: the layout schema, in this one file. A layout is the whole window as a tree of nodes, in Herdr's vocabulary
// (its AGENTS.md: "A layout is a tree of nodes"), so a Herdr layout reads here later:
//   node      {id, type: row | column | stack | block, title?, size?: {px} | {weight}, min?, max?, hidden?,
//              floating?: [{id, content, edge, align, peek?} | {id, content, at: {x, y, w, h}}]}
//   a float with `at` floats free: its own place and size in px over the node, dragged and resized by the
//   person. Off unless the door turns it on (allowFreeFloats); a window that hasn't refuses it with the reason.
//   row/column {children, resizable?}        stack {children, active?}        block {content: {block, props?}}
//   root      id "root"; also cloned_from: {name, version}
// A layout is DATA ONLY (Herdr's community mods run with full process and network access, "surely
// there's something malicious in there. We can do better."). A block is one of our own parts, named in BLOCKS below;
// its props are checked against its spec there; everything else is refused with a plain reason, never run. Nothing in
// a layout is code, a URL that loads anything, an expression or raw CSS: the renderer only ever reads the numbers and
// names this file lets through (checkLayout copies known keys into a new object; nothing unchecked survives).
// Herdr's keys we don't draw yet (the look, dividers, window chrome) are named, so the reason says so.

/** A layout's name: its file's name without `.json` (as a made theme's id). */
export const LAYOUT_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** A node's id, unique in its layout (Herdr's ids: "root", "sidebar", "main"). */
export const NODE_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const LIMITS = { depth: 8, nodes: 64, children: 16, px: 4096, weight: 100, title: 80 } as const;

export type Size = { readonly px: number } | { readonly weight: number };
export type Edge = 'top' | 'right' | 'bottom' | 'left';
export type Align = 'start' | 'center' | 'end';

// ── the blocks: our own parts, by name ──────────────────────────────────────────────────────────────────────────────

/** A block's prop: plain values only. */
export type PropSpec =
  | { readonly type: 'string'; readonly enum: readonly string[] }
  | { readonly type: 'number'; readonly min: number; readonly max: number }
  | { readonly type: 'boolean' };

export type BlockSpec = {
  /** What it is, for an agent (layout.read lists these). */
  readonly says: string;
  /** Its size when the file gives none: its own (`'own'`: the part sizes itself, e.g. by a token), or a weight. */
  readonly size: 'own' | Size;
  readonly props: Readonly<Record<string, PropSpec>>;
  /** Whether it may float over a node at an edge (`floating` with `edge`). */
  readonly floats: boolean;
  /** Whether it may float free (`floating` with `at`) where the door turns free floating on; true unless it says false. */
  readonly free?: boolean;
  /** One line on what it is for, as the wireframe draws it; the first sentence of `says` when left out. */
  readonly line?: string;
  /** false: a candidate with no part behind it yet; it is drawn as a box marked "not built". */
  readonly built?: boolean;
};

/** Every block a layout may name, in step 1 the parts of Fire's frame as they are (no new components). */
export const BLOCKS = {
  rail: {
    says: 'The rail: the panel button, the connected apps, setup and appearance. Its own width (--size-rail) unless size says otherwise.',
    size: 'own', props: {}, floats: false, free: false, line: 'Connected apps, setup and appearance.',
  },
  panel: {
    says: "The side panel: projects, workspaces and chats. Its width or height is the person's to drag (kept apart from the file); size sets its usual size, min and max bound the drag, and a row or column with resizable false has no sash.",
    size: 'own', props: {}, floats: false, free: false, line: 'Projects, workspaces and chats.',
  },
  panes: {
    says: "The chats' split panes; the focused pane holds the composer, and the voice and typing go to its chat (Herdr's {\"tab\": \"active\"}).",
    size: { weight: 1 }, props: {}, floats: false, line: 'The chats side by side; the focused one has the composer.',
  },
  usage: {
    says: "The usage strip: each provider's usage, Orca's thin strip. Its own height; it may also float.",
    size: 'own', props: {}, floats: true, line: "Each provider's usage.",
  },
} as const satisfies Record<string, BlockSpec>;

/** The shared blocks' names (every door has them). */
export type SharedBlockName = keyof typeof BLOCKS;
/** A block's name: a shared one, or one a door registered (registerBlocks). */
export type BlockName = string;
export const BLOCK_NAMES = Object.keys(BLOCKS) as SharedBlockName[];

// ── a door's own blocks ─────────────────────────────────────────────────────────────────────────────────────────────
// A door adds blocks of its own next to the shared ones: its own parts, by name, with the same
// spec. They are registered once, before its first layout is checked; a page is one door, so the registry is the page's.
// A door can't take a shared or reserved name, and its blocks are its own components like the shared ones: data only.
const doorBlocks = new Map<string, BlockSpec>();
/** The door's name in a refusal ("Fire has no block called …"). */
let doorLabel = 'Fire';

/** Add a door's own blocks (`label`: the door's name in a refusal). A shared or reserved name is refused (thrown: it is
 *  the door's code, not a file). */
export function registerBlocks(specs: Readonly<Record<string, BlockSpec>>, label?: string): void {
  if (label) doorLabel = label;
  for (const [name, spec] of Object.entries(specs)) {
    if (!NODE_ID.test(name)) throw new Error(`A block's name is lower case letters, digits, - and _: not “${name}”.`);
    if (Object.prototype.hasOwnProperty.call(BLOCKS, name) || Object.prototype.hasOwnProperty.call(RESERVED_BLOCKS, name)) {
      throw new Error(`“${name}” is a shared block's name; a door's own block takes another.`);
    }
    doorBlocks.set(name, spec);
  }
}

/** A block's spec, shared or the door's; undefined when there is none. */
export function blockSpec(name: string): BlockSpec | undefined {
  return Object.prototype.hasOwnProperty.call(BLOCKS, name) ? (BLOCKS as Record<string, BlockSpec>)[name] : doorBlocks.get(name);
}

/** Every block a layout in this page may name: the shared ones, then the door's own. */
export function blockNames(): string[] {
  return [...BLOCK_NAMES, ...doorBlocks.keys()];
}

const isBlock = (name: string): name is BlockName => blockSpec(name) !== undefined;

// ── free floating, where the door turns it on ───────────────────────────────────────────────────────────────────────
let freeFloats = false;
/** The door's word: blocks may float free (`floating` with `at`) in this page. Off by default; a page is one door. */
export function allowFreeFloats(on: boolean): void {
  freeFloats = on;
}
export const freeFloatsAllowed = (): boolean => freeFloats;
/** Whether a block may float free now. */
export const floatsFree = (name: string): boolean => freeFloats && blockSpec(name)?.free !== false;

/** A block's one line, for the wireframe: its own, else the first sentence of what it says. */
export function lineOf(name: string): string {
  const spec = blockSpec(name);
  if (!spec) return '';
  if (spec.line) return spec.line;
  const first = spec.says.match(/^.*?[.:](?=\s|$)/)?.[0] ?? spec.says;
  return first.replace(/:$/, '.');
}

/** Names reserved for parts to come, with why a layout can't place them yet. */
export const RESERVED_BLOCKS: Readonly<Record<string, string>> = {
  hud: "the HUD is Fire's own floating window, beside this one, so a layout of this window can't place it yet",
  chat: 'one chat on its own (the voice’s chat) is reserved for a later step',
  'pane-strip': 'a pane’s tab strip is reserved for a later step (the panes draw their own)',
  placeholder: 'placeholders are written by an importer, for parts that would be code',
};

// ── Herdr's keys this step doesn't draw, and why ────────────────────────────────────────────────────────────────────

const LOOK = 'the look on a layout comes in a later step (step 4: roles on nodes); colours are always role names, never hex';
/** Reserved: Herdr's names, kept for later; a layout using one now is refused, so nothing silently half-works. */
export const NOT_YET: Readonly<Record<string, string>> = {
  background: LOOK, border: LOOK, radius: LOOK, padding: LOOK, gap: LOOK, divider: LOOK, focus: LOOK, pane: LOOK, shadow: LOOK,
  movable: 'dragging panes between places is not in a layout yet',
  window_drag: 'the window’s own frame is the app’s, not a layout’s',
  titlebar: 'the window’s own frame is the app’s, not a layout’s',
  traffic_lights: 'the window’s own frame is the app’s, not a layout’s',
  window_blur: 'the window’s own frame is the app’s, not a layout’s',
  preview: 'previews come with sharing, in a later step',
  terminal_menu: 'it names code, and a layout here is data only',
  toast: 'it names code, and a layout here is data only',
  link_handlers: 'it names code, and a layout here is data only',
  header: 'stack headers are not drawn yet',
  origin: 'origin is written only by an importer',
};

// ── the tree ────────────────────────────────────────────────────────────────────────────────────────────────────────

type NodeBase = {
  readonly id: string;
  readonly title?: string;
  readonly size?: Size;
  readonly min?: number;
  readonly max?: number;
  readonly hidden?: boolean;
  readonly floating?: readonly LayoutFloat[];
};
export type BlockContent = { readonly block: BlockName; readonly props: Readonly<Record<string, string | number | boolean>> };
export type BlockNode = NodeBase & { readonly type: 'block'; readonly content: BlockContent };
export type LineNode = NodeBase & { readonly type: 'row' | 'column'; readonly children: readonly LayoutNode[]; readonly resizable?: boolean };
export type StackNode = NodeBase & { readonly type: 'stack'; readonly children: readonly LayoutNode[]; readonly active?: string };
export type LayoutNode = BlockNode | LineNode | StackNode;
/** A float at an edge of its node. */
export type EdgeFloat = {
  readonly id: string;
  readonly content: BlockContent;
  readonly edge: Edge;
  readonly align: Align;
  readonly peek?: number;
  readonly hidden?: boolean;
  readonly at?: undefined;
};
/** A free float's place and size over its node, in px from its top left corner. */
export type At = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
/** A float free over its node, where the door turns free floating on (allowFreeFloats). */
export type FreeFloat = {
  readonly id: string;
  readonly title?: string;
  readonly content: BlockContent;
  readonly at: At;
  readonly hidden?: boolean;
};
export type LayoutFloat = EdgeFloat | FreeFloat;
export const isFree = (float: LayoutFloat): float is FreeFloat => float.at !== undefined;
export type Layout = LayoutNode & { readonly cloned_from?: { readonly name: string; readonly version?: string } };

export type Checked = { readonly ok: true; readonly layout: Layout } | { readonly ok: false; readonly reason: string; readonly at: string };

const NODE_KEYS = ['id', 'type', 'title', 'size', 'min', 'max', 'hidden', 'floating'] as const;
const KEYS_BY_TYPE: Record<LayoutNode['type'], readonly string[]> = {
  block: [...NODE_KEYS, 'content'],
  row: [...NODE_KEYS, 'children', 'resizable'],
  column: [...NODE_KEYS, 'children', 'resizable'],
  stack: [...NODE_KEYS, 'children', 'active'],
};
const ROOT_KEYS = ['cloned_from'];
const FLOAT_KEYS = ['id', 'content', 'edge', 'align', 'peek', 'hidden'];
const FREE_KEYS = ['id', 'title', 'content', 'at', 'hidden'];
/** A free float is at least this big, so its head and its corner can always be taken hold of. */
export const FREE_LEAST = { w: 120, h: 64 } as const;
const EDGES: readonly Edge[] = ['top', 'right', 'bottom', 'left'];
const ALIGNS: readonly Align[] = ['start', 'center', 'end'];

class Refusal extends Error {
  constructor(readonly at: string, reason: string) { super(reason); }
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const quote = (value: unknown) => `“${String(value)}”`;
const list = (names: readonly string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

function checkKeys(at: string, value: Record<string, unknown>, allowed: readonly string[], what: string) {
  for (const key of Object.keys(value)) {
    if (allowed.includes(key)) continue;
    if (Object.prototype.hasOwnProperty.call(NOT_YET, key)) throw new Refusal(at, `${quote(key)} is Herdr's, and Fire doesn't take it yet: ${NOT_YET[key]}. Leave it out.`);
    if (key === 'mod' || key === 'terminal' || key === 'agent') throw new Refusal(at, `${quote(key)} can't be used here: Fire runs no mods and a layout is data only. Name one of ${doorLabel}'s blocks: ${list(blockNames())}.`);
    throw new Refusal(at, `${what} has no ${quote(key)}. It takes ${list([...allowed])}.`);
  }
}

function number(at: string, key: string, value: unknown, least: number, most: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Refusal(at, `${key} is a number, not ${JSON.stringify(value)}.`);
  if (value < least || value > most) throw new Refusal(at, `${key} is between ${least} and ${most}, not ${value}.`);
  return value;
}

function checkSize(at: string, value: unknown): Size {
  if (!isObject(value)) throw new Refusal(at, 'size is {"px": <number>} or {"weight": <number>}.');
  const keys = Object.keys(value);
  if (keys.length !== 1 || !['px', 'weight'].includes(keys[0]!)) throw new Refusal(at, 'size is {"px": <number>} or {"weight": <number>}, with one of the two.');
  if ('px' in value) return { px: Math.round(number(at, 'size.px', value.px, 0, LIMITS.px)) };
  const weight = number(at, 'size.weight', value.weight, 0, LIMITS.weight);
  if (weight === 0) throw new Refusal(at, 'size.weight is more than 0 (a share of what fixed siblings leave).');
  return { weight };
}

function checkProps(at: string, block: BlockName, value: unknown): BlockContent['props'] {
  if (value === undefined) return {};
  if (!isObject(value)) throw new Refusal(at, `props is an object of ${block}'s props.`);
  const specs: Readonly<Record<string, PropSpec>> = blockSpec(block)!.props;
  const names = Object.keys(specs);
  const props: Record<string, string | number | boolean> = {};
  for (const [key, given] of Object.entries(value)) {
    const spec = specs[key];
    if (!spec) throw new Refusal(at, names.length ? `${block} has no prop ${quote(key)}. Its props are ${list(names)}.` : `${block} takes no props; leave props out.`);
    props[key] = checkProp(at, `${block}.${key}`, spec, given);
  }
  return props;
}

/** One prop against its spec: a string from its list, a number in its range, or a boolean. */
export function checkProp(at: string, name: string, spec: PropSpec, value: unknown): string | number | boolean {
  if (spec.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Refusal(at, `${name} is true or false.`);
    return value;
  }
  if (spec.type === 'number') return number(at, name, value, spec.min, spec.max);
  if (typeof value !== 'string' || !spec.enum.includes(value)) throw new Refusal(at, `${name} is one of ${list(spec.enum.map((v) => quote(v)))}.`);
  return value;
}

function checkContent(at: string, value: unknown): BlockContent {
  if (!isObject(value)) throw new Refusal(at, `content is {"block": <name>}, one of ${list(blockNames())}.`);
  // Herdr's spelling of the panes ({tab: "active"} → panes).
  if (Object.keys(value).length === 1 && value.tab === 'active') return { block: 'panes', props: {} };
  checkKeys(at, value, ['block', 'props'], 'content');
  const name = value.block;
  if (typeof name !== 'string') throw new Refusal(at, `content.block names one of ${doorLabel}'s blocks: ${list(blockNames())}.`);
  if (Object.prototype.hasOwnProperty.call(RESERVED_BLOCKS, name)) throw new Refusal(at, `${quote(name)} is reserved: ${RESERVED_BLOCKS[name]}.`);
  if (!isBlock(name)) throw new Refusal(at, `${doorLabel} has no block called ${quote(name)}. Its blocks are ${list(blockNames())}.`);
  return { block: name, props: checkProps(at, name, value.props) };
}

type Walk = { ids: Set<string>; blocks: Set<BlockName>; nodes: number };

function checkId(at: string, value: unknown, walk: Walk): string {
  if (typeof value !== 'string' || !NODE_ID.test(value)) throw new Refusal(at, 'id is lower case letters, digits, - and _ (at most 48), e.g. "panel".');
  if (walk.ids.has(value)) throw new Refusal(at, `Two nodes are called ${quote(value)}; each id is used once.`);
  walk.ids.add(value);
  return value;
}

function useBlock(at: string, block: BlockName, walk: Walk) {
  if (walk.blocks.has(block)) throw new Refusal(at, `${block} is placed twice; each block shows once in a layout.`);
  walk.blocks.add(block);
}

function checkAt(at: string, value: unknown): At {
  if (!isObject(value)) throw new Refusal(at, 'at is {"x", "y", "w", "h"}: its place and size in px.');
  checkKeys(at, value, ['x', 'y', 'w', 'h'], 'at');
  const n = (key: 'x' | 'y' | 'w' | 'h', least: number) => {
    if (value[key] === undefined) throw new Refusal(at, `at has ${key}: at takes x, y, w and h.`);
    return Math.round(number(at, `at.${key}`, value[key], least, LIMITS.px));
  };
  return { x: n('x', 0), y: n('y', 0), w: n('w', FREE_LEAST.w), h: n('h', FREE_LEAST.h) };
}

function checkFreeFloat(at: string, value: Record<string, unknown>, walk: Walk): FreeFloat {
  checkKeys(at, value, FREE_KEYS, 'A free float');
  const id = checkId(at, value.id, walk);
  const here = `${at} › ${id}`;
  const content = checkContent(here, value.content);
  if (!freeFloats) throw new Refusal(here, `Free floating is off in ${doorLabel}'s window; a float here takes an "edge" and an "align".`);
  if (!floatsFree(content.block)) throw new Refusal(here, `${content.block} doesn't float free.`);
  const place = checkAt(here, value.at);
  if (value.title !== undefined && (typeof value.title !== 'string' || value.title.length > LIMITS.title)) throw new Refusal(here, `title is plain text, at most ${LIMITS.title} characters.`);
  const hidden = checkHidden(here, value.hidden);
  if (!hidden) useBlock(here, content.block, walk);
  return { id, ...(value.title !== undefined ? { title: value.title as string } : {}), content, at: place, ...(hidden ? { hidden } : {}) };
}

function checkFloat(at: string, value: unknown, walk: Walk): LayoutFloat {
  if (!isObject(value)) throw new Refusal(at, 'A float is {"id", "content", "edge", "align"}.');
  if (value.at !== undefined) return checkFreeFloat(at, value, walk);
  checkKeys(at, value, FLOAT_KEYS, 'A float');
  const id = checkId(at, value.id, walk);
  const here = `${at} › ${id}`;
  const content = checkContent(here, value.content);
  if (!blockSpec(content.block)!.floats) throw new Refusal(here, `${content.block} doesn't float; the blocks that do are ${list(blockNames().filter((b) => blockSpec(b)!.floats))}.`);
  if (!EDGES.includes(value.edge as Edge)) throw new Refusal(here, `edge is ${list(EDGES.map(quote))}.`);
  if (!ALIGNS.includes(value.align as Align)) throw new Refusal(here, `align is ${list(ALIGNS.map(quote))}.`);
  const edge = value.edge as Edge;
  let peek: number | undefined;
  if (value.peek !== undefined) {
    if (edge !== 'left' && edge !== 'right') throw new Refusal(here, 'peek is for the left and right edges only (a drawer).');
    peek = Math.round(number(here, 'peek', value.peek, 1, LIMITS.px));
  }
  const hidden = checkHidden(here, value.hidden);
  if (!hidden) useBlock(here, content.block, walk);
  return { id, content, edge, align: value.align as Align, ...(peek !== undefined ? { peek } : {}), ...(hidden ? { hidden } : {}) };
}

function checkHidden(at: string, value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new Refusal(at, 'hidden is true or false.');
  return value;
}

function checkNode(at: string, value: unknown, walk: Walk, depth: number): LayoutNode {
  if (!isObject(value)) throw new Refusal(at, 'A node is an object with an "id" and a "type" (row, column, stack or block).');
  if (++walk.nodes > LIMITS.nodes) throw new Refusal(at, `A layout has at most ${LIMITS.nodes} nodes.`);
  if (depth > LIMITS.depth) throw new Refusal(at, `A layout nests at most ${LIMITS.depth} deep.`);
  const type = value.type;
  if (type !== 'row' && type !== 'column' && type !== 'stack' && type !== 'block') {
    throw new Refusal(at, `type is "row", "column", "stack" or "block", not ${JSON.stringify(type)}.`);
  }
  checkKeys(at, value, depth === 0 ? [...KEYS_BY_TYPE[type], ...ROOT_KEYS] : KEYS_BY_TYPE[type], `A ${type}`);
  const id = checkId(at, value.id, walk);
  // Where, by node ids from the root's children down ("frame › rail"); the root itself is "root".
  const here = depth <= 1 ? id : `${at} › ${id}`;
  const base: { -readonly [K in keyof NodeBase]: NodeBase[K] } = { id };
  if (value.title !== undefined) {
    if (typeof value.title !== 'string' || value.title.length > LIMITS.title) throw new Refusal(here, `title is plain text, at most ${LIMITS.title} characters.`);
    base.title = value.title;
  }
  if (value.size !== undefined) base.size = checkSize(here, value.size);
  if (value.min !== undefined) base.min = Math.round(number(here, 'min', value.min, 0, LIMITS.px));
  if (value.max !== undefined) base.max = Math.round(number(here, 'max', value.max, 0, LIMITS.px));
  if (base.min !== undefined && base.max !== undefined && base.min > base.max) throw new Refusal(here, `min (${base.min}) is more than max (${base.max}).`);
  if (base.size && 'px' in base.size && ((base.min !== undefined && base.size.px < base.min) || (base.max !== undefined && base.size.px > base.max))) {
    throw new Refusal(here, `size.px (${base.size.px}) is outside min and max.`);
  }
  if (base.size && 'weight' in base.size && base.max !== undefined) throw new Refusal(here, 'max bounds a node sized in px; a weighted node shares what is left (min still holds it open).');
  const hidden = checkHidden(here, value.hidden);
  if (hidden) {
    if (depth === 0) throw new Refusal(here, "The root can't be hidden.");
    base.hidden = true;
  }

  let node: LayoutNode;
  if (type === 'block') {
    const content = checkContent(here, value.content);
    if (!hidden) useBlock(here, content.block, walk);
    node = { ...base, type, content };
  } else {
    if (!Array.isArray(value.children) || value.children.length === 0) throw new Refusal(here, `A ${type} has children: one node or more.`);
    if (value.children.length > LIMITS.children) throw new Refusal(here, `A ${type} has at most ${LIMITS.children} children.`);
    const children = value.children.map((child) => checkNode(here, child, walk, depth + 1));
    if (type === 'stack') {
      let active: string | undefined;
      if (value.active !== undefined) {
        if (typeof value.active !== 'string' || !children.some((c) => c.id === value.active)) throw new Refusal(here, `active names one of this stack's children: ${list(children.map((c) => quote(c.id)))}.`);
        if (children.find((c) => c.id === value.active)!.hidden) throw new Refusal(here, `active names ${quote(value.active)}, which is hidden.`);
        active = value.active;
      }
      node = { ...base, type, children, ...(active ? { active } : {}) };
    } else {
      let resizable: boolean | undefined;
      if (value.resizable !== undefined) {
        if (typeof value.resizable !== 'boolean') throw new Refusal(here, 'resizable is true or false.');
        resizable = value.resizable;
      }
      node = { ...base, type, children, ...(resizable === undefined ? {} : { resizable }) };
    }
  }
  if (value.floating !== undefined) {
    if (type === 'block') throw new Refusal(here, 'floating goes on a row, column or stack: a float sits over that node.');
    if (!Array.isArray(value.floating) || value.floating.length > LIMITS.children) throw new Refusal(here, `floating is a list of at most ${LIMITS.children} floats.`);
    const floating = value.floating.map((f) => checkFloat(here, f, walk));
    node = { ...node, floating };
  }
  return node;
}

/**
 * Check a layout. Unknown blocks, props and keys are refused with a plain reason (`at` says where, by node ids), never
 * drawn or run. The layout returned is a new object of known keys only.
 */
export function checkLayout(input: unknown): Checked {
  try {
    if (!isObject(input)) throw new Refusal('root', 'A layout is one JSON object: the root node, {"id": "root", "type": …}.');
    const walk: Walk = { ids: new Set(), blocks: new Set(), nodes: 0 };
    if (input.id !== 'root') throw new Refusal('root', 'The root node’s id is "root".');
    let layout = checkNode('root', input, walk, 0) as Layout;
    if (input.cloned_from !== undefined) {
      const from = input.cloned_from;
      if (!isObject(from) || typeof from.name !== 'string' || !LAYOUT_NAME.test(from.name) || (from.version !== undefined && (typeof from.version !== 'string' || from.version.length > 64))) {
        throw new Refusal('root', 'cloned_from is {"name": <layout>, "version": <text>}.');
      }
      checkKeys('root', from, ['name', 'version'], 'cloned_from');
      layout = { ...layout, cloned_from: { name: from.name, ...(from.version !== undefined ? { version: from.version } : {}) } };
    }
    return { ok: true, layout };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message, at: error.at };
    throw error;
  }
}

/** A layout file's text, parsed and checked. */
export function parseLayout(text: string): Checked {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: `It isn't valid JSON: ${error instanceof Error ? error.message : String(error)}.`, at: 'file' };
  }
  return checkLayout(input);
}

/** "frame › clock: Fire has no block called “clock”." */
export const reasonLine = (checked: Extract<Checked, { ok: false }>) => (checked.at === 'file' ? checked.reason : `${checked.at}: ${checked.reason}`);

/** The node showing a block (floats included), with its parent and place among its shown siblings; null when absent or hidden. */
export function findBlock(layout: Layout, block: BlockName): { node: BlockNode; path: readonly LayoutNode[] } | null {
  const walk = (node: LayoutNode, path: LayoutNode[]): { node: BlockNode; path: LayoutNode[] } | null => {
    if (node.hidden) return null;
    if (node.type === 'block') return node.content.block === block ? { node, path } : null;
    for (const child of node.children) {
      const found = walk(child, [...path, node]);
      if (found) return found;
    }
    return null;
  };
  return walk(layout, []);
}
