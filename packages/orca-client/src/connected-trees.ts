// Every connected app's tree. With the engine's shared projection (companion-projection.ts) these are its trees, kept
// current by the engine; an engine without it is read from the endpoints the side panel used to read (GET /api/tree
// for Orca, GET /api/homes/<id>/tree for the others), every TREE_POLL_MS while the tab is visible and once when it
// comes back. Read only while a view that shows them is open.
'use client';

import { useCallback, useState } from 'react';
import { useCompanionValue } from './companion-projection';
import { connectedHomes, ORCA_HOME, useHomes } from './homes';
import { fetchTree, type OrcaTree } from './orca-tree';
import { TREE_POLL_MS, useVisiblePoll } from './useOrcaTree';

export type ConnectedTrees = Readonly<Record<string, OrcaTree>>;

/** Each connected app's tree by its id; undefined until the first read answers. An app that doesn't answer is left
 *  out of that read. */
export function useConnectedTrees(): ConnectedTrees | undefined {
  const projected = useCompanionValue((snapshot) => snapshot?.trees);
  const polled = projected === undefined;
  const { homes } = useHomes(polled);
  const ids = connectedHomes(homes).map(home => home.id).join('\n');
  const [trees, setTrees] = useState<ConnectedTrees>();
  const read = useCallback(async () => {
    const wanted = ids ? ids.split('\n') : [];
    const read = await Promise.all(wanted.map(id => fetchTree(fetch, id === ORCA_HOME ? undefined : id)
      .then(tree => [id, tree] as const, () => null)));
    setTrees(Object.fromEntries(read.filter((row): row is readonly [string, OrcaTree] => row !== null)));
  }, [ids]);
  useVisiblePoll(read, TREE_POLL_MS, ids, polled);
  return projected ?? trees;
}
