// test/gui-smoke.js — GUI 前端最小冒烟（v0.7.3）
//
// 为什么需要这个文件（棱镜 finding 0d15f7db7fa1）：
//   gui/ 目录有 24 个文件，但 test/ 下没有任何 GUI 专项测试。后果在 v0.7.0~v0.7.2
//   真实发生过：`organize plan` 后端一直崩（BS is not defined），而 GUI 的"整理"按钮
//   会调它 —— 前端能点、后端那行跑不了，中间没有任何测试把两边连起来。
//
// 本测试守三件事，都是 cheapest-first 的机器可判定事实：
//   A. 静态资源真的能通过 serve 取到（index.html / app.js / style.css / ui-kit.js）
//   B. index.html 里存在前端逻辑依赖的关键元素 id（改 id 会静默让 JS 失效）
//   C. app.js 里调用的每个 /api/* 路径，后端都真的有对应路由
//      —— 这条直接对应上面那个真实缺陷：前端调了、后端崩了。
//
// 不做的：不跑真浏览器、不点按钮（那需要 WebView2/Playwright，超出"零依赖"边界）。
// 但 C 项能抓住绝大多数"前后端契约断裂"，代价只有几毫秒。
'use strict';
require('./_isolate.js');

const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const repo = path.join(__dirname, '..');
// 端口交给系统分配（port 0）：固定端口段在并发跑套件时会撞端口造成假红。
// serve 把实际端口打在 stdout 的 DSK_SERVE_URL 行，下面据此解析。
let PORT = 0;
const TOKEN = 'guitoken123';

function get(pathname) {
  return new Promise(function (resolve, reject) {
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method: 'GET',
      headers: { Authorization: 'Bearer ' + TOKEN },
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    r.on('error', reject);
    r.end();
  });
}

// 前端逻辑依赖的元素 id。取值来自 gui/web/app.js 里的 getElementById / querySelector('#…')。
// 少一个，对应的功能就会在运行时静默失效（不是报错，是"点了没反应"）。
const REQUIRED_IDS = [
  'app', 'sidebar', 'nav', 'content', 'view-home',
  'view-similar', 'tab-similar',
  'view-oddities', 'tab-oddities',
  'driveGrid', 'scanBtn', 'scanProgress', 'cancelScanBtn',
];

// app.js 里被调用的 API 路径必须在后端存在。这里列的是**必须存在**的，
// 与 lib/serve.js 的 ROUTES 表对应（新增端点时两边都要改）。
const REQUIRED_APIS = [
  '/api/health', '/api/drives', '/api/report', '/api/reports',
  '/api/audit', '/api/config', '/api/clean', '/api/organize', '/api/dedup',
  '/api/similar',
];

(async function () {
  const webDir = path.join(repo, 'gui', 'web');
  const proc = spawn(process.execPath, [
    path.join(repo, 'bin', 'disk-clean.js'),
    'serve', '--port', '0', '--token', TOKEN, '--web', webDir,
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  try {
    // 先拿到系统分配的端口（serve 启动后打印 DSK_SERVE_URL=...）
    await new Promise(function (resolve, reject) {
      let buf = '';
      const deadline = setTimeout(function () { reject(new Error('serve did not report its port')); }, 20000);
      proc.stdout.on('data', function (d) {
        buf += d.toString('utf8');
        const m = /DSK_SERVE_URL=http:\/\/127\.0\.0\.1:(\d+)/.exec(buf);
        if (m) { PORT = Number(m[1]); clearTimeout(deadline); resolve(); }
      });
      proc.on('exit', function (code) { clearTimeout(deadline); reject(new Error('serve exited before reporting port: ' + code)); });
    });
    // 等服务就绪
    await new Promise(function (resolve, reject) {
      const deadline = Date.now() + 20000;
      (function poll() {
        get('/api/health').then(function (r) {
          if (r.status === 200) resolve();
          else retry();
        }).catch(retry);
        function retry() {
          if (Date.now() > deadline) reject(new Error('serve not ready'));
          else setTimeout(poll, 300);
        }
      })();
    });

    // ---- A. 静态资源可加载 ----
    // 拆分后的每个模块都列进来：新增文件若漏了 script 标签，页面会静默缺功能。
    const assets = ['/', '/style.css', '/ui-kit.js',
      '/core.js', '/home-scan.js', '/home-report.js',
      '/view-organize.js', '/view-health.js', '/view-dedup.js', '/view-similar.js', '/view-oddities.js', '/view-quota.js',
      '/view-mft.js', '/view-schedule.js', '/view-config.js', '/view-audit.js', '/boot.js'];
    for (const a of assets) {
      const r = await get(a);
      assert(r.status === 200, '静态资源 ' + a + ' 应返回 200，实际 ' + r.status);
      assert(r.body.length > 0, '静态资源 ' + a + ' 不应为空');
    }

    // 关键：index.html 必须引用 core.js 与 boot.js，否则页面白屏但服务仍 200
    const index = await get('/');
    assert(/core\.js/.test(index.body), 'index.html 必须引用 core.js');
    assert(/boot\.js/.test(index.body), 'index.html 必须引用 boot.js');
    // 模块全集双向一致：gui/web/*.js 与 index.html 的 script 标签必须一一对应
    {
      const webJs = fs.readdirSync(webDir).filter(function (f) { return f.endsWith('.js'); }).sort();
      const scriptSrcs = Array.from(index.body.matchAll(/<script src="([^"]+)"/g)).map(function (m) { return m[1]; }).sort();
      assert(JSON.stringify(webJs) === JSON.stringify(scriptSrcs),
        'gui/web/*.js 与 index.html script 标签不一致：文件=' + JSON.stringify(webJs) + ' 引用=' + JSON.stringify(scriptSrcs));
    }

    // ---- B. 关键元素 id 存在 ----
    for (const id of REQUIRED_IDS) {
      assert(new RegExp('id="' + id + '"').test(index.body),
        'index.html 缺少关键元素 id="' + id + '" —— 前端 JS 会静默失效');
    }

    // ---- C. 前端调用的 API 后端都存在 ----
    // 用 404 + "未知 API" 判定：路由不存在时 handleApi 落到 `未知 API: <path>`。
    for (const api of REQUIRED_APIS) {
      const r = await get(api);
      const isUnknown = r.body.indexOf('未知 API') >= 0;
      assert(!isUnknown,
        'app.js 调用了 ' + api + '，但后端没有这个路由（会得到「未知 API」）');
      // 状态码可以是 200/400/403/404（业务语义），但不能是 500 —— 那是未捕获异常。
      assert(r.status < 500,
        'API ' + api + ' 返回 ' + r.status + '（服务端异常），响应：' + r.body.slice(0, 160));
    }

    // ---- D. 整理入口的端到端连通性 ----
    // 这正是 v0.7.0~v0.7.2 的缺陷点：GUI 整理调用 organize plan，后端崩了（BS is not defined）。
    //
    // 关键：必须喂一份**含散落候选**的报告，否则 plan() 会在构造计划前就 return，
    // 永远走不到出问题的那一行。第一版本测试就是空报告，注入回归 bug 后仍然 PASS ——
    // 一个抓不到目标缺陷的回归测试等于没有。这里显式把带候选的报告写进隔离的状态目录。
    const auditLib = require('../lib/audit.js');
    fs.mkdirSync(path.dirname(auditLib.reportFile()), { recursive: true });
    fs.writeFileSync(auditLib.reportFile(), JSON.stringify({
      summary: { excludes: [], roots: ['C:\\__gui_smoke_fake__'], totalFiles: 1, totalDirs: 1, totalBytes: 1024 },
      organizeCandidates: [
        { path: 'C:\\__gui_smoke_fake__\\loose-dir', bytes: 1024, cat: '其他' },
      ],
      suggestions: [],
    }), 'utf8');

    const org = await new Promise(function (resolve, reject) {
      const body = JSON.stringify({ cmd: 'plan' });
      const r = http.request({
        host: '127.0.0.1', port: PORT, path: '/api/organize', method: 'POST',
        headers: {
          Authorization: 'Bearer ' + TOKEN,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      }, function (res) {
        const chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () { resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }); });
      });
      r.on('error', reject);
      r.write(body);
      r.end();
    });
    assert(org.status < 500, '/api/organize plan 返回 ' + org.status + '，响应：' + org.body.slice(0, 200));
    let parsed = null;
    try { parsed = JSON.parse(org.body); } catch (e) { /* 下面断言会报 */ }
    assert(parsed && typeof parsed.ok === 'boolean',
      '/api/organize plan 响应缺少布尔 ok 字段：' + org.body.slice(0, 200));
    // 非空报告的强断言：计划必须真的生成出条目。
    // 后端在拼接 dst 时崩掉的话，这里拿到的是 400/500 或 items 为空 —— 两种都会失败。
    assert(parsed.ok === true,
      '/api/organize plan 应成功，实际 ok=' + parsed.ok + '，error=' + (parsed.error || ''));
    assert(Array.isArray(parsed.items) && parsed.items.length === 1,
      '非空报告应生成 1 条整理计划，实际 ' + (Array.isArray(parsed.items) ? parsed.items.length : parsed.items));
    assert(typeof parsed.items[0].dst === 'string' && parsed.items[0].dst.indexOf('整理区') >= 0,
      '计划项的 dst 形态异常：' + JSON.stringify(parsed.items[0]).slice(0, 200));

    // ---- E. 关键交互回归锁（v0.23：行为已被 gui-e2e 覆盖的静态文本锁已迁出；
    // 此处保留结构性/未在 e2e 覆盖的锁。已迁移到 test/gui-e2e.js 的行为断言：
    // 回收站 rbConfirm 勾选前后确认按钮禁用/启用与执行 payload、整理页 0 勾选不调用 apply、
    // 模态框 inert 开合与统一 closeModal 焦点恢复、Escape 关闭、危险模态框初始焦点在 Cancel、
    // 报告历史打开/加载/只读模式、去重内联 role=alert。）
    {
      const read = function (f) { return fs.readFileSync(path.join(webDir, f), 'utf8'); };
      const homeRepSrc = read('home-report.js');
      assert(/hardlink: true, groups: \[g\], dryRun: true/.test(homeRepSrc) && /hardlink: true, groups: \[g\], dryRun: false, planId: pv\.planId/.test(homeRepSrc),
        '主页逐组硬链接必须两段式：先预览（dryRun:true）拿 planId，再带 planId 执行且只合并该组（groups:[g]）');
      assert(/recycle\/restore', \{ keys: keys, dryRun: true \}/.test(homeRepSrc) && /recycle\/restore', \{ keys: keys, dryRun: false, planId: pv\.planId \}/.test(homeRepSrc),
        '回收站恢复必须两段式：先预览拿 planId，再带 planId 执行');
      const dedupViewSrc = read('view-dedup.js');
      assert(/hardlink: true, dryRun: true/.test(dedupViewSrc) && /hardlink: true, dryRun: false, planId: pv\.planId/.test(dedupViewSrc),
        '去重页硬链接必须两段式：先预览拿 planId，再带 planId 执行');
      assert(/aria-modal="true"/.test(index.body) && /role="dialog"/.test(index.body),
        '模态框容器必须有 dialog 语义（role=dialog + aria-modal=true）');
      assert(/driveSel/.test(read('view-quota.js')), '配额页应提供盘符选择并显示当前卷');
      // 增量缓存（版本 L）：MFT/配额页的「忽略缓存」勾选必须真的进入请求体，
      // 否则用户勾了却被静默忽略（比没有这个开关更糟）。
      assert(/id = 'mftRefresh'/.test(read('view-mft.js')) && /refresh: !!refreshBox\.checked/.test(read('view-mft.js')),
        'MFT 页必须有「忽略缓存」勾选并作为 refresh 传给 /api/mftscan');
      assert(/id = 'quotaRefresh'/.test(read('view-quota.js')) && /refresh: !!refreshBox\.checked/.test(read('view-quota.js')),
        '配额页必须有「忽略缓存」勾选并作为 refresh 传给 /api/quota');
      assert(/confirmModal\(t\('sched\.deleteTitle'\)/.test(read('view-schedule.js')), '删除定时任务需二次确认');
      assert(/step\.replace|\/rep\.delN\/\.replace/.test(read('home-report.js')) === false && /rep\.removeCopies/.test(read('home-report.js')),
        '重复文件表头不得再把 {n} 替换成空串');
      assert(/setAttribute\('role', 'checkbox'\)/.test(read('home-scan.js')) && /aria-live/.test(read('core.js')),
        '盘符卡片应可键盘操作，toast 应带 live region');
      // i18n 基础设施与可访问性/错误态回归锁（2026-12-22）
      assert(/data-i18n-title="lang\.switch"/.test(index.body) && /data-i18n-aria-label="lang\.switch"/.test(index.body),
        '语言按钮 title/aria-label 必须接入 data-i18n-*');
      assert(/role="tabpanel"/.test(index.body) && /aria-controls="rtab-clean"/.test(index.body) && /aria-labelledby="rtabBtn-clean"/.test(index.body),
        '报告 Tab 必须有 tabpanel/aria-controls/aria-labelledby 关联');
      assert(/ArrowLeft/.test(read('home-scan.js')) && /ArrowRight/.test(read('home-scan.js')),
        '报告 Tab 必须支持左右方向键切换');
      assert(/aria-current/.test(read('core.js')), '导航当前项必须设置 aria-current');
      for (const f of ['view-audit.js', 'view-config.js', 'view-schedule.js', 'view-organize.js', 'view-quota.js']) {
        assert(/setAttribute\('role', 'alert'\)/.test(read(f)), f + ' 的错误态必须使用 role=alert 内联提示');
      }
      assert(/setAttribute\('aria-label'/.test(read('view-organize.js')) && /setAttribute\('aria-label'/.test(read('view-schedule.js')) && /setAttribute\('aria-label'/.test(read('view-config.js')),
        '表单控件/计划勾选框必须带可访问名称');
      for (const f of ['view-config.js', 'view-schedule.js', 'view-organize.js', 'view-dedup.js']) {
        assert(/\.disabled = true/.test(read(f)), f + ' 的异步操作必须有 pending 禁用保护');
      }
      assert(/setAttribute\('role', 'alert'\)/.test(read('home-report.js')), 'home-report 内联错误/读取失败也应有 role=alert');
      assert(/id="liveStatus"/.test(index.body) && /id="scanPhaseStatus"/.test(index.body),
        '页面应有持久 live region 与独立扫描阶段状态');
      assert(/scanProgressText[\s\S]{0,160}aria-live="off"|aria-live="off"[\s\S]{0,160}scanProgressText/.test(index.body),
        '扫描进度文本不应每 900ms 刷屏读屏（aria-live=off）');
      assert(/data-i18n-aria-label="nav\.label"/.test(index.body) && /data-i18n-aria-label="rep\.tabsLabel"/.test(index.body),
        '导航与报告 Tab 应有可访问名称');
      assert(/dpiAwareness/.test(fs.readFileSync(path.join(repo, 'gui', 'shell', 'app.manifest'), 'utf8')),
        'app.manifest 应声明 PerMonitorV2 高 DPI 感知');
      assert(/:focus-visible/.test(fs.readFileSync(path.join(webDir, 'style.css'), 'utf8')) && /\.sr-only/.test(fs.readFileSync(path.join(webDir, 'style.css'), 'utf8')),
        '样式应包含通用 focus-visible 与 sr-only');
    }

    console.log('PASS gui-smoke.js（' + assets.length + ' 个资源可加载，' +
      REQUIRED_IDS.length + ' 个关键元素存在，' + REQUIRED_APIS.length + ' 个 API 路由连通，organize 入口无 5xx）');
  } finally {
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
})().catch(function (e) {
  console.error('FAIL gui-smoke.js — ' + (e && e.message ? e.message : e));
  process.exit(1);
});
