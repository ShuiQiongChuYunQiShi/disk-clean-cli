// test/engine-edge.js - edge cases: permission, symlink, long path, OneDrive placeholder
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const path = require('path');
const fs = require('fs');
const os = require('os');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-edge-'));
  try {
    const docs = path.join(root, 'Users', 'Test', 'Documents');
    fs.mkdirSync(docs, { recursive: true });
    const buf = Buffer.alloc(1024 * 1024, 'y');

    // 1. Normal file (baseline)
    fs.writeFileSync(path.join(docs, 'base.bin'), buf);

    // 2. Symlink to file (should not double count or crash)
    const target = path.join(docs, 'base.bin');
    try {
      fs.symlinkSync(target, path.join(docs, 'link.bin'), 'file');
    } catch (e) {
      // Windows symlink requires admin/dev mode; skip if unavailable
      console.log('symlink skipped: ' + e.code);
    }

    // 3. Junction (directory link) - should not cause cycle
    const subDir = path.join(docs, 'subdir');
    fs.mkdirSync(subDir);
    fs.writeFileSync(path.join(subDir, 'inner.txt'), 'x');
    try {
      fs.symlinkSync(subDir, path.join(docs, 'junction'), 'junction');
    } catch (e) { console.log('junction skipped: ' + e.code); }

    // 4. Long path (>260 chars) - should not crash
    const longName = ('long'.repeat(20)).slice(0, 240); // 240 chars filename
    try {
      fs.writeFileSync(path.join(docs, longName + '.txt'), 'long-path-test');
      var hasLong = true;
    } catch (e) { console.log('long path skipped: ' + e.code); hasLong = false; }

    // 5. Zero-byte and hidden files
    fs.writeFileSync(path.join(docs, '.hidden'), '');
    fs.writeFileSync(path.join(docs, 'zero.dat'), '');

    // 6. OneDrive-like placeholder (cloud sync zone): must be EXCLUDED from dup candidates & stale suggestions
    const od = path.join(root, 'Users', 'Test', 'OneDrive');
    fs.mkdirSync(od, { recursive: true });
    fs.writeFileSync(path.join(od, 'placeholder.docx'), buf); // real content for test env
    // Make it stale+large so it would appear in stale-large if not excluded
    const old = new Date(Date.now() - 800 * 24 * 3600 * 1000);
    try { fs.utimesSync(path.join(od, 'placeholder.docx'), old, old); } catch (e) {}

    const engine = require(path.join(__dirname, '..', 'lib', 'engine.js'));
    const res = await engine.run(['--roots', root, '--suggest']);
    const out = res && res.data;
    assert(out && out.summary, 'summary exists');

    // OneDrive file counted in stats but NOT in destructive suggestions
    const odInStats = out.topFiles.some(f => f.path.toLowerCase().indexOf('onedrive') >= 0);
    console.log('OneDrive in stats (expected true): ' + odInStats);
    const stale = (out.suggestions || []).find(s => s.type === 'stale-large');
    if (stale) {
      const leaked = (stale.items || []).some(it => String(it.path).toLowerCase().indexOf('onedrive') >= 0);
      assert(!leaked, 'OneDrive path must NOT appear in stale-large suggestions');
    }
    const dups = (out.suggestions || []).find(s => s.type === 'duplicates');
    if (dups) {
      for (const g of dups.groups) {
        const all = [g.keep].concat(g.removable || []);
        assert(!all.some(p => String(p).toLowerCase().indexOf('onedrive') >= 0), 'OneDrive path must NOT appear in dup groups');
      }
    }

    // Baseline: base.bin + inner.txt + long.txt + .hidden + zero.dat + placeholder = at least 5
    assert(out.summary.totalFiles >= 5, 'totalFiles >= 5, got ' + out.summary.totalFiles);
    // No crash = pass; skipped counters exist
    assert(out.summary.skipped, 'skipped object present');

    // Duplicates: only base.bin counted once (link.bin is a reparse point, engine skips symlinks as dirs)
    if (dups) {
      // If symlink was created, it may appear in bySize; but dedupZone filter keeps only user zone
      dups.groups.forEach(function(g){
        if ((g.removable || []).some(p => p.toLowerCase().indexOf('link.bin') >= 0)) {
          throw new Error('symlink should not be removable duplicate');
        }
      });
    }
    console.log('edge OK: totalFiles=' + out.summary.totalFiles +
      ' skipped=' + JSON.stringify(out.summary.skipped));

    // ---- R1：不存在的扫描根必须失败，且不得覆盖已有报告 ----
    {
      const sentinel = path.join(root, 'sentinel-report.json');
      fs.writeFileSync(sentinel, '{"keep":1}', 'utf8');
      const missing = path.join(root, '__no_such_dir__');
      const r1 = await engine.run(['--roots', missing, '--report', sentinel]);
      assert(r1.exitCode === 1, '不存在的扫描根必须 exit 1，实际 ' + r1.exitCode);
      assert(/扫描根不存在或不可访问/.test(r1.error || '') && r1.error.indexOf(missing) >= 0,
        '错误必须点名不存在的根，实际：' + r1.error);
      assert(fs.readFileSync(sentinel, 'utf8') === '{"keep":1}', '不存在的根不得覆盖已有报告');
      const r2 = await engine.run(['--roots', root + ';' + missing, '--report', sentinel]);
      assert(r2.exitCode === 1 && r2.error.indexOf(missing) >= 0,
        '有效+无效混合根也必须整体失败并列出无效根，实际 ' + r2.exitCode + ' ' + r2.error);
      const r3 = await engine.run(['--dir', missing]);
      assert(r3.exitCode === 1 && /扫描目录不存在/.test(r3.error || ''), '--dir 不存在也必须失败，实际 ' + r3.exitCode);
    }

    // ---- R1：子目录缺失计入 skipped.missing 而不是 permission ----
    {
      const outDir = path.join(root, 'Users', 'Test', 'Documents', 'out');
      fs.mkdirSync(outDir, { recursive: true });
      const res2 = await engine.run(['--roots', outDir, '--suggest']);
      const sk = res2.data.summary.skipped;
      assert(sk && sk.missing === 0 && sk.permission === 0, '正常目录不应有 missing/permission：' + JSON.stringify(sk));
    }

    // ---- R2：同一进程并发 run 必须串行，各自结果不得串号 ----
    {
      const treeA = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-conc-a-'));
      const treeB = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-conc-b-'));
      try {
        for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(treeA, 'a' + i + '.txt'), 'a');
        for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(treeB, 'b' + i + '.txt'), 'b');
        const [ra, rb] = await Promise.all([
          engine.run(['--roots', treeA, '--suggest']),
          engine.run(['--roots', treeB, '--suggest']),
        ]);
        const rootsA = (ra.data.summary.roots || []).map(function (x) { return path.resolve(x); });
        const rootsB = (rb.data.summary.roots || []).map(function (x) { return path.resolve(x); });
        assert(rootsA.length === 1 && rootsA[0] === path.resolve(treeA),
          '并发 run A 的 roots 串号：' + JSON.stringify(rootsA) + ' 期望 ' + treeA);
        assert(rootsB.length === 1 && rootsB[0] === path.resolve(treeB),
          '并发 run B 的 roots 串号：' + JSON.stringify(rootsB) + ' 期望 ' + treeB);
        assert(ra.data.summary.totalFiles === 300 && rb.data.summary.totalFiles === 5,
          '并发 run 文件数串号：A=' + ra.data.summary.totalFiles + ' B=' + rb.data.summary.totalFiles);
      } finally {
        try { fs.rmSync(treeA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
        try { fs.rmSync(treeB, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch (e) {}
  }
}
main().catch(e => { console.error(e.message || e); process.exit(1); });
