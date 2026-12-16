// The composer field's scroll thumb where the system's own bars stand in the page and take room (Windows, Linux:
// html[data-scrollbars="classic"], packages/ui/src/client-platform.ts). The Mac's way: the field's own bar is hidden
// (field-thumb.css, loaded with composer-fit.css by ChatFloor.tsx), so the text keeps its width and no bar flashes as
// the field grows; a thin thumb floats over the field's right edge while the draft is taller than the field and a mouse
// is near that edge (scroll-thumb-reach) or on the thumb, or right after a wheel scroll in the field, and fades
// scroll-thumb-linger after. A mouse can drag it. Touch scrolls the field as it always did. On the Mac and the phone it
// is never attached (ComposerFit.tsx).
import { frameLatest } from '@elmo/ui/frame-latest';
import { markScrollbars } from '@elmo/ui/client-platform';

const px = (style: CSSStyleDeclaration, name: string) => parseFloat(style.getPropertyValue(name)) || 0;
/** A duration token in milliseconds, in either unit: the build writes 900ms as .9s. */
export const ms = (value: string): number => {
  const text = value.trim(), n = parseFloat(text);
  if (!Number.isFinite(n)) return 0;
  return !text.endsWith('ms') && text.endsWith('s') ? n * 1000 : n;
};

/** The thumb's length and offset along a track as tall as the field: its share of the draft that shows, and as far
 *  down as the draft is scrolled. Null when everything shows. */
export function thumbSpan({ scrollTop, scrollHeight, clientHeight }: { scrollTop: number; scrollHeight: number; clientHeight: number },
  min: number): { length: number; offset: number } | null {
  const hidden = scrollHeight - clientHeight;
  if (hidden <= 1 || clientHeight <= 0) return null;
  const length = Math.min(clientHeight, Math.max(min, clientHeight * clientHeight / scrollHeight));
  return { length, offset: Math.min(1, Math.max(0, scrollTop / hidden)) * (clientHeight - length) };
}

/** Attaches the thumb to `field` (inside `form`, where the pointer counts) where the page is marked classic. Returns
 *  the cleanup, or null where nothing is attached. */
export function fieldThumb(field: HTMLTextAreaElement, form: HTMLElement): (() => void) | null {
  if (!markScrollbars()) return null;
  const thumb = document.createElement('div');
  thumb.className = 'fm-field-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  document.body.append(thumb);
  const tokens = getComputedStyle(thumb);
  const reach = px(tokens, '--scroll-thumb-reach');
  const linger = ms(tokens.getPropertyValue('--scroll-thumb-linger'));
  const min = px(tokens, '--scroll-thumb-min');
  let near = false, timer = 0, drag: { y: number; top: number } | null = null;

  const place = (): boolean => {
    const span = thumbSpan(field, min);
    if (!span) return false;
    const box = field.getBoundingClientRect();
    thumb.style.left = `${box.right}px`;
    thumb.style.top = `${box.top + span.offset}px`;
    thumb.style.height = `${span.length}px`;
    return true;
  };
  const hide = () => { if (!near && !drag) thumb.removeAttribute('data-on'); };
  // Shown now; with `lasting`, it stays while the pointer is near or the thumb is held, else it goes after the linger.
  const show = (lasting: boolean) => {
    window.clearTimeout(timer);
    if (!place()) { thumb.removeAttribute('data-on'); return; }
    thumb.setAttribute('data-on', '');
    if (!lasting) timer = window.setTimeout(hide, linger);
  };
  const nearFrame = frameLatest<{ x: number; y: number; over: boolean }>(({ x, y, over }) => {
    const box = field.getBoundingClientRect();
    const now = over && y >= box.top && y <= box.bottom && x >= box.right - reach;
    if (now === near) return;
    near = now;
    show(near);
  });
  const onMove = (e: PointerEvent) => {
    if (drag || e.pointerType === 'touch') return;
    nearFrame.push({ x: e.clientX, y: e.clientY, over: true });
  };
  const onLeave = (e: PointerEvent) => {
    if (e.relatedTarget === thumb) return;
    nearFrame.push({ x: e.clientX, y: e.clientY, over: false });
  };
  const onWheel = () => { requestAnimationFrame(() => show(near)); };
  const placeFrame = frameLatest<null>(() => { if (thumb.hasAttribute('data-on')) place(); });
  const onScroll = () => { placeFrame.push(null); };
  const onInput = () => { if (thumb.hasAttribute('data-on')) placeFrame.push(null); };
  const dragFrame = frameLatest<number>((y) => {
    if (!drag) return;
    const span = thumbSpan(field, min);
    if (!span) return;
    field.scrollTop = drag.top + (y - drag.y) * (field.scrollHeight - field.clientHeight) / Math.max(1, field.clientHeight - span.length);
    place();
  });
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    drag = { y: e.clientY, top: field.scrollTop };
    thumb.setPointerCapture(e.pointerId);
    thumb.setAttribute('data-held', '');
    e.preventDefault();
  };
  const onDrag = (e: PointerEvent) => { if (drag) dragFrame.push(e.clientY); };
  const onUp = () => {
    if (!drag) return;
    dragFrame.flush();
    drag = null;
    thumb.removeAttribute('data-held');
    show(near);
  };
  const onThumbLeave = (e: PointerEvent) => { if (!drag && !form.contains(e.relatedTarget as Node | null)) onLeave(e); };

  form.addEventListener('pointermove', onMove, { passive: true });
  form.addEventListener('pointerleave', onLeave);
  field.addEventListener('wheel', onWheel, { passive: true });
  field.addEventListener('scroll', onScroll, { passive: true });
  field.addEventListener('input', onInput);
  thumb.addEventListener('pointerdown', onDown);
  thumb.addEventListener('pointermove', onDrag);
  thumb.addEventListener('pointerup', onUp);
  thumb.addEventListener('pointercancel', onUp);
  thumb.addEventListener('pointerleave', onThumbLeave);
  return () => {
    window.clearTimeout(timer);
    nearFrame.cancel(); placeFrame.cancel(); dragFrame.cancel();
    form.removeEventListener('pointermove', onMove);
    form.removeEventListener('pointerleave', onLeave);
    field.removeEventListener('wheel', onWheel);
    field.removeEventListener('scroll', onScroll);
    field.removeEventListener('input', onInput);
    thumb.remove();
  };
}
