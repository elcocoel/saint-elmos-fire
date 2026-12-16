// Fire host file: where a transcript's scroll goes once "Load earlier" lands older rows above
// (used by OrcaConversationTranscript.tsx; on its own so tests need none of the pane's imports).

/** Down by exactly what was added, so the row being read stays put; never up. */
export function keptScrollTop(mark: { height: number; top: number }, newHeight: number): number {
  return mark.top + Math.max(0, newHeight - mark.height);
}

/**
 * The turn the held window cuts through at its top: its first rows are held but its turn item is older. Orca's fold has
 * no bar for that turn yet, so its work shows; the page that brings the turn item would fold that work away, rows being
 * read included. The pane keeps that turn open across the load (the bar comes in opened; a click still folds it). Only
 * the top can be cut: any other turn without its turn item (a live one) still folds as Orca folds it.
 */
export function cutTurnIds(
  rows: readonly { id: string; turnId?: string | null }[],
  items: readonly { itemId: string; turnItemId?: string | null }[],
): string[] {
  const held = new Set(items.map((item) => item.itemId));
  const turnOf = new Map(items.map((item) => [item.itemId, item.turnItemId ?? null]));
  for (const row of rows) {
    const turnId = row.turnId ?? turnOf.get(row.id) ?? null;
    if (turnId) return held.has(turnId) ? [] : [turnId];
  }
  return [];
}
