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

export function visualTheme(root: HTMLElement, systemDark: boolean) {
  const mode = root.dataset.constellationMode;
  const scheme = mode === 'dark' || (mode !== 'light' && systemDark) ? 'dark' : 'light';
  const styles = getComputedStyle(root);
  const css = Object.entries(tokens).map(([name, token]) => {
    const value = styles.getPropertyValue('--' + token).replace(/[{}<>;\\]/g, '').trim();
    return value ? '--' + name + ':' + value : '';
  }).join(';');
  return { scheme, css: `:root{color-scheme:${scheme};${css}}` };
}

export const MIN_HEIGHT = 80;
export const MAX_HEIGHT = 4000;

// The bootstrap transfers one port before the page runs. Only trusted anchor clicks use it.
// Neither arbitrary window messages nor links in the page can command the host.
export function visualDocument(html: string, theme: ReturnType<typeof visualTheme>, isolated = false): string {
  const nonce = isolated ? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))) : '';
  const scripts = nonce ? `'nonce-${nonce}'` : "'unsafe-inline'";
  return `<!doctype html><html class="${theme.scheme}"><head><meta charset="utf-8">
<base href="about:srcdoc"><meta http-equiv="Content-Security-Policy" content="${policy}; script-src ${scripts}">
<style id="theme">${theme.css}</style>
<style>
html{background:var(--background);color:var(--foreground);font:var(--font-size)/1.5 var(--font-sans)}
body{margin:0}code,pre,kbd,samp{font-family:var(--font-mono)}
</style>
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
  };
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
</script></head>${html}`;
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
