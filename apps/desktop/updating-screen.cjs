// Windows: the page's updating screen (packages/side-pane/src/UpdatingLine.tsx) as a page of its own, for the window
// that stands while the installer runs and no engine is there. It is copied from the page as it shows it, so its words,
// type, place and colours have one source. Runs in the page (main.cjs applyApp); null when the page shows no such screen.
async function copyScreen() {
  const layer = document.querySelector('[data-updating]'), line = layer?.firstElementChild;
  if (!line) return null;
  const css = (element, names) => names.map(name => `${name}:${getComputedStyle(element).getPropertyValue(name)}`).join(';');
  const type = ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-feature-settings', 'font-variation-settings',
    'font-optical-sizing', 'font-kerning', 'line-height', 'letter-spacing', 'word-spacing', 'text-transform', 'text-align', 'text-wrap',
    'text-rendering', '-webkit-font-smoothing'];
  // The page's own font comes along: the engine that serves it is closed by then.
  const first = getComputedStyle(line).fontFamily.split(',')[0].trim().replace(/["']/g, '');
  const faces = [];
  for (const sheet of document.styleSheets) {
    let rules = [];
    try { rules = [...sheet.cssRules]; } catch {}
    for (const rule of rules) {
      if (!(rule instanceof CSSFontFaceRule) || rule.style.getPropertyValue('font-family').replace(/["']/g, '') !== first) continue;
      const address = /url\(["']?([^"')]+)/.exec(rule.style.getPropertyValue('src'))?.[1];
      const file = address && await fetch(new URL(address, sheet.href || document.baseURI)).then(answer => answer.ok ? answer.blob() : null).catch(() => null);
      if (!file) continue;
      const data = await new Promise(done => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.readAsDataURL(file); });
      const rest = ['font-weight', 'font-style', 'font-stretch', 'unicode-range'].filter(name => rule.style.getPropertyValue(name))
        .map(name => `${name}:${rule.style.getPropertyValue(name)}`).join(';');
      faces.push(`@font-face{font-family:"${first}";src:url("${data}");font-display:block;${rest}}`);
    }
  }
  const text = value => value.replace(/[&<>]/g, sign => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'}[sign]));
  return `<!doctype html><html lang="${document.documentElement.lang || 'en'}"><meta charset="utf-8"><title>${text(document.title)}</title><style>
${faces.join('\n')}
:root{--background:${getComputedStyle(layer).backgroundColor};--status:${getComputedStyle(line).color}}
body{margin:0}
div{position:fixed;inset:0;box-sizing:border-box;background:var(--background);${css(layer, ['display', 'align-items', 'justify-items', 'align-content', 'justify-content', 'padding'])}}
p{margin:0;color:var(--status);${css(line, type)}}
</style><div role="status"><p>${text(line.textContent)}</p></div></html>`;
}

module.exports = {copyScreen};
