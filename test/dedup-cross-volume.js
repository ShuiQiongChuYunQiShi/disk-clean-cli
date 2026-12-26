// test/dedup-cross-volume.js — 跨卷重复报告（只读）与跨卷硬链接拒绝
//
// 为什么：硬链接只能在同一卷内。旧实现把跨卷组的空间也算进“可释放”，
// 且只在底层 fs.linkSync 报 EXDEV 时才失败。这里守住：
//   · summarizeVolumes 对合成 C:/D: 路径给出正确的组/汇总；
//   · scan 结果带 volumes/crossVolume 与汇总字段；
//   · validateGroupForHardlink 明确拒绝跨卷组（不依赖 EXDEV）。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const dedup = require('../lib/dedup.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

(async function () {
  let n = 0;

  // 1. 纯函数：合成路径（CI 只有 C:，不能依赖两个真实盘）
  {
    const groups = [
      { size: 100, files: [{ path: 'C:\\a\\x.bin' }, { path: 'C:\\b\\y.bin' }, { path: 'C:\\c\\z.bin' }] },
      { size: 200, files: [{ path: 'C:\\a\\p.bin' }, { path: 'D:\\b\\q.bin' }] },
      { size: 300, files: [{ path: 'd:/lower/case.bin' }, { path: 'D:\\x\\other.bin' }] },
    ];
    const s = dedup.summarizeVolumes(groups);
    assert(s.groups.length === 3, '应返回 3 组的注解');
    assert(s.groups[0].crossVolume === false && s.groups[0].volumes.join(',') === 'C:\\',
      '同卷组不应跨卷：' + JSON.stringify(s.groups[0]));
    assert(s.groups[1].crossVolume === true && s.groups[1].volumes.sort().join(',') === 'C:\\,D:\\',
      'C:/D: 混合组应标记跨卷：' + JSON.stringify(s.groups[1]));
    assert(s.groups[2].crossVolume === false, '大小写/正斜杠不应误判为跨卷：' + JSON.stringify(s.groups[2].volumes));
    assert(s.crossVolumeGroups === 1 && s.crossVolumeBytes === 200,
      '跨卷组数与字节应正确：' + JSON.stringify({ g: s.crossVolumeGroups, b: s.crossVolumeBytes }));
    assert(s.sameVolumeSaveBytes === (100 * 2) + (300 * 1),
      '同卷可硬链接节省应排除跨卷组：' + s.sameVolumeSaveBytes);
    n++;
  }

  // 1b. 移盘预览：把每组的副本集中到“文件最多的盘”，按目标盘汇总
  {
    const groups = [
      // C: 2 个、D: 1 个 → 目标 C:，移动 1 个，可合并 100*2
      { size: 100, files: [{ path: 'C:\\a\\x.bin' }, { path: 'C:\\b\\y.bin' }, { path: 'D:\\c\\z.bin' }] },
      // D: 2 个、C: 1 个 → 目标 D:，移动 1 个，可合并 200*2
      { size: 200, files: [{ path: 'D:\\a\\p.bin' }, { path: 'D:\\b\\q.bin' }, { path: 'C:\\c\\r.bin' }] },
      // 同卷组：不进入移盘计划
      { size: 300, files: [{ path: 'C:\\a\\m.bin' }, { path: 'C:\\b\\n.bin' }] },
    ];
    const plan = dedup.crossVolumePlan(groups);
    assert(plan.length === 2, '应按目标盘生成 2 条：' + JSON.stringify(plan));
    const c = plan.find((x) => x.target === 'C:\\');
    const d = plan.find((x) => x.target === 'D:\\');
    assert(c && c.groups === 1 && c.mergeableBytes === 200 && c.moves === 1,
      'C: 计划应合并 1 组 / 200 字节 / 移动 1 个：' + JSON.stringify(c));
    assert(d && d.groups === 1 && d.mergeableBytes === 400 && d.moves === 1,
      'D: 计划应合并 1 组 / 400 字节 / 移动 1 个：' + JSON.stringify(d));
    assert(dedup.crossVolumePlan([]).length === 0, '空输入应返回空计划');
    n++;
  }

  // 2. 真实 scan：同卷组带 crossVolume:false 与汇总字段
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-xvol-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.alloc(2048, 0x11));
      fs.writeFileSync(path.join(dir, 'b.bin'), Buffer.alloc(2048, 0x11));
      const r = await dedup.scan([dir], { minBytes: 1 });
      assert(r.ok && r.groups.length === 1, 'scan 应发现 1 组：' + JSON.stringify(r.groups));
      const g = r.groups[0];
      assert(g.crossVolume === false && Array.isArray(g.volumes) && g.volumes.length === 1,
        '同卷真实组应带 volumes/crossVolume：' + JSON.stringify({ v: g.volumes, c: g.crossVolume }));
      assert(r.crossVolumeGroups === 0 && r.crossVolumeBytes === 0 && r.sameVolumeSaveBytes === r.totalSaveBytes,
        '同卷扫描的汇总应与 totalSaveBytes 一致：' + JSON.stringify({ cg: r.crossVolumeGroups, cb: r.crossVolumeBytes, sv: r.sameVolumeSaveBytes, t: r.totalSaveBytes }));
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
    n++;
  }

  // 3. 跨卷组必须被硬链接校验明确拒绝（不靠 EXDEV）
  {
    const v = dedup.validateGroupForHardlink({ size: 10, files: [{ path: 'C:\\__xvol_probe__\\a.bin' }, { path: 'D:\\__xvol_probe__\\b.bin' }] });
    assert(v.ok === false && /跨越多个卷/.test(v.error || ''),
      '跨卷组必须被 validateGroupForHardlink 拒绝并说明原因：' + JSON.stringify(v));
    // 同卷但不存在：仍按“不可访问”拒绝（证明前面的卷检查不是唯一失败原因）
    const v2 = dedup.validateGroupForHardlink({ size: 10, files: [{ path: 'C:\\__xvol_nope__\\a.bin' }, { path: 'C:\\__xvol_nope__\\b.bin' }] });
    assert(v2.ok === false && /不可访问/.test(v2.error || ''), '同卷不存在文件应按不可访问拒绝：' + JSON.stringify(v2));
    n++;
  }

  // 4. D1：非目录根必须明确拒绝（旧实现静默返回 0 组重复）
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-xvol-badroot-'));
    try {
      const fileRoot = path.join(dir, 'not-a-dir.bin');
      fs.writeFileSync(fileRoot, 'x');
      const r = await dedup.scan([fileRoot], { minBytes: 1 });
      assert(r.ok === false && /不是目录/.test(r.error || '') && r.error.indexOf(fileRoot) >= 0,
        '普通文件作为去重扫描根必须失败并说明不是目录：' + JSON.stringify(r));
      const r2 = await dedup.scan([fileRoot, dir], { minBytes: 1 });
      assert(r2.ok === false, '有效+无效混合根也应整体失败：' + JSON.stringify(r2).slice(0, 160));
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
    n++;
  }

  // 5. D1/P1-15：PowerShell 回退不能再把路径拼进 -Command（$ / 反引号会被求值）
  //    强制 fs.linkSync 失败走回退，路径含 `$`、反引号、&、;、空格；修复前 PowerShell 解析
  //    失败或误解析，修复后通过 -File 位置参数建立硬链接。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-xvol-hl-'));
    const origLink = fs.linkSync;
    try {
      const keep = path.join(dir, 'keep $evil `tick` & ;.bin');
      const victim = path.join(dir, 'victim $evil `tick` & ;.bin');
      fs.writeFileSync(keep, 'same-content');
      fs.linkSync = function () { const e = new Error('forced fallback for test'); e.code = 'EPERM'; throw e; };
      const r = dedup.createHardlink(keep, victim);
      assert(r.ok === true && r.via === 'powershell', 'fs.linkSync 失败时 PowerShell 回退应成功（特殊字符路径）：' + JSON.stringify(r));
      assert(fs.statSync(keep).nlink === 2 && fs.statSync(victim).nlink === 2,
        '回退后 nlink 应为 2：' + JSON.stringify({ k: fs.statSync(keep).nlink, v: fs.statSync(victim).nlink }));
      assert(fs.readFileSync(victim, 'utf8') === 'same-content', '硬链接内容应一致');
    } finally {
      fs.linkSync = origLink;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
    n++;
  }

  // 6. D5/P2-6：目录遍历并发由全局信号量限制（不再按目录深度嵌套 pool）
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-xvol-conc-'));
    const fsp = fs.promises;
    const origStat = fsp.stat;
    let inFlight = 0, maxInFlight = 0;
    try {
      // 4 个子目录 × 20 个文件：旧实现每层目录各开一组 pool，子目录的文件 stat
      // 可并发到 4×16=64；全局信号量应把在途 fsp.stat 压回 ≤16。
      for (let a = 0; a < 4; a++) {
        const d = path.join(dir, 'd' + a);
        fs.mkdirSync(d, { recursive: true });
        for (let k = 0; k < 20; k++) fs.writeFileSync(path.join(d, 'f' + k + '.dat'), 'x');
      }
      fsp.stat = async function () {
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        try { return await origStat.apply(fsp, arguments); } finally { inFlight--; }
      };
      const r = await dedup.scan([dir], { minBytes: 1000000 });
      assert(r.ok === true, '并发限制用例扫描应成功：' + JSON.stringify(r).slice(0, 160));
      assert(maxInFlight <= 16, 'dedup 在途 fsp.stat 必须 ≤ CONCURRENCY(16)，实际峰值 ' + maxInFlight);
      assert(maxInFlight >= 2, '并发限制不应退化为完全串行（峰值 ' + maxInFlight + '）');
    } finally {
      fsp.stat = origStat;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
    n++;
  }

  console.log('PASS dedup-cross-volume.js（' + n + ' 组断言：合成跨卷统计、真实同卷 scan 字段、跨卷硬链接拒绝、非目录根拒绝、PS 回退注入安全、并发信号量上界）');
})().catch(function (e) {
  console.error(e && e.stack ? e.stack : String(e));
  process.exitCode = 1;
});
