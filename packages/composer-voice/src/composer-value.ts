/**
 * The composer's text field is not a controlled React textarea. React 18 writes a controlled textarea's
 * defaultValue — its text node — after every keystroke, and that DOM change makes the browser re-check the
 * :has() rules above the field and restyle the whole window (about 8 ms a key in Chromium, half of WebKit's
 * input delay). The field holds what the user types; the drafts store holds the same text through onChange.
 * Every other change of the text (Send clearing it, a restored draft, dictation) is written here, so whoever
 * lays the composer out hears of it before paint.
 */
type Listener = () => void;
const listeners = new WeakMap<HTMLTextAreaElement, Set<Listener>>();

/**
 * Put `value` in the field when it holds something else; tell the field's listeners. True when it wrote.
 * `mount`: the field was just created, so the text goes in as its initial text, as React creates a controlled
 * field (the caret stays at the start); every later write moves the caret to the end, as React's did.
 */
export function writeComposerValue(field: HTMLTextAreaElement, value: string, { mount = false } = {}): boolean {
  if (field.value === value) return false;
  // At mount the same text is then set as the value too, as React does: React's own record of the field's value
  // (its change tracking) hears only `value`, and without it the next edit would not reach onChange.
  if (mount) field.defaultValue = value;
  field.value = value;
  for (const listener of [...(listeners.get(field) ?? [])]) listener();
  return true;
}

/** Hear every write {@link writeComposerValue} makes to this field (typing is the field's own input event). */
export function onComposerValueWritten(field: HTMLTextAreaElement, listener: Listener): () => void {
  let set = listeners.get(field);
  if (!set) listeners.set(field, (set = new Set()));
  set.add(listener);
  return () => { set.delete(listener); };
}
