// Where the installed Fire keeps its folder (its port and the agent token), as each system's app writes it: the
// Mac app's Application Support folder, and apps/desktop/main.cjs's for Windows and Linux. FIRE_DIR wins. The one
// place surface.mjs reads which system this is (the contract's client adapter, listed in
// tools/release/check_platform_boundary.py); it ships beside surface.mjs in this folder.
import { homedir } from 'node:os';
import { join } from 'node:path';

export function appFolder(env = process.env, system = process.platform, home = homedir()) {
  if (env.FIRE_DIR) return env.FIRE_DIR;
  if (system === 'darwin') return join(home, 'Library/Application Support/Fire');
  if (system === 'win32') return join(env.LOCALAPPDATA, 'Fire');
  return join(env.XDG_DATA_HOME || join(home, '.local/share'), 'Fire');
}
