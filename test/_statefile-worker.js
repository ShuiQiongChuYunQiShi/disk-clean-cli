// test/_statefile-worker.js — statefile 并发测试的子进程辅助（由 test/statefile.js 调用）
// 顶部 require('./_isolate.js') 让子进程共享父进程的临时 HOME（DSK_TEST_HOME 已设置时幂等）。
'use strict';
if (process.env.DSK_TEST_HOME) require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const statefile = require('../lib/statefile.js');

function waitSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms)); }
  catch (e) { const end = Date.now() + ms; while (Date.now() < end) { /* spin */ } }
}

async function main() {
  const mode = process.argv[2];
  if (mode === 'increment') {
    const file = process.argv[3];
    const iters = Number(process.argv[4] || 1);
    const hold = Number(process.argv[5] || 0);
    for (let i = 0; i < iters; i++) {
      const r = statefile.mutateJsonSync(file, function (cur) {
        if (hold > 0) waitSync(hold);
        const prev = cur && typeof cur.count === 'number' ? cur.count : 0;
        return { value: { count: prev + 1 } };
      }, { timeoutMs: 30000 });
      if (!r.ok) { console.error(JSON.stringify({ code: r.code || 'ERR', error: r.error || null })); process.exitCode = 2; return; }
    }
    console.log('increments=' + iters);
    return;
  }
  if (mode === 'lock-timeout') {
    const file = process.argv[3];
    const timeoutMs = Number(process.argv[4] || 200);
    try {
      statefile.withLockSync(file, function () { return 'got'; }, { timeoutMs: timeoutMs, retryMs: 10 });
      console.log('ACQUIRED');
    } catch (e) {
      console.log(e && e.code ? e.code : 'ERR');
    }
    return;
  }
  if (mode === 'mutate-once') {
    const file = process.argv[3];
    const timeoutMs = Number(process.argv[4] || 2000);
    const r = statefile.mutateJsonSync(file, function () { return { value: { ok: true, at: Date.now() } }; }, { timeoutMs: timeoutMs, retryMs: 10 });
    console.log(r.ok ? 'OK' : (r.code || 'ERR'));
    if (!r.ok) process.exitCode = 2;
    return;
  }
  if (mode === 'dedup-append') {
    const prefix = process.argv[3];
    const n = Number(process.argv[4] || 10);
    const dedup = require('../lib/dedup.js');
    const entries = [];
    for (let i = 0; i < n; i++) entries.push({ victim: prefix + '-' + i, keep: prefix + '-keep', size: i + 1, at: new Date().toISOString() });
    const r = dedup.appendDedupEntries(entries);
    console.log(r.ok ? ('count=' + r.count) : ('ERR ' + (r.code || r.error)));
    if (!r.ok) process.exitCode = 2;
    return;
  }
  if (mode === 'audit-append') {
    const prefix = process.argv[3];
    const n = Number(process.argv[4] || 10);
    const audit = require('../lib/audit.js');
    for (let i = 0; i < n; i++) audit.appendAudit({ ts: new Date().toISOString(), type: 'test', action: prefix, id: prefix + '-' + i });
    console.log('appended=' + n);
    return;
  }
  if (mode === 'health-append') {
    const serial = process.argv[3];
    const health = require('../lib/health.js');
    const hist = health.appendHistory([{ serial: serial, name: serial, temp: 41, wear: 1, poh: 2, readErrCorr: 0, readErrUncorr: 0, writeErrCorr: 0, writeErrUncorr: 0 }]);
    if (!hist) { console.error('appendHistory failed'); process.exitCode = 2; return; }
    console.log('ok');
    return;
  }
  if (mode === 'archive') {
    const dir = process.argv[3];
    const at = process.argv[4];
    const idx = process.argv[5];
    const keep = Number(process.argv[6] || 10);
    const report = require('../lib/report.js');
    const r = report.archive({ generatedAt: at, summary: { excludes: [], roots: [] }, idx: idx }, { dir: dir, name: 'x', keep: keep });
    if (!r.ok) { console.error(r.error || 'archive failed'); process.exitCode = 2; return; }
    console.log(r.file);
    return;
  }
  if (mode === 'write-big') {
    const file = process.argv[3];
    const bytes = Number(process.argv[4] || 1024);
    const w = statefile.atomicWriteFileSync(file, 'x'.repeat(bytes));
    if (!w.ok) { console.error(w.error); process.exitCode = 2; }
    return;
  }
  // 防止未使用告警
  void fs; void os; void path;
  console.error('unknown mode: ' + mode);
  process.exitCode = 2;
}

main().catch(function (e) {
  console.error(e && e.stack ? e.stack : String(e));
  process.exitCode = 2;
});
