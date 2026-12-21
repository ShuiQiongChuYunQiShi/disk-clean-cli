// test/serve-integration.js - HTTP layer integration: auth, traversal, cancel, host check
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const { PNG } = require('pngjs');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const repo = path.join(__dirname, '..');
const PORT_BASE = 21000 + (process.pid % 20000);

function req(port, pathname, opts) {
  opts = opts || {};
  return new Promise(function(resolve, reject) {
    const headers = Object.assign({ 'User-Agent': 'dsh-test' }, opts.headers || {});
    const rq = http.request({
      host: '127.0.0.1', port: port, path: pathname,
      method: opts.method || 'GET', headers: headers
    }, function(res) {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body: body }));
    });
    rq.on('error', reject);
    if (opts.body) rq.write(opts.body);
    rq.end();
  });
}

function waitForServer(port, token, deadlineMs) {
  const deadline = Date.now() + (deadlineMs || 15000);
  return new Promise(function(resolve, reject) {
    (function poll() {
      req(port, '/api/health').then(function(r) {
        if (r.status === 200) resolve(); else retry();
      }).catch(retry);
      function retry() {
        if (Date.now() > deadline) reject(new Error('serve not ready')); else setTimeout(poll, 300);
      }
    })();
  });
}

(async () => {
  const port = PORT_BASE;
  const token = 'testtoken123';
  const webDir = path.join(repo, 'gui', 'web');
  const proc = spawn(process.execPath, [
    path.join(repo, 'bin', 'disk-clean.js'),
    'serve', '--port', String(port), '--token', token, '--web', webDir
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  try {
    await waitForServer(port, token);

    // 1. Health without auth OK
    let r = await req(port, '/api/health');
    assert(r.status === 200, 'health without token must be 200');

    // 2. API without token -> 401
    r = await req(port, '/api/drives');
    assert(r.status === 401, 'drives without token must be 401, got ' + r.status);

    // 3. API with Bearer token -> 200
    r = await req(port, '/api/drives', { headers: { Authorization: 'Bearer ' + token } });
    assert(r.status === 200 && JSON.parse(r.body).drives.length >= 0, 'drives with token 200');

    // 4. Static index served（静态资源不需要 token）
    r = await req(port, '/');
    assert(r.status === 200 && r.body.indexOf('disk-clean') >= 0, 'index served');

    // 5. Static traversal rejected (../ beyond web root)
    r = await req(port, '/..%2f..%2fpackage.json');
    assert(r.status === 403 || r.status === 404, 'traversal rejected, got ' + r.status);

    // 5b. 前缀同级的兄弟目录不算在 web 根内（webDir=C:\x\web vs C:\x\web-evil）
    r = await req(port, '/..%2fweb-evil%2fevil.js');
    assert(r.status === 403 || r.status === 404, 'sibling-prefix traversal rejected, got ' + r.status);

    // 5c. P2-7：query 里的 token 默认不再被接受（避免 token 进历史/Referer/代理日志）
    r = await req(port, '/api/drives?token=' + encodeURIComponent(token));
    assert(r.status === 401, 'query token must be rejected by default, got ' + r.status);

    // 6. cancel unknown job -> 404（改用 Authorization 头）
    r = await req(port, '/api/scan/cancel', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ job: 'no-such-job' })
    });
    assert(r.status === 404, 'cancel unknown job must be 404, got ' + r.status);

    // 7b. /api/similar：只读相似图片端点（无 token 401、无范围 400、带范围 200）
    {
      const post = function (p, body, withToken) {
        const payload = JSON.stringify(body);
        const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) };
        if (withToken) headers.Authorization = 'Bearer ' + token;
        return req(port, p, { method: 'POST', headers: headers, body: payload });
      };
      r = await post('/api/similar', {}, false);
      assert(r.status === 401, 'similar without token must be 401, got ' + r.status);
      r = await post('/api/similar', {}, true);
      assert(r.status === 400 && /未指定扫描范围/.test(r.body), 'similar without roots/report must be 400, got ' + r.status + ' ' + r.body);

      const simDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-sim-http-'));
      try {
        const png = new PNG({ width: 16, height: 16 });
        png.data.fill(0x80);
        const buf = PNG.sync.write(png);
        fs.writeFileSync(path.join(simDir, 'a.png'), buf);
        fs.writeFileSync(path.join(simDir, 'b.png'), buf);
        r = await post('/api/similar', { roots: [simDir], threshold: 5, minBytes: 0 }, true);
        const j = JSON.parse(r.body || '{}');
        assert(r.status === 200 && j.ok === true, 'similar success expected 200 ok, got ' + r.status + ' ' + r.body.slice(0, 160));
        assert(j.groupCount === 1 && j.groups[0].count === 2, 'identical images should group together: ' + JSON.stringify(j.groups));
        assert(typeof j.groups[0].totalBytes === 'number' && j.groups[0].totalBytes > 0,
          'similar groups should include totalBytes: ' + JSON.stringify(j.groups[0]));
        assert(/只读/.test(j.note || ''), 'similar response should carry a read-only note');
        r = await post('/api/similar', { roots: [simDir], threshold: 'abc' }, true);
        assert(r.status === 400 && /threshold/.test(r.body), 'similar 非法 threshold 应 400，实际 ' + r.status + ' ' + r.body.slice(0, 120));
      } finally {
        try { fs.rmSync(simDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }

    // 7c. /api/config 布尔往返 + 原型键拒绝（GUI 开关依赖 boolean 落盘）
    {
      const post = function (p, body) {
        const payload = JSON.stringify(body);
        return req(port, p, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Authorization: 'Bearer ' + token },
          body: payload,
        });
      };
      r = await post('/api/config', { action: 'set', key: 'scan.mftPrepass', value: 'false' });
      let j = JSON.parse(r.body || '{}');
      assert(r.status === 200 && j.saved === true && j.value === false,
        'config set scan.mftPrepass=false 应成功并返回 boolean false，实际 ' + r.status + ' ' + r.body.slice(0, 160));
      r = await req(port, '/api/config', { headers: { Authorization: 'Bearer ' + token } });
      j = JSON.parse(r.body || '{}');
      assert(j.config && j.config.scan && j.config.scan.mftPrepass === false,
        'config GET 应读回 boolean false，实际 ' + JSON.stringify(j.config && j.config.scan));
      r = await post('/api/config', { action: 'set', key: '__proto__.polluted', value: '1' });
      assert(r.status === 400, '原型键应被 /api/config 拒绝为 400，实际 ' + r.status);
    }

    // 7d. /api/scan mft:false 端到端：报告必须有 mftSkippedReason=--no-mft，且不产生概览
    {
      const scanTree = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-scan-mftoff-'));
      try {
        fs.writeFileSync(path.join(scanTree, 'a.txt'), 'hello');
        const payload = JSON.stringify({ roots: [scanTree], mft: false, lang: 'zh' });
        r = await req(port, '/api/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Authorization: 'Bearer ' + token },
          body: payload,
        });
        const started = JSON.parse(r.body || '{}');
        assert(r.status === 200 && started.ok && started.jobId, 'scan start expected 200 jobId, got ' + r.status + ' ' + r.body.slice(0, 160));
        let done = null;
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
          const st = await req(port, '/api/scan/status?job=' + encodeURIComponent(started.jobId), {
            headers: { Authorization: 'Bearer ' + token },
          });
          const sj = JSON.parse(st.body || '{}');
          if (sj.done) { done = sj; break; }
          await new Promise(function (resolve) { setTimeout(resolve, 200); });
        }
        assert(done && done.error == null, 'scan job should finish without error: ' + JSON.stringify(done && done.error));
        assert(done.report && /--no-mft/.test(done.report.mftSkippedReason || ''),
          'mft:false 扫描报告应记录 --no-mft 原因，实际：' + (done.report && done.report.mftSkippedReason));
        assert(!done.report.mftOverview, 'mft:false 扫描不应产生 mftOverview');
      } finally {
        try { fs.rmSync(scanTree, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }

    // 7e. /api/dedup：只合并指定组（服务端 scan 结果子集）、内容校验、逐组回滚记录、审计
    {
      const post = function (p, body) {
        const payload = JSON.stringify(body);
        return req(port, p, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Authorization: 'Bearer ' + token },
          body: payload,
        });
      };
      const dd = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-dedup-http-'));
      try {
        const a1 = path.join(dd, 'a1.bin'), a2 = path.join(dd, 'a2.bin');
        const b1 = path.join(dd, 'b1.bin'), b2 = path.join(dd, 'b2.bin');
        fs.writeFileSync(a1, Buffer.alloc(2048, 0x11)); fs.writeFileSync(a2, Buffer.alloc(2048, 0x11));
        fs.writeFileSync(b1, Buffer.alloc(4096, 0x22)); fs.writeFileSync(b2, Buffer.alloc(4096, 0x22));
        r = await post('/api/dedup', { roots: [dd], minBytes: 1, hardlink: false });
        let sj = JSON.parse(r.body || '{}');
        assert(r.status === 200 && sj.ok && sj.groups.length === 2, 'dedup scan 应发现 2 组，实际 ' + r.status + ' ' + r.body.slice(0, 160));
        const groupA = sj.groups.find(function (g) { return g.files.some(function (f) { return /a1\.bin$/.test(f.path); }); });
        assert(groupA && groupA.files.length === 2, 'dedup scan 应包含 a 组');
        // 指定组合并：只合并 a 组，b 组保持独立文件
        r = await post('/api/dedup', { roots: [dd], minBytes: 1, hardlink: true, dryRun: false, groups: [groupA] });
        sj = JSON.parse(r.body || '{}');
        assert(r.status === 200 && sj.ok && sj.dryRun === false && sj.hardlinked === 1 && sj.failed === 0,
          '按组 hardlink 应只合并 1 个，实际 ' + r.status + ' ' + r.body.slice(0, 200));
        assert(fs.statSync(a1).nlink === 2 || fs.statSync(a2).nlink === 2, 'a 组应已变为硬链接（nlink=2）');
        assert(fs.statSync(b1).nlink === 1 && fs.statSync(b2).nlink === 1, '未选中的 b 组不应被合并');
        // 伪造 groups 不在 scan 结果中 → 400
        const fakeGroup = { files: [{ path: path.join(dd, 'nope1.bin') }, { path: path.join(dd, 'nope2.bin') }] };
        r = await post('/api/dedup', { roots: [dd], minBytes: 1, hardlink: true, dryRun: false, groups: [fakeGroup] });
        assert(r.status === 400 && /不在本次扫描结果/.test(r.body), '伪造 groups 应被 400 拒绝，实际 ' + r.status + ' ' + r.body.slice(0, 120));
        // 回滚
        r = await post('/api/dedup', { rollback: true });
        sj = JSON.parse(r.body || '{}');
        assert(r.status === 200 && sj.ok && sj.restored === 1 && sj.failed === 0, 'dedup rollback 应还原 1 个，实际 ' + r.status + ' ' + r.body.slice(0, 160));
        assert(fs.statSync(a1).nlink === 1 && fs.statSync(a2).nlink === 1, '回滚后 a 组应恢复为独立副本');
        const auditLog = require('../lib/audit.js').readAudit();
        assert(auditLog.some(function (e) { return e.type === 'dedup' && e.action === 'hardlink'; }), 'GUI/HTTP 硬链接合并应写审计日志');
        assert(auditLog.some(function (e) { return e.type === 'dedup' && e.action === 'rollback'; }), 'GUI/HTTP 硬链接回滚应写审计日志');
      } finally {
        try { fs.rmSync(dd, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }

    // 7f. /api/scan 的 report 路径限制在状态目录内（防借 token 覆盖任意文件）
    {
      const only = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-scan-report-'));
      const evilReport = path.join(os.tmpdir(), 'dsk-evil-report-' + Date.now() + '.json');
      try {
        fs.writeFileSync(path.join(only, 'a.txt'), 'x');
        const payload = JSON.stringify({ roots: [only], report: evilReport });
        r = await req(port, '/api/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Authorization: 'Bearer ' + token },
          body: payload,
        });
        assert(r.status === 400 && /状态目录内/.test(r.body), 'report 越界应 400，实际 ' + r.status + ' ' + r.body.slice(0, 160));
        assert(!fs.existsSync(evilReport), '越界 report 文件不应被创建');
      } finally {
        try { fs.rmSync(only, { recursive: true, force: true }); } catch (e) { /* ignore */ }
        try { fs.rmSync(evilReport, { force: true }); } catch (e) { /* ignore */ }
      }
    }

    // 7. Forged Host -> 403
    r = await new Promise(function(resolve, reject) {
      const rq = http.request({
        host: '127.0.0.1', port: port, path: '/api/health',
        headers: { Host: 'evil.example.com' }
      }, function(res) {
        let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode }));
      });
      rq.on('error', reject); rq.end();
    });
    assert(r.status === 403, 'forged Host must be 403, got ' + r.status);

    console.log('serve-integration OK (auth/traversal/cancel/host)');
  } finally {
    try { proc.kill(); } catch (e) {}
  }
})().catch(e => { console.error(e.message || e); process.exit(1); });
