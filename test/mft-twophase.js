// test/mft-twophase.js — MFT 两阶段扫描与降级（v0.7.3）
//
// 为什么需要这个文件：
//   MFT 直读比目录遍历快约 8 倍，但它只产出 总量/分类/Top目录/Top文件 ——
//   junk 点、空目录、时间分布、智能建议、整理候选全部依赖 walk() 的逐目录统计。
//   所以实现是"两阶段"：MFT 先出概览、walk 再补全。这里要守住的正是这条边界，
//   以及"任何一步不满足就静默降级到纯 walk"的承诺（ROADMAP.md:171 声明过但一直没实现）。
//
// 本测试**必须在无管理员权限下也能通过**——它验证的正是降级路径。
'use strict';
require('./_isolate.js');

const path = require('path');
const fs = require('fs');
const os = require('os');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const repo = path.join(__dirname, '..');
const engine = require('../lib/engine.js');

// 造一棵小树：若干文件 + 一个空目录。走真实 walk 路径。
function makeTree() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mft2-'));
  const sub = path.join(tmp, 'a', 'b');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'x.txt'), Buffer.alloc(4096, 'a'));
  fs.writeFileSync(path.join(tmp, 'y.log'), Buffer.alloc(2048, 'b'));
  fs.mkdirSync(path.join(tmp, 'empty-dir'));
  return tmp;
}

async function runScan(roots, extra) {
  const tmpRep = path.join(os.tmpdir(), 'dsk-mft2-rep-' + process.pid + '.json');
  const args = ['--roots', roots.join(';'), '--suggest', '--report', tmpRep].concat(extra || []);
  const r = await engine.run(args);
  let rep = null;
  try { rep = JSON.parse(fs.readFileSync(tmpRep, 'utf8')); } catch (e) { /* 下面断言会报 */ }
  try { fs.unlinkSync(tmpRep); } catch (e) { /* ignore */ }
  const md = tmpRep.replace(/\.json$/i, '.md');
  try { fs.unlinkSync(md); } catch (e) { /* ignore */ }
  return { run: r, report: rep };
}

(async function () {
  const tree = makeTree();
  try {
    // ---- 1. 非盘符根目录：必须不尝试 MFT，且给出可解释原因 ----
    const r1 = await runScan([tree]);
    assert(r1.run.exitCode === 0, '小树扫描应成功，实际 exit=' + r1.run.exitCode);
    const d1 = r1.run.data || {};
    assert(d1.mftOverview == null, '目录根不应产生 MFT 概览，实际：' + JSON.stringify(d1.mftOverview));
    assert(typeof d1.mftSkippedReason === 'string' && d1.mftSkippedReason.length > 0,
      '未跑 MFT 时必须给出原因（不能静默缺失），实际：' + JSON.stringify(d1.mftSkippedReason));
    assert(/盘符/.test(d1.mftSkippedReason), '原因应说明"扫描根不是盘符根"，实际：' + d1.mftSkippedReason);

    // ---- 2. 降级路径下，walk 的完整字段一个都不能少 ----
    // 这是关键：MFT 失败/跳过时，用户拿到的必须与"从来没有 MFT"完全一致。
    const rep1 = r1.report;
    assert(rep1 && rep1.summary, '报告应有 summary');
    assert(rep1.summary.status === 'done', '扫描应正常完成');
    assert(Array.isArray(rep1.category) && rep1.category.length > 0, '降级后 category 非空');
    assert(Array.isArray(rep1.topDirs), '降级后 topDirs 存在');
    assert(Array.isArray(rep1.topFiles), '降级后 topFiles 存在');
    assert(Array.isArray(rep1.junk), '降级后 junk 存在');
    assert(Array.isArray(rep1.suggestions), '降级后 suggestions 存在（这是 MFT 拿不到、必须靠 walk 的部分）');
    assert(rep1.summary.emptyDirs >= 1, '降级后应能数出空目录（MFT 永远给 0）');

    // ---- 3. --no-mft 显式关闭：原因文案必须准确 ----
    // 用小树而不是 C:\ —— 这里验证的是"开关是否生效"，不是 MFT 本身能不能跑；
    // 全盘扫描会让这个套件从几百毫秒变成一分钟，测试的价值/成本就失衡了。
    const r2 = await runScan([tree], ['--no-mft']);
    const d2 = r2.run.data || {};
    assert(d2.mftOverview == null, '--no-mft 时不应有 MFT 概览');
    assert(/--no-mft/.test(d2.mftSkippedReason || ''),
      '--no-mft 的优先级最高，原因应直接说明它，实际：' + d2.mftSkippedReason);

    // ---- 3b. 配置 scan.mftPrepass=false 关闭；--no-mft 仍优先 ----
    const cfgPath = path.join(os.tmpdir(), 'dsk-mft2-cfg-' + process.pid + '.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ scan: { mftPrepass: false } }), 'utf8');
    try {
      const r3 = await runScan([tree], ['--config', cfgPath]);
      const d3 = r3.run.data || {};
      assert(d3.mftOverview == null, '配置关闭时不应有 MFT 概览');
      assert(/scan\.mftPrepass/.test(d3.mftSkippedReason || ''),
        '配置关闭应给出 scan.mftPrepass=false 的原因，实际：' + d3.mftSkippedReason);
      const r4 = await runScan([tree], ['--config', cfgPath, '--no-mft']);
      const d4 = r4.run.data || {};
      assert(/--no-mft/.test(d4.mftSkippedReason || ''),
        '--no-mft 应优先于配置关闭，实际：' + d4.mftSkippedReason);
    } finally {
      try { fs.unlinkSync(cfgPath); } catch (e) { /* ignore */ }
    }

    // ---- 4. 条件分支的诚实性：MFT 概览若是粗分类，必须自我标注 ----
    // 真跑一次盘符根（仅在能快速完成的条件下）。C:\ 全盘约 40s，会拖慢整个测试套件，
    // 所以这里只做**静态约定检查**：源码里必须有 granularity 标注与"粗分类"说明。
    // 动态验证留给人工实测（已在本轮实测：MFT 291GB vs walk 383GB，差 24%，
    // 根因是 MFT 只按扩展名分类、walk 按目录语境细分）。
    const src = fs.readFileSync(path.join(repo, 'lib', 'engine-core.js'), 'utf8');
    assert(/granularity: 'coarse'/.test(src),
      'MFT 概览必须带 granularity=coarse 标记（否则调用方会以为它与最终报告同粒度）');
    assert(/粗分类/.test(src),
      'MFT 概览的 note 必须说明它是按扩展名粗分类（否则用户会以为两侧数字对不上是 bug）');

    // ---- 5. 取消：MFT 读取期间必须响应，且进度阶段不跳变 ----
    // 动态部分需要管理员（打开卷设备）；无权限时只打印原因，不当证据。
    const mftSrc = fs.readFileSync(path.join(repo, 'lib', 'mftscan.js'), 'utf8');
    assert(/shouldCancel/.test(mftSrc), 'mftscan 的读取循环必须检查 shouldCancel');
    assert(/shouldCancel/.test(src), 'engine-core 必须把取消信号传给 MFT 预扫');
    assert(/phase: 'walk'/.test(src), "walk 阶段的进度必须写 phase: 'walk'（否则 MFT→walk 字段跳变）");

    const mft = require('../lib/mftscan.js');

    // 5b. 取消语义的可注入测试：假 readFn，不需要管理员权限或真实卷。
    // 静态源码断言只能证明"字还在"，不能证明"每次读前真的检查了"。
    let reads = 0, cancels = 0;
    try {
      mft.readChunksWithCancel(
        { shouldCancel: () => { cancels++; return cancels > 1; } },
        65537 * 2,
        (offset, want) => { reads++; return want; },
        () => {}
      );
      assert(false, '取消后应抛出 CANCELLED');
    } catch (e) {
      assert(e && e.code === 'CANCELLED', '取消应抛 CANCELLED，实际：' + (e && e.message));
    }
    assert(reads === 1, '取消前只应读一块，实际读了 ' + reads + ' 块');

    const tCancel = Date.now();
    let cancelResult;
    try {
      const rr = mft.scan('C:', { shouldCancel: () => true });
      cancelResult = rr && rr.ok ? 'not-cancelled' : 'unavailable: ' + ((rr && rr.error) || 'unknown');
    } catch (e) {
      cancelResult = e && e.code === 'CANCELLED' ? 'cancelled' : 'threw: ' + (e && e.message);
    }
    const cancelMs = Date.now() - tCancel;
    if (/^unavailable/.test(cancelResult)) {
      console.log('   MFT 取消动态用例跳过（' + cancelResult + '；无管理员权限时属预期）');
    } else {
      assert(cancelResult === 'cancelled', 'MFT 应响应取消，实际：' + cancelResult);
      assert(cancelMs < 30000, 'MFT 取消应快速返回，实际 ' + cancelMs + 'ms');
      console.log('   MFT 取消实测：' + cancelMs + 'ms');
    }

    // ---- 6. MFT 概览绝不能参与清理决策 ----
    // 安全不变量：clean 的候选只从 walk 产出的 suggestions / emptyDirSample / summary.roots 来。
    // 把一个只在 mftOverview 里的路径喂给 clean.validate 必须被拒绝（哪怕它在扫描根内）。
    {
      const cleanLib = require('../lib/clean.js');
      const rep = {
        summary: { excludes: [], roots: ['C:\\__mft_invariant__\\'] },
        suggestions: [],
        emptyDirSample: [],
        mftOverview: {
          granularity: 'coarse',
          topFiles: [{ path: 'C:\\__mft_invariant__\\secret.dat', size: 100 }],
          topDirs: [{ path: 'C:\\__mft_invariant__\\', bytes: 100 }],
        },
      };
      const outside = cleanLib.validate('junk-temp', ['C:\\__outside__\\evil.dat'], rep);
      assert(outside.ok === false, '根外的 MFT 路径不得通过 clean.validate');
      const insideOnlyMft = cleanLib.validate('junk-temp', ['C:\\__mft_invariant__\\secret.dat'], rep);
      assert(insideOnlyMft.ok === false,
        '仅出现在 mftOverview 的路径不得通过 clean.validate（MFT 只作概览，不作决策）');
      for (const f of ['clean.js', 'organize.js', 'dedup.js']) {
        const src2 = fs.readFileSync(path.join(repo, 'lib', f), 'utf8');
        assert(!/mftOverview/.test(src2), f + ' 不应读取 mftOverview（决策字段只能来自 walk）');
      }
    }

    // ---- 7. T-04：topFiles 必须是完整路径 + bench 证据字段 ----
    {
      const mftLib = require('../lib/mftscan.js');
      assert(typeof mftLib.topFilePath === 'function', 'mftscan 应导出 topFilePath');
      assert(mftLib.topFilePath('D:', 'dir\\file.bin') === 'D:\\dir\\file.bin',
        'topFilePath 应拼接 drive + \\ + 相对路径：' + mftLib.topFilePath('D:', 'dir\\file.bin'));
      assert(mftLib.topFilePath('D:\\', 'dir\\file.bin') === 'D:\\dir\\file.bin', 'topFilePath 应容忍盘符尾部分隔符');
      assert(mftLib.topFilePath('C:', 'C:\\already\\abs.bin') === 'C:\\already\\abs.bin', 'topFilePath 不应重复拼接绝对路径');
      const mftSrc2 = fs.readFileSync(path.join(repo, 'lib', 'mftscan.js'), 'utf8');
      const tfBlock = mftSrc2.slice(mftSrc2.indexOf('const topFiles = []'), mftSrc2.indexOf('const topDirs ='));
      assert(/topFilePath\(drive, pFile\)/.test(tfBlock) && !/path:\s*r\.name/.test(tfBlock),
        'topFiles 必须用 topFilePath 输出完整路径（旧实现只写 basename）');
      const benchSrc = fs.readFileSync(path.join(repo, 'scripts', 'bench-scan.js'), 'utf8');
      assert(/peakRssMb/.test(benchSrc) && /topFilesPathOk/.test(benchSrc) && /shouldCancel/.test(benchSrc) && /--cancel/.test(benchSrc),
        'bench-scan 应包含峰值内存、topFiles 路径校验与取消验证（--cancel）');
      assert(/topFilesPathOk/.test(benchSrc) && !/console\.log\(JSON\.stringify\(out, null, 2\)\)/.test(benchSrc) === false,
        'bench-scan 应保留 --json 输出');
    }

    // ---- 8. R5：父链聚合不得有 8 层上限；配额子目录不得大于用户总计 ----
    {
      const mftLib = require('../lib/mftscan.js');
      assert(typeof mftLib.aggregateAncestors === 'function', 'mftscan 应导出 aggregateAncestors');
      const recs = new Map();
      const nameCache = new Map();
      // 12 层真实形态链：100 → 101 → … → 111 → 根（NTFS 根记录号 5）
      for (let i = 100; i <= 111; i++) {
        recs.set(i, { parentRef: i < 111 ? i + 1 : 5 });
        nameCache.set(i, 'lvl' + i);
      }
      const dirBytes = {}, dirFiles = {};
      mftLib.aggregateAncestors(dirBytes, dirFiles, nameCache, recs, 100, 100);
      for (let i = 100; i <= 111; i++) {
        assert(dirBytes['lvl' + i] === 100 && dirFiles['lvl' + i] === 1,
          '第 ' + i + ' 层祖先都应累加（旧实现最多 8 层）：' + JSON.stringify(dirBytes));
      }
      // 环保护：1→2→3→1 不得死循环
      const cyclic = new Map([[1, { parentRef: 2 }], [2, { parentRef: 3 }], [3, { parentRef: 1 }]]);
      const cycNames = new Map([[1, 'c1'], [2, 'c2'], [3, 'c3']]);
      const cb = {}, cf = {};
      const levels = mftLib.aggregateAncestors(cb, cf, cycNames, cyclic, 1, 50);
      assert(levels <= 4 && cb.c1 === 50 && cb.c2 === 50 && cb.c3 === 50, '环链应每层只累加一次后停止：' + JSON.stringify({ levels, cb }));
      // 与 quota 聚合对照：深层 AppData 计入用户根之后，子目录不可能大于用户总计
      const dirsFull = [
        { path: 'D:\\Users\\a', bytes: 2000, files: 2 },
        { path: 'D:\\Users\\a\\AppData', bytes: 1500, files: 1 },
        { path: 'D:\\Users\\a\\AppData\\Local', bytes: 1200, files: 1 },
      ];
      const agg = require('../lib/quota.js').aggregate(dirsFull, 'D:', 5000);
      const u = agg.users[0];
      const maxSub = Math.max.apply(null, u.subdirs.map(function (x) { return x.bytes; }));
      assert(maxSub <= u.bytes, '配额子目录不得大于用户总计：sub=' + maxSub + ' user=' + u.bytes);
    }

    console.log('PASS mft-twophase.js（降级/原因/字段完整性/粒度声明/取消/配置开关/决策隔离/topFiles 全路径与基准字段/父链聚合无深度上限）');
  } finally {
    try { fs.rmSync(tree, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
})().catch(function (e) {
  console.error('FAIL mft-twophase.js — ' + (e && e.message ? e.message : e));
  process.exit(1);
});
