// test/repo-refs.js - every repo path named by a non-doc config must exist
//
// Why: docs are covered by docs-consistency's dead-ref check, but configuration
// files were not. In 4454ae4 gui/web/app.js was split into modules and deleted,
// while .github/workflows/build.yml still ran `node --check gui\web\app.js`; the
// build stayed red until 14d84c0. The same class of mistake can hide in the
// installer, the csproj or wharf.project.json -- a path that no longer exists is
// a silent failure that only shows up when the consumer runs.
//
// Scope is deliberately narrow: only paths that name something inside this repo.
// Build products (dist/, gui/stage/, ...) and placeholders ({version}) are exempt:
// they do not exist in a clean checkout by design.
'use strict';
require('./_isolate.js');   // T1: state-dir isolation (must precede any lib require)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const problems = [];

// 构建输出目录本身（带或不带尾斜杠）都必须豁免：干净 checkout 里没有 gui/dist / dist。
// 旧正则要求后面有 `/`，于是 build.yml 写 `path: gui/dist` 或脚本引用目录名时，
// 本地因为目录存在而绿、CI 干净 checkout 直接红（2026-12-26 实际发生）。
const BUILD_OUTPUT = /^(?:dist|coverage|gui\/(?:stage|publish|dist|shell\/(?:bin|obj)))(?:\/|$)/;
const PLACEHOLDER = /[$%{}*]/;

function norm(p) { return p.replace(/\\/g, '/').replace(/^\.\//, ''); }

// 回归自检：目录本身与子路径都要豁免，非构建目录不能被误豁免
for (const rel of ['dist', 'dist/disk-clean-win-x64.exe', 'gui/dist', 'gui/dist/x.exe',
  'gui/stage', 'gui/publish/a.exe', 'gui/shell/bin', 'coverage/coverage-summary.json']) {
  if (!BUILD_OUTPUT.test(rel)) problems.push('selftest BUILD_OUTPUT 未豁免构建产物：' + rel);
}
for (const rel of ['gui/dist-old/x.exe', 'gui/web/app.js', 'distribution/x', 'coveragex/y']) {
  if (BUILD_OUTPUT.test(rel)) problems.push('selftest BUILD_OUTPUT 误豁免普通路径：' + rel);
}

function check(ref, base, origin) {
  if (!ref) return;
  // Prose punctuation is not part of the path: "see scripts/foo.ps1." must mean
  // scripts/foo.ps1, not a file literally named "foo.ps1.".
  ref = ref.replace(/[.,;:]+$/, '');
  if (!ref || PLACEHOLDER.test(ref)) return;
  const r = norm(ref);
  if (/^[A-Za-z]:\//.test(r) || r.startsWith('/')) return;   // absolute: not ours
  const abs = path.resolve(base, r);
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  if (rel.startsWith('..')) return;                           // outside the repo
  if (BUILD_OUTPUT.test(rel)) return;                         // generated, not tracked
  if (!fs.existsSync(abs)) problems.push(origin + ' -> ' + ref + ' (resolved: ' + rel + ')');
}

// ---- 1. GitHub workflows: script and source paths named in run blocks ----
const wfDir = path.join(ROOT, '.github', 'workflows');
const PATH_TOKEN = /(?:^|[\s"'(=])((?:bin|lib|scripts|test|gui|installer|docs|skills)[\\/][A-Za-z0-9_.\\/-]+)/g;
for (const f of fs.readdirSync(wfDir).filter((x) => /\.ya?ml$/i.test(x))) {
  const src = fs.readFileSync(path.join(wfDir, f), 'utf8');
  for (const m of src.matchAll(PATH_TOKEN)) check(m[1], ROOT, '.github/workflows/' + f);
}

// ---- 2. Installer: Source: entries are relative to the .iss file ----
const issFile = path.join(ROOT, 'installer', 'disk-clean-ui.iss');
const issSrc = fs.readFileSync(issFile, 'utf8');
for (const m of issSrc.matchAll(/Source:\s*"([^"]+)"/g)) {
  check(m[1], path.dirname(issFile), 'installer/disk-clean-ui.iss');
}

// ---- 3. GUI shell project: manifest and icon ----
const csproj = path.join(ROOT, 'gui', 'shell', 'DiskCleanUi.csproj');
const csprojSrc = fs.readFileSync(csproj, 'utf8');
for (const tag of ['ApplicationManifest', 'ApplicationIcon']) {
  const m = new RegExp('<' + tag + '>([^<]+)</' + tag + '>').exec(csprojSrc);
  if (m) check(m[1], path.dirname(csproj), 'gui/shell/DiskCleanUi.csproj <' + tag + '>');
}

// ---- 4. wharf project manifest: release provider and registered commands ----
const wharf = JSON.parse(fs.readFileSync(path.join(ROOT, 'wharf.project.json'), 'utf8'));
for (const a of (wharf.providers && wharf.providers.release && wharf.providers.release.args) || []) {
  if (/[\\/]/.test(a)) check(a, ROOT, 'wharf.project.json providers.release');
}
for (const c of wharf.commands || []) {
  const argv0 = c.argv && c.argv[0];
  if (argv0 && /[\\/]/.test(argv0)) check(argv0, ROOT, 'wharf.project.json commands');
}

if (problems.length) {
  console.error('FAIL repo-refs: ' + problems.length + ' dangling reference(s) in configuration files');
  for (const p of problems) console.error('  ' + p);
  console.error('Fix the reference or, if the path is a build product, add its prefix to BUILD_OUTPUT.');
  process.exit(1);
}
console.log('PASS repo-refs: workflow, installer, csproj and wharf manifest paths all exist');
