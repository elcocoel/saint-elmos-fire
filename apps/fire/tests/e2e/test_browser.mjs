import { watchSqueezes } from '../../../../tools/squeeze-watch.mjs';
import { launchBrowserServer } from '../../../../tools/test-browser.mjs';
// A bundled Chromium that is killed, never closed: closing one with a live fake microphone can hang for minutes, and so can
// waiting for it to exit. kill() sends SIGKILL to the browser process and waits at most two seconds for it to go.
//   const browser = await launchTestBrowser(chromium, { headless: true, args });
//   ...
//   await browser.kill();
// With FIRE_SQUEEZE_WATCH set, every page it opens is looked at for squeezed text (tools/squeeze-watch.mjs).
export async function launchTestBrowser(chromium, options) {
  // muted: a test page never plays through the user's speakers
  const server = await launchBrowserServer(chromium, options);
  const browser = await chromium.connect(server.wsEndpoint());
  browser.kill = async () => {
    // WebKit runs behind a script of Playwright's: a kill ends the script and leaves the browser, so it is closed instead.
    if (chromium.name() === 'webkit') { await Promise.race([server.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]); return; }
    try { server.process().kill('SIGKILL'); } catch {}
    await Promise.race([server.kill().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))]);
  };
  return watchSqueezes(browser);
}
