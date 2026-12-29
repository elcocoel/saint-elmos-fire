// All automation uses Playwright's bundled browsers and fresh, temporary profiles.
// Keep a test's own made-up microphone file, colour and GPU flags at the call site; headless and muted are mandatory, and so
// are Chromium's made-up microphone and camera: no page or context reaches this machine's own, allowed or not. WebKit has no
// such switch; headless, it leaves a page that asks for a microphone without an answer and opens none.
export function testBrowserOptions(browserType, options = {}) {
  if (options.channel != null || options.executablePath != null || options.headless === false) {
    throw new Error('Use a headless bundled browser: channel and executablePath overrides are forbidden');
  }
  const args = [...(options.args ?? [])];
  if (browserType.name() === 'chromium') {
    for (const flag of ['--disable-audio-output', '--use-fake-device-for-media-stream']) if (!args.includes(flag)) args.push(flag);
  }
  return { ...options, headless: true, args };
}

export async function launchBrowser(browserType, options) {
  return browserType.launch(testBrowserOptions(browserType, options));
}

export async function launchBrowserServer(browserType, options) {
  return browserType.launchServer(testBrowserOptions(browserType, options));
}
