// Fire's own: an HTML file's first look, still: no script, no frame, nothing fetched (its own styles and the pictures it
// carries draw). A page that is only a script has nothing to show; null says so.
const POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
const HEAD = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>:where(html){color-scheme:light;background:Canvas}</style>`;

export function stillPage(html: string): string | null {
  const page = new DOMParser().parseFromString(html, 'text/html');
  for (const part of page.querySelectorAll('script, noscript, iframe, frame, object, embed, base, link, meta')) part.remove();
  if (!page.body?.textContent?.trim() && !page.body?.querySelector('img, svg')) return null;
  return `<!doctype html>${page.documentElement.outerHTML.replace(/<head[^>]*>/i, (head) => head + HEAD)}`;
}
