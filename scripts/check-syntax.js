// scripts/check-syntax.js - syntax-check every product JS file from one list
//
// Why a script instead of a hardcoded list: the list used to live in two places
// (package.json's check script and the CI workflow) and both had to be edited by
// hand whenever a module was added or removed. They drifted: gui/web/app.js was
// deleted in 4454ae4 but CI still ran `node --check gui\web\app.js`, so the build
// was red until 14d84c0. Discovery is the fix: a file that exists is checked, and
// a file that does not exist cannot be referenced.
//
// Generated directories are excluded because they are build products or test
// fixtures, not source: test/tree, coverage, dist, gui/stage|publish|shell/bin|obj.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SCAN_ROOTS = ['bin', 'lib', 'scripts', 'test', 'gui/web'];
const EXCLUDE = [
  'test/tree',
  'coverage',
  'dist',
  'gui/stage',
  'gui/publish',
  'gui/shell/bin',
  'gui/shell/obj',
];

function rel(p) { return path.relative(ROOT, p).split(path.sep).join('/'); }
function excluded(p) {
  const r = rel(p);
  return EXCLUDE.some((e) => r === e || r.startsWith(e + '/'));
}
function walk(dir, out) {
  if (excluded(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
}

const files = [];
for (const root of SCAN_ROOTS) {
  const full = path.join(ROOT, root);
  if (fs.existsSync(full)) walk(full, files);
}

const failures = [];
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    failures.push({ file: rel(f), err: (r.stderr || r.stdout || '').trim() });
  }
}

if (failures.length) {
  for (const f of failures) console.error('FAIL ' + f.file + '\n' + f.err);
  console.error(failures.length + '/' + files.length + ' files failed the syntax check');
  process.exit(1);
}
console.log('PASS syntax check: ' + files.length + ' files');
