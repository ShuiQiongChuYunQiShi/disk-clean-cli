// test/organize-plan.js — organize plan 的非空计划回归（v0.7.3）
//
// 为什么需要这个文件：
//   v0.7.0 的 f4e7ef3 删掉了 lib/organize.js 里的 `const BS`，但 plan() 里两处 dst 拼接
//   仍在引用它。结果是 `organize plan` 只要走到**非空计划**分支就抛
//   `ReferenceError: BS is not defined`，而该缺陷随 v0.7.0 / v0.7.1 / v0.7.2 三个版本发布。
//
//   两个既有套件都没抓到，原因各自不同：
//     · test/mcp-protocol.js 的 A11 用的是"无散落目录"的合成报告 → plan() 在构造 items
//       之前就 return，永远执行不到那一行；
//     · test/organize-safety.js 只测引擎层 `--organize`，完全绕过 lib/organize.js 的 plan()。
//
//   所以本文件专门构造一份**含散落候选**的报告，强制 plan() 走完整路径。
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）

const path = require('path');
const fs = require('fs');
const os = require('os');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-orgplan-'));
  try {
    const organize = require('../lib/organize.js');

    // ---- 1. 非空计划必须能跑通，且 dst 形态正确 ----
    // 直接喂一份最小报告：organize.plan 只依赖 organizeCandidates 字段。
    const reportFile = path.join(tmp, 'report.json');
    fs.writeFileSync(reportFile, JSON.stringify({
      organizeCandidates: [
        { path: 'C:\\Soft', bytes: 1024 * 1024 * 200, cat: '安装包' },
        { path: 'C:\\图吧工具箱', bytes: 1024 * 1024 * 100, cat: '其他' },
        { path: 'C:\\Users\\T\\OneDrive\\Documents\\Loose', bytes: 1024 * 1024 * 100, cat: '文档' },
        { path: 'C:\\Users\\T\\OneDrive\\Documents\\Loose2', bytes: 1024 * 1024 * 100, cat: '文档' },
      ],
    }), 'utf8');

    const plan = await organize.plan({ reportFile: reportFile });
    assert(plan.ok === true, 'plan 应返回 ok，实际：' + JSON.stringify(plan));
    assert(Array.isArray(plan.items), 'plan.items 应是数组');
    assert(plan.items.length === 2, '应生成 2 项计划，实际 ' + plan.items.length);
    assert(plan.dirCount === 2, 'dirCount 应为 2，实际 ' + plan.dirCount);

    // 关键断言：dst 必须拼出 <盘>:\整理区\<分类>\<名称>。
    // BS 未定义时这里根本到不了（上面 plan() 就抛了），所以这条同时也是回归锁。
    const first = plan.items[0];
    assert(first.dst === 'C:\\整理区\\安装包\\Soft',
      'dst 应为 C:\\整理区\\安装包\\Soft，实际：' + first.dst);
    const second = plan.items[1];
    assert(second.dst === 'C:\\整理区\\其他\\图吧工具箱',
      'dst 应为 C:\\整理区\\其他\\图吧工具箱，实际：' + second.dst);

    // ---- 2. 空计划仍应正常返回（保留原 A11 覆盖的路径）----
    const emptyFile = path.join(tmp, 'empty.json');
    fs.writeFileSync(emptyFile, JSON.stringify({ organizeCandidates: [] }), 'utf8');
    const emptyPlan = await organize.plan({ reportFile: emptyFile });
    assert(emptyPlan.ok === true, '空计划应返回 ok');
    assert(emptyPlan.items.length === 0, '空计划 items 应为空');

    // ---- 3. 报告缺失时给出可执行的错误（不是抛异常）----
    const missing = await organize.plan({ reportFile: path.join(tmp, 'nope.json') });
    assert(missing.ok === false, '缺失报告应返回 ok:false');
    assert(/未找到扫描报告/.test(missing.error), '错误应说明报告未找到，实际：' + missing.error);

    // ---- 4. rollback 的 token 必须绑定批次内容，而不是条数 ----
    // 只绑定条数时：dry-run 之后换成另一个同样条数的批次，旧 token 仍然匹配，
    // 审批对象与实际执行对象就可能不是同一批。
    const audit = require('../lib/audit.js');
    const mapF = audit.mapFile();
    fs.mkdirSync(path.dirname(mapF), { recursive: true });
    const oneItem = (name) => JSON.stringify([{
      ts: '2026-01-01T00:00:00Z',
      items: [{ src: path.join(tmp, name), dst: path.join(tmp, '整理区', name) }],
    }]);
    fs.writeFileSync(mapF, oneItem('a'));
    const p1 = await organize.rollback({ dryRun: true });
    assert(p1.ok && p1.batch, 'rollback dry-run 应返回批次摘要');
    fs.writeFileSync(mapF, oneItem('b'));   // 同数量、不同内容
    const p2 = await organize.rollback({ dryRun: true });
    assert(p1.items === p2.items, '两次预览条数应相同（构造前提）');
    assert(p1.batch !== p2.batch, '同数量不同批次必须得到不同摘要');
    const refused = await organize.rollback({ dryRun: false, expectBatch: p1.batch });
    assert(refused.ok === false && /已变化/.test(refused.error),
      '批次已变时必须拒绝执行，实际：' + JSON.stringify(refused));

    // ---- 5. 回滚 partial：失败项留在原批次（不追加反向批次），全部成功后弹出批次 ----
    {
      const audit2 = require('../lib/audit.js');
      const mapF2 = audit2.mapFile();
      const srcA = path.join(tmp, 'origA.txt');
      const srcB = path.join(tmp, 'origB.txt');
      const dstA = path.join(tmp, '整理区', '其他', 'origA.txt');
      const dstB = path.join(tmp, '整理区', '其他', 'origB.txt');
      fs.mkdirSync(path.dirname(dstA), { recursive: true });
      fs.writeFileSync(srcA, 'AAAA');
      fs.renameSync(srcA, dstA); // 只有 A 在整理区；B 缺失 -> 部分失败
      fs.writeFileSync(mapF2, JSON.stringify([{ ts: '2026-01-01T00:00:00Z', items: [
        { src: srcA, dst: dstA }, { src: srcB, dst: dstB },
      ] }]));
      const rb1 = await organize.rollback({ dryRun: false });
      assert(rb1.ok && rb1.partial === true && rb1.movedCount === 1 && rb1.failedCount === 1,
        'partial 回滚应成功 1 失败 1，实际 ' + JSON.stringify(rb1).slice(0, 200));
      assert(fs.existsSync(srcA) && !fs.existsSync(dstA), 'A 应已移回原位置');
      const mapAfter1 = audit2.readJson(mapF2);
      assert(Array.isArray(mapAfter1) && mapAfter1.length === 1 && mapAfter1[0].items.length === 1 && mapAfter1[0].items[0].src === srcB,
        '失败项应保留为原批次唯一待办（不得追加反向批次）：' + JSON.stringify(mapAfter1));
      // 补齐 B 后再次回滚，应成功并清空 map
      fs.writeFileSync(dstB, 'BBBB');
      const rb2 = await organize.rollback({ dryRun: false });
      assert(rb2.ok && rb2.movedCount === 1 && rb2.failedCount === 0, '剩余项应可回滚：' + JSON.stringify(rb2).slice(0, 160));
      assert(fs.existsSync(srcB) && !fs.existsSync(dstB), 'B 应已移回原位置');
      const mapAfter2 = audit2.readJson(mapF2);
      assert(!mapAfter2 || mapAfter2.length === 0, '全部回滚后 map 应为空：' + JSON.stringify(mapAfter2));
    }

    // ---- 6. 回滚全程持锁（评审 P2-5）：快捷方式恢复（PowerShell）期间锁必须被持有 ----
    {
      const cp = require('child_process');
      const audit3 = require('../lib/audit.js');
      const mapF3 = audit3.mapFile();
      const moved = path.join(tmp, 'rb-lock-moved.txt');
      const orig = path.join(tmp, 'rb-lock-orig.txt');
      fs.writeFileSync(moved, 'payload');
      fs.writeFileSync(mapF3, JSON.stringify([{
        ts: '2026-01-01T00:00:00Z',
        items: [{ src: orig, dst: moved }],
        shortcuts: [{ lnk: path.join(tmp, 'no-such.lnk'), oldTarget: 'C:\\x', newTarget: 'C:\\y' }],
      }]));
      const rbP = organize.rollback({ dryRun: false });
      const probe = new Promise(function (resolve) {
        const child = cp.spawn(process.execPath, [path.join(__dirname, '_statefile-worker.js'), 'lock-timeout', mapF3, '100'], {
          cwd: path.join(__dirname, '..'), env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', function (d) { out += d.toString('utf8'); });
        child.on('close', function () { resolve(out.trim()); });
      });
      const out = await probe;
      const rb = await rbP;
      assert(out === 'LOCK_TIMEOUT', '回滚执行期间应持有 organize-map 锁（子进程应超时），实际 ' + JSON.stringify(out));
      assert(rb && rb.ok === true, '回滚本身应成功：' + JSON.stringify(rb && rb.error));
      assert(fs.existsSync(orig) && !fs.existsSync(moved), '回滚应把文件移回原位');
    }

    console.log('PASS organize-plan.js');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
})().catch(function (e) {
  console.error('FAIL organize-plan.js — ' + (e && e.message ? e.message : e));
  process.exit(1);
});
