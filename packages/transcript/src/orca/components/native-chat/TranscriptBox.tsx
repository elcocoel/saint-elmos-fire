import type { ReactNode } from 'react';

/** The queue's outer gutter, outside the card's border. Empty projections occupy no space. */
export function TranscriptBox({ children }: { children: ReactNode }) {
  return <div className="fm-transcript-box">{children}</div>;
}
