'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft } from '@phosphor-icons/react';
import { CloseButton } from '@elmo/ui/CloseButton';
import { Tooltip } from '@elmo/ui/Tooltip';
import { dismissLayerOpen } from '@elmo/ui/dismiss';
import { HomeSectionBody, type SectionHostProps } from './HomeSections';

const typing = (element: Element | null): element is HTMLElement => element instanceof HTMLElement
  && (element.isContentEditable || element.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"])'));

// The page and what is open in it, the latest last: Escape takes one step back at a time.
let steps: { back: () => void }[] = [];

/** Escape on a page, after every open menu, picker and dialog had it (they take it first, dismiss.ts): out of the field
 *  being typed in, else one step back. A field outside the page (a chat being renamed in the panel) keeps its own. */
export function usePageEscape(open: boolean, back: () => void): void {
  const run = useRef(back);
  run.current = back;
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const step = { back: () => run.current() };
    steps = [...steps, step];
    const onKey = (event: KeyboardEvent) => {
      if (steps.at(-1) !== step || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || dismissLayerOpen()
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      const active = document.activeElement;
      if (typing(active)) {
        if (!active.closest('.fm-section-page')) return;
        event.preventDefault();
        active.blur();
        return;
      }
      event.preventDefault();
      step.back();
    };
    window.addEventListener('keydown', onKey);
    return () => { steps = steps.filter(other => other !== step); window.removeEventListener('keydown', onKey); };
  }, [open]);
}

/** A section that opens as a page over the chats, as Orca's Tasks and Automations do: the side panel stays as it is,
 *  the chats stay as they were behind it, and Escape, its ×, the button that opened it and picking a chat all put it
 *  away. It wears Settings' own parts (.fm-settings-root), so every page reads as one language. */
export function HomeSectionPage(props: SectionHostProps) {
  const opener = useRef<Element | null>(null);
  const page = useRef<HTMLElement>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    const own = page.current;
    return () => {
      // the page had the focus: back to the button that opened it
      const active = document.activeElement;
      if ((active === document.body || own?.contains(active)) && opener.current instanceof HTMLElement
        && opener.current.isConnected) opener.current.focus({ preventScroll: true });
    };
  }, []);
  return <section ref={page} className="fm-section-page fm-settings-root" aria-label={`${props.home.name} · ${props.section.label}`}
    data-home={props.home.id} data-home-section-view={props.section.id}>
    <div className="fm-settings-page-content fm-section-page-body"><HomeSectionBody {...props} /></div>
  </section>;
}

/** A page's head: its title with a count, then its tools, its one main button and the ×. With `back`, it is the head
 *  of one of its items, and the arrow leads to the list. */
export function SectionPageHead({ title, mark, count, badges, back, onClose, children }: {
  title: ReactNode; mark?: ReactNode; count?: string; badges?: ReactNode; back?: { label: string; go: () => void };
  onClose?: () => void; children?: ReactNode;
}) {
  return <header className="fm-section-page-head">
    {back && <Tooltip label={back.label} side="bottom">
      <button type="button" className="fm-icon" aria-label={back.label} onClick={back.go}><ArrowLeft aria-hidden /></button>
    </Tooltip>}
    <div className="fm-section-page-title">
      <h1>{title}</h1>{mark && <code>{mark}</code>}{count && <span>{count}</span>}{badges}
    </div>
    <div className="fm-section-page-actions">{children}{onClose && <CloseButton onClose={onClose} />}</div>
  </header>;
}
