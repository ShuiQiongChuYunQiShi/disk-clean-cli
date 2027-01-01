// test/remediation-f.js — 真机发现修复：Session 0 误报 / 回收站多 SID / PowerShell UTF-8 / oddities 时间预算
'use strict';
require('./_isolate.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const clean = require('../lib/clean.js');
const audit = require('../lib/audit.js');
const recyclebin = require('../lib/recyclebin.js');
const oddities = require('../lib/oddities.js');
const workerTasks = require('../lib/worker-tasks.js');
const ledger = require('../lib/mcp/ledger.js');
const toolsMod = require('../lib/mcp/tools.js');
const taskRunner = require('../lib/task-runner.js');
const serve = require('../lib/serve.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function low(s) { return String(s || '').toLowerCase(); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { /* ignore */ } }
function fakeStatfs() { return { bsize: 4096, bavail: 1000, bfree: 1000 }; }
function mkReport(roots, sugg) {
  return { summary: { excludes: [], roots: roots }, suggestions: sugg || [], emptyDirSample: [] };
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

(async function () {
  const base = path.join(path.dirname(os.tmpdir()), 'dsk-rem-f-' + process.pid + '-' + Date.now());
  fs.mkdirSync(base, { recursive: true });
  const preload = path.join(__dirname, '_fake-system-preload.js');
  try {
    // ============ F1：Session 0 移入回收站后拿不到 recoveryKey → recoveryUnverified ============
    {
      const root = path.join(base, 'rv-tree');
      const tempRoot = path.join(root, 'Users', 'X', 'AppData', 'Local', 'Temp');
      fs.mkdirSync(tempRoot, { recursive: true });
      const f1 = path.join(tempRoot, 'a.bin');
      fs.writeFileSync(f1, Buffer.alloc(3, 1));
      const rep1 = mkReport([root], [{ type: 'junk-temp', estBytes: 3, paths: [f1], pathItems: [{ path: f1, bytes: 3, kind: 'file' }] }]);
      let audits = [];
      const r1 = await clean.execute('junk-temp', [f1], rep1, false, {
        runPS: function () { fs.unlinkSync(f1); return { ok: true, out: 'ITEM 0 OK\nOK 1\n', err: '' }; },
        listRecycle: function () { return []; },
        statfs: fakeStatfs,
        appendAudit: function (e) { audits.push(e); return true; },
      });
      assert(r1.ok === true && r1.recoveryUnverified === true, '拿不到 recoveryKey 时必须标 recoveryUnverified：' + JSON.stringify({ ok: r1.ok, unverified: r1.recoveryUnverified, items: r1.items }));
      assert(r1.items && r1.items[0].recoveryKey === null, 'recoveryKey 应为 null：' + JSON.stringify(r1.items));
      assert(!/^已移入回收站/.test(String(r1.note || '')), '未验证时 note 不得声称已移入回收站：' + r1.note);
      assert(audits.length === 1 && audits[0].recoveryUnverified === true, '审计必须记录 recoveryUnverified：' + JSON.stringify(audits[0] && audits[0].recoveryUnverified));

      const f2 = path.join(tempRoot, 'b.tmp');
      fs.writeFileSync(f2, Buffer.alloc(7, 2));
      const rep2 = mkReport([root], [{ type: 'junk-temp', estBytes: 7, paths: [f2], pathItems: [{ path: f2, bytes: 7, kind: 'file' }] }]);
      const r2 = await clean.execute('junk-temp', [f2], rep2, false, {
        runPS: function () { fs.unlinkSync(f2); return { ok: true, out: 'ITEM 0 OK\nOK 1\n', err: '' }; },
        listRecycle: function () { return [{ key: 'C:\\$Recycle.Bin\\S-1-5-21\\$Ifake.tmp', originalPath: f2, size: 7 }]; },
        statfs: fakeStatfs,
        appendAudit: function () { return true; },
      });
      assert(r2.ok === true && !r2.recoveryUnverified && r2.items[0].recoveryKey, '有 recoveryKey 时不应标 recoveryUnverified：' + JSON.stringify(r2.items));
    }

    // ============ F2：回收站快照按当前用户 SID 过滤（与 Clear-RecycleBin 一致）============
    {
      const items = [
        { key: 'C:\\$Recycle.Bin\\S-1-5-21-1-1001\\$Ia.bin', size: 10, originalPath: 'C:\\Users\\Me\\a.bin', sid: 'S-1-5-21-1-1001' },
        { key: 'C:\\$Recycle.Bin\\S-1-5-21-2-191698\\$Ib.bin', size: 20, originalPath: 'C:\\Users\\Old\\b.bin', sid: 'S-1-5-21-2-191698' },
        { key: 'C:\\$Recycle.Bin\\fallback\\$Ic.bin', size: 30, originalPath: 'C:\\Users\\Me\\c.bin' },
      ];
      const s1 = clean.snapshotRecycle({ recycleList: function () { return items; }, currentSid: 'S-1-5-21-1-1001' });
      assert(s1.ok && s1.count === 2 && s1.bytes === 40, '仅统计当前 SID + 无 sid 兼容条目：' + JSON.stringify({ count: s1.count, bytes: s1.bytes, keys: s1.items.map(function (x) { return x.key; }) }));
      assert(s1.items.some(function (x) { return /1001/.test(x.key); }) && !s1.items.some(function (x) { return /191698/.test(x.key); }), '其他 SID 条目必须被排除：' + JSON.stringify(s1.items.map(function (x) { return x.key; })));
      const s2 = clean.snapshotRecycle({ recycleList: function () { return items; }, currentSid: null });
      assert(s2.ok && s2.count === 3, 'currentSid=null 时兼容旧行为（不过滤）：' + s2.count);
      const sid = recyclebin.currentUserSid();
      if (process.platform === 'win32') assert(!sid || /^S-\d+(?:-\d+)+$/i.test(sid), 'currentUserSid 应返回 SID 或 null：' + sid);
    }

    // ============ R2（v0.25.0）：currentUserSid 失败不缓存（下次重试）============
    {
      if (process.platform === 'win32') {
        const rbPath = path.join(__dirname, '..', 'lib', 'recyclebin.js');
        // 不依赖 SystemRoot/PATH 的 whoami 解析差异（CI 的 PowerShell 里 whoami 是 Windows 版，
        // 即使 SystemRoot 指向假目录也仍能成功）：在 require 前替换 child_process.spawnSync，
        // 让第一次调用模拟 whoami 失败，第二次恢复真实执行器，验证“失败不缓存、下次重试成功”。
        const code = 'const cp=require("child_process");const real=cp.spawnSync;let calls=0;' +
          'cp.spawnSync=function(){calls++;if(calls===1)return {status:1,stdout:"",stderr:"simulated whoami failure"};return real.apply(cp,arguments);};' +
          'const rb=require(' + JSON.stringify(rbPath) + ');' +
          'const a=rb.currentUserSid();const b=rb.currentUserSid();' +
          'console.log(JSON.stringify({a:a,b:b,calls:calls}));';
        const pr = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 60000, windowsHide: true });
        let out = null;
        try { out = JSON.parse(String(pr.stdout || '').trim().split(/\r?\n/).pop()); } catch (e) { out = null; }
        assert(pr.status === 0 && out && out.a === null && typeof out.b === 'string' && /^S-\d+(?:-\d+)+$/i.test(out.b) && out.calls === 2,
          'R2 currentUserSid 失败不得缓存 null，恢复后应重试成功：' + JSON.stringify({ st: pr.status, out: out, err: String(pr.stderr || '').slice(0, 200) }));
      }
    }

    // ============ F3：PowerShell 输出统一 UTF-8（异常消息不再 GBK 乱码）+ R9 统一执行器 ============
    {
      const ps = require('../lib/ps.js');
      const r = clean.runPS('Write-Output ([Console]::OutputEncoding.WebName)');
      assert(r.ok && String(r.out).trim().toLowerCase() === 'utf-8', 'clean.runPS 输出编码应为 utf-8：' + JSON.stringify(r));
      const r2 = ps.runScript('Write-Output ([Console]::OutputEncoding.WebName)');
      assert(r2.ok && String(r2.out).trim().toLowerCase() === 'utf-8', 'R9 ps.runScript 默认加 UTF-8 前缀：' + JSON.stringify(r2));
      const r3 = ps.runScript('Write-Output ([Console]::OutputEncoding.WebName)', { utf8: false });
      assert(r3.ok && String(r3.out).trim().toLowerCase() !== 'utf-8', 'R9 对照：utf8:false 时不应是 utf-8（证明前缀确实生效）：' + JSON.stringify(r3));
      const t0 = Date.now();
      const to = ps.runScript('Start-Sleep -Seconds 5; Write-Output x', { timeoutMs: 400 });
      assert(to.ok === false && Date.now() - t0 < 5000 && /ETIMEDOUT|timed out|timeout/i.test(String(to.err || '')),
        'R9 ps.runScript 超时必须失败并返回错误：' + JSON.stringify({ ok: to.ok, err: to.err, ms: Date.now() - t0 }));
      const engSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'engine-core.js'), 'utf8');
      assert(/require\('\.\/ps\.js'\)\.execScriptSync\(/.test(engSrc), 'engine-core runPS 应统一走 lib/ps.js（R9）');
      const cleanSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'clean.js'), 'utf8');
      assert(/require\('\.\/ps\.js'\)\.runScript\(/.test(cleanSrc), 'clean runPS 应统一走 lib/ps.js（R9）');
      const progSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'programs.js'), 'utf8');
      assert(/require\('\.\/ps\.js'\)\.runScript\(/.test(progSrc), 'programs runPS 应统一走 lib/ps.js（R9，补 UTF-8 前缀）');
    }

    // ============ F4：oddities 时间预算 + worker/CLI 透出 ============
    {
      const otree = path.join(base, 'odd-tree');
      fs.mkdirSync(otree, { recursive: true });
      for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(otree, 'f' + i + '.txt'), '');
      const o0 = oddities.scan([otree], { maxMs: 0 });
      assert(o0.ok && o0.timedOut === true && o0.truncated === true, 'maxMs=0 必须触发 timedOut/truncated：' + JSON.stringify({ timedOut: o0.timedOut, truncated: o0.truncated, files: o0.scanned && o0.scanned.files }));
      assert(o0.scanned.files < 200, '超时后不得继续检查全部文件：' + o0.scanned.files);
      const o1 = oddities.scan([otree], { maxMs: 60000 });
      assert(o1.ok && !o1.timedOut && o1.scanned.files === 200 && o1.counts.emptyFiles === 200, '正常预算应完整检查：' + JSON.stringify({ files: o1.scanned.files, empty: o1.counts.emptyFiles, timedOut: o1.timedOut }));
      const task = workerTasks.getTask('oddities');
      const wr = await task.run({ roots: [otree], maxMs: 0 }, { progress: function () {}, isCancelled: function () { return false; } });
      assert(wr && wr.ok && wr.timedOut === true, 'worker oddities 应透传 maxMs/timedOut：' + JSON.stringify(wr && { ok: wr.ok, timedOut: wr.timedOut }));
      const cli = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'disk-clean.js'), 'oddities', otree, '--max-ms', '0', '--json'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      let cj = null; try { cj = JSON.parse(cli.stdout); } catch (e) {}
      assert(cli.status === 0 && cj && cj.timedOut === true, 'CLI oddities --max-ms 0 --json 应返回 timedOut：' + String(cli.stdout).slice(0, 200));
    }

    // ============ F1 消费者：CLI 退出码 2 + 警告（不声称已移入回收站）============
    {
      const d = path.join(base, 'cli-f');
      const tempRoot = path.join(d, 'Users', 'X', 'AppData', 'Local', 'Temp');
      fs.mkdirSync(tempRoot, { recursive: true });
      const f = path.join(tempRoot, 'x.bin');
      fs.writeFileSync(f, Buffer.alloc(4, 1));
      const repFile = path.join(d, 'rep.json');
      fs.writeFileSync(repFile, JSON.stringify(mkReport([d], [{ type: 'junk-temp', estBytes: 4, paths: [f], pathItems: [{ path: f, bytes: 4, kind: 'file' }] }])));
      const logFile = path.join(d, 'fake.log');
      const r = runCliFake(['clean', 'junk-temp', '--yes', '--report', repFile], { removePaths: true, recycleLists: [[]], statfsSeq: [1000, 1000] }, logFile, preload);
      assert(r.status === 2, 'CLI 未验证移入回收站必须 exit 2：status=' + r.status + ' out=' + r.out.slice(-300));
      assert(/无法确认已移入回收站/.test(r.out), 'CLI 必须打印无法确认警告：' + r.out.slice(-300));
      assert(!fs.existsSync(f), '夹具文件应已被模拟移走');
    }

    // ============ F1 消费者：MCP / HTTP 透出 recoveryUnverified（R6：真实 worker + 系统动作替身，不再 mock runTask）============
    {
      const d = path.join(base, 'mcp-f');
      fs.mkdirSync(d, { recursive: true });
      const f = path.join(d, 'm.bin');
      fs.writeFileSync(f, Buffer.alloc(4, 1));
      const rep = mkReport([base], [{ type: 'stale-large', estBytes: 4, items: [{ path: f, bytes: 4 }] }]);
      const saved = audit.readJson(audit.reportFile());
      const savedEnv = { NODE_OPTIONS: process.env.NODE_OPTIONS, DSK_FAKE_SCENARIO: process.env.DSK_FAKE_SCENARIO, DSK_FAKE_LOG: process.env.DSK_FAKE_LOG };
      const scenFile = path.join(d, 'scenario.json');
      const logFile = path.join(d, 'fake.log');
      fs.writeFileSync(scenFile, JSON.stringify({ removePaths: true, recycleLists: [[]], statfsSeq: [1000, 1000] }));
      try {
        audit.writeJson(audit.reportFile(), rep);
        const pl = preload.replace(/\\/g, '/');
        process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + ' ' : '') + '--require "' + pl + '"';
        process.env.DSK_FAKE_SCENARIO = scenFile;
        process.env.DSK_FAKE_LOG = logFile;
        const tool = toolsMod.tools().find(function (t) { return t.name === 'disk_clean'; });
        const session = { id: 'f-mcp', tokens: new Map() };
        ledger.add(session, [f]);
        const pv = await tool.handler({ type: 'stale-large' }, { session: session });
        assert(pv.ok && pv.dryRun, 'MCP F 预览');
        const cf = await tool.handler({ type: 'stale-large', confirm: true, confirmToken: pv.confirmToken }, { session: session });
        assert(cf.ok === false && cf.recoveryUnverified === true && /无法确认已移入回收站/.test(cf.error || ''), 'MCP 未验证移入回收站应 ok:false+recoveryUnverified：' + JSON.stringify(cf).slice(0, 260));
        assert(!fs.existsSync(f), 'R6 真实 worker 执行后夹具文件应已被模拟移走');
        assert(fs.existsSync(logFile) && /cleanPaths/.test(fs.readFileSync(logFile, 'utf8')), 'R6 真实 worker 应经 fake preload 记录 cleanPaths');
      } finally {
        for (const k of Object.keys(savedEnv)) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
        audit.writeJson(audit.reportFile(), saved);
      }
    }
    {
      const d = path.join(base, 'http-f');
      fs.mkdirSync(d, { recursive: true });
      const f = path.join(d, 'h.bin');
      fs.writeFileSync(f, Buffer.alloc(4, 1));
      const rep = mkReport([base], [{ type: 'stale-large', estBytes: 4, items: [{ path: f, bytes: 4 }] }]);
      const saved = audit.readJson(audit.reportFile());
      const savedEnv = { NODE_OPTIONS: process.env.NODE_OPTIONS, DSK_FAKE_SCENARIO: process.env.DSK_FAKE_SCENARIO, DSK_FAKE_LOG: process.env.DSK_FAKE_LOG };
      const scenFile = path.join(d, 'scenario.json');
      const logFile = path.join(d, 'fake.log');
      fs.writeFileSync(scenFile, JSON.stringify({ removePaths: true, recycleLists: [[]], statfsSeq: [1000, 1000] }));
      let server = null;
      try {
        audit.writeJson(audit.reportFile(), rep);
        const token = 'f-http-token';
        const pl = preload.replace(/\\/g, '/');
        process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + ' ' : '') + '--require "' + pl + '"';
        process.env.DSK_FAKE_SCENARIO = scenFile;
        process.env.DSK_FAKE_LOG = logFile;
        server = serve.start({ port: 0, token: token, handleSignals: false });
        await new Promise(function (resolve, reject) { if (server.listening) return resolve(); server.once('listening', resolve); server.once('error', reject); });
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const pv = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'stale-large', paths: [], dryRun: true });
        assert(pv.status === 200 && pv.body.ok && pv.body.planId, 'HTTP F 预览应签发 planId');
        const ex = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'stale-large', paths: pv.body.paths, dryRun: false, planId: pv.body.planId });
        assert(ex.status === 409 && ex.body.ok === false && ex.body.recoveryUnverified === true, 'HTTP 未验证移入回收站应 409+recoveryUnverified：' + JSON.stringify(ex).slice(0, 260));
        assert(!fs.existsSync(f), 'R6 HTTP 真实 worker 执行后夹具文件应已被模拟移走');
      } finally {
        for (const k of Object.keys(savedEnv)) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
        audit.writeJson(audit.reportFile(), saved);
        if (server) await new Promise(function (r) { server.close(function () { r(); }); });
      }
    }

    console.log('PASS remediation-f.js（真机发现：recoveryUnverified/SID 过滤/PS UTF-8/oddities 时间预算 + CLI/MCP/HTTP/worker）');
  } finally {
    rmrf(base);
  }
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
