// Files opened with Fire from outside it (Finder, Explorer, a Linux file manager: "Open with", a double click, a drop on
// Fire's icon). The app around the page keeps their paths and says `fire:files.opened`; the page takes them with
// `files.opened`, once. So nothing is lost when the file started Fire, and nothing opens twice.
import { useEffect, useRef } from 'react';
import { parseFileTab } from '@elmo/transcript/orca/store/split-model';

type OpeningShell = { capabilities: readonly string[]; send(message: { type: string }): Promise<unknown> };

/** The paths waiting in the app around the page, as the page writes paths: Windows' with forward slashes. */
export async function takeOpenedFiles(
  shell = typeof window === 'undefined' ? undefined : (window as { fireShell?: OpeningShell }).fireShell): Promise<string[]> {
  if (!shell?.capabilities.includes('files.opened')) return [];
  const reply = await shell.send({ type: 'files.opened' }).catch(() => null) as { paths?: unknown } | null;
  const paths = Array.isArray(reply?.paths) ? reply.paths.filter((path): path is string => typeof path === 'string' && path.length > 0) : [];
  return paths.map((path) => (/^(?:[A-Za-z]:\\|\\\\)/.test(path) ? path.replaceAll('\\', '/') : path));
}

/** The tab a file is already open in, whoever opened it. `folderOf`: the folder a tab owner's paths start from ('' when
 *  they are whole paths), null for an owner on another computer. */
export function openTabOf(path: string, tabs: readonly string[], folderOf: (owner: string) => string | null): string | undefined {
  const same = (text: string) => text.replaceAll('\\', '/').normalize('NFC');
  return tabs.find((tab) => {
    const file = parseFileTab(tab);
    const folder = file && folderOf(file.sessionId);
    return file && folder != null && same(folder ? `${folder.replace(/[\\/]$/, '')}/${file.path}` : file.path) === same(path);
  });
}

/** Opens what was opened with Fire, now and whenever the app says there is more; not while setup stands over the window. */
export function useOpenedFiles(setup: boolean, open: (path: string) => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (setup) return;
    const take = () => { void takeOpenedFiles().then((paths) => paths.forEach((path) => latest.current(path))); };
    take();
    window.addEventListener('fire:files.opened', take);
    return () => window.removeEventListener('fire:files.opened', take);
  }, [setup]);
}
