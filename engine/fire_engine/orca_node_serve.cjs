// Use Orca's own foreground Node serve path. Its public CLI also selects Electron
// on preflight failure, which would start the desktop updater without consent.
const path = require('node:path');
const { bundleExports } = require('./orca_bundle_exports.cjs');

async function main() {
  const appRoot = process.argv[2];
  // Found by the names Orca exports, wherever this Orca keeps them (1.4.282 moved them into subfolders).
  const { find, missing, found } = bundleExports(path.join(appRoot, 'out'));
  const resolveLaunchUserDataPath = find('resolveLaunchUserDataPath',
    ['cli/runtime/profile/launch-user-data-path', 'cli/runtime/launch-user-data-path']);
  const serveModules = ['cli/runtime/serve/startup/serve-orcad-launch', 'cli/runtime/serve-orcad-launch'];
  const resolveLocalServeRuntime = find('resolveLocalServeRuntime', serveModules);
  const serveWithOrcad = find('serveWithOrcad', serveModules);
  const stripElectronRunAsNode = find('stripElectronRunAsNode', ['cli/runtime/orca-app-executable']);
  const findAppSpeechRecognizerDir = find('findAppSpeechRecognizerDir',
    ['cli/runtime/app-launch/serve-speech-recognizer', 'cli/runtime/serve-speech-recognizer']);
  const findBundledWebClientRoot = find('findBundledWebClientRoot',
    ['shared/web-client/bundled-web-client-root', 'shared/bundled-web-client-root']);
  if (missing.length) throw new Error(`Orca keeper needs ${missing.join(', ')}, which this Orca doesn't provide`);

  function assertNoUpdateHandoff() {
    const launch = Function.prototype.toString.call(serveWithOrcad);
    if (!/handoffPath:\s*null\b/.test(launch) || !/expectedHandoff:\s*null\b/.test(launch)) {
      throw new Error('Orca Node serve no longer fixes both update handoffs to null.');
    }
  }
  // The release gate loads these same exports without selecting or starting a runtime.
  if (process.argv[3] === '--check-bundle') {
    assertNoUpdateHandoff();
    // Orca's own finders answer undefined when the shipped web client or speech engine is gone. The caller says when
    // this Orca ships no speech engine (Windows' does not): `--check-bundle --without-speech-engine`.
    const provides = { webClient: findBundledWebClientRoot(appRoot),
      ...(process.argv.includes('--without-speech-engine') ? {} : { speechEngine: findAppSpeechRecognizerDir(appRoot) }) };
    const absent = Object.keys(provides).filter(key => provides[key] === undefined);
    if (absent.length) throw new Error(`this Orca ships no ${absent.join(', ')}`);
    console.log(JSON.stringify({ status: 'ok', found, provides }));
    return 0;
  }
  const userDataPath = resolveLaunchUserDataPath();
  const selected = await resolveLocalServeRuntime({
    executable: process.execPath, appRoot, userDataPath, usesMacUpdateHandoff: false,
  });
  if (selected.kind !== 'orcad') {
    throw new Error(selected.reason || 'No Node server was selected.');
  }
  // Linux: the AppImage this Orca was unpacked from, which its server borrows a browser from (as Orca's own CLI says it).
  const resolveAppImageBuildWatch = find('resolveAppImageBuildWatch', ['cli/runtime/serve/updates/serve-appimage-update']);
  assertNoUpdateHandoff();
  return serveWithOrcad(selected, { bind: '127.0.0.1', json: true }, userDataPath,
    stripElectronRunAsNode(process.env), findBundledWebClientRoot(appRoot), findAppSpeechRecognizerDir(appRoot),
    resolveAppImageBuildWatch?.(process.execPath)?.appImagePath);
}

main().then(code => { process.exitCode = code; }).catch(error => {
  console.error('[serve]', error.message);
  process.exitCode = 1;
});
