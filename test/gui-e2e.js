// test/gui-e2e.js — 真实浏览器 GUI 端到端（零依赖 CDP + 本机 Edge/Chrome headless）
//
// 覆盖：静态/API 走后端真实 serve（隔离 HOME），仅对真实盘符/扫描/清理/历史等 OS 或
// 破坏性接口用 CDP Fetch stub，保证不触碰真实磁盘与回收站。
// 流程：启动加载报告 → 语言切换/刷新 → 盘符键盘+扫描确认 → 清理确认与回收站不可逆
//       门禁 → 整理 0 勾选不执行 → 去重结果/错误内联 → 相似图片空/错误态 → 报告历史与
//       焦点恢复 → 高 DPI 视口/AX 语义 → 全程无 console/page 错误。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const cdpLib = require('./_cdp.js');
const serve = require('../lib/serve.js');
const audit = require('../lib/audit.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { /* ignore */ } }

async function main() {
  const webDir = path.join(__dirname, '..', 'gui', 'web');
  const token = 'e2etoken' + Date.now().toString(36);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-gui-e2e-root-'));
  let page = null;
  const server = serve.start({ port: 0, token: token, web: webDir, handleSignals: false });
  await new Promise(function (resolve, reject) {
    if (server.listening) return resolve();
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  try {
    // ---- 隔离状态报告 fixture（所有根指向临时目录，不指向真实盘）----
    const fixtureRoot = root;
    const junkPath = path.join(fixtureRoot, 'cache');
    const stalePath = path.join(fixtureRoot, 'old.bin');
    const dupKeep = path.join(fixtureRoot, 'keep.txt');
    const dupDel = path.join(fixtureRoot, 'dup.txt');
    const loosePath = path.join(fixtureRoot, 'loose');
    fs.mkdirSync(junkPath, { recursive: true });
    fs.writeFileSync(stalePath, 'x');
    fs.writeFileSync(dupKeep, 'x');
    fs.writeFileSync(dupDel, 'x');
    fs.mkdirSync(loosePath, { recursive: true });
    fs.writeFileSync(path.join(fixtureRoot, 'empty-e2e.txt'), '');
    const report = {
      generatedAt: new Date().toISOString(),
      elapsedMs: 1234,
      quick: true,
      quickScope: { inputRoot: 'D:\\', rootsFound: 3, profiles: 1, rootsFiltered: 1, browserProfilesTruncated: 1, truncated: true },
      summary: { excludes: [], roots: [fixtureRoot], totalFiles: 42, totalDirs: 7, totalBytes: 123456789, emptyDirs: 2 },
      category: [{ label: '文档', bytes: 50000000 }, { label: '其他', bytes: 73456789 }],
      timeBuckets: { modified: { '2024': 123456, '2025': 234567 } },
      ageBuckets: [{ bucket: '<30d', bytes: 1000, files: 1 }, { bucket: '>730d', bytes: 5000, files: 2 }],
      suggestions: [
        { type: 'junk-temp', risk: 'low', estBytes: 1000, items: [{ bytes: 1000 }], paths: [junkPath] },
        { type: 'stale-large', estBytes: 500, items: [{ path: stalePath, bytes: 500 }] },
        { type: 'empty-dirs', estBytes: 0 },
        { type: 'recycle-bin', estBytes: 4096 },
        { type: 'duplicates', estBytes: 2048, groups: [{ size: 1024, keep: dupKeep, removable: [dupDel], scope: 'user' }] },
        { type: 'unused-programs', title: '久未使用的程序（只读）', risk: 'unknown', estBytes: null, items: [
          { name: 'OldApp', version: '1.0', installDate: '2020-01-01', sizeBytes: 123456, lastRun: '2020-06-01', lastRunDays: 2000, evidence: 'userassist', confidence: 'high' },
        ], note: '只读提示，不自动卸载；使用情况未知（仅提示，不代表低风险）。' },
        { type: 'manual-cleanup', title: '手动处理清单（只读）', risk: 'unknown', estBytes: 2900, items: [
          { label: 'Ollama 模型', kind: 'ai-model', hint: '模型文件：用 ollama rm <模型> 管理，不自动清理', bytes: 2000, paths: ['C:\\Users\\Demo\\.ollama\\models'], pathCount: 1 },
          { label: 'WSL/Docker 虚拟磁盘', kind: 'vhd', hint: '不要删除；压缩', bytes: 900, paths: ['C:\\Users\\Demo\\AppData\\Local\\Docker\\wsl\\data\\ext4.vhdx'], pathCount: 1 }
        ], note: '只读提示，不会自动清理。' }
      ],
      emptyDirSample: [path.join(fixtureRoot, 'empty')],
      organizeCandidates: [{ path: loosePath, bytes: 2048, cat: '其他' }],
      junk: [{ label: '回收站', bytes: 4096 }]
    };
    audit.writeJson(audit.reportFile(), report);

    page = await cdpLib.launchPage({ token: token, baseUrl: baseUrl, interceptApi: true });
    const state = {
      scanBodies: [],
      cleanBodies: [],
      organizeBodies: [],
      dedupBodies: [],
      recycleRestoreBodies: [],
      similarBodies: [],
      scanStatusCalls: 0,
      dedupError: false,
      similarError: false,
      continueMode: false,
      bulkPreviewFailEmpty: false,
      partialClean: false,
      historyReport: {
        generatedAt: new Date(Date.now() - 86400000).toISOString(),
        elapsedMs: 50,
        summary: { excludes: [], roots: ['C:\\历史归档'], totalFiles: 7, totalDirs: 3, totalBytes: 7000, emptyDirs: 0 },
        category: [{ label: '归档', bytes: 7000 }],
        // 带一个可清理候选，这样“历史模式下按钮被禁用”的断言才有意义
        // （没有候选时按钮本来就禁用，断言会恒真）。
        suggestions: [{ type: 'junk-temp', title: '临时文件', estBytes: 1000, paths: ['C:\\历史归档\\tmp'] }]
      }
    };
    page.stubHandler = async function (req) {
      const u = new URL(req.url);
      const p = u.pathname;
      const m = req.method;
      if (p === '/api/drives' && m === 'GET') {
        return { status: 200, body: { ok: true, drives: [
          { drive: 'D:', used: 60 * 1024 ** 3, total: 100 * 1024 ** 3, avail: 40 * 1024 ** 3, usedPercent: 60 },
          { drive: 'C:', used: 80 * 1024 ** 3, total: 200 * 1024 ** 3, avail: 120 * 1024 ** 3, usedPercent: 40 }
        ] } };
      }
      if (p === '/api/scan' && m === 'POST') {
        state.scanBodies.push(JSON.parse(req.postData || '{}'));
        return { status: 200, body: { ok: true, jobId: 'job-e2e-1', roots: ['D:'] } };
      }
      if (p === '/api/scan/status' && m === 'GET') {
        state.scanStatusCalls++;
        if (state.scanStatusCalls === 1) {
          return { status: 200, body: { ok: true, done: false, progress: { phase: 'walk', files: 10, dirs: 2, bytes: 1000, totalBytes: 2000, currentPath: 'D:\\data' }, startedAt: new Date().toISOString() } };
        }
        return { status: 200, body: { ok: true, done: true, cancelled: false, error: null, report: report, provenance: { generatedLocal: '2026-12-22 10:00', ageText: 'now', stale: false, generatedAt: report.generatedAt }, execSummary: [{ type: 'junk-temp', title: '清理临时与缓存文件', risk: 'low', estBytes: 1000, action: 'clean' }, { type: 'duplicates', title: '删除重复文件', risk: 'medium', estBytes: 2048, action: 'clean' }], progress: { phase: 'walk', files: 42 }, startedAt: new Date().toISOString() } };
      }
      if (p === '/api/clean' && m === 'POST') {
        const b = JSON.parse(req.postData || '{}');
        // v0.19 分批续跑 stub：truncated 预览 → 执行后显示剩余与「继续清理」→ 带 cursor 预览下一批
        if (state.continueMode && b.type === 'junk-temp') {
          state.cleanBodies.push(b);
          if (b.dryRun !== false) {
            if (!b.cursor) {
              return { status: 200, body: { ok: true, dryRun: true, planId: 'pv-cont-1', note: '（dry-run 预览）将清理 1 个路径', estBytes: 1024, paths: [junkPath], pathCount: 1, totalCount: 2, remaining: 1, truncated: true, nextCursor: 'k1:YzpcZGF0YVx0ZW1wXGEudG1w', estPartial: true, result: { note: '预览' } } };
            }
            return { status: 200, body: { ok: true, dryRun: true, planId: 'pv-cont-2', note: '（dry-run 预览）将清理 1 个路径', estBytes: 512, paths: [junkPath], pathCount: 1, totalCount: 1, remaining: 0, truncated: false, estPartial: false, result: { note: '预览' } } };
          }
          return { status: 200, body: { ok: true, dryRun: false, note: '已移入回收站 1/1 项', partial: false, executed: 1, total: 1, result: { partial: false } } };
        }
        // B4 整改：一键全清预览失败场景——empty-dirs 预览返回错误，GUI 必须停止批量执行
        if (state.bulkPreviewFailEmpty && b.type === 'empty-dirs' && b.dryRun !== false) {
          state.cleanBodies.push(b);
          return { status: 400, body: { ok: false, error: '模拟预览失败（empty-dirs）' } };
        }
        // C 整改：部分成功（HTTP 409）必须把待核对象与空间未知透出到界面提示
        if (state.partialClean && b.type === 'junk-temp' && b.dryRun === false) {
          state.cleanBodies.push(b);
          return { status: 409, body: {
            ok: false, partial: true, error: '部分完成：请求 2，确认移走 1，待核 1',
            failedPaths: ['C:\\data\\locked.tmp'], retryPaths: ['C:\\data\\locked.tmp'],
            space: { status: 'unknown' }, freedBytesPartial: true,
            logicalRemovedBytes: 4, recycledConfirmedBytes: 4,
            result: { partial: true, failedPaths: ['C:\\data\\locked.tmp'] },
          } };
        }
        // P2-9：junk-temp 的 dry-run 预览走**真实** /api/clean（读隔离报告、白名单校验、
        // 子进程执行器、返回真实路径清单）；只有执行（dryRun:false，避免真实删除）与
        // 回收站（读取本机真实回收站规模）继续用 stub。
        if (b.dryRun !== false && b.type !== 'recycle-bin') return null;
        state.cleanBodies.push(b);
        if (b.dryRun !== false) {
          return { status: 200, body: { ok: true, dryRun: true, planId: 'pv-rb-1', note: '将永久清空回收站全部 3 项（约 4 KB）', estBytes: 4096, itemCount: 3, irreversible: true, result: { note: '预览' } } };
        }
        return { status: 200, body: { ok: true, dryRun: false, note: '清理完成', partial: false, executed: 1, total: 1, result: { partial: false } } };
      }
      if (p === '/api/organize' && m === 'POST') {
        const b = JSON.parse(req.postData || '{}');
        state.organizeBodies.push(b);
        if (b.cmd === 'plan') {
          return { status: 200, body: { ok: true, items: [{ src: loosePath, dst: 'C:\\整理区\\其他\\loose', bytes: 2048, cat: '其他', kind: 'dir' }], note: '整理计划 1 项' } };
        }
        if (b.cmd === 'rollback' && b.dryRun !== false) {
          return { status: 200, body: { ok: true, dryRun: true, planId: 'pv-org-rb-1', note: '（dry-run 预览）将回滚 1 项', failed: [], partial: false } };
        }
        if (b.cmd === 'apply' && b.dryRun !== false) {
          return { status: 200, body: { ok: true, dryRun: true, planId: 'pv-org-1', note: '预览整理', failed: [], partial: false } };
        }
        return { status: 200, body: { ok: true, dryRun: false, note: '整理完成', failed: [], partial: false, planId: b.planId } };
      }
      if (p === '/api/dedup' && m === 'POST') {
        const b = JSON.parse(req.postData || '{}');
        state.dedupBodies.push(b);
        if (b.rollback) {
          if (b.dryRun !== false) {
            return { status: 200, body: { ok: true, dryRun: true, wouldRestore: 1, planId: 'pv-drb-1', note: '（dry-run 预览）将还原 1 个硬链接项' } };
          }
          return { status: 200, body: { ok: true, restored: 1, failed: 0, failedList: [], planId: b.planId } };
        }
        if (b.hardlink) {
          if (b.dryRun !== false) return { status: 200, body: { ok: true, dryRun: true, hardlinked: 1, failed: 0, refused: 0, totalSaveBytes: 1024, planId: 'pv-dhl-1' } };
          if (b.planId !== 'pv-dhl-1') return { status: 400, body: { ok: false, error: '无效的 planId：请重新预览' } };
          return { status: 200, body: { ok: true, dryRun: false, hardlinked: 1, failed: 0, refused: 0, totalSaveBytes: 1024 } };
        }
        if (state.dedupError) return { status: 400, body: { ok: false, error: '去重扫描模拟失败' } };
        return { status: 200, body: { ok: true, groups: [{ size: 1024, files: [{ path: dupKeep, size: 1024 }, { path: dupDel, size: 1024 }] }], scannedFiles: 2, totalDupBytes: 1024, totalSaveBytes: 1024, elapsedMs: 5 } };
      }
      if (p === '/api/similar' && m === 'POST') {
        const b = JSON.parse(req.postData || '{}');
        state.similarBodies.push(b);
        if (state.similarError) return { status: 400, body: { ok: false, error: '相似图片模拟失败' } };
        return { status: 200, body: { ok: true, roots: [fixtureRoot], scanned: 0, groupCount: 0, redundantFiles: 0, groups: [], groupsTruncated: false, skipped: { notImage: 1 }, truncated: false, threshold: 5, elapsedMs: 3, note: '只读检查，不删除任何文件。' } };
      }
      if (p === '/api/recycle/list' && m === 'GET') {
        return { status: 200, body: { ok: true, items: [{ key: 'k-e2e-1', originalPath: 'D:\\restore-me.txt', size: 123, deletedAt: '2027-01-02T00:00:00Z' }], total: 1, matched: 1 } };
      }
      if (p === '/api/recycle/restore' && m === 'POST') {
        const b = JSON.parse(req.postData || '{}');
        state.recycleRestoreBodies.push(b);
        if (b.dryRun !== false) return { status: 200, body: { ok: true, dryRun: true, wouldRestore: (b.keys || []).length, note: 'dry-run preview', planId: 'pv-rr-1' } };
        if (b.planId !== 'pv-rr-1') return { status: 400, body: { ok: false, error: '无效的 planId：请重新预览' } };
        return { status: 200, body: { ok: true, restored: 1, results: [{ key: 'k-e2e-1', ok: true }] } };
      }
      if (p === '/api/schedule' && m === 'POST') {
        const b = JSON.parse(req.postData || '{}');
        if (b.action === 'list') return { status: 200, body: { ok: true, items: [] } };
        return { status: 200, body: { ok: true } };
      }
      if (p === '/api/reports' && m === 'GET') {
        const file = u.searchParams.get('file');
        if (file) {
          return { status: 200, body: { ok: true, name: file, report: state.historyReport, provenance: { generatedLocal: '2026-12-20 12:00', ageText: '1d', stale: false, generatedAt: state.historyReport.generatedAt }, execSummary: [{ type: 'junk-temp', title: '历史临时文件', risk: 'low', estBytes: 1000, action: 'clean' }] } };
        }
        return { status: 200, body: { ok: true, items: [{ name: '20261220-120000-hist.json.gz', generatedLocal: '2026-12-20 12:00', bytes: 1234 }], dir: 'reports' } };
      }
      return null; // 其它 API（/api/report 等）继续走真实 serve
    };

    // ---- 1. 启动加载真实报告（/api/report 走真实隔离状态）----
    await page.navigate(baseUrl + '/', '!document.getElementById("homeReport").classList.contains("hidden") && document.getElementById("statFiles").textContent === "42"');
    assert(await page.text('#statFiles') === '42', '启动应加载真实 /api/report 并显示 statFiles=42');
    assert(await page.count('#categoryChart .chart-row') === 2, '类别分布应渲染 2 行');
    assert(await page.exists('#reportHistoryBtn'), '主页应有历史报告按钮');
    // P1-2：启动加载 /api/report 的 execSummary 必须渲染为摘要卡片（含风险列）
    assert(await page.exists('#execSummaryCard'), '启动加载报告后应显示可执行摘要卡片（P1-2）');
    assert((await page.evaluate('(function(){var t=document.querySelector("#execSummaryCard table tr");return t?t.textContent:"";})()')).indexOf('风险') >= 0,
      '可执行摘要表头应含风险列');
    {
      // v0.39.0：表头必须是「估算大小」而不是「可释放」（organize/recycle/review 混在摘要里，不能统称可释放）
      const execHeadZh = await page.evaluate('(function(){var t=document.querySelector("#execSummaryCard table tr");return t?t.textContent:"";})()');
      assert(execHeadZh.indexOf('估算大小') >= 0 && execHeadZh.indexOf('可释放') < 0,
        '可执行摘要表头应为「估算大小」而非「可释放」：' + execHeadZh);
      assert((await page.text('#execSummaryCard')).indexOf('不是实际可释放量') >= 0,
        '可执行摘要应加注「估算大小不是实际可释放量」');
    }
    assert(await page.count('#execSummaryCard table tr') >= 2, '可执行摘要应渲染建议行');
    // R5（v0.27.0）：风险列走 i18n（zh 显示中文标签；切英文后显示英文）
    {
      const riskZh = await page.evaluate('Array.prototype.map.call(document.querySelectorAll("#execSummaryCard table tr"), function(tr){return tr.children[2] ? tr.children[2].textContent : "";}).slice(1)');
      assert(riskZh.length >= 2 && riskZh.every(function (x) { return ['低', '中', '高（不可逆）', '未知', '—'].indexOf(x) >= 0; }),
        'R5 风险列应本地化为中文标签：' + JSON.stringify(riskZh));
      assert(riskZh.indexOf('低') >= 0, 'R5 中文风险列应包含「低」：' + JSON.stringify(riskZh));
      assert(riskZh.indexOf('未知') >= 0, 'M5 只读建议（unused-programs）风险列应显示「未知」而非「低」：' + JSON.stringify(riskZh));
    }
    // v0.18：unused-programs 只读卡片 + ageBuckets 图
    assert(await page.exists('#unusedProgramsCard') && (await page.text('#unusedProgramsCard')).indexOf('OldApp') >= 0,
      '概览应显示 unused-programs 只读卡片（v0.18）');
    assert(!(await page.exists('#unusedProgramsCard button')), 'unused-programs 卡片不得提供清理按钮（只读）');
    // v0.20：manual-cleanup 只读卡片（AI 模型/vhdx/ProgramData；无清理按钮）
    assert(await page.exists('#manualCleanupCard') && (await page.text('#manualCleanupCard')).indexOf('Ollama 模型') >= 0,
      '概览应显示 manual-cleanup 只读清单卡片（v0.20）');
    assert(!(await page.exists('#manualCleanupCard button')), 'manual-cleanup 卡片不得提供清理按钮（只读）');
    assert(await page.exists('#ageBucketCard') && await page.count('#ageBucketCard .chart-row') === 2,
      '概览应渲染 ageBuckets 5 桶图（v0.18）');
    assert(await page.exists('#liveStatus'), '应存在持久 live region');
    assert(page.errors.length === 0 && page.consoleErrors.length === 0, '启动加载不应有 console/page 错误：' + JSON.stringify({ e: page.errors, c: page.consoleErrors }));

    // ---- 1b. R4：首次引导 + 首页任务入口卡片 ----
    {
      assert(await page.evaluate('!document.getElementById("onboardingCard").classList.contains("hidden")'), '首次启动应显示三步安全上手引导');
      const onbText = await page.text('#onboardingCard');
      assert(onbText.indexOf('选择磁盘') >= 0 && onbText.indexOf('预览') >= 0 && onbText.indexOf('回滚') >= 0,
        '引导应说明扫描只读、默认预览与可回滚：' + onbText.slice(0, 160));
      assert(await page.count('#onboardingCard .onboard-steps li') === 3, '首次引导应有 3 个步骤');
      await page.click('#onboardDismiss');
      await page.waitFor('document.getElementById("onboardingCard").classList.contains("hidden")', 3000, 'onboarding dismiss');
      assert(await page.evaluate('localStorage.getItem("dc_onboarded")') === '1', '关闭引导应写入 localStorage');
      assert(await page.evaluate('document.activeElement && document.activeElement.id') === 'scanBtn', '关闭引导后焦点应到扫描按钮');
      assert(await page.count('#homeTasks .task-card') === 3, '首页应有 3 个任务入口卡片');
      await page.click('#homeTasks .task-card[data-task="home.taskDupes"]');
      await page.waitFor('document.getElementById("view-dedup").classList.contains("active")', 3000, 'task card opens dedup');
      await page.evaluate('document.querySelector(\'.nav-item[data-view="home"]\').click()');
      await page.waitFor('document.getElementById("view-home").classList.contains("active")', 3000, 'back home from dedup');
      await page.click('#homeTasks .task-card[data-task="home.taskOrganize"]');
      await page.waitFor('document.getElementById("view-organize").classList.contains("active")', 3000, 'task card opens organize');
      await page.evaluate('document.querySelector(\'.nav-item[data-view="home"]\').click()');
      await page.waitFor('document.getElementById("view-home").classList.contains("active")', 3000, 'back home from organize');
      await page.click('#homeTasks .task-card[data-task="home.taskScan"]');
      await page.waitFor('document.activeElement && document.activeElement.id === "scanBtn"', 3000, 'task card focuses scan button');
    }

    // ---- 2. 语言切换 + 重绘 + 刷新后保持 ----
    await page.click('#langBtn');
    await page.waitFor('document.documentElement.lang === "en" && document.querySelector("h1").textContent === "Disk Cleanup & Analysis"', 5000, 'switch to en');
    await page.waitFor('document.getElementById("scanRange").textContent.indexOf("Scan roots") >= 0', 5000, 'report re-rendered in en');
    {
      const riskEn = await page.evaluate('Array.prototype.map.call(document.querySelectorAll("#execSummaryCard table tr"), function(tr){return tr.children[2] ? tr.children[2].textContent : "";}).slice(1)');
      assert(riskEn.every(function (x) { return ['low', 'medium', 'high (irreversible)', 'unknown', '—'].indexOf(x) >= 0; }) && riskEn.indexOf('low') >= 0,
        'R5 英文风险列应为英文标签：' + JSON.stringify(riskEn));
      assert(riskEn.indexOf('unknown') >= 0, 'M5 英文风险列应包含 unknown：' + JSON.stringify(riskEn));
      const execHeadEn = await page.evaluate('(function(){var t=document.querySelector("#execSummaryCard table tr");return t?t.textContent:"";})()');
      assert(execHeadEn.indexOf('Est. size') >= 0 && execHeadEn.indexOf('Reclaimable') < 0,
        '英文可执行摘要表头应为 Est. size 而非 Reclaimable：' + execHeadEn);
      assert((await page.text('#execSummaryCard')).indexOf('not actual freed space') >= 0,
        '英文可执行摘要应加注估算大小不是实际可释放量');
    }
    assert(await page.text('#rtabBtn-clean') === 'Clean Center', '语言切换后报告 Tab 应为英文');
    assert(await page.attr('#langBtn', 'aria-label') === 'Switch language', '语言按钮 aria-label 应切换');
    assert(await page.evaluate('localStorage.getItem("dc_lang")') === 'en', '语言选择应写入 localStorage');
    // 运行时 i18n 抽样（P2-9）：不仅静态 key 对齐，浏览器里 DC.t 确实按语言返回字典值
    assert(await page.evaluate('window.DC.t("nav.home") === "Home" && window.DC.t("od.emptyFiles") === "Empty files" && window.DC.t("common.retry") === "Retry"'),
      '运行时英文 i18n 抽样失败（DC.t 未返回英文）');
    await page.reload('!document.getElementById("homeReport").classList.contains("hidden") && document.getElementById("statFiles").textContent === "42"');
    assert(await page.evaluate('document.documentElement.lang') === 'en', '刷新后应保持英文');
    assert((await page.text('h1')).indexOf('Disk Cleanup') >= 0, '刷新后标题仍为英文');
    assert(await page.evaluate('document.getElementById("onboardingCard").classList.contains("hidden")'), '刷新后已关闭的引导不应再次出现');
    assert(await page.evaluate('document.querySelector(\'#homeTasks .task-card[data-task="home.taskScan"] .task-card-title\').textContent') === 'Disk filling up: scan & clean',
      '首页任务卡片应随语言切换更新为英文');
    await page.click('#langBtn');
    await page.waitFor('document.documentElement.lang === "zh" && document.querySelector("h1").textContent === "磁盘清理与分析"', 5000, 'switch back to zh');
    await page.waitFor('document.getElementById("scanRange").textContent.indexOf("扫描范围") >= 0', 5000, 'report re-rendered in zh');
    assert(await page.evaluate('window.DC.t("nav.home") === "主页" && window.DC.t("od.emptyFiles") === "空文件"'),
      '运行时中文 i18n 抽样失败（DC.t 未返回中文）');
    assert(page.errors.length === 0 && page.consoleErrors.length === 0, '语言切换不应产生错误：' + JSON.stringify({ e: page.errors, c: page.consoleErrors }));

    // ---- 3. 盘符键盘操作 + 扫描确认弹窗 ----
    await page.waitFor('document.querySelectorAll(".drive-card").length === 2', 5000, 'drives loaded');
    assert(await page.attr('.drive-card[data-drive="D:"]', 'aria-checked') === 'true', '默认应选中 D:');
    await page.evaluate('document.querySelector(".drive-card[data-drive=\\"C:\\"]").focus()');
    await page.pressKey(' ');
    await page.waitFor('document.querySelector(".drive-card[data-drive=\\"C:\\"]").getAttribute("aria-checked") === "true"', 5000, 'keyboard selects C:');
    await page.fill('#excludeInput', 'C:\\Skip');
    await page.click('#scanBtn');
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'scan modal open');
    assert((await page.text('#modalTitle')).indexOf('确认扫描范围') >= 0, '扫描确认弹窗标题应为中文');
    const modalBody = await page.text('#modalBody');
    assert(modalBody.indexOf('D:') >= 0 && modalBody.indexOf('C:') >= 0 && modalBody.indexOf('C:\\Skip') >= 0, '确认弹窗应列出盘符与排除路径：' + modalBody.slice(0, 120));
    assert(await page.evaluate('document.getElementById("app").hasAttribute("inert")') === true, '模态框打开时 #app 应 inert');
    assert(await page.evaluate('document.activeElement && document.activeElement.id') === 'modalOk', '普通确认弹窗初始焦点应在确认按钮');
    await page.click('#modalOk');
    await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'scan modal closed after confirm');
    await page.waitFor('document.getElementById("statFiles").textContent === "42" && !document.getElementById("homeReport").classList.contains("hidden")', 8000, 'scan report rendered');
    assert(state.scanBodies.length === 1, '应发出 1 次 /api/scan，实际 ' + state.scanBodies.length);
    const sb = state.scanBodies[0];
    assert(JSON.stringify(sb.roots) === JSON.stringify(['D:', 'C:']), '扫描 roots 应为 D:/C:：' + JSON.stringify(sb.roots));
    assert(JSON.stringify(sb.exclude) === JSON.stringify(['C:\\Skip']) && sb.mft === true && sb.lang === 'zh', '/api/scan 应携带 exclude/mft/lang：' + JSON.stringify(sb));
    assert(await page.evaluate('document.getElementById("app").hasAttribute("inert")') === false, '模态框关闭后 #app 应解除 inert');
    assert(await page.exists('#execSummaryCard'), '扫描完成后应显示可执行摘要（status 响应带 execSummary）');
    assert((await page.text('#execSummaryCard')).indexOf('清理临时与缓存文件') >= 0,
      '扫描完成后的摘要应来自 /api/scan/status 的 execSummary（P1-2）');
    // E 整改：quick 报告必须在清理中心显示扫描范围与截断告警（不能只看根列表）
    await page.click('#rtabBtn-clean');
    await page.waitFor('!!document.getElementById("quickScopeNotice")', 5000, 'quickScopeNotice rendered');
    const qnText = await page.text('#quickScopeNotice');
    assert(qnText.indexOf('定向快速扫描') >= 0 && qnText.indexOf('D:\\') >= 0 && qnText.indexOf('过滤 1 个根') >= 0 && qnText.indexOf('不完整') >= 0,
      'GUI 清理中心应显示 quickScope 范围/过滤/截断告警：' + qnText.slice(0, 300));

    // ---- 3b. R4（v0.26.0）：快扫开关 —— 多盘拦截；单盘带 quick:true 透传 ----
    {
      await page.click('#quickToggle');
      const beforeQuick = state.scanBodies.length;
      await page.click('#scanBtn'); // 当前选中 D: + C:
      await page.waitFor('Array.prototype.some.call(document.querySelectorAll(".toast"), function(t){return t.textContent.indexOf("恰好选择一个")>=0;})', 5000, 'quick multi-root toast');
      await sleep(120);
      assert(state.scanBodies.length === beforeQuick, 'R4 多盘快扫不得发出 /api/scan：' + state.scanBodies.length);
      assert(await page.evaluate('document.getElementById("modalWrap").classList.contains("hidden")'), 'R4 多盘快扫不应打开确认弹窗');
      // 取消 C:（只剩 D:）→ 确认弹窗含快扫范围提示 → 确认后请求 quick:true
      await page.evaluate('document.querySelector(".drive-card[data-drive=\\"C:\\"]").click()');
      await page.waitFor('document.querySelector(".drive-card[data-drive=\\"C:\\"]").getAttribute("aria-checked") === "false"', 3000, 'unselect C:');
      await page.click('#scanBtn');
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'quick scan modal open');
      assert((await page.text('#modalBody')).indexOf('不覆盖全盘') >= 0, 'R4 快扫确认弹窗应提示不覆盖全盘：' + (await page.text('#modalBody')).slice(0, 160));
      await page.click('#modalOk');
      await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'quick scan modal closed');
      await page.waitFor('document.getElementById("statFiles").textContent === "42" && !document.getElementById("homeReport").classList.contains("hidden")', 8000, 'quick scan report rendered');
      const qb = state.scanBodies[state.scanBodies.length - 1];
      assert(state.scanBodies.length === beforeQuick + 1 && JSON.stringify(qb.roots) === JSON.stringify(['D:']) && qb.quick === true,
        'R4 快扫请求应单根 D: 且带 quick:true：' + JSON.stringify(qb));
      await page.click('#quickToggle'); // 取消快扫
    }

    // ---- 4. 清理确认 + 回收站不可逆确认门禁 ----
    await page.click('#rtabBtn-clean');
    await page.waitFor('!document.getElementById("rtab-clean").classList.contains("hidden")', 5000, 'clean tab visible');
    await page.click('[data-action="clean"][data-clean-type="recycle-bin"]');
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("预览") >= 0', 5000, 'recycle preview modal');
    await page.click('#modalOk'); // 预览
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("确认执行") >= 0', 5000, 'recycle execute confirm modal');
    assert(await page.evaluate('document.activeElement && document.activeElement.id') === 'modalCancel',
      '不可逆确认弹窗初始焦点应在取消按钮');
    assert(await page.text('#modalOk') === '永久删除', '回收站确认按钮文案应为永久删除');
    assert(await page.evaluate('document.getElementById("modalOk").disabled') === true, '未勾选 rbConfirm 前确认按钮应禁用');
    await page.evaluate('document.getElementById("modalOk").click()');
    await sleep(120);
    assert(!state.cleanBodies.some(function (b) { return b.dryRun === false; }), '未勾选确认时不得发出 dryRun:false 清理请求');
    await page.click('#rbConfirm');
    await page.waitFor('document.getElementById("modalOk").disabled === false', 3000, 'rbConfirm enables modalOk');
    await page.click('#modalOk');
    await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'recycle modal closed');
    await page.waitFor('!!window.DC && window.DC.state && document.getElementById("modalWrap").classList.contains("hidden")', 1000, 'page stable');
    const execRecycle = state.cleanBodies.filter(function (b) { return b.type === 'recycle-bin' && b.dryRun === false; });
    assert(execRecycle.length === 1, '勾选后应恰好发出 1 次回收站执行请求，实际 ' + execRecycle.length + ' / ' + JSON.stringify(state.cleanBodies));
    assert(execRecycle[0].paths.length === 0 && !Object.prototype.hasOwnProperty.call(execRecycle[0], 'restorePoint'), '回收站执行 payload 不应含 restorePoint：' + JSON.stringify(execRecycle[0]));
    assert(execRecycle[0].planId === 'pv-rb-1', 'R1 回收站执行必须回传预览签发的 planId：' + JSON.stringify(execRecycle[0]));

    // R1（v0.40.0）：回收站恢复（仅本工具清理项）也必须先预览拿 planId，再带 planId 执行
    {
      await page.click('[data-action="recycle-list"]');
      await page.waitFor('!!document.querySelector("[data-action=\\"recycle-restore\\"]")', 5000, 'restore list rendered');
      const checked = await page.evaluate('(function(){var cb=document.querySelector(".recycle-restore-box input[type=checkbox]"); if(!cb) return false; cb.click(); return cb.checked;})()');
      assert(checked === true, '回收站恢复列表应可勾选条目');
      await page.click('[data-action="recycle-restore"]');
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'restore confirm modal');
      await page.click('#modalOk');
      await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'restore modal closed');
      await sleep(150);
      const rbBodies = state.recycleRestoreBodies || [];
      assert(rbBodies.length === 2 && rbBodies[0].dryRun === true && Array.isArray(rbBodies[0].keys) && rbBodies[0].keys.length === 1 && !rbBodies[0].planId,
        'R1 回收站恢复必须先 dry-run 预览（拿 planId）：' + JSON.stringify(rbBodies));
      assert(rbBodies[1].dryRun === false && rbBodies[1].planId === 'pv-rr-1',
        'R1 回收站恢复执行必须带预览 planId：' + JSON.stringify(rbBodies));
    }

    // 普通 junk-temp：确认弹窗应携带 restorePoint（默认勾选）
    await page.click('[data-action="clean"][data-clean-type="junk-temp"]');
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'junk preview modal');
    await page.click('#modalOk');
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("确认执行") >= 0', 5000, 'junk execute confirm modal');
    // 真实 /api/clean dry-run 返回的路径必须出现在确认弹窗（预览=执行对象同一份计划）
    const junkModalBody = await page.text('#modalBody');
    assert(junkModalBody.indexOf(junkPath) >= 0,
      'junk-temp 确认弹窗应列出真实 /api/clean dry-run 返回的路径：' + junkModalBody.slice(0, 180));
    assert(await page.exists('#rpCheck'), '普通清理确认弹窗应有 restorePoint 勾选');
    assert(await page.evaluate('document.getElementById("rpCheck").checked') === true, 'restorePoint 默认应勾选');
    await page.click('#modalOk');
    await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'junk modal closed');
    const execJunk = state.cleanBodies.filter(function (b) { return b.type === 'junk-temp' && b.dryRun === false; });
    assert(execJunk.length === 1 && execJunk[0].restorePoint === true, 'junk-temp 执行应携带 restorePoint:true：' + JSON.stringify(execJunk));
    assert(/^pv-/.test(execJunk[0].planId || ''), 'R1 junk-temp 执行必须回传预览签发的 planId：' + JSON.stringify(execJunk));

    // ---- 4b. 一键全清：确认弹窗列预览路径，执行回传同一份 paths（v0.18）----
    {
      const bulkStartIdx = state.cleanBodies.length;
      await page.click('[data-action="bulk-clean"]');
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("一键全清") >= 0', 8000, 'bulk confirm modal');
      const bulkBody = await page.text('#modalBody');
      assert(bulkBody.indexOf(junkPath) >= 0, '一键全清确认弹窗应列出预览返回的路径（v0.18）：' + bulkBody.slice(0, 200));
      await page.click('#modalOk');
      await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'bulk modal closed');
      const deadlineBulk = Date.now() + 8000;
      while (Date.now() < deadlineBulk && state.cleanBodies.length < bulkStartIdx + 2) await sleep(100);
      const bulkExec = state.cleanBodies.slice(bulkStartIdx);
      assert(bulkExec.length === 2, '一键全清应依次发出 junk-temp 与 empty-dirs 两条执行请求，实际 ' + JSON.stringify(bulkExec.map(function (b) { return b.type; })));
      assert(bulkExec[0].type === 'junk-temp' && Array.isArray(bulkExec[0].paths) && bulkExec[0].paths.indexOf(junkPath) >= 0,
        '一键全清 junk-temp 执行应回传预览的 paths（v0.18）：' + JSON.stringify(bulkExec[0]));
      assert(bulkExec[1].type === 'empty-dirs' && Array.isArray(bulkExec[1].paths) && bulkExec[1].paths.length >= 1,
        '一键全清 empty-dirs 执行应回传预览的 paths（v0.18）：' + JSON.stringify(bulkExec[1]));
      assert(/^pv-/.test(bulkExec[0].planId || '') && /^pv-/.test(bulkExec[1].planId || ''),
        'R1 一键全清两条执行都必须回传各自预览签发的 planId：' + JSON.stringify(bulkExec.map(function (b) { return b.planId; })));
    }

    // ---- 4b2. B 整改：批量预览失败必须停止，不得用空数组重新选择并发出写请求 ----
    {
      state.bulkPreviewFailEmpty = true;
      const beforeFail = state.cleanBodies.length;
      await page.click('[data-action="bulk-clean"]');
      await page.waitFor('Array.prototype.some.call(document.querySelectorAll(".toast"), function(t){return t.textContent.indexOf("预览失败")>=0;})', 5000, 'bulk preview failure toast');
      await sleep(250);
      const failedBodies = state.cleanBodies.slice(beforeFail);
      assert(!failedBodies.some(function (b) { return b.dryRun === false; }),
        '批量预览失败后不得发出任何 dryRun:false 执行请求：' + JSON.stringify(failedBodies));
      assert(!failedBodies.some(function (b) { return b.dryRun === false && Array.isArray(b.paths) && b.paths.length === 0; }),
        '不得用空数组重新选择候选执行');
      assert(await page.evaluate('document.getElementById("modalWrap").classList.contains("hidden")') === true, '批量预览失败后不应打开确认/执行弹窗');
      state.bulkPreviewFailEmpty = false;
    }

    // ---- 4c. v0.19 分批续跑：truncated 预览 → 执行后显示剩余与「继续清理」→ 带 cursor 预览下一批 ----
    {
      state.continueMode = true;
      const startIdx = state.cleanBodies.length;
      const CURSOR = 'k1:YzpcZGF0YVx0ZW1wXGEudG1w';
      await page.click('[data-action="clean"][data-clean-type="junk-temp"]');
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("预览") >= 0', 5000, 'continue preview modal');
      await page.click('#modalOk'); // 预览
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("确认执行") >= 0', 5000, 'continue confirm modal');
      const cBody = await page.text('#modalBody');
      assert(cBody.indexOf('剩余 1 项') >= 0, '分批预览确认弹窗应显示剩余项（v0.19）：' + cBody.slice(0, 200));
      await page.click('#modalOk'); // 执行本批
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("继续清理") >= 0', 5000, 'continue modal');
      const contBody = await page.text('#modalBody');
      assert(contBody.indexOf('还有 1 项') >= 0 && (await page.text('#modalOk')) === '继续清理',
        '执行后应显示剩余与「继续清理」（v0.19）：' + contBody.slice(0, 200));
      await page.click('#modalOk'); // 继续清理 → 以 nextCursor 重新预览下一批
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("预览") >= 0', 5000, 'second batch preview modal');
      await page.click('#modalOk'); // 预览第二批
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("确认执行") >= 0', 5000, 'second batch confirm modal');
      await page.click('#modalOk'); // 执行第二批（无更多 → 不再弹继续）
      await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'second batch modal closed');
      await sleep(150);
      const bodies = state.cleanBodies.slice(startIdx);
      const cs = bodies.filter(function (b) { return b.dryRun !== false; });
      const ex = bodies.filter(function (b) { return b.dryRun === false; });
      assert(cs.length === 2 && cs[0].cursor === undefined && cs[1].cursor === CURSOR,
        '「继续清理」应以 nextCursor 重新预览下一批（v0.19）：' + JSON.stringify(cs));
      assert(ex.length === 2 && ex[0].paths.indexOf(junkPath) >= 0 && ex[1].cursor === CURSOR,
        '第二批执行应回传 cursor（v0.19）：' + JSON.stringify(ex));
      assert(ex[0].planId === 'pv-cont-1' && ex[1].planId === 'pv-cont-2',
        'R1 分批续跑每批执行都应回传对应预览的 planId：' + JSON.stringify(ex.map(function (b) { return b.planId; })));
      state.continueMode = false;
    }

    // ---- 4d. C 整改：部分成功提示必须列出待核对象与空间未知 ----
    {
      state.partialClean = true;
      await page.click('[data-action="clean"][data-clean-type="junk-temp"]');
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("预览") >= 0', 5000, 'partial preview modal');
      await page.click('#modalOk');
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("确认执行") >= 0', 5000, 'partial confirm modal');
      await page.click('#modalOk');
      await page.waitFor('Array.prototype.some.call(document.querySelectorAll(".toast"), function(t){return t.textContent.indexOf("locked.tmp")>=0 && t.textContent.indexOf("未知")>=0;})', 5000, 'partial toast with failed path and unknown space');
      await sleep(100);
      state.partialClean = false;
    }

    // ---- 5. 整理页：取消全选后 Preview 不得调用 apply ----
    await page.evaluate('document.querySelector(\'.nav-item[data-view="organize"]\').click()');
    await page.waitFor('!!document.querySelector("[data-org-action=\\"plan\\"]")', 5000, 'organize view');
    await page.click('[data-org-action="plan"]');
    await page.waitFor('!!document.querySelector(".plan-table .plan-check")', 5000, 'plan table');
    await page.click('.plan-table .plan-check'); // 取消唯一一项
    assert(await page.evaluate('document.querySelector(".plan-table .plan-check").checked') === false, '计划项应已取消勾选');
    await page.click('[data-org-action="preview"]');
    await page.waitFor('document.getElementById("liveStatus").textContent.indexOf("至少勾选") >= 0 || Array.prototype.some.call(document.querySelectorAll(".toast"), function(t){return t.textContent.indexOf("至少勾选")>=0;})', 3000, 'selection required toast');
    await sleep(120);
    assert(!state.organizeBodies.some(function (b) { return b.cmd === 'apply'; }), '0 勾选时不得调用 organize apply：' + JSON.stringify(state.organizeBodies));
    assert(await page.evaluate('document.getElementById("modalWrap").classList.contains("hidden")') === true, '0 勾选时不应打开确认弹窗');

    // ---- 6. 去重：错误内联 + 结果渲染 ----
    await page.evaluate('document.querySelector(\'.nav-item[data-view="dedup"]\').click()');
    await page.waitFor('!!document.querySelector("[data-action=\\"dedup-scan\\"]")', 5000, 'dedup view');
    state.dedupError = true;
    await page.click('[data-action="dedup-scan"]');
    await page.waitFor('!!document.querySelector("#tab-dedup [role=alert]")', 5000, 'dedup inline error');
    assert((await page.text('#tab-dedup [role=alert]')).indexOf('去重扫描模拟失败') >= 0, '去重错误应内联显示 role=alert');
    state.dedupError = false;
    await page.click('[data-action="dedup-scan"]');
    await page.waitFor('document.querySelectorAll("#tab-dedup table tr").length >= 2', 5000, 'dedup result rows');
    assert((await page.text('#tab-dedup')).indexOf('keep.txt') >= 0, '去重结果应显示重复组');
    const beforeHl = state.dedupBodies.length;
    await page.click('[data-action="dedup-hardlink"]');
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'hardlink confirm modal');
    assert((await page.text('#modalTitle')).indexOf('硬链接合并') >= 0, '硬链接确认弹窗标题');
    assert((await page.text('#modalBody')).indexOf(dupDel) >= 0, '硬链接确认弹窗应列出待合并的文件路径（v0.18）：' + (await page.text('#modalBody')).slice(0, 200));
    {
      const pvBody = state.dedupBodies.slice(beforeHl)[0];
      assert(pvBody && pvBody.hardlink === true && pvBody.dryRun === true && !pvBody.planId,
        'R1 硬链接必须先 dry-run 预览（拿 planId）：' + JSON.stringify(pvBody));
    }
    await page.click('#modalCancel');
    await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'hardlink modal closed');
    // R1（v0.40.0）：确认后带预览签发的 planId 执行
    const beforeHl2 = state.dedupBodies.length;
    await page.click('[data-action="dedup-hardlink"]');
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'hardlink confirm modal 2');
    await page.click('#modalOk');
    await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'hardlink modal closed 2');
    await sleep(150);
    {
      const hlBodies = state.dedupBodies.slice(beforeHl2);
      assert(hlBodies.length === 2 && hlBodies[0].dryRun === true && hlBodies[1].dryRun === false && hlBodies[1].planId === 'pv-dhl-1',
        'R1 硬链接执行必须带预览 planId：' + JSON.stringify(hlBodies));
    }

    // ---- 6b. R1：硬链接回滚先预览（planId）再确认执行 ----
    {
      const before = state.dedupBodies.length;
      await page.click('[data-action="dedup-rollback"]');
      await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("modalTitle").textContent.indexOf("回滚硬链接") >= 0', 5000, 'rollback confirm modal');
      await page.click('#modalOk');
      await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'rollback modal closed');
      await sleep(150);
      const rbBodies = state.dedupBodies.slice(before).filter(function (b) { return b.rollback; });
      assert(rbBodies.length === 2 && rbBodies[0].dryRun === true && !rbBodies[0].planId,
        'R1 回滚必须先 dry-run 预览：' + JSON.stringify(rbBodies));
      assert(rbBodies[1].dryRun === false && rbBodies[1].planId === 'pv-drb-1',
        'R1 回滚执行必须带预览 planId：' + JSON.stringify(rbBodies));
    }

    // ---- 7. 相似图片：错误内联 + 空态 ----
    await page.evaluate('document.querySelector(\'.nav-item[data-view="similar"]\').click()');
    await page.waitFor('!!document.querySelector("[data-action=\\"similar-run\\"]")', 5000, 'similar view');
    state.similarError = true;
    await page.click('[data-action="similar-run"]');
    await page.waitFor('!!document.querySelector("#tab-similar [role=alert]")', 5000, 'similar inline error');
    assert((await page.text('#tab-similar [role=alert]')).indexOf('相似图片模拟失败') >= 0, '相似图片错误应内联 role=alert');
    state.similarError = false;
    await page.click('[data-action="similar-run"]');
    await page.waitFor('document.getElementById("tab-similar").textContent.indexOf("未发现相似图片") >= 0', 5000, 'similar empty state');
    assert(state.similarBodies.length >= 1 && Array.isArray(state.similarBodies[state.similarBodies.length - 1].roots), 'similar 请求应携带 roots 数组');

    // ---- 7b. 问题文件：真实 /api/oddities 走隔离临时根 ----
    await page.evaluate('document.querySelector(\'.nav-item[data-view="oddities"]\').click()');
    await page.waitFor('!!document.querySelector("[data-action=\\"oddities-run\\"]")', 5000, 'oddities view');
    await page.fill('#odditiesRoots', fixtureRoot);
    await page.click('[data-action="oddities-run"]');
    await page.waitFor('document.getElementById("odditiesOut").textContent.indexOf("empty-e2e.txt") >= 0', 8000, 'oddities result');
    assert((await page.text('#odditiesOut')).indexOf('空文件') >= 0, '问题文件结果应含空文件分组');
    assert(!(await page.exists('#odditiesOut button')), '问题文件页不得提供删除按钮（只读）');

    // ---- 8. 报告历史：打开/载入/关闭 + 焦点恢复 ----
    await page.evaluate('document.querySelector(\'.nav-item[data-view="home"]\').click()');
    await page.waitFor('!document.getElementById("homeReport").classList.contains("hidden") && !!document.getElementById("reportHistoryBtn")', 5000, 'home again');
    await page.click('#reportHistoryBtn');
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden") && !!document.querySelector(".hist-open")', 5000, 'history modal');
    assert((await page.text('#modalTitle')).indexOf('报告历史') >= 0, '历史弹窗标题');
    await page.click('.hist-open');
    await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden") && document.getElementById("statFiles").textContent === "7"', 5000, 'history report loaded');
    assert(await page.evaluate('document.activeElement && document.activeElement.id') === 'reportHistoryBtn', '载入历史报告后焦点应回到历史按钮');
    assert(await page.evaluate('document.getElementById("app").hasAttribute("inert")') === false, '历史模态框关闭后应解除 inert');
    // 历史报告是只读视图：破坏性按钮必须禁用，否则用户看到归档路径、执行的却是当前报告。
    assert((await page.text('#scanRange')).indexOf('历史报告') >= 0, '历史报告模式应显示只读横幅');
    assert(await page.evaluate('window.DC.home.isHistorical() === true'), '历史报告模式标记必须为 true');
    assert(await page.evaluate('(function(){ var b = document.querySelector("[data-action=clean]"); return !!(b && b.disabled); })()'),
      '历史报告模式下清理按钮必须禁用');
    assert(await page.exists('#execSummaryCard') && (await page.text('#execSummaryCard')).indexOf('历史临时文件') >= 0,
      '历史报告应显示归档响应下发的可执行摘要（P1-2）');
    // R6（v0.28.0）：无 quickScope 的报告（历史归档）不得显示 quickScopeNotice（行为替代源码字符串断言）
    assert(!(await page.exists('#quickScopeNotice')), 'R6 无 quickScope 的历史报告不应显示 quickScopeNotice');

    // ---- 9. 高 DPI 视口 + 模态框适配 + AX 语义 ----
    await page.setViewport(960, 640, 2, false);
    await sleep(150);
    assert(await page.evaluate('window.devicePixelRatio') === 2, 'CDP 应模拟 devicePixelRatio=2（高 DPI）');
    const overflow = await page.evaluate('document.documentElement.scrollWidth - window.innerWidth');
    assert(overflow <= 2, '960×640 高 DPI 下主页不应横向溢出，溢出 ' + overflow + 'px');
    await page.click('#reportHistoryBtn');
    await page.waitFor('!document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'history modal at high dpi');
    const rect = await page.evaluate('(function(){var r=document.getElementById("modal").getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:innerWidth,h:innerHeight,db:r.bottom-innerHeight};})()');
    assert(rect.l >= -1 && rect.t >= -1 && rect.r <= rect.w + 1 && rect.b <= rect.h + 1, '高 DPI 窄视口下模态框不应超出视口：' + JSON.stringify(rect));
    const ax = await page.axTree();
    const dlg = ax.find(function (n) { return n.role && n.role.value === 'dialog'; });
    assert(dlg && dlg.name && String(dlg.name.value || '').indexOf('报告历史') >= 0, 'AX 树应暴露 dialog 角色与可读名称');
    await page.pressKey('Escape');
    await page.waitFor('document.getElementById("modalWrap").classList.contains("hidden")', 5000, 'escape closes history modal');
    await page.setViewport(1280, 800, 1, false);

    // ---- 9b. R4（v0.26.0）：无报告启动 → 清理中心可用（清空回收站不需要扫描报告）----
    {
      const savedReport = fs.readFileSync(audit.reportFile(), 'utf8');
      try {
        fs.unlinkSync(audit.reportFile());
        await page.navigate(baseUrl + '/', 'document.getElementById("homeReport") && !document.getElementById("homeReport").classList.contains("hidden") && !!document.querySelector("#rtab-clean .clean-card")');
        assert(await page.evaluate('document.getElementById("reportTabs").classList.contains("hidden")'), 'R4 无报告应隐藏报告 tab');
        assert((await page.text('#rtab-clean')).indexOf('清空回收站不需要报告') >= 0, 'R4 无报告清理中心应显示说明');
        const rbDisabled = await page.evaluate('(function(){var b=document.querySelector("[data-action=\\"clean\\"][data-clean-type=\\"recycle-bin\\"]");return b?b.disabled:null;})()');
        assert(rbDisabled === false, 'R4 无报告时回收站清理按钮应可用：' + rbDisabled);
        const junkDisabled = await page.evaluate('(function(){var b=document.querySelector("[data-action=\\"clean\\"][data-clean-type=\\"junk-temp\\"]");return b?b.disabled:null;})()');
        assert(junkDisabled === true, 'R4 无报告时 junk-temp 按钮应禁用（提示先扫描）：' + junkDisabled);
      } finally {
        fs.writeFileSync(audit.reportFile(), savedReport);
      }
    }

    // ---- 9c. M5（v0.32.0）：计划任务页明示仅扫描+报告与系统任务变更 ----
    {
      await page.evaluate('document.querySelector(\'.nav-item[data-view="schedule"]\').click()');
      await page.waitFor('document.getElementById("view-schedule").classList.contains("active") && !!document.getElementById("schedNotice")', 5000, 'open schedule view');
      const schedNotice = await page.text('#schedNotice');
      assert(schedNotice.indexOf('不清理') >= 0 && schedNotice.indexOf('Windows 计划任务') >= 0,
        'M5 计划任务页应明示仅扫描+报告、不清理与注册/删除系统计划任务：' + schedNotice.slice(0, 140));
      await page.evaluate('document.querySelector(\'.nav-item[data-view="home"]\').click()');
      await page.waitFor('document.getElementById("view-home").classList.contains("active")', 3000, 'back home from schedule');
    }

    // 全程无未捕获错误；console error 只允许本测试故意触发的 3 条 stub 错误响应
    // （400：去重/相似错误态；409：4d 部分成功待核；404：9b 无报告启动的 /api/report 预期 404）
    assert(page.errors.length === 0, '页面存在未捕获异常：' + JSON.stringify(page.errors));
    const unexpectedConsole = page.consoleErrors.filter(function (x) {
      return !/Failed to load resource: the server responded with a status of 400 \(Bad Request\)/.test(String(x)) &&
        !/Failed to load resource: the server responded with a status of 409 \(Conflict\)/.test(String(x)) &&
        !/Failed to load resource: the server responded with a status of 404 \(Not Found\)/.test(String(x));
    });
    assert(unexpectedConsole.length === 0, '浏览器 console 存在非预期 error：' + JSON.stringify(unexpectedConsole));

    console.log('PASS gui-e2e.js（真实 Edge/Chrome headless：启动/语言/扫描确认/回收站不可逆门禁/整理空选/去重/相似/历史/高DPI/AX，无 console 错误）');
  } finally {
    if (page) { try { await page.close(); } catch (e) { /* ignore */ } }
    try { if (server.closeAllConnections) server.closeAllConnections(); } catch (e) { /* ignore */ }
    await new Promise(function (resolve) { server.close(function () { resolve(); }); });
    rmrf(root);
  }
}

main().catch(function (e) {
  console.error(e && e.stack ? e.stack : String(e));
  process.exitCode = 1;
});
