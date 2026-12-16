// Use the installed Orca planner for shell quoting, agent settings, and provider resume arguments.
'use strict'
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const load = relative => require(join(process.argv[2], relative));
const { TUI_AGENT_CONFIG, getTuiAgentLaunchCommand } = load('agent-launch/catalog/tui-agent-config.js');
const { shellQuoteForPlatform } = load('ai-vault/resume/ai-vault-resume-command.js');
const { buildAiVaultLocalResumeStartup } = load('ai-vault/resume/ai-vault-resume-startup.js');
// The engine names the platform for Orca's planner (Node's process.platform name: darwin, win32, linux).
const { session, settings, platform } = JSON.parse(readFileSync(0, 'utf8'))
const { quoteStartupArg, resolveStartupShell } = load('agent-launch/startup/tui-agent-startup-shell.js');
const commandOverride = session.agent === 'codex' ? [
  settings.agentCmdOverrides?.codex || getTuiAgentLaunchCommand(TUI_AGENT_CONFIG.codex, platform),
  ...['-c', 'check_for_update_on_startup=false'].map(arg => quoteStartupArg(arg, resolveStartupShell(platform)))
].join(' ') : undefined;
const plan = buildAiVaultLocalResumeStartup({
  session,
  settings,
  commandOverride,
  host: { platform, codexHome: null },
  embedCwd: false
})
// The fresh tab's shell echoes its startup. Clear that line before showing the agent.
plan.command = "printf '\\033[H\\033[2J' && " + plan.command
process.stdout.write(JSON.stringify(plan))
