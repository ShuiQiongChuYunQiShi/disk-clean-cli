'use strict';
// scripts/bench-scan.js - compare directory walk vs raw MFT read on the same volume.
//
// Usage: node scripts/bench-scan.js [root] [--json]
//
// Not a CI gate: timings depend on the machine, the disk and the cache state.
// It exists so the "MFT is ~8x faster" claim can be re-measured instead of trusted.
// The walk runs with an isolated HOME, so a benchmark never touches real reports.
//
// MFT needs a drive root on NTFS and an elevated shell; without that it reports
// the reason instead of a fake number.

const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-bench-home-'));
process.env.USERPROFILE = SANDBOX;
process.env.HOME = SANDBOX;

const root = process.argv.slice(2).find((a) => a.indexOf('--') !== 0) || 'C:\\';
const asJson = process.argv.indexOf('--json') >= 0;
const engine = require('../lib/engine.js');
const mft = require('../lib/mftscan.js');

function fmtBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Number(n) || 0, k = 0;
  while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
  return v.toFixed(1) + ' ' + u[k];
}

(async function () {
  const report = path.join(SANDBOX, 'bench-report.json');
  const t0 = Date.now();
  const walkRes = await engine.run(['--roots', root, '--suggest', '--no-mft', '--report', report]);
  const walkMs = Date.now() - t0;
  const d = (walkRes && walkRes.data) || {};
  const walk = {
    elapsedMs: walkMs,
    files: d.summary && d.summary.totalFiles,
    dirs: d.summary && d.summary.totalDirs,
    bytes: d.summary && d.summary.totalBytes,
    exitCode: walkRes && walkRes.exitCode,
  };

  let mftRes;
  if (/^[a-zA-Z]:[\\/]?$/.test(root)) {
    const t1 = Date.now();
    const r = mft.scan(root);
    const mftMs = Date.now() - t1;
    mftRes = r && r.ok
      ? { elapsedMs: mftMs, files: r.summary && r.summary.totalFiles, bytes: r.summary && r.summary.totalBytes }
      : { elapsedMs: mftMs, error: (r && r.error) || 'MFT 扫描失败' };
  } else {
    mftRes = { skipped: 'MFT 只能扫盘符根（NTFS 卷）' };
  }
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) { /* ignore */ }

  const out = { root, walk, mft: mftRes };
  if (mftRes.elapsedMs && walk.elapsedMs) out.speedup = Number((walk.elapsedMs / mftRes.elapsedMs).toFixed(2));
  if (asJson) { console.log(JSON.stringify(out, null, 2)); return; }

  console.log('\n── bench: ' + root + ' ──');
  console.log('  walk  ' + String(walk.elapsedMs).padStart(7) + ' ms  ' +
    (walk.files || 0) + ' files  ' + fmtBytes(walk.bytes) + '  (exit ' + walk.exitCode + ')');
  if (mftRes.error) {
    console.log('  mft   ' + String(mftRes.elapsedMs).padStart(7) + ' ms  失败：' + mftRes.error);
  } else if (mftRes.skipped) {
    console.log('  mft   跳过：' + mftRes.skipped);
  } else {
    console.log('  mft   ' + String(mftRes.elapsedMs).padStart(7) + ' ms  ' +
      (mftRes.files || 0) + ' files  ' + fmtBytes(mftRes.bytes));
    if (out.speedup) console.log('  speedup ' + out.speedup + 'x（walk / mft；只看时间，不看覆盖率）');
  }
  console.log('  注意：MFT 是粗分类且约 98%+ 覆盖，只用于首屏概览，不替代 walk 的最终结果。\n');
})().catch(function (e) {
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e2) { /* ignore */ }
  console.error('bench failed: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
