// Counts the components React really draws, by name, through its devtools hook. Import it before React: the renderer joins the hook when it loads.
type Fiber = { tag: number; type: unknown; flags: number; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null;
  memoizedProps: Record<string, unknown> | null };

export const drawn: { name: string; props: Record<string, unknown> | null }[] = [];

const nameOf = (fiber: Fiber): string | null => {
  const type = fiber.type as { displayName?: string; name?: string } | string | null;
  if (!type || typeof type === 'string') return null;
  return type.displayName || type.name || null;
};

const COMPONENTS = new Set([0, 1, 11, 14, 15]);
(globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  renderers: new Map(), supportsFiber: true, isDisabled: false,
  inject(renderer: unknown) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id; },
  onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {}, on() {}, off() {}, emit() {},
  sub() { return () => {}; },
  onCommitFiberRoot(_id: number, root: { current: Fiber }) {
    const stack: [Fiber, Fiber | null][] = [[root.current, root.current.alternate]];
    while (stack.length) {
      const [next, prev] = stack.pop()!;
      if (COMPONENTS.has(next.tag) && (!prev || (next.flags & 1))) {
        const name = nameOf(next);
        if (name) drawn.push({ name, props: next.memoizedProps });
      }
      if (prev && next.child === prev.child) continue;
      for (let child = next.child; child; child = child.sibling) stack.push([child, prev ? child.alternate : null]);
    }
  },
};

/** What was drawn since the last call, and forget it. */
export function take(name: string): Record<string, unknown>[] {
  const out = drawn.filter((entry) => entry.name === name).map((entry) => entry.props ?? {});
  drawn.length = 0;
  return out;
}
