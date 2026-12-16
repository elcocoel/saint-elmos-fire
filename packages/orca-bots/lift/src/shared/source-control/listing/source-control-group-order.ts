// Lifted from: orca src/shared/source-control/listing/source-control-group-order.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { SourceControlGroupOrder } from '../../ui-chrome/ui-chrome-types'

export const DEFAULT_SOURCE_CONTROL_GROUP_ORDER = 'changes-first' satisfies SourceControlGroupOrder

export function normalizeSourceControlGroupOrder(
  value: unknown
): Exclude<SourceControlGroupOrder, 'untracked-first'> {
  return value === 'changes-first' || value === 'staged-first'
    ? value
    : DEFAULT_SOURCE_CONTROL_GROUP_ORDER
}
