// test/remediation-c.js — C 整改：结果和空间可核对（逐项收据/审计/空间分列/退出码）
'use strict';
require('./_isolate.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const clean = require('../lib/clean.js');
const audit = require('../lib/audit.js');
const recyclebin = require('../lib/recyclebin.js');
const ledger = require('../lib/mcp/ledger.js');
const toolsMod = require('../lib/mcp/tools.js');
const taskRunner = require('../lib/task-runner.js');
const serve = require('../lib/serve.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function low(s) { return String(s || '').toLowerCase(); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { /* ignore */ } }
function mkReport(roots, sugg, extra) {
  return Object.assign({ summary: { excludes: [], roots: roots }, suggestions: sugg || [], emptyDirSample: [] }, extra || {});
}
function statfsSeq(seq) {
  let i = 0;
  return function () {
    const v = seq[Math.min(i, seq.length - 1)];
    i++;
    if (v === 'throw') throw new Error('statfs 模拟失败');
    return { avail: v };
  };
}
function recyItem(i, size, orig) {
  return { key: 'C:\\$Recycle.Bin\\S-1-5-21\\$I' + String(i).padStart(4, '0'), size: size, originalPath: orig || ('C:\\Users\\X\\Documents\\f' + i + '.bin') };
}
function runCliFake(args, scenario, logFile, preload) {
  const scenFile = path.join(path.dirname(logFile), 'scen-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json');
  fs.writeFileSync(scenFile, JSON.stringify(scenario));
  const env = Object.assign({}, process.env, {
    NODE_OPTIONS: (process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + ' ' : '') + '--require ' + preload.replace(/[\\]/g, '/'),
    DSK_FAKE_LOG: logFile, DSK_FAKE_SCENARIO: scenFile,
  });
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'disk-clean.js')].concat(args), { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  let logs = [];
  try { logs = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).map(function (l) { return JSON.parse(l); }); } catch (e) { logs = []; }
  return { status: r.status, out: String(r.stdout || ''), err: String(r.stderr || ''), logs: logs };
}
async function jsonFetch(url, token, method, body) {
  const r = await fetch(url, {
    method: method || 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const txt = await r.text();
  let j = {}; try { j = JSON.parse(txt); } catch (e) { j = { raw: txt }; }
  return { status: r.status, body: j };
}

(async function () {
  const baseParent = path.dirname(os.tmpdir());
  const tmp = path.join(baseParent, 'dsk-rem-c-' + process.pid + '-' + Date.now());
  fs.mkdirSync(tmp, { recursive: true });
  const preload = path.join(__dirname, '_fake-system-preload.js');
  try {
    // ============ C2：回收站清空 2→0 / 2→1 / 2→2 / 枚举失败 / 空回收站 ============
    async function runRecycle(before, after, opts) {
      const o = opts || {};
      let calls = 0;
      const seq = Array.isArray(o.seq) ? o.seq : [before, before, after];
      const lister = function () {
        const v = seq[Math.min(calls, seq.length - 1)];
        calls++;
        if (v === 'throw') throw new Error('模拟枚举失败');
        return Array.isArray(v) ? v.map(function (x) { return Object.assign({}, x); }) : v;
      };
      const plan = clean.buildPlan('recycle-bin', [], null, { recycleList: lister });
      if (!plan.ok) return { planOk: false, planError: plan.error, calls: calls };
      let runnerCalls = 0;
      const audits = [];
      const res = await clean.execute('recycle-bin', [], null, false, {
        plan: plan, recycleList: lister,
        runPS: function () { runnerCalls++; return o.runResult || { ok: true, out: 'OK\n', err: '' }; },
        statfs: o.statfs || statfsSeq([100000, 100000]),
        appendAudit: function (e) { audits.push(e); return o.auditOk === false ? false : true; },
      });
      return { planOk: true, plan: plan, res: res, runnerCalls: runnerCalls, audits: audits, calls: calls };
    }
    const b2 = [recyItem(1, 10), recyItem(2, 10)];
    // 2→0 成功，卷可用空间前后持平（0 净增，不得由成功推算净增）
    {
      const x = await runRecycle(b2, [], { statfs: statfsSeq([100000, 100000]) });
      assert(x.planOk && x.res.ok === true && x.res.executed === 2 && x.res.total === 2 && x.runnerCalls === 1, '回收站 2→0 应成功 2/2：' + JSON.stringify(x.res).slice(0, 240));
      assert(x.res.logicalRemovedBytes === 20 && x.res.recycledConfirmedBytes === 20 && x.res.freedBytes === 20, '回收站 2→0 移走量 20B');
      assert(x.res.space && x.res.space.status === 'measured' && x.res.space.deltaBytes === 0, '卷可用空间前后差 0 应如实显示 0（允许零变化）：' + JSON.stringify(x.res.space));
      assert(x.res.items.length === 2 && x.res.items.every(function (it) { return it.status === 'removed' && it.recoveryKey === null; }), '回收站逐项审计应标 removed 且不可恢复');
      assert(x.audits.length === 1 && x.audits[0].result === 'ok' && x.audits[0].requested === 2 && x.audits[0].executed === 2 && x.audits[0].recycledConfirmedBytes === 20 && x.audits[0].space.status === 'measured',
        '审计应记录逐项/分类量/空间：' + JSON.stringify(x.audits[0]).slice(0, 260));
    }
    // 2→1：部分下降必须报 partial（旧版误报成功/空），审计 partial
    {
      const x = await runRecycle(b2, [recyItem(1, 10)]);
      assert(x.res.ok === false && x.res.partial === true && x.res.executed === 1 && x.res.total === 2, '回收站 2→1 应报部分完成：' + JSON.stringify(x.res).slice(0, 260));
      assert(x.res.failedPaths && x.res.failedPaths.length === 1 && low(x.res.failedPaths[0]) === low(recyItem(1, 10).originalPath), '失败/待核清单应列出剩余项');
      assert(x.res.recycledConfirmedBytes === 10 && x.res.logicalRemovedBytes === 10, '部分下降只计已移走项 10B');
      assert(x.audits.length === 1 && x.audits[0].result === 'partial' && x.audits[0].items.some(function (it) { return it.status === 'remaining'; }), '审计应为 partial 且逐项含 remaining');
    }
    // 2→2 且进程失败：失败 + 0 执行
    {
      const x = await runRecycle(b2, b2, { runResult: { ok: false, out: 'ERR blocked\n', err: 'blocked' } });
      assert(x.res.ok === false && x.res.executed === 0 && x.res.partial !== true, '回收站 2→2 应失败 0 执行：' + JSON.stringify(x.res).slice(0, 240));
      assert(x.res.recycledConfirmedBytes === 0 && x.res.logicalRemovedBytes === 0, '失败不得报移走量');
      assert(x.audits.length === 1 && x.audits[0].result === 'error' && x.audits[0].executed === 0, '审计应为 error/0');
    }
    // 两次枚举均抛错 → 计划阶段就拒绝（不可逆范围不可核实）
    {
      const x = await runRecycle(b2, [], { seq: ['throw', 'throw', 'throw'] });
      assert(x.planOk === false && /无法枚举回收站/.test(x.planError), '枚举失败应拒绝签发不可逆计划：' + JSON.stringify(x));
    }
    // 清空后枚举失败 → 结果未知，不得报成功或 0
    {
      const x = await runRecycle(b2, [], { seq: [b2, b2, 'throw'] });
      assert(x.res.ok === false && x.res.outcome === 'unknown' && x.res.executed === null, '清空后枚举失败必须报未知：' + JSON.stringify(x.res).slice(0, 260));
      assert(x.audits.length === 1 && x.audits[0].result === 'unknown' && x.audits[0].executed === null, '审计应标 unknown，不把未知当成功');
      assert(!/已清空/.test(x.res.note || ''), '未知结果不得用“已清空”文案');
    }
    // 空回收站：无动作成功且不调执行器
    {
      const x = await runRecycle([], [], { seq: [[], []] });
      assert(x.res.ok === true && x.res.noop === true && x.res.executed === 0 && x.runnerCalls === 0, '空回收站应 noop 且不调用执行器：' + JSON.stringify(x.res));
      assert(x.audits.length === 1 && x.audits[0].result === 'noop', '空回收站审计应标 noop');
    }
    // 审计失败（回收站）：如实报错
    {
      const x = await runRecycle(b2, [], { auditOk: false });
      assert(x.res.ok === false && x.res.auditFailed === true && /审计写入失败/.test(x.res.error || ''), '回收站审计失败必须报 ok:false+auditFailed：' + JSON.stringify(x.res).slice(0, 240));
    }

    // ============ C1/C3：普通清理：量分列 / 空间零负未知 / 占用 partial / 审计失败 / 恢复键 ============
    async function runNormal(files, report, opts) {
      const o = opts || {};
      const plan = clean.buildPlan('stale-large', files, report);
      if (!plan.ok) return { planOk: false, planError: plan.error };
      const audits = [];
      let requested = null;
      const runner = function (script) {
        const mm = /ReadAllText\('([^']+)'/.exec(script);
        requested = JSON.parse(fs.readFileSync(mm[1].replace(/''/g, "'"), 'utf8'));
        if (o.processFail) return { ok: false, out: '', err: '模拟 PowerShell 失败' };
        let out = ''; let okN = 0;
        for (let i = 0; i < requested.length; i++) {
          const fail = (typeof o.failIndex === 'number' && i === o.failIndex) || (Array.isArray(o.failIndexes) && o.failIndexes.indexOf(i) >= 0);
          if (fail) { out += 'ITEM ' + i + ' FAIL 模拟文件被占用\n'; continue; }
          if (o.remove !== false) { try { fs.rmSync(requested[i], { force: true }); } catch (e) { /* ignore */ } }
          out += 'ITEM ' + i + ' OK\n'; okN++;
        }
        out += 'OK ' + okN + '\n';
        return { ok: true, out: out, err: '' };
      };
      const res = await clean.execute('stale-large', plan.paths, report, false, {
        plan: plan, runPS: o.runPS || runner,
        statfs: o.statfs || statfsSeq([100000, 100000]),
        appendAudit: function (e) { audits.push(e); return o.auditOk === false ? false : true; },
        listRecycle: o.listRecycle,
      });
      return { planOk: true, plan: plan, res: res, audits: audits, requested: requested };
    }
    {
      const d = path.join(tmp, 'normal');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'n1.bin'), f2 = path.join(d, 'n2.bin');
      // 全成功但卷可用空间净增为负（其他进程并发写入），仍允许负值
      fs.writeFileSync(f1, Buffer.alloc(4, 1)); fs.writeFileSync(f2, Buffer.alloc(8, 2));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 12, items: [{ path: f1, bytes: 4 }, { path: f2, bytes: 8 }] }]);
      const x = await runNormal([f1, f2], rep, { statfs: statfsSeq([100000, 80000]), listRecycle: function () { return [{ key: 'K1', originalPath: f1, size: 4 }, { key: 'K2', originalPath: f2, size: 8 }]; } });
      assert(x.res.ok && !x.res.partial && x.res.executed === 2, '普通 2/2 成功');
      assert(x.res.estBytes === 12 && x.res.logicalRemovedBytes === 12 && x.res.recycledConfirmedBytes === 12, '预估/逻辑/确认量分列且相等 12B');
      assert(x.res.space.status === 'measured' && x.res.space.deltaBytes === -20000 && x.res.volumeDeltaBytes === -20000, '卷净变化允许为负：' + JSON.stringify(x.res.space));
      assert(x.res.items[0].recoveryKey === 'K1' && x.res.items[1].recoveryKey === 'K2', '逐项恢复键映射：' + JSON.stringify(x.res.items));
      assert(x.audits[0].items[0].recoveryKey === 'K1' && x.audits[0].items[1].status === 'moved', '审计含恢复键与逐项状态');
      assert(x.audits[0].logicalRemovedBytes === 12 && x.audits[0].recycledConfirmedBytes === 12 && x.audits[0].space.deltaBytes === -20000, '审计分列量与空间');
    }
    {
      // 成功但无法测量卷可用空间 → 显示未知，不得凭成功推算净增
      const d = path.join(tmp, 'normal-unknown');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'u1.bin'); fs.writeFileSync(f1, Buffer.alloc(6, 1));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 6, items: [{ path: f1, bytes: 6 }] }]);
      const x = await runNormal([f1], rep, { statfs: statfsSeq(['throw', 'throw']) });
      assert(x.res.ok && x.res.logicalRemovedBytes === 6, '成功但空间未知');
      assert(x.res.space.status === 'unknown' && x.res.volumeDeltaBytes === null, '无法测量时空间必须显示未知/null：' + JSON.stringify(x.res.space));
      assert(/未知/.test(x.res.note) && x.res.note.indexOf('已移入回收站') >= 0, '文案应明确卷变化未知：' + x.res.note);
    }
    {
      // 占用 1/2：逐项状态、失败清单、部分审计；且不打开真实回收站（runPS 注入时）
      const d = path.join(tmp, 'normal-partial');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'p1.bin'), f2 = path.join(d, 'p2.bin');
      fs.writeFileSync(f1, Buffer.alloc(4, 1)); fs.writeFileSync(f2, Buffer.alloc(8, 2));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 12, items: [{ path: f1, bytes: 4 }, { path: f2, bytes: 8 }] }]);
      const origList = recyclebin.list;
      let touched = 0;
      recyclebin.list = function () { touched++; throw new Error('不应读取真实回收站'); };
      let x;
      try { x = await runNormal([f1, f2], rep, { failIndexes: [1] }); }
      finally { recyclebin.list = origList; }
      assert(touched === 0, '注入执行器时不得访问真实回收站枚举');
      assert(x.res.ok && x.res.partial && x.res.executed === 1 && x.res.total === 2, '1/2 占用应 partial');
      assert(x.res.logicalRemovedBytes === 4 && x.res.recycledConfirmedBytes === 4, '只计成功项 4B');
      assert(JSON.stringify(x.res.failedPaths.map(low)) === JSON.stringify([low(f2)]), 'failedPaths 应只有被占用项');
      assert(x.res.items[0].status === 'moved' && x.res.items[1].status === 'failed' && /占用/.test(x.res.items[1].reason || ''), '逐项状态/原因应可核对：' + JSON.stringify(x.res.items));
      assert(x.audits[0].result === 'partial' && x.audits[0].items[1].status === 'failed', '审计应逐项标 partial');
    }
    {
      // 进程失败（无逐项输出）：0 成功失败
      const d = path.join(tmp, 'normal-procfail');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'pf1.bin'); fs.writeFileSync(f1, Buffer.alloc(5, 1));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 5, items: [{ path: f1, bytes: 5 }] }]);
      const x = await runNormal([f1], rep, { processFail: true });
      assert(x.res.ok === false && x.res.executed === 0 && /没有文件被移入回收站/.test(x.res.error), '进程失败应报失败 0 成功：' + JSON.stringify(x.res).slice(0, 240));
      assert(x.audits[0].result === 'error' && x.audits[0].executed === 0, '审计 error');
      assert(fs.existsSync(f1), '进程失败文件仍在');
    }
    {
      // 审计失败：清理已执行但审计写不进去必须报错且保留逐项结果
      const d = path.join(tmp, 'normal-auditfail');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'af1.bin'); fs.writeFileSync(f1, Buffer.alloc(3, 1));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 3, items: [{ path: f1, bytes: 3 }] }]);
      const x = await runNormal([f1], rep, { auditOk: false });
      assert(x.res.ok === false && x.res.auditFailed === true && /审计写入失败/.test(x.res.error || ''), '审计失败必须 ok:false+auditFailed：' + JSON.stringify(x.res).slice(0, 240));
      assert(x.res.executed === 1 && x.res.items.length === 1 && x.res.items[0].status === 'moved', '审计失败时仍回报逐项结果，不谎报未执行');
    }
    {
      // 测量不完整：顶层不存在/不可读不应返回 complete:true；execute 标记 freedBytesPartial
      const m = clean.measurePathBytes(path.join(tmp, 'definitely-missing'));
      assert(m.complete === false && m.bytes === 0, 'measurePathBytes 顶层不存在/不可读应 complete:false：' + JSON.stringify(m));
      const d = path.join(tmp, 'partial-measure');
      fs.mkdirSync(d, { recursive: true });
      const realF = path.join(d, 'real.bin'); fs.writeFileSync(realF, Buffer.alloc(4, 1));
      const ghostF = path.join(d, 'ghost.bin'); // 不存在（历史/消失项）
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 9, items: [{ path: realF, bytes: 4 }, { path: ghostF, bytes: 5 }] }]);
      const x = await runNormal([realF, ghostF], rep, { statfs: statfsSeq([100000, 100000]), failIndexes: [0] });
      assert(x.res.ok && x.res.partial && x.res.freedBytesPartial === true, '缺失项应置 freedBytesPartial：' + JSON.stringify(x.res).slice(0, 260));
      assert(x.audits[0].freedBytesPartial === true, '审计应保留 freedBytesPartial 标志');
    }
    {
      // 父子路径不可重复累计
      const d = path.join(tmp, 'parent-child');
      const parent = path.join(d, 'Temp');
      fs.mkdirSync(parent, { recursive: true });
      const child = path.join(parent, 'c.bin'); fs.writeFileSync(child, Buffer.alloc(30, 1));
      const rep = mkReport([tmp], [{ type: 'junk-temp', estBytes: 60, items: [{ label: 'x', bytes: 60, count: 2 }], paths: [parent, child], pathItems: [{ path: parent, bytes: 30 }, { path: child, bytes: 30 }] }]);
      const plan = clean.buildPlan('junk-temp', [parent, child], rep);
      assert(plan.ok && plan.paths.length === 1 && low(plan.paths[0]) === low(parent), '父子同时传入应收敛为父目录一项：' + JSON.stringify(plan.paths));
      assert(plan.estBytes === 30, '父子不可重复累计，estBytes 应=30：' + plan.estBytes);
      let requested = null;
      const res = await clean.execute('junk-temp', plan.paths, rep, false, {
        plan: plan,
        runPS: function (script) {
          const mm = /ReadAllText\('([^']+)'/.exec(script);
          requested = JSON.parse(fs.readFileSync(mm[1].replace(/''/g, "'"), 'utf8'));
          fs.rmSync(parent, { recursive: true, force: true });
          return { ok: true, out: 'ITEM 0 OK\nOK 1\n', err: '' };
        },
        statfs: statfsSeq([100000, 100000]), appendAudit: function () { return true; },
      });
      assert(requested.length === 1 && low(requested[0]) === low(parent), '执行器只应收到父目录一次');
      assert(res.ok && res.logicalRemovedBytes === 30 && res.recycledConfirmedBytes === 30, '逻辑量只计一次 30B：' + JSON.stringify({ l: res.logicalRemovedBytes, r: res.recycledConfirmedBytes }));
    }

    // ============ R2（v0.25.0）：收据语义 4 点 ============
    {
      // ① 无逐项行时不得凭 OK N 强标前 N 项 moved（旧实现假成功）
      const d = path.join(tmp, 'r2-noitem');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'a.bin'); fs.writeFileSync(f1, Buffer.alloc(4, 1));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 4, items: [{ path: f1, bytes: 4 }] }]);
      const plan = clean.buildPlan('stale-large', [f1], rep);
      const res = await clean.execute('stale-large', plan.paths, rep, false, {
        plan: plan,
        runPS: function () { return { ok: true, out: 'OK 1\n', err: '' }; }, // 无 ITEM 行且文件仍在
        statfs: statfsSeq([100000, 100000]), appendAudit: function () { return true; },
      });
      assert(res.ok === false && res.executed === 0 && res.items[0].status === 'failed',
        'R2 无逐项行不得凭 OK N 假成功：' + JSON.stringify({ ok: res.ok, executed: res.executed, items: res.items }));
    }
    {
      // ② recoveryUnverified 时 recycledConfirmedBytes 只计拿到 recoveryKey 的 moved 项
      const d = path.join(tmp, 'r2-unverified');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'a.bin'), f2 = path.join(d, 'b.bin');
      fs.writeFileSync(f1, Buffer.alloc(4, 1)); fs.writeFileSync(f2, Buffer.alloc(8, 2));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 12, items: [{ path: f1, bytes: 4 }, { path: f2, bytes: 8 }] }]);
      const x = await runNormal([f1, f2], rep, { listRecycle: function () { return [{ key: 'K1', originalPath: f1, size: 4 }]; } });
      assert(x.res.recoveryUnverified === true, 'R2 缺一个恢复键应标 recoveryUnverified：' + JSON.stringify(x.res).slice(0, 240));
      assert(x.res.recycledConfirmedBytes === 4 && x.res.recycledUnverifiedBytes === 8,
        'R2 未验证部分不得计入 recycledConfirmedBytes：' + JSON.stringify({ c: x.res.recycledConfirmedBytes, u: x.res.recycledUnverifiedBytes }));
      assert(x.res.logicalRemovedBytes === 12, 'R2 logicalRemovedBytes 仍为原路径消失的逻辑量 12');
      assert(x.audits[0].recycledConfirmedBytes === 4 && x.audits[0].recycledUnverifiedBytes === 8, 'R2 审计同步分列确认/未确认量');
    }
    {
      // ③ cleanedPathSet/cleanedKeySet：失败项/error/清空回收站通配符不得被认领；moved 项可认领
      const recycleIndex = require('../lib/recycle-index.js');
      const guard = require('../lib/guard.js');
      const d = path.join(tmp, 'r2-index');
      fs.mkdirSync(d, { recursive: true });
      const movedP = path.join(d, 'moved.bin'), failedP = path.join(d, 'failed.bin'), errP = path.join(d, 'err.bin');
      audit.appendAudit({ ts: new Date().toISOString(), type: 'stale-large', action: 'move-to-recycle-bin', paths: [movedP, failedP],
        items: [{ path: movedP, status: 'moved', recoveryKey: 'K-MOVED' }, { path: failedP, status: 'failed', recoveryKey: null }],
        result: 'partial', executed: 1 });
      audit.appendAudit({ ts: new Date().toISOString(), type: 'recycle-bin', action: 'empty-recycle-bin', paths: ['*:\\$RECYCLE.BIN'],
        items: [{ key: 'K-RB', originalPath: path.join(d, 'rb.bin'), status: 'removed', recoveryKey: null }], result: 'ok', executed: 1 });
      audit.appendAudit({ ts: new Date().toISOString(), type: 'stale-large', action: 'move-to-recycle-bin', paths: [errP], result: 'error', executed: 0 });
      const ps = recycleIndex.cleanedPathSet();
      const ks = recycleIndex.cleanedKeySet();
      assert(ps.has(guard.canonKey(movedP)) === true, 'R2 moved 项应可认领：' + movedP);
      assert(ps.has(guard.canonKey(failedP)) === false, 'R2 失败项不得被认领：' + failedP);
      assert(ps.has(guard.canonKey(errP)) === false, 'R2 error 条目的 paths 不得被认领：' + errP);
      assert(!Array.from(ps).some(function (p) { return /\$recycle\.bin$/i.test(p); }), 'R2 清空回收站通配符不得进入路径集合');
      assert(ks.has('k-moved') === true && ks.has('k-rb') === false, 'R2 key 集合只认 moved 恢复键');
      const matched = recycleIndex.matchToolCleaned([
        { key: 'K-MOVED', originalPath: movedP }, { key: 'K-FAIL', originalPath: failedP }, { key: 'K-ERR', originalPath: errP },
      ]);
      assert(matched.length === 1 && matched[0].key === 'K-MOVED', 'R2 matchToolCleaned 只应匹配成功项：' + JSON.stringify(matched));
    }
    {
      // ④ R7（v0.30.0）：escapedWhitelist（临时段逃生）写入审计
      const d = path.join(tmp, 'r7-escape');
      const escDir = path.join(d, 'Temp', 'sub');
      fs.mkdirSync(escDir, { recursive: true });
      fs.writeFileSync(path.join(escDir, 'x.tmp'), 'x');
      const rep = mkReport([tmp], [{ type: 'junk-temp', estBytes: 0, paths: [], pathItems: [] }]);
      const plan = clean.buildPlan('junk-temp', [escDir], rep);
      assert(plan.ok && Array.isArray(plan.escapedWhitelist) && plan.escapedWhitelist.length === 1,
        'R7 临时段逃生计划应记录 escapedWhitelist：' + JSON.stringify(plan).slice(0, 200));
      const audits = [];
      const res = await clean.execute('junk-temp', plan.paths, rep, false, {
        plan: plan,
        runPS: function () { fs.rmSync(escDir, { recursive: true, force: true }); return { ok: true, out: 'ITEM 0 OK\nOK 1\n', err: '' }; },
        statfs: statfsSeq([100000, 100000]), appendAudit: function (e) { audits.push(e); return true; },
      });
      assert(res.ok === true, 'R7 逃生执行应成功：' + JSON.stringify(res).slice(0, 200));
      assert(audits.length === 1 && Array.isArray(audits[0].escapedWhitelist) && audits[0].escapedWhitelist[0] === escDir,
        'R7 审计必须记录 escapedWhitelist：' + JSON.stringify(audits[0] && audits[0].escapedWhitelist));
    }
    {
      // ⑤ R9（v0.31.0）：共享收据字段单源 + 路径键单源
      const rec = clean.resultReceipt({ items: [{ path: 'x', status: 'moved' }], failedPaths: [], planId: '', recoveryUnverified: true, volumeDeltaBytes: undefined, space: { status: 'unknown' } }, 'PV-FALLBACK');
      assert(rec.planId === 'PV-FALLBACK' && rec.volumeDeltaBytes === null && rec.recoveryUnverified === true && Array.isArray(rec.items) && rec.space.status === 'unknown',
        'R9 resultReceipt 应归一共享收据字段（planId 回退/volumeDeltaBytes null/recoveryUnverified）：' + JSON.stringify(rec));
      const rec2 = clean.resultReceipt({ planId: 'P1', recycledUnverifiedBytes: 8 });
      assert(rec2.planId === 'P1' && rec2.recycledUnverifiedBytes === 8, 'R9 resultReceipt 保留 planId 与 recycledUnverifiedBytes');
      const guardR9 = require('../lib/guard.js');
      const safetyR9 = require('../lib/safety.js');
      assert(guardR9.normKey('C:/Users/X/../Y/') === 'c:\\users\\y' && guardR9.normKey('C:\\') === 'c:',
        'R9 guard.normKey 应词法归一+小写+去尾斜杠（含盘根）：' + guardR9.normKey('C:/Users/X/../Y/') + ' / ' + guardR9.normKey('C:\\'));
      assert(safetyR9.normKey('C:/Users/X/../Y/') === guardR9.normKey('C:/Users/X/../Y/'), 'R9 safety.normKey 应委托 guard.normKey');
      const cleanSrcR9 = fs.readFileSync(path.join(__dirname, '..', 'lib', 'clean.js'), 'utf8');
      const engSrcR9 = fs.readFileSync(path.join(__dirname, '..', 'lib', 'engine-core.js'), 'utf8');
      assert(/function keyOfPath\(p\) \{ return guard\.normKey\(p\); \}/.test(cleanSrcR9) && /function keyOf\(p\) \{ return guard\.normKey\(p\); \}/.test(engSrcR9),
        'R9 clean.keyOfPath / engine-core.keyOf 应委托 guard.normKey');
    }

    // ============ CLI：清空回收站零次执行假成功修复 + 退出码 ============
    {
      const cliTmp = path.join(tmp, 'cli');
      fs.mkdirSync(cliTmp, { recursive: true });
      const logFile = path.join(cliTmp, 'log.jsonl');
      const before = [recyItem(1, 10), recyItem(2, 10)];
      // 2→0 成功：exit 0，实际调用 Clear 一次
      {
        const r = runCliFake(['clean', 'recycle-bin', '--yes'], { recycleLists: [before, before, []], clearResult: { ok: true, out: 'OK\n', err: '' }, statfsSeq: [100000, 100000] }, path.join(cliTmp, 'log1.jsonl'), preload);
        const clears = r.logs.filter(function (x) { return x.op === 'clearRecycleBin'; });
        assert(r.status === 0 && clears.length === 1, 'CLI 回收站 2→0 应 exit 0 且执行 1 次：' + JSON.stringify({ st: r.status, clears: clears.length, out: r.out.slice(0, 300), err: r.err }));
        assert(/已清空|删除 2 项/.test(r.out) && r.out.indexOf('0/0') < 0, 'CLI 成功文案不得出现 0/0：' + r.out.slice(0, 300));
      }
      // 2→1 部分：exit 2，列出待核项
      {
        const r = runCliFake(['clean', 'recycle-bin', '--yes'], { recycleLists: [before, before, [before[0]]], clearResult: { ok: true, out: 'OK\n', err: '' }, statfsSeq: [100000, 100000] }, path.join(cliTmp, 'log2.jsonl'), preload);
        const clears = r.logs.filter(function (x) { return x.op === 'clearRecycleBin'; });
        assert(r.status === 2 && clears.length === 1, 'CLI 回收站 2→1 应 exit 2 且实际调用 1 次：' + JSON.stringify({ st: r.status, clears: clears.length, out: r.out.slice(0, 400), err: r.err }));
        assert(/待核|未完全清空/.test(r.out) && r.out.indexOf(before[0].originalPath) >= 0, 'CLI 部分清空应列出待核项：' + r.out.slice(0, 400));
      }
      // 2→2 进程失败：exit 1
      {
        const r = runCliFake(['clean', 'recycle-bin', '--yes'], { recycleLists: [before, before, before], clearResult: { ok: false, out: 'ERR blocked\n', err: '' }, statfsSeq: [100000, 100000] }, path.join(cliTmp, 'log3.jsonl'), preload);
        assert(r.status === 1 && /未完成|失败/.test(r.out + r.err), 'CLI 回收站失败应 exit 1：' + JSON.stringify({ st: r.status, out: r.out.slice(0, 300), err: r.err.slice(0, 200) }));
      }
      // 清空后枚举失败：exit 2，报结果未知
      {
        const r = runCliFake(['clean', 'recycle-bin', '--yes'], { recycleLists: [before, before, 'throw'], clearResult: { ok: true, out: 'OK\n', err: '' }, statfsSeq: [100000, 100000] }, path.join(cliTmp, 'log4.jsonl'), preload);
        assert(r.status === 2 && /结果未知/.test(r.out), 'CLI 清空后枚举失败应 exit 2 并报未知：' + JSON.stringify({ st: r.status, out: r.out.slice(0, 300) }));
      }
      // 清空前枚举失败：exit 1，不调用执行器
      {
        const r = runCliFake(['clean', 'recycle-bin', '--yes'], { recycleLists: ['throw'], statfsSeq: [100000, 100000] }, path.join(cliTmp, 'log5.jsonl'), preload);
        const clears = r.logs.filter(function (x) { return x.op === 'clearRecycleBin'; });
        assert(r.status === 1 && clears.length === 0, 'CLI 枚举失败应 exit 1 零执行：' + JSON.stringify({ st: r.status, clears: clears.length, out: r.out.slice(0, 200) }));
      }
      // 空回收站 noop：exit 0，不调用执行器
      {
        const r = runCliFake(['clean', 'recycle-bin', '--yes'], { recycleLists: [[], [], []], statfsSeq: [100000, 100000] }, path.join(cliTmp, 'log6.jsonl'), preload);
        const clears = r.logs.filter(function (x) { return x.op === 'clearRecycleBin'; });
        assert(r.status === 0 && clears.length === 0 && /当前为空/.test(r.out), 'CLI 空回收站应 noop exit 0：' + JSON.stringify({ st: r.status, clears: clears.length, out: r.out.slice(0, 200) }));
      }

      // 普通清理 CLI：成功 0 / 部分 2 / 执行器失败 1；请求路径与逐项失败输出
      function makeCliFiles(name) {
        const d = path.join(cliTmp, name);
        fs.mkdirSync(d, { recursive: true });
        const f1 = path.join(d, 'a.bin'), f2 = path.join(d, 'b.bin');
        fs.writeFileSync(f1, Buffer.alloc(4, 1)); fs.writeFileSync(f2, Buffer.alloc(8, 2));
        const repFile = path.join(d, 'rep.json');
        fs.writeFileSync(repFile, JSON.stringify(mkReport([cliTmp], [{ type: 'stale-large', estBytes: 12, items: [{ path: f1, bytes: 4 }, { path: f2, bytes: 8 }] }])));
        return { d: d, f1: f1, f2: f2, repFile: repFile };
      }
      {
        const fx = makeCliFiles('n-success');
        const r = runCliFake(['clean', 'stale-large', '--yes', '--report', fx.repFile], {
          removePaths: true, statfsSeq: [100000, 100000],
          recycleLists: [[{ key: 'C:\\$Recycle.Bin\\S-1-5-21\\$In1.bin', originalPath: fx.f1, size: 4 }, { key: 'C:\\$Recycle.Bin\\S-1-5-21\\$In2.bin', originalPath: fx.f2, size: 8 }]],
        }, path.join(cliTmp, 'n1.jsonl'), preload);
        assert(r.status === 0 && /已移入回收站 2\/2/.test(r.out) && /原路径逻辑大小减少约 12/.test(r.out) && /卷可用空间变化/.test(r.out),
          'CLI 普通成功应 exit 0 且分列逻辑量与卷变化：' + JSON.stringify({ st: r.status, out: r.out.slice(0, 400) }));
        assert(!fs.existsSync(fx.f1) && !fs.existsSync(fx.f2), 'CLI 替身已移走两份夹具');
      }
      {
        const fx = makeCliFiles('n-partial');
        const r = runCliFake(['clean', 'stale-large', '--yes', '--report', fx.repFile], {
          removePaths: true, failIndexes: [1], statfsSeq: [100000, 95000],
          recycleLists: [[{ key: 'C:\\$Recycle.Bin\\S-1-5-21\\$Ip1.bin', originalPath: fx.f1, size: 4 }]],
        }, path.join(cliTmp, 'n2.jsonl'), preload);
        assert(r.status === 2, 'CLI 普通 1/2 应 exit 2：' + JSON.stringify({ st: r.status, out: r.out.slice(0, 300), err: r.err.slice(0, 200) }));
        assert(r.out.indexOf(fx.f2) >= 0 && /待核|未全部完成/.test(r.out), 'CLI 部分失败应输出失败对象：' + r.out.slice(0, 400));
      }
      {
        const fx = makeCliFiles('n-procfail');
        const r = runCliFake(['clean', 'stale-large', '--yes', '--report', fx.repFile], { processFail: true, statfsSeq: [100000, 100000] }, path.join(cliTmp, 'n3.jsonl'), preload);
        assert(r.status === 1 && /没有文件被移入回收站/.test(r.out + r.err), 'CLI 执行器失败应 exit 1：' + JSON.stringify({ st: r.status, out: r.out.slice(0, 300), err: r.err.slice(0, 200) }));
        assert(fs.existsSync(fx.f1) && fs.existsSync(fx.f2), '失败时夹具仍在');
      }
    }

    // ============ MCP：部分成功/失败清单/freedBytesPartial 透出 ============
    {
      const d = path.join(tmp, 'mcp-c');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'm1.bin'), f2 = path.join(d, 'm2.bin');
      fs.writeFileSync(f1, Buffer.alloc(4, 1)); fs.writeFileSync(f2, Buffer.alloc(8, 2));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 12, items: [{ path: f1, bytes: 4 }, { path: f2, bytes: 8 }] }]);
      const saved = audit.readJson(audit.reportFile());
      const origRun = taskRunner.runTask;
      try {
        audit.writeJson(audit.reportFile(), rep);
        const tool = toolsMod.tools().find(function (t) { return t.name === 'disk_clean'; });
        const session = { id: 'c-mcp', tokens: new Map() };
        ledger.add(session, [f1, f2]);
        let phase = 0;
        taskRunner.runTask = async function (name, args) {
          if (args.dryRun) {
            return { ok: true, dryRun: true, paths: args.paths, estBytes: 12 };
          }
          return {
            ok: true, partial: true, executed: 1, total: 2, note: '请求 2，确认移走 1，待核 1',
            freedBytes: 4, logicalRemovedBytes: 4, recycledConfirmedBytes: 4, freedBytesPartial: true,
            space: { status: 'unknown', reason: '模拟' }, volumeDeltaBytes: null,
            failedPaths: [f2], retryPaths: [f2],
            items: [{ path: f1, status: 'moved', bytes: 4 }, { path: f2, status: 'failed', bytes: 8, reason: '占用' }],
          };
        };
        const pv = await tool.handler({ type: 'stale-large' }, { session: session });
        assert(pv.ok && pv.dryRun, 'MCP C 预览');
        const cf = await tool.handler({ type: 'stale-large', confirm: true, confirmToken: pv.confirmToken }, { session: session });
        assert(cf.ok === false && cf.partial === true && /failedPaths/.test(cf.error || ''), 'MCP 部分成功应 ok:false+partial+重试指引：' + JSON.stringify(cf).slice(0, 260));
        assert(JSON.stringify((cf.failedPaths || []).map(low)) === JSON.stringify([low(f2)]) && cf.freedBytesPartial === true && cf.space && cf.space.status === 'unknown',
          'MCP 结果应含失败清单、freedBytesPartial 与空间未知：' + JSON.stringify(cf).slice(0, 300));
      } finally {
        taskRunner.runTask = origRun;
        audit.writeJson(audit.reportFile(), saved);
      }
    }

    // ============ HTTP：部分成功 409 结构化 / 成功字段分列 ============
    {
      const d = path.join(tmp, 'http-c');
      fs.mkdirSync(d, { recursive: true });
      const f1 = path.join(d, 'h1.bin'), f2 = path.join(d, 'h2.bin');
      fs.writeFileSync(f1, Buffer.alloc(4, 1)); fs.writeFileSync(f2, Buffer.alloc(8, 2));
      const rep = mkReport([tmp], [{ type: 'stale-large', estBytes: 12, items: [{ path: f1, bytes: 4 }, { path: f2, bytes: 8 }] }]);
      const saved = audit.readJson(audit.reportFile());
      const origRun = taskRunner.runTask;
      let server = null;
      try {
        audit.writeJson(audit.reportFile(), rep);
        const token = 'c-http-token';
        let mode = 'partial';
        taskRunner.runTask = async function (name, args) {
          if (args.dryRun) return { ok: true, dryRun: true, paths: args.paths, estBytes: 12 };
          if (mode === 'partial') {
            return {
              ok: true, partial: true, executed: 1, total: 2, note: '部分完成', failedPaths: [f2], retryPaths: [f2],
              items: [{ path: f1, status: 'moved' }, { path: f2, status: 'failed' }],
              logicalRemovedBytes: 4, recycledConfirmedBytes: 4, freedBytesPartial: true,
              space: { status: 'unknown' }, volumeDeltaBytes: null, estBytes: 12,
            };
          }
          return {
            ok: true, partial: false, executed: 2, total: 2, note: '全部完成', failedPaths: [], retryPaths: [],
            logicalRemovedBytes: 12, recycledConfirmedBytes: 12, freedBytes: 12,
            space: { status: 'measured', deltaBytes: -20000, drive: 'C:' }, volumeDeltaBytes: -20000, estBytes: 12,
          };
        };
        server = serve.start({ port: 0, token: token, handleSignals: false });
        await new Promise(function (resolve, reject) { if (server.listening) return resolve(); server.once('listening', resolve); server.once('error', reject); });
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const pv = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'stale-large', paths: [], dryRun: true });
        assert(pv.status === 200 && pv.body.ok && pv.body.planId, 'HTTP C 预览应签发 planId');
        const part = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'stale-large', paths: pv.body.paths, dryRun: false, planId: pv.body.planId });
        assert(part.status === 409 && part.body.ok === false && part.body.partial === true, 'HTTP 部分成功应 409+partial：' + JSON.stringify(part).slice(0, 240));
        assert(JSON.stringify((part.body.failedPaths || []).map(low)) === JSON.stringify([low(f2)]) && part.body.freedBytesPartial === true && part.body.space.status === 'unknown',
          'HTTP 部分响应应带失败清单/不完整标志/空间未知：' + JSON.stringify(part.body).slice(0, 260));
        mode = 'ok';
        const pv2 = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'stale-large', paths: [], dryRun: true });
        const okRes = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'stale-large', paths: pv2.body.paths, dryRun: false, planId: pv2.body.planId });
        assert(okRes.status === 200 && okRes.body.ok && okRes.body.logicalRemovedBytes === 12 && okRes.body.recycledConfirmedBytes === 12 && okRes.body.volumeDeltaBytes === -20000,
          'HTTP 成功响应应分列逻辑量/确认量/卷净变化：' + JSON.stringify(okRes.body).slice(0, 280));
      } finally {
        taskRunner.runTask = origRun;
        audit.writeJson(audit.reportFile(), saved);
        if (server) await new Promise(function (r) { server.close(function () { r(); }); });
      }
    }

    console.log('PASS remediation-c.js（结果与空间可核对：回收站 2→0/2→1/2→2/枚举失败/空/审计失败、普通清理逐项/空间零负未知、父子不重复、CLI 退出码、MCP/HTTP 透出）');
  } finally {
    rmrf(tmp);
  }
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
