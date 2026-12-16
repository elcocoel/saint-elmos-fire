import type { ReactNode } from 'react';
import { CaretDown } from '@phosphor-icons/react';

/** The disclosure control used by Setup. */
export function DisclosureSummary({ children }: { children: ReactNode }) {
  return <summary className="fm-disclosure-summary fm-overlay-control fm-overlay-control--row">
    {children}<CaretDown aria-hidden="true" />
  </summary>;
}
