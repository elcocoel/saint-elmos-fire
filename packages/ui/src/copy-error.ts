// fire host file: Copy on what went wrong (NoticeBox), wherever it stands: the words on the clipboard, and what is said of it.

export async function copyError(words: string, notify: ((text: string) => void) | undefined): Promise<void> {
  try {
    await navigator.clipboard.writeText(words);
    notify?.('Error copied');
  } catch {
    notify?.('Couldn’t copy');
  }
}
