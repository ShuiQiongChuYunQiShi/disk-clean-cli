// test/task-runner.js — 内部只读任务子进程协议 / 取消 / 超时 / 任务表（T-03）
//
// 为什么需要：
//   serve/MCP 的相似图片、MFT、配额、健康、查重扫描改为子进程执行后，父进程只应
//   看到结果对象；worker 入口/allowlist/超时/取消/临时文件清理任何一处坏了，都可能
//   让请求挂死、把只读任务暴露成任意任务、或留下孤儿进程/垃圾文件。本套件用真实
//   子进程（与生产相同的 --internal-task 路径）验证这些契约。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { PNG } = require('pngjs');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'disk-clean.js');
const taskRunner = require('../lib/task-runner.js');
const workerTasks = require('../lib/worker-tasks.js');
const dedupLib = require('../lib/dedup.js');
const auditLib = require('../lib/audit.js');

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function tmpPngs(n, w, h) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-task-fixture-'));
  const png = new PNG({ width: w || 16, height: h || 16 });
  png.data.fill(0x80);
  const buf = PNG.sync.write(png);
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(dir, 'img' + i + '.png'), buf);
  return dir;
}
function leftoverTaskFiles() {
  try { return fs.readdirSync(os.tmpdir()).filter(function (f) { return f.indexOf('dsk-task-') === 0; }); }
  catch (e) { return []; }
}

async function main() {
  let n = 0;
  const dirs = [];
  try {
    // 1. 静态任务表：只读/ mutating 分组明确，不暴露原型键或未登记任务
    {
      const kinds = workerTasks.listKinds().sort();
      const readOnly = kinds.filter(function (k) { return workerTasks.isReadOnly(k); }).sort();
      const mutating = kinds.filter(function (k) { return !workerTasks.isReadOnly(k); }).sort();
      assert(JSON.stringify(readOnly) === JSON.stringify(['dedupScan', 'healthCheck', 'mftscan', 'oddities', 'quota', 'similar']),
        '只读任务应为 6 个，实际 ' + readOnly.join(','));
      assert(JSON.stringify(mutating) === JSON.stringify(['clean', 'dedupHardlink', 'dedupRollback', 'organizeApply', 'organizeRollback']),
        'mutating 任务应为 5 个，实际 ' + mutating.join(','));
      assert(workerTasks.getTask('__proto__') === null && workerTasks.getTask('constructor') === null,
        '任务表不得被原型键命中');
      n++;
    }

    // 2. runTask 未知任务/无效参数在父进程拒绝；直接调 worker CLI 未知任务 exit 2 + result 错误
    {
      const r = await taskRunner.runTask('nope', {});
      assert(r.ok === false && /未知内部任务/.test(r.error || ''), 'runTask 未知任务应失败：' + JSON.stringify(r));
      assert(taskRunner.activeCount() === 0, '未知任务不应留下活动句柄');

      const req = path.join(os.tmpdir(), 'dsk-task-test-req-' + process.pid + '.json');
      const resF = path.join(os.tmpdir(), 'dsk-task-test-res-' + process.pid + '.json');
      fs.writeFileSync(req, JSON.stringify({ args: {} }), 'utf8');
      try {
        const cp = spawnSync(process.execPath, [BIN, '--internal-task', 'nope', '--request', req, '--result', resF], {
          cwd: ROOT, env: process.env, windowsHide: true, encoding: 'utf8', timeout: 20000,
        });
        assert(cp.status === 2, 'worker 未知任务应 exit 2，实际 ' + cp.status + ' stderr=' + cp.stderr);
        const doc = JSON.parse(fs.readFileSync(resF, 'utf8'));
        assert(doc.ok === false && /未知内部任务/.test(doc.error || ''), 'worker 应把未知任务错误写入 result 文件');
        assert(!/HELPER_ERROR/.test(cp.stdout || ''), 'worker stdout 不得混入非 JSON 诊断');
      } finally {
        try { fs.unlinkSync(req); } catch (e) { /* ignore */ }
        try { fs.unlinkSync(resF); } catch (e) { /* ignore */ }
      }
      n++;
    }

    // 3. similar 子进程往返：结果与旧同步调用的形状一致；临时文件清理
    {
      const dir = tmpPngs(2, 16, 16); dirs.push(dir);
      const before = leftoverTaskFiles().length;
      const r = await taskRunner.runTask('similar', { roots: [dir], threshold: 5, minBytes: 0 });
      assert(r && r.ok === true, 'similar 任务应成功：' + JSON.stringify(r));
      assert(r.groupCount === 1 && r.groups && r.groups[0].count === 2, 'similar 应把相同图片分为一组：' + JSON.stringify(r.groups));
      assert(typeof r.elapsedMs === 'number' && r.threshold === 5, 'similar 结果应含 elapsedMs/threshold');
      // T-12 上限透传到 worker：16x16=256px > maxPixels=10 → 不计入 scanned
      const capped = await taskRunner.runTask('similar', { roots: [dir], minBytes: 0, maxPixels: 10 });
      assert(capped && capped.ok === true && capped.scanned === 0 && capped.skipped.tooManyPixels === 2,
        'worker 应把 maxPixels 透传到 similar.scan：' + JSON.stringify(capped && capped.skipped));
      await sleep(50);
      assert(taskRunner.activeCount() === 0, 'similar 完成后活动句柄应为 0');
      assert(leftoverTaskFiles().length <= before, '任务完成后应清理 dsk-task-* 临时文件，残留：' + leftoverTaskFiles().join(','));
      n++;
    }

    // 4. dedupScan 子进程往返
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-task-dedup-')); dirs.push(dir);
      fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.alloc(2048, 0x33));
      fs.writeFileSync(path.join(dir, 'b.bin'), Buffer.alloc(2048, 0x33));
      const r = await taskRunner.runTask('dedupScan', { roots: [dir], minBytes: 1 });
      assert(r && r.ok === true && r.groups && r.groups.length === 1, 'dedupScan 应发现 1 组重复：' + JSON.stringify(r));
      assert(r.skippedRoots === undefined || Array.isArray(r.skippedRoots), 'dedupScan skippedRoots 形状保持');
      n++;
    }

    // 5. 错误传播：根不可访问（任务级 ok:false）与无效盘符（mftscan/quota）
    {
      const r = await taskRunner.runTask('similar', { roots: [path.join(os.tmpdir(), 'dsk-no-such-root-' + Date.now())] });
      assert(r && r.ok === false && /不可访问|不存在|缺少/.test(r.error || ''), '不可访问根应返回 ok:false：' + JSON.stringify(r));
      const m = await taskRunner.runTask('mftscan', { drive: 'nonsense' });
      assert(m && m.ok === false && /无效盘符/.test(m.error || ''), 'mftscan 无效盘符应失败：' + JSON.stringify(m));
      const q = await taskRunner.runTask('quota', { drive: 'nonsense' });
      assert(q && q.ok === false && /无效盘符/.test(q.error || ''), 'quota 无效盘符应失败：' + JSON.stringify(q));
      n++;
    }

    // 6. 超时：父进程杀只读子进程并返回明确错误，活动句柄/临时文件清理
    {
      const dir = tmpPngs(4, 32, 32); dirs.push(dir);
      const t0 = Date.now();
      const r = await taskRunner.runTask('similar', { roots: [dir], threshold: 5, minBytes: 0 }, { timeoutMs: 5 });
      const ms = Date.now() - t0;
      assert(r && r.ok === false && /超时/.test(r.error || ''), '超时任务应返回超时错误：' + JSON.stringify(r));
      assert(ms < 5000, '超时应在合理时间内生效，实际 ' + ms + 'ms');
      await sleep(50);
      assert(taskRunner.activeCount() === 0, '超时后活动句柄应为 0');
      n++;
    }

    // 7. 取消：立即取消只读任务 → promise 解析为 cancelled:true；活动句柄清零
    {
      const dir = tmpPngs(12, 64, 64); dirs.push(dir);
      const h = taskRunner.startTask('similar', { roots: [dir], threshold: 5, minBytes: 0 });
      const okCancel = h.cancel(0);
      assert(okCancel === true, 'startTask().cancel 应返回 true');
      const r = await h.promise;
      assert(r && r.ok === false && r.cancelled === true, '被取消的任务应返回 cancelled:true：' + JSON.stringify(r));
      assert(taskRunner.activeCount() === 0, '取消后活动句柄应为 0');
      n++;
    }

    // 8. TaskRegistry：并发上限、状态/结果/列表、取消运行中任务、已完成不可取消、未知类型拒绝
    {
      const reg = new taskRunner.TaskRegistry({ maxActive: 1, maxJobs: 5 });
      const dir = tmpPngs(12, 64, 64); dirs.push(dir);
      const bad = reg.start('clean', {});
      assert(bad.ok === false && /未知或不允许|只读任务才允许后台执行/.test(bad.error || ''), 'TaskRegistry 不应接受 mutating/未知任务：' + JSON.stringify(bad));
      const h = reg.start('similar', { roots: [dir], threshold: 5, minBytes: 0 });
      assert(h.ok === true && h.jobId && h.state === 'running', 'TaskRegistry.start 应返回 jobId：' + JSON.stringify(h));
      const again = reg.start('similar', { roots: [dir] });
      assert(again.ok === false && /并发上限|运行中/.test(again.error || ''), '超过 maxActive 应拒绝：' + JSON.stringify(again));
      const st = reg.status(h.jobId);
      assert(st.ok === true && st.jobId === h.jobId && st.kind === 'similar' && typeof st.state === 'string', 'status 应返回任务快照');
      const c = reg.cancel(h.jobId);
      assert(c.ok === true && c.cancelled === true, 'cancel 运行中任务应成功：' + JSON.stringify(c));
      let done = null;
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const s = reg.status(h.jobId);
        if (s.done) { done = s; break; }
        await sleep(50);
      }
      assert(done && done.state === 'cancelled' && done.cancelled === true, '取消后状态应为 cancelled：' + JSON.stringify(done));
      const c2 = reg.cancel(h.jobId);
      assert(c2.ok === false && /已结束/.test(c2.error || ''), '已完成任务不可取消：' + JSON.stringify(c2));
      const list = reg.list();
      assert(Array.isArray(list) && list.length === 1 && list[0].jobId === h.jobId && list[0].result === undefined, 'list 应返回摘要（不含 result）');
      const st2 = reg.status('__nope__');
      assert(st2.ok === false, '未知 jobId status 应失败');
      const unk = reg.start('__nope__', {});
      assert(unk.ok === false, '未知 kind start 应失败');
      reg.cancelAll();
      n++;
    }
    // 9. mutating 任务：不可取消、真实隔离执行（硬链接合并/回滚、clean dry-run、organize 安全失败）
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-task-mut-')); dirs.push(dir);
      const a = path.join(dir, 'a.bin'), b = path.join(dir, 'b.bin');
      fs.writeFileSync(a, Buffer.alloc(4096, 0x5a));
      fs.writeFileSync(b, Buffer.alloc(4096, 0x5a));
      const h = taskRunner.startTask('dedupHardlink', { groups: [{ size: 4096, files: [{ path: a, size: 4096 }, { path: b, size: 4096 }] }] });
      assert(h.cancellable === false && h.readOnly === false, 'mutating 任务应不可取消');
      assert(h.cancel() === false, 'cancel() 对 mutating 任务必须返回 false（不得中途硬杀）');
      // serve shutdown 的语义：只收拾只读任务，mutating 必须跑完。
      // 这里在任务运行中调用 killReadOnlySync()，它不得终止 mutating 任务。
      taskRunner.killReadOnlySync();
      const hr = await h.promise;
      assert(hr && hr.ok === true && hr.hardlinked === 1 && Array.isArray(hr.victims) && hr.victims.length === 1,
        'mutating 硬链接任务应成功并返回 victims：' + JSON.stringify(hr));
      assert(fs.statSync(a).nlink === 2 || fs.statSync(b).nlink === 2, '硬链接应已建立（nlink=2）');
      const rb = await taskRunner.runTask('dedupRollback', { entries: dedupLib.readDedupMap().entries });
      assert(rb && rb.ok === true && rb.restored === 1 && rb.okPaths.length === 1,
        'mutating 回滚任务应还原 1 个：' + JSON.stringify(rb));
      assert(fs.statSync(a).nlink === 1 && fs.statSync(b).nlink === 1, '回滚后应为独立副本');

      // clean（只读预览路径也走 worker，但绝不删除文件）
      const emptyDir = path.join(dir, 'empty');
      fs.mkdirSync(emptyDir);
      auditLib.writeJson(auditLib.reportFile(), { summary: { roots: [dir] }, suggestions: [], emptyDirSample: [emptyDir] });
      const c = await taskRunner.runTask('clean', { type: 'empty-dirs', paths: [emptyDir], dryRun: true, reportPath: auditLib.reportFile() });
      assert(c && c.ok === true && c.dryRun === true, 'worker clean dry-run 应成功：' + JSON.stringify(c));
      assert(fs.existsSync(emptyDir), 'clean dry-run 不得删除目录');

      // organizeApply：源不在扫描根 → 在移动前被拒绝；organizeRollback：无记录 → 明确失败
      const orgBad = await taskRunner.runTask('organizeApply', { items: [{ src: path.join(dir, 'loose'), dst: 'C:\\整理区\\其他\\loose', bytes: 0, kind: 'dir' }], roots: [path.join(dir, 'other-root')] });
      assert(orgBad && orgBad.ok === false && /扫描范围/.test(orgBad.error || ''), 'organizeApply 应拒绝扫描范围外的源：' + JSON.stringify(orgBad));
      try { fs.unlinkSync(auditLib.mapFile()); } catch (e) { /* ignore */ }
      const orgRb = await taskRunner.runTask('organizeRollback', {});
      assert(orgRb && orgRb.ok === false && /没有可回滚/.test(orgRb.error || ''), 'organizeRollback 无记录应明确失败：' + JSON.stringify(orgRb));
      n++;
    }

    // 10. 启动清理：过期 dsk-task-* 残留被清理，新文件/无关文件保留（评审 P2-3）
    {
      const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-task-sweep-')); dirs.push(sdir);
      const stale = path.join(sdir, 'dsk-task-stale.prog.json');
      const staleCancel = path.join(sdir, 'dsk-task-stale.cancel.flag');
      const fresh = path.join(sdir, 'dsk-task-fresh.prog.json');
      const other = path.join(sdir, 'other.json');
      fs.writeFileSync(stale, '{}');
      fs.writeFileSync(staleCancel, 'x');
      fs.writeFileSync(fresh, '{}');
      fs.writeFileSync(other, '{}');
      const oldT = new Date(Date.now() - 2 * 3600 * 1000);
      fs.utimesSync(stale, oldT, oldT);
      fs.utimesSync(staleCancel, oldT, oldT);
      fs.utimesSync(other, oldT, oldT);
      const sw = taskRunner.sweepStaleTaskTemp(sdir, 3600 * 1000);
      assert(sw.ok === true && sw.removed.indexOf('dsk-task-stale.prog.json') >= 0 && sw.removed.indexOf('dsk-task-stale.cancel.flag') >= 0,
        '过期 dsk-task-* 应被清理：' + JSON.stringify(sw));
      assert(!fs.existsSync(stale) && !fs.existsSync(staleCancel), '过期任务临时文件应已删除');
      assert(fs.existsSync(fresh) && fs.existsSync(other), '新鲜文件与非 dsk-task 文件必须保留');
      n++;
    }

    // 11. kill 失败/进程不响应终止时兜底 settle（评审 P2-3）
    {
      const cp = require('child_process');
      const origKill = cp.ChildProcess.prototype.kill;
      // 300 张图片：第 200 张时 similar 会写出 progress（phase=similar），证明任务已真正
      // 进入扫描循环；此时还剩约 1/3 未处理，取消后兜底 80ms 必定先于子进程自然结束。
      // （早于启动取消会被 worker 启动前的 isCancelled 检查挡掉，测不到兜底。）
      const heavy = tmpPngs(300, 512, 512); dirs.push(heavy);
      let h = null;
      let patched = false;
      try {
        // 模拟 kill 完全无效（返回 false 且不终止子进程）：旧实现会等子进程自然结束甚至永久挂起
        cp.ChildProcess.prototype.kill = function () { return false; };
        patched = true;
        h = taskRunner.startTask('similar', { roots: [heavy], threshold: 5, minBytes: 0 }, { cancelGraceMs: 10, killSettleMs: 80 });
        let started = null;
        const w0 = Date.now();
        while (Date.now() - w0 < 15000) {
          const p = h.progress();
          if (p && p.phase === 'similar') { started = p; break; }
          await sleep(20);
        }
        assert(started, 'similar 任务应进入扫描阶段（progress phase=similar）后再取消测试兜底');
        assert(h.cancel(0) === true, '取消应被接受');
        const r = await Promise.race([
          h.promise,
          sleep(4000).then(function () { return { __timeout: true }; }),
        ]);
        assert(!r.__timeout, 'kill 无响应时 promise 必须由兜底 timer settle（旧实现挂到子进程自然结束或永不返回）');
        const brief = { ok: r && r.ok, cancelled: r && r.cancelled, error: r && r.error };
        assert(r && r.ok === false && r.cancelled === true && /未在终止宽限期|取消/.test(r.error || ''),
          '兜底 settle 应返回 cancelled：' + JSON.stringify(brief));
        assert(taskRunner.activeCount() === 0, '兜底 settle 后活动句柄应清零');
      } finally {
        if (patched) cp.ChildProcess.prototype.kill = origKill;
        if (h && h.proc && h.proc.exitCode === null) {
          try { h.proc.kill(); } catch (e) { /* ignore */ }
          await new Promise(function (resolve) {
            const t = setTimeout(resolve, 2000);
            h.proc.once('close', function () { clearTimeout(t); resolve(); });
          });
        }
        if (h) {
          for (const p of Object.values(h.paths)) { try { fs.unlinkSync(p); } catch (e) { /* ignore */ } }
        }
      }
      n++;
    }

    // 12. AbortSignal 监听器在任务结束时移除（评审 P2-3）
    {
      function fakeSignal(aborted) {
        const listeners = new Set();
        return {
          aborted: !!aborted,
          listeners: listeners,
          addEventListener: function (ev, fn) { if (ev === 'abort') listeners.add(fn); },
          removeEventListener: function (ev, fn) { if (ev === 'abort') listeners.delete(fn); },
        };
      }
      const dir = tmpPngs(1, 16, 16); dirs.push(dir);
      const sig = fakeSignal(false);
      const r = await taskRunner.runTask('similar', { roots: [dir], threshold: 5, minBytes: 0 }, { signal: sig });
      assert(r && r.ok === true, '带 signal 的 similar 任务应成功：' + JSON.stringify(r));
      assert(sig.listeners.size === 0, '任务完成后应移除 AbortSignal 监听器，残留 ' + sig.listeners.size + ' 个');
      const big = tmpPngs(12, 64, 64); dirs.push(big);
      const abortedSig = fakeSignal(true);
      const r2 = await taskRunner.runTask('similar', { roots: [big], threshold: 5, minBytes: 0 }, { signal: abortedSig });
      assert(r2 && r2.ok === false && r2.cancelled === true, '已中止 signal 应立即取消任务：' + JSON.stringify(r2));
      assert(abortedSig.listeners.size === 0, '已中止 signal 不应添加监听器');
      n++;
    }

    // 13. TaskRegistry 结果 TTL：过期结果自动清理（评审 P2-3）
    {
      const regTtl = new taskRunner.TaskRegistry({ maxActive: 1, maxJobs: 5, resultTtlMs: 250 });
      const dir = tmpPngs(1, 16, 16); dirs.push(dir);
      const h = regTtl.start('similar', { roots: [dir], threshold: 5, minBytes: 0 });
      assert(h.ok === true, 'TTL registry 应能启动任务：' + JSON.stringify(h));
      let done = null;
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const s = regTtl.status(h.jobId);
        assert(s.ok === true, 'TTL 内 status 应可读：' + JSON.stringify(s));
        if (s.done) { done = s; break; }
        await sleep(30);
      }
      assert(done && done.state === 'done', 'TTL 任务应完成：' + JSON.stringify(done));
      await sleep(450);
      const after = regTtl.status(h.jobId);
      assert(after.ok === false && /未知任务/.test(after.error || ''), '超过 resultTtlMs 后结果应被清理：' + JSON.stringify(after));
      assert(regTtl.list().length === 0, 'TTL 过期后 list 应为空：' + JSON.stringify(regTtl.list()));
      n++;
    }
  } finally {
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
    try { taskRunner.killReadOnlySync(); } catch (e) { /* ignore */ }
  }
  console.log('PASS task-runner.js（' + n + ' 组断言：任务表分组/worker协议/往返/错误/超时/取消/TaskRegistry/mutating不可取消与隔离执行/kill兜底/监听器移除/TTL）');
}

main().catch(function (e) {
  console.error(e && e.stack ? e.stack : String(e));
  process.exitCode = 1;
});
