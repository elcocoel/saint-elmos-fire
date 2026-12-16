// fire: a recorded welcome, one clip per language, as
// packages/first-run/welcome-<lang>.<ext> (<lang>: the language's group in lower case, en, pt, br, es, sv…; a Brazilian
// clip falls back to pt). The build finds whichever exist (Vite's import.meta.glob) and the first pane plays the one
// for the language; where there is none it shows nothing. Drop recordings in and rebuild.

/** Clip URL by its file name's <lang>. */
export const WELCOME_CLIPS: Readonly<Record<string, string>> = (() => {
  let found: Record<string, string> = {};
  try {
    found = import.meta.glob('../welcome-*.*', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
  } catch {
    // Outside Vite (the unit tests) there is no glob: no clips.
  }
  const clips: Record<string, string> = {};
  for (const [file, url] of Object.entries(found)) {
    const lang = /welcome-([a-z-]+)\.[a-z0-9]+$/i.exec(file)?.[1]?.toLowerCase();
    if (lang && typeof url === 'string') clips[lang] = url;
  }
  return clips;
})();

/** The clip for a language (its group, then its code), or null. */
export function clipFor(language: { group: string; code: string } | undefined, clips: Readonly<Record<string, string>> = WELCOME_CLIPS): string | null {
  if (!language) return null;
  return clips[language.group.toLowerCase()] ?? clips[language.code.toLowerCase()] ?? null;
}
