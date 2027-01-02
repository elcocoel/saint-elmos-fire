/** Paste, from a menu of Fire's own. The shell pastes into the field that has the keyboard, as its Edit menu does, so the
 *  page never reads the clipboard; an older shell or a browser is asked for the words instead. Call it from the press itself. */
export async function paste(field: HTMLElement, put: (words: string) => void): Promise<void> {
  field.focus({ preventScroll: true });
  const shell = window.fireShell;
  if (shell?.capabilities.includes('paste')) await shell.send({ type: 'paste' });
  else put(await navigator.clipboard.readText());
}
