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
    // R6（v0.28.0）：能力跳过必须显式记录（旧实现只 console.log，汇总里看不到任何跳过）。
    const skips = [];

    // 1. Normal file (baseline)
    fs.writeFileSync(path.join(docs, 'base.bin'), buf);

    // 2. Symlink to file (should not double count or crash)
    const target = path.join(docs, 'base.bin');
    try {
      fs.symlinkSync(target, path.join(docs, 'link.bin'), 'file');
    } catch (e) {
      // Windows symlink requires admin/dev mode; record the skip explicitly (never silent)
      skips.push('symlink:' + (e.code || 'ERR'));
      console.log('SKIP symlink: ' + (e.code || e.message));
    }

    // 3. Junction (directory link) - should not cause cycle
    const subDir = path.join(docs, 'subdir');
    fs.mkdirSync(subDir);
    fs.writeFileSync(path.join(subDir, 'inner.txt'), 'x');
    try {
      fs.symlinkSync(subDir, path.join(docs, 'junction'), 'junction');
    } catch (e) {
      skips.push('junction:' + (e.code || 'ERR'));
      console.log('SKIP junction: ' + (e.code || e.message));
    }

    // 4. Long path (>260 chars) - should not crash
    const longName = ('long'.repeat(20)).slice(0, 240); // 240 chars filename
    try {
      fs.writeFileSync(path.join(docs, longName + '.txt'), 'long-path-test');
      var hasLong = true;
    } catch (e) {
      skips.push('longpath:' + (e.code || 'ERR'));
      console.log('SKIP longpath: ' + (e.code || e.message));
      hasLong = false;
    }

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

    // ---- D1：非目录根必须拒绝；--roots-json 保留含分号路径；--exclude 尾斜杠规范化 ----
    {
      const fileRoot = path.join(root, 'not-a-dir.txt');
      fs.writeFileSync(fileRoot, 'x', 'utf8');
      const f1 = await engine.run(['--roots', fileRoot]);
      assert(f1.exitCode === 1 && /不是目录/.test(f1.error || '') && f1.error.indexOf(fileRoot) >= 0,
        '文件作为扫描根必须失败并说明不是目录，实际 ' + f1.exitCode + ' ' + f1.error);
      const f2 = await engine.run(['--dir', fileRoot]);
      assert(f2.exitCode === 1 && /不是目录/.test(f2.error || ''), '--dir 指向文件必须失败：' + f2.error);

      const semiDir = path.join(root, 'semi;dir');
      fs.mkdirSync(semiDir, { recursive: true });
      fs.writeFileSync(path.join(semiDir, 'one.txt'), 'one', 'utf8');
      const rj = await engine.run(['--roots-json', JSON.stringify([semiDir]), '--suggest']);
      assert(rj.exitCode === 0 && rj.data && rj.data.summary.totalFiles === 1 &&
        rj.data.summary.roots.some(function (x) { return path.resolve(x) === path.resolve(semiDir); }),
        '--roots-json 必须原样保留含分号的根：' + JSON.stringify({ code: rj.exitCode, err: rj.error, roots: rj.data && rj.data.summary && rj.data.summary.roots, n: rj.data && rj.data.summary && rj.data.summary.totalFiles }));
      const badJson = await engine.run(['--roots-json', '{bad']);
      assert(badJson.exitCode === 1 && /--roots-json/.test(badJson.error || ''), '非法 --roots-json 必须失败：' + badJson.error);

      const excl = path.join(root, 'Users', 'Test', 'Documents', 'excluded-me');
      fs.mkdirSync(excl, { recursive: true });
      fs.writeFileSync(path.join(excl, 'x.txt'), 'x', 'utf8');
      const exRes = await engine.run(['--roots', root, '--exclude', excl + '\\', '--suggest']);
      assert(exRes.exitCode === 0 && exRes.data.summary.skipped.excluded >= 1,
        '--exclude 尾随反斜杠应被规范化并生效：' + JSON.stringify(exRes.data && exRes.data.summary && exRes.data.summary.skipped));
      const exRes2 = await engine.run(['--roots', root, '--exclude', excl, '--suggest']);
      assert(exRes2.exitCode === 0 && exRes2.data.summary.totalFiles === exRes.data.summary.totalFiles,
        '带/不带尾随反斜杠的 --exclude 应得到相同文件数：' + exRes.data.summary.totalFiles + ' vs ' + exRes2.data.summary.totalFiles);
    }

    // ---- R1：子目录缺失计入 skipped.missing 而不是 permission ----
    {
      const outDir = path.join(root, 'Users', 'Test', 'Documents', 'out');
      fs.mkdirSync(outDir, { recursive: true });
      const res2 = await engine.run(['--roots', outDir, '--suggest']);
      const sk = res2.data.summary.skipped;
      assert(sk && sk.missing === 0 && sk.permission === 0, '正常目录不应有 missing/permission：' + JSON.stringify(sk));
    }

    // ---- R2：同一进程并发 run 互不污染（每棵树不同，任何共享状态都会串号）----
    {
      const specs = [300, 5, 50];
      const trees = specs.map(function (n, i) {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-conc-' + i + '-'));
        for (let k = 0; k < n; k++) fs.writeFileSync(path.join(d, 'f' + k + '.txt'), 'x');
        return d;
      });
      try {
        const results = await Promise.all(trees.map(function (d) {
          return engine.run(['--roots', d, '--suggest']);
        }));
        results.forEach(function (r, i) {
          const roots = (r.data.summary.roots || []).map(function (x) { return path.resolve(x); });
          assert(roots.length === 1 && roots[0] === path.resolve(trees[i]),
            '并发 run ' + i + ' 的 roots 串号：' + JSON.stringify(roots) + ' 期望 ' + trees[i]);
          assert(r.data.summary.totalFiles === specs[i],
            '并发 run ' + i + ' 文件数串号：' + r.data.summary.totalFiles + ' 期望 ' + specs[i]);
        });
      } finally {
        trees.forEach(function (d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* ignore */ } });
      }
    }

    // ---- D5：全局并发上界（不再按深度嵌套 pool）+ TopN 最小堆 ----
    {
      const fsp = fs.promises;
      const origStat = fsp.stat;
      const concRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-edge-conc-'));
      let inFlight = 0, maxInFlight = 0;
      try {
        // 6 个子目录 × 30 个文件：旧实现每个子目录各开一组 pool(files)，可并发 180 个 stat；
        // 新实现全局信号量 CONCURRENCY=64 → 峰值必须 ≤64。
        for (let a = 0; a < 6; a++) {
          const d = path.join(concRoot, 'd' + a);
          fs.mkdirSync(d, { recursive: true });
          for (let k = 0; k < 30; k++) fs.writeFileSync(path.join(d, 'f' + k + '.txt'), 'x');
        }
        fsp.stat = async function () {
          inFlight++;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          try { return await origStat.apply(fsp, arguments); } finally { inFlight--; }
        };
        const rc = await engine.run(['--roots', concRoot, '--no-mft']);
        assert(rc.exitCode === 0 && rc.data.summary.totalFiles === 180, '并发上界用例扫描应成功：' + JSON.stringify(rc.error));
        assert(maxInFlight <= 64, 'engine 在途 fsp.stat 必须 ≤ CONCURRENCY(64)，实际峰值 ' + maxInFlight);
        assert(maxInFlight >= 2, 'engine 并发不应退化为完全串行（峰值 ' + maxInFlight + '）');
      } finally {
        fsp.stat = origStat;
        try { fs.rmSync(concRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }

      // TopN：150 个不同大小文件 → 报告（compact 前 30）必须是最大的 30 个且降序
      const topRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-edge-topn-'));
      try {
        for (let i = 1; i <= 150; i++) {
          const name = 'f' + String(i).padStart(3, '0') + '.bin';
          fs.writeFileSync(path.join(topRoot, name), Buffer.alloc(i, 0x62));
        }
        const rt = await engine.run(['--roots', topRoot, '--no-mft']);
        assert(rt.exitCode === 0, 'TopN 用例扫描应成功：' + JSON.stringify(rt.error));
        const tf = rt.data.topFiles;
        assert(Array.isArray(tf) && tf.length === 30, 'compact topFiles 应为 30 条，实际 ' + (tf && tf.length));
        assert(tf.every(function (x, i) { return i === 0 || tf[i - 1].bytes >= x.bytes; }), 'topFiles 必须按字节降序：' + JSON.stringify(tf.slice(0, 3)));
        assert(tf[0].bytes === 150 && tf[29].bytes === 121, 'topFiles 应保留最大的 30 个（150..121）：' + JSON.stringify([tf[0].bytes, tf[29].bytes]));
      } finally {
        try { fs.rmSync(topRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }

    // ---- R7（v0.30.0）：UNC 根前缀保留（splitSegs/rootPathOf/guard/safety/clean 计划，不触网）----
    {
      const core = require(path.join(__dirname, '..', 'lib', 'engine-core.js'));
      const pth = core._paths;
      const uncDir = '\\\\server\\share\\Users\\K\\AppData\\Local\\Temp';
      assert(JSON.stringify(pth.splitSegs(uncDir)) === JSON.stringify(['users', 'k', 'appdata', 'local', 'temp']),
        'R7 UNC splitSegs 应去掉 \\\\server\\share 前缀：' + JSON.stringify(pth.splitSegs(uncDir)));
      assert(JSON.stringify(pth.splitSegs('C:\\Users\\K\\AppData\\Local\\Temp')) === JSON.stringify(['users', 'k', 'appdata', 'local', 'temp']),
        'R7 盘符路径 splitSegs 行为不变');
      const rp = pth.rootPathOf(uncDir, 5);
      assert(rp === uncDir, 'R7 UNC rootPathOf 应保留 \\\\server\\share 前缀：' + rp);
      assert(pth.rootPathOf('C:\\Users\\K\\AppData\\Local\\Temp', 5) === 'C:\\Users\\K\\AppData\\Local\\Temp', 'R7 盘符路径 rootPathOf 行为不变');
      // guard.canonKey 对 UNC 不做 realpath（不阻塞/不触网），保留 UNC 前缀并小写
      const guardLib = require(path.join(__dirname, '..', 'lib', 'guard.js'));
      const t0 = Date.now();
      const ck = guardLib.canonKey(uncDir + '\\Sub');
      assert(ck === uncDir.toLowerCase() + '\\sub' && Date.now() - t0 < 2000, 'R7 guard.canonKey 应对 UNC 走词法归一且不阻塞：' + ck + ' (' + (Date.now() - t0) + 'ms)');
      // safety.checkPath：UNC 根内的路径不被判根外；另一个共享被判根外
      const safetyLib = require(path.join(__dirname, '..', 'lib', 'safety.js'));
      const ctx = safetyLib.makeContext({ roots: ['\\\\server\\share\\Users\\K'], excludes: [] });
      const inRoot = safetyLib.checkPath('\\\\server\\share\\Users\\K\\AppData\\Local\\Temp\\a.tmp', ctx, true);
      assert(inRoot.denied === false, 'R7 UNC 根内路径不应被判根外：' + JSON.stringify(inRoot));
      const outRoot = safetyLib.checkPath('\\\\other\\share\\Users\\K\\AppData\\Local\\Temp\\a.tmp', ctx, true);
      assert(outRoot.denied === true && outRoot.kind === 'outside-roots', 'R7 其他共享应被判根外：' + JSON.stringify(outRoot));
      // clean 计划往返（合成报告；对 UNC 的 lstat 用桩抛 ENOENT，避免 Windows 触网解析）
      const cleanLib = require(path.join(__dirname, '..', 'lib', 'clean.js'));
      const origLstat = fs.lstatSync;
      let plan;
      try {
        fs.lstatSync = function (p) {
          if (/^\\\\server\\share/i.test(String(p))) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
          return origLstat.apply(fs, arguments);
        };
        const rep = {
          summary: { excludes: [], roots: ['\\\\server\\share\\Users\\K'] },
          suggestions: [{ type: 'junk-temp', estBytes: 0, paths: [uncDir], pathItems: [{ path: uncDir, bytes: 0 }] }],
          emptyDirSample: [],
        };
        plan = cleanLib.buildPlan('junk-temp', [uncDir], rep);
      } finally { fs.lstatSync = origLstat; }
      assert(plan.ok && plan.paths.length === 1 && plan.paths[0] === uncDir, 'R7 UNC junk-temp 计划应保留原 UNC 路径：' + JSON.stringify(plan).slice(0, 200));
    }

    // R6（v0.28.0）：能力跳过不得静默 —— 显式汇总；symlink 与 junction 都不可用则判失败
    // （受控环境可设 DSK_ALLOW_SKIP_LINKS=1 显式降级，但必须在输出里看到 SKIP-RECORD）。
    console.log('SKIP-RECORD: ' + (skips.length ? skips.join(', ') : 'none'));
    const noLinkCapability = skips.some(function (s) { return s.indexOf('symlink:') === 0; }) &&
      skips.some(function (s) { return s.indexOf('junction:') === 0; });
    if (noLinkCapability && process.env.DSK_ALLOW_SKIP_LINKS !== '1') {
      throw new Error('FAIL: 本环境无法创建符号链接与 junction（' + skips.join(', ') +
        '）；链接跳过不可静默（受控环境可设 DSK_ALLOW_SKIP_LINKS=1 显式降级）');
    }
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch (e) {}
  }
}
main().catch(e => { console.error(e.message || e); process.exit(1); });
