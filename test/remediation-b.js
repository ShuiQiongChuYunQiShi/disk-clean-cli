// test/remediation-b.js — B 整改：确认只对用户看过的对象有效
'use strict';
require('./_isolate.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const clean = require('../lib/clean.js');
const engine = require('../lib/engine.js');
const audit = require('../lib/audit.js');
const token = require('../lib/mcp/token.js');
const ledger = require('../lib/mcp/ledger.js');
const toolsMod = require('../lib/mcp/tools.js');
const taskRunner = require('../lib/task-runner.js');
const workerTasks = require('../lib/worker-tasks.js');
const recyclebin = require('../lib/recyclebin.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function low(s) { return String(s || '').toLowerCase(); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { /* ignore */ } }
function fakeStatfs() { return { bsize: 4096, bavail: 1000, bfree: 1000 }; }
function mkReport(roots, sugg, extra) {
  return Object.assign({ summary: { excludes: [], roots: roots }, suggestions: sugg || [], emptyDirSample: [] }, extra || {});
}
function itemKey(i) { return 'C:\\$Recycle.Bin\\S-1-5-21\\$R' + String(i).padStart(4, '0'); }
function recyItem(i, size, orig) {
  return { key: itemKey(i), size: size, originalPath: orig || ('C:\\Users\\X\\Documents\\file' + i + '.bin') };
}

(async function () {
  const baseParent = path.dirname(os.tmpdir());
  const tmp = path.join(baseParent, 'dsk-rem-b-' + process.pid + '-' + Date.now());
  fs.mkdirSync(tmp, { recursive: true });
  try {
    // ============ B1：空目录预览后加入新文件 → 拒绝、零写入 ============
    {
      const emptyDir = path.join(tmp, 'emptydir');
      fs.mkdirSync(emptyDir, { recursive: true });
      const rep = mkReport([tmp], [], { emptyDirSample: [emptyDir] });
      const plan = clean.buildPlan('empty-dirs', [emptyDir], rep);
      assert(plan.ok && plan.paths.length === 1, '空目录预览应成功');
      fs.writeFileSync(path.join(emptyDir, 'new.txt'), 'new');
      let runnerCalls = 0;
      const res = await clean.execute('empty-dirs', plan.paths, rep, false, {
        plan: plan, runPS: function () { runnerCalls++; return { ok: true, out: 'OK 1', err: '' }; },
        statfs: fakeStatfs, appendAudit: function () { return true; },
      });
      assert(res.ok === false && res.code === 'PLAN_STALE' && runnerCalls === 0, '空目录变非空后必须拒执且零写入：' + JSON.stringify(res));
      const fresh = clean.buildPlan('empty-dirs', [emptyDir], rep);
      assert(!fresh.ok && /非空|变化/.test(fresh.error), '重新预览应发现空目录已变化：' + JSON.stringify(fresh));
    }

    // ============ B2：重复件（1,100,000B）被改写为独有的 6B → 拒绝 ============
    {
      const d = path.join(tmp, 'dups');
      fs.mkdirSync(d, { recursive: true });
      const keep = path.join(d, 'keep.bin');
      const copy = path.join(d, 'copy.bin');
      const big = Buffer.alloc(1100000, 7);
      fs.writeFileSync(keep, big);
      fs.writeFileSync(copy, big);
      const rep = mkReport([tmp], [{ type: 'duplicates', estBytes: 1100000, groups: [{ size: 1100000, keep: keep, removable: [copy], scope: 'user' }] }]);
      const plan = clean.buildPlan('duplicates', [copy], rep);
      assert(plan.ok && plan.paths.length === 1, '重复件预览应成功');
      // 改写为独有的 6B 内容
      fs.writeFileSync(copy, Buffer.alloc(6, 9));
      let runnerCalls = 0;
      const res = await clean.execute('duplicates', plan.paths, rep, false, {
        plan: plan, runPS: function () { runnerCalls++; return { ok: true, out: 'OK 1', err: '' }; },
        statfs: fakeStatfs, appendAudit: function () { return true; },
      });
      assert(res.ok === false && res.code === 'PLAN_STALE' && runnerCalls === 0, '重复件被改写后必须拒执且零写入：' + JSON.stringify(res));
      const fresh = clean.buildPlan('duplicates', [copy], rep);
      assert(!fresh.ok && /内容已变化|不再相同/.test(fresh.error), '重新预览应发现重复件内容已变化：' + JSON.stringify(fresh));
      // 恢复内容但改成同大小不同内容 → 仍拒绝
      fs.writeFileSync(copy, big);
      const plan2 = clean.buildPlan('duplicates', [copy], rep);
      assert(plan2.ok, '恢复相同内容后应可重新预览');
      const big2 = Buffer.alloc(1100000, 8);
      fs.writeFileSync(copy, big2);
      const fresh2 = clean.buildPlan('duplicates', [copy], rep);
      assert(!fresh2.ok && /内容已变化|不再相同/.test(fresh2.error), '同大小不同内容也必须拒绝');
    }

    // ============ B3：MCP 报告替换 / 回收站预览后增项 ============
    {
      const d = path.join(tmp, 'mcp-dir');
      fs.mkdirSync(d, { recursive: true });
      const f = path.join(d, 'x.tmp');
      fs.writeFileSync(f, 'x');
      const rep1 = mkReport([tmp], [{ type: 'junk-temp', estBytes: 1, items: [{ label: 'x', bytes: 1, count: 1 }], paths: [f], pathItems: [{ path: f, bytes: 1 }] }]);
      const saved = audit.readJson(audit.reportFile());
      const origRun = taskRunner.runTask;
      try {
        audit.writeJson(audit.reportFile(), rep1);
        const tool = toolsMod.tools().find(function (t) { return t.name === 'disk_clean'; });
        const session = { id: 'b-report', tokens: new Map() };
        ledger.add(session, [f]);
        let execCalls = 0;
        taskRunner.runTask = async function (name, args) {
          if (!args.dryRun) execCalls++;
          if (args.dryRun) return { ok: true, dryRun: true, paths: args.paths, estBytes: 1 };
          return { ok: true, executed: 1, total: 1, note: 'fake' };
        };
        const pv = await tool.handler({ type: 'junk-temp' }, { session: session });
        assert(pv.ok && pv.dryRun && pv.planId, 'MCP 预览应签发 planId: ' + JSON.stringify(pv).slice(0, 160));
        // 替换报告（仍保留同一候选但内容指纹已变）
        audit.writeJson(audit.reportFile(), Object.assign({}, rep1, { marker: 'replaced' }));
        const cf = await tool.handler({ type: 'junk-temp', confirm: true, confirmToken: pv.confirmToken }, { session: session });
        assert(cf.ok === false && /变化/.test(cf.error || ''), '报告替换后确认必须拒绝：' + JSON.stringify(cf).slice(0, 200));
        assert(execCalls === 0, '报告替换后不得进入执行');

        // 回收站预览 1 项 → 确认前变成 5 项
        const origList = recyclebin.list;
        let recySeq = [[recyItem(1, 10)]];
        let listIdx = 0;
        recyclebin.list = function () {
          const i = Math.min(listIdx, recySeq.length - 1);
          listIdx++;
          return recySeq[i].slice();
        };
        try {
          audit.writeJson(audit.reportFile(), rep1);
          const session2 = { id: 'b-recy', tokens: new Map() };
          let recyExecCalls = 0;
          taskRunner.runTask = async function (name, args) {
            if (!args.dryRun) recyExecCalls++;
            return { ok: true, dryRun: args.dryRun, itemCount: 1, irreversible: true, paths: [], note: 'preview' };
          };
          const pvR = await tool.handler({ type: 'recycle-bin' }, { session: session2 });
          assert(pvR.ok && pvR.dryRun && pvR.itemCount === 1 && pvR.planId, '回收站预览应显示 1 项并签发 planId：' + JSON.stringify(pvR).slice(0, 200));
          recySeq.push([recyItem(1, 10), recyItem(2, 20), recyItem(3, 30), recyItem(4, 40), recyItem(5, 50)]);
          const cfR = await tool.handler({ type: 'recycle-bin', confirm: true, confirmToken: pvR.confirmToken }, { session: session2 });
          assert(cfR.ok === false && /不匹配|发生变化/.test(cfR.error || ''), '回收站增项后确认必须拒绝：' + JSON.stringify(cfR).slice(0, 200));
          assert(recyExecCalls === 0, '回收站增项后不得进入执行');

          // 引擎层：旧计划直接执行也必须拒绝且零写入；不可枚举时拒绝
          const beforeItems = [recyItem(1, 10)];
          const afterItems = [recyItem(1, 10), recyItem(2, 20), recyItem(3, 30), recyItem(4, 40), recyItem(5, 50)];
          let runnerCalls = 0;
          const oldPlan = clean.buildPlan('recycle-bin', [], null, { recycleList: function () { return beforeItems.slice(); } });
          assert(oldPlan.ok && oldPlan.itemCount === 1, '回收站旧计划 1 项');
          const stale = await clean.execute('recycle-bin', [], null, false, {
            plan: oldPlan,
            recycleList: function () { return afterItems.slice(); }, // 预览 1 项 → 执行前变成 5 项
            runPS: function () { runnerCalls++; return { ok: true, out: 'OK\n', err: '' }; },
            statfs: fakeStatfs, appendAudit: function () { return true; },
          });
          assert(stale.ok === false && stale.code === 'PLAN_STALE' && runnerCalls === 0, '回收站增项后旧计划执行必须拒绝：' + JSON.stringify(stale));
          // 枚举失败（执行前复核时）→ 不可逆操作拒绝执行
          const plan3 = clean.buildPlan('recycle-bin', [], null, { recycleList: function () { return [recyItem(1, 10)]; } });
          let runnerCalls3 = 0;
          const enumFail = await clean.execute('recycle-bin', [], null, false, {
            plan: plan3,
            recycleList: function () { throw new Error('枚举失败'); },
            runPS: function () { runnerCalls3++; return { ok: true, out: 'OK\n', err: '' }; },
            statfs: fakeStatfs, appendAudit: function () { return true; },
          });
          assert(enumFail.ok === false && runnerCalls3 === 0, '不可逆操作无法核实范围时必须拒绝：' + JSON.stringify(enumFail));
          const noPlan = clean.buildPlan('recycle-bin', [], null, { recycleList: function () { throw new Error('枚举失败'); } });
          assert(noPlan.ok === false && /无法枚举回收站/.test(noPlan.error), '无法枚举回收站时不得签发可执行计划');
        } finally {
          recyclebin.list = origList;
        }
      } finally {
        taskRunner.runTask = origRun;
        audit.writeJson(audit.reportFile(), saved);
      }
    }

    // ============ B1 分页：499/500/501/1203 精确集合/顺序/无重漏/截止一致 ============
    {
      const dataDir = path.join(tmp, 'page-data');
      fs.mkdirSync(dataDir, { recursive: true });
      const allPaths = [];
      const allItems = [];
      for (let i = 0; i < 1203; i++) {
        const name = 'f' + String(i).padStart(4, '0') + '.bin';
        const p = path.join(dataDir, name);
        fs.writeFileSync(p, 'x');
        allPaths.push(p);
        allItems.push({ path: p, bytes: 1 });
      }
      const cutoff = Date.now() + 24 * 3600 * 1000; // 未来截止，所有文件都算旧
      for (const n of [499, 500, 501, 1203]) {
        const subset = allPaths.slice(0, n);
        const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: n, items: allItems.slice(0, n) }]);
        const seen = [];
        const keys = [];
        let cursor = undefined;
        let pageIdx = 0;
        let lastPlanId = null;
        for (;;) {
          const plan = clean.buildPlan('stale-large', subset, rep, { olderThan: '24h', cutoffMs: cutoff, cursor: cursor });
          assert(plan.ok, 'N=' + n + ' page' + pageIdx + ' 计划应成功：' + JSON.stringify(plan).slice(0, 200));
          assert(plan.cutoffMs === cutoff, 'N=' + n + ' 每页 cutoff 必须一致');
          assert(plan.totalCount === n, 'N=' + n + ' totalCount 应=输入数');
          if (lastPlanId) assert(lastPlanId === plan.planId, 'N=' + n + ' 跨页计划指纹应稳定');
          lastPlanId = plan.planId;
          seen.push.apply(seen, plan.paths);
          for (const p of plan.paths) keys.push(low(guardNorm(p)));
          pageIdx++;
          if (!plan.nextCursor) {
            assert(plan.remaining === 0, 'N=' + n + ' 最后一页 remaining=0');
            break;
          }
          assert(plan.truncated === true && plan.remaining > 0, 'N=' + n + ' 非末页应标 truncated/remaining');
          cursor = plan.nextCursor;
          // 下一页不传 cutoffMs（且 now 设为未来不同值），应复用游标内嵌截止
          const nextCheck = clean.buildPlan('stale-large', subset, rep, { olderThan: '24h', cursor: cursor, now: Date.now() + 10 * 24 * 3600 * 1000 });
          assert(nextCheck.ok && nextCheck.cutoffMs === cutoff, 'N=' + n + ' 续页仅凭游标也必须复用原截止时刻：' + JSON.stringify({ got: nextCheck.cutoffMs, want: cutoff }));
        }
        assert(seen.length === n, 'N=' + n + ' 总项数应精确=' + n + '，实际 ' + seen.length);
        assert(new Set(seen.map(low)).size === n, 'N=' + n + ' 无重复');
        for (let i = 1; i < keys.length; i++) assert(keys[i - 1] < keys[i], 'N=' + n + ' 排序严格递增');
        const expectedPages = n === 499 ? [499] : (n === 500 ? [500] : (n === 501 ? [500, 1] : [500, 500, 203]));
        assert(pageIdx === expectedPages.length, 'N=' + n + ' 页数应为 ' + expectedPages.length + '，实际 ' + pageIdx);
        assert(JSON.stringify(seen.map(low).sort()) === JSON.stringify(subset.map(low).sort()), 'N=' + n + ' 集合与输入完全一致');
        assert(lastPlanId && lastPlanId.length >= 16, 'N=' + n + ' 应有计划指纹');
      }

      // 游标前后插入：旧计划指纹变化；完整重建无漏；后插项进入下一页，前插项需从第一页重审
      {
        const subset = allPaths.slice(0, 1203);
        const items = allItems.slice(0, 1203);
        const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 1203, items: items }]);
        const p1 = clean.buildPlan('stale-large', subset, rep, { olderThan: '24h', cutoffMs: cutoff });
        assert(p1.ok && p1.nextCursor, '前插测试 page1 应带游标');
        const cursor = p1.nextCursor;
        const oldPlanId = p1.planId;
        const beforeName = 'f0001a.bin'; // 排在游标之前
        const afterName = 'f0499a.bin'; // 排在游标之后（第 501 个附近）
        const beforePath = path.join(dataDir, beforeName);
        const afterPath = path.join(dataDir, afterName);
        fs.writeFileSync(beforePath, 'x');
        fs.writeFileSync(afterPath, 'x');
        const items2 = items.concat([{ path: beforePath, bytes: 1 }, { path: afterPath, bytes: 1 }]);
        const subset2 = subset.concat([beforePath, afterPath]);
        const rep2 = mkReport([tmp], [{ type: 'stale-large', estBytes: 205, items: items2 }]);
        const p2 = clean.buildPlan('stale-large', subset2, rep2, { olderThan: '24h', cutoffMs: cutoff, cursor: cursor });
        assert(p2.ok && p2.totalCount === 1205, '插入 2 项后重建计划应计 1205');
        assert(p2.planId !== oldPlanId, '集合变化后计划指纹必须变化（旧确认不可继续授权）');
        assert(p2.paths.map(low).indexOf(low(afterPath)) >= 0, '后插项应进入游标之后的下一页');
        assert(p2.paths.map(low).indexOf(low(beforePath)) < 0, '前插项不应被游标续页悄悄跳过（需从第一页重审）');
        const fullFresh = clean.buildPlan('stale-large', subset2, rep2, { olderThan: '24h', cutoffMs: cutoff });
        assert(fullFresh.ok && fullFresh.totalCount === 1205 && new Set(fullFresh.paths.map(low)).size === 500, '从头预览应看到全部 1205 项');
        // 同一 cutoff + cursor 重建总数为 1205；无遗漏只可能通过重新从头预览获得
        fs.unlinkSync(beforePath); fs.unlinkSync(afterPath);
      }
    }

    // ============ 上游 65 个 .tmp 不得静默截断 ============
    {
      const tree = path.join(tmp, 'tmp65tree');
      const temp = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'Temp');
      fs.mkdirSync(temp, { recursive: true });
      for (let i = 0; i < 65; i++) fs.writeFileSync(path.join(temp, 't' + String(i).padStart(2, '0') + '.tmp'), Buffer.alloc(1, 65));
      const repFile = path.join(tmp, 'tmp65-rep.json');
      const cfg = path.join(tmp, 'cfg65.json');
      fs.writeFileSync(cfg, JSON.stringify({ thresholds: { staleMinDays: 1, staleMinBytes: 1, dupMinBytes: 1, oldMinDays: 1, oldMinBytes: 1 }, scan: { mftPrepass: false } }));
      const r = await engine.run(['--roots', tree, '--suggest', '--no-mft', '--report', repFile, '--config', cfg]);
      assert(r && r.exitCode === 0, '65 tmp 扫描应成功');
      const rep = JSON.parse(fs.readFileSync(repFile, 'utf8'));
      const jt = (rep.suggestions || []).find(function (s) { return s.type === 'junk-temp'; });
      assert(jt && jt.paths.length === 65 && jt.estBytes === 65, '上游应保留全部 65 个 tmp（65B）：' + JSON.stringify({ n: jt && jt.paths.length, est: jt && jt.estBytes }));
      const cands = clean.pathsFromReport('junk-temp', rep);
      assert(cands.length === 65, 'pathsFromReport 不得截断 65 项，实际 ' + cands.length);
      const plan = clean.buildPlan('junk-temp', cands, rep);
      assert(plan.ok && plan.paths.length === 65 && plan.totalCount === 65 && plan.remaining === 0 && plan.nextCursor === null && plan.estBytes === 65,
        '计划应覆盖全部 65 项、剩余 0、无游标：' + JSON.stringify({ p: plan.paths && plan.paths.length, total: plan.totalCount, rem: plan.remaining, cur: plan.nextCursor, est: plan.estBytes }));
    }

    // ============ 报告 501 个空目录样本：上游不先取 500，正确分页 ============
    {
      const eRoot = path.join(tmp, 'empties');
      fs.mkdirSync(eRoot, { recursive: true });
      const dirs = [];
      for (let i = 0; i < 501; i++) {
        const p = path.join(eRoot, 'e' + String(i).padStart(4, '0'));
        fs.mkdirSync(p);
        dirs.push(p);
      }
      const rep = mkReport([tmp], [], { emptyDirSample: dirs });
      const got = clean.pathsFromReport('empty-dirs', rep);
      assert(got.length === 501, 'pathsFromReport 应返回全部 501 个空目录（旧实现截成 500），实际 ' + got.length);
      const p1 = clean.buildPlan('empty-dirs', got, rep);
      assert(p1.ok && p1.paths.length === 500 && p1.remaining === 1 && p1.truncated === true && p1.nextCursor, '首页 500 + 剩余 1 + 游标：' + JSON.stringify({ n: p1.paths && p1.paths.length, rem: p1.remaining, tr: p1.truncated }));
      const p2 = clean.pagePlan(p1, { cursor: p1.nextCursor });
      assert(p2.ok && p2.paths.length === 1 && p2.remaining === 0 && p2.nextCursor === null, '第二页应恰好 1 项');
      const all = p1.paths.concat(p2.paths).map(low).sort();
      assert(JSON.stringify(all) === JSON.stringify(dirs.map(low).sort()) && new Set(all).size === 501, '两页合集精确等于 501 个输入');
    }

    // ============ 部分失败：只重试失败项 ============
    {
      const d = path.join(tmp, 'partial');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'good.bin'), f2 = path.join(d, 'locked.bin');
      fs.writeFileSync(f1, Buffer.alloc(4, 1));
      fs.writeFileSync(f2, Buffer.alloc(8, 2));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 12, items: [{ path: f1, bytes: 4 }, { path: f2, bytes: 8 }] }]);
      const plan = clean.buildPlan('stale-large', [f1, f2], rep);
      assert(plan.ok && plan.paths.length === 2, '部分失败夹具计划应 2 项');
      const auditEntries = [];
      const fake1 = function (script) {
        const mm = /ReadAllText\('([^']+)'/.exec(script);
        const list = JSON.parse(fs.readFileSync(mm[1].replace(/''/g, "'"), 'utf8'));
        assert(list.length === 2 || list.length === 1, 'fake1 receives 2 or 1');
        fs.unlinkSync(list[0]); // 只移走第一项
        return { ok: true, out: 'ITEM 0 OK\nITEM 1 FAIL 文件被占用\nOK 1\n', err: '' };
      };
      const r1 = await clean.execute('stale-large', plan.paths, rep, false, {
        plan: plan, runPS: fake1, statfs: fakeStatfs, appendAudit: function (e) { auditEntries.push(e); return true; },
      });
      assert(r1.ok === true && r1.partial === true && r1.executed === 1 && r1.total === 2, '1/2 应报 partial：' + JSON.stringify(r1).slice(0, 240));
      assert(JSON.stringify((r1.failedPaths || []).map(low)) === JSON.stringify([low(f2)]) && JSON.stringify((r1.retryPaths || []).map(low)) === JSON.stringify([low(f2)]),
        '失败清单应只含 locked.bin：' + JSON.stringify(r1.failedPaths));
      assert(r1.logicalRemovedBytes === 4 && r1.recycledConfirmedBytes === 4, '逻辑量/确认量应只计成功项 4B');
      assert(auditEntries.length === 1 && auditEntries[0].result === 'partial' && auditEntries[0].items[0].status === 'moved' && auditEntries[0].items[1].status === 'failed',
        '审计应逐项记录 moved/failed');
      // 只重试失败项：新预览只含 f2，执行器只收到 f2
      let retryRequested = null;
      const r2 = await clean.execute('stale-large', r1.retryPaths, rep, false, {
        runPS: function (script) {
          const mm = /ReadAllText\('([^']+)'/.exec(script);
          retryRequested = JSON.parse(fs.readFileSync(mm[1].replace(/''/g, "'"), 'utf8'));
          fs.unlinkSync(retryRequested[0]);
          return { ok: true, out: 'ITEM 0 OK\nOK 1\n', err: '' };
        },
        statfs: fakeStatfs, appendAudit: function () { return true; },
      });
      assert(r2.ok && !r2.partial && r2.executed === 1 && r2.total === 1, '失败项重试应成功：' + JSON.stringify(r2).slice(0, 200));
      assert(retryRequested.length === 1 && low(retryRequested[0]) === low(f2), '重试只能请求失败项：' + JSON.stringify(retryRequested));
    }

    // ============ worker：报告变化导致父/子计划指纹不一致 → 拒绝 ============
    {
      const f = path.join(tmp, 'worker-change.bin');
      fs.writeFileSync(f, Buffer.alloc(5, 1));
      const rep1 = mkReport([tmp], [{ type: 'stale-large', estBytes: 5, items: [{ path: f, bytes: 5 }] }]);
      const saved = audit.readJson(audit.reportFile());
      try {
        audit.writeJson(audit.reportFile(), rep1);
        const pv = clean.buildPlan('stale-large', [f], rep1);
        assert(pv.ok, 'worker 前置计划');
        // 报告被替换为不含该路径的另一份
        audit.writeJson(audit.reportFile(), mkReport([tmp], []));
        let called = 0;
        const origExec = clean.execute;
        clean.execute = function () { called++; return { ok: true }; };
        const task = workerTasks.getTask('clean');
        const r = await task.run({ type: 'stale-large', paths: pv.paths, inputPaths: [f], expectedPlanId: pv.planId, dryRun: false, reportPath: audit.reportFile() },
          { progress: function () {}, isCancelled: function () { return false; } });
        clean.execute = origExec;
        assert(r && r.ok === false && called === 0, '报告替换后 worker 应拒绝且不调用执行器：' + JSON.stringify(r));
      } finally {
        audit.writeJson(audit.reportFile(), saved);
      }
    }

    console.log('PASS remediation-b.js（确认对象绑定：空目录/重复件内容/报告替换/回收站增项/分页 499-1203/游标/65 tmp/501 空目录/部分失败重试）');
  } finally {
    rmrf(tmp);
  }
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });

function guardNorm(p) { return String(p || '').replace(/\//g, '\\'); }
