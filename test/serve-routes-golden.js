// test/serve-routes-golden.js — handleApi 全部路由的响应形状 golden（v0.7.3）
//
// 为什么需要这个文件：
//   lib/serve.js 的 handleApi 是一个 324 行 / 圈复杂度 163 的单体 if 链，承担全部 GUI API。
//   要拆它，必须先有一份"行为快照"：拆分前后每个路由的 status + 响应字段名必须完全一致。
//   既有 test/serve-integration.js 只覆盖 3 个路由（health / drives / scan/cancel），
//   远不足以证明拆分是行为零变更的重构。
//
//   本测试只锁**形状**不锁具体值（同输入下具体值依赖机器状态：盘符、报告、文件数都会变）。
//   形状 = HTTP status + 顶层字段名集合 + ok 布尔位，这恰好是前端契约依赖的东西。
//
//   注意：本测试不是 golden 文件比对，而是把期望形状硬编码在 EXPECTED 里。
//   第一次运行时用 CURRENT 打印真实形状，人工核对后写进 EXPECTED —— 那一步不可跳过，
//   否则就是"把 bug 固化成契约"。
'use strict';
require('./_isolate.js');

const path = require('path');
const http = require('http');
const serve = require('../lib/serve.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const repo = path.join(__dirname, '..');
const TOKEN = 'goldentoken123';

function req(port, pathname, opts) {
  const o = opts || {};
  return new Promise(function (resolve, reject) {
    const body = o.body ? JSON.stringify(o.body) : null;
    const headers = Object.assign({}, o.headers || {});
    if (token) headers['Authorization'] = 'Bearer ' + TOKEN;
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const r = http.request({
      host: '127.0.0.1', port: port, path: pathname,
      method: o.method || (body ? 'POST' : 'GET'), headers: headers,
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* 非 JSON */ }
        resolve({ status: res.statusCode, json: json });
      });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
let token = true;

// 路由清单：每个都是 (method, pathname, body)。
// 只打**只读**路由 —— 这些不会改动用户数据，可以在测试里安全执行。
// 破坏性路由（clean / organize / dedup / scan）不在此列：它们的形状由各自的
// 参数校验分支覆盖，不在本 golden 的射程内（且不可在真实目录上跑）。
const ROUTES = [
  ['GET', '/api/health'],
  ['GET', '/api/tasks/active'],
  ['GET', '/api/drives'],
  ['GET', '/api/reports'],
  ['GET', '/api/report'],
  ['GET', '/api/audit'],
  ['GET', '/api/config'],
  ['GET', '/api/scan/status?job=__nonexistent__'],
  ['POST', '/api/similar', {}],
  ['POST', '/api/quota', {}],
  ['POST', '/api/scan/cancel', { job: '__nonexistent__' }],
  ['POST', '/api/schedule', { action: 'list' }],
];

// 期望形状：pathname → { statuses:[允许的 HTTP status], keys:[响应顶层字段（排序后）] }
// keys 只列契约字段；'ok' 恒定存在所以每个都写。
const EXPECTED = {
  '/api/health': { status: 200, keys: ['ok', 'service', 'version'] },
  // 在途任务计数：GUI 关窗前据 mutating 判断是否等待不可硬杀的任务
  '/api/tasks/active': { status: 200, keys: ['active', 'mutating', 'ok', 'readOnly'] },
  '/api/drives': { status: 200, keys: ['drives', 'ok'] },
  // 实测（2026-11-11）：reports 返回 dir + items，不是 reports
  '/api/reports': { status: 200, keys: ['dir', 'items', 'ok'] },
  '/api/report': { status: [200, 404], keys: null },   // 无报告时 404 且只有 ok/error
  '/api/audit': { status: 200, keys: ['entries', 'ok'] },
  // 实测：config 额外返回 file（配置文件路径），前端用它显示"当前生效的是哪个文件"
  '/api/config': { status: 200, keys: ['config', 'file', 'ok'] },
  // schedule 的 list 是 POST action，走 body 分支（实测返回 items）
  '/api/schedule': { status: 200, keys: ['items', 'ok'] },
  '/api/scan/status?job=__nonexistent__': { status: [400, 404], keys: ['error', 'ok'] },
  '/api/similar': { status: [400], keys: ['error', 'ok'] },   // 隔离环境无报告且未传 roots
  '/api/quota': { status: [200, 400, 403], keys: null },     // 非管理员 403；管理员视卷状态 200/400
  '/api/scan/cancel': { status: [404], keys: ['error', 'ok'] },  // 不存在的 job → 404
};

(async function () {
  const webDir = path.join(repo, 'gui', 'web');
  // 进程内启动：与 serve-integration 相同，套件正常退出时让 V8 flush lib/serve.js 覆盖率。
  const server = serve.start({ port: 0, token: TOKEN, web: webDir, handleSignals: false });
  await new Promise(function(resolve, reject) {
    if (server.listening) return resolve();
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const PORT = server.address().port;

  const failures = [];
  try {

    for (const [method, p, body] of ROUTES) {
      const r = await req(PORT, p, { method: method, body: body });
      const exp = EXPECTED[p];
      assert(exp, '路由 ' + p + ' 缺少期望定义（新增路由必须同时补 EXPECTED）');

      const allowed = Array.isArray(exp.status) ? exp.status : [exp.status];
      if (allowed.indexOf(r.status) < 0) {
        failures.push(p + ' status=' + r.status + '，期望 ' + allowed.join('/'));
        continue;
      }
      if (exp.keys) {
        const actual = Object.keys(r.json || {}).sort();
        const want = exp.keys.slice().sort();
        if (JSON.stringify(actual) !== JSON.stringify(want)) {
          failures.push(p + ' keys=[' + actual.join(',') + ']，期望 [' + want.join(',') + ']');
        }
      }
      // 任何 API 响应都必须是 JSON 对象且带 ok 布尔位（前端契约）
      if (!r.json || typeof r.json !== 'object') failures.push(p + ' 响应不是 JSON 对象');
      else if (typeof r.json.ok !== 'boolean') failures.push(p + ' 响应缺少布尔 ok 字段');
    }

    if (failures.length > 0) {
      throw new Error('路由形状漂移：\n  ' + failures.join('\n  '));
    }
    console.log('PASS serve-routes-golden.js（' + ROUTES.length + ' 条只读路由形状一致）');
  } finally {
    try { if (server.closeAllConnections) server.closeAllConnections(); } catch (e) { /* ignore */ }
    await new Promise(function(resolve) { server.close(function() { resolve(); }); });
  }
})().catch(function (e) {
  console.error('FAIL serve-routes-golden.js — ' + (e && e.message ? e.message : e));
  process.exit(1);
});
