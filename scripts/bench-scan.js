'use strict';
// scripts/bench-scan.js - compare directory walk vs raw MFT read on the same volume.
//
// Usage: node scripts/bench-scan.js [root] [--json] [--cancel]
//
// Not a CI gate: timings depend on the machine, the disk and the cache state.
// It exists so the "MFT is ~8x faster" claim can be re-measured instead of trusted.
// The walk runs with an isolated HOME, so a benchmark never touches real reports.
//
// MFT needs a drive root on NTFS and an elevated shell; without that it reports
// the reason instead of a fake number. `--cancel` additionally runs an immediate
// shouldCancel scan to verify cancellation stops before reading the whole volume.

const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-bench-home-'));
process.env.USERPROFILE = SANDBOX;
process.env.HOME = SANDBOX;

const root = process.argv.slice(2).find((a) => a.indexOf('--') !== 0) || 'C:\\';
const asJson = process.argv.indexOf('--json') >= 0;
const withCancel = process.argv.indexOf('--cancel') >= 0;
const engine = require('../lib/engine.js');
const mft = require('../lib/mftscan.js');

function fmtBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Number(n) || 0, k = 0;
  while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
  return v.toFixed(1) + ' ' + u[k];
}
function maxRssMb() {
  try {
    const ru = process.resourceUsage();
    return Math.round((ru.maxRSS || 0) / 1024 * 10) / 10;
  } catch (e) { return null; }
}
function pctDiff(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === 0) return null;
  return Number((((b - a) / a) * 100).toFixed(2));
}

(async function () {
  const report = path.join(SANDBOX, 'bench-report.json');
  const baseRss = maxRssMb();
  const t0 = Date.now();
  const walkRes = await engine.run(['--roots', root, '--suggest', '--no-mft', '--report', report]);
  const walkMs = Date.now() - t0;
  const walkRss = maxRssMb();
  const d = (walkRes && walkRes.data) || {};
  const walk = {
    elapsedMs: walkMs,
    files: d.summary && d.summary.totalFiles,
    dirs: d.summary && d.summary.totalDirs,
    bytes: d.summary && d.summary.totalBytes,
    exitCode: walkRes && walkRes.exitCode,
    peakRssMb: walkRss,
  };

  let mftRes;
  if (/^[a-zA-Z]:[\\/]?$/.test(root)) {
    const t1 = Date.now();
    const r = mft.scan(root);
    const mftMs = Date.now() - t1;
    const mftRss = maxRssMb();
    mftRes = r && r.ok
      ? {
          elapsedMs: mftMs,
          files: r.summary && r.summary.totalFiles,
          dirs: r.summary && r.summary.totalDirs,
          bytes: r.summary && r.summary.totalBytes,
          mftRecords: r.summary && r.summary.mftRecords,
          peakRssMb: mftRss,
          topFilesSample: (r.topFiles || []).slice(0, 3).map(function (f) { return { path: f.path, bytes: f.bytes }; }),
          topFilesPathOk: (r.topFiles || []).every(function (f) { return /^[A-Za-z]:\\/.test(String(f.path || '')); }),
          fileCountDiffPct: pctDiff(walk.files, r.summary && r.summary.totalFiles),
          byteDiffPct: pctDiff(walk.bytes, r.summary && r.summary.totalBytes),
        }
      : { elapsedMs: mftMs, error: (r && r.error) || 'MFT 扫描失败' };
  } else {
    mftRes = { skipped: 'MFT 只能扫盘符根（NTFS 卷）' };
  }
  let cancelRes = null;
  if (withCancel && /^[a-zA-Z]:[\\/]?$/.test(root)) {
    const t2 = Date.now();
    let r = null;
    try { r = mft.scan(root, { shouldCancel: function () { return true; } }); }
    catch (e) { r = { ok: false, error: e && e.message ? e.message : String(e) }; }
    cancelRes = {
      elapsedMs: Date.now() - t2,
      cancelled: !!(r && !r.ok && /CANCELLED/i.test(String(r.error || ''))),
      error: (r && !r.ok) ? (r.error || 'unknown') : null,
    };
  }
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) { /* ignore */ }

  const out = { root, baseRssMb: baseRss, walk, mft: mftRes };
  if (cancelRes) out.cancel = cancelRes;
  if (mftRes.elapsedMs && walk.elapsedMs) out.speedup = Number((walk.elapsedMs / mftRes.elapsedMs).toFixed(2));
  out.notes = [
    'MFT 是粗分类且约 98%+ 覆盖，只用于首屏概览，不替代 walk 的最终结果',
    'peakRssMb 来自 process.resourceUsage().maxRSS（进程峰值，受两者顺序影响）',
    '每次运行时间受缓存/机器状态影响，不是 CI 计时门禁',
  ];
  if (asJson) { console.log(JSON.stringify(out, null, 2)); return; }

  console.log('\n── bench: ' + root + ' ──');
  console.log('  walk  ' + String(walk.elapsedMs).padStart(7) + ' ms  ' +
    (walk.files || 0) + ' files  ' + fmtBytes(walk.bytes) + '  (exit ' + walk.exitCode + ', peak RSS ' + (walk.peakRssMb || '?') + ' MB)');
  if (mftRes.error) {
    console.log('  mft   ' + String(mftRes.elapsedMs).padStart(7) + ' ms  失败：' + mftRes.error);
  } else if (mftRes.skipped) {
    console.log('  mft   跳过：' + mftRes.skipped);
  } else {
    console.log('  mft   ' + String(mftRes.elapsedMs).padStart(7) + ' ms  ' +
      (mftRes.files || 0) + ' files  ' + fmtBytes(mftRes.bytes) + '  (peak RSS ' + (mftRes.peakRssMb || '?') + ' MB)');
    if (out.speedup) console.log('  speedup ' + out.speedup + 'x（walk / mft；只看时间，不看覆盖率）');
    console.log('  delta  files ' + mftRes.fileCountDiffPct + '%  bytes ' + mftRes.byteDiffPct + '%');
    console.log('  topFiles path ok: ' + mftRes.topFilesPathOk + '  sample: ' + JSON.stringify(mftRes.topFilesSample));
  }
  if (cancelRes) console.log('  cancel ' + (cancelRes.cancelled ? 'OK' : 'FAILED') + '  ' + cancelRes.elapsedMs + ' ms  ' + (cancelRes.error || ''));
  console.log('  注意：MFT 是粗分类且约 98%+ 覆盖，只用于首屏概览，不替代 walk 的最终结果。\n');
})().catch(function (e) {
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e2) { /* ignore */ }
  console.error('bench failed: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
