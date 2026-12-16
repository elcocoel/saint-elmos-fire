// Lifted from: orca src/shared/new-workspace/work-item-link-query-bounds.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import { isClipboardTextByteLengthOverLimit } from '../clipboard/clipboard-text'

export const WORK_ITEM_LINK_QUERY_MAX_BYTES = 2 * 1024

export function isWorkItemLinkQueryTooLarge(
  query: string,
  maxBytes = WORK_ITEM_LINK_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}
