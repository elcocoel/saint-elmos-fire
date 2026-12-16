/**
 * Resolve an artifact uri to a browser-fetchable URL.
 *
 * Babel hands back `artifact:<handle>` for media it couldn't inline; the
 * browser can't reach Babel's host/filesystem directly, so we route those
 * through the same-origin proxy at `/api/artifact`. http(s)/data uris (e.g. a
 * web image the agent fetched) are already usable and pass through untouched.
 *
 * Transport-layer concern (knows the Next proxy route) — kept out of the
 * use-case/domain layers so those stay Rosetta-portable.
 */
const ARTIFACT_SCHEME = 'artifact:';

export function resolveArtifactUrl(uri: string, endpoint: string): string {
  if (uri.startsWith(ARTIFACT_SCHEME)) {
    const handle = uri.slice(ARTIFACT_SCHEME.length);
    return `/api/artifact?endpoint=${encodeURIComponent(endpoint)}&handle=${encodeURIComponent(handle)}`;
  }
  return uri;
}
