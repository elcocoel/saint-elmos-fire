const {contextBridge, ipcRenderer} = require('electron');
if (process.isMainFrame) {
  const origin = process.argv.find(arg => arg.startsWith('--fire-origin='))?.slice(14);
  if (origin && location.origin === origin) {
    const capabilities = JSON.parse(process.argv.find(arg => arg.startsWith('--fire-caps=')).slice(12));
    // Which of Fire's windows this is (main.cjs, windows.cjs): "main" and 1, or a window New Window opened.
    const named = process.argv.find(arg => arg.startsWith('--fire-window='));
    const identity = named ? JSON.parse(named.slice(14)) : {key: 'main', number: 1};
    contextBridge.exposeInMainWorld('fireShell', {version: 1, capabilities, window: identity,
      send: message => ipcRenderer.invoke('fire:command', message)});
    ipcRenderer.on('fire:event', (_event, name, detail) =>
      window.dispatchEvent(new CustomEvent('fire:' + name, {detail})));
  }
}
