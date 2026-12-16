// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Drop rules.identity, the account pill's rule (the manifest no longer carries it; nothing reads it).
/**
 * Typed loader for the Constellation settings manifest — the single declarative
 * source of truth this web render is GENERATED from (not hand-authored).
 *
 * Pure data + types — no React, no DOM. Importable from the Rosetta-portable
 * use cases (`usecases/settings/*`) as well as the ViewModel/components.
 */
export type HealthTone = 'ok' | 'warn' | 'error' | 'unknown';

export type PillSpec = { title: string; health: HealthTone };

export type HealthRule = { label: string; tone: HealthTone };

export type CredentialRouteKind = {
  kind: 'apiKey' | 'customEndpoint' | 'providerAccount' | 'subscription';
  label: string;
  icon: string;
};

export type RouteAvailabilityRule = { label: string; tone: HealthTone; action: string };

export type ProviderCatalogEntry = {
  /** Pitch provider id (anthropic / anthropic_oauth / openai). */
  id: string;
  name: string;
  icon: string;
  /** Runtime `POST /connections` provider key (the _CONNECTION_PROVIDER_FIELD key). */
  connectionProvider: string;
  /** The stored field name in the encrypted account-secrets record. */
  secretField: string;
  credentialKind: CredentialRouteKind['kind'];
  secretLabel: string;
  secretPlaceholder: string;
  consoleUrl: string;
  /** Whether the declared door should expose the writable API-secret form. */
  editable?: boolean;
};

export type SubscriptionCatalogEntry = {
  id: 'openai' | 'anthropic' | 'google' | string;
  name: string;
  shortName: string;
  icon: string;
  runtimeProviderId: string;
  nativeConnector: 'openAICodexAuth' | 'claudeCodeAuth' | 'geminiCLIAuth' | string;
  unavailableCopy?: string;
};

export type ThemeCatalogEntry = {
  id: string;
  name: string;
  description: string;
  nativeColorway: string;
  projection?: 'css';
  defaultMode: 'light' | 'dark';
  swatches: string[];
};

export type AppearanceModeEntry = {
  id: 'system' | 'light' | 'dark' | string;
  label: string;
};

export type AppearanceProjection = {
  themeSettingsKey: string;
  modeSettingsKey: string;
  defaultThemeId: string;
  defaultMode: string;
  modes: AppearanceModeEntry[];
};

export type ConnectorToggleProjection = {
  runtimeAgent: string;
  settingsField: 'mcp_toggles';
};

/**
 * One raw-provider reasoning-mode family. THE shared source of truth for R10
 * (model ↔ reasoning-mode coherence). Mirrored in
 * `backend/engine/jarvis/model_routing.py`.
 */
export type ModelRoutingFamily = {
  reasoningMode: string;
  runtimeProviderId: string;
  defaultModel: string;
  modelMatch: string[];
};

export type ModelRouting = {
  note?: string;
  /** Reasoning-mode used when no raw family matches (Hermes owns its own namespace). */
  fallbackReasoningMode: string;
  families: ModelRoutingFamily[];
};

export type ConnectionRule = { pill: PillSpec; action: string };

export type RowControl =
  | { kind: 'pill'; title: string; health: HealthTone }
  | { kind: 'text'; value: string }
  | { kind: 'endpoint' }
  | { kind: 'posture' }
  | { kind: 'themeSelector'; source: 'themeCatalog' }
  | {
      kind: 'select';
      settingsKey: string;
      defaultValue: string;
      options: { value: string; label: string }[];
    };

export type StaticRow = {
  id: string;
  label: string;
  description: string;
  icon: string;
  control?: RowControl;
};

export type ReadinessRowSpec = {
  id: string;
  title: string;
  target: string;
  healthKey: 'identity' | 'workspace' | 'provider' | 'models' | 'system';
};

export type CardSpec = { title: string; icon: string };

export type IdentityRowSpec = {
  id: string;
  label: string;
  description: string;
  icon: string;
  action?: string;
  actionId?: string;
};

export type SectionBlock =
  | { kind: 'readiness'; rows: ReadinessRowSpec[] }
  | { kind: 'subscriptions'; from: 'subscriptionCatalog' }
  | { kind: 'connectorCatalog'; card: CardSpec }
  | { kind: 'advancedCredentials'; card: CardSpec; from: 'providerCatalog' }
  /** What this person shares with their realm, per credential (ADR-0086 §3). */
  | { kind: 'sharedCredentials'; card: CardSpec }
  | {
      kind: 'identity';
      card: CardSpec;
      ready: { session: IdentityRowSpec; signOut: IdentityRowSpec };
      gated: { row: IdentityRowSpec };
    }
  | {
      kind: 'workspace';
      card: CardSpec;
      ready: { activeWorkspace: IdentityRowSpec; role: IdentityRowSpec };
      gated: { row: IdentityRowSpec };
    }
  | { kind: 'ceremony'; card: CardSpec; rows: StaticRow[] }
  | { kind: 'connections'; from: 'providerCatalog' }
  | { kind: 'models'; card: CardSpec }
  | { kind: 'workspaceGrants'; card: CardSpec }
  | { kind: 'static'; card: CardSpec; rows: StaticRow[] };

export type SettingsSectionSpec = {
  key: string;
  id: string;
  title: string;
  icon: string;
  headerCopy: string;
  blocks: SectionBlock[];
};

export type SettingsManifestCopy = {
  common: Record<string, string>;
  fallback: Record<string, string>;
  template: Record<string, string>;
  value: Record<string, string>;
};

export type SettingsManifest = {
  manifestVersion: number;
  meta: {
    name: string;
    summary: string;
    boundSwiftSources: string[];
    boundRuntimeSources: string[];
  };
  health: Record<HealthTone, HealthRule>;
  credentialRouteKinds: CredentialRouteKind[];
  routeAvailability: Record<'configured' | 'available' | 'unavailable', RouteAvailabilityRule>;
  subscriptionCatalog: SubscriptionCatalogEntry[];
  themeCatalog: ThemeCatalogEntry[];
  appearanceProjection: AppearanceProjection;
  connectorToggleProjection: ConnectorToggleProjection;
  modelRouting: ModelRouting;
  providerCatalog: ProviderCatalogEntry[];
  /**
   * Human name for a stored credential FIELD, for the fields `providerCatalog`
   * does not already name through `secretField`. The runtime owns the field
   * vocabulary; the door owns the words (Doctrine 13). An unlisted field renders
   * as itself rather than being hidden — an unnamed credential is still one the
   * person holds, and hiding it would be a facade.
   */
  credentialLabels: Record<string, string>;
  providerIcons: Record<string, string>;
  connectorIcons: Record<string, string>;
  fallbackIcons: Record<
    | 'availabilitySource'
    | 'consoleCredential'
    | 'connectorError'
    | 'empty'
    | 'modelProvider'
    // The self-recovery control's glyph (ADR-0142). A browser-style refresh:
    // the person is REPLACING an authorization in place, not undoing one.
    | 'reauthorize',
    string
  >;
  rules: {
    workspace: {
      ready: { rowsFrom: string };
      gated: { pill: PillSpec };
    };
    connection: {
      connected: ConnectionRule;
      disconnected: ConnectionRule;
      unknown: ConnectionRule;
    };
  };
  appFamilyLabel: string;
  protocol: {
    actions: {
      signOut: string;
      connectProviderPrefix: string;
      connectSubscriptionPrefix: string;
      logoutSubscriptionPrefix: string;
      toggleConnectorPrefix: string;
      toggleCredentialProjectionPrefix: string;
      setThemePrefix: string;
      setAppearanceModePrefix: string;
      setSettingPrefix: string;
    };
  };
  copy: SettingsManifestCopy;
  sections: SettingsSectionSpec[];
};

/** Health tone → human label (mirrors Swift `ConstellationSettingsReadinessRow.label`). */
export function healthLabel(manifest: SettingsManifest, tone: HealthTone): string {
  return manifest.health[tone].label;
}

export function providerCatalog(manifest: SettingsManifest): ProviderCatalogEntry[] {
  return manifest.providerCatalog;
}

export function sectionByKey(manifest: SettingsManifest, key: string): SettingsSectionSpec | undefined {
  return manifest.sections.find((s) => s.key === key);
}

// --- modelRouting (R10) — reasoning-mode coherence read from the manifest -----

/** Raw reasoning-mode for a runtime provider id, or null if it isn't a raw family. */
export function reasoningModeForRuntimeProvider(
  manifest: SettingsManifest,
  runtimeProviderId: string,
): string | null {
  return (
    manifest.modelRouting.families.find((f) => f.runtimeProviderId === runtimeProviderId)?.reasoningMode ??
    null
  );
}

/** Every reasoning-mode the contract recognizes: each raw family + the fallback. */
export function allowedReasoningModes(manifest: SettingsManifest): string[] {
  return [
    ...manifest.modelRouting.families.map((f) => f.reasoningMode),
    manifest.modelRouting.fallbackReasoningMode,
  ];
}

/** The family's default model id for a reasoning-mode, or null for the fallback namespace. */
export function defaultModelForReasoningMode(
  manifest: SettingsManifest,
  reasoningMode: string,
): string | null {
  return manifest.modelRouting.families.find((f) => f.reasoningMode === reasoningMode)?.defaultModel ?? null;
}

/** Reasoning-mode a model id coheres with (R10), by family modelMatch; else the fallback.
 *
 * PREFIX, not substring (corrected 2026-08-20, ADR-0133 corrective pass). One
 * fact — "which family does this model id belong to" — has three
 * implementations: `model_routing.classify_model_family` (Python,
 * `startswith`), `ConstellationSettingsShell.swift` (`hasPrefix`), and this.
 * This one used `includes`, so a token could match anywhere in the id and the
 * door could classify a model into a different family than the engine did.
 * ADR-0133 widened both token lists (`fable`, `codex`), which widens exactly
 * the surface where the two semantics diverge — an id containing `opus` or
 * `codex` away from its start now classifies differently in two languages.
 * Prefix is the engine's meaning and the engine admits the turn, so prefix
 * wins. `test_the_manifest_families_are_in_lockstep_with_model_routing` pins
 * the token lists themselves.
 */
export function reasoningModeForModelId(manifest: SettingsManifest, modelId: string): string {
  const needle = modelId.toLowerCase();
  const match = manifest.modelRouting.families.find((f) =>
    f.modelMatch.some((token) => needle.startsWith(token.toLowerCase())),
  );
  return match?.reasoningMode ?? manifest.modelRouting.fallbackReasoningMode;
}
