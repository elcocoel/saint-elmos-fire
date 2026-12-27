'use strict';
// The splash's words when a launch stops: what happened, then what to do. The raw error goes to the log and behind Copy
// details, never on the screen. The sentences are the engine's own (engine/fire_engine/boxes/said.py at_launch), and the
// Mac's (apps/mac/Sources/EngineHost.swift); engine/tests/test_setup_stopped.py compares them.
const NO_ROOM = 'Disk full. Free up space';
const CANT_WRITE = 'Can’t save. Check Fire’s folder';
const UNREACHED = 'No internet';
const SILENT = 'Download stalled';
const DROPPED = 'Connection lost';
const CLOCK = 'Set this computer’s date';
const WATCHED = 'Not secure. Try another network';
const REFUSED = 'Refused. Try another network';
const BUSY = 'Server busy. Try again later';
const DAMAGED = 'Fire is damaged. Install it again';
const SETUP = 'Setup stopped. Ask your AI why';
const FAILED = 'Fire didn’t start. Ask your AI why';
// In order: the first that fits. uv's own last words, Node's codes, and payload.cjs's.
const WORDS = [
  [/no space left|disk is full|not enough space|os error (?:28|112)\b|quota exceeded|\b(?:ENOSPC|EDQUOT)\b/i, NO_ROOM],
  [/invalid peer certificate: (?:expired|notvalidyet|certificate (?:has )?(?:expired|not valid))/i, CLOCK],
  [/invalid peer certificate|certificate verify failed|unknownissuer/i, WATCHED],
  [/\b(?:401|403|407|451) (?:unauthorized|forbidden|proxy|unavailable)|status client error \((?:401|403|407|451)/i, REFUSED],
  [/status client error \((?:404|410)|hash mismatch|invalid (?:zip|gzip|deflate)|failed to extract/i, null],
  [/status client error \((?:408|429)|status server error/i, BUSY],
  [/\btimed? ?out\b/i, SILENT],
  [/dns error|failed to lookup|tcp connect error|connection refused|network is unreachable|no route to host/i, UNREACHED],
  [/connection (?:reset|closed|aborted)|unexpected eof|incompletemessage|error sending request/i, DROPPED],
  [/permission denied|access is denied|read-only file system|os error (?:5|13|30)\b|\b(?:EACCES|EPERM|EROFS)\b/i, CANT_WRITE],
  [/Invalid payload (?:signature|manifest)|Payload archive digest mismatch|Unsafe payload member/, DAMAGED],
];
/** The line for a launch that stopped on `error`; `otherwise` when nothing known explains it. */
function why(error, otherwise) {
  if (String(error?.syscall || '').startsWith('spawn')) return otherwise; // a helper this machine won't run
  // A helper's own words when it has any, never the command line in its message (a path may read like a cause).
  const words = error?.stderr || [error?.code, error?.message].filter(Boolean).join('\n');
  const line = WORDS.find(([mark]) => mark.test(words))?.[1];
  if (!line) return otherwise;
  const host = /https?:\/\/(?:[^\s/@]*@)?([\w.-]+)/.exec(words)?.[1];
  return line.replace(/^\{host\}/, host || 'The server').replace('{host}', host || 'the server');
}
/** While the shell still tries by itself there is nothing to press: what happened, and that it goes on. */
const meanwhile = line => line.split('. ')[0] + '. Trying again…';

// What Copy details puts on the clipboard: the sentence, the log's last lines, then this Fire and its system. As
// said.py's clean(): the home folder is ~, and no key or signed address is in it.
const KEYS = [
  [/(https?:\/\/)[^\s/@]+@/g, '$1'], [/(https?:\/\/[^\s?#'"`<>)]+)[?#][^\s'"`<>)]*/g, '$1'],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 (removed)'],
  [/\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|authorization))(\s*[=:]\s*)(?!bearer|basic)[^\s'",;]+/gi, '$1$2(removed)'],
  [/\b(?:hf_|sk-|gh[pousr]_|github_pat_|xox[a-z]-)[\w-]{8,}/g, '(key removed)'],
];
function clean(text, home) {
  if (home && home.length > 3) {
    const parts = home.split(/[\\/]+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    text = text.replace(new RegExp(parts.join('(?:\\\\+|/)') + '(?![\\w.-])', 'gi'), '~');
  }
  text = text.replace(/(?:\b[a-z]:(?:\\+|\/)users(?:\\+|\/)|\/users\/|\/home\/)(?!shared\b)[^\\/\s'":;,)]+/gi, '~');
  return KEYS.reduce((said, [mark, instead]) => said.replace(mark, instead), text);
}
const LAST_LINES = 40, LAST_SAID = 12;
/** What another program said, for the log: its last lines, where the reason is, each once (a broken .rpm says six lines
 *  4,000 times before it). A line a download kept writing over is only what it ended on. */
const ending = text => [...new Set(String(text ?? '').replace(/\r+\n/g, '\n').replace(/[^\n]*\r/g, '').trim().split('\n').reverse())]
  .slice(0, LAST_SAID).reverse().join('\n').slice(-2000).trim();
const details = (line, log, about, home) =>
  [line, clean([...log.trimEnd().split('\n').slice(-LAST_LINES), about].join('\n').trim(), home)].join('\n\n');
const UPDATE = 'App update: ', STOPPED = 'The update didn’t go through';
/** The log's lines about the last app update (main.cjs engineLog), without the engine's own in between: from the end of the
 *  one before it that didn't go through. */
function updateLines(log) {
  const entries = log.match(/^\d{4}-\S+Z App update: .*(?:\r?\n {2}.*)*/gm) || [];
  return entries.slice(entries.slice(0, -1).findLastIndex(entry => entry.includes(STOPPED)) + 1).join('\n');
}
module.exports = {why, meanwhile, clean, details, ending, updateLines, UPDATE, NO_ROOM, CANT_WRITE, UNREACHED, SILENT, DROPPED, CLOCK, WATCHED, REFUSED, BUSY,
  DAMAGED, SETUP, FAILED};
