/**
 * Returns the element index that must receive focus to keep Tab navigation
 * inside a dialog. `null` means the browser can continue its normal order.
 */
export function dialogFocusTarget(
  currentIndex: number,
  count: number,
  backwards: boolean,
): number | null {
  if (count <= 0) return null;
  if (currentIndex < 0) return backwards ? count - 1 : 0;
  if (backwards && currentIndex === 0) return count - 1;
  if (!backwards && currentIndex === count - 1) return 0;
  return null;
}
