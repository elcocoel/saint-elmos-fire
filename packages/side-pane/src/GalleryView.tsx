'use client';

import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, CaretLeft, CaretRight } from '@phosphor-icons/react';
import { arrangeGallery, galleryImage, type GalleryDescription } from './gallery';
import { readField, rowKey, type ListEntity } from './list-with-details';

export function GalleryImage({ value, eager }: { value: unknown; eager?: boolean }) {
  const src = galleryImage(value);
  const [failed, fail] = useState<string>();
  if (!src || src === failed) return null;
  return <span className="fm-gallery-image" aria-hidden>
    <img src={src} alt="" loading={eager ? 'eager' : 'lazy'} referrerPolicy="no-referrer" onError={() => fail(src)} />
  </span>;
}

export function GalleryView({ rows, layout, narrowed, filter, status, notice, busy, selected, select, detail, renderCard, shelf, onShelf, pagination }: {
  rows: readonly ListEntity[];
  layout: GalleryDescription['gallery'];
  narrowed: boolean;
  filter?: string;
  status?: string;
  notice?: string;
  busy: boolean;
  shelf: string;
  onShelf: (label: string) => void;
  pagination?: { page: number; hasMore: boolean; onPage: (page: number) => void };
  selected?: string | null;
  select: (key: string | null) => void;
  detail?: ReactNode;
  renderCard: (row: ListEntity, open: (trigger: HTMLButtonElement) => void, hero?: boolean) => ReactNode;
}) {
  const id = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLButtonElement>();
  const scrollTop = useRef(0);
  const back = useRef<HTMLButtonElement>(null);
  const [slide, setSlide] = useState(0);
  const [pages, setPages] = useState(1);
  const { featured, shelves } = arrangeGallery(rows, narrowed && layout.remote ? { ...layout, shelves: undefined } : layout, narrowed);
  const visibleShelves = shelf && !layout.remote ? shelves.filter(item => item.label === shelf) : shelves;
  const slideIndex = Math.min(slide, featured.length - 1);
  const showingDetail = Boolean(selected && detail);

  useLayoutEffect(() => {
    if (showingDetail) back.current?.focus();
    else if (returnTo.current?.isConnected) {
      scroll.current?.scrollTo(0, scrollTop.current);
      returnTo.current.focus({ preventScroll: true });
      returnTo.current = undefined;
    }
  }, [showingDetail]);

  const card = (row: ListEntity, hero?: boolean) => renderCard(row, trigger => {
    returnTo.current = trigger;
    scrollTop.current = scroll.current?.scrollTop ?? 0;
    select(rowKey(row));
  }, hero);

  function showShelf(label: string) {
    onShelf(label);
    setPages(1);
    scroll.current?.scrollTo(0, 0);
    scroll.current?.focus({ preventScroll: true });
  }

  return <div className="fm-gallery" style={layout.columns ? { '--gallery-columns': layout.columns } as CSSProperties : undefined}>
    <div className="fm-gallery-scroll" ref={scroll} tabIndex={-1} hidden={showingDetail} aria-busy={busy}>
      {layout.introduction && <p className="fm-world-note">{layout.introduction}</p>}
      {status && <p className="fm-world-note" role="status">{status}</p>}
      {!showingDetail && notice && <p className="fm-world-note" role="alert">{notice}</p>}
      {shelf && <button type="button" className="fm-gallery-link" onClick={() => showShelf('')}>
        <ArrowLeft aria-hidden /> Browse all
      </button>}
      {layout.featured && !shelf && slideIndex >= 0 && <section className="fm-gallery-featured" aria-labelledby={id}>
        <header><h2 id={id}>{layout.featured.label.replace('{filter}', filter ?? '')}</h2>
          {featured.length > 1 && <div className="fm-gallery-carousel">
            <button type="button" aria-label="Previous featured card" onClick={() => setSlide((slideIndex - 1 + featured.length) % featured.length)}>
              <CaretLeft aria-hidden />
            </button>
            <span aria-live="polite">{slideIndex + 1} / {featured.length}</span>
            <button type="button" aria-label="Next featured card" onClick={() => setSlide((slideIndex + 1) % featured.length)}>
              <CaretRight aria-hidden />
            </button>
          </div>}
        </header>
        <div className="fm-gallery-hero">
          {card(featured[slideIndex], true)}
          <GalleryImage eager value={readField(featured[slideIndex].entity, layout.featured.artwork)} />
        </div>
      </section>}
      {visibleShelves.map(({ label, rows }) => {
        const limit = !shelf && label && layout.shelves?.limit;
        const pageSize = layout.pageSize;
        const visible = limit || (!pagination && pageSize ? pageSize * pages : rows.length);
        return <section className="fm-gallery-shelf" key={label} aria-label={label || undefined}>
          {label && <header><h2>{label}</h2>
            {limit && rows.length > limit && layout.shelves?.seeAll && <button type="button" className="fm-gallery-link"
              aria-label={layout.shelves.seeAll + ' ' + label} onClick={() => showShelf(label)}>
              {layout.shelves.seeAll}<ArrowRight aria-hidden />
            </button>}
          </header>}
          <div className="fm-gallery-grid">{rows.slice(0, visible).map(row => card(row))}</div>
          {!limit && rows.length > visible && <button type="button" className="fm-gallery-link fm-gallery-more"
            onClick={() => setPages(value => value + 1)}>Show more</button>}
        </section>;
      })}
      {pagination && (pagination.page > 0 || pagination.hasMore) && <nav className="fm-gallery-pagination" aria-label="Gallery pages">
        {pagination.page > 0 && <button type="button" className="fm-gallery-link" onClick={() => {
          pagination.onPage(pagination.page - 1);
          scroll.current?.scrollTo(0, 0);
          scroll.current?.focus({ preventScroll: true });
        }}><ArrowLeft aria-hidden /> Previous page</button>}
        {pagination.hasMore && <button type="button" className="fm-gallery-link" onClick={() => {
          pagination.onPage(pagination.page + 1);
          scroll.current?.scrollTo(0, 0);
          scroll.current?.focus({ preventScroll: true });
        }}>Next page <ArrowRight aria-hidden /></button>}
      </nav>}
    </div>
    {showingDetail && <div className="fm-gallery-detail" onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.stopPropagation();
      select(null);
    }}>
      <button type="button" className="fm-gallery-link" ref={back} onClick={() => select(null)}>
        <ArrowLeft aria-hidden /> Back to gallery
      </button>
      {notice && <p className="fm-world-note" role="alert">{notice}</p>}
      {detail}
    </div>}
  </div>;
}
