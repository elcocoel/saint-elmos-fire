// V01-USAGE-METER: Orca's usage meter, lifted (stablyai/orca @ ccd4592). The window and label logic on the recorded
// accounts.list answer (engine/tests/fixtures/accounts-list.json: Claude 54% weekly and 11% Fable,
// Codex 56% weekly, the other nine not set up), Orca's rules for the cases that answer doesn't have (Gemini's
// buckets, Cursor's headline, Antigravity's pools, monthly-only plans, errors, sign-in), and the chips, panel and
// meter as they render.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

const store = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
scope.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
scope.window = globalThis;

const recorded = JSON.parse(fs.readFileSync(new URL('../../../engine/tests/fixtures/accounts-list.json', import.meta.url), 'utf8'));
const KEYS = ['claude', 'codex', 'gemini', 'antigravity', 'opencodeGo', 'kimi', 'minimax', 'grok', 'cursor', 'zcode', 'muse'];
const STATE = recorded.result.rateLimits;
const VIEW = {
  rateLimits: Object.fromEntries(KEYS.map((k) => [k, STATE[k] ?? null])),
  configured: { claudeManagedAccounts: 1, codexManagedAccounts: 0, cursorAuthConfigured: false },
  readAt: STATE.claude.updatedAt,
};
const NOW: number = STATE.claude.updatedAt;

const { getStatusBarUsageSections } = await import('../src/orca/components/status-bar/status-bar-usage-sections.ts');
const { getRosterProviders, createPendingProviderSnapshot } = await import(
  '../src/orca/components/status-bar/status-bar-provider-visibility.ts'
);
const { getProviderDisplayName } = await import('../src/orca/shared/usage-provider-windows.ts');
const { formatStatusBarSectionLabel } = await import('../src/orca/components/status-bar/usage-pool-label.ts');
const { getDisplayedUsagePercentage } = await import('../src/orca/shared/usage-percentage-display.ts');
const { formatRateLimitWindowChipLabel, formatWindowLabel } = await import('../src/orca/shared/rate-limit-window-label.ts');
const { formatResetCountdown, formatResetDuration } = await import('../src/orca/shared/rate-limit-reset-format.ts');
const { getUsageRosterRowState } = await import('../src/orca/components/status-bar/usage-roster-row-state.ts');
const { getProviderUsageStatusLabel } = await import('../src/orca/components/status-bar/usage-error-copy.ts');
const { getUsageHeadlineSection, usedSections } = await import('../src/orca/components/status-bar/usage-roster-sections.ts');
const { barColor } = await import('../src/orca/components/status-bar/provider-extra-usage-section.tsx');
const { ProviderSegment, getUsageTone } = await import('../src/orca/components/status-bar/StatusBarProviderSegment.tsx');
const { UsageRosterPanel } = await import('../src/orca/components/status-bar/UsageRosterPanel.tsx');
const { readUsage, UsageUnavailable } = await import('../../orca-client/src/usage-api.ts');

type P = Parameters<typeof getStatusBarUsageSections>[0] & object;
const claude = STATE.claude as P;
const codex = STATE.codex as P;

const chipText = (p: P, mode: 'compact' | 'verbose', display: 'used' | 'remaining' = 'used') =>
  getStatusBarUsageSections(p, mode, NOW)
    .map((s) => `${getDisplayedUsagePercentage(s.window.usedPercent, display)}% ${formatStatusBarSectionLabel(p, s, NOW)}`)
    .join(' · ');

function text(node: TestRenderer.ReactTestRenderer | TestRenderer.ReactTestInstance): string {
  const json = 'toJSON' in node ? node.toJSON() : null;
  const walk = (n: unknown): string =>
    n == null ? '' : typeof n === 'string' ? n : Array.isArray(n) ? n.map(walk).join('') : walk((n as { children?: unknown }).children);
  return walk(json);
}

// ── windows and labels ──────────────────────────────────────────────────────

test("Compact is Orca's default: one headline per provider, the tightest window and its countdown", () => {
  assert.equal(chipText(claude, 'compact'), '54% 4d 6h');
  assert.equal(chipText(codex, 'compact'), '56% 1d 19h');
});

test("Detailed shows every window in Orca's order, Claude's scoped Fable limit by name", () => {
  assert.equal(chipText(claude, 'verbose'), '54% 4d 6h · 11% Fable');
  assert.equal(chipText(codex, 'verbose'), '56% 1d 19h');
});

test('Remaining shows the complement, rounding used first (Orca #7574)', () => {
  assert.equal(chipText(claude, 'verbose', 'remaining'), '46% 4d 6h · 89% Fable');
  assert.equal(getDisplayedUsagePercentage(20.5, 'remaining'), 79);
  assert.equal(getDisplayedUsagePercentage(Number.NaN, 'remaining'), 0); // never 100% left on bad data
});

test("Orca's countdowns floor to whole units, and a window without a reset says its length", () => {
  assert.equal(formatResetDuration(47 * 60_000 + 59_000), '47m');
  assert.equal(formatResetDuration((3 * 60 + 54) * 60_000), '3h 54m');
  assert.equal(formatResetDuration((6 * 24 + 7) * 3_600_000), '6d 7h');
  assert.equal(formatResetDuration(0), 'now');
  assert.equal(formatResetCountdown(-5), 'Resets now');
  assert.equal(formatRateLimitWindowChipLabel({ windowMinutes: 300, resetsAt: null }), '5h');
  assert.equal(formatWindowLabel(10080), 'wk');
  assert.equal(formatWindowLabel(43200), '30d');
});

test("Gemini shows its Flash and Pro buckets by name; its experimental pools stay in the details", () => {
  const gemini = {
    provider: 'gemini', session: null, weekly: null, updatedAt: NOW, error: null, status: 'ok',
    buckets: [
      { name: 'Flash', usedPercent: 10, windowMinutes: 1440, resetsAt: NOW + 3_600_000, resetDescription: null },
      { name: 'Pro', usedPercent: 70, windowMinutes: 1440, resetsAt: NOW + 7_200_000, resetDescription: null },
      { name: 'Experimental', usedPercent: 95, windowMinutes: 1440, resetsAt: null, resetDescription: null },
    ],
  } as P;
  assert.equal(chipText(gemini, 'verbose'), '10% Flash · 70% Pro');
  assert.equal(usedSections(gemini).length, 3); // the details keep all three; the weekly placeholder (null) drops
});

test("Cursor's headline is its Cursor Models pool even when another is tighter", () => {
  const cursor = {
    provider: 'cursor', session: null, weekly: null, updatedAt: NOW, error: null, status: 'ok',
    buckets: [
      { name: 'Cursor Models', usedPercent: 20, windowMinutes: 43200, resetsAt: NOW + 86_400_000, resetDescription: null },
      { name: 'Other Models', usedPercent: 90, windowMinutes: 43200, resetsAt: NOW + 86_400_000, resetDescription: null },
    ],
  } as P;
  assert.equal(getUsageHeadlineSection(cursor, NOW)?.window.usedPercent, 20);
  assert.equal(chipText(cursor, 'compact'), '20% Cursor Models'); // a bucket keeps its name (Orca's shortLabel)
});

test("Antigravity's grouped pools read as group, window and (when urgent) the countdown", () => {
  const pools = [
    { name: 'a', group: 'Gemini models', usedPercent: 85, windowMinutes: 300, resetsAt: NOW + 30 * 60_000, resetDescription: null },
    { name: 'b', group: 'Claude and GPT models', usedPercent: 20, windowMinutes: 10080, resetsAt: NOW + 86_400_000, resetDescription: null },
  ];
  const antigravity = { provider: 'antigravity', session: null, weekly: null, updatedAt: NOW, error: null, status: 'ok', buckets: pools } as P;
  const labels = getStatusBarUsageSections(antigravity, 'verbose', NOW).map((s) => formatStatusBarSectionLabel(antigravity, s, NOW));
  assert.deepEqual(labels, ['Gemini 5h (30m)', 'Claude/GPT wk']);
});

test('A monthly-only plan keeps its month on the chip', () => {
  const go = { provider: 'opencode-go', session: null, weekly: null, monthly: { usedPercent: 33, windowMinutes: 43200, resetsAt: null, resetDescription: null }, updatedAt: NOW, error: null, status: 'ok' } as P;
  assert.equal(chipText(go, 'verbose'), '33% 30d');
});

test("Urgency follows consumption at Orca's 60 and 80, whatever the display", () => {
  assert.equal(barColor(59), 'normal');
  assert.equal(barColor(60), 'warning');
  assert.equal(barColor(80), 'urgent');
  assert.equal(getUsageTone(claude), 'normal');
  assert.equal(getUsageTone({ ...codex, weekly: { ...codex.weekly!, usedPercent: 81 } } as P), 'urgent');
});

// ── which providers show ───────────────────────────────────────────────────

test('The recorded answer shows Claude and Codex, in Orca’s order; the unavailable nine stay out', () => {
  assert.deepEqual(getRosterProviders(VIEW.rateLimits, VIEW.configured).map((p) => p.provider), ['claude', 'codex']);
});

test('A provider that is set up but not read yet shows as pending, not as nothing', () => {
  const rateLimits = { ...VIEW.rateLimits, cursor: null };
  const roster = getRosterProviders(rateLimits, { ...VIEW.configured, cursorAuthConfigured: true });
  assert.deepEqual(roster.map((p) => p.provider), ['claude', 'codex', 'cursor']);
  assert.equal(roster[2].status, 'fetching');
  assert.deepEqual(createPendingProviderSnapshot('gemini').buckets, []);
});

test('Nothing set up anywhere is the empty state (the meter offers Orca’s setup)', () => {
  const none = Object.fromEntries(KEYS.map((k) => [k, { ...STATE.cursor, provider: k }]));
  assert.deepEqual(getRosterProviders(none, {}), []);
});

const nod = { provider: 'nod', name: 'Nod', session: null, weekly: null, updatedAt: NOW, error: null, status: 'ok',
  monthly: { usedPercent: 25, windowMinutes: 43200, resetsAt: null, resetDescription: null } } as P;

test("An account only a connected app reads comes after Orca's, by the name its app gives", () => {
  assert.deepEqual(getRosterProviders({ nod, copilot: null, ...VIEW.rateLimits }, VIEW.configured).map((p) => p.provider), ['claude', 'codex', 'nod']);
  assert.equal(getProviderDisplayName(nod), 'Nod');
  assert.equal(getProviderDisplayName({ provider: 'codex', name: 'Another name' }), 'Codex'); // one account, one name
  assert.equal(chipText(nod, 'compact'), '25% 30d');
});

test("A signed-out provider's row offers sign-in; a failed one names Orca's reason", () => {
  const signedOut = { ...codex, weekly: null, status: 'error', error: 'x', usageMetadata: { failureKind: 'missing-credentials' } } as P;
  assert.equal(getUsageRosterRowState(signedOut, false).kind, 'sign-in');
  const waiting = { ...claude, status: 'error', usageMetadata: { failureKind: 'stale-token' } } as P;
  assert.equal(getProviderUsageStatusLabel(waiting), 'Updates when Claude runs');
  const offline = { ...codex, status: 'error', usageMetadata: { failureKind: 'network' } } as P;
  assert.equal(getProviderUsageStatusLabel(offline), 'Network issue');
});

// ── as rendered ─────────────────────────────────────────────────────────────

test('A chip renders the mark, the numbers and the countdown (and Detailed its bar)', () => {
  let compact!: TestRenderer.ReactTestRenderer;
  let verbose!: TestRenderer.ReactTestRenderer;
  act(() => { compact = TestRenderer.create(<ProviderSegment p={claude} compact={false} display="used" mode="compact" now={NOW} />); });
  act(() => { verbose = TestRenderer.create(<ProviderSegment p={claude} compact={false} display="used" mode="verbose" now={NOW} />); });
  assert.equal(text(compact), '54% 4d 6h');
  assert.equal(text(verbose), '54% 4d 6h·11% Fable');
  assert.equal(compact.root.findAll((n) => n.props['data-usage-bar'] !== undefined && typeof n.type === 'string').length, 0);
  assert.equal(verbose.root.findAll((n) => n.props['data-usage-bar'] !== undefined && typeof n.type === 'string').length, 1);
});

test('The panel lists every provider, tightest first, with Detailed / Compact and Used / Remaining', () => {
  let r!: TestRenderer.ReactTestRenderer;
  const seen: string[] = [];
  act(() => {
    r = TestRenderer.create(
      <UsageRosterPanel
        providers={[claude, codex]}
        display="used"
        onDisplayChange={(d) => seen.push(`display:${d}`)}
        statusBarUsageMode="compact"
        onStatusBarUsageModeChange={(m) => seen.push(`mode:${m}`)}
        isRefreshing={false}
        onRefresh={() => seen.push('refresh')}
        onSignIn={() => seen.push('sign-in')}
        onManageAccounts={() => seen.push('accounts')}
        onUsageDetails={() => seen.push('usage')}
        openProvider={null}
        onOpenProvider={(p) => seen.push(`open:${p}`)}
        renderDetails={() => null}
      />,
    );
  });
  const rows = r.root.findAll((n) => n.type === 'button' && n.props['data-usage-row'] !== undefined);
  assert.deepEqual(rows.map((n) => String(n.props['data-usage-row'])), ['codex', 'claude']);
  const radios = r.root.findAll((n) => n.type === 'button' && n.props.role === 'radio');
  assert.deepEqual(radios.map((n) => `${text(TestRenderer.create(<>{n.props.children}</>))}:${n.props['aria-checked']}`), [
    'Detailed:false', 'Compact:true', 'Used:true', 'Remaining:false',
  ]);
  act(() => { radios[0].props.onClick(); radios[3].props.onClick(); rows[1].props.onClick(); });
  const links = r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem' && n.props['data-usage-row'] === undefined);
  act(() => { links.forEach((l) => l.props.onClick()); });
  assert.deepEqual(seen, ['mode:verbose', 'display:remaining', 'open:claude', 'usage', 'accounts']);
  act(() => r.unmount()); // the panel's countdown clock holds a timer until then
});

test('The client names an unreachable Orca instead of answering an empty "all fine"', async () => {
  const down = async () => new Response(JSON.stringify({ ok: false, error: "Orca isn't answering, so usage can't be read." }), { status: 503 });
  await assert.rejects(readUsage(down), (error: unknown) => error instanceof UsageUnavailable && /Orca/.test((error as Error).message));
  const up = async () => new Response(JSON.stringify({ ok: true, ...VIEW }), { status: 200 });
  const view = await readUsage(up);
  assert.equal((view.rateLimits.claude as { status: string }).status, 'ok');
});

test('The meter draws the recorded chips, and says so when Orca is down', async () => {
  const { UsageMeter } = await import('../src/UsageMeter.tsx');
  const answers: Response[] = [];
  scope.fetch = async () => answers.shift() ?? new Response(JSON.stringify({ ok: true, ...VIEW }), { status: 200 });
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => { r = TestRenderer.create(<UsageMeter />); });
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  const chips = r.root.findAll((n) => typeof n.type === 'string' && n.props['data-usage-chip'] !== undefined);
  assert.deepEqual(chips.map((n) => String(n.props['data-usage-chip'])), ['claude', 'codex']);
  assert.match(text(r), /^Used/);
  act(() => r.unmount());

  scope.fetch = async () => new Response(JSON.stringify({ ok: false, error: "Orca isn't answering, so usage can't be read." }), { status: 503 });
  await act(async () => { r = TestRenderer.create(<UsageMeter />); });
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  assert.match(text(r), /Usage unavailable/);
  act(() => r.unmount());
});

test('Without Orca the connected apps fill the strip, and nothing points at Orca', async () => {
  const { UsageMeter } = await import('../src/UsageMeter.tsx');
  scope.addEventListener = () => {};
  scope.removeEventListener = () => {};
  const show = async (view: object, props = {}) => {
    scope.fetch = async () => new Response(JSON.stringify({ ok: true, configured: {}, readAt: NOW, ...view }));
    let r!: TestRenderer.ReactTestRenderer;
    await act(async () => { r = TestRenderer.create(<UsageMeter {...props} />); });
    return r;
  };
  let r = await show({ rateLimits: { claude, nod }, apps: { claude: 'claude-code', nod: 'nod' }, orcaOff: true });
  const open = async () => {
    await act(async () => r.root.findByProps({ 'aria-label': 'Usage' }).props.onClick());
    await act(async () => r.root.findAll((n) => n.type === 'button' && n.props['data-usage-row'] === 'claude')[0]!.props.onClick());
    return text(r);
  };
  const alone = await open();
  assert.match(alone, /Nod/);
  assert.doesNotMatch(alone, /Orca|Manage accounts|history/);
  act(() => r.unmount());

  r = await show({ rateLimits: { claude, codex, nod }, apps: { nod: 'nod' } });
  const beside = await open();
  assert.match(beside, /Switch account in Orca/);
  assert.match(beside, /Manage accounts/);
  act(() => r.unmount());

  r = await show({ rateLimits: {}, orcaOff: true });
  assert.equal(text(r), '');
  act(() => r.unmount());
});

test('the usage roster displays the selected chat’s own Codex windows, clearing on a switch', async () => {
  const { UsageMeter } = await import('../src/UsageMeter.tsx');
  scope.addEventListener = () => {};
  scope.removeEventListener = () => {};
  const requests: string[] = [];
  scope.fetch = async (url: string) => {
    requests.push(url);
    return new Response(JSON.stringify(url.endsWith('/a/usage')
      ? { ok: true, status: 'ok', rateLimits: codex }
      : url.endsWith('/b/usage') ? { ok: true, status: 'unsupported' } : { ok: true, ...VIEW }));
  };
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => { r = TestRenderer.create(<UsageMeter sessionId="a" />); });
  const trigger = r.root.findByProps({ 'aria-label': 'Usage' });
  await act(async () => trigger.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 12, top: 18 }) } }));
  assert.ok(requests.includes('/api/chats/a/usage'));
  assert.match(text(r), /This chat/);
  await act(async () => r.update(<UsageMeter sessionId="b" />));
  assert.doesNotMatch(text(r), /This chat/);
  act(() => r.unmount());
});

test('an account snapshot refreshes the merged strip without waiting for the poll', async () => {
  const { receiveUsageFrame } = await import('../../orca-client/src/live-usage.ts');
  const { UsageMeter } = await import('../src/UsageMeter.tsx');
  let available = false;
  const reads: string[] = [];
  scope.fetch = async (url: string) => {
    reads.push(url);
    return new Response(JSON.stringify(available ? { ok: true, ...VIEW } : { ok: true, configured: {}, rateLimits: {} }));
  };
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => { r = TestRenderer.create(<UsageMeter />); });
  assert.match(text(r), /set up in Orca/);
  reads.length = 0;
  available = true;
  await act(async () => receiveUsageFrame({ type: 'accounts' }));
  assert.deepEqual(reads, ['/api/usage']);
  assert.ok(r.root.findAllByProps({ 'data-usage-chip': 'codex' }).length);
  act(() => { r.unmount(); receiveUsageFrame({ type: 'state' }); });
});
