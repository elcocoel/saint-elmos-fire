// fire host file: the light end of a dictated phrase, in the message box.
//
// While a phrase is spoken its last words may still change (the engine's `tentative`). The chat draws them in the
// tertiary tone (transcript/src/heard-rows.css); the message box is a text field, whose words have one colour. So while
// there is such an end, the same words are drawn over the field, its end lighter, and the field's own are clear: the
// caret, the selection, the keys and the scrolling stay the field's. With no such end nothing is drawn and the field is
// as it always was. The composer says where the end stands (useComposerController); anyone who draws the box themselves
// (the iPhone's own) reads it here: `tentativeOf`, `onTentative`.

/** Places in the field's text, in UTF-16 units. */
export type Tentative = Readonly<{ start: number; end: number }>;

const ends = new WeakMap<HTMLTextAreaElement, Tentative>();
const listeners = new WeakMap<HTMLTextAreaElement, Set<() => void>>();
const drawings = new WeakMap<HTMLTextAreaElement, Drawing>();

/** The end of the field's dictated words that may still change, or null. */
export const tentativeOf = (field: HTMLTextAreaElement): Tentative | null => ends.get(field) ?? null;

/** Hear every change of {@link tentativeOf}; the words themselves may be the same (the pause settled them as they were). */
export function onTentative(field: HTMLTextAreaElement, listener: () => void): () => void {
  let set = listeners.get(field);
  if (!set) listeners.set(field, (set = new Set()));
  set.add(listener);
  return () => { set.delete(listener); };
}

/** Draw the words from `at.start` to `at.end` lighter; null for none. */
export function drawTentative(field: HTMLTextAreaElement, at: Tentative | null): void {
  const was = ends.get(field) ?? null;
  if (!at && !was) return;
  if (at) ends.set(field, { start: at.start, end: at.end });
  else ends.delete(field);
  if (field.isConnected) {
    let drawing = drawings.get(field);
    if (at && !drawing) drawings.set(field, (drawing = new Drawing(field)));
    drawing?.draw(at);
  }
  if (was?.start === at?.start && was?.end === at?.end) return;
  for (const listener of [...(listeners.get(field) ?? [])]) listener();
}

/** What decides where each letter stands. */
const LETTERING = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-feature-settings', 'font-variant-ligatures',
  'font-kerning', 'letter-spacing', 'word-spacing', 'line-height', 'text-align', 'text-indent', 'text-transform', 'tab-size',
  'direction', 'white-space', 'overflow-wrap', 'word-break', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
];

class Drawing {
  private readonly sheet = document.createElement('div');
  private readonly before = document.createElement('span');
  private readonly light = document.createElement('span');
  private readonly after = document.createElement('span');
  private readonly size = new ResizeObserver(() => this.place());

  constructor(private readonly field: HTMLTextAreaElement) {
    this.sheet.className = 'fm-composer-tail';
    this.sheet.setAttribute('aria-hidden', 'true');
    this.light.className = 'fm-composer-tentative';
    this.sheet.append(this.before, this.light, this.after);
  }

  draw(at: Tentative | null): void {
    const { field, sheet } = this;
    if (!at) {
      this.size.disconnect();
      field.removeEventListener('scroll', this.follow);
      field.removeAttribute('data-tentative');
      sheet.hidden = true;
      return;
    }
    const text = field.value;
    this.before.textContent = text.slice(0, at.start);
    this.light.textContent = text.slice(at.start, at.end);
    this.after.textContent = `${text.slice(at.end)}​`; // a last empty line has a height, as the field's has
    if (field.hasAttribute('data-tentative') && sheet.isConnected) { this.follow(); return; }
    if (sheet.parentNode !== field.parentNode) field.after(sheet);
    sheet.hidden = false;
    field.setAttribute('data-tentative', '');
    field.addEventListener('scroll', this.follow, { passive: true });
    this.size.observe(field); // its first answer comes before this frame paints, and after the field has grown
    this.place();
  }

  private readonly follow = () => { this.sheet.scrollTop = this.field.scrollTop; };

  private place(): void {
    const { field, sheet } = this;
    const look = getComputedStyle(field);
    for (const name of LETTERING) sheet.style.setProperty(name, look.getPropertyValue(name));
    sheet.style.left = `${field.offsetLeft + field.clientLeft}px`;
    sheet.style.top = `${field.offsetTop + field.clientTop}px`;
    sheet.style.width = `${field.clientWidth}px`;
    sheet.style.height = `${field.clientHeight}px`;
    this.follow();
  }
}
