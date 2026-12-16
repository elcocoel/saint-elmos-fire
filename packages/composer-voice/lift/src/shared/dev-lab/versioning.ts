export type DevLabContentDigest = `sha256:${string}`;

export type DevLabAssetVersion = Readonly<{
  id: string;
  label: string;
  implementation: Readonly<{
    digest: DevLabContentDigest;
    entrypoint: string;
  }>;
  presentation: Readonly<{
    digest: DevLabContentDigest;
    profileId: string;
  }>;
  source: Readonly<{
    revision: string;
    paths: readonly string[];
  }>;
}>;

export type DevLabVersionCatalog<TVersion extends DevLabAssetVersion = DevLabAssetVersion> = Readonly<{
  versions: readonly TVersion[];
  byId: Readonly<Record<string, TVersion>>;
  productionVersionId: string;
}>;

export type DevLabVersionSelection = Readonly<{
  selectedVersionId: string;
  history: readonly string[];
}>;

export class DevLabVersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DevLabVersionError";
  }
}

const CONTENT_DIGEST = /^sha256:[a-f0-9]{64}$/;
const SOURCE_REVISION = /^[a-f0-9]{40,64}$/;

export function isDevLabContentDigest(value: string): value is DevLabContentDigest {
  return CONTENT_DIGEST.test(value);
}

function requireValue(value: string, label: string, versionId: string): void {
  if (!value.trim()) {
    throw new DevLabVersionError(`${label} must not be empty for Dev Lab version "${versionId}"`);
  }
}

function validateVersion(version: DevLabAssetVersion): void {
  requireValue(version.id, "Version ID", version.id);
  requireValue(version.label, "Version label", version.id);
  requireValue(version.implementation.entrypoint, "Implementation entrypoint", version.id);
  requireValue(version.presentation.profileId, "Presentation profile ID", version.id);
  if (!isDevLabContentDigest(version.implementation.digest)) {
    throw new DevLabVersionError(`Implementation digest must be content-addressed for Dev Lab version "${version.id}"`);
  }
  if (!isDevLabContentDigest(version.presentation.digest)) {
    throw new DevLabVersionError(`Presentation digest must be content-addressed for Dev Lab version "${version.id}"`);
  }
  if (!SOURCE_REVISION.test(version.source.revision)) {
    throw new DevLabVersionError(`Source revision must be an immutable Git object ID for Dev Lab version "${version.id}"`);
  }
  if (version.source.paths.length === 0 || version.source.paths.some((path) => !path.trim())) {
    throw new DevLabVersionError(`Source paths must identify the implementation of Dev Lab version "${version.id}"`);
  }
}

function freezeVersion<TVersion extends DevLabAssetVersion>(version: TVersion): TVersion {
  return Object.freeze({
    ...version,
    implementation: Object.freeze({ ...version.implementation }),
    presentation: Object.freeze({ ...version.presentation }),
    source: Object.freeze({
      ...version.source,
      paths: Object.freeze([...version.source.paths]),
    }),
  }) as TVersion;
}

export function createDevLabVersionCatalog<
  const TVersion extends DevLabAssetVersion,
>(
  versions: readonly TVersion[],
  binding: Readonly<{ productionVersionId: string }>,
): DevLabVersionCatalog<TVersion> {
  if (versions.length === 0) {
    throw new DevLabVersionError("A Dev Lab version catalog must contain at least one version");
  }
  const mutableById = Object.create(null) as Record<string, TVersion>;
  const frozenVersions: TVersion[] = [];
  for (const version of versions) {
    validateVersion(version);
    if (Object.prototype.hasOwnProperty.call(mutableById, version.id)) {
      throw new DevLabVersionError(`Duplicate Dev Lab version ID: ${version.id}`);
    }
    const frozenVersion = freezeVersion(version);
    mutableById[version.id] = frozenVersion;
    frozenVersions.push(frozenVersion);
  }
  if (!Object.prototype.hasOwnProperty.call(mutableById, binding.productionVersionId)) {
    throw new DevLabVersionError(`Production Dev Lab version is not registered: ${binding.productionVersionId}`);
  }
  return Object.freeze({
    versions: Object.freeze(frozenVersions),
    byId: Object.freeze(mutableById),
    productionVersionId: binding.productionVersionId,
  });
}

export function resolveDevLabVersion<TVersion extends DevLabAssetVersion>(
  catalog: DevLabVersionCatalog<TVersion>,
  versionId: string,
): TVersion {
  const version = catalog.byId[versionId];
  if (!version) {
    throw new DevLabVersionError(`Unknown Dev Lab version: ${versionId}`);
  }
  return version;
}

function freezeSelection(
  selectedVersionId: string,
  history: readonly string[],
): DevLabVersionSelection {
  return Object.freeze({
    selectedVersionId,
    history: Object.freeze([...history]),
  });
}

export function createDevLabVersionSelection(
  catalog: DevLabVersionCatalog,
  initialVersionId = catalog.productionVersionId,
): DevLabVersionSelection {
  resolveDevLabVersion(catalog, initialVersionId);
  return freezeSelection(initialVersionId, []);
}

export function selectDevLabVersion(
  catalog: DevLabVersionCatalog,
  selection: DevLabVersionSelection,
  nextVersionId: string,
): DevLabVersionSelection {
  resolveDevLabVersion(catalog, nextVersionId);
  if (selection.selectedVersionId === nextVersionId) return selection;
  return freezeSelection(nextVersionId, [...selection.history, selection.selectedVersionId]);
}

export function rollbackDevLabVersionSelection(
  catalog: DevLabVersionCatalog,
  selection: DevLabVersionSelection,
): DevLabVersionSelection {
  const previousVersionId = selection.history.at(-1);
  if (previousVersionId === undefined) return selection;
  resolveDevLabVersion(catalog, previousVersionId);
  return freezeSelection(previousVersionId, selection.history.slice(0, -1));
}

export function compareDevLabVersions(
  left: DevLabAssetVersion,
  right: DevLabAssetVersion,
): Readonly<{
  implementationChanged: boolean;
  presentationChanged: boolean;
  sourceRevisionChanged: boolean;
}> {
  return Object.freeze({
    implementationChanged: left.implementation.digest !== right.implementation.digest,
    presentationChanged: left.presentation.digest !== right.presentation.digest,
    sourceRevisionChanged: left.source.revision !== right.source.revision,
  });
}
