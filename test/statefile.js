// test/statefile.js — 状态文件跨进程锁 / 原子事务 / 并发回归（T-02）
//
// 为什么需要：
//   ~/.disk-clean/ 下的 config / dedup-map / health-history / audit / reports 都是
//   读-改-写。旧实现只有“临时文件 + rename”保证不写半截 JSON，但并发进程会各自读到旧值
//   再写回（丢更新），轮转/裁剪还可能删掉别人刚写入的记录。本套件用真实子进程并发执行
//   状态事务，守住锁与原子写；并覆盖配置损坏保护、CAS、过期锁接管等边界。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const WORKER = path.join(__dirname, '_statefile-worker.js');
const statefile = require('../lib/statefile.js');
const configLib = require('../lib/config.js');
const auditLib = require('../lib/audit.js');
const dedupLib = require('../lib/dedup.js');
const reportLib = require('../lib/report.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function waitSync(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* ignore */ } }

function runWorker(args, opts) {
  const o = opts || {};
  return new Promise(function (resolve) {
    const p = spawn(process.execPath, [WORKER].concat(args), {
      cwd: ROOT, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '', timedOut = false, settled = false, timer = null;
    function finish(code, signal) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: code, signal: signal || null, out: out.trim(), err: err.trim(), timedOut: timedOut });
    }
    // v0.33.0：真正使用 opts.timeoutMs（旧实现忽略超时，worker 卡死会挂住整套）；
    // 超时 kill 后仍 resolve，由调用方断言 timedOut/code 失败。
    if (o.timeoutMs) timer = setTimeout(function () { timedOut = true; try { p.kill(); } catch (e) { /* ignore */ } }, o.timeoutMs);
    p.stdout.on('data', function (d) { out += d.toString('utf8'); });
    p.stderr.on('data', function (d) { err += d.toString('utf8'); });
    p.on('error', function (e) { err += String(e && e.message ? e.message : e); finish(-1, null); });
    p.on('close', function (code, signal) { finish(code, signal); });
  });
}
function spawnNode(args) {
  return new Promise(function (resolve) {
    const p = spawn(process.execPath, args, { cwd: ROOT, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', function (d) { out += d.toString('utf8'); });
    p.stderr.on('data', function (d) { err += d.toString('utf8'); });
    p.on('close', function (code) { resolve({ code: code, out: out.trim(), err: err.trim() }); });
  });
}
function tmpName(prefix) { return path.join(os.tmpdir(), 'dsk-statefile-' + prefix + '-' + process.pid + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)); }
function rmQuiet(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { /* ignore */ } }

async function main() {
  let n = 0;
  const tmp = tmpName('case');
  fs.mkdirSync(tmp, { recursive: true });

  try {
    // 1. 原子写 + readJsonState + 不残留临时/锁文件
    {
      const f = path.join(tmp, 'atomic.json');
      const w1 = statefile.atomicWriteJson(f, { n: 1 });
      assert(w1.ok, 'atomicWriteJson 应成功：' + (w1.error || ''));
      const s1 = statefile.readJsonState(f);
      assert(s1.exists && !s1.parseError && s1.value.n === 1 && /^[0-9a-f]{64}$/.test(s1.rev),
        'readJsonState 应返回内容与 sha256 rev');
      const w2 = statefile.atomicWriteJson(f, { n: 2 });
      assert(w2.ok && statefile.readJsonState(f).value.n === 2, '原子覆盖写应生效');
      assert(!fs.readdirSync(tmp).some(function (x) { return x.indexOf('.atomic.json.tmp-') === 0; }),
        '原子写不应残留临时文件');
      assert(!fs.existsSync(f + '.lock'), 'atomicWriteJson 不应残留锁文件');
      n++;
    }

    // 2. mutateJsonSync：返回 result / rev / CAS 冲突 / skip / DELETE
    {
      const f = path.join(tmp, 'mutate.json');
      const r1 = statefile.mutateJsonSync(f, function (cur) {
        return { value: { count: ((cur && cur.count) || 0) + 1 }, result: { added: 1 } };
      });
      assert(r1.ok && r1.wrote && r1.value.count === 1 && r1.result.added === 1 && r1.rev,
        'mutateJsonSync 应写入并返回 value/result/rev');
      const oldRev = r1.rev;
      const r2 = statefile.mutateJsonSync(f, function (cur) { return { value: { count: cur.count + 1 } }; });
      assert(r2.ok && r2.value.count === 2 && r2.rev !== oldRev, '第二次 mutate 应更新 rev');
      const rCas = statefile.mutateJsonSync(f, function () { return { value: { count: 999 } }; }, { expectedRev: oldRev });
      assert(!rCas.ok && rCas.code === 'CAS_CONFLICT', 'expectedRev 过期应返回 CAS_CONFLICT');
      assert(statefile.readJsonState(f).value.count === 2, 'CAS 冲突不得覆盖文件');
      const rSkip = statefile.mutateJsonSync(f, function (cur) { return { skip: true, result: { unchanged: cur.count } }; });
      assert(rSkip.ok && rSkip.skipped && rSkip.result.unchanged === 2 && rSkip.value.count === 2,
        'skip 应返回当前值且不写盘');
      const rDel = statefile.mutateJsonSync(f, function () { return statefile.DELETE; });
      assert(rDel.ok && rDel.deleted && !fs.existsSync(f), 'DELETE 应删除文件');
      const rMiss = statefile.mutateJsonSync(f, function (cur, meta) {
        assert(cur === null && meta.exists === false, '不存在文件应传 null + exists=false');
        return { value: { fromMissing: true } };
      });
      assert(rMiss.ok && statefile.readJsonState(f).value.fromMissing, '不存在文件应可创建');
      n++;
    }

    // 3. 锁重入 / 存活锁超时 / 过期锁接管
    {
      const f = path.join(tmp, 'lock.json');
      let depthOk = false;
      statefile.withLockSync(f, function () {
        withLockSafe();
        function withLockSafe() {
          withLockInner();
        }
        function withLockInner() {
          statefile.withLockSync(f, function () { depthOk = true; });
        }
      });
      assert(depthOk, '同进程嵌套 withLockSync 应可重入');
      assert(!fs.existsSync(f + '.lock'), '锁释放后不应残留锁文件');

      let childOut = null;
      statefile.withLockSync(f, function () {
        childOut = spawnSync(process.execPath, [WORKER, 'mutate-once', f, '150'], {
          cwd: ROOT, env: process.env, windowsHide: true, encoding: 'utf8', timeout: 10000,
        });
      });
      assert(childOut && childOut.status === 2 && /LOCK_TIMEOUT/.test(childOut.stdout || ''),
        '存活的锁未释放时子进程应 LOCK_TIMEOUT，实际 ' + JSON.stringify({ st: childOut && childOut.status, out: childOut && childOut.stdout }));
      const after = spawnSync(process.execPath, [WORKER, 'mutate-once', f, '2000'], {
        cwd: ROOT, env: process.env, windowsHide: true, encoding: 'utf8', timeout: 10000,
      });
      assert(after.status === 0 && /OK/.test(after.stdout || ''), '锁释放后子进程应成功获取锁');

      // 死进程 + 过期 mtime 的锁应被原子隔离并清理；不得残留 .stale-* 或 .lock
      const deadLock = f + '.lock';
      const old = new Date(Date.now() - 60000);
      fs.writeFileSync(deadLock, JSON.stringify({ pid: 2147483646, host: os.hostname(), nonce: 'dead', createdAt: old.toISOString() }), 'utf8');
      try { fs.utimesSync(deadLock, old, old); } catch (e) { /* ignore */ }
      const rStale = statefile.mutateJsonSync(f, function () { return { value: { recovered: true } }; }, { staleMs: 1000, timeoutMs: 2000 });
      assert(rStale.ok && statefile.readJsonState(f).value.recovered, '过期锁应被安全接管并完成写入：' + JSON.stringify(rStale));
      assert(!fs.existsSync(deadLock), '过期锁清理后不应残留 .lock');
      assert(!fs.readdirSync(tmp).some(function (x) { return x.indexOf('lock.json.lock.stale-') === 0; }),
        '过期锁隔离文件应被清理');
      n++;
    }

    // 3b. 异步锁同进程可重入 + 心跳不刷新/不删除别人的锁（评审 P2-1）
    {
      const f = path.join(tmp, 'async-lock.json');
      let inner = null, syncInside = null;
      const outer = await statefile.withLock(f, async function () {
        inner = await statefile.withLock(f, async function () { return 'inner-ok'; }, { timeoutMs: 200 });
        syncInside = statefile.withLockSync(f, function () { return 'sync-ok'; }, { timeoutMs: 200 });
        return 'outer-ok';
      }, { timeoutMs: 500 });
      assert(outer === 'outer-ok' && inner === 'inner-ok' && syncInside === 'sync-ok',
        '嵌套 withLock 应可重入（旧实现会超时）：' + JSON.stringify({ outer, inner, syncInside }));
      assert(!fs.existsSync(f + '.lock'), '异步重入释放后不应残留锁文件');

      // 锁被别的持有者替换后：心跳不得刷新新锁 mtime，finally 也不得删除新锁
      const lockFile = f + '.lock';
      let fakeMtimePreserved = false;
      await statefile.withLock(f, async function () {
        const fake = JSON.stringify({ pid: process.pid, host: os.hostname(), nonce: 'other-owner', createdAt: new Date().toISOString() });
        fs.writeFileSync(lockFile, fake, 'utf8');
        const old = new Date(Date.now() - 5000);
        try { fs.utimesSync(lockFile, old, old); } catch (e) { /* ignore */ }
        await new Promise(function (r) { setTimeout(r, 140); }); // 至少跨过两次 50ms 心跳
        const st = fs.statSync(lockFile);
        fakeMtimePreserved = (Date.now() - st.mtimeMs) >= 4000;
      }, { timeoutMs: 500, heartbeatMs: 50, staleMs: 30000 });
      assert(fakeMtimePreserved, '锁被替换后心跳不得刷新别人的锁 mtime');
      assert(fs.existsSync(lockFile) && /other-owner/.test(fs.readFileSync(lockFile, 'utf8')),
        '释放时不得删除非本进程 nonce 的锁文件');
      try { fs.unlinkSync(lockFile); } catch (e) { /* ignore */ }
      n++;
    }

    // 4. 跨进程丢更新回归：4 进程 × 15 次事务（mutator 内 busy-wait 放大竞态）
    {
      const f = path.join(tmp, 'counter.json');
      const jobs = [];
      for (let i = 0; i < 4; i++) jobs.push(runWorker(['increment', f, '15', '8'], { timeoutMs: 30000 }));
      const res = await Promise.all(jobs);
      for (const r of res) assert(r.code === 0, '自增子进程失败：' + JSON.stringify(r));
      const val = statefile.readJsonState(f).value;
      assert(val && val.count === 60, '并发 4×15 次自增后计数应为 60，实际 ' + (val && val.count));
      assert(!fs.existsSync(f + '.lock'), '并发事务后不应残留锁文件');
      n++;
    }

    // 4b. v0.33.0：瞬时 EPERM 重试（Windows delete-pending / 杀毒扫描占用）——确定性注入
    {
      // open(.lock, 'wx') 第一次 EPERM → 视为瞬时锁竞争，重试成功
      const f = path.join(tmp, 'eperm-open.json');
      const origOpen = fs.openSync;
      let lockEperm = 1;
      fs.openSync = function (p, flags) {
        if (String(p).endsWith('.lock') && flags === 'wx' && lockEperm > 0) {
          lockEperm--;
          const e = new Error('simulated EPERM open lock'); e.code = 'EPERM'; throw e;
        }
        return origOpen.apply(fs, arguments);
      };
      let r;
      try {
        r = statefile.mutateJsonSync(f, function () { return { value: { v: 1 } }; }, { retryMs: 5, timeoutMs: 2000 });
      } finally { fs.openSync = origOpen; }
      assert(r && r.ok && r.value.v === 1 && lockEperm === 0,
        'open(.lock, wx) 瞬时 EPERM 应重试成功（v0.33.0）：' + JSON.stringify(r));
      assert(!fs.existsSync(f + '.lock'), 'EPERM 重试成功后不应残留锁文件');
      n++;

      // unlink(.lock) 瞬时 EPERM → releaseLock 短重试成功、无锁残留
      const f2 = path.join(tmp, 'eperm-unlink.json');
      const origUnlink = fs.unlinkSync;
      let lockUnlinkEperm = 1;
      fs.unlinkSync = function (p) {
        if (String(p).endsWith('.lock') && lockUnlinkEperm > 0) {
          lockUnlinkEperm--;
          const e = new Error('simulated EPERM unlink lock'); e.code = 'EPERM'; throw e;
        }
        return origUnlink.apply(fs, arguments);
      };
      let r2;
      try {
        r2 = statefile.mutateJsonSync(f2, function () { return { value: { v: 2 } }; }, { retryMs: 5, timeoutMs: 2000 });
      } finally { fs.unlinkSync = origUnlink; }
      assert(r2 && r2.ok && r2.value.v === 2 && lockUnlinkEperm === 0,
        'releaseLock unlink 瞬时 EPERM 应重试成功（v0.33.0）：' + JSON.stringify(r2));
      assert(!fs.existsSync(f2 + '.lock'), 'unlink 重试后不应残留锁文件');
      n++;

      // rename(tmp → target) 瞬时 EPERM → 既有 rename 重试仍生效
      const f3 = path.join(tmp, 'eperm-rename.json');
      const origRename = fs.renameSync;
      let renameEperm = 1;
      fs.renameSync = function (a, b) {
        if (String(a).indexOf('.eperm-rename.json.tmp-') >= 0 && String(b) === f3 && renameEperm > 0) {
          renameEperm--;
          const e = new Error('simulated EPERM rename'); e.code = 'EPERM'; throw e;
        }
        return origRename.apply(fs, arguments);
      };
      let r3;
      try {
        r3 = statefile.mutateJsonSync(f3, function () { return { value: { v: 3 } }; }, { retryMs: 5, timeoutMs: 2000 });
      } finally { fs.renameSync = origRename; }
      assert(r3 && r3.ok && r3.value.v === 3 && renameEperm === 0, 'rename 瞬时 EPERM 应重试成功：' + JSON.stringify(r3));
      n++;

      // 4c. v0.41.0：锁自校验失败（读回内容无法解析）时必须清理自己刚创建的锁，重试可成功
      {
        const fsc = path.join(tmp, 'selfcheck.json');
        const lockFileSc = fsc + '.lock';
        const origRead = fs.readFileSync;
        let badReads = 1;
        fs.readFileSync = function (p) {
          if (String(p) === lockFileSc && badReads > 0) {
            badReads--;
            return 'not-a-json';
          }
          return origRead.apply(fs, arguments);
        };
        let rv = null;
        try {
          rv = statefile.withLockSync(fsc, function () { return 'ok'; }, { timeoutMs: 2000, retryMs: 30, staleMs: 30000 });
        } finally {
          fs.readFileSync = origRead;
        }
        assert(rv === 'ok', '锁自校验失败应清理自有锁并在重试后成功：' + JSON.stringify(rv));
        assert(!fs.existsSync(lockFileSc), '自校验失败后不应残留锁文件');
        n++;
      }

      // 持续 EPERM（每次 open 都失败）：受 timeoutMs 约束最终 LOCK_TIMEOUT，而非立刻抛 EPERM
      const f4 = path.join(tmp, 'eperm-always.json');
      const origOpen2 = fs.openSync;
      let openCalls = 0;
      fs.openSync = function (p, flags) {
        if (String(p).endsWith('.lock') && flags === 'wx') {
          openCalls++;
          const e = new Error('simulated persistent EPERM'); e.code = 'EPERM'; throw e;
        }
        return origOpen2.apply(fs, arguments);
      };
      let r4;
      try {
        r4 = statefile.mutateJsonSync(f4, function () { return { value: { v: 4 } }; }, { retryMs: 10, timeoutMs: 120 });
      } finally { fs.openSync = origOpen2; }
      assert(r4 && !r4.ok && r4.code === 'LOCK_TIMEOUT' && openCalls > 1,
        '持续 EPERM 应重试到超时并返回 LOCK_TIMEOUT（不是立刻 EPERM）：' + JSON.stringify({ r: r4, openCalls: openCalls }));
      n++;

      // 原子写失败保留错误码（旧实现丢 code）
      const f5 = path.join(tmp, 'write-code.json');
      const origRename2 = fs.renameSync;
      fs.renameSync = function (a, b) {
        if (String(b) === f5) { const e = new Error('simulated EACCES rename'); e.code = 'EACCES'; throw e; }
        return origRename2.apply(fs, arguments);
      };
      let w5;
      try { w5 = statefile.atomicWriteJson(f5, { v: 5 }); } finally { fs.renameSync = origRename2; }
      assert(w5 && w5.ok === false && w5.code === 'EACCES', '原子写失败必须保留错误码（v0.33.0）：' + JSON.stringify(w5));
      n++;
    }

    // 5. 并发 CLI config set：改不同键都必须保留（锁内 load→setKey→save）
    {
      const cfgFile = path.join(tmp, 'config-concurrent.json');
      const updates = [
        ['thresholds.looseMinDays', '11'],
        ['thresholds.looseMinBytes', '10485760'],
        ['thresholds.staleMinDays', '731'],
        ['thresholds.staleMinBytes', '1048576'],
      ];
      const jobs = updates.map(function (u) {
        return spawnNode([path.join(ROOT, 'bin', 'disk-clean.js'), 'config', 'set', u[0], u[1], '--config', cfgFile]);
      });
      const res = await Promise.all(jobs);
      for (let i = 0; i < res.length; i++) {
        assert(res[i].code === 0, '并发 config set 失败：' + updates[i][0] + ' ' + JSON.stringify(res[i]));
      }
      const cfg = configLib.load(cfgFile);
      for (const u of updates) {
        const got = u[0].split('.').reduce(function (o, k) { return o && o[k]; }, cfg);
        assert(String(got) === u[1], '并发 config set 丢更新：' + u[0] + ' 期望 ' + u[1] + ' 实际 ' + got);
      }
      assert(!fs.existsSync(cfgFile + '.lock'), '并发 config set 后不应残留锁文件');
      n++;
    }

    // 6. 配置损坏保护：updateKey 拒绝覆盖；reset 才允许恢复默认
    {
      const cfgFile = path.join(tmp, 'config-corrupt.json');
      const bad = '{ "thresholds": { "looseMinDays": 3,';
      fs.writeFileSync(cfgFile, bad, 'utf8');
      const r = configLib.updateKey(cfgFile, 'thresholds.looseMinDays', 12);
      assert(!r.ok && /无法解析|损坏/.test(String(r.error || '')), '损坏配置 updateKey 应失败，实际 ' + JSON.stringify(r));
      assert(fs.readFileSync(cfgFile, 'utf8') === bad, '损坏配置不得被 updateKey 覆盖');
      const rr = configLib.reset(cfgFile);
      assert(rr.ok && JSON.parse(fs.readFileSync(cfgFile, 'utf8')).thresholds.looseMinDays === configLib.DEFAULT_CONFIG.thresholds.looseMinDays,
        'reset 应允许显式恢复默认配置');
      n++;
    }

    // 7. 并发 dedup-map 追加 + 锁内移除（含清空时删除文件）
    {
      const mapF = auditLib.dedupMapFile();
      try { fs.unlinkSync(mapF); } catch (e) { /* ignore */ }
      const jobs = [];
      for (let w = 0; w < 4; w++) jobs.push(runWorker(['dedup-append', 'w' + w, '10']));
      const res = await Promise.all(jobs);
      for (const r of res) assert(r.code === 0, 'dedup 并发追加失败：' + JSON.stringify(r));
      const entries = dedupLib.readDedupMap().entries;
      assert(entries.length === 40, '4 进程各追加 10 条后应有 40 条，实际 ' + entries.length);
      const unique = new Set(entries.map(function (e) { return e.victim; }));
      assert(unique.size === 40, 'dedup-map 条目不应重复或丢失');
      const rem = dedupLib.removeDedupEntries(function (e) { return /^w[01]-/.test(e.victim); });
      assert(rem.ok && rem.removed === 20 && rem.remaining === 20, 'removeDedupEntries 应准确移除 20 条并保留 20 条，实际 ' + JSON.stringify(rem));
      const left = dedupLib.readDedupMap().entries;
      assert(left.length === 20 && left.every(function (e) { return /^w[23]-/.test(e.victim); }), '剩余条目应为 w2/w3');
      const remAll = dedupLib.removeDedupEntries(function () { return true; });
      assert(remAll.ok && remAll.remaining === 0 && !fs.existsSync(mapF), '全部移除后应在锁内删除 map 文件');
      n++;
    }

    // 8. 并发 audit 追加：行数与 id 不丢
    {
      const af = auditLib.auditFile();
      try { fs.unlinkSync(af); } catch (e) { /* ignore */ }
      const jobs = [];
      for (let w = 0; w < 4; w++) jobs.push(runWorker(['audit-append', 'a' + w, '15']));
      const res = await Promise.all(jobs);
      for (const r of res) assert(r.code === 0, 'audit 并发追加失败：' + JSON.stringify(r));
      const lines = auditLib.readAudit();
      assert(lines.length === 60, '4 进程各追加 15 行后应有 60 行，实际 ' + lines.length);
      const ids = new Set(lines.map(function (x) { return x.id; }));
      assert(ids.size === 60, '审计行 id 不应重复/丢失');
      n++;
    }

    // 9. 并发 health history：不同磁盘的记录都保留
    {
      const hf = path.join(os.homedir(), '.disk-clean', 'health-history.json');
      try { fs.unlinkSync(hf); } catch (e) { /* ignore */ }
      const res = await Promise.all([
        runWorker(['health-append', 'SER-A']),
        runWorker(['health-append', 'SER-B']),
        runWorker(['health-append', 'SER-C']),
      ]);
      for (const r of res) assert(r.code === 0, 'health 并发追加失败：' + JSON.stringify(r));
      const hist = JSON.parse(fs.readFileSync(hf, 'utf8'));
      assert(hist['SER-A'] && hist['SER-B'] && hist['SER-C'], '并发 health history 应保留三块磁盘记录，实际 key=' + Object.keys(hist).join(','));
      n++;
    }

    // 10. 并发 report.archive：同秒归档不互相覆盖、内容完整；裁剪生效且无半截文件
    {
      const dir = path.join(tmp, 'reports');
      const at = '2026-01-01T00:00:00.000Z';
      const jobs = [];
      for (let i = 0; i < 4; i++) jobs.push(runWorker(['archive', dir, at, String(i), '10']));
      const res = await Promise.all(jobs);
      for (const r of res) assert(r.code === 0, '并发归档失败：' + JSON.stringify(r));
      const files = fs.readdirSync(dir).filter(function (f) { return /\.json\.gz$/.test(f); });
      assert(files.length === 4, '同秒 4 次归档应产生 4 个不同文件，实际 ' + files.length + ' ' + files.join(','));
      const seen = new Set();
      for (const f of files) {
        const rep = auditLib.readJson(path.join(dir, f));
        assert(rep && rep.idx !== undefined, '归档内容应可完整解析：' + f);
        seen.add(String(rep.idx));
      }
      assert(seen.size === 4, '4 个归档应分别保存 idx 0..3');
      assert(!fs.readdirSync(dir).some(function (f) { return f.indexOf('.tmp-') >= 0; }), '归档不应残留临时文件');

      const dir2 = path.join(tmp, 'reports-keep');
      for (let i = 0; i < 4; i++) {
        const r = reportLib.archive({ generatedAt: new Date(2026, 0, 1, 0, 0, i).toISOString(), summary: {}, idx: i }, { dir: dir2, keep: 2 });
        assert(r.ok, '顺序归档失败：' + (r.error || ''));
      }
      const kept = reportLib.listArchives({ dir: dir2 });
      assert(kept.length === 2, 'keep=2 时归档应只保留 2 份，实际 ' + kept.length);
      for (const it of kept) {
        const rep = auditLib.readJson(path.join(dir2, it.name));
        assert(rep && rep.idx !== undefined, '裁剪后保留的归档应完整可读：' + it.name);
      }
      n++;
    }
    // 11. 配置损坏警告：loadWithStatus 暴露 parseError/warning，CLI config show 输出警告且不崩
    {
      const badFile = path.join(tmp, 'config-show-corrupt.json');
      fs.writeFileSync(badFile, '{ "thresholds": { bad', 'utf8');
      const st = configLib.loadWithStatus(badFile);
      assert(st.exists === true && st.parseError === true && /无法解析/.test(st.warning || ''),
        'loadWithStatus 应报告 parseError 与 warning：' + JSON.stringify({ exists: st.exists, pe: st.parseError, w: st.warning }));
      assert(st.config && st.config.thresholds.looseMinDays === configLib.DEFAULT_CONFIG.thresholds.looseMinDays,
        '损坏配置的 config 仍应返回默认值（兼容 load）');
      assert(JSON.stringify(configLib.load(badFile)) === JSON.stringify(st.config), 'load 应与 loadWithStatus().config 一致');
      const cp = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'disk-clean.js'), 'config', 'show', '--config', badFile], {
        cwd: ROOT, env: process.env, windowsHide: true, encoding: 'utf8', timeout: 15000,
      });
      assert(cp.status === 0, 'config show 遇到损坏配置应 exit 0（打印警告+默认值），实际 ' + cp.status);
      assert(/无法解析/.test((cp.stderr || '') + (cp.stdout || '')), 'config show 应输出损坏警告，实际 stderr=' + cp.stderr);
      assert(/"looseMinDays":\s*30/.test(cp.stdout || ''), 'config show 应仍输出默认配置 JSON');
      n++;
    }

    // 12. 审计按 auditLines 动态阈值轮转（小配置不再等 512KB），保留最新行且原子写
    {
      configLib.reset();
      const upd = configLib.updateKey(configLib.configPath(), 'retention.auditLines', 10);
      assert(upd.ok, '设置 auditLines=10 失败：' + JSON.stringify(upd));
      const af = auditLib.auditFile();
      try { fs.unlinkSync(af); } catch (e) { /* ignore */ }
      for (let i = 0; i < 60; i++) auditLib.appendAudit({ ts: new Date().toISOString(), type: 'test', action: 'a', id: 'rot-' + i, payload: 'x'.repeat(200) });
      const lines = auditLib.readAudit();
      assert(lines.length >= 1 && lines.length <= 10, 'auditLines=10 时轮转后应保留 1..10 行，实际 ' + lines.length);
      assert(lines.some(function (x) { return x.id === 'rot-59'; }), '最新审计行必须保留');
      assert(!lines.some(function (x) { return x.id === 'rot-0'; }), '最旧审计行应已被轮转');
      assert(!fs.existsSync(af + '.lock'), '轮转后不应残留 audit 锁文件');
      configLib.reset();
      n++;
    }

    // 13. audit 轮转检查缓存（P2-6）：连续追加不逐次 stat audit.jsonl
    {
      configLib.reset();
      const af = auditLib.auditFile();
      try { fs.unlinkSync(af); } catch (e) { /* ignore */ }
      const origStat = fs.statSync;
      let auditStats = 0;
      fs.statSync = function (p) {
        if (String(p).toLowerCase() === af.toLowerCase()) auditStats++;
        return origStat.apply(fs, arguments);
      };
      try {
        for (let i = 0; i < 20; i++) auditLib.appendAudit({ ts: new Date().toISOString(), type: 'test', action: 'statcache', id: 'sc-' + i });
      } finally { fs.statSync = origStat; }
      const lines = auditLib.readAudit();
      const mine = lines.filter(function (x) { return x && x.id && String(x.id).indexOf('sc-') === 0; });
      assert(mine.length === 20, '20 条审计应全部追加，实际 ' + mine.length);
      assert(auditStats <= 3, '连续追加 20 条不应逐次 stat audit.jsonl（应 ≤3 次，实际 ' + auditStats + '）');
      n++;
    }
  } finally {
    rmQuiet(tmp);
  }

  console.log('PASS statefile.js（' + n + ' 组断言：原子写/CAS/重入/超时/过期锁/跨进程自增/并发配置/损坏保护与警告/低阈值审计轮转/审计 stat 缓存/并发 dedup+audit+health+归档）');
  // 避免未使用告警
  void waitSync;
}

main().catch(function (e) {
  console.error(e && e.stack ? e.stack : String(e));
  process.exitCode = 1;
});
