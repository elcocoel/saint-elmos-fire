const {contextBridge, ipcRenderer, webUtils} = require('electron');
if (process.isMainFrame) {
  const given = process.argv.find(arg => arg.startsWith('--fire-origin='))?.slice(14);
  const asked = given ? null : ipcRenderer.sendSync('fire:window');
  const origin = given ?? asked?.origin;
  if (origin && location.origin === origin) {
    const capabilities = asked?.capabilities ?? JSON.parse(process.argv.find(arg => arg.startsWith('--fire-caps=')).slice(12));
    // Which of Fire's windows this is (main.cjs, windows.cjs): "main" and 1, or a window New Window opened.
    const named = process.argv.find(arg => arg.startsWith('--fire-window='));
    const identity = asked?.window ?? (named ? JSON.parse(named.slice(14)) : {key: 'main', number: 1});
    // pathsForFiles: a page gets no path for a file dropped on it; a terminal types the dropped files' paths, quoted,
    // as Orca's desktop does (packages/side-pane/src/terminal-drop.ts).
    contextBridge.exposeInMainWorld('fireShell', {version: 1, capabilities, window: identity,
      send: message => ipcRenderer.invoke('fire:command', message),
      pathsForFiles: files => Array.from(files, file => webUtils.getPathForFile(file))});
    // Light, dark or the system's, as the page paints it: the window's own frame follows (main.cjs followMode).
    window.addEventListener('DOMContentLoaded', () => {
      const root = document.documentElement, say = () => ipcRenderer.send('fire:mode', root.dataset.constellationMode);
      new MutationObserver(say).observe(root, {attributes: true, attributeFilter: ['data-constellation-mode']});
      say();
    }, {once: true});
    ipcRenderer.on('fire:event', (_event, name, detail) =>
      window.dispatchEvent(new CustomEvent('fire:' + name, {detail})));
  }
}
