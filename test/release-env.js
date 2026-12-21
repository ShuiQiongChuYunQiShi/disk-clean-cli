// test/release-env.js - the release script must prove it can run in a narrow PATH
//
// Why: a wharf job runs PowerShell with a much narrower PATH than an interactive
// shell. The first board-driven release failed five times on exactly that --
// node, then git, then gh looking up git itself -- and every round was found by
// a failed real release. `publish-release.ps1 -EnvCheck` answers the question
// without tagging or uploading anything; this suite runs it under a PATH that
// contains only System32, so the script has to find the tools on its own.
'use strict';
require('./_isolate.js');   // T1: state-dir isolation (must precede any lib require)
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const { VERSION } = require('../lib/version.js');
const SCRIPT = path.join(ROOT, 'scripts', 'publish-release.ps1');
const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';
const PS = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
assert(fs.existsSync(PS), 'powershell.exe not found at ' + PS + ' (this project is Windows-only)');

// A PATH that has no node, no git and no gh -- the same shape as a wharf job.
const env = {};
for (const k of Object.keys(process.env)) {
  if (k.toUpperCase() !== 'PATH') env[k] = process.env[k];
}
env.PATH = path.join(SYSTEM_ROOT, 'System32');

const r = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, VERSION, '-EnvCheck'], {
  env: env,
  encoding: 'utf8',
  timeout: 120000,
  windowsHide: true,
});
const out = (r.stdout || '') + (r.stderr || '');
assert(r.status === 0, 'EnvCheck should succeed under a narrow PATH, exit=' + r.status + '\n' + out);

function line(label) {
  const m = new RegExp('^' + label + '\\s*(.+)$', 'm').exec(r.stdout || '');
  return m ? m[1].trim() : null;
}
function norm(p) { return (p || '').replace(/\//g, '\\').toLowerCase(); }

const nodeExe = line('node:');
const gitExe = line('git:');
const ghExe = line('gh:');
assert(nodeExe && /^[A-Za-z]:\\/.test(nodeExe), 'node should resolve to an absolute path, got: ' + nodeExe);
assert(gitExe && /^[A-Za-z]:\\/.test(gitExe), 'git should resolve to an absolute path, got: ' + gitExe);
assert(ghExe && /^[A-Za-z]:\\/.test(ghExe), 'gh should resolve to an absolute path, got: ' + ghExe);

// The injection is the part that fixes the whole class: gh/npm look tools up
// through PATH themselves, so a resolved variable alone is not enough.
assert(norm(line('PATH\\[0\\]:')) === norm(path.dirname(nodeExe)),
  'PATH[0] should be node\'s directory, got: ' + line('PATH\\[0\\]:'));
assert(norm(line('PATH\\[1\\]:')) === norm(path.dirname(gitExe)),
  'PATH[1] should be git\'s directory, got: ' + line('PATH\\[1\\]:'));

console.log('PASS release-env.js');
