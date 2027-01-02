// In each page's own world, before its first script: what Chromium asks a person for itself (where they are, the camera and
// microphone, notifications) waits until the person answered Fire's question. A page drawn without a window has nobody to
// ask, and Chromium tells Fire of no such request. Only the moment is held: whether it is allowed stays Chromium's answer
// (Browser.setPermission), so a page that wakes itself gains nothing.
(() => {
  const tell = globalThis.fireAsks;
  delete globalThis.fireAsks;
  if (!tell || !isSecureContext) return;
  const frame = document.featurePolicy;
  const asked = (wanted) => new Promise((done) => {
    const key = `fire-${crypto.getRandomValues(new Uint32Array(3)).join('-')}`;
    addEventListener(key, () => done(), { once: true });
    tell(JSON.stringify({ key, wanted }));
  });
  const wrap = (owner, name, apply) => {
    const own = owner && Object.getOwnPropertyDescriptor(owner, name);
    if (own?.value) Object.defineProperty(owner, name, { ...own, value: new Proxy(own.value, { apply }) });
  };
  const allowed = (feature) => frame?.allowsFeature(feature) !== false;

  const places = globalThis.Geolocation?.prototype;
  const watches = new Map(); // the number the page has -> Chromium's, null while the person is asked
  let last = 0;
  wrap(places, 'getCurrentPosition', (real, self, given) => {
    if (typeof given[0] !== 'function' || !allowed('geolocation')) return Reflect.apply(real, self, given);
    void asked(['geolocation']).then(() => Reflect.apply(real, self, given));
  });
  wrap(places, 'watchPosition', (real, self, given) => {
    if (typeof given[0] !== 'function') return Reflect.apply(real, self, given);
    const number = ++last;
    watches.set(number, null);
    void (allowed('geolocation') ? asked(['geolocation']) : Promise.resolve())
      .then(() => { if (watches.has(number)) watches.set(number, Reflect.apply(real, self, given)); });
    return number;
  });
  wrap(places, 'clearWatch', (real, self, [number]) => {
    const held = watches.get(number);
    watches.delete(number);
    if (held != null) Reflect.apply(real, self, [held]);
  });
  wrap(globalThis.MediaDevices?.prototype, 'getUserMedia', async (real, self, given) => {
    const wanted = [['video', 'camera'], ['audio', 'microphone']].filter(([kind, name]) => given[0]?.[kind] && allowed(name)).map(([, name]) => name);
    if (wanted.length) await asked(wanted);
    return Reflect.apply(real, self, given);
  });

  // A passkey: this computer's own (Touch ID, Windows Hello) can't be asked in a page drawn without a window, so a page that
  // wants one would wait for minutes. The person hears of it and can give it up; a USB key may still answer. As Orca has it
  // (1.4.328, preload/browser/passkeys/browser-passkey-request-watch.ts).
  const passkeys = globalThis.PublicKeyCredential;
  if (passkeys?.isConditionalMediationAvailable) passkeys.isConditionalMediationAvailable = () => Promise.resolve(false);
  const passkey = (real, self, given) => {
    const options = given[0];
    if (!options?.publicKey || options.mediation === 'conditional') return Reflect.apply(real, self, given);
    const own = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, own.signal]) : own.signal;
    const key = `fire-${crypto.getRandomValues(new Uint32Array(3)).join('-')}`;
    const give = () => own.abort(new DOMException('The passkey request was cancelled.', 'NotAllowedError'));
    addEventListener(key, give, { once: true });
    const request = Reflect.apply(real, self, [new Proxy(options, { get: (from, name) => (name === 'signal' ? signal : Reflect.get(from, name)) })]);
    tell(JSON.stringify({ key, wanted: ['passkey'] }));
    return request.finally(() => { removeEventListener(key, give); tell(JSON.stringify({ key, wanted: [] })); });
  };
  wrap(globalThis.CredentialsContainer?.prototype, 'get', passkey);
  wrap(globalThis.CredentialsContainer?.prototype, 'create', passkey);

  if (self === top) wrap(globalThis.Notification, 'requestPermission', async (real, self_, given) => {
    await asked(['notifications']);
    return Reflect.apply(real, self_, given);
  });
})();
