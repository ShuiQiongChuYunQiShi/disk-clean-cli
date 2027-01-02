// scripts/capture-demo.js - 生成 README 演示图（真实 GUI 渲染，数据为演示用合成报告）
//
// 做法：把 HOME/LOCALAPPDATA/APPDATA 指到临时目录（绝不触碰真实 ~/.disk-clean），
// 写一份合成报告，进程内启动 serve，用 headless Edge/Chrome 打开页面并截图到 docs/images/。
// 截图里显示的盘符是 stub 的演示数据，不是本机真实磁盘。
//
// 运行：node scripts/capture-demo.js
// 需要：本机有 Edge 或 Chrome（test/_cdp.js 会查找），无需其它依赖。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUTPUT = path.join(ROOT, 'docs', 'images');

// ---- 隔离 HOME（必须在 require lib/* 之前）----
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-demo-home-'));
process.env.DSK_TEST_HOME = home;
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
process.env.APPDATA = path.join(home, 'AppData', 'Roaming');
fs.mkdirSync(process.env.LOCALAPPDATA, { recursive: true });
fs.mkdirSync(process.env.APPDATA, { recursive: true });

const audit = require('../lib/audit.js');
const serve = require('../lib/serve.js');
const cdp = require('../test/_cdp.js');

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { /* ignore */ } }

function demoReport() {
  return {
    generatedAt: new Date().toISOString(),
    elapsedMs: 8432,
    summary: { roots: ['C:\\Users\\demo'], totalFiles: 48213, totalDirs: 3120, totalBytes: 137438953472, emptyDirs: 96 },
    category: [
      { label: '视频', bytes: 52e9, count: 1280 },
      { label: '图片', bytes: 31e9, count: 9120 },
      { label: '文档', bytes: 21e9, count: 14300 },
      { label: '应用数据', bytes: 18e9, count: 6800 },
      { label: '压缩包', bytes: 9e9, count: 420 },
      { label: '其他', bytes: 6.4e9, count: 16293 },
    ],
    timeBuckets: { modified: { '2022': 8e9, '2023': 17e9, '2024': 29e9, '2025': 41e9, '2026': 42.4e9 } },
    ageBuckets: [
      { bucket: '<30d', bytes: 41e9, files: 18200 },
      { bucket: '30-90d', bytes: 12e9, files: 3100 },
      { bucket: '90-365d', bytes: 28e9, files: 9200 },
      { bucket: '365-730d', bytes: 33e9, files: 10400 },
      { bucket: '>730d', bytes: 23.4e9, files: 7313 },
    ],
    suggestions: [
      { type: 'junk-temp', title: '清理临时/缓存文件', risk: 'low', estBytes: 3.2e9, paths: ['C:\\Users\\demo\\AppData\\Local\\Temp'] },
      { type: 'duplicates', title: '删除重复文件', risk: 'medium', estBytes: 5.1e9, groups: [{ size: 512e6, keep: 'C:\\Users\\demo\\Videos\\a.mp4', removable: ['C:\\Users\\demo\\Downloads\\a.mp4'], scope: 'user' }] },
      { type: 'stale-large', title: '清理长期未使用的大文件', risk: 'medium', estBytes: 12.4e9, items: [{ path: 'C:\\Users\\demo\\Downloads\\old.iso', bytes: 12.4e9 }] },
      { type: 'unused-programs', title: '久未使用的程序（只读）', risk: 'unknown', estBytes: null, items: [
        { name: 'Old Tool', version: '1.0', installDate: '2023-05-10', sizeBytes: 420e6, lastRun: '2024-11-02', lastRunDays: 421, evidence: 'prefetch', confidence: 'high' },
      ], note: '只读提示，不自动卸载。' },
      { type: 'manual-cleanup', title: '手动处理清单（只读）', risk: 'unknown', estBytes: 18.6e9, items: [
        { label: 'Ollama 模型', kind: 'ai-model', hint: '模型文件：用 ollama rm <模型> 管理，不自动清理', bytes: 14.2e9, paths: ['C:\\Users\\demo\\.ollama\\models'], pathCount: 1 },
        { label: 'WSL/Docker 虚拟磁盘', kind: 'vhd', hint: '不要删除；关闭后压缩', bytes: 4.4e9, paths: ['C:\\Users\\demo\\AppData\\Local\\Docker\\wsl\\data\\ext4.vhdx'], pathCount: 1 },
      ], note: '只读提示，不会自动清理。' },
      { type: 'organize-folders', title: '整理散落目录', risk: 'low', estBytes: 2.1e9, items: [{ path: 'C:\\Users\\demo\\proj-a', bytes: 2.1e9, kind: 'dir' }] },
      { type: 'recycle-bin', title: '清空回收站', risk: 'high-irreversible', estBytes: 1.4e9 },
    ],
    organizeCandidates: [{ path: 'C:\\Users\\demo\\proj-a', bytes: 2.1e9, cat: '其他' }],
    junk: [{ label: '临时文件', bytes: 3.2e9 }],
  };
}

const DEMO_DRIVES = [
  { drive: 'C:', totalBytes: 512e9, usedBytes: 401e9, freeBytes: 111e9, availBytes: 111e9, total: 512e9, used: 401e9, free: 111e9, avail: 111e9, usedPercent: 78.3, totalText: '477 GB', usedText: '373 GB', freeText: '103 GB', availText: '103 GB' },
  { drive: 'D:', totalBytes: 1024e9, usedBytes: 611e9, freeBytes: 413e9, availBytes: 413e9, total: 1024e9, used: 611e9, free: 413e9, avail: 413e9, usedPercent: 59.7, totalText: '953 GB', usedText: '569 GB', freeText: '385 GB', availText: '385 GB' },
];

async function main() {
  fs.mkdirSync(OUTPUT, { recursive: true });
  audit.writeJson(audit.reportFile(), demoReport());

  const token = 'demo' + Date.now().toString(36);
  const server = serve.start({ port: 0, token: token, web: path.join(ROOT, 'gui', 'web'), handleSignals: false });
  await new Promise(function (resolve, reject) {
    if (server.listening) return resolve();
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  let page = null;
  const out = [];
  try {
    page = await cdp.launchPage({ token: token, baseUrl: baseUrl, interceptApi: true });
    page.stubHandler = async function (req) {
      const u = new URL(req.url);
      if (u.pathname === '/api/drives') return { status: 200, body: { ok: true, drives: DEMO_DRIVES } };
      return null; // 其余走真实 serve（报告、配置等都在隔离 HOME 里）
    };
    await page.setViewport(1280, 800, 1, false);
    await page.navigate(baseUrl + '/',
      '!document.getElementById("homeReport").classList.contains("hidden")');
    out.push(await page.screenshot(path.join(OUTPUT, 'home.png')));

    await page.click('#rtabBtn-clean');
    await page.waitFor('!document.getElementById("rtab-clean").classList.contains("hidden")', 5000, 'clean tab');
    out.push(await page.screenshot(path.join(OUTPUT, 'clean.png')));

    await page.evaluate('document.querySelector(\'.nav-item[data-view="config"]\').click()');
    await page.waitFor('document.getElementById("view-config").classList.contains("active") && !!document.querySelector("#tab-config pre")', 8000, 'config view');
    out.push(await page.screenshot(path.join(OUTPUT, 'config.png')));
  } finally {
    if (page) await page.close();
    await new Promise(function (resolve) { server.close(function () { resolve(); }); });
    rmrf(home);
  }
  console.log('demo screenshots written:');
  for (const f of out) console.log('  ' + path.relative(ROOT, f));
}

main().catch(function (e) {
  console.error(e && e.stack ? e.stack : e);
  rmrf(home);
  process.exitCode = 1;
});
