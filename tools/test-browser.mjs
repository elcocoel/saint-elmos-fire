// All automation uses Playwright's bundled browsers and fresh, temporary profiles.
// Keep microphone/colour/GPU flags at the call site; headless and muted are mandatory.
export function testBrowserOptions(browserType, options = {}) {
  if (options.channel != null || options.executablePath != null || options.headless === false) {
    throw new Error('Use a headless bundled browser: channel and executablePath overrides are forbidden');
  }
  const args = [...(options.args ?? [])];
  if (browserType.name() === 'chromium' && !args.includes('--mute-audio')) args.push('--mute-audio');
  return { ...options, headless: true, args };
}

export async function launchBrowser(browserType, options) {
  return browserType.launch(testBrowserOptions(browserType, options));
}

export async function launchBrowserServer(browserType, options) {
  return browserType.launchServer(testBrowserOptions(browserType, options));
}
