// fire: draws a checked layout (schema.ts) over a
// door's own parts, by name. No new components: a block is the door's existing part, drawn as its own element (no
// wrapper), so Fire's frame keeps its elements and its CSS; only rows, columns and stacks add an element each.
//   row / column  a CSS grid whose tracks are the children's sizes: {px} → px, {weight} → minmax(min, Wfr), no size →
//                 the part's own (`own`, e.g. the rail's --size-rail) or the catalog's weight; a part with `track` always
//                 takes its own (the panel: the person's width, kept apart from the file, as Herdr keeps clicks).
//   stack         one child: `active`, else the first shown one.
//   hidden        not drawn, and takes no track.
//   floating      over its row/column/stack, `edge` and `align`, --space-3 in (Herdr's 12 px), framed as our popovers
//                 are; `peek` (left/right) shows that many px until hovered, then slides out (160 ms ease-out).
//   splits      every boundary between two children of a row or column that can both change size has a
//                 sash (sash.tsx), unless the row or column says resizable false; a part with its own edge (the panel)
//                 keeps it, and a part that sizes itself (the rail, the usage strip) is not resized from outside. What the
//                 person drags is kept apart from the file (store.ts, arrange.ts); the layout drawn already has it on.
//   tabs        a stack with more than one block shown draws its tabs above the one it shows (arrange-view.tsx).
//   arranging   each block wears a frame to drag, close or move it, and a bar lists the closed ones (arrange-view.tsx).
//   free        a float with `at`, where the door turns free floating on: its own pane over its node, at
//                 its place and size, dragged and resized by the person (free-view.tsx).
//   wireframe   arrange mode with every block a flat box: its name and one line (free-view.tsx); a block
//                 with no part yet (built: false) is that box always.
// The renderer reads only what checkLayout let through: numbers it formats itself and our own block names.
import { Fragment, useContext, useMemo, useSyncExternalStore, type CSSProperties, type HTMLAttributes, type ReactElement, type ReactNode, type Ref } from 'react';
import { ArrangeBar, ArrangeBlock, ArrangeContext, StackTabs, type ArrangeState } from './arrange-view';
import { pageArranger, type Arranger } from './arranger';
import { FreeFloatView, partsFor } from './free-view';
import { SplitSash } from './sash';
import { blockSpec, isFree, type BlockName, type BlockNode, type EdgeFloat, type Layout, type LayoutFloat, type LayoutNode } from './schema';
import './layout.css';

export type Axis = 'row' | 'column' | 'stack' | 'float';
export type Side = 'start' | 'end';
type SplitEdge = { axis: 'row' | 'column'; side: Side };

/** Where a part is drawn: its node, the kind of place, and (in a row or column) which side of the weighted sibling. */
export type Slot = {
  readonly id: string;
  readonly node: BlockNode | LayoutFloat;
  readonly axis: Axis;
  readonly side: Side | null;
};

export type Part = {
  render: (slot: Slot) => ReactNode;
  /** Its track when the file gives no size (the rail: 'var(--size-rail)'); 'auto' when left out. */
  own?: (slot: Slot) => string | null;
  /** Its track whatever the file says (the panel: the width the person drags); null falls back to the file. */
  track?: (slot: Slot, fallback: string) => string | null;
  /** Render an absolute sash with the supplied grid placement on the handle itself. */
  sash?: (slot: Slot & SplitEdge & { scale: number; style: CSSProperties }) => ReactNode;
};
export type Parts = Partial<Record<BlockName, Part>>;

type DataAttributes = { [key: `data-${string}`]: string | undefined };
export type RootProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & DataAttributes;

const WEIGHTED = /fr\b|\bauto\b/;

/** The track a node takes in its row or column. */
export function trackOf(node: LayoutNode, axis: 'row' | 'column', parts: Parts, side: Side | null): string {
  if (node.type === 'block') {
    const part = parts[node.content.block];
    const slot: Slot = { id: node.id, node, axis, side };
    const size = node.size ?? blockSpec(node.content.block)?.size ?? { weight: 1 };
    const fallback = size === 'own' ? bounded(part?.own?.(slot) ?? 'auto', node) : sized(size, node);
    return part?.track?.(slot, fallback) ?? fallback;
  }
  return sized(node.size ?? { weight: 1 }, node);
}

function sized(size: NonNullable<LayoutNode['size']>, node: LayoutNode): string {
  if ('px' in size) return `${size.px}px`;
  return `minmax(${node.min ?? 0}px, ${size.weight}fr)`;
}

/** A part's own length, held within the file's min and max (an 'auto' or weighted own track can't be). */
function bounded(track: string, node: LayoutNode): string {
  if (WEIGHTED.test(track) || (node.min === undefined && node.max === undefined)) return track;
  if (node.max === undefined) return `max(${node.min}px, ${track})`;
  if (node.min === undefined) return `min(${track}, ${node.max}px)`;
  return `clamp(${node.min}px, ${track}, ${node.max}px)`;
}

const weighted = (node: LayoutNode, parts: Parts, axis: 'row' | 'column') => WEIGHTED.test(trackOf(node, axis, parts, null)) && !(node.type === 'block' && parts[node.content.block]?.track);

/** Each shown child's side: before the first weighted sibling is 'start', after it 'end' (none weighted: by halves). */
export function sidesOf(children: readonly LayoutNode[], axis: 'row' | 'column', parts: Parts): (Side | null)[] {
  const first = children.findIndex((child) => weighted(child, parts, axis));
  return children.map((_, index) => {
    if (first < 0) return index < children.length / 2 ? 'start' : 'end';
    return index < first ? 'start' : index > first ? 'end' : null;
  });
}

const shownChildren = (node: Exclude<LayoutNode, BlockNode>) => node.children.filter((child) => !child.hidden);

function edgeOf(axis: SplitEdge['axis'], side: Side | null, index: number, count: number): SplitEdge | null {
  if (count < 2) return null;
  return { axis, side: index === 0 ? 'start' : index === count - 1 ? 'end' : side ?? 'start' };
}

/** Tracks on both sides share the freed space. Account for the share that moves the sash. */
function resizeScale(tracks: readonly string[], index: number, side: Side): number {
  const weight = (sum: number, track: string) => sum + Number(track.match(/([\d.]+)fr\b/)?.[1] ?? 0);
  const before = tracks.slice(0, index).reduce(weight, 0);
  const after = tracks.slice(index + 1).reduce(weight, 0);
  const facing = side === 'start' ? after : before;
  return facing ? (before + after) / facing : 1;
}

/** Where the shown block's inner edge faces, including in a row of weighted tracks or a column. */
export function placeOf(layout: Layout, block: BlockName, parts: Parts): SplitEdge | null {
  function find(node: LayoutNode, edge: SplitEdge | null): SplitEdge | null {
    if (node.hidden) return null;
    if (node.type === 'block') return node.content.block === block ? edge : null;
    if (node.type === 'stack') {
      const shown = stackShown(node);
      return shown ? find(shown, null) : null;
    }
    const children = shownChildren(node);
    const sides = sidesOf(children, node.type, parts);
    for (const [index, child] of children.entries()) {
      const found = find(child, edgeOf(node.type, sides[index]!, index, children.length));
      if (found) return found;
    }
    return null;
  }
  return find(layout, null);
}

/** Whether a child of a row or column takes a size from a sash: a row, column or stack always; a block unless its
 *  part draws its own edge (the panel) or sizes itself and the file gives it no size (the rail, the usage strip). */
export function splittable(node: LayoutNode, parts: Parts): boolean {
  if (node.type !== 'block') return true;
  const part = parts[node.content.block];
  if (part?.track || part?.sash) return false;
  return node.size !== undefined || blockSpec(node.content.block)?.size !== 'own';
}

function stackShown(node: Extract<LayoutNode, { type: 'stack' }>): LayoutNode | undefined {
  const shown = shownChildren(node);
  return shown.find((child) => child.id === node.active) ?? shown[0];
}

function Float({ float, parts }: { float: EdgeFloat; parts: Parts }) {
  const part = parts[float.content.block];
  if (!part) return null;
  const style = float.peek === undefined ? undefined : ({ '--ml-peek': `${float.peek}px` } as CSSProperties);
  return (
    <div className="ml-float" data-layout-float={float.id} data-edge={float.edge} data-align={float.align}
      data-peek={float.peek === undefined ? undefined : ''} style={style}>
      {part.render({ id: float.id, node: float, axis: 'float', side: null })}
    </div>
  );
}

function renderNode(node: LayoutNode, parts: Parts, axis: Axis, side: Side | null, layout: Layout): ReactNode {
  if (node.type === 'block') {
    const part = parts[node.content.block];
    return part ? <PartSlot key={node.id} part={part} slot={{ id: node.id, node, axis, side }} /> : null;
  }
  return <Container key={node.id} node={node} parts={parts} layout={layout} />;
}

function PartSlot({ part, slot }: { part: Part; slot: Slot }) {
  return <>{part.render(slot)}</>;
}

function Container({ node, parts, root, rootRef, layout }: { node: Exclude<LayoutNode, BlockNode>; parts: Parts; root?: RootProps; rootRef?: Ref<HTMLDivElement>; layout: Layout }) {
  const { arranger, arranging } = useContext(ArrangeContext);
  const floats = (node.floating ?? []).filter((f) => !f.hidden);
  let grid: CSSProperties;
  let children: ReactNode;
  const sashes: ReactNode[] = [];
  const frames: ReactNode[] = [];
  if (node.type === 'stack') {
    const shown = stackShown(node);
    const tabs = shownChildren(node).length > 1;
    grid = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: tabs ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)' };
    children = <>
      {tabs && <StackTabs node={node} active={shown?.id} />}
      {shown ? renderNode(shown, parts, 'stack', null, layout) : null}
    </>;
    if (arranging && shown?.type === 'block') {
      frames.push(<ArrangeBlock key={shown.id} layout={layout} node={shown} style={{ gridColumn: '1 / -1', gridRow: tabs ? '2 / span 1' : '1 / span 1' }} />);
    }
  } else {
    const shown = shownChildren(node);
    const sides = sidesOf(shown, node.type, parts);
    const tracks = shown.map((child, index) => trackOf(child, node.type, parts, sides[index]!));
    grid = node.type === 'row'
      ? { display: 'grid', gridTemplateColumns: tracks.join(' '), gridTemplateRows: 'minmax(0, 1fr)' }
      : { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: tracks.join(' ') };
    const axis = node.type;
    children = shown.map((child, index) => {
      const side = sides[index]!;
      const edge = edgeOf(axis, side, index, shown.length);
      // The grid cell anchors only the hit area. A panel-sized overlay changes the neighboring rail's paint.
      const track = `${index + 1} / span 1`;
      const cell = { gridColumn: axis === 'row' ? track : '1 / -1', gridRow: axis === 'column' ? track : '1 / -1' };
      if (edge && node.resizable !== false && child.type === 'block') {
        const renderSash = parts[child.content.block]?.sash;
        if (renderSash) {
          const sash = renderSash({ id: child.id, node: child, ...edge, scale: resizeScale(tracks, index, edge.side), style: cell });
          if (sash) sashes.push(<Fragment key={child.id}>{sash}</Fragment>);
        }
      }
      const next = shown[index + 1];
      if (arranger && next && node.resizable !== false && splittable(child, parts) && splittable(next, parts)) {
        sashes.push(<SplitSash key={`split ${child.id}`} axis={axis} index={index} first={child} second={next} style={cell} arranger={arranger} />);
      }
      if (arranging && child.type === 'block') frames.push(<ArrangeBlock key={child.id} layout={layout} node={child} style={cell} />);
      return renderNode(child, parts, axis, side, layout);
    });
  }
  const nested: CSSProperties = root ? {} : { minWidth: 0, minHeight: 0 };
  const positioned: CSSProperties = floats.length || sashes.length || frames.length ? { position: 'relative' } : {};
  return (
    <div {...root} ref={rootRef} data-layout-node={node.id} data-layout-axis={node.type}
      style={{ ...root?.style, ...grid, ...nested, ...positioned }}>
      {children}
      {sashes}
      {frames}
      {floats.map((float) => (isFree(float)
        ? <FreeFloatView key={float.id} float={float} parts={parts} />
        : <Float key={float.id} float={float} parts={parts} />))}
    </div>
  );
}

const NO_ARRANGER = { subscribe: () => () => {}, get: () => null };

/**
 * The window from a layout. `root` and `rootRef` go on the root node's element (Fire: the shell's own class, data and
 * ref). A root that is a block is drawn in a one-track column. `arrange` is where the person's changes go (the page's
 * layout store, by default): only while it draws this very layout, so a frame drawn from elsewhere keeps nothing.
 */
export function LayoutView({ layout, parts, root, rootRef, arrange }: {
  layout: Layout; parts: Parts; root?: RootProps; rootRef?: Ref<HTMLDivElement>; arrange?: Arranger | null;
}): ReactElement {
  const arranger = arrange === undefined ? pageArranger() : arrange;
  const source = arranger ?? NO_ARRANGER;
  const now = useSyncExternalStore(source.subscribe, source.get, source.get);
  const live = arranger && now && now.layout === layout ? arranger : null;
  const wireframe = !!live && !!now?.wireframe;
  const state: ArrangeState = { arranger: live, arranging: !!live && (!!now?.arranging || wireframe), wireframe };
  const drawn = useMemo(() => partsFor(parts, wireframe), [parts, wireframe]);
  const top: Exclude<LayoutNode, BlockNode> = layout.type === 'block'
    ? { id: `${layout.id}-frame`, type: 'column', children: [layout] }
    : layout;
  return (
    <ArrangeContext.Provider value={state}>
      <Container node={top} parts={drawn} root={root} rootRef={rootRef} layout={layout} />
      {state.arranging && <ArrangeBar layout={layout} wireframe={wireframe} />}
    </ArrangeContext.Provider>
  );
}
