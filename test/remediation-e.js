// test/remediation-e.js — E 整改：quickScope 与浏览器 profile 截断全链路回读
'use strict';
require('./_isolate.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const quick = require('../lib/quick-roots.js');
const engine = require('../lib/engine.js');
const audit = require('../lib/audit.js');
const serve = require('../lib/serve.js');
const toolsMod = require('../lib/mcp/tools.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { /* ignore */ } }
function makeChromeProfiles(root, count) {
  const ud = path.join(root, 'Users', 'X', 'AppData', 'Local', 'Google', 'Chrome', 'User Data');
  fs.mkdirSync(ud, { recursive: true });
  for (let i = 1; i <= count; i++) fs.mkdirSync(path.join(ud, 'Profile' + i, 'Cache'), { recursive: true });
  return ud;
}
async function httpGetJson(url, token) {
  const r = await fetch(url, { method: 'GET', headers: { 'Authorization': 'Bearer ' + token } });
  const txt = await r.text();
  let j = {}; try { j = JSON.parse(txt); } catch (e) { j = { raw: txt }; }
  return { status: r.status, body: j };
}

(async function () {
  const base = path.join(path.dirname(os.tmpdir()), 'dsk-rem-e-' + process.pid + '-' + Date.now());
  fs.mkdirSync(base, { recursive: true });
  try {
    // ============ 51 个 Chrome profile 必须告警（50 个不告警）============
    const root51 = path.join(base, 'root51');
    makeChromeProfiles(root51, 51);
    const en51 = quick.enumerate(root51);
    assert(en51.ok === true, '51 profile 枚举应成功');
    assert(en51.truncated === true && en51.browserProfilesTruncated === 1,
      '51 个浏览器 profile 必须标 truncated + browserProfilesTruncated=1：' + JSON.stringify({ tr: en51.truncated, bpt: en51.browserProfilesTruncated, roots: en51.roots.length }));
    assert(/上限|不完整/.test(en51.note || ''), 'note 应提示 profile 列表可能不完整：' + en51.note);
    const root50 = path.join(base, 'root50');
    makeChromeProfiles(root50, 50);
    const en50 = quick.enumerate(root50);
    assert(en50.ok === true && en50.truncated === false && en50.browserProfilesTruncated === 0,
      '恰好 50 个 profile 不应误报截断：' + JSON.stringify({ tr: en50.truncated, bpt: en50.browserProfilesTruncated, roots: en50.roots.length }));

    // ============ engine --quick 报告 quickScope + Markdown zh/en 范围回读 ============
    const repZhFile = path.join(base, 'quick-zh.json');
    const repEnFile = path.join(base, 'quick-en.json');
    const rZh = await engine.run(['--roots', root51, '--suggest', '--quick', '--report', repZhFile, '--lang', 'zh']);
    assert(rZh && rZh.exitCode === 0, 'engine --quick 应成功：' + JSON.stringify(rZh && rZh.error));
    const repZh = JSON.parse(fs.readFileSync(repZhFile, 'utf8'));
    assert(repZh.quick === true && repZh.quickScope, '报告应带 quick/quickScope');
    assert(repZh.quickScope.browserProfilesTruncated === 1 && repZh.quickScope.truncated === true,
      '报告 quickScope 应保留浏览器 profile 截断标志：' + JSON.stringify(repZh.quickScope));
    assert(repZh.quickScope.rootsFiltered !== undefined, 'quickScope 应带 rootsFiltered（即使为 0）');
    const mdZh = fs.readFileSync(repZhFile.replace(/\.json$/i, '.md'), 'utf8');
    assert(mdZh.indexOf('定向快速扫描范围') >= 0 && mdZh.indexOf(root51) >= 0 && mdZh.indexOf('浏览器 profile 枚举') >= 0 && mdZh.indexOf('不完整') >= 0,
      'zh Markdown 应包含快速扫描范围与截断告警：' + mdZh.slice(0, 500));
    const rEn = await engine.run(['--roots', root51, '--suggest', '--quick', '--report', repEnFile, '--lang', 'en']);
    assert(rEn && rEn.exitCode === 0, 'engine --quick(en) 应成功');
    const mdEn = fs.readFileSync(repEnFile.replace(/\.json$/i, '.md'), 'utf8');
    assert(mdEn.indexOf('Quick scan scope') >= 0 && mdEn.indexOf('browser profile enumeration hit the cap') >= 0 && mdEn.indexOf('定向快速扫描范围') < 0,
      'en Markdown 应包含英文快速范围与截断告警：' + mdEn.slice(0, 500));

    // ============ CLI report 终端范围回读 ============
    {
      const cli = path.join(__dirname, '..', 'bin', 'disk-clean.js');
      const rr = spawnSync(process.execPath, [cli, 'report', repZhFile], { encoding: 'utf8', timeout: 120000, windowsHide: true });
      assert(rr.status === 0 && /定向范围：/.test(rr.stdout || '') && /快速扫描范围可能不完整/.test(rr.stdout || '') && /浏览器 profile 截断 1 处/.test(rr.stdout || ''),
        'CLI report 终端应显示 quickScope 与截断告警：' + String(rr.stdout || '').slice(0, 500) + ' ' + String(rr.stderr || '').slice(0, 200));
    }

    // ============ MCP disk_report 默认/section=quickScope 回读 ============
    {
      const saved = audit.readJson(audit.reportFile());
      try {
        audit.writeJson(audit.reportFile(), repZh);
        const tool = toolsMod.tools().find(function (t) { return t.name === 'disk_report'; });
        const schemaEnum = tool.inputSchema.properties.section.enum;
        assert(schemaEnum.indexOf('quickScope') >= 0, 'disk_report section enum 应包含 quickScope');
        const session = { id: 'e-mcp', tokens: new Map() };
        const all = await tool.handler({}, { session: session });
        assert(all.ok && all.quick === true && all.quickScope && all.quickScope.browserProfilesTruncated === 1 && all.quickScope.inputRoot === root51,
          'MCP disk_report 默认响应应带 quick/quickScope：' + JSON.stringify({ q: all.quick, qs: all.quickScope }).slice(0, 240));
        const sec = await tool.handler({ section: 'quickScope' }, { session: session });
        assert(sec.ok && sec.value && sec.value.browserProfilesTruncated === 1 && sec.value.inputRoot === root51,
          'MCP disk_report section=quickScope 应返回范围对象：' + JSON.stringify(sec).slice(0, 240));
      } finally {
        audit.writeJson(audit.reportFile(), saved);
      }
    }

    // ============ HTTP /api/report 带 quickScope（GUI 使用该响应渲染范围提示）============
    {
      const saved = audit.readJson(audit.reportFile());
      let server = null;
      try {
        audit.writeJson(audit.reportFile(), repZh);
        const token = 'e-http-token';
        server = serve.start({ port: 0, token: token, handleSignals: false });
        await new Promise(function (resolve, reject) { if (server.listening) return resolve(); server.once('listening', resolve); server.once('error', reject); });
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const rr = await httpGetJson(baseUrl + '/api/report', token);
        assert(rr.status === 200 && rr.body.ok && rr.body.report && rr.body.report.quick === true &&
          rr.body.report.quickScope && rr.body.report.quickScope.browserProfilesTruncated === 1,
          'HTTP /api/report 应带 quick/quickScope：' + JSON.stringify(rr.body).slice(0, 260));
      } finally {
        audit.writeJson(audit.reportFile(), saved);
        if (server) await new Promise(function (r) { server.close(function () { r(); }); });
      }
      // GUI 前端存在范围提示渲染与 i18n 文案（行为在 gui-e2e 中验证）
      const hr = fs.readFileSync(path.join(__dirname, '..', 'gui', 'web', 'home-report.js'), 'utf8');
      assert(/quickScopeNotice/.test(hr) && /rep\.quickScopeNote/.test(hr) && /rep\.quickBrowserTruncatedNote/.test(hr),
        'GUI 清理中心应渲染 quickScopeNotice 与截断提示');
    }

    console.log('PASS remediation-e.js（E：51 profile 截断/50 边界、报告 quickScope、Markdown zh/en、CLI/MCP/HTTP/GUI 范围回读）');
  } finally {
    rmrf(base);
  }
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
