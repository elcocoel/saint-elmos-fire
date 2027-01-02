// The system's own menu and keys in Fire's windows on Windows and Linux. The Mac's web view brings its right-click menu,
// its spelling and its View menu itself; Electron shows no menu until the app asks for one.
//
// The menu follows the electron-context-menu package (5.1.0: which rows, when, their words) and Orca 1.4.324's
// editable-context-menu.ts (five suggestions, then "Add to dictionary", opened at the click's own place). Rows with a
// role are Electron's: their words, keys and work. A right-click Fire's page answers with a menu of its own never gets
// here: the page prevents it, and Electron then says nothing.
const SUGGESTIONS = 5;

/** A link worth copying: one that leads outside Fire. */
function outside(link, origin) {
  try {
    const url = new URL(link);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) && url.origin !== origin;
  } catch { return false; }
}

/** The name of a picture whose address has none (data:, blob:): the one Fire shows with it, when that is a file's. */
function pictureName({srcURL, altText}) {
  const name = (altText ?? '').trim();
  return /^(data|blob):/.test(srcURL) && /^[^\\/:*?"<>|\x00-\x1f]+\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(name) ? name : '';
}

/** The rows for one right-click (Electron's `context-menu` params); none where there is nothing to do. */
function contextRows(params, contents, {origin, copyText, savePicture}) {
  const {editFlags: can, isEditable, misspelledWord} = params, groups = [];
  if (isEditable && misspelledWord) {
    groups.push(params.dictionarySuggestions.slice(0, SUGGESTIONS).map(word =>
      // One "&" would be drawn as the next letter's underline.
      ({label: word.replaceAll('&', '&&'), click: () => contents.replaceMisspelling(word)})));
    groups.push([{label: 'Add to Dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(misspelledWord)}]);
  }
  if (outside(params.linkURL, origin)) groups.push([{label: 'Copy Link', click: () => copyText(params.linkURL)}]);
  if (params.mediaType === 'image' && params.hasImageContents) groups.push([
    {label: 'Copy Image', click: () => contents.copyImageAt(params.x, params.y)},
    {label: 'Save Image As…', click: () => savePicture(params.srcURL, pictureName(params))}]);
  if (isEditable) groups.push(
    [{role: 'undo', enabled: can.canUndo}, {role: 'redo', enabled: can.canRedo}],
    [{role: 'cut', enabled: can.canCut}, {role: 'copy', enabled: can.canCopy}, {role: 'paste', enabled: can.canPaste}],
    [{role: 'selectAll', enabled: can.canSelectAll}]);
  else if (params.selectionText.trim()) groups.push([{role: 'copy', enabled: can.canCopy}]);
  return groups.filter(rows => rows.length).flatMap((rows, i) => i ? [{type: 'separator'}, ...rows] : rows);
}

// Where a language has a dictionary for some countries only, the other countries' parent in Unicode's CLDR: English
// outside America is spelled as in Britain, Portuguese outside Brazil as in Portugal.
const PARENT = {en: 'en-GB', pt: 'pt-PT'};
/** The dictionaries for the languages this person's system is set to, in their order. A language without one is left out. */
function spellingLanguages(wanted, available) {
  const codes = new Map(available.map(code => [code.toLowerCase(), code])), found = new Set();
  for (const name of wanted) {
    let locale;
    try { locale = new Intl.Locale(name.replaceAll('_', '-')); } catch { continue; }
    const {language, region} = locale;
    // Linux names a language twice, "en-GB" and then "en": the first says which English.
    if (!region && [...found].some(code => code.split('-')[0] === language)) continue;
    const code = [locale.baseName, `${language}-${region ?? locale.maximize().region}`, language, PARENT[language]]
      .map(each => each && codes.get(each.toLowerCase())).find(Boolean);
    if (code) found.add(code);
  }
  return [...found];
}

/** The keys every window has for the size of its text and for full screen (the Mac's View menu), as Electron's own
 *  roles. The bar stays away, so none of these rows is ever drawn. Ctrl and = is Ctrl and + without Shift, as in Chrome
 *  and VS Code. The page's own keys come first: an open picture takes these to zoom itself. */
const VIEW_KEYS = [{label: 'View', submenu: [
  {role: 'resetZoom'}, {role: 'zoomIn'}, {role: 'zoomIn', accelerator: 'Ctrl+='}, {role: 'zoomIn', accelerator: 'Ctrl+numadd'},
  {role: 'zoomOut'}, {role: 'zoomOut', accelerator: 'Ctrl+numsub'}, {role: 'togglefullscreen'}]}];

module.exports = {contextRows, spellingLanguages, VIEW_KEYS};
