// The offline subset of Orca v1.4.316's native-chat-visual-shell.ts (MIT, Lovecast Inc.).
// CSP precedes every byte of the page. Only pages without local images can run author scripts.
// The sandbox has no origin, network sources, nested frames, forms, popups or access to the door's DOM.
const policy = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'",
  "style-src 'unsafe-inline'", 'img-src data: blob:', 'font-src data: blob:',
].join('; ');

const tokens = {
  background: 'background', foreground: 'text-primary', card: 'surface-card', 'card-foreground': 'text-primary',
  muted: 'surface-muted', 'muted-foreground': 'text-secondary', border: 'border',
  primary: 'accent', 'primary-foreground': 'accent-foreground', accent: 'accent-subtle', 'accent-foreground': 'text-primary',
  destructive: 'status-error', 'font-sans': 'font-sans', 'font-mono': 'font-mono', 'font-size': 'font-size-base',
  'chart-1': 'accent-text', 'chart-2': 'status-success', 'chart-3': 'status-warning',
  'chart-4': 'status-error', 'chart-5': 'text-secondary',
};

/** The addresses an app's page said it needs, checked by the engine (saint_elmo_kit/pages.py `reaches`). */
export type PageReaches = Readonly<{ connectDomains?: readonly string[]; resourceDomains?: readonly string[]; baseUriDomains?: readonly string[] }>;

/** Only what the page declared, and no frames in it (Orca v1.4.328, native-chat-mcp-app-document.ts). */
export function appPagePolicy(csp: PageReaches = {}): string {
  const from = (base: string, domains: readonly string[] = []) => [base, ...domains].join(' ');
  const { resourceDomains: resources, connectDomains: connect, baseUriDomains: bases } = csp;
  return [
    "default-src 'none'", from("script-src 'unsafe-inline'", resources), from("style-src 'unsafe-inline'", resources),
    from('img-src data: blob:', resources), from('font-src data:', resources), from('media-src data: blob:', resources),
    connect?.length ? from('connect-src', connect) : "connect-src 'none'", "frame-src 'none'", "object-src 'none'",
    bases?.length ? from('base-uri', bases) : "base-uri 'none'", "form-action 'none'",
  ].join('; ').replace(/[&"<>]/g, '');
}

function themeValues(root: HTMLElement): Record<string, string> {
  const styles = getComputedStyle(root);
  return Object.fromEntries(Object.entries(tokens).map(([name, token]) =>
    [name, styles.getPropertyValue('--' + token).replace(/[{}<>;\\]/g, '').trim()]));
}

export function visualTheme(root: HTMLElement, systemDark: boolean) {
  const mode = root.dataset.constellationMode;
  const scheme: 'dark' | 'light' = mode === 'dark' || (mode !== 'light' && systemDark) ? 'dark' : 'light';
  const values = themeValues(root);
  const css = Object.entries(values).map(([name, value]) => value ? '--' + name + ':' + value : '').join(';');
  return { scheme, css: `:root{color-scheme:${scheme};${css}}`, values };
}

export const MIN_HEIGHT = 80;
export const MAX_HEIGHT = 4000;

const appBridge = `
  try { void document.cookie; } catch {
    Object.defineProperty(document, 'cookie', {configurable: true, get: () => '', set() {}});
  }
  const host = parent, check = new Event('fire-page-check'), dispatch = document.dispatchEvent.bind(document);
  const tell = window.dispatchEvent.bind(window), close = port1.close.bind(port1);
  let here = false, live = true;
  document.addEventListener(check.type, e => { if (e === check) here = true; }, true);
  window.addEventListener('pagehide', e => { if (e.isTrusted) { live = false; close(); } }, true);
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, e => {
    if (live && e.isTrusted && !e.repeat) send({pressed: true});
  }, true);
  port1.onmessage = ({data}) => {
    here = false;
    dispatch(check);
    if (!live || !here) { live = false; close(); return; }
    if ('alive' in data) send({alive: data.alive});
    if (data.scheme) root.style.colorScheme = data.scheme;
    if (data.message) tell(new MessageEvent('message', {data: data.message, origin: data.origin, source: host}));
  };`;

// The bootstrap transfers one port before the page runs. Only trusted anchor clicks use it.
// Neither arbitrary window messages nor links in the page can command the host.
// An app's page (`app`) keeps its own look: it gets the scheme and hears the theme's colours by the standard's own way
// (app-page-host.ts). What it posts is acted on only while the document that got the port says it is still the one there.
export function visualDocument(html: string, theme: Pick<ReturnType<typeof visualTheme>, 'scheme' | 'css'>, isolated = false, app?: PageReaches): string {
  const nonce = isolated ? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))) : '';
  const scripts = nonce ? `'nonce-${nonce}'` : "'unsafe-inline'";
  const head = app ? `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${appPagePolicy(app)}">
<meta name="color-scheme" content="${theme.scheme}">` : `<!doctype html><html class="${theme.scheme}"><head><meta charset="utf-8">
<base href="about:srcdoc"><meta http-equiv="Content-Security-Policy" content="${policy}; script-src ${scripts}">
<style id="theme">${theme.css}</style>
<style>
html{background:var(--background);color:var(--foreground);font:var(--font-size)/1.5 var(--font-sans)}
body{margin:0}code,pre,kbd,samp{font-family:var(--font-mono)}
</style>`;
  return `${head}
<script${nonce ? ` nonce="${nonce}"` : ''}>
(() => {
  const {port1, port2} = new MessageChannel();
  const send = port1.postMessage.bind(port1);
  parent.postMessage('fire-chat-visual', '*', [port2]);
  const root = document.documentElement;
  const theme = document.getElementById('theme');
  port1.onmessage = ({data}) => {
    theme.textContent = data.css;
    root.classList.remove('light', 'dark');
    root.classList.add(data.scheme);
  };${app ? appBridge : ''}
  window.navigation?.addEventListener('navigate', e => {
    if (!e.hashChange && e.cancelable) e.preventDefault();
  });
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
    Object.defineProperty(window, name, {value: undefined, configurable: false});
  }
  document.addEventListener('click', e => {
    const link = e.target.closest?.('a[href]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (href.startsWith('#')) return;
    e.preventDefault();
    if (e.isTrusted) send({href});
  }, true);
  // A press on a picture of the page (not one that is a link or a button) shows it large in the chat.
  document.addEventListener('click', e => {
    const img = e.target.closest?.('img');
    if (!e.isTrusted || e.defaultPrevented || !img || img.closest('a[href],button')) return;
    send({image: img.currentSrc || img.src, title: img.alt});
  });
  let frame = 0, last = 0;
  function measure() {
    const height = Math.ceil(Math.max(root.getBoundingClientRect().height,
      root.scrollHeight > root.clientHeight ? root.scrollHeight : 0));
    if (height !== last) send({height: last = height});
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
  }
  const sizes = new ResizeObserver(schedule);
  sizes.observe(root);
  document.addEventListener('DOMContentLoaded', () => {
    // A lazy image below the fold may never size itself inside the initial short frame.
    for (const img of document.querySelectorAll('img[loading]')) {
      if (/^(data|blob):/i.test(img.src) || img.srcset.includes('data:')) img.loading = 'eager';
    }
    if (document.body) sizes.observe(document.body);
    new MutationObserver(schedule).observe(root, {attributes:true, childList:true, characterData:true, subtree:true});
    measure();
  });
  window.addEventListener('load', measure);
  document.addEventListener('load', schedule, true);
})();
</script></head>${app ? html.replace(/^\uFEFF?[\t\n\f\r ]*<!doctype[^>]*>/i, '') : html}`;
}

/** A picture the page holds itself; its frame can reach no other. */
export function pagePicture(value: unknown): string | null {
  return typeof value === 'string' && /^data:image\//i.test(value) ? value : null;
}

export function browserLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
