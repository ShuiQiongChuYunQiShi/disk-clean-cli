// test/e2e-cleanup.js — scripts/mcp-e2e.js must not leave isolated dirs behind on failure
//
// Why: mcp-e2e creates a test tree inside the repo (.dsk-e2e-*) and a temp HOME
// (dsk-e2e-home-*). Its cleanup used to live only in a Promise .finally, but the
// .catch handler called process.exit(1) first -- and process.exit skips pending
// .finally callbacks. A failing E2E run therefore left the tree in the repo root
// (observed 2026-12-16: .dsk-e2e-ZWRvu3) and the temp HOME in %TEMP%.
//
// The check forces a failure AFTER the tree exists: pass --exe pointing at a
// plain text file, so spawn() throws EFTYPE synchronously. On the fixed script
// the process 'exit' handler removes both directories; if that handler is
// removed the directories survive and this suite fails.
'use strict';
require('./_isolate.js');   // T1: state-dir isolation (required of every suite)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'mcp-e2e.js');

const beforeRepo = new Set(fs.readdirSync(ROOT).filter((f) => f.startsWith('.dsk-e2e-')));
const beforeTmp = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('dsk-e2e-home-')));

const fakeExe = path.join(os.tmpdir(), 'dsk-e2e-not-an-exe-' + process.pid + '.txt');
fs.writeFileSync(fakeExe, 'not an executable');
let r;
try {
  r = spawnSync(process.execPath, [SCRIPT, '--exe', fakeExe], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000, windowsHide: true,
  });
} finally {
  try { fs.unlinkSync(fakeExe); } catch (e) { /* ignore */ }
}

const leakedRepo = fs.readdirSync(ROOT)
  .filter((f) => f.startsWith('.dsk-e2e-') && !beforeRepo.has(f));
const leakedTmp = fs.readdirSync(os.tmpdir())
  .filter((f) => f.startsWith('dsk-e2e-home-') && !beforeTmp.has(f));

// Clean up before asserting so a regression fails the suite without polluting the workspace.
for (const d of leakedRepo) { try { fs.rmSync(path.join(ROOT, d), { recursive: true, force: true }); } catch (e) { /* ignore */ } }
for (const d of leakedTmp) { try { fs.rmSync(path.join(os.tmpdir(), d), { recursive: true, force: true }); } catch (e) { /* ignore */ } }

assert(r.status !== 0, 'mcp-e2e 在 --exe 不是可执行文件时应失败，实际 exit ' + r.status);
assert(leakedRepo.length === 0,
  'mcp-e2e 失败后残留了仓库内隔离树：' + leakedRepo.join(', ') +
  '（清理必须挂在 process exit 上，不能只放 .finally）');
assert(leakedTmp.length === 0,
  'mcp-e2e 失败后残留了临时 HOME：' + leakedTmp.join(', '));

console.log('PASS e2e-cleanup.js（失败路径同时清理仓库内隔离树与临时 HOME）');
