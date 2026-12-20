import { useDismiss } from '@elmo/ui/dismiss';
import { SearchField } from '@elmo/ui/SearchField';
import { useFrameLatest } from '@elmo/ui/frame-latest';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { CheckCircle, Circle, CloudArrowDown, MinusCircle } from '@phosphor-icons/react';
import type { ChooserLanguage } from './chooser';
import { GREETINGS } from './greetings';

type Props = {
  languages: readonly ChooserLanguage[];
  selected: readonly string[];
  /** One plain line for a language: what adding it needs with the picks, or how it is spoken (Português (Portugal) on a
   *  Brazilian voice). Advice only: every language stays matching. */
  advice?: ReadonlyMap<string, string>;
  checking: boolean;
  onSelect: (ids: string[], selected: boolean) => void;
};

type SelectionBox = {
  left: number; top: number; width: number; height: number;
  ids: Set<string>; adding: boolean; labelOnRight: boolean;
};

type Drag = {
  pointer: number; startX: number; startY: number; adding: boolean;
  row?: { top: number; bottom: number };
  box?: SelectionBox; stop: () => void;
};

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// The chooser gives both Portuguese variants the English name “Portuguese” and code “pt”.
const regionalNames: Readonly<Record<string, string>> = { BR: 'Brazilian Portuguese pt-BR', PT: 'European Portuguese pt-PT' };

export function LanguagePicker({ languages, selected, advice, checking, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [paint, setPaint] = useState<SelectionBox | null>(null);
  const paintFrame = useFrameLatest<SelectionBox>(setPaint);
  const term = fold(query.trim());
  const matching = languages.filter((row) => fold([row.name, row.english, row.code, row.id, regionalNames[row.id]].join(' ')).includes(term));
  const all = matching.length > 0 && matching.every((row) => selected.includes(row.id));
  const bulkLabel = term ? (all ? 'Clear matches' : 'Select matches') : (all ? 'Clear all' : 'Select all');

  useEffect(() => () => { dragRef.current?.stop(); }, []);

  const cancel = () => {
    if (!dragRef.current) return;
    suppressClick.current = true;
    dragRef.current.stop();
    dragRef.current = null;
    paintFrame.cancel();
    setPaint(null);
  };

  // During a drag, Escape cancels the selection before it can dismiss the window.
  const [selecting, setSelecting] = useState(false);
  useDismiss(selecting, cancel, [gridRef], { outside: false });

  const start = (event: PointerEvent<HTMLElement>) => {
    suppressClick.current = false;
    const target = event.target as Element;
    const grid = gridRef.current;
    if (!grid || event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary ||
        target.closest('.fr-picker-tools') || dragRef.current) return;
    const button = target.closest<HTMLButtonElement>('button[data-language]');
    if (button?.disabled) return;

    // Stop the browser's text drag at its source, including when the press starts in a gap.
    event.preventDefault();
    const selection = grid.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
    const node = button ?? event.currentTarget;
    node.focus({ preventScroll: true });
    node.setPointerCapture(event.pointerId);
    const bounds = grid.getBoundingClientRect();
    const root = grid.ownerDocument.documentElement;
    setSelecting(true);
    root.setAttribute('data-fr-selecting', '');
    const listeners = new AbortController();
    const pointer = event.pointerId;
    const chip = button?.getBoundingClientRect();
    dragRef.current = {
      pointer, startX: event.clientX - bounds.left, startY: event.clientY - bounds.top,
      row: chip && { top: chip.top - bounds.top, bottom: chip.bottom - bounds.top },
      adding: !button?.dataset.language || !selected.includes(button.dataset.language),
      stop: () => {
        listeners.abort();
        setSelecting(false);
        root.removeAttribute('data-fr-selecting');
        if (node.hasPointerCapture(pointer)) node.releasePointerCapture(pointer);
      },
    };
    window.addEventListener('blur', cancel, { signal: listeners.signal });
  };

  const move = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const grid = gridRef.current;
    if (!drag || !grid || drag.pointer !== event.pointerId) return;
    const bounds = grid.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    if (!drag.box && Math.hypot(x - drag.startX, y - drag.startY) < 3) return;
    const clampX = (v: number) => Math.max(0, Math.min(bounds.width, v));
    const clampY = (v: number) => Math.max(0, Math.min(bounds.height, v));
    const left = clampX(Math.min(x, drag.startX));
    const right = clampX(Math.max(x, drag.startX));
    // Across a single row the box surrounds the chips, even with a perfectly horizontal mouse.
    const row = drag.row && y >= drag.row.top && y <= drag.row.bottom ? drag.row : undefined;
    const top = row?.top ?? clampY(Math.min(y, drag.startY));
    const bottom = row?.bottom ?? clampY(Math.max(y, drag.startY));
    const ids = new Set<string>();
    for (const button of grid.querySelectorAll<HTMLButtonElement>('button[data-language]:enabled')) {
      const rect = button.getBoundingClientRect();
      if (rect.left <= bounds.left + right && rect.right >= bounds.left + left &&
          rect.top <= bounds.top + bottom && rect.bottom >= bounds.top + top) {
        const id = button.dataset.language!;
        if (selected.includes(id) !== drag.adding) ids.add(id);
      }
    }
    drag.box = { left, top, width: Math.max(2, right - left), height: Math.max(2, bottom - top),
      ids, adding: drag.adding, labelOnRight: left > bounds.width / 2 };
    paintFrame.push(drag.box);
  };

  const finish = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    move(event);
    dragRef.current = null;
    drag.stop();
    paintFrame.cancel();
    setPaint(null);
    if (drag.box) {
      suppressClick.current = true;
      if (drag.box.ids.size) onSelect([...drag.box.ids], drag.adding);
    }
  };

  const count = selected.length + (paint ? paint.ids.size * (paint.adding ? 1 : -1) : 0);
  return <section className="fr-area fr-language-area" aria-label="Your languages" tabIndex={-1}
    onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel}
    onClickCapture={(event) => {
      if (suppressClick.current && event.detail > 0) {
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }
    }}>
    <div className="fr-picker-head fm-section-band">
      <h3 className="fm-section-label fr-area-label">Your languages</h3>
      <div className="fr-picker-tools">
        <SearchField ref={search} label="Find a language" value={query} change={setQuery} />
        <button type="button" className="fm-overlay-control fm-overlay-control--row fr-bulk" data-width-label={term ? 'Select matches' : 'Select all'}
          disabled={!matching.length} onClick={() => onSelect(matching.map((row) => row.id), !all)}>
          <span>{bulkLabel}</span>
        </button>
      </div>
    </div>
    <div className="fr-language-tiles" ref={gridRef} role="group" aria-label="Languages" aria-busy={checking}>
      {matching.map((row) => {
        const picked = paint?.ids.has(row.id) ? paint.adding : selected.includes(row.id);
        const note = advice?.get(row.id);
        const preview = paint?.ids.has(row.id) ? (paint.adding ? 'add' : 'remove') : undefined;
        const localStatus = row.localSpeech == null ? '' : row.localSpeech ? ' · Voice support installed' : ' · Voice setup needed';
        const Mark = preview === 'remove' ? MinusCircle : picked ? CheckCircle : Circle;
        return <button key={row.id} type="button" className="fm-chip-toggle" data-language={row.id} data-preview={preview}
          data-want={picked ? row.want ?? 'need' : 'none'} aria-pressed={picked}
          // The tip is drawn by the page under its chip (first-run.css), never the system's title tooltip: in the app's
          // web view that one could stay on screen far from its chip, over the page's title.
          data-tip={`${GREETINGS[row.id] ?? row.name} · ${row.english}${note ? ` · ${note}` : ''}${row.mac ? ' · System language' : ''}${localStatus}`}
          aria-label={`${row.name}${note ? `, ${note}` : ''}${row.mac ? ', system language on this machine' : ''}${localStatus}`}
          onClick={() => onSelect([row.id], !selected.includes(row.id))}>
          <Mark weight={picked ? 'fill' : 'regular'} aria-hidden="true" /><span dir="auto">{row.name}</span>{row.localSpeech === false && <CloudArrowDown aria-hidden="true" />}
        </button>;
      })}
      {paint && <span className="fr-selection-box" aria-hidden="true"
        style={{ left: paint.left, top: paint.top, width: paint.width, height: paint.height }}>
        <span className="fr-selection-label" data-right={paint.labelOnRight || undefined}>{paint.adding ? 'Add' : 'Remove'} {paint.ids.size}</span>
      </span>}
    </div>
    <p className="fr-language-prompt" role="status"><span className="fr-pick-count">{`${count} selected`}</span>{paint
      ? `Release to ${paint.adding ? 'add' : 'remove'} ${paint.ids.size}. Esc cancels.`
      : !matching.length ? 'No matches'
      : checking ? 'Checking which languages fit…'
      : ''}{languages.some((row) => row.localSpeech === false) && <span className="fr-local-key"><CloudArrowDown aria-hidden="true" /> Voice setup needed</span>}</p>
  </section>;
}
