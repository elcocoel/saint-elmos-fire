import {
  DevLabVersionError,
  isDevLabContentDigest,
  resolveDevLabVersion,
  type DevLabAssetVersion,
  type DevLabContentDigest,
  type DevLabVersionCatalog,
  type DevLabVersionSelection,
} from "./versioning";

export type DevLabSystemVersion = Readonly<{
  id: DevLabContentDigest;
  label: string;
  presentation: Readonly<{
    digest: DevLabContentDigest;
    profileId: string;
  }>;
  familyVersions: Readonly<Record<string, string>>;
}>;

export type DevLabSystemCatalog = Readonly<{
  families: Readonly<Record<string, DevLabVersionCatalog>>;
  versions: readonly DevLabSystemVersion[];
  byId: Readonly<Record<string, DevLabSystemVersion>>;
  productionVersionId: DevLabContentDigest;
}>;

function own(record: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function sortedKeys(record: Readonly<Record<string, unknown>>): readonly string[] {
  return Object.freeze(Object.keys(record).sort());
}

function freezeSystemVersion(version: DevLabSystemVersion): DevLabSystemVersion {
  return Object.freeze({
    ...version,
    presentation: Object.freeze({ ...version.presentation }),
    familyVersions: Object.freeze({ ...version.familyVersions }),
  });
}

function validateSystemVersion(
  families: Readonly<Record<string, DevLabVersionCatalog>>,
  version: DevLabSystemVersion,
): void {
  if (!isDevLabContentDigest(version.id)) {
    throw new DevLabVersionError(`System version IDs must be content-addressed: ${version.id}`);
  }
  if (!version.label.trim()) {
    throw new DevLabVersionError(`System version labels must not be empty: ${version.id}`);
  }
  if (!isDevLabContentDigest(version.presentation.digest)) {
    throw new DevLabVersionError(`System presentation digests must be content-addressed: ${version.id}`);
  }
  if (!version.presentation.profileId.trim()) {
    throw new DevLabVersionError(`System presentation profile IDs must not be empty: ${version.id}`);
  }

  const expectedFamilyIds = sortedKeys(families);
  const boundFamilyIds = sortedKeys(version.familyVersions);
  if (
    expectedFamilyIds.length !== boundFamilyIds.length
    || expectedFamilyIds.some((familyId, index) => familyId !== boundFamilyIds[index])
  ) {
    throw new DevLabVersionError(
      `System version "${version.id}" must bind exactly the registered family set`,
    );
  }

  for (const familyId of expectedFamilyIds) {
    const family = families[familyId];
    const assetVersionId = version.familyVersions[familyId];
    if (!family || !assetVersionId) {
      throw new DevLabVersionError(
        `System version "${version.id}" is missing family binding "${familyId}"`,
      );
    }
    const asset = resolveDevLabVersion(family, assetVersionId);
    if (
      asset.presentation.profileId !== version.presentation.profileId
      || asset.presentation.digest !== version.presentation.digest
    ) {
      throw new DevLabVersionError(
        `Family "${familyId}" diverges from system presentation identity in version "${version.id}"`,
      );
    }
  }
}

export function createDevLabSystemCatalog(
  familyCatalogs: Readonly<Record<string, DevLabVersionCatalog>>,
  versions: readonly DevLabSystemVersion[],
  binding: Readonly<{ productionVersionId: DevLabContentDigest }>,
): DevLabSystemCatalog {
  const familyIds = Object.keys(familyCatalogs);
  if (familyIds.length === 0) {
    throw new DevLabVersionError("A Dev Lab system catalog must contain at least one family");
  }
  const mutableFamilies = Object.create(null) as Record<string, DevLabVersionCatalog>;
  for (const familyId of familyIds) {
    if (!familyId.trim()) {
      throw new DevLabVersionError("Dev Lab system family IDs must not be empty");
    }
    const family = familyCatalogs[familyId];
    if (!family) {
      throw new DevLabVersionError(`Missing Dev Lab family catalog: ${familyId}`);
    }
    mutableFamilies[familyId] = family;
  }
  const families = Object.freeze(mutableFamilies);

  if (versions.length === 0) {
    throw new DevLabVersionError("A Dev Lab system catalog must contain at least one system version");
  }
  const mutableById = Object.create(null) as Record<string, DevLabSystemVersion>;
  const frozenVersions: DevLabSystemVersion[] = [];
  for (const version of versions) {
    validateSystemVersion(families, version);
    if (own(mutableById, version.id)) {
      throw new DevLabVersionError(`Duplicate Dev Lab system version ID: ${version.id}`);
    }
    const frozenVersion = freezeSystemVersion(version);
    mutableById[version.id] = frozenVersion;
    frozenVersions.push(frozenVersion);
  }
  if (!own(mutableById, binding.productionVersionId)) {
    throw new DevLabVersionError(
      `Production Dev Lab system version is not registered: ${binding.productionVersionId}`,
    );
  }

  return Object.freeze({
    families,
    versions: Object.freeze(frozenVersions),
    byId: Object.freeze(mutableById),
    productionVersionId: binding.productionVersionId,
  });
}

export function resolveDevLabSystemVersion(
  catalog: DevLabSystemCatalog,
  versionId: string,
): DevLabSystemVersion {
  const version = catalog.byId[versionId];
  if (!version) {
    throw new DevLabVersionError(`Unknown Dev Lab system version: ${versionId}`);
  }
  return version;
}

export function resolveDevLabSystemAssetVersion(
  catalog: DevLabSystemCatalog,
  systemVersionId: string,
  familyId: string,
): DevLabAssetVersion {
  const family = catalog.families[familyId];
  if (!family) {
    throw new DevLabVersionError(`Unknown Dev Lab system family: ${familyId}`);
  }
  const systemVersion = resolveDevLabSystemVersion(catalog, systemVersionId);
  const assetVersionId = systemVersion.familyVersions[familyId];
  if (!assetVersionId) {
    throw new DevLabVersionError(
      `System version "${systemVersionId}" does not bind family "${familyId}"`,
    );
  }
  return resolveDevLabVersion(family, assetVersionId);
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

export function createDevLabSystemVersionSelection(
  catalog: DevLabSystemCatalog,
  initialVersionId = catalog.productionVersionId,
): DevLabVersionSelection {
  resolveDevLabSystemVersion(catalog, initialVersionId);
  return freezeSelection(initialVersionId, []);
}

export function selectDevLabSystemVersion(
  catalog: DevLabSystemCatalog,
  selection: DevLabVersionSelection,
  nextVersionId: string,
): DevLabVersionSelection {
  resolveDevLabSystemVersion(catalog, nextVersionId);
  if (selection.selectedVersionId === nextVersionId) return selection;
  return freezeSelection(nextVersionId, [...selection.history, selection.selectedVersionId]);
}

export function rollbackDevLabSystemVersionSelection(
  catalog: DevLabSystemCatalog,
  selection: DevLabVersionSelection,
): DevLabVersionSelection {
  const previousVersionId = selection.history.at(-1);
  if (previousVersionId === undefined) return selection;
  resolveDevLabSystemVersion(catalog, previousVersionId);
  return freezeSelection(previousVersionId, selection.history.slice(0, -1));
}
