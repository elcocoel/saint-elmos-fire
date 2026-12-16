export type DevLabId = string;

export type DevLabScenario<TRaw = unknown> = Readonly<{
  id: string;
  label: string;
  raw: TRaw;
}>;

export type DevLabSurfaceDefinition<TRaw = unknown, TFamily = unknown> = Readonly<{
  id: DevLabId;
  label: string;
  description: string;
  scenarios: readonly DevLabScenario<TRaw>[];
  family: TFamily;
}>;

export type DevLabCatalog<TSurface extends DevLabSurfaceDefinition = DevLabSurfaceDefinition> = Readonly<{
  surfaces: readonly TSurface[];
  byId: ReadonlyMap<string, TSurface>;
}>;

export class DevLabResolutionError extends Error {
  readonly surfaceId: string;
  readonly scenarioId?: string;

  constructor(message: string, surfaceId: string, scenarioId?: string) {
    super(message);
    this.name = "DevLabResolutionError";
    this.surfaceId = surfaceId;
    this.scenarioId = scenarioId;
  }
}

function assertIdentifier(value: string, kind: string, surfaceId: string): void {
  if (!value.trim()) {
    throw new DevLabResolutionError(`${kind} IDs must not be empty`, surfaceId);
  }
}

export function createDevLabCatalog<
  const TSurface extends DevLabSurfaceDefinition,
>(surfaces: readonly TSurface[]): DevLabCatalog<TSurface> {
  const byId = new Map<string, TSurface>();
  for (const surface of surfaces) {
    assertIdentifier(surface.id, "Surface", surface.id);
    if (byId.has(surface.id)) {
      throw new DevLabResolutionError(`Duplicate Dev Lab surface ID: ${surface.id}`, surface.id);
    }
    if (surface.scenarios.length === 0) {
      throw new DevLabResolutionError(
        `Dev Lab surface "${surface.id}" must declare at least one scenario`,
        surface.id,
      );
    }
    const scenarioIds = new Set<string>();
    for (const scenario of surface.scenarios) {
      assertIdentifier(scenario.id, "Scenario", surface.id);
      if (scenarioIds.has(scenario.id)) {
        throw new DevLabResolutionError(
          `Duplicate scenario "${scenario.id}" in Dev Lab surface "${surface.id}"`,
          surface.id,
          scenario.id,
        );
      }
      scenarioIds.add(scenario.id);
    }
    byId.set(surface.id, surface);
  }
  return Object.freeze({
    surfaces: Object.freeze([...surfaces]),
    byId,
  });
}

export function resolveDevLabSurface<
  TSurface extends DevLabSurfaceDefinition,
>(catalog: DevLabCatalog<TSurface>, surfaceId: string): TSurface {
  const surface = catalog.byId.get(surfaceId);
  if (!surface) {
    throw new DevLabResolutionError(`Unknown Dev Lab surface: ${surfaceId}`, surfaceId);
  }
  return surface;
}

export function resolveDevLabScenario<
  TSurface extends DevLabSurfaceDefinition,
>(
  catalog: DevLabCatalog<TSurface>,
  surfaceId: string,
  scenarioId: string,
): TSurface["scenarios"][number] {
  const surface = resolveDevLabSurface(catalog, surfaceId);
  const scenario = surface.scenarios.find((candidate) => candidate.id === scenarioId);
  if (!scenario) {
    throw new DevLabResolutionError(
      `Unknown scenario "${scenarioId}" for Dev Lab surface "${surfaceId}"`,
      surfaceId,
      scenarioId,
    );
  }
  return scenario;
}
