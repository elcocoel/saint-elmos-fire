// Run in the installed Orca binary's Node mode. Orca owns the lock, backup, and database writes.
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { Worker } = require('node:worker_threads');

const { bundleExports } = require('./orca_bundle_exports.cjs');

// Orca's own profile code, found by the names it exports (orca_bundle_exports.cjs), never by Orca's version.
// Whatever this Orca doesn't provide ends the run with exit 3 and the names on stdout; nothing is guessed.
class Missing extends Error {
  constructor(names) {
    super('Orca does not provide ' + names.join(', '));
    this.names = names;
  }
}

const located = {};  // export name -> the file it came from, for --check-bundle

function lookup(resources) {
  const out = path.join(resources, 'app.asar.unpacked/out');
  const { find, inChunks, missing, found } = bundleExports(out);
  const done = value => {
    if (missing.length) throw new Missing([...missing]);
    Object.assign(located, found);
    return value;
  };
  return { out, find, inChunks, missing, done };
}

function bundle(resources) {
  const { out, find, missing, done } = lookup(resources);
  // 1.4.282 keeps these in subfolders of persistence/profile-state; 1.4.255 kept them at its top.
  const state = (folder, file, name) => find(name, [
    `main/persistence/profile-state/${folder}/${file}`, `main/persistence/profile-state/${file}`]);
  // Orca's writeProfileStateBackup validates the staged SQLite snapshot before publishing it. It lives in a
  // content-hashed chunk under a minified name: the chunk's one async export is the backup job.
  const chunks = path.join(out, 'main/chunks');
  let backup;
  try {
    const jobs = fs.readdirSync(chunks).filter(file => /^profile-state-backup-job-[\w-]+\.js$/.test(file));
    const found = jobs.length === 1 ? Object.values(require(path.join(chunks, jobs[0])))
      .filter(value => value?.constructor?.name === 'AsyncFunction') : [];
    if (found.length === 1) [backup, located['profile-state backup job']] = [found[0], 'main/chunks/' + jobs[0]];
  } catch {}
  // 1.4.291 ships the same job only as a worker of its own, beside the writer worker: the same request, {ok} back.
  const job = path.join(resources, 'orcad-template/profile-state-backup-worker-entry.js');
  if (!backup && fs.existsSync(job)) {
    [backup, located['profile-state backup job']] = [request => backupOnWorker(job, request),
      'orcad-template/profile-state-backup-worker-entry.js'];
  }
  if (!backup) missing.push('profile-state backup job');
  const writer = path.join(resources, 'orcad-template/profile-state-writer-worker-entry.js');
  try { fs.accessSync(writer, fs.constants.R_OK); } catch { missing.push('profile-state writer worker'); }
  return done({
    writer,
    backup,
    lock: state('access', 'profile-state-access', 'acquireProfileStateMaintenance'),
    active: state('offline-access', 'profile-state-active-location', 'getActiveProfileStateLocation'),
    read: state('documents', 'profile-state-domain-reader', 'readProfileStateDomains'),
    backupId: state('backup', 'profile-state-backup-path', 'createProfileStateDatabaseBackupId'),
    backupPath: state('backup', 'profile-state-backup-path', 'profileStateDatabaseBackupPath'),
  });
}

async function backupOnWorker(file, request) {
  const worker = new Worker(file, { workerData: request, execArgv: [] });
  try {
    const [reply] = await Promise.race([once(worker, 'message'),
      once(worker, 'exit').then(() => { throw new Error('Orca backup exited early'); })]);
    if (reply?.ok !== true) throw new Error('Orca backup failed');
  } finally {
    await worker.terminate();
  }
}

const sshDomains = ['sshTargets', 'deletedSshConfigAliases', 'retiredWorktreeNamesByNamespace'];

function read(native, databaseFile, profileId, ssh = false) {
  const snapshot = native.read(databaseFile, profileId, ssh ? ['settings', ...sshDomains] : ['settings']);
  const settings = snapshot.values?.get('settings');
  if (snapshot.kind !== 'values' || !settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Orca settings document is unavailable');
  }
  return { settings, revision: snapshot.revision, extra: Object.fromEntries(
    sshDomains.filter(key => snapshot.values.has(key)).map(key => [key, snapshot.values.get(key)])) };

}

// Orca's retired-name merge, for an Orca that keeps it inside the app (1.4.291): the higher watermark and every name.
// Orca's own also folds finished name tiers into the watermark, which needs its creature list; without that fold the
// same names still count as retired.
function mergeRetiredNames(base, incoming) {
  return { exhaustedTiers: Math.max(base.exhaustedTiers, incoming.exhaustedTiers),
    names: [...new Set([...base.names, ...incoming.names])] };
}

// updateSettings uses these pure functions. Orca publishes them by name under out/shared; 1.4.329 has five of them only
// in the chunk its profile reader loads too, under shortened names. Each is known there by its own text and its answer.
const CHUNKED = {
  normalizeSourceControlAiSettings: [/^function [\w$]+\([\w$]+,[\w$]+\)\{[^]*instructionsByOperation[^]*launchActionDefaults/,
    call => call(undefined, undefined).actions.fixChecks.commandInputTemplate === '{basePrompt}'],
  legacyPromptFromCommandTemplate: [/^function [\w$]+\([\w$]+,[\w$]+\)\{[^{}]*\{basePrompt\}[^{}]*\.startsWith\([^{}]*\{basePrompt\}[^{}]*\}$/,
    call => call('{basePrompt}\n\nShort', 'old') === 'Short' && call('{basePrompt}', 'old') === 'old'],
  hasActionAgentRecipe: [/^function [\w$]+\(([\w$]+)\)\{return Object\.hasOwn\(\1,[`'"]agentId[`'"]\)\}$/,
    call => call({ agentId: null }) && !call({})],
  listCommitMessageAgentCapabilities: [/^function [\w$]+\([\w$]+\)\{return [^;{}]*[`'"]conversationName[`'"][^;{}]*\.map\([^;{}]*\}$/,
    call => call('commitMessage').every(agent => agent.id && agent.defaultModelId && Array.isArray(agent.models))],
  getCommitMessageAgentSpec: [/^function [\w$]+\(([\w$]+)\)\{return [\w$]+\[\1\]\}$/,
    call => call('claude').id === 'claude' && Array.isArray(call('claude').modelFlag)],
};

function recipeCodec(resources) {
  const { find, inChunks, missing, done } = lookup(resources);
  let chunk;
  const chunked = name => (chunk ??= inChunks(['instructionsByOperation', '{basePrompt}', 'modelFlag']))(name, ...CHUNKED[name]);
  const shared = (name, place) => find(name, [place], undefined, chunked);
  const recipes = 'shared/source-control/ai/recipes/source-control-ai-command-template';
  const specs = 'shared/source-control/ai/generation/commit-message-agent-spec';
  const codec = {
    normalize: shared('normalizeSourceControlAiSettings', 'shared/source-control/ai/settings/source-control-ai-settings'),
    legacyPrompt: shared('legacyPromptFromCommandTemplate', recipes),
    hasAgent: shared('hasActionAgentRecipe', recipes),
    catalog: shared('listCommitMessageAgentCapabilities', specs),
    agentSpec: shared('getCommitMessageAgentSpec', specs),
    tokenize: find('tokenizeCustomCommandTemplate', ['shared/source-control/ai/generation/commit-message-prompt']),
    occurrence: find('findOptionOccurrence', ['shared/cli/command-option-occurrence', 'shared/command-option-occurrence']),
    terminator: find('agentArgTerminatorIndex', ['shared/agent-session/options/launch/agent-session-option-agent-args',
      'shared/agent-session/options/agent-session-option-agent-args']),
    merge: find('mergeRetiredNameRegistries', ['shared/worktree/retired-name-registry'], undefined,
      () => mergeRetiredNames),
  };
  let defaults;
  try { defaults = codec.normalize?.(undefined, undefined); } catch {}
  if (codec.normalize && defaults?.actions?.fixChecks?.commandInputTemplate !== '{basePrompt}') {
    missing.push('normalizeSourceControlAiSettings (its defaults changed)');
  }
  return done(codec);
}

function recipeModels(codec) {
  return Object.fromEntries(codec.catalog().map(spec => [spec.id, {
    label: spec.label,
    defaultModel: spec.defaultModelId,
    models: spec.models.map(model => ({ value: model.id, label: model.label,
      efforts: (model.thinkingLevels ?? []).map(level => ({ value: level.id, label: level.label })),
      ...(model.defaultThinkingLevel ? { defaultEffort: model.defaultThinkingLevel } : {}) })),
  }]));
}

function normalizedSettings(settings, codec) {
  // JSON is the writer protocol. Strip undefined members as the profile serializer does.
  return { ...settings, sourceControlAi: JSON.parse(JSON.stringify(
    codec.normalize(settings.sourceControlAi, settings.commitMessageAi))) };
}

// Text-model choices supersede proven model flags. Keep unrelated spelling, quoting and operands intact.
function removeModelFlag(raw, agent, codec) {
  const spec = codec.agentSpec(agent);
  const parsed = codec.tokenize(raw);
  if (!spec || !parsed.ok) return raw;
  const required = parsed.tokens.filter(token => codec.terminator(agent, [token, '--']) === 2);
  const valueOptions = [...required, ...spec.modelFlag.flatMap(flag => flag.aliases),
    ...spec.effortFlag.flatMap(flag => flag.aliases)];
  if (agent === 'kimi') valueOptions.push('--prompt', '-p', '--model', '-m', '--output-format',
    '--skills-dir', '--agent', '--agent-file', '--add-dir');
  const spans = new Map();
  for (const flag of spec.modelFlag) {
    let cursor = 0;
    while (cursor < parsed.tokens.length) {
      const found = codec.occurrence(parsed.tokens, flag.aliases, true, valueOptions, cursor);
      if (!found) break;
      cursor = found.index + found.consumed;
      const assignment = found.value?.indexOf('=') ?? -1;
      if (flag.configKey && (assignment < 0 || found.value.slice(0, assignment).trim() !== flag.configKey ||
          !found.value.slice(assignment + 1).trim())) continue;
      const parts = parsed.spans.slice(found.index, cursor);
      if (found.value && parts.every(part => !part.divergesFromShell)) spans.set(parts[0].start, parts.at(-1).end);
    }
  }
  for (const [start, end] of [...spans].sort((a, b) => b[0] - a[0])) raw = raw.slice(0, start) + raw.slice(end);
  return spans.size ? raw.trim() : raw;
}

function syncRecipeCompatibility(settings, previous, codec, textModels) {
  for (const { action, agent } of textModels) {
    const recipe = settings.sourceControlAi.actions[action];
    if (typeof recipe?.agentArgs === 'string') recipe.agentArgs = removeModelFlag(recipe.agentArgs, agent, codec);
  }
  const input = settings.sourceControlAi;
  const defaults = codec.normalize(undefined, undefined);
  for (const action of ['commitMessage', 'pullRequest', 'branchName']) {
    const template = defaults.actions[action].commandInputTemplate;
    if (input.actions?.[action]?.commandInputTemplate === template &&
        previous.actions?.[action]?.commandInputTemplate !== template &&
        input.instructionsByOperation?.[action] === previous.instructionsByOperation?.[action]) {
      input.instructionsByOperation = { ...input.instructionsByOperation, [action]: '' };
    }
  }
  const ai = normalizedSettings(settings, codec).sourceControlAi;
  const commit = ai.actions.commitMessage;
  const choice = ai.modelOverridesByOperation?.commitMessage;
  const hosts = structuredClone(ai.selectedModelByAgentByHost ?? {});
  for (const [host, models] of Object.entries(choice?.selectedModelByAgentByHost ?? {})) {
    hosts[host] = { ...hosts[host], ...models };
  }
  // Orca's projectSourceControlAiToLegacyCommitMessageAi keeps rollback readers in sync.
  settings.commitMessageAi = {
    enabled: ai.enabled, agentId: codec.hasAgent(commit) ? commit.agentId : ai.agentId,
    selectedModelByAgent: { ...ai.selectedModelByAgent, ...choice?.selectedModelByAgent },
    selectedModelByAgentByHost: hosts, discoveredModelsByAgent: ai.discoveredModelsByAgent ?? {},
    discoveredModelsByAgentByHost: ai.discoveredModelsByAgentByHost ?? {},
    selectedThinkingByModel: { ...ai.selectedThinkingByModel, ...choice?.selectedThinkingByModel },
    customPrompt: codec.legacyPrompt(commit.commandInputTemplate,
      ai.instructionsByOperation.commitMessage ?? settings.commitMessageAi?.customPrompt),
    customAgentCommand: ai.customAgentCommand,
  };
  settings.sourceControlAi = ai;
}

function select(settings, keys) {
  return Object.fromEntries(keys.flatMap(key => {
    let value = settings;
    for (const part of key.split('.')) {
      if (!value || !Object.hasOwn(value, part)) return [];
      value = value[part];
    }
    return [[key, value]];
  }));
}

function replace(settings, key, value) {
  const parts = key.split('.');
  const leaf = parts.pop();
  for (const part of parts) {
    if (settings[part] === undefined) settings[part] = {};
    if (!settings[part] || typeof settings[part] !== 'object' || Array.isArray(settings[part])) {
      throw new Error('Orca settings have an unexpected structure');
    }
    settings = settings[part];
  }
  if (value === null) delete settings[leaf];
  else settings[leaf] = value;
}

// Match SshConnectionStore.updateTarget and the store's retirement-namespace migration.
function editSshTargets(resources, extra, updated) {
  if (!Array.isArray(updated) || updated.length !== extra.sshTargets?.length) throw new Error('Unexpected SSH target count');
  const { merge } = recipeCodec(resources);
  const retired = extra.retiredWorktreeNamesByNamespace;
  const identity = row => 'ssh:' + [row.host?.trim().toLowerCase(), row.port, row.username?.trim().toLowerCase()].join('|');
  const aliases = new Set(extra.deletedSshConfigAliases ?? []);
  for (const [index, row] of updated.entries()) {
    const previous = extra.sshTargets[index];
    if (isDeepStrictEqual(previous, row)) continue;
    if (row.id !== previous.id || row.id.startsWith('runtime-ssh-') || ['owner', 'orcadOwner', 'orcadFence', 'orcadProvisioning'].some(key => Object.hasOwn(previous, key))) throw new Error('Orca owns this runtime target');
    const alias = (row.configHost ?? row.label).trim().toLowerCase();
    for (const item of aliases) if (item.trim().toLowerCase() === alias) aliases.delete(item);
    const old = identity(previous), next = identity(row);
    if (!retired || old === next) continue;
    for (const key of Object.keys(retired).filter(key => key.startsWith(old + ':'))) {
      const target = next + key.slice(old.length);
      const sourceNames = retired[key];
      const destination = retired[target] ? merge(retired[target], sourceNames) : sourceNames;
      delete retired[key];
      retired[key] = sourceNames;
      delete retired[target];
      retired[target] = destination;
    }
    for (const key of Object.keys(retired).slice(0, Math.max(0, Object.keys(retired).length - 256))) delete retired[key];
  }
  if (extra.deletedSshConfigAliases) extra.deletedSshConfigAliases = [...aliases];
  extra.sshTargets = updated;
}

async function write(native, location, revision, replacements) {
  const worker = new Worker(native.writer, {
    workerData: { databasePath: location.databaseFile, profileId: location.profileId, revision },
    execArgv: [],
  });
  const exit = once(worker, 'exit');
  // Reuse a single exit listener across the three protocol messages.
  exit.catch(() => {});
  async function message(id, request) {
    const answer = once(worker, 'message');
    if (request) worker.postMessage({ id, ...request });
    const [reply] = await Promise.race([answer, exit.then(() => { throw new Error('Orca writer exited early'); })]);
    if (reply.id !== id || reply.ok !== true) throw new Error('Orca writer refused the settings document');
    return reply.revision;
  }
  try {
    await message(0);
    const committed = await message(1, {
      command: 'write-domains', replacements,
    });
    await message(2, { command: 'close', refreshLegacyDocuments: false });
    const [code] = await exit;
    if (code !== 0) throw new Error('Orca writer failed on exit');
    return committed;
  } finally {
    await worker.terminate();
  }
}

async function main() {
  const [, , resources, root, action] = process.argv;
  if (action === '--recipe-models') return { status: 'ok', agents: recipeModels(recipeCodec(resources)) };
  const native = bundle(resources);
  if (action === '--check-bundle') { recipeCodec(resources); return { status: 'ok', found: located }; }
  if (action !== 'read' && action !== 'apply') throw new Error('Unknown Orca settings operation');
  const { keys, profileId, expected, expectedKeys = keys, changes, textModels = [] } = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (!Array.isArray(keys) || !keys.length || keys.some(key =>
    typeof key !== 'string' || !/^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/.test(key)
      || key.split('.').includes('constructor'))) throw new Error('Invalid Orca settings keys');
  if (action === 'apply' && !isDeepStrictEqual(Object.keys(changes), keys)) throw new Error('Invalid Orca settings batch');
  const profileRoot = fs.realpathSync(root);
  const lock = action === 'apply' ? native.lock(profileRoot) : null;
  try {
    const location = native.active(profileRoot);
    if (!location || (lock && location.profileId !== profileId)) return { status: 'stale' };
    if (lock) lock.assertProfile(location.profileId, location.dataFile, location.databaseFile);
    if (!fs.lstatSync(location.databaseFile).isFile()) throw new Error('Orca profile database is unavailable');
    const ssh = expectedKeys.includes('sshTargets') || keys.includes('sshTargets');
    const before = read(native, location.databaseFile, location.profileId, ssh);
    const codec = expectedKeys.includes('sourceControlAi') ? recipeCodec(resources) : null;
    const view = codec ? normalizedSettings(before.settings, codec) : before.settings;
    const values = select({ ...view, ...before.extra }, expectedKeys);
    if (!lock) {
      const repos = codec ? native.read(location.databaseFile, location.profileId, ['repos']).values?.get('repos') : [];
      const modelHosts = [...new Set((repos ?? []).map(repo => repo.executionHostId ??
        (repo.connectionId ? 'ssh:' + repo.connectionId : 'local')).filter(id => /^(ssh|runtime):/.test(id)))];
      const recipeAgents = codec ? recipeModels(codec) : {};
      return { status: 'ok', profileId: location.profileId, values, modelHosts, recipeAgents,
        models: Object.fromEntries(Object.entries(recipeAgents).map(([id, agent]) =>
          [id, agent.models.map(({ value, label }) => ({ value, label }))])) };
    }
    if (!isDeepStrictEqual(values, expected)) return { status: 'stale' };
    try {
      const targetPath = native.backupPath(location.databaseFile, native.backupId());
      await native.backup({ databasePath: location.databaseFile, profileId, targetPath });
      const saved = read(native, targetPath, profileId, ssh);
      if (!isDeepStrictEqual(saved, before)) return { status: 'backup_failed' };
    } catch {
      return { status: 'backup_failed' };
    }
    const original = structuredClone(before);
    for (const key of keys) {
      if (key === 'sshTargets') editSshTargets(resources, before.extra, changes[key]);
      else replace(before.settings, key, changes[key]);
    }
    if (keys.includes('sourceControlAi')) syncRecipeCompatibility(before.settings, view.sourceControlAi, codec, textModels);
    if (keys.includes('agentDefaultArgs') || keys.includes('agentDefaultEnv')) before.settings.agentYoloDefaultsMigrated = true;
    if (keys.includes('autoRenameBranchFromWork')) before.settings.autoRenameBranchFromWorkDefaultedOn = true;
    if (keys.includes('pluginSystemEnabled')) before.settings.pluginSystemDefaultedOn = true;
    const documents = { settings: before.settings, ...before.extra };
    const prior = { settings: original.settings, ...original.extra };
    const replacements = Object.entries(documents).filter(([key, doc]) => !isDeepStrictEqual(doc, prior[key]))
      .map(([domain, doc]) => ({ domain, payload: JSON.stringify(doc) }));
    if (!replacements.length) return { status: 'ok' };
    const committed = await write(native, location, before.revision, replacements);
    const after = read(native, location.databaseFile, profileId, ssh);
    if (after.revision !== committed || !isDeepStrictEqual({ settings: after.settings, ...after.extra }, documents)) {
      throw new Error('Orca did not confirm the saved settings');
    }
    return { status: 'ok' };
  } finally {
    lock?.release();
  }
}

main().then(result => console.log(JSON.stringify(result))).catch(error => {
  // The caller uses a human-readable command error and never forwards bundle diagnostics to the page.
  console.error('[Orca profile settings]', error.message);
  if (error instanceof Missing) {
    console.log(JSON.stringify({ status: 'missing', missing: error.names }));
    process.exitCode = 3;
  } else {
    process.exitCode = 1;
  }
});
