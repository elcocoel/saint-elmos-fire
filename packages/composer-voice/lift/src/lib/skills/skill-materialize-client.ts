// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
/**
 * Client transport for the real materialize step of the Skills panel install
 * flow. Calls the Fire-local proxy (`/api/skills/materialize?endpoint=`),
 * which forwards to the SELECTED AGENT's own engine (not the cloud harness —
 * see skill-catalog-client.ts for that origin). Every response is validated;
 * a malformed payload is a typed failure, never a silently fabricated success.
 */

export type MaterializedFile = { path: string; sha256?: string };

export type SkillMaterializeReceipt = {
  handle: string;
  runtime: string;
  provider: string;
  materialized: boolean;
  files: MaterializedFile[];
  desiredSetSha: string;
  mountable: boolean;
  mountReason: string;
};

export class SkillMaterializeHttpError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'SkillMaterializeHttpError';
    this.status = status;
    this.code = code;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringArray(value: unknown): MaterializedFile[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => v as Record<string, unknown>)
    .filter((v) => record(v) && typeof v.path === 'string')
    .map((v) => ({
      path: v.path as string,
      sha256: typeof v.sha256 === 'string' ? v.sha256 : undefined,
    }));
}

function receipt(value: unknown): SkillMaterializeReceipt | null {
  if (!record(value)) return null;
  if (
    typeof value.handle !== 'string'
    || typeof value.runtime !== 'string'
    || typeof value.provider !== 'string'
    || typeof value.materialized !== 'boolean'
    || typeof value.desiredSetSha !== 'string'
    || typeof value.mountable !== 'boolean'
    || typeof value.mountReason !== 'string'
  ) {
    return null;
  }
  return {
    handle: value.handle,
    runtime: value.runtime,
    provider: value.provider,
    materialized: value.materialized,
    files: stringArray(value.files),
    desiredSetSha: value.desiredSetSha,
    mountable: value.mountable,
    mountReason: value.mountReason,
  };
}

/**
 * Trigger the real fetch/unseal/verify/render chain for one skill handle on
 * `endpoint`'s (the selected agent's) actual runtime, and return the honest
 * result. Throws {@link SkillMaterializeHttpError} on a non-2xx response.
 */
export async function requestSkillMaterialize(
  endpoint: string,
  handle: string,
  runtime: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SkillMaterializeReceipt> {
  const response = await fetchImpl(
    `/api/skills/materialize?endpoint=${encodeURIComponent(endpoint)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ handle, runtime }),
    },
  );
  const body = await response.json().catch(() => ({ error: 'Invalid response from the agent runtime.' }));
  if (!response.ok) {
    const message = record(body) && typeof body.error === 'string' ? body.error : `Materialize failed (${response.status}).`;
    const code = record(body) && typeof body.code === 'string' ? body.code : undefined;
    throw new SkillMaterializeHttpError(response.status, message, code);
  }
  const parsed = receipt(body);
  if (!parsed) {
    throw new SkillMaterializeHttpError(502, 'Materialize returned an invalid receipt.');
  }
  return parsed;
}

export function describeSkillMaterializeError(error: unknown): string {
  if (error instanceof SkillMaterializeHttpError) {
    if (error.status === 401 || error.status === 403) return 'Not authorized to sync skills for this agent.';
    if (error.status === 503 && error.code === 'private_runtime_unavailable') {
      return `Could not verify this account's skill runtime: ${error.message}`;
    }
    return error.message;
  }
  return error instanceof Error ? error.message : 'Materialize failed.';
}
