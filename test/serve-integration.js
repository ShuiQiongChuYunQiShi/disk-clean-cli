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
