// Which components drew, by name, through React's devtools hook (as React DevTools and the perf suite count them).
// Call installRenderCounter() before React's renderer loads (import react-test-renderer after it, dynamically).
type Fiber = { tag: number; flags: number; type: unknown; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null };

const nameOf = (fiber: Fiber) => {
  const type = fiber.type as { displayName?: string; name?: string; render?: { name?: string }; type?: { name?: string } } | string | null;
  if (!type || typeof type === 'string') return null;
  return type.displayName || type.name || type.render?.name || type.type?.name || null;
};

export function installRenderCounter(): { take: () => Record<string, number> } {
  let drawn: Record<string, number> = {};
  (globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map(), supportsFiber: true, isDisabled: false,
    inject(renderer: unknown) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id; },
    onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      const stack: [Fiber, Fiber | null][] = [[root.current, root.current.alternate]];
      while (stack.length) {
        const [next, prev] = stack.pop()!;
        // function, class, forwardRef and simple memo components that ran (PerformedWork) or mounted; a memo with its own
        // compare (14) is counted once, by the component inside it
        if ([0, 1, 11, 15].includes(next.tag) && (!prev || (next.flags & 1))) {
          const name = nameOf(next);
          if (name) drawn[name] = (drawn[name] ?? 0) + 1;
        }
        if (prev && next.child === prev.child) continue;
        for (let child = next.child; child; child = child.sibling) stack.push([child, prev ? child.alternate : null]);
      }
    },
  };
  return { take: () => { const out = drawn; drawn = {}; return out; } };
}
