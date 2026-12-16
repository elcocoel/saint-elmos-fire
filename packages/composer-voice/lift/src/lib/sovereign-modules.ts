export type SovereignModuleId = string;

export type SovereignModuleFamily<
  TModules extends Readonly<Record<SovereignModuleId, unknown>>,
> = Readonly<{
  id: string;
  production: SovereignModuleId;
  modules: TModules;
}>;

type SovereignModuleFamilyInput<TModules extends Readonly<Record<SovereignModuleId, unknown>>> = {
  id: string;
  production: SovereignModuleId;
  modules: TModules;
};

export class SovereignModuleResolutionError extends Error {
  readonly familyId: string;
  readonly moduleId: string;

  constructor(message: string, familyId: string, moduleId: string) {
    super(message);
    this.name = 'SovereignModuleResolutionError';
    this.familyId = familyId;
    this.moduleId = moduleId;
  }
}

function hasModule(
  modules: Readonly<Record<SovereignModuleId, unknown>>,
  moduleId: SovereignModuleId,
): boolean {
  return Object.prototype.hasOwnProperty.call(modules, moduleId);
}

export function defineSovereignModuleFamily<
  const TModules extends Readonly<Record<SovereignModuleId, unknown>>,
>(input: SovereignModuleFamilyInput<TModules>): SovereignModuleFamily<TModules> {
  if (!input.id.trim()) {
    throw new SovereignModuleResolutionError(
      'Sovereign module family IDs must not be empty',
      input.id,
      input.production,
    );
  }

  const moduleIds = Object.keys(input.modules);
  const emptyModuleId = moduleIds.find((moduleId) => !moduleId.trim());
  if (emptyModuleId !== undefined) {
    throw new SovereignModuleResolutionError(
      `Sovereign module family "${input.id}" contains an empty module ID`,
      input.id,
      emptyModuleId,
    );
  }
  if (!input.production.trim() || !hasModule(input.modules, input.production)) {
    throw new SovereignModuleResolutionError(
      `Production module "${input.production}" is not defined in sovereign module family "${input.id}"`,
      input.id,
      input.production,
    );
  }

  return Object.freeze({
    id: input.id,
    production: input.production,
    modules: Object.freeze({ ...input.modules }) as TModules,
  });
}

export function listSovereignModuleIds<
  TModules extends Readonly<Record<SovereignModuleId, unknown>>,
>(family: SovereignModuleFamily<TModules>): readonly (keyof TModules & string)[] {
  return Object.freeze(Object.keys(family.modules)) as readonly (keyof TModules & string)[];
}

export function resolveProductionModule<
  TModules extends Readonly<Record<SovereignModuleId, unknown>>,
>(family: SovereignModuleFamily<TModules>): TModules[keyof TModules] {
  return family.modules[family.production] as TModules[keyof TModules];
}

export function resolveLabModule<
  TModules extends Readonly<Record<SovereignModuleId, unknown>>,
>(family: SovereignModuleFamily<TModules>, requested: SovereignModuleId): TModules[keyof TModules] {
  if (!hasModule(family.modules, requested)) {
    throw new SovereignModuleResolutionError(
      `Module "${requested}" is not defined in sovereign module family "${family.id}"`,
      family.id,
      requested,
    );
  }
  return family.modules[requested] as TModules[keyof TModules];
}

export function resolveOptionalLabModuleId<
  TModules extends Readonly<Record<SovereignModuleId, unknown>>,
>(
  family: SovereignModuleFamily<TModules>,
  requested: SovereignModuleId | undefined,
  fallback: keyof TModules & string,
): keyof TModules & string {
  if (requested === undefined) return fallback;
  resolveLabModule(family, requested);
  return requested as keyof TModules & string;
}
