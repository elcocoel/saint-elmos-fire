/*
 * What a launch shows before the engine is up: one print from eight.json and the saved Fire theme's colours. Each shell
 * reads the files and runs this one copy (the Mac in JavaScriptCore, Windows and Linux in Electron), then hands the
 * result to index.html before its first frame. It answers for any input: a setting that is missing, damaged or names
 * an unknown theme gives Fire's default theme, and no usable list of prints gives a launch screen without one.
 *
 *   settings   the engine's fire_settings.json as text: theme, mode, and the themes the user made with their compiled CSS
 *   themes     themes.json as text: Fire's own themes (apps/mac/scripts/splash-themes.mjs writes it)
 *   eight      eight.json as text
 *   dark       whether the system is dark, for the System mode
 */
function fireLaunch(settings, themes, eight, dark) {
  function parsed(text) { try { return JSON.parse(text); } catch (error) { return null; } }
  function own(object, key) {
    return object && typeof key === 'string' && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : null;
  }
  // A made theme's block for one mode, as the token layer writes it (packages/tokens/src/css.ts).
  function made(list, id, mode) {
    var theme = Array.isArray(list) && /^[\w-]+$/.test(id) && list.find(function (kept) { return kept && kept.entry && kept.entry.id === id; });
    if (!theme || typeof theme.css !== 'string') return null;
    var block = theme.css.split("[data-constellation-theme='" + id + "'][data-constellation-mode='" + mode + "'] {")[1];
    if (!block) return null;
    block = block.split('}')[0];
    var colours = {};
    var names = {background: 'background', text: 'text-primary', status: 'text-secondary', accent: 'accent'};
    for (var key in names) {
      var value = new RegExp('--' + names[key] + ':\\s*(#[0-9a-f]{6})\\s*;', 'i').exec(block);
      if (!value) return null;
      colours[key] = value[1];
    }
    return colours;
  }

  var kept = (parsed(settings) || {}).values || {};
  var catalog = parsed(themes) || {};
  var saved = kept['constellation.appearance.mode'];
  var mode = saved === 'light' || saved === 'dark' ? saved : dark ? 'dark' : 'light';
  var id = kept['constellation.appearance.themeId'];
  var colours = (own(catalog.themes, id) || {})[mode] || made(parsed(kept['fire:made-themes:v1']), id, mode)
    || (own(catalog.themes, catalog.default) || {})[mode] || null;

  var prints = parsed(eight);
  prints = (Array.isArray(prints) ? prints : []).filter(function (p) { return p && p.caption && p.base && p.mask; });
  return {mode: mode, colours: colours, print: prints.length ? prints[Math.floor(Math.random() * prints.length)] : null};
}
if (typeof module !== 'undefined') module.exports = {fireLaunch: fireLaunch};
