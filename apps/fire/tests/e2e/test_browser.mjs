import { launchBrowserServer } from '../../../../tools/test-browser.mjs';
// A bundled Chromium that is killed, never closed: closing one with a live fake microphone can hang for minutes, and so can
// waiting for it to exit. kill() sends SIGKILL to the browser process and waits at most two seconds for it to go.
//   const browser = await launchTestBrowser(chromium, { headless: true, args });
//   ...
//   await browser.kill();
export async function launchTestBrowser(chromium, options) {
  // muted: a test page never plays through the user's speakers
  const server = await launchBrowserServer(chromium, options);
  const browser = await chromium.connect(server.wsEndpoint());
  browser.kill = async () => {
    try { server.process().kill('SIGKILL'); } catch {}
    await Promise.race([server.kill().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))]);
  };
  return browser;
}
