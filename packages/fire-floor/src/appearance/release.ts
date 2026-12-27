// Which Fire this is, as the download page numbers it. The release tooling writes the number into the page's own folder
// (tools/release/stage.sh, FIRE_RELEASE), so it is the running release's on every system, whatever app is around it.
export const changelog = 'https://github.com/elcocoel/fire-releases/releases';

/** The release this page came out in (0.2.109), or null: a build that was given none. */
export async function releaseNumber(signal?: AbortSignal): Promise<string | null> {
  try {
    const answer = await fetch('/release.json', { cache: 'no-store', signal });
    const { release } = answer.ok ? await answer.json() as { release?: unknown } : { release: null };
    return typeof release === 'string' && /^\d+\.\d+\.\d+$/.test(release) ? release : null;
  } catch { return null; }
}

/** Whether Fire's releases answer now. Without them nobody can say that this one is the newest. */
export async function releasesAnswer(signal?: AbortSignal): Promise<boolean> {
  try {
    const answer = await fetch('/api/update/reach', { cache: 'no-store', signal });
    return answer.ok && (await answer.json() as { reached?: boolean }).reached === true;
  } catch { return false; }
}
