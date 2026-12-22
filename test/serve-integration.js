// test/serve-integration.js - HTTP layer integration: auth, traversal, cancel, host check
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const net = require('net');
const { PNG } = require('pngjs');
const serve = require('../lib/serve.js');
const auditLib = require('../lib/audit.js');
const reportLib = require('../lib/report.js');
const configLib = require('../lib/config.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
const repo = path.join(__dirname, '..');

// 静态契约：token 必须恒定时间比较（行为测试只能覆盖 401，无法区分普通字符串比较）。
{
  const serveSrc = fs.readFileSync(path.join(repo, 'lib', 'serve.js'), 'utf8');
  assert(/crypto\.timingSafeEqual\(/.test(serveSrc), 'serve token 比较必须使用 timingSafeEqual');
  assert(/!host \|\|/.test(serveSrc) && /forbidden host/.test(serveSrc), 'serve 必须拒绝缺失/伪造 Host');
  assert(/r\.methods && r\.methods\.indexOf\(m\) < 0/.test(serveSrc), 'serve 路由必须声明并校验 HTTP method');
  // R3：mutating 重任务必须经 taskRunner 子进程执行（前者不可硬杀）。
  // 行为层只能观察到“任务成功且事件循环可响应”，所以接线本身在这里静态锁定。
  for (const k of ['clean', 'dedupHardlink', 'organizeApply', 'organizeRollback']) {
    assert(new RegExp("runTask\\('" + k + "'").test(serveSrc), 'serve 的 mutating 任务必须走子进程：' + k);
  }
  // shutdown 只读任务可硬杀、mutating 必须等待：必须调用 killReadOnlySync 而非无条件
  // killActiveSync，并且要在退出前观察 activeMutatingCount。行为测试难触发信号路径，
  // 这里锁住接线，语义由 test/task-runner.js 的 killReadOnlySync 行为断言兜底。
  assert(/killReadOnlySync\(\)/.test(serveSrc), 'serve shutdown 必须用 killReadOnlySync（不得硬杀 mutating）');
  assert(/activeMutatingCount\(\)/.test(serveSrc), 'serve shutdown 必须等待 activeMutatingCount 归零');
}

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
      res.on('end', () => resolve({ status: res.statusCode, body: body, headers: res.headers }));
    });
    rq.on('error', reject);
    if (opts.body) rq.write(opts.body);
    rq.end();
  });
}

function rawHttp(port, requestText) {
  return new Promise(function(resolve, reject) {
    const s = net.connect(port, '127.0.0.1', function() { s.write(requestText); });
    let data = '';
    s.on('data', function(d) { data += d.toString('utf8'); });
    s.on('end', function() { resolve(data); });
    s.on('error', reject);
    s.setTimeout(5000, function() { s.destroy(); resolve(data); });
  });
}

(async () => {
  const token = 'testtoken123';
  const webDir = path.join(repo, 'gui', 'web');
  // 进程内启动 serve：套件正常退出时 V8 才能 flush lib/serve.js 覆盖率
  // （子进程被 proc.kill() 硬杀时无法写出覆盖率，这是此前 serve.js 未采集的根因）。
  const server = serve.start({ port: 0, token, web: webDir, handleSignals: false });
  await new Promise(function(resolve, reject) {
    if (server.listening) return resolve();
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = server.address().port;
  const postJson = function(p, body) {
    const payload = JSON.stringify(body);
    return req(port, p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Authorization: 'Bearer ' + token },
      body: payload,
    });
  };

  try {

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
        r = await post('/api/similar', { roots: [simDir], maxFileBytes: -1 }, true);
        assert(r.status === 400 && /maxFileBytes/.test(r.body), 'similar 非法 maxFileBytes 应 400，实际 ' + r.status + ' ' + r.body.slice(0, 120));
        r = await post('/api/similar', { roots: [simDir], maxPixels: 0 }, true);
        assert(r.status === 400 && /maxPixels/.test(r.body), 'similar 非法 maxPixels 应 400，实际 ' + r.status + ' ' + r.body.slice(0, 120));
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

    // 7g. HTTP 契约：方法 405 + Allow、缺失 Host 403、localhost Host 放行、请求体校验、静态错误
    {
      const auth = { Authorization: 'Bearer ' + token };
      r = await req(port, '/api/scan', { headers: auth });
      assert(r.status === 405 && r.headers.allow === 'POST',
        'GET /api/scan 应 405 且 Allow: POST，实际 ' + r.status + ' allow=' + r.headers.allow);
      r = await req(port, '/api/health', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
      assert(r.status === 405 && r.headers.allow === 'GET', 'POST /api/health 应 405 Allow: GET，实际 ' + r.status);
      const raw = await rawHttp(port, 'GET /api/health HTTP/1.0\r\n\r\n');
      assert(/^HTTP\/1\.[01] 403/.test(raw), '缺失 Host 应 403，实际：' + raw.split('\r\n')[0]);
      r = await new Promise(function(resolve, reject) {
        const rq = http.request({ host: '127.0.0.1', port: port, path: '/api/health', headers: { Host: 'localhost:' + port } }, function(res) {
          res.resume(); res.on('end', () => resolve({ status: res.statusCode }));
        });
        rq.on('error', reject); rq.end();
      });
      assert(r.status === 200, 'localhost:' + port + ' Host 应放行，实际 ' + r.status);

      r = await req(port, '/api/clean', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, auth), body: 'null' });
      assert(r.status === 400 && /JSON 对象/.test(r.body), 'requireBody 收到 null 应 400，实际 ' + r.status + ' ' + r.body.slice(0, 100));
      r = await req(port, '/api/clean', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, auth), body: '{bad' });
      assert(r.status === 400 && /invalid JSON/.test(r.body), '畸形 JSON 应 400，实际 ' + r.status + ' ' + r.body.slice(0, 100));
      r = await req(port, '/%zz');
      assert(r.status === 400, '畸形 URL 转义应 400，实际 ' + r.status);
      r = await req(port, '/evil.exe');
      assert(r.status === 404, '非白名单静态扩展名应 404，实际 ' + r.status);
      r = await req(port, '/missing-file.js');
      assert(r.status === 404, '缺失静态文件应 404，实际 ' + r.status);
      // recycle/list 精确匹配（旧 startsWith 会把 listX 也吞进去）；restore dry-run 也必须校验工具清理集合
      fs.rmSync(auditLib.auditFile(), { force: true });
      r = await req(port, '/api/recycle/listX', { headers: auth });
      assert(r.status === 404, '/api/recycle/listX 不应命中 recycle/list，实际 ' + r.status);
      r = await postJson('/api/recycle/restore', { keys: ['__not_tool_cleaned__'], dryRun: true });
      assert(r.status === 400 && /not in tool-cleaned set/.test(r.body),
        'recycle restore dry-run 也必须拒绝非工具清理项，实际 ' + r.status + ' ' + r.body.slice(0, 100));
    }

    // 7h. /api/reports?file= 目录穿越拒绝 + 合法归档读取；/api/audit
    {
      const auth = { Authorization: 'Bearer ' + token };
      r = await req(port, '/api/reports?file=' + encodeURIComponent('../../config.json'), { headers: auth });
      assert(r.status === 400, 'reports?file= 目录穿越应 400，实际 ' + r.status);
      const arch = reportLib.archive({ generatedAt: new Date().toISOString(), summary: { roots: [os.tmpdir()] }, marker: 'http-golden' },
        { dir: auditLib.reportsDir(), name: 'http-golden', keep: 10 });
      assert(arch.ok, '测试归档创建失败：' + arch.error);
      const base = path.basename(arch.file);
      r = await req(port, '/api/reports?file=' + encodeURIComponent(base), { headers: auth });
      let j = JSON.parse(r.body || '{}');
      assert(r.status === 200 && j.ok && j.name === base && j.report && j.report.marker === 'http-golden' && j.provenance,
        'reports?file= 合法归档应 200 带 report/provenance，实际 ' + r.status + ' ' + r.body.slice(0, 140));
      r = await req(port, '/api/audit', { headers: auth });
      assert(r.status === 200 && Array.isArray(JSON.parse(r.body || '{}').entries), '/api/audit 应返回 entries 数组');
    }

    // 7i. /api/clean：无报告 400、非法类型 400、隔离目录 dry-run 200 且不删除
    {
      fs.rmSync(auditLib.reportFile(), { force: true });
      r = await postJson('/api/clean', { type: 'empty-dirs', paths: [], dryRun: true });
      assert(r.status === 400 && /未找到扫描报告/.test(r.body), 'clean 无报告应 400，实际 ' + r.status + ' ' + r.body.slice(0, 100));
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-clean-http-'));
      try {
        const emptyDir = path.join(root, 'empty');
        fs.mkdirSync(emptyDir);
        auditLib.writeJson(auditLib.reportFile(), { summary: { roots: [root] }, suggestions: [], emptyDirSample: [emptyDir] });
        r = await postJson('/api/clean', { type: 'empty-dirs', paths: [emptyDir], dryRun: true });
        let j = JSON.parse(r.body || '{}');
        assert(r.status === 200 && j.ok && j.dryRun === true,
          'clean dry-run 应 200，实际 ' + r.status + ' ' + r.body.slice(0, 140));
        assert(fs.existsSync(emptyDir), 'clean dry-run 不得删除目录');
        r = await postJson('/api/clean', { type: 'zzz', paths: [emptyDir], dryRun: true });
        assert(r.status === 400 && /未知清理类型/.test(r.body), 'clean 非法类型应 400 未知清理类型，实际 ' + r.status + ' ' + r.body.slice(0, 120));
      } finally {
        try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }

    // 7j. /api/organize：非法 cmd、rollback 无记录、plan 空候选、apply dry-run
    {
      r = await postJson('/api/organize', { cmd: 'nope' });
      assert(r.status === 400, 'organize 非法 cmd 应 400，实际 ' + r.status);
      fs.rmSync(auditLib.mapFile(), { force: true });
      r = await postJson('/api/organize', { cmd: 'rollback', dryRun: true });
      assert(r.status === 400 && /没有可回滚/.test(r.body), 'organize rollback 无记录应 400，实际 ' + r.status + ' ' + r.body.slice(0, 100));
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-org-http-'));
      try {
        const loose = path.join(root, 'loose');
        fs.mkdirSync(loose);
        auditLib.writeJson(auditLib.reportFile(), { summary: { roots: [root] }, organizeCandidates: [] });
        r = await postJson('/api/organize', { cmd: 'plan', includeProgram: false });
        let j = JSON.parse(r.body || '{}');
        assert(r.status === 200 && j.ok && Array.isArray(j.items), 'organize plan 空候选应 200，实际 ' + r.status + ' ' + r.body.slice(0, 120));
        const drive = path.parse(root).root.replace(/\\$/, '');
        const dst = drive + '\\整理区\\其他\\loose';
        r = await postJson('/api/organize', { cmd: 'apply', dryRun: true, items: [{ src: loose, dst: dst, bytes: 0, cat: '其他', kind: 'dir' }] });
        j = JSON.parse(r.body || '{}');
        assert(r.status === 200 && j.ok && j.dryRun === true,
          'organize apply dry-run 应 200，实际 ' + r.status + ' ' + r.body.slice(0, 160));
        assert(fs.existsSync(loose), 'organize dry-run 不得移动目录');
      } finally {
        try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }

    // 7k. /api/config reset 往返 + 非管理员路由 403 分支
    {
      r = await postJson('/api/config', { action: 'reset' });
      let j = JSON.parse(r.body || '{}');
      assert(r.status === 200 && j.ok && j.reset === true, 'config reset 应 200，实际 ' + r.status + ' ' + r.body.slice(0, 120));
      r = await req(port, '/api/config', { headers: { Authorization: 'Bearer ' + token } });
      j = JSON.parse(r.body || '{}');
      assert(j.config && j.config.scan && j.config.scan.mftPrepass === true, 'reset 后应恢复默认 scan.mftPrepass=true');
      if (!require('../lib/win.js').isAdmin()) {
        r = await req(port, '/api/health-check', { headers: { Authorization: 'Bearer ' + token } });
        assert(r.status === 403 && /管理员/.test(r.body), '非管理员 health-check 应 403，实际 ' + r.status);
        r = await postJson('/api/mftscan', { drive: 'C:' });
        assert(r.status === 403 && /管理员/.test(r.body), '非管理员 mftscan 应 403，实际 ' + r.status);
        r = await postJson('/api/quota', { drive: 'C:' });
        assert(r.status === 403 && /管理员/.test(r.body), '非管理员 quota 应 403，实际 ' + r.status);
      }
    }

    // 7l. T-03 响应性：只读长任务（similar）在子进程运行期间，/api/health 必须仍能快速响应
    {
      const heavyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-sim-slow-'));
      try {
        const png = new PNG({ width: 900, height: 900 });
        png.data.fill(0x80);
        const buf = PNG.sync.write(png);
        for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(heavyDir, 'img' + i + '.png'), buf);
        let similarDone = false;
        let similarMs = 0;
        const t0 = Date.now();
        const simP = postJson('/api/similar', { roots: [heavyDir], threshold: 5, minBytes: 0 }).then(function (res) {
          similarDone = true; similarMs = Date.now() - t0; return res;
        });
        await new Promise(function (resolve) { setTimeout(resolve, 30); });
        const h0 = Date.now();
        const hres = await req(port, '/api/health');
        const healthMs = Date.now() - h0;
        assert(hres.status === 200, '长任务运行期间 /api/health 应返回 200，实际 ' + hres.status);
        assert(healthMs < 1000, '长任务运行期间 /api/health 应快速响应（<1s），实际 ' + healthMs + 'ms');
        assert(!similarDone, '相似图片子进程任务结束前 /api/health 应已返回（同步实现会等任务完成后才返回）');
        const simRes = await simP;
        const sj = JSON.parse(simRes.body || '{}');
        assert(simRes.status === 200 && sj.ok === true && sj.groupCount === 1,
          'similar 子进程任务结果应与旧接口一致，实际 ' + simRes.status + ' ' + simRes.body.slice(0, 160));
        assert(similarMs > healthMs, '健康检查耗时应小于相似图片任务耗时（' + healthMs + 'ms vs ' + similarMs + 'ms）');
      } finally {
        try { fs.rmSync(heavyDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }

    // 7k2. T-08：损坏 config.json → GET /api/config 返回默认配置 + warning（不静默）；reset 可恢复
    {
      const cf = configLib.configPath();
      fs.mkdirSync(path.dirname(cf), { recursive: true });
      fs.writeFileSync(cf, '{ "thresholds": { broken', 'utf8');
      r = await req(port, '/api/config', { headers: { Authorization: 'Bearer ' + token } });
      let j = JSON.parse(r.body || '{}');
      assert(r.status === 200 && j.ok && j.warning && /无法解析/.test(j.warning) && j.config && j.config.thresholds,
        '损坏配置 GET /api/config 应返回默认值 + warning，实际 ' + r.status + ' ' + r.body.slice(0, 160));
      r = await postJson('/api/config', { action: 'reset' });
      assert(r.status === 200, 'config reset 应修复损坏配置，实际 ' + r.status);
    }

    // 7m. R3：mutating 任务（硬链接合并/回滚）经子进程执行且效果正确，期间 /api/health 可响应。
    //     说明：扫描阶段本身也是子进程，因此这里的 !hlDone 只证明事件循环在任务期间可响应；
    //     “mutating 分支必须走子进程、且不可取消”另由静态锁定（顶部）与 test/task-runner.js 保证。
    {
      const mdir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mut-slow-'));
      try {
        const big = Buffer.alloc(16 * 1024 * 1024, 0x42);
        for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(mdir, 'f' + i + '.bin'), big);
        const scanRes = await postJson('/api/dedup', { roots: [mdir], minBytes: 1, hardlink: false });
        const sj = JSON.parse(scanRes.body || '{}');
        assert(scanRes.status === 200 && sj.ok && sj.groups && sj.groups.length === 1,
          'R3 预备扫描应发现 1 组：' + scanRes.body.slice(0, 160));
        let hlDone = false;
        let hlMs = 0;
        const t0 = Date.now();
        const hlP = postJson('/api/dedup', { roots: [mdir], minBytes: 1, hardlink: true, dryRun: false, groups: [sj.groups[0]] })
          .then(function (res) { hlDone = true; hlMs = Date.now() - t0; return res; });
        await new Promise(function (r) { setTimeout(r, 30); });
        const h0 = Date.now();
        const hres = await req(port, '/api/health');
        const healthMs = Date.now() - h0;
        assert(hres.status === 200, 'mutating 任务期间 /api/health 应 200，实际 ' + hres.status);
        assert(!hlDone, 'mutating 任务结束前 /api/health 应先返回（同步实现会等任务完成）health=' + healthMs + 'ms hl=' + (Date.now() - t0) + 'ms');
        const hlRes = await hlP;
        const hj = JSON.parse(hlRes.body || '{}');
        assert(hlRes.status === 200 && hj.ok && hj.hardlinked === 9 && hj.failed === 0,
          '硬链接子进程任务应合并 9 个：' + hlRes.body.slice(0, 200));
        assert(hlMs > healthMs, '硬链接任务耗时应大于 health 响应（' + hlMs + 'ms vs ' + healthMs + 'ms）');
        const rbRes = await postJson('/api/dedup', { rollback: true });
        const rj = JSON.parse(rbRes.body || '{}');
        assert(rbRes.status === 200 && rj.ok && rj.restored === 9, '回滚子进程任务应还原 9 个：' + rbRes.body.slice(0, 200));
      } finally {
        try { fs.rmSync(mdir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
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
    try { if (server.closeAllConnections) server.closeAllConnections(); } catch (e) { /* ignore */ }
    await new Promise(function(resolve) { server.close(function() { resolve(); }); });
  }
})().catch(e => { console.error(e.message || e); process.exit(1); });
