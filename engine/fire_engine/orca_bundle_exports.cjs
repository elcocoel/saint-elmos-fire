// Find what Fire runs from the installed Orca's own code by the name it exports, never by Orca's version.
// Orca moves internal files between folders from one release to the next (1.4.282 moved the profile-state and CLI
// runtime modules into subfolders); the exported names stay. Each lookup tries the places Fire knows first, then a
// file of the same name anywhere in the same top folder (out/main, out/shared, out/cli), and checks that the export
// is what Fire expects. Whatever isn't found is named in `missing`, so the caller can say so instead of guessing;
// `found` maps each name to the file it came from (for diagnostics and the release check).
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const isFunction = value => typeof value === 'function';
// What `found` names for an export Fire supplied itself.
const FIRE_STAND_IN = "Fire's own (this Orca keeps it inside the app)";

function bundleExports(out) {
  const missing = [];
  const found = {};
  const listed = new Map();
  function filesUnder(top) {
    if (!listed.has(top)) {
      let entries = [];
      try {
        entries = fs.readdirSync(path.join(out, top), { recursive: true, withFileTypes: true })
          .filter(entry => entry.isFile() && entry.name.endsWith('.js'));
      } catch {}
      listed.set(top, entries);
    }
    return listed.get(top);
  }
  function read(file, name, accepts) {
    try {
      const value = require(file)[name];
      if (!accepts(value)) return undefined;
      found[name] = path.relative(out, file);
      return value;
    } catch {
      return undefined;
    }
  }
  // places: paths under out/ without ".js", e.g. 'main/persistence/profile-state/profile-state-access'.
  // standIn: Fire's own, asked only when this Orca provides no such export (1.4.291 bundles some into the app);
  // `found` then says so. A stand-in that answers undefined leaves the name missing.
  function find(name, places, accepts = isFunction, standIn) {
    for (const place of places) {
      const value = read(path.join(out, place + '.js'), name, accepts);
      if (value !== undefined) return value;
    }
    for (const place of places) {
      const top = place.split('/')[0];
      const base = path.basename(place) + '.js';
      for (const entry of filesUnder(top).filter(entry => entry.name === base)) {
        const value = read(path.join(entry.parentPath ?? entry.path, entry.name), name, accepts);
        if (value !== undefined) return value;
      }
    }
    const own = standIn?.();
    if (own !== undefined && accepts(own)) {
      found[name] = FIRE_STAND_IN;
      return own;
    }
    missing.push(name);
    return undefined;
  }
  return { find, missing, found };
}

module.exports = { bundleExports, FIRE_STAND_IN };
