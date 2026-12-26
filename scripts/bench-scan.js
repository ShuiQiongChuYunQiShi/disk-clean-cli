'use strict';
// scripts/bench-scan.js - compare directory walk vs raw MFT read, plus synthetic dataset suite.
//
// Usage:
//   node scripts/bench-scan.js [root] [--json] [--cancel] [--with-dedup] [--with-oddities] [--out <file>]
//   node scripts/bench-scan.js --dataset [--files N] [--dirs N] [--dup-groups N] [--json] [--out <file>]
//
// Not a CI gate: timings depend on the machine, the disk and the cache state.
// It exists so the "MFT is ~8x faster" claim can be re-measured instead of trusted.
// The walk runs with an isolated HOME, so a benchmark never touches real reports.
//
// MFT needs a drive root on NTFS and an elevated shell; without that it reports
// the reason instead of a fake number. `--cancel` additionally runs an immediate
// shouldCancel scan to verify cancellation stops before reading the whole volume.
//
// `--dataset` builds a deterministic synthetic tree under the isolated HOME (files,
// directories, duplicate pairs, empty files) and measures walk / dedup / oddities;
// no real user directory is read or written. Competitor binaries are NEVER downloaded
// or executed here: any competitor comparison requires explicit user approval and is
// run manually (see docs/BENCHMARKS.md).

const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-bench-home-'));
process.env.USERPROFILE = SANDBOX;
process.env.HOME = SANDBOX;

const argv = process.argv.slice(2);
const flag = (name) => argv.indexOf(name) >= 0;
const valueOf = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined && argv[i + 1].indexOf('--') !== 0 ? argv[i + 1] : def;
};
const rootArg = argv.find((a) => a.indexOf('--') !== 0 && (!argv[argv.indexOf(a) - 1] || argv[argv.indexOf(a) - 1].indexOf('--') !== 0));
const datasetMode = flag('--dataset');
const asJson = flag('--json');
const withCancel = flag('--cancel');
const withDedup = flag('--with-dedup');
const withOddities = flag('--with-oddities');
const outFile = valueOf('--out', '');
const engine = require('../lib/engine.js');
const mft = require('../lib/mftscan.js');
const dedup = require('../lib/dedup.js');
const oddities = require('../lib/oddities.js');
const { fmtBytes } = require('../lib/format.js');
const VERSION = require('../lib/version.js').VERSION;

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
function envInfo() {
  return {
    node: process.version,
    platform: process.platform + ' ' + process.arch,
    toolVersion: VERSION,
    cpus: (os.cpus()[0] && os.cpus()[0].model) || 'unknown',
    cpuCount: os.cpus().length,
  };
}

// 确定性合成数据集（L3）：固定内容/大小由序号推导，不依赖随机数。
// 前 dupGroups*2 个文件两两同内容（供 dedup 分组），接下来 emptyFiles 个为空文件（供 oddities）。
function makeDataset(base, opts) {
  const t0 = Date.now();
  const files = Math.max(1, Number(opts.files) || 400);
  const dirs = Math.max(1, Number(opts.dirs) || 40);
  const dupGroups = Math.max(0, Math.min(Math.floor(files / 2), Number(opts.dupGroups) || 0));
  const emptyFiles = Math.min(files - dupGroups * 2, Math.max(0, Math.floor(files * 0.05)));
  const dirPaths = [];
  for (let d = 0; d < dirs; d++) {
    const p = path.join(base, 'd' + String(d).padStart(3, '0'));
    fs.mkdirSync(p, { recursive: true });
    dirPaths.push(p);
  }
  let bytes = 0;
  for (let i = 0; i < files; i++) {
    const dir = dirPaths[i % dirs];
    const p = path.join(dir, 'f' + String(i).padStart(4, '0') + '.dat');
    let buf;
    if (i < dupGroups * 2) {
      // 每对 dup 组共享同一内容；不同组内容不同（用组号生成唯一填充）
      const g = Math.floor(i / 2);
      const size = 2000 + g * 37; // 大于非重复文件最大 963 字节，避免大小碰撞
      buf = Buffer.alloc(size, 0x30 + (g % 40));
      bytes += size;
    } else if (i < dupGroups * 2 + emptyFiles) {
      buf = Buffer.alloc(0);
    } else {
      const size = 64 + (i * 13) % 900;
      buf = Buffer.alloc(size, (i * 7) % 251);
      bytes += size;
    }
    fs.writeFileSync(p, buf);
  }
  return {
    root: base, dirs, files, bytes, dupGroups, emptyFiles,
    generatedMs: Date.now() - t0,
  };
}

async function main() {
  const out = {
    mode: datasetMode ? 'dataset' : 'root',
    root: datasetMode ? '(synthetic dataset in isolated HOME)' : (rootArg || 'C:\\'),
    env: envInfo(),
    baseRssMb: maxRssMb(),
  };
  let benchRoot = rootArg || 'C:\\';
  if (datasetMode) {
    const ds = makeDataset(path.join(SANDBOX, 'dataset'), {
      files: valueOf('--files', 400),
      dirs: valueOf('--dirs', 40),
      dupGroups: valueOf('--dup-groups', 20),
    });
    benchRoot = ds.root;
    out.dataset = {
      files: ds.files, dirs: ds.dirs, bytes: ds.bytes,
      dupGroups: ds.dupGroups, emptyFiles: ds.emptyFiles,
      generatedMs: ds.generatedMs,
      note: 'synthetic tree under isolated HOME; real user directories are not read/written',
    };
  }

  const report = path.join(SANDBOX, 'bench-report.json');
  const t0 = Date.now();
  const walkRes = await engine.run(['--roots', benchRoot, '--suggest', '--no-mft', '--report', report]);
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
  out.walk = walk;

  const wantDedup = datasetMode || withDedup;
  const wantOddities = datasetMode || withOddities;
  if (wantDedup) {
    const td = Date.now();
    const dd = await dedup.scan([benchRoot], { minBytes: 1 });
    out.dedup = {
      elapsedMs: Date.now() - td,
      ok: !!(dd && dd.ok),
      groups: dd && dd.groupCount !== undefined ? dd.groupCount : (dd && dd.groups ? dd.groups.length : null),
      scannedFiles: dd && dd.scannedFiles,
      totalSaveBytes: dd && dd.totalSaveBytes,
      error: dd && dd.ok === false ? dd.error : undefined,
    };
  }
  if (wantOddities) {
    const to = Date.now();
    const od = oddities.scan([benchRoot], {});
    out.oddities = {
      elapsedMs: Date.now() - to,
      ok: !!(od && od.ok),
      files: od && od.scanned ? od.scanned.files : null,
      emptyFiles: od && od.counts ? od.counts.emptyFiles : null,
      truncated: od && od.truncated,
      error: od && od.ok === false ? od.error : undefined,
    };
  }

  let mftRes;
  if (!datasetMode && /^[a-zA-Z]:[\\/]?$/.test(benchRoot)) {
    const t1 = Date.now();
    const r = mft.scan(benchRoot);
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
  } else if (datasetMode) {
    mftRes = { skipped: '合成数据集是目录，不是 NTFS 卷根；MFT 只在盘符根 + 管理员环境可用' };
  } else {
    mftRes = { skipped: 'MFT 只能扫盘符根（NTFS 卷）' };
  }
  out.mft = mftRes;
  if (out.mft.elapsedMs && out.walk.elapsedMs) out.speedup = Number((out.walk.elapsedMs / out.mft.elapsedMs).toFixed(2));

  let cancelRes = null;
  if (withCancel && !datasetMode && /^[a-zA-Z]:[\\/]?$/.test(benchRoot)) {
    const t2 = Date.now();
    let r = null;
    try { r = mft.scan(benchRoot, { shouldCancel: function () { return true; } }); }
    catch (e) { r = { ok: false, error: e && e.message ? e.message : String(e) }; }
    cancelRes = {
      elapsedMs: Date.now() - t2,
      cancelled: !!(r && !r.ok && /CANCELLED/i.test(String(r.error || ''))),
      error: (r && !r.ok) ? (r.error || 'unknown') : null,
    };
    out.cancel = cancelRes;
  }

  out.notes = [
    'MFT 是粗分类且约 98%+ 覆盖，只用于首屏概览，不替代 walk 的最终结果',
    'peakRssMb 来自 process.resourceUsage().maxRSS（进程峰值，受执行顺序影响）',
    '每次运行时间受缓存/机器状态影响，不是 CI 计时门禁；跨机不可直接比较',
    '竞品对比需用户明确批准后手工运行（脚本不下载/不执行第三方二进制），流程见 docs/BENCHMARKS.md',
  ];

  if (outFile) {
    try {
      fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
      fs.writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n', 'utf8');
    } catch (e) { out.outFileError = e && e.message ? e.message : String(e); }
  }
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) { /* ignore */ }

  if (asJson) { console.log(JSON.stringify(out, null, 2)); return; }

  console.log('\n── bench (' + out.mode + '): ' + out.root + ' ──');
  if (out.dataset) {
    console.log('  dataset ' + out.dataset.files + ' files  ' + out.dataset.dirs + ' dirs  ' +
      fmtBytes(out.dataset.bytes) + '  dupGroups=' + out.dataset.dupGroups + '  empty=' + out.dataset.emptyFiles +
      '  (generated ' + out.dataset.generatedMs + ' ms)');
  }
  console.log('  walk  ' + String(walk.elapsedMs).padStart(7) + ' ms  ' +
    (walk.files || 0) + ' files  ' + fmtBytes(walk.bytes) + '  (exit ' + walk.exitCode + ', peak RSS ' + (walk.peakRssMb || '?') + ' MB)');
  if (out.dedup) console.log('  dedup ' + String(out.dedup.elapsedMs).padStart(7) + ' ms  groups=' + out.dedup.groups + '  save=' + fmtBytes(out.dedup.totalSaveBytes || 0) + (out.dedup.error ? ' error=' + out.dedup.error : ''));
  if (out.oddities) console.log('  odd   ' + String(out.oddities.elapsedMs).padStart(7) + ' ms  files=' + out.oddities.files + '  empty=' + out.oddities.emptyFiles + (out.oddities.error ? ' error=' + out.oddities.error : ''));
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
  if (out.outFileError) console.log('  out-file error: ' + out.outFileError);
  console.log('  注意：MFT 是粗分类且约 98%+ 覆盖，只用于首屏概览，不替代 walk 的最终结果。\n');
}

main().catch(function (e) {
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e2) { /* ignore */ }
  console.error('bench failed: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
