// fire: a choice as a card: its mark, its name, a figure beside it, and what there is to say about it. Setup's Voice part
// draws Light and Better with it, and so does Voice settings' Quality (@elmo/composer-voice/AlphaVoice).
// With nothing to press in it, the whole card is one button. A choice that has a button of its own (Download, Cancel)
// is two columns, the words and the button, each in the middle of the card's height; no button may stand in a button, so
// there the choice is a button laid under them, as wide as the card.
'use client';

import type { ReactNode } from 'react';
import { Check } from '@phosphor-icons/react';

export function ChoiceCard({ label, figure, detail, comment, chosen, disabled, blocked, onPick, action, data }: {
  label: string; /** Beside the name (a voice's memory). */ figure?: string;
  /** What there is to say about it. */ detail?: ReactNode;
  /** What is happening to it now (its download, why that failed), in the place of `detail`. */ comment?: ReactNode;
  chosen: boolean; disabled?: boolean; onPick: () => void;
  /** Greyed as a disabled card is, and not to be picked; its own button still works. */ blocked?: boolean;
  /** The choice's own button, or null where it has none now. Left out, the whole card is the choice. */ action?: ReactNode;
  /** Its element's own data attributes. */ data?: Readonly<Record<`data-${string}`, string>>;
}) {
  const said = comment ?? detail;
  const face = <>
    <span className="fr-check" aria-hidden="true"><span className="fr-check-mark"><Check weight="bold" /></span></span>
    <span className="fr-option-copy">
      <span className="fr-option-name"><strong>{label}</strong>{figure && <span className="fr-option-ram">{figure}</span>}</span>
      {said != null && <span data-comment={comment != null || undefined}>{said}</span>}
    </span>
  </>;
  if (action === undefined) return <button type="button" role="radio" aria-checked={chosen} {...data}
    className="fm-overlay-item fr-tile" disabled={disabled} onClick={onPick}>{face}</button>;
  return <div className="fm-overlay-item fr-tile fr-tile--holds" {...data} data-chosen={chosen || undefined} data-blocked={blocked || undefined}>
    <button type="button" role="radio" aria-checked={chosen} aria-label={[label, figure].filter(Boolean).join(', ')}
      className="fr-tile-pick" disabled={disabled || blocked} onClick={onPick} />
    {face}{action}
  </div>;
}
