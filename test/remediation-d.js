// test/remediation-d.js — D 整改：快捷方式期望数/超时、映射告警、关窗查询失败/长写、恢复索引
'use strict';
require('./_isolate.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const organize = require('../lib/organize.js');
const audit = require('../lib/audit.js');
const engine = require('../lib/engine.js');
const clean = require('../lib/clean.js');
const dedupLib = require('../lib/dedup.js');
const workerTasks = require('../lib/worker-tasks.js');
const taskRunner = require('../lib/task-runner.js');
const serve = require('../lib/serve.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function low(s) { return String(s || '').toLowerCase(); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { /* ignore */ } }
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
  const base = path.join(path.dirname(os.tmpdir()), 'dsk-rem-d-' + process.pid + '-' + Date.now());
  fs.mkdirSync(base, { recursive: true });
  try {
    // ============ D-a1：快捷方式恢复期望数比较（COM 返回 RESTORED 0/1）============
    {
      const mapF = audit.mapFile();
      const moved = path.join(base, 'moved.txt');
      const orig = path.join(base, 'orig.txt');
      fs.writeFileSync(moved, 'payload');
      const lnk = path.join(base, 'fake.lnk');
      const shortcuts = [{ lnk: lnk, oldTarget: 'C:\\old\\app.exe', newTarget: 'C:\\new\\app.exe' }];
      fs.mkdirSync(path.dirname(mapF), { recursive: true });
      fs.writeFileSync(mapF, JSON.stringify([{ ts: '2026-12-30T00:00:00Z', items: [{ src: orig, dst: moved }], shortcuts: shortcuts }]));
      const origExec = cp.execFileSync;
      let seenOpts = null;
      let mode = 'zero';
      cp.execFileSync = function (cmd, args, opts) {
        if (/powershell/i.test(String(cmd))) {
          seenOpts = opts;
          if (mode === 'zero') return 'RESTORED 0\n';
          return 'RESTORE 0 OK\nRESTORED 1\n';
        }
        return origExec.apply(cp, arguments);
      };
      try {
        const r1 = await organize.rollback({ dryRun: false });
        assert(seenOpts && seenOpts.timeout === 120000, '快捷方式 PowerShell 必须带 120s 超时：' + JSON.stringify(seenOpts));
        assert(r1.ok === true && r1.partial === true, 'RESTORED 0/1 必须 partial（旧实现 partial=false）：' + JSON.stringify(r1).slice(0, 260));
        assert(r1.movedCount === 1 && r1.restoredShortcuts === 0 && r1.shortcutsExpected === 1 && Array.isArray(r1.failedShortcuts) && r1.failedShortcuts.length === 1,
          '应核对期望数并列出失败快捷方式：' + JSON.stringify(r1).slice(0, 300));
        assert(fs.existsSync(orig) && !fs.existsSync(moved), '文件仍应移回原位');
        const lastAudit = audit.readAudit().slice(-1)[0];
        assert(lastAudit && lastAudit.type === 'organize' && lastAudit.action === 'rollback' && lastAudit.result === 'partial',
          '审计结果必须 partial（旧实现写 ok）：' + JSON.stringify(lastAudit));
        const map1 = audit.readJson(mapF);
        assert(Array.isArray(map1) && map1.length === 1 && map1[0].items.length === 0 && map1[0].shortcuts.length === 1,
          '失败快捷方式必须保留在待办映射里（旧实现把批次清空）：' + JSON.stringify(map1));
        // 重试：只恢复快捷方式（items=[]），成功后批次出队
        mode = 'one';
        const r2 = await organize.rollback({ dryRun: false });
        assert(r2.ok === true && r2.partial === false && r2.movedCount === 0 && r2.restoredShortcuts === 1 && r2.shortcutsExpected === 1,
          '只重试快捷方式应成功并清空批次：' + JSON.stringify(r2).slice(0, 260));
        const map2 = audit.readJson(mapF);
        assert(!map2 || (Array.isArray(map2) && map2.length === 0), '成功后待办批次应移除：' + JSON.stringify(map2));
      } finally {
        cp.execFileSync = origExec;
      }
    }

    // ============ D-a2：发动机整理移动后 map 写入失败必须可见 ============
    {
      const src = path.join(base, 'org-src.txt');
      const dst = path.join(base, 'org-dst.txt');
      fs.writeFileSync(src, 'x');
      const blocker = path.join(base, 'blocker-file');
      fs.writeFileSync(blocker, 'not a dir');
      const badMap = path.join(blocker, 'map.json'); // 父路径是普通文件 → 写入失败
      const planFile = path.join(base, 'org-plan.json');
      fs.writeFileSync(planFile, JSON.stringify([{ src: src, dst: dst }]));
      const r = await engine.run(['--organize', '--plan', planFile, '--map', badMap]);
      assert(r && r.exitCode === 0 && r.data && r.data.movedCount === 1, '移动应成功但 map 写入失败：' + JSON.stringify(r).slice(0, 240));
      assert(r.data.mapWriteError && typeof r.data.mapWriteError === 'string' && r.data.mapWriteError.length > 0,
        '必须返回 mapWriteError（旧实现静默吞掉）：' + JSON.stringify(r.data));
      assert(fs.existsSync(dst) && !fs.existsSync(src), '文件已移动');
    }
    // organize.apply：map 写入失败 → partial+mapWarning，不能宣称可回滚（注入引擎结果，避免写盘根整理区）
    {
      const src = path.join(base, 'apply-src.txt');
      fs.writeFileSync(src, 'y');
      const dst = 'C:\\整理区\\其他\\apply-dst.txt';
      const res = await organize.apply([{ src: src, dst: dst }], {
        roots: [base],
        dryRun: false,
        _run: async function () {
          return { exitCode: 0, data: { ok: true, movedCount: 1, failedCount: 0, moved: [{ src: src, dst: dst }], duplicatedCount: 0, duplicated: [], mapWriteError: '模拟写入失败' } };
        },
      });
      assert(res && res.ok === true && res.partial === true && res.mapWarning && /回滚映射写入失败/.test(res.mapWarning),
        'organize.apply map 写入失败应 partial+mapWarning：' + JSON.stringify(res).slice(0, 300));
      assert(/无法保证完整回滚|⚠/.test(res.note || ''), 'note 不得宣称可回滚：' + res.note);
      const lastApplyAudit = audit.readAudit().slice(-1)[0];
      assert(lastApplyAudit && lastApplyAudit.type === 'organize' && lastApplyAudit.action === 'apply' && lastApplyAudit.result === 'partial', '审计应标 partial');
    }

    // v0.41.0：回滚复制中途失败留下半成品时，必须删半成品并还原备份（旧实现只在目标缺失时还原）
    {
      const victim = path.join(base, 'rb-victim.bin');
      const keep = path.join(base, 'rb-keep.bin');
      fs.writeFileSync(victim, 'ORIGINAL-VICTIM');
      fs.writeFileSync(keep, 'KEEP-CONTENT');
      const origCopy = fs.copyFileSync;
      fs.copyFileSync = function (from, to) {
        try { fs.writeFileSync(to, 'PARTIAL'); } catch (e) { /* ignore */ }
        const err = new Error('simulated copy failure'); err.code = 'EIO'; throw err;
      };
      let rr;
      try {
        rr = dedupLib.rollbackHardlinks([{ victim: victim, keep: keep }]);
      } finally {
        fs.copyFileSync = origCopy;
      }
      assert(rr.length === 1 && rr[0].action === 'fail', '复制失败应返回 fail：' + JSON.stringify(rr));
      assert(fs.existsSync(victim) && fs.readFileSync(victim, 'utf8') === 'ORIGINAL-VICTIM',
        '回滚复制失败必须还原原内容（不得留下半成品）：' + (fs.existsSync(victim) ? fs.readFileSync(victim, 'utf8') : '<missing>'));
      assert(!fs.existsSync(victim + '.dsk-unlink-bak'), '还原后不应残留 .dsk-unlink-bak 备份');
    }

    // ============ D-a3：硬链接回滚映射告警（worker → HTTP 消费者）============
    {
      const origHel = dedupLib.hardlinkGroupsPersisting;
      try {
        dedupLib.hardlinkGroupsPersisting = function (groups, cb) {
          cb([{ action: 'hardlink', from: 'C:\\keep', to: 'C:\\victim', warning: '回滚记录写入失败（模拟）' }]);
        };
        const task = workerTasks.getTask('dedupHardlink');
        const rr = await task.run({ groups: [{}] }, { progress: function () {} });
        assert(rr.ok && rr.hardlinked === 1 && rr.mapWriteFailed === 1 && Array.isArray(rr.warnings) && rr.warnings.length === 1,
          'worker 必须收集 x.warning 并返回 mapWriteFailed/warnings：' + JSON.stringify(rr));
      } finally {
        dedupLib.hardlinkGroupsPersisting = origHel;
      }
      const savedAudit = audit.readAudit();
      const origRun = taskRunner.runTask;
      let server = null;
      try {
        const token = 'd-http-token';
        taskRunner.runTask = async function (name, args) {
          if (name === 'dedupScan') {
            return {
              ok: true, groups: [{ size: 1, files: [{ path: path.join(base, 'h1'), size: 1 }, { path: path.join(base, 'h2'), size: 1 }] }],
              scannedFiles: 2, totalDupBytes: 1, totalSaveBytes: 1, crossVolumeGroups: 0,
              crossVolumeBytes: 0, sameVolumeSaveBytes: 1, elapsedMs: 1, skippedRoots: [],
            };
          }
          if (name === 'dedupHardlink') {
            return { ok: true, hardlinked: 1, failed: 0, refused: 0, victims: [path.join(base, 'h2')], mapWriteFailed: 1, warnings: [{ path: path.join(base, 'h2'), warning: '回滚记录写入失败（模拟）' }] };
          }
          return { ok: true };
        };
        server = serve.start({ port: 0, token: token, handleSignals: false });
        await new Promise(function (resolve, reject) { if (server.listening) return resolve(); server.once('listening', resolve); server.once('error', reject); });
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const hpv = await jsonFetch(baseUrl + '/api/dedup', token, 'POST', { roots: [base], hardlink: true, dryRun: true });
        assert(hpv.status === 200 && hpv.body.ok && hpv.body.dryRun === true && /^pv-/.test(hpv.body.planId || ''),
          'HTTP 硬链接预览应签发 planId：' + JSON.stringify(hpv).slice(0, 240));
        const r = await jsonFetch(baseUrl + '/api/dedup', token, 'POST', { roots: [base], hardlink: true, dryRun: false, planId: hpv.body.planId });
        assert(r.status === 200 && r.body.ok && r.body.dryRun === false, 'HTTP 硬链接请求应成功：' + JSON.stringify(r).slice(0, 240));
        assert(r.body.partial === true && r.body.mapWriteFailed === 1 && Array.isArray(r.body.warnings) && r.body.warnings.length === 1 && /无法通过 rollback 还原/.test(r.body.warning || ''),
          'HTTP 必须透出映射写入失败告警：' + JSON.stringify(r.body).slice(0, 300));
        const last = audit.readAudit().slice(-1)[0];
        assert(last && last.type === 'dedup' && last.action === 'hardlink' && last.result === 'partial' && last.mapWriteFailed === 1,
          '审计应标 partial 且记录 mapWriteFailed：' + JSON.stringify(last));
      } finally {
        taskRunner.runTask = origRun;
        if (server) await new Promise(function (r) { server.close(function () { r(); }); });
        void savedAudit;
      }
    }

    // ============ D-a4：MCP disk_dedup hardlink 透出告警 ============
    {
      const toolsMod = require('../lib/mcp/tools.js');
      const ledger = require('../lib/mcp/ledger.js');
      const origRun = taskRunner.runTask;
      const origScan = dedupLib.scan;
      const origVal = dedupLib.validateGroupForHardlink;
      try {
        const tool = toolsMod.tools().find(function (t) { return t.name === 'disk_dedup'; });
        const session = { id: 'd-mcp', tokens: new Map() };
        const p1 = path.join(base, 'mcp-h1'), p2 = path.join(base, 'mcp-h2');
        dedupLib.scan = async function () {
          return { ok: true, groups: [{ size: 1, files: [{ path: p1, size: 1 }, { path: p2, size: 1 }], approx: false, crossVolume: false }], scannedFiles: 2, totalDupBytes: 1, totalSaveBytes: 1, crossVolumeGroups: 0, crossVolumeBytes: 0, sameVolumeSaveBytes: 1, elapsedMs: 1, skippedRoots: [] };
        };
        dedupLib.validateGroupForHardlink = function () { return { ok: true }; };
        taskRunner.runTask = async function (name) {
          if (name === 'dedupHardlink') {
            return { ok: true, hardlinked: 1, failed: 0, refused: 0, victims: [p2], mapWriteFailed: 1, warnings: [{ path: p2, warning: '回滚记录写入失败（模拟）' }] };
          }
          return { ok: true };
        };
        const sc = await tool.handler({ cmd: 'scan', roots: [base] }, { session: session });
        assert(sc.ok && sc.confirmToken && sc.groups && sc.groups.length === 1, 'MCP scan 应返回组与 token：' + JSON.stringify(sc).slice(0, 200));
        const dry = await tool.handler({ cmd: 'hardlink', groups: sc.groups }, { session: session });
        assert(dry.ok && dry.dryRun && dry.confirmToken, 'MCP hardlink dry-run 应签发 token：' + JSON.stringify(dry).slice(0, 200));
        const exec = await tool.handler({ cmd: 'hardlink', groups: sc.groups, confirm: true, confirmToken: dry.confirmToken }, { session: session });
        assert(exec.ok === true && exec.partial === true && exec.mapWriteFailed === 1 && Array.isArray(exec.warnings) && exec.warnings.length === 1 && /无法完整回滚|无法通过 rollback 还原/.test(exec.warning || exec.note || ''),
          'MCP 必须透出映射写入失败告警：' + JSON.stringify(exec).slice(0, 320));
      } finally {
        taskRunner.runTask = origRun;
        dedupLib.scan = origScan;
        dedupLib.validateGroupForHardlink = origVal;
      }
    }

    // ============ D-b：关窗查询失败(-1)/超 60 秒不强杀（C# 壳 + serve shutdown）============
    {
      const root = path.join(__dirname, '..');
      const mainForm = fs.readFileSync(path.join(root, 'gui', 'shell', 'MainForm.cs'), 'utf8');
      const programCs = fs.readFileSync(path.join(root, 'gui', 'shell', 'Program.cs'), 'utf8');
      const serveSrc = fs.readFileSync(path.join(root, 'lib', 'serve.js'), 'utf8');
      const queryM = /private int QueryMutating\(\)[\s\S]*?\n    \}/.exec(mainForm);
      const queryP = /static int QueryMutatingCount\(\)[\s\S]*?\n    \}/.exec(programCs);
      const waitP = /static void WaitForMutatingTasks\([\s\S]*?\n    \}/.exec(programCs);
      assert(queryM && /return -1;/.test(queryM[0]) && !/return 0;/.test(queryM[0]), 'MainForm.QueryMutating 查询失败必须返回 -1（未知），不得按 0 处理');
      assert(queryP && /return -1;/.test(queryP[0]) && !/return 0;/.test(queryP[0]), 'Program.QueryMutatingCount 查询失败必须返回 -1（未知），不得按 0 处理');
      assert(waitP && /n < 0/.test(waitP[0]) && /continuing to wait/.test(waitP[0]) && !/terminating engine/.test(waitP[0]) && !/AddSeconds\(/.test(waitP[0]),
        'WaitForMutatingTasks 必须把查询失败当未知继续等待，且不得按固定秒数终止进程树');
      assert(/FormClosing/.test(mainForm) && !/最长 60 秒/.test(mainForm), '关窗提示不得再承诺“最长 60 秒”');
      assert(!/killActiveSync\s*\(/.test(serveSrc), 'serve shutdown 不得对 mutating 调用 killActiveSync（必须继续等待）');
      assert(/continuing to wait \(will not kill mid-write\)/.test(serveSrc), 'serve shutdown 超过 60 秒应告警并继续等待');
      // R6（v0.28.0）：把等待决策抽成纯函数 mutatingWaitStep 并做行为断言（不再只靠源码正则）
      const serveMod = require('../lib/serve.js');
      assert(typeof serveMod.mutatingWaitStep === 'function', 'serve 应导出 mutatingWaitStep 供行为测试');
      assert(serveMod.mutatingWaitStep(0, 0, false, 60000).done === true, 'D-b 行为：count=0 才结束等待');
      assert(serveMod.mutatingWaitStep(-1, 1000, false, 60000).done === false, 'D-b 行为：查询失败(-1=未知)不得当作已归零');
      assert(serveMod.mutatingWaitStep(2, 59999, false, 60000).warn === false && serveMod.mutatingWaitStep(2, 60000, false, 60000).warn === true,
        'D-b 行为：超 60 秒首次告警');
      assert(serveMod.mutatingWaitStep(2, 120000, true, 60000).warn === false && serveMod.mutatingWaitStep(2, 999999, true, 60000).done === false,
        'D-b 行为：告警只发一次且永不 done（超时也不杀 mutating）');
      assert(/mutatingWaitStep\(left, Date\.now\(\) - waitStarted, waitWarned, 60000\)/.test(serveSrc) || /waitForMutatingDrain\(\{/.test(serveSrc),
        'serve shutdown 必须使用 mutatingWaitStep/waitForMutatingDrain 做等待决策');
      // R3（v0.29.0）：等待循环行为测试 —— count 序列 [-1, 2, 0]：持续等待、只告警一次、最终 done
      {
        assert(typeof serveMod.waitForMutatingDrain === 'function', 'serve 应导出 waitForMutatingDrain 供行为测试');
        const seq = [-1, 2, 0];
        let i = 0, warns = 0, done = 0, t = 0;
        await new Promise(function (resolve) {
          serveMod.waitForMutatingDrain({
            getCount: function () { return seq[Math.min(i++, seq.length - 1)]; },
            graceMs: 30, pollMs: 5, now: function () { t += 20; return t; },
            onWarn: function () { warns++; },
            onDone: function () { done++; resolve(); },
          });
        });
        assert(done === 1 && warns === 1 && i >= 3, 'R3 行为：waitForMutatingDrain 应等待 -1/2 直到 0，且只告警一次：' + JSON.stringify({ done: done, warns: warns, calls: i }));
      }
    }

    // ============ D-c：恢复索引（审计轮转后仍可匹配；CLI/MCP/GUI 统一来源）============
    {
      const recycleIndex = require('../lib/recycle-index.js');
      const recyclebin = require('../lib/recyclebin.js');
      const ledger2 = require('../lib/mcp/ledger.js');
      const toolsMod2 = require('../lib/mcp/tools.js');
      const f1 = path.join(base, 'rc1.bin'), f2 = path.join(base, 'rc2.bin');
      fs.writeFileSync(f1, Buffer.alloc(4, 1)); fs.writeFileSync(f2, Buffer.alloc(6, 2));
      const rep = { summary: { excludes: [], roots: [base] }, suggestions: [{ type: 'stale-large', estBytes: 10, items: [{ path: f1, bytes: 4 }, { path: f2, bytes: 6 }] }], emptyDirSample: [] };
      const key1 = 'C:\\$Recycle.Bin\\S-1\\$IKEY1';
      const key2 = 'C:\\$Recycle.Bin\\S-1\\$IKEY2';
      const ex = await clean.execute('stale-large', [f1, f2], rep, false, {
        runPS: function (script) {
          const mm = /ReadAllText\('([^']+)'/.exec(script);
          const list = JSON.parse(fs.readFileSync(mm[1].replace(/''/g, "'"), 'utf8'));
          for (const p of list) { try { fs.rmSync(p, { force: true }); } catch (e) { /* ignore */ } }
          return { ok: true, out: list.map(function (_, i) { return 'ITEM ' + i + ' OK'; }).join('\n') + '\nOK ' + list.length + '\n', err: '' };
        },
        listRecycle: function () { return [{ key: key1, originalPath: f1, size: 4 }, { key: key2, originalPath: f2, size: 6 }]; },
        statfs: function () { return { avail: 1000 }; },
        appendAudit: function () { return true; },
      });
      assert(ex.ok && ex.executed === 2, 'D-c 前置清理成功：' + JSON.stringify(ex).slice(0, 200));
      const idx1 = recycleIndex.readIndex();
      assert(idx1.entries.length === 2 && idx1.entries.some(function (e) { return e.key === key1 && low(e.originalPath) === low(f1); }),
        '清理成功后应写恢复索引：' + JSON.stringify(idx1));
      // 模拟审计轮转：清空 audit.jsonl，索引仍在
      fs.writeFileSync(audit.auditFile(), '');
      // 1) CLI：用系统替身提供回收站条目，list 仍应匹配到索引项；restore --yes 后索引清除
      {
        const cli = path.join(__dirname, '..', 'bin', 'disk-clean.js');
        const preload = path.join(__dirname, '_fake-system-preload.js');
        const logF = path.join(base, 'cli-rc.log');
        const scenF = path.join(base, 'cli-rc-scen.json');
        fs.writeFileSync(scenF, JSON.stringify({ recycleLists: [[{ key: key1, originalPath: f1, size: 4 }, { key: key2, originalPath: f2, size: 6 }]] }));
        const env = Object.assign({}, process.env, {
          NODE_OPTIONS: (process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + ' ' : '') + '--require ' + preload.replace(/[\\]/g, '/'),
          DSK_FAKE_LOG: logF, DSK_FAKE_SCENARIO: scenF,
        });
        const listRun = cp.spawnSync(process.execPath, [cli, 'recycle', 'list'], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
        assert(listRun.status === 0 && listRun.stdout.indexOf(key1) >= 0 && listRun.stdout.indexOf(key2) >= 0,
          'CLI recycle list 审计清空后仍应匹配恢复索引：' + JSON.stringify({ st: listRun.status, out: String(listRun.stdout).slice(0, 300), err: String(listRun.stderr).slice(0, 200) }));
        const resRun = cp.spawnSync(process.execPath, [cli, 'recycle', 'restore', key1, key2, '--yes'], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
        assert(resRun.status === 0, 'CLI recycle restore --yes 应成功：' + JSON.stringify({ st: resRun.status, out: String(resRun.stdout).slice(0, 300), err: String(resRun.stderr).slice(0, 200) }));
        const idxAfterCli = recycleIndex.readIndex();
        assert(idxAfterCli.entries.length === 0, 'CLI 恢复成功后索引应清除：' + JSON.stringify(idxAfterCli));
      }
      // 2) HTTP + MCP：再次记录索引，清空审计，验证两者匹配与恢复
      recycleIndex.recordMoved([{ key: key1, originalPath: f1, size: 4 }, { key: key2, originalPath: f2, size: 6 }]);
      const origList = recyclebin.list;
      const origRestore = recyclebin.restore;
      let restoredKeys = [];
      recyclebin.list = function () { return [{ key: key1, originalPath: f1, size: 4 }, { key: key2, originalPath: f2, size: 6 }]; };
      recyclebin.restore = function (keys) { restoredKeys = keys.slice(); return keys.map(function (k) { return { key: k, ok: true, restoredTo: low(k) === low(key1) ? f1 : f2 }; }); };
      let server = null;
      try {
        // HTTP
        const token = 'd-rc-token';
        server = serve.start({ port: 0, token: token, handleSignals: false });
        await new Promise(function (resolve, reject) { if (server.listening) return resolve(); server.once('listening', resolve); server.once('error', reject); });
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const lr = await jsonFetch(baseUrl + '/api/recycle/list', token, 'GET');
        assert(lr.status === 200 && lr.body.matched === 2, 'HTTP /api/recycle/list 审计清空后应匹配索引 2 项：' + JSON.stringify(lr.body).slice(0, 240));
        const dr = await jsonFetch(baseUrl + '/api/recycle/restore', token, 'POST', { keys: [key1], dryRun: true });
        assert(dr.status === 200 && dr.body.wouldRestore === 1 && /^pv-/.test(dr.body.planId || ''), 'HTTP restore dry-run 应允许索引 key 并签发 planId：' + JSON.stringify(dr.body));
        // R1（v0.40.0）：恢复执行必须带预览签发的 planId
        const direct = await jsonFetch(baseUrl + '/api/recycle/restore', token, 'POST', { keys: [key1], dryRun: false });
        assert(direct.status === 400 && /planId/.test(direct.body.error || ''), 'HTTP restore 直发（无 planId）必须 400：' + JSON.stringify(direct.body));
        const forged = await jsonFetch(baseUrl + '/api/recycle/restore', token, 'POST', { keys: [key1], dryRun: false, planId: 'pv-forged' });
        assert(forged.status === 400 && /无效的 planId/.test(forged.body.error || ''), 'HTTP restore 伪造 planId 必须 400：' + JSON.stringify(forged.body));
        const rr = await jsonFetch(baseUrl + '/api/recycle/restore', token, 'POST', { keys: [key1], dryRun: false, planId: dr.body.planId });
        assert(rr.status === 200 && rr.body.restored === 1 && JSON.stringify(restoredKeys) === JSON.stringify([key1]), 'HTTP restore 应成功：' + JSON.stringify(rr.body));
        const reuse = await jsonFetch(baseUrl + '/api/recycle/restore', token, 'POST', { keys: [key1], dryRun: false, planId: dr.body.planId });
        assert(reuse.status === 400 && /无效的 planId/.test(reuse.body.error || ''), 'HTTP restore planId 一次性：复用必须 400：' + JSON.stringify(reuse.body));
        const idxMid = recycleIndex.readIndex();
        assert(idxMid.entries.length === 1 && idxMid.entries[0].key === key2, 'HTTP 恢复后只应移除已恢复项，保留 key2：' + JSON.stringify(idxMid));
        // MCP
        const tool = toolsMod2.tools().find(function (t) { return t.name === 'disk_recycle'; });
        const sess = { id: 'd-rc-mcp', tokens: new Map() };
        ledger2.add(sess, [key2]);
        const ml = await tool.handler({ cmd: 'list' }, { session: sess });
        assert(ml.ok && ml.toolMatched === 1 && ml.items[0].key === key2, 'MCP list 审计清空后应匹配索引 key2：' + JSON.stringify(ml).slice(0, 220));
        const mr = await tool.handler({ cmd: 'restore', keys: [key2], confirm: true }, { session: sess });
        assert(mr.ok === true && mr.restored === 1, 'MCP restore 应允许并恢复索引 key2：' + JSON.stringify(mr).slice(0, 220));
        const idxEnd = recycleIndex.readIndex();
        assert(idxEnd.entries.length === 0, 'MCP 恢复后索引应清空：' + JSON.stringify(idxEnd));
      } finally {
        recyclebin.list = origList;
        recyclebin.restore = origRestore;
        if (server) await new Promise(function (r) { server.close(function () { r(); }); });
      }
    }

    // ============ 回收站脚本真实 PowerShell 解析回归（不存在路径，不删任何文件）============
    {
      const f = path.join(base, 'ps-paths.json');
      fs.writeFileSync(f, JSON.stringify(['Z:\\no-such-dir\\a.tmp', 'Z:\\no-such-dir\\b.tmp']));
      const script = clean.buildRecycleScript(f);
      assert(script.indexOf('$parsed = ' ) >= 0 && script.indexOf('$paths = @($parsed)') >= 0, '脚本必须用先赋值再 @() 展平，避免 PS5.1 嵌套数组');
      const b64 = Buffer.from(script, 'utf16le').toString('base64');
      const pr = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', b64], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      assert(pr.status === 0 && /ITEM 0 FAIL not-found/.test(pr.stdout || '') && /ITEM 1 FAIL not-found/.test(pr.stdout || '') && /OK 0/.test(pr.stdout || ''),
        '真实 PowerShell 应解析 2 条路径并逐项报告（旧脚本会报路径格式错误）：status=' + pr.status + ' out=' + String(pr.stdout || '').slice(0, 200));
    }

    console.log('PASS remediation-d.js（D-a：快捷方式期望数/超时、映射保留与重试、整理/快捷方式 map 失败、硬链接告警；D-b：查询失败未知/不强杀/继续等待；D-c：恢复索引三端匹配与清除；PS 数组解析）');
  } finally {
    rmrf(base);
  }
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
