'use strict';
// lib/mcp/tools.js — disk-clean 的 MCP 工具集（含后台只读任务 disk_job）。
//
// 设计约束：
//   1) 每个工具都是 lib/* 现有能力的薄封装，不复制业务逻辑、不新增安全规则。
//   2) 安全闸门只有一处：lib/guard.js（受保护路径 / 云同步 / 扫描根归属），
//      清理白名单只有一处：lib/clean.js validate()。这里只做参数整形与结果裁剪。
//   3) 破坏性动作默认 dry-run，必须显式 confirm:true；执行还要求 dry-run 签发的一次性
//      confirmToken（绑定 type/paths/报告指纹/会话），可回滚动作在返回里给出回滚指引。
//   4) 返回值必须是最小的自有对象（只读叶子字段），不得把内部对象直接外抛。
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const guard = require('../guard.js');
const audit = require('../audit.js');
const clean = require('../clean.js');
const organize = require('../organize.js');
const dedup = require('../dedup.js');
const safety = require('../safety.js');
const health = require('../health.js');
const quota = require('../quota.js');
const mftscan = require('../mftscan.js');
const recyclebin = require('../recyclebin.js');
const recycleIndex = require('../recycle-index.js');
const similar = require('../similar-images.js');
const odditiesLib = require('../oddities.js');
const configLib = require('../config.js');
const version = require('../version.js');
const token = require('./token.js');
const taskRunner = require('../task-runner.js');
const workerTasks = require('../worker-tasks.js');
const ledger = require('./ledger.js');
const { JobStore } = require('./job-store.js');
const { fmtBytes } = require('../format.js');

// MCP 后台只读任务表（disk_job）：同一时间只跑一个重任务，避免磁盘抖动。
// R3：任务记录/结果落盘到 ~/.disk-clean/jobs（重启后仍可查询；运行中被重启打断的
// 任务在启动扫描时如实标为 failed/interrupted，按 resultTtlMs 自动过期清理）。
const jobStore = new JobStore({ dir: audit.jobsDir() });
const jobRegistry = new taskRunner.TaskRegistry({ maxJobs: 20, maxActive: 1, store: jobStore });

const CLEAN_TYPES = ['junk-temp', 'empty-dirs', 'duplicates', 'stale-large', 'old-files', 'recycle-bin'];
const MAX_LIST = 100;

function low(s) { return String(s || '').toLowerCase() }
function readReport() { return audit.readJson(audit.reportFile()) }

// 两阶段 token 绑定的是"这次 dry-run 看到的报告"。报告被重新扫描后指纹变化，
// 旧 token 随即失效（宁可要求重跑，也不执行一份与展示不一致的计划）。
// 用内容哈希而不是仅 size+mtime：同大小、同时间戳的改写不该让旧 token 继续有效。
// 性能（评审 P2-6）：一次 dry-run/confirm 流程会多次调用；缓存哈希并按文件身份
//（size + mtimeMs + ctimeMs）复用，文件未变化时不重复读整份报告（几十 MB）。
// 若有人刻意改写内容再用 utimes 还原 mtime，ctimeMs 仍会变化 → 缓存失效重新哈希。
let reportFpCache = null;
function reportFingerprint() {
  try {
    const file = audit.reportFile();
    const st = fs.statSync(file);
    if (reportFpCache && reportFpCache.file === file && reportFpCache.size === st.size &&
        reportFpCache.mtimeMs === st.mtimeMs && reportFpCache.ctimeMs === st.ctimeMs) {
      return reportFpCache.fingerprint;
    }
    const buf = fs.readFileSync(file);
    const fp = buf.length + ':' + crypto.createHash('sha256').update(buf).digest('hex');
    reportFpCache = { file: file, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, fingerprint: fp };
    return fp;
  } catch (e) { reportFpCache = null; return null; }
}
function resetReportFingerprintCache() { reportFpCache = null; }

// 硬链接候选的唯一规范化形状：scan 签发 token 与 hardlink 校验必须用同一个函数，
// 否则“原样传回 scan 的 groups”会因为字段多寡不同而误判为被篡改。
function normalizeDedupGroups(groups) {
  return (Array.isArray(groups) ? groups : [])
    .filter(function (g) { return g && Array.isArray(g.files) && g.files.length > 1; })
    .map(function (g) {
      return { size: g.size, files: g.files.map(function (f) { return { path: f.path, size: f.size || g.size } }) };
    });
}

// 硬链接合并记录：单源在 lib/dedup.js（评审 A6 —— 此前 MCP 写 entries、CLI/GUI 写 merged，
// 两种 schema 互不相认，导致"AI 合并的文件 GUI/CLI 回滚不了"）。
function readDedupMap() { return dedup.readDedupMap() }

// 从报告推导某类型的候选路径。实现已统一到 lib/clean.js（单源：过滤受保护/OneDrive/
// 扫描根、去重、上限 500）；这里保留同名导出以兼容既有调用与测试。
function pathsFor(type, rep) {
  return clean.pathsFromReport(type, rep);
}

// v0.19：confirm 时的清理计划参数——用 dry-run 签发的 token 记录里的 cutoffMs 复算年龄展开，
// 避免 Date.now() 漂移让同一份 dry-run 在执行时算出不同的候选集（阈值边界文件被漏掉/多出）。
// cursor 仍取本次调用参数（它进 token payload 绑定，篡改会被 consume 判为不匹配）。
function planOptsForClean(args, tokenRecord) {
  const o = {};
  const olderThanRaw = (args.olderThan !== undefined && args.olderThan !== null && args.olderThan !== '') ? String(args.olderThan) : null;
  if (olderThanRaw !== null) o.olderThan = olderThanRaw;
  const cursorRaw = (args.cursor !== undefined && args.cursor !== null && args.cursor !== '') ? String(args.cursor) : null;
  if (cursorRaw !== null) o.cursor = cursorRaw;
  const data = tokenRecord && tokenRecord.data;
  if (data && typeof data.cutoffMs === 'number' && Number.isFinite(data.cutoffMs)) o.cutoffMs = data.cutoffMs;
  return o;
}

function rootsOf(rep) {
  return (rep && rep.summary && Array.isArray(rep.summary.roots)) ? rep.summary.roots : [];
}

// 统一错误出口：MCP 客户端会读 isError + 这段文本，所以错误必须给出下一步动作
function parseDrive(input) {
  // 解析规则只有一处：lib/drives.js（CLI/MCP/GUI 共用）。
  return require('../drives.js').parseDrive(input);
}

function fail(msg, hint) {
  return { ok: false, error: hint ? msg + '（' + hint + '）' : msg };
}

// 工具级进度流（R2/L2）：长工具开始时立即发一条进度通知（仅当客户端给了 progressToken，
// ctx.progress 才会存在）；后续阶段进度由 taskOpts / disk_scan 轮询继续转发。
// 这样即使任务很快完成或第一次轮询还没到，客户端也能看到该工具的进度流已开始。
function toolProgress(ctx, value, total, message) {
  if (!ctx || typeof ctx.progress !== 'function') return;
  try { ctx.progress(value == null ? 0 : value, total, message); } catch (e) { /* 进度失败不影响工具 */ }
}

// 子进程任务的调用选项：有 progressToken 时把 worker 进度转成 MCP 进度通知；
// signal 来自 notifications/cancelled（只有可取消的只读任务会真正中止）。
function taskOpts(ctx) {
  const o = {};
  if (ctx && typeof ctx.progress === 'function') {
    o.onProgress = function (p) {
      try { ctx.progress(Number(p && p.done) || 0, (p && p.total) || undefined, p && p.phase); } catch (e) { /* ignore */ }
    };
  }
  if (ctx && ctx.signal) o.signal = ctx.signal;
  return o;
}

// 盘符容量：单一事实源在 lib/drives.js（v0.7.0 v7-9）。
// 此前这里与 lib/serve.js 各算一遍 statfsSync —— CLI 的 drives 命令若再写第三份，
// 就是重犯 A3（同一名单被抄成多份）的错误。
function listDrives() { return require('../drives.js').list() }

// 规范化路径键：用于跨来源比对（审计日志里是调用方给的原样路径，
// 回收站 $I 记录里是系统写入的规范路径）。两者拼写常常不同。
// 实现已上移到 lib/guard.js 单源（评审 A7），此处保留同名导出以兼容
// 既有调用与 test/mcp-protocol.js。
const canonKey = guard.canonKey;

function tools() {
  return [
    {
      name: 'disk_scan',
      description: '扫描磁盘/目录并生成报告（JSON + Markdown）。同步执行，整盘扫描可能需要数分钟。返回概览统计、类别分布、大目录/大文件 Top、垃圾点与智能建议（散落目录、重复文件、陈旧大文件、可整理候选），以及只读建议（久未使用的程序、手动处理清单，仅提示不自动执行）。单盘符根在 Windows 上默认先做 MFT 概览预扫（需管理员与 NTFS，失败自动降级到遍历；mft:false 可关闭），概览只是按扩展名粗分类的首屏方向，不用于 disk_clean/disk_organize/disk_dedup 的清理决策，最终结果以遍历为准。OneDrive 等云同步目录只统计不做哈希、不给清理建议（避免触发云端下载）；扫描过程不修改用户文件（会写报告与本地缓存）。quick:true 做定向快速垃圾扫描：只枚举并遍历按规则锚点现存的垃圾根（每用户 Temp/开发缓存/浏览器 profile 缓存/Windows Temp·Prefetch·Update 缓存），不扫全盘其余文件；需要恰好一个扫描根，返回 quick:true 与 quickScope（summary.roots 即垃圾根）。后续 disk_clean / disk_organize / disk_dedup 都依赖本报告做白名单校验，所以通常先调用本工具。',
      annotations: { title: '扫描磁盘生成报告', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          roots: { type: 'array', items: { type: 'string' }, description: '扫描根路径，如 ["D:\\\\"] 或 ["C:\\\\","D:\\\\"]；省略则扫描全部本地盘' },
          exclude: { type: 'array', items: { type: 'string' }, description: '排除的绝对路径（可选）' },
          suggest: { type: 'boolean', description: '是否生成智能建议与整理候选（默认 true；false 可显著加快扫描）' },
          mft: { type: 'boolean', description: '是否尝试 MFT 概览预扫（默认 true；false 等价 --no-mft；概览只作首屏方向，不作清理决策依据）' },
          refresh: { type: 'boolean', description: '忽略 MFT 概览的增量缓存并强制全量重读（默认 false；只影响概览层，walk 永远实时执行）' },
          oddities: { type: 'boolean', description: '扫描后附带一次只读“问题文件”体检（空文件/不可读/失效链接），结果写进报告（默认 false；会增加耗时）' },
          quick: { type: 'boolean', description: '定向快速垃圾扫描：只枚举并遍历垃圾根（Temp/缓存/浏览器 profile/Windows 更新缓存），不扫全盘；需要恰好一个扫描根（默认 false）' },
          lang: { type: 'string', enum: ['zh', 'en'], description: 'Markdown 报告语言，默认跟随系统' },
        },
        required: [],
      },
      handler: async function (args, ctx) {
        toolProgress(ctx, 0, undefined, 'scan: starting');
        const engine = require('../engine.js');
        const argv = [];
        let roots = Array.isArray(args.roots) ? args.roots.filter(Boolean) : [];
        if (!roots.length) {
          // 描述承诺“省略则扫描全部本地盘”；旧实现不传 --roots，引擎扫 0 个根并
          // 返回 ok 的全 0 报告，还会覆盖上一份有效报告。这里显式回退到盘符列表。
          roots = listDrives().map(function (d) { return require('../drives.js').normalizeRoot(d.drive); });
        }
        if (!roots.length) return fail('未指定扫描根，且未发现本地盘', '传入 roots，如 ["D:\\\\"]');
        if (args.quick === true) {
          if (roots.length !== 1) return fail('quick 需要且仅需要一个扫描根（如 ["C:\\\\"]）', '传入单个盘符根或目录根后重试');
          argv.push('--quick');
        }
        argv.push('--roots-json', JSON.stringify(roots));
        if (Array.isArray(args.exclude) && args.exclude.length) argv.push('--exclude', args.exclude.join(';'));
        if (args.suggest !== false) argv.push('--suggest');
        if (args.mft === false) argv.push('--no-mft');
        if (args.refresh === true) argv.push('--refresh');
        if (args.oddities === true) argv.push('--oddities');
        if (args.lang) argv.push('--lang', String(args.lang));
        argv.push('--report', audit.reportFile());
        // 真正可取消：notifications/cancelled 会给 ctx.signal 发 abort，引擎只认
        // --cancel-file（协作取消），所以这里把 abort 转成取消标记；同时轮询
        // --progress 文件转发进度。旧实现忽略了 signal：客户端收不到回复，扫描却继续。
        const cancelFile = path.join(require('os').tmpdir(), 'dsk-mcp-scan-' + process.pid + '-' + Date.now() + '.flag');
        const progressFile = cancelFile + '.progress.json';
        argv.push('--cancel-file', cancelFile, '--progress', progressFile);
        let onAbort = null;
        if (ctx && ctx.signal && typeof ctx.signal.addEventListener === 'function') {
          onAbort = function () { try { fs.writeFileSync(cancelFile, 'cancel'); } catch (e) { /* ignore */ } };
          ctx.signal.addEventListener('abort', onAbort);
        }
        const timer = setInterval(function () {
          try {
            const p = JSON.parse(fs.readFileSync(progressFile, 'utf8'));
            if (ctx && typeof ctx.progress === 'function') ctx.progress(p.files || 0, undefined, p.phase || 'walk');
          } catch (e) { /* 还没有进度 */ }
        }, 500);
        if (timer.unref) timer.unref();
        let res;
        try {
          res = await engine.run(argv);
        } finally {
          clearInterval(timer);
          if (onAbort && ctx.signal.removeEventListener) ctx.signal.removeEventListener('abort', onAbort);
          try { fs.unlinkSync(cancelFile); } catch (e) { /* ignore */ }
          try { fs.unlinkSync(progressFile); } catch (e) { /* ignore */ }
        }
        if (!res || res.exitCode === 3) return fail('扫描被取消', '重试 disk_scan；若反复取消请缩小 roots 范围');
        if (!res.data || res.data.ok === false) return fail('扫描失败：' + ((res.data && res.data.error) || res.error || '未知错误'), '检查 roots 是否存在、是否有读取权限');
        const d = res.data;
        // 会话路径账本（R2/L2）：scan 写出的报告候选登记到本会话；后续 clean/organize 只能
        // 使用本会话 scan/report/plan 返回过的路径。A3c 的 stub 不写报告时以返回数据兜底。
        const repForLedger = audit.readJson(audit.reportFile());
        ledger.registerReport(ctx.session, repForLedger || d);
        return {
          ok: true,
          reportFile: d.reportFile,
          mdFile: d.mdFile,
          summary: d.summary,
          category: (d.category || []).slice(0, 15),
          topDirs: (d.topDirs || []).slice(0, 10),
          topFiles: (d.topFiles || []).slice(0, 10),
          junk: (d.junk || []).slice(0, 10),
          suggestionIndex: (d.suggestions || []).map(function (s) {
            return { type: s.type, title: s.title, risk: s.risk, estBytes: s.estBytes, estText: s.estBytes ? fmtBytes(s.estBytes) : null };
          }),
          organizeCounts: d.organizeCounts,
          // v0.22：定向快速垃圾扫描的标记与范围（普通扫描为 undefined）
          quick: d.quick === true ? true : undefined,
          quickScope: d.quickScope || undefined,
          // MFT 概览单独放在顶层，绝不混入 summary/category/junk 等决策字段。
          mftOverview: d.mftOverview || null,
          mftSkippedReason: d.mftSkippedReason || null,
          // T2：报告溯源。必须带 generatedAt/tool（compact 里已有），否则版本号/时间来源失真。
          provenance: require('../report.js').describe(d),
          elapsedMs: d.elapsedMs,
          next: '需要更多细节时调用 disk_report（section=category|topDirs|topFiles|junk|suggestions, offset=…）分页读取；清理/整理/查重都基于本报告。',
          note: '完整报告已写入 reportFile（Markdown 版为 mdFile）。用 disk_report 读细节；清理/整理/查重都基于本报告。',
        };
      },
    },
    {
      name: 'disk_report',
      description: '读取最近一次磁盘扫描报告（只读，不重新扫描）。不传 section 返回精简全貌；传 section 只取该部分，避免整份建议清单撑爆上下文。',
      annotations: { title: '读取扫描报告', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          section: { type: 'string', enum: ['summary', 'category', 'topDirs', 'topFiles', 'junk', 'suggestions', 'ageBuckets', 'quickScope', 'markdown', 'history'], description: '只返回该部分；ageBuckets 为按修改时间的 5 桶年龄分布；quickScope 为定向快速扫描范围（仅 quick 报告）；markdown 返回可读报告全文；history 返回历次扫描的归档清单' },
          limit: { type: 'number', description: '数组类 section 的返回条数上限（默认 15，最大 100）' },
          offset: { type: 'number', description: '数组类 section 的起始下标（默认 0）；配合 nextOffset 分页' },
        },
        required: [],
      },
      handler: async function (args, ctx) {
        const s = args.section;
        const limit = Math.min(MAX_LIST, Math.max(1, Number(args.limit) || 15));
        const offset = Math.max(0, Number(args.offset) || 0);
        function page(arr) {
          const all = Array.isArray(arr) ? arr : [];
          const value = all.slice(offset, offset + limit);
          const consumed = offset + value.length;
          return { value: value, total: all.length, offset: offset, nextOffset: consumed < all.length ? consumed : null };
        }
        if (s === 'history') {
          // T3：报告历史。报告是全局单例、每次扫描覆盖，没有历史就无法回答
          // "昨天那 40 GB 是哪些目录"。这里只回清单（不解压每份报告，那可能几十 MB）。
          // history 不依赖当前报告是否存在，所以放在 readReport 检查之前。
          const items = require('../report.js').listArchives();
          const p = page(items);
          return {
            ok: true,
            section: 'history',
            value: p.value.map(function (it) {
              return { name: it.name, file: it.file, bytes: it.bytes, generatedLocal: it.generatedLocal };
            }),
            total: p.total, offset: p.offset, nextOffset: p.nextOffset,
            note: '历次扫描的归档清单（新→旧）。归档为 gzip，用 CLI `disk-clean report <文件名>` 打开某一份。',
          };
        }
        const rep = readReport();
        if (!rep) return fail('尚无扫描报告', '先调用 disk_scan');
        // 会话路径账本：本会话通过 disk_report 看过的报告，其候选路径可进入后续破坏性工具。
        ledger.registerReport(ctx.session, rep);
        if (s === 'markdown') {
          let text = '';
          try { text = require('fs').readFileSync(audit.mdFile(), 'utf8') } catch (e) { text = '' }
          if (!text) return fail('未找到 Markdown 报告', '重新运行 disk_scan 生成');
          const MAX_MD = 60000;
          return {
            ok: true, markdown: text.slice(0, MAX_MD),
            totalChars: text.length, truncated: text.length > MAX_MD,
            nextHint: text.length > MAX_MD ? '内容超过 ' + MAX_MD + ' 字符已截断；用 CLI `disk-clean report` 查看完整报告' : undefined,
          };
        }
        if (s) {
          // 只看自有字段：s='__proto__'/'constructor' 会命中继承属性（schema enum 不是强制校验）
          if (!Object.prototype.hasOwnProperty.call(rep, s) || rep[s] === undefined) return fail('报告中无此字段：' + s, '可用：summary/category/topDirs/topFiles/junk/suggestions/ageBuckets/quickScope/markdown/history');
          if (Array.isArray(rep[s])) {
            const p = page(rep[s]);
            return { ok: true, section: s, value: p.value, total: p.total, offset: p.offset, nextOffset: p.nextOffset };
          }
          return { ok: true, section: s, value: rep[s] };
        }
        const category = page(rep.category);
        const topDirs = page(rep.topDirs);
        const topFiles = page(rep.topFiles);
        const junk = page(rep.junk);
        const suggestions = page(rep.suggestions);
        return {
          ok: true,
          summary: rep.summary,
          category: category.value,
          topDirs: topDirs.value,
          topFiles: topFiles.value,
          junk: junk.value,
          suggestions: suggestions.value,
          ageBuckets: rep.ageBuckets || [],
          quick: rep.quick === true || undefined,
          quickScope: rep.quickScope || undefined,
          emptyDirCount: (rep.emptyDirSample || []).length,
          organizeCandidateCount: (rep.organizeCandidates || []).length,
          // 渐进式返回：先给概览，调用方再按 section + offset 拉取剩余部分。
          paging: {
            offset: offset, limit: limit,
            total: { category: category.total, topDirs: topDirs.total, topFiles: topFiles.total, junk: junk.total, suggestions: suggestions.total },
            nextOffset: { category: category.nextOffset, topDirs: topDirs.nextOffset, topFiles: topFiles.nextOffset, junk: junk.nextOffset, suggestions: suggestions.nextOffset },
          },
          // T2：这份报告是什么时候、对哪个范围生成的（含"已过期"判断）
          provenance: require('../report.js').describe(rep),
          reportFile: audit.reportFile(),
          mdFile: audit.mdFile(),
        };
      },
    },
    {
      name: 'disk_explain_usage',
      description: '解释最近一次扫描报告里"空间到底被什么占了、哪些能安全释放"（只读，不重新扫描）。与 disk_report 的区别：后者返回原始数组让你自己算，本工具返回**已归并的结论**——占用解释（totalBytes / categories 类别占比与代表路径 / junk 垃圾匹配 / uncategorizedTop 其他）与可释放量分层（reclaim：clean 可清理估算 / irreversible 回收站 / organize 整理 / review 只读提示；按建议类型给出 risk 与 estBytes，并说明估算与实际释放的区别）。用于回答"这 47GB 是什么、能不能删"。所有数字来自现有报告，并附带 provenance（生成时间/范围/是否已过期），**不会**拿旧报告冒充当前磁盘现状。',
      annotations: { title: '解释磁盘占用与可释放量', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          section: { type: 'string', enum: ['all', 'junk', 'stale', 'duplicates', 'uncategorized'], description: '只看某一部分（默认 all）' },
          limit: { type: 'number', description: '每类的代表路径条数（默认 3，最大 20）' },
        },
        required: [],
      },
      handler: async function (args, ctx) {
        const rep = readReport();
        if (!rep) return fail('尚无扫描报告', '先调用 disk_scan（本工具只解释已有报告，不自己扫描）');
        const limit = Math.min(20, Math.max(1, Number(args.limit) || 3));
        const section = args.section || 'all';
        const ALLOWED = ['all', 'junk', 'stale', 'duplicates', 'uncategorized'];
        if (ALLOWED.indexOf(section) < 0) return fail('未知 section：' + String(section), '可用：' + ALLOWED.join(' / '));
        const sum = rep.summary || {};
        const totalBytes = sum.totalBytes || 0;
        if (totalBytes <= 0) return fail('报告里的总大小为 0，无法计算占比', '重新运行 disk_scan');

        const pct = function (b) { return totalBytes ? Number((b / totalBytes * 100).toFixed(2)) : 0; };

        // v0.35.0：可释放量分层。v0.39.0 起单源移到 lib/report.js 的 reclaimBuckets()
        // （内部复用 executiveSummary()/actionForType()），不在这里再手写一份 type→action 映射。
        // 占用解释（totalBytes/categories/junk/uncategorizedTop）与可释放量分开：
        //   clean       可走 disk_clean 的建议（junk-temp/empty-dirs/duplicates/stale-large/old-files）→ 计入 cleanTotal
        //   irreversible 清空回收站（empty-recycle-bin）→ 不可逆，单列且不计入 cleanTotal
        //   organize    整理移动（organize-folders）→ 移动不是删除
        //   review      只读提示/需人工确认（unused-programs/manual-cleanup/created-old/…）→ 不计入可清理量
        const reclaimOf = function (rep) {
          const rb = require('../report.js').reclaimBuckets(rep);
          const map = function (arr) {
            return arr.map(function (s) {
              return {
                type: s.type, title: s.title, risk: s.risk, estBytes: s.estBytes,
                text: (s.estBytes === null) ? null : fmtBytes(s.estBytes),
                pct: (s.estBytes === null) ? null : pct(s.estBytes),
              };
            });
          };
          const cleanTotal = rb.cleanTotal;
          const irreversibleTotal = rb.irreversibleTotal;
          const reviewTotal = rb.reviewTotal;
          return {
            clean: map(rb.clean),
            irreversible: map(rb.irreversible),
            organize: map(rb.organize),
            review: map(rb.review),
            cleanTotal: cleanTotal, cleanTotalText: fmtBytes(cleanTotal),
            irreversibleTotal: irreversibleTotal, irreversibleTotalText: fmtBytes(irreversibleTotal),
            reviewTotal: reviewTotal, reviewTotalText: fmtBytes(reviewTotal),
            note: 'estBytes 是建议级估算（未经本批白名单/安全过滤），不等于实际可释放：执行前用 disk_clean dry-run 查看本批候选与过滤后的逻辑量；执行后 freedBytes 是逻辑减少量（移入回收站不立即释放空间），真正释放看 space.deltaBytes（卷可用空间前后差）。clean 计入 cleanTotal；irreversible（清空回收站）不可逆、单列且不计入 cleanTotal；organize 是移动不是删除；review 是只读提示/需人工确认，不计入可清理量。',
          };
        };

        // 类别 → 代表路径：从 topDirs / topFiles 里挑归属该类的条目。
        // 报告里没有"每个类别对应哪些目录"的直接映射，所以这里按目录名与扩展名做保守匹配，
        // 匹配不到就只给类别汇总（不编造代表路径）。
        const dirs = rep.topDirs || [];
        const files = rep.topFiles || [];
        const catDirHint = {
          '游戏': ['steamapps', 'wegameapps', 'rail_apps', 'epic games', 'riot games'],
          // 目录语境分类是「游戏」，扩展名分类是「游戏资产」（lib/rules.js）——两个标签都要有代表路径提示
          '游戏资产': ['steamapps', 'wegameapps', 'rail_apps', 'epic games', 'riot games'],
          'AI 模型': ['models', 'huggingface', 'hf_cache', 'checkpoints'],
          '应用数据': ['appdata', 'programdata'],
          '备份': ['backup', 'xwechat_files'],
          '临时/缓存': ['temp', 'cache', 'caches'],
          '开发工程': ['node_modules', '.git', 'target', 'dist'],
        };
        const examplesFor = function (label) {
          const hints = catDirHint[label] || [];
          const hit = dirs.filter(function (d) {
            const lp = String(d.path || '').toLowerCase();
            return hints.some(function (h) { return lp.indexOf(h) >= 0; });
          });
          return hit.slice(0, limit).map(function (d) {
            return { path: d.path, bytes: d.bytes, text: fmtBytes(d.bytes) };
          });
        };

        const out = { ok: true, section: section, totalBytes: totalBytes, totalText: fmtBytes(totalBytes) };

        if (section === 'all' || section === 'junk') {
          const cats = (rep.category || []).slice(0, 12).map(function (c) {
            return {
              label: c.label, bytes: c.bytes, text: fmtBytes(c.bytes),
              count: c.count, pct: pct(c.bytes),
              examples: examplesFor(c.label),
            };
          });
          // 垃圾点是"可释放量"最直接的答案：report.junk 每项是 {label, bytes, count}
          const junk = (rep.junk || []).slice(0, 12).map(function (j) {
            return { label: j.label, bytes: j.bytes, text: fmtBytes(j.bytes), count: j.count };
          });
          const junkTotal = (rep.junk || []).reduce(function (a, j) { return a + (j.bytes || 0); }, 0);
          out.categories = cats;
          out.junk = junk;
          out.junkTotal = junkTotal;
          out.junkTotalText = fmtBytes(junkTotal);
          out.junkPct = pct(junkTotal);
          // junkTotal 不是安全可清理量：它汇总 rep.junk（含回收站、Windows.old 与扩展名垃圾），
          // 而 disk_clean junk-temp 只收 JUNK_TEMP_LABELS 中经安全过滤的候选根。
          out.junkTotalNote = 'junkTotal 是报告 junk 段（垃圾匹配）的字节和，含回收站、Windows.old 与扩展名垃圾等，不等于安全可清理量；可清理估算见 reclaim.clean（按建议类型）与 disk_clean dry-run。';
        }

        if (section === 'all' || section === 'stale') {
          // suggestions 里 type=stale-large / created-old 就是"大而旧=可疑"
          const stale = (rep.suggestions || []).filter(function (s) {
            return s.type === 'stale-large' || s.type === 'created-old' || s.type === 'old-files';
          }).map(function (s) {
            return {
              type: s.type, title: s.title, risk: s.risk,
              bytes: s.estBytes || 0, text: fmtBytes(s.estBytes || 0),
              pct: pct(s.estBytes || 0),
              examples: (s.paths || (s.items || []).map(function (i) { return i.path; })).slice(0, limit),
            };
          });
          out.stale = stale;
        }

        if (section === 'all' || section === 'duplicates') {
          const dup = (rep.suggestions || []).filter(function (s) { return s.type === 'duplicates'; }).map(function (s) {
            return {
              risk: s.risk, bytes: s.estBytes || 0, text: fmtBytes(s.estBytes || 0), pct: pct(s.estBytes || 0),
              groupCount: (s.groups || []).length,
              note: s.note,
            };
          });
          out.duplicates = dup;
        }

        if (section === 'all' || section === 'uncategorized') {
          // "其他"是最容易被忽略的占比——必须能看见它是什么
          const uncat = (rep.uncategorizedTop || []).slice(0, limit * 3).map(function (u) {
            return { ext: u.ext, bytes: u.bytes, text: fmtBytes(u.bytes), pct: pct(u.bytes) };
          });
          out.uncategorizedTop = uncat;
        }

        // 可释放量分层只在 all 段输出（子段保持既有语义，兼容旧调用方）
        if (section === 'all') out.reclaim = reclaimOf(rep);

        // 风险分级说明：让调用方（AI）知道"能不能删"的依据是报告自带的 risk，而不是我猜的
        out.riskLegend = {
          low: '低风险：缓存/临时/可重建，删除后程序会自行重建',
          medium: '中风险：可能是重复副本或长期未用，删除前建议确认是否还需要',
          high: '高风险：可能影响已安装程序或数据，建议先移动而非删除',
          'high-irreversible': '不可逆：如清空回收站，永久删除',
        };
        out.provenance = require('../report.js').describe(rep);
        out.note = '所有数字来自本报告（不重新扫描）。报告超过 24 小时会由 provenance 标出，此时结果可能已不是当前磁盘现状——重新 disk_scan 更可靠。';
        return out;
      },
    },
    {
      name: 'disk_safety_check',
      description: '判断一组路径是否可安全操作（只读）：逐条给出是否受保护、受保护原因、是否在 OneDrive 等云同步目录、是否命中只读保留对象/扫描排除项/扫描范围外/备份树、是否落在临时/缓存目录。用于任何删除/移动之前的自检——**不新增任何安全规则**，判定直接复用执行侧同一套 lib/guard.js 与 lib/safety.js（checkPath），所以这里的结论与实际执行时的闸门一致。扫描根与排除项可显式传 roots/excludes；省略时取最近一次报告的 summary.roots / summary.excludes（clean 实际使用的就是这两项），两者都没有时不做扫描根归属限制。',
      annotations: { title: '路径安全自检', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          paths: { type: 'array', items: { type: 'string' }, description: '要检查的绝对路径列表（文件或目录均可）' },
          roots: { type: 'array', items: { type: 'string' }, description: '可选：扫描根列表（省略则用最近报告的 summary.roots）' },
          excludes: { type: 'array', items: { type: 'string' }, description: '可选：扫描排除/保留前缀（省略则用最近报告的 summary.excludes）' },
        },
        required: ['paths'],
      },
      handler: async function (args) {
        const list = Array.isArray(args.paths) ? args.paths.filter(Boolean) : [];
        if (list.length === 0) return fail('paths 为空', '传入至少一个绝对路径，如 ["C:\\\\Users\\\\me\\\\Downloads"]');
        if (list.length > MAX_LIST) return fail('一次最多检查 ' + MAX_LIST + ' 个路径', '分批调用');

        // v0.41.0：与 clean/organize/dedup 的实际闸门对齐——除受保护/云同步外，还判
        // 只读保留对象/扫描排除项/扫描根归属/备份树（lib/safety.js checkPath，执行侧同一实现）。
        const rep = readReport();
        const roots = Array.isArray(args.roots) ? args.roots.filter(Boolean)
          : ((rep && rep.summary && Array.isArray(rep.summary.roots)) ? rep.summary.roots : []);
        const excludes = Array.isArray(args.excludes) ? args.excludes.filter(Boolean)
          : ((rep && rep.summary && Array.isArray(rep.summary.excludes)) ? rep.summary.excludes : []);
        const ctx = safety.makeContext({ roots: roots, excludes: excludes });

        // guard 的判定入参一律是小写路径（与 clean/organize/dedup 调用方式一致）。
        // 用 guard.protectedHits 而不是再抄一份 16 段名单（抄本会与单源漂移）。
        const results = list.map(function (p) {
          const lp = String(p).toLowerCase();
          const canon = guard.canonKey(p);
          const protectedPath = guard.isProtectedPath(lp) || guard.isProtectedPath(canon);
          const cloud = guard.isCloudSyncPath(lp) || guard.isCloudSyncPath(canon);
          const temp = guard.hasTempSegment(lp);
          const gate = safety.checkPath(p, ctx, undefined);
          const deniedKind = gate.denied ? gate.kind : null;
          // 受保护原因：从 guard 的命中结果里取，与执行闸门使用同一套匹配逻辑
          let reason = null;
          if (protectedPath) {
            const hits = guard.protectedHits(lp).concat(guard.protectedHits(canon))
              .filter(function (v, i, a) { return a.indexOf(v) === i; });
            reason = hits.length ? '命中受保护段：' + hits.join(', ') : '落在受保护路径内';
          }
          if (cloud) reason = (reason ? reason + '；' : '') + '位于 OneDrive 等云同步目录（哈希会触发云端下载，删除会同步影响云端）';
          if (gate.denied && !protectedPath && !cloud) reason = gate.reason;
          return {
            path: p,
            safe: !protectedPath && !cloud && !gate.denied,
            protected: protectedPath,
            cloudSync: cloud,
            excluded: deniedKind === 'excluded',
            readonly: deniedKind === 'readonly',
            outsideRoots: deniedKind === 'outside-roots',
            backup: deniedKind === 'backup',
            gate: deniedKind,
            tempLike: temp,
            reason: reason,
            verdict: protectedPath ? 'blocked'
              : cloud ? 'blocked-cloud'
                : deniedKind ? 'blocked-gate'
                  : temp ? 'temp-reseedable'
                    : 'allowed',
          };
        });

        return {
          ok: true,
          checked: results.length,
          allSafe: results.every(function (r) { return r.safe; }),
          gates: {
            roots: roots.length,
            excludes: excludes.length,
            rootsFrom: Array.isArray(args.roots) ? 'args' : (rep ? 'report' : 'none'),
          },
          results: results,
          legend: {
            blocked: '受保护路径，clean/organize/dedup 都会拒绝操作',
            'blocked-cloud': '云同步目录，破坏性操作整体排除',
            'blocked-gate': '被安全闸门拒绝（只读保留对象 / 扫描排除项 / 扫描范围外 / 备份树）',
            'temp-reseedable': '临时/缓存路径：可以删，但程序会重新生成（不是"永久释放"）',
            allowed: '未命中任何保护规则；仍需你自行确认业务上是否真的不需要',
          },
          note: '本工具只回答"闸门会不会拦"，不回答"业务上该不该删"。allowed ≠ 建议删除。',
        };
      },
    },
    {
      name: 'disk_drives',
      description: '列出本地盘符与真实容量（总/已用/可用/使用率）。容量来自卷文件系统统计，与资源管理器一致（不受目录块数误读影响）。',
      annotations: { title: '列出盘符与容量', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {}, required: [] },
      handler: async function () {
        const drives = listDrives();
        if (!drives.length) return fail('未发现任何本地盘', '确认系统至少有一个可访问卷');
        return { ok: true, count: drives.length, drives: drives };
      },
    },
    {
      name: 'disk_clean',
      description: '清理垃圾。type=junk-temp（临时/缓存）/empty-dirs（空文件夹）/duplicates（重复文件多余副本）/stale-large（陈旧大文件）/old-files（老旧文件）这五类是把文件移入回收站、可恢复；type=recycle-bin 是清空回收站、永久删除不可恢复。olderThan（如 24h / 7d / 30d / 1y；仅 junk-temp / stale-large / old-files）只清理早于该年龄的项：stale-large/old-files 按文件时间过滤，junk-temp 按候选根的子项子树年龄展开（子树全部够旧才收），结果仍走同样的白名单/guard/账本校验；确认时须原样传回同一 olderThan。默认 dry-run 只预览并回报真实条目数，同时返回 confirmToken；执行必须传 confirm:true + 该 confirmToken（原样传回 type/paths/olderThan/cursor），token 一次性、10 分钟过期、绑定本次报告与年龄阈值（cutoff）。单批最多 500 项：候选超过 500 时返回 truncated:true、remaining 与 nextCursor，下一次 dry-run 传 cursor=nextCursor 继续下一批（cursor 同样进 token 绑定）。paths 省略时自动从最近报告的建议清单提取；所有路径都经白名单 + 系统目录/云同步校验，清单外路径一律拒绝（不会静默跳过）。R2 会话路径约束：路径还必须来自本会话 disk_scan / disk_report 返回过的报告候选，跨会话或自造路径会被拒绝。',
      annotations: { title: '清理垃圾（默认 dry-run）', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: CLEAN_TYPES, description: '清理类型' },
          paths: { type: 'array', items: { type: 'string' }, description: '要清理的绝对路径（省略则按类型从最近报告提取）' },
          olderThan: { type: 'string', description: '只清理早于该年龄的项（如 24h / 7d / 30d / 1y）；仅 junk-temp / stale-large / old-files 支持' },
          cursor: { type: 'string', description: '续跑游标：上一次 dry-run/执行返回的 nextCursor；省略表示从第一批开始' },
          confirm: { type: 'boolean', description: 'true=真正执行；省略或 false=仅预览（dry-run）' },
          confirmToken: { type: 'string', description: 'dry-run 返回的一次性确认 token；confirm:true 时必填' },
        },
        required: ['type'],
      },
      handler: async function (args, ctx) {
        const type = String(args.type || '');
        if (CLEAN_TYPES.indexOf(type) < 0) return fail('未知清理类型：' + type, '可用：' + CLEAN_TYPES.join(' / '));
        if (!ctx || !ctx.session) return fail('缺少 MCP 会话上下文', '通过 MCP server 调用本工具');
        const olderThanRaw = (args.olderThan !== undefined && args.olderThan !== null && args.olderThan !== '') ? String(args.olderThan) : null;
        let olderThanMs = null;
        if (olderThanRaw !== null) {
          olderThanMs = require('../age.js').parseDuration(olderThanRaw);
          if (olderThanMs === null) return fail('不支持的年龄格式：' + olderThanRaw, '示例：24h / 7d / 2w / 1y');
        }
        const cursorRaw = (args.cursor !== undefined && args.cursor !== null && args.cursor !== '') ? String(args.cursor) : null;
        toolProgress(ctx, 0, undefined, 'clean: ' + type + ' starting');
        const rep = readReport();
        // 清空回收站不需要报告（clean.validate 也不依赖它）。
        if (!rep && type !== 'recycle-bin') return fail('尚无扫描报告', '先调用 disk_scan');
        let paths = Array.isArray(args.paths) ? args.paths.filter(Boolean) : [];
        if (!paths.length && type !== 'recycle-bin') paths = pathsFor(type, rep);
        if (!paths.length && type !== 'recycle-bin') {
          return fail('既没有传 paths，也没能从最近报告中提取到 ' + type + ' 候选', '先 disk_scan（suggest=true），或显式传 paths');
        }
        const dryRun = args.confirm !== true;
        // confirm 先做不消耗 token 的 peek：取回 dry-run 绑定的 cutoffMs 按同一阈值复算展开；
        // 真正的 token 校验/消费放在会话账本校验之后（账本拒绝不白耗一次性 token）。
        let pk = null;
        if (!dryRun) {
          pk = token.peek(ctx.session, String(args.confirmToken || ''), {
            tool: 'disk_clean', action: 'clean', report: reportFingerprint(),
          });
          if (!pk.ok) return fail(pk.reason, pk.hint);
        }
        const planOpts = planOptsForClean(args, pk ? pk.record : null);
        const cleanLib = require('../clean.js');
        let cv = null;
        let effectivePaths = paths;
        // B 整改：回收站同样产出计划（含回收站快照指纹），与普通清理一起绑定确认范围。
        cv = cleanLib.buildPlan(type, type === 'recycle-bin' ? [] : paths, rep, planOpts);
        effectivePaths = type === 'recycle-bin' ? [] : (cv.ok ? cv.paths : paths);
        // 会话路径约束（R2/L2）：guard/白名单校验通过的路径还必须来自本会话见过的报告候选
        // （disk_scan / disk_report 已把候选写入 session 账本）。校验不通过的路径保持原有
        // guard/白名单错误（交给 worker 返回），只在“白名单通过但本会话没见过”时拒绝。
        // olderThan 模式：只校验输入候选（来自报告/调用方）；展开出的具体路径服务端校验后登记。
        // 顺序必须在 token.consume 之前：账本拒绝不消耗一次性 token。
        if (type !== 'recycle-bin' && cv && cv.ok) {
          const checkPaths = olderThanRaw !== null ? paths : cv.paths;
          const miss = ledger.missing(ctx.session, checkPaths);
          if (miss.length) {
            return fail('路径不在本会话已见的扫描/报告候选中：' + miss.slice(0, 3).join(', ') +
              (miss.length > 3 ? ' 等 ' + miss.length + ' 项' : ''),
              '先在本会话 disk_scan 或 disk_report 查看候选（或经 disk_organize cmd=plan、disk_dedup cmd=scan 返回），再原样传入');
          }
          if (olderThanRaw !== null) ledger.registerPaths(ctx.session, cv.paths);
        }
        // B 整改：确认前先比对 dry-run 绑定的计划指纹（对象身份/回收站快照/报告候选）。
        // 变化 → 拒绝并要求重新预览；这一步在 consume 之前，不消耗 token 也不执行任何写。
        const recordedPlanId = (pk && pk.record && pk.record.data) ? pk.record.data.planId : null;
        if (!dryRun && cv && cv.ok && recordedPlanId && recordedPlanId !== cv.planId) {
          return fail('预览后参数/对象或范围不匹配（计划指纹已变化：文件被改写/增删、目录内容变化、回收站增项或报告变化），需要重新预览后再确认',
            '重新以 confirm 省略（dry-run）调用 disk_clean，核对新的清单');
        }
        if (!dryRun) {
          // 两阶段：token 由上一次 dry-run 签发，绑定 type/paths/olderThan/cursor/报告指纹/计划指纹。
          const tok = token.consume(ctx.session, String(args.confirmToken || ''), {
            tool: 'disk_clean', action: 'clean',
            payload: { type: type, paths: token.normalizePaths(effectivePaths), olderThanMs: olderThanMs, cursor: cursorRaw, planId: cv && cv.ok ? cv.planId : recordedPlanId },
            report: reportFingerprint(),
          });
          if (!tok.ok) return fail(tok.reason, tok.hint);
        }
        if (!cv || !cv.ok) return fail((cv && cv.error) || '清理计划无效');
        // R3：清理执行（含预览）放子进程，MCP 进程保持响应；mutating 任务不可硬杀。
        // token 校验已在父进程完成；子进程只执行已验证的内容（附 cutoffMs 与计划指纹，不重算阈值）。
        const runPaths = (cv && cv.ok) ? cv.paths : paths;
        const taskArgs = { type: type, paths: runPaths, dryRun: dryRun, olderThan: olderThanRaw || undefined, reportPath: audit.reportFile() };
        if (cv && cv.ok && typeof cv.cutoffMs === 'number') taskArgs.cutoffMs = cv.cutoffMs;
        if (cursorRaw !== null) taskArgs.cursor = cursorRaw;
        if (cv && cv.ok && cv.planId) { taskArgs.expectedPlanId = cv.planId; taskArgs.inputPaths = type === 'recycle-bin' ? [] : paths; }
        const r = await taskRunner.runTask('clean', taskArgs, taskOpts(ctx));
        // v0.41.0：partial/unknown 即使 ok:false 也要落到下面的结构化分支（msg/resultFields/moreMeta），
        // 旧实现这里直接 return r，使 partial 分支对 ok:false 不可达、丢失结构化错误与收据字段。
        const isPartialOutcome = !!(r && (r.partial || r.outcome === 'partial' || r.outcome === 'unknown'));
        if (!r || (!r.ok && !isPartialOutcome)) return r || { ok: false, error: '清理失败' };
        const tokData = (pk && pk.record && pk.record.data) ? pk.record.data : {};
        if (r.dryRun) {
          const effective = (cv && cv.ok) ? cv.paths : (r.paths || paths);
          const planMeta = (cv && cv.ok) ? cv : null;
          const nextCursor = (planMeta ? planMeta.nextCursor : r.nextCursor) || null;
          const remaining = planMeta ? (planMeta.remaining || 0) : (r.remaining || 0);
          const totalCount = planMeta ? (planMeta.totalCount || effective.length) : (r.totalCount || effective.length);
          const estBytes = planMeta ? planMeta.estBytes : r.estBytes;
          const truncated = !!(planMeta ? planMeta.truncated : r.truncated);
          const shown = effective.slice(0, MAX_LIST);
          return {
            ok: true, dryRun: true, type: type,
            olderThan: olderThanRaw || undefined,
            cursor: cursorRaw || undefined,
            paths: shown,
            pathCount: effective.length,
            totalCount: totalCount,
            remaining: remaining,
            truncated: truncated,
            nextCursor: nextCursor || undefined,
            estPartial: planMeta ? !!planMeta.estPartial : !!r.estPartial,
            pathsTruncated: effective.length > shown.length,
            pathsNote: effective.length > shown.length
              ? ('仅展示前 ' + shown.length + ' 条，共 ' + effective.length + ' 条；confirmToken 绑定并授权全部 ' + effective.length + ' 条')
              : undefined,
            estBytes: estBytes, estText: estBytes ? fmtBytes(estBytes) : null,
            itemCount: r.itemCount, irreversible: !!r.irreversible,
            planId: planMeta ? planMeta.planId : (r.planId || undefined),
            space: { status: 'unknown', reason: '未执行，无卷可用空间变化可测' },
            note: planMeta ? cleanLib.planDryRunNote(planMeta) : r.note,
            confirmToken: token.issue(ctx.session, {
              tool: 'disk_clean', action: 'clean',
              payload: { type: type, paths: token.normalizePaths(effective), olderThanMs: olderThanMs, cursor: cursorRaw, planId: planMeta ? planMeta.planId : (r.planId || null) },
              data: {
                paths: effective,
                cutoffMs: (planMeta && typeof planMeta.cutoffMs === 'number') ? planMeta.cutoffMs : null,
                cursor: cursorRaw,
                nextCursor: nextCursor || null,
                remaining: remaining,
                planId: planMeta ? planMeta.planId : (r.planId || null),
              },
              report: reportFingerprint(),
            }),
            next: '确认无误后以 confirm:true + 上面的 confirmToken 再次调用同一工具执行：paths 可省略（服务端按当前报告重新提取，必须与预览一致），或原样传回全部路径；用了 olderThan 时须传回同一 olderThan；用了 cursor 时须传回同一 cursor' +
              (nextCursor ? '；本批完成后可用返回的 nextCursor 作为 cursor 参数重新 dry-run 继续下一批' : ''),
          };
        }
        const nextCursor = tokData.nextCursor || r.nextCursor || null;
        const remaining = (typeof tokData.remaining === 'number') ? tokData.remaining : (r.remaining || 0);
        const moreMeta = {
          cursor: cursorRaw || undefined,
          nextCursor: nextCursor || undefined,
          remaining: remaining,
          truncated: !!(nextCursor || remaining > 0),
        };
        // 评审 B4：部分成功必须以 isError 上报。只返回 ok:true 的话，模型会照返回值
        // 复述"清理完成"，而实际上有项目因被占用/权限不足被静默跳过（提示词铁律 24：
        // AI 直接照返回值复述结论，所以"没全做完"绝不能伪装成 ok）。
        // R9（v0.31.0）：共享收据字段单源（lib/clean.js resultReceipt），不再在此手抄字段映射。
        const resultFields = cleanLib.resultReceipt(r, cv && cv.planId);
        if (r.partial || r.outcome === 'partial' || r.outcome === 'unknown') {
          const msg = '部分完成：' + (r.note || r.error || ('仅 ' + r.executed + '/' + r.total + ' 项成功')) +
            '。只对返回的 failedPaths/retryPaths 重新预览后重试；不可逆动作（recycle-bin）须重新预览确认全部范围。';
          // 返回普通结果对象（ok:false），由 MCP server 统一包成 isError + JSON 文本；
          // 旧实现自己塞 content 数组，server 又 stringify 一次，客户端看到嵌套 JSON。
          return Object.assign({
            ok: false, partial: true, error: msg, type: type,
            executed: r.executed, total: r.total,
            freedBytes: r.freedBytes, freedText: r.freedBytes ? fmtBytes(r.freedBytes) : null,
            rollbackHint: type === 'recycle-bin' ? '此操作不可恢复；请重新检查回收站状态' : '已成功的项可调用 disk_recycle cmd=list 查看并 cmd=restore 恢复；失败项已列在 failedPaths',
          }, resultFields, moreMeta);
        }
        if (!r.ok) {
          return Object.assign({ ok: false, error: r.error || '清理失败', type: type }, resultFields, moreMeta);
        }
        if (r.recoveryUnverified) {
          return Object.assign({
            ok: false, recoveryUnverified: true, type: type, executed: r.executed, total: r.total,
            error: '清理已执行，但无法确认已移入回收站（可能已永久删除）：' + (r.note || ''),
            freedBytes: r.freedBytes, freedText: r.freedBytes ? fmtBytes(r.freedBytes) : null,
            rollbackHint: '无法确认这些项在回收站中；请在资源管理器检查或使用审计记录核对',
          }, resultFields, moreMeta);
        }
        return Object.assign({
          ok: true, type: type, executed: r.executed, total: r.total, noop: r.noop,
          freedBytes: r.freedBytes, freedText: r.freedBytes ? fmtBytes(r.freedBytes) : null,
          itemCount: r.itemCount,
          escapedWhitelist: r.escapedWhitelist,
          note: r.note,
          rollbackHint: type === 'recycle-bin' ? '此操作不可恢复' : '可调用 disk_recycle cmd=list 查看并 cmd=restore 恢复',
        }, resultFields, moreMeta, nextCursor ? { next: '本批已完成；还有 ' + remaining + ' 项未处理，可用 cursor: nextCursor 再次 dry-run 继续（需新的 confirmToken）' } : {});
      },
    },
    {
      name: 'disk_organize',
      description: '整理散落目录（把装错位置的目录/文件移进 <盘>:\\整理区\\<分类>\\，不删除）。cmd=plan 生成计划（只读；includeProgram=true 会追加程序/游戏目录，风险高且会自动重写快捷方式）并返回 confirmToken；cmd=apply 执行（需 confirm:true + confirmToken，可回滚）；cmd=rollback 回滚最后一批（需 confirm:true + confirmToken，含快捷方式还原）。R2 会话路径约束：apply 的 items 必须来自本会话 plan 返回过的路径，自造路径被拒绝。',
      annotations: { title: '整理散落目录', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          cmd: { type: 'string', enum: ['plan', 'apply', 'rollback'], description: '操作命令' },
          includeProgram: { type: 'boolean', description: 'cmd=plan：是否包含程序/游戏目录（默认 false）' },
          items: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'cmd=apply：计划项数组（原样取自 plan 输出的 items）' },
          confirm: { type: 'boolean', description: 'apply / rollback 需 true 才执行' },
          confirmToken: { type: 'string', description: 'plan 或 dry-run 返回的一次性确认 token；confirm:true 时必填' },
        },
        required: ['cmd'],
      },
      handler: async function (args, ctx) {
        const cmd = String(args.cmd || '');
        if (!ctx || !ctx.session) return fail('缺少 MCP 会话上下文', '通过 MCP server 调用本工具');
        toolProgress(ctx, 0, undefined, 'organize: ' + cmd + ' starting');
        const rep = readReport();
        if (cmd === 'plan') {
          if (!rep) return fail('尚无扫描报告', '先调用 disk_scan（suggest=true 才会产生整理候选）');
          const r = await organize.plan({ reportFile: audit.reportFile(), includeProgram: !!args.includeProgram });
          if (!r.ok) return r;
          const items = r.items || [];
          // 会话路径账本：plan 返回的 src/dst 才是 apply 可接受的路径来源。
          ledger.registerOrganizeItems(ctx.session, items);
          return {
            ok: true, itemCount: items.length, totalBytes: r.totalBytes,
            totalText: r.totalBytes ? fmtBytes(r.totalBytes) : null,
            dirCount: r.dirCount, fileCount: r.fileCount, programCount: r.programCount,
            items: items,
            note: r.note,
            confirmToken: token.issue(ctx.session, {
              tool: 'disk_organize', action: 'apply',
              payload: { items: items }, data: { items: items },
              report: reportFingerprint(),
            }),
            next: '核对后将 items 原样交给 disk_organize cmd=apply confirm=true + confirmToken 执行（可 rollback 回滚）',
          };
        }
        if (cmd === 'apply') {
          const items = Array.isArray(args.items) ? args.items : [];
          if (!items.length) return fail('缺少 items', '先调用 disk_organize cmd=plan 取得计划项');
          const roots = rootsOf(rep);
          const itemPaths = [];
          for (const it of items) {
            if (it && typeof it === 'object') { if (it.src) itemPaths.push(it.src); if (it.dst) itemPaths.push(it.dst); }
          }
          if (args.confirm !== true) {
            const miss = ledger.missing(ctx.session, itemPaths);
            if (miss.length) {
              return fail('整理项不在本会话已见的 plan/scan 候选中：' + miss.slice(0, 3).join(', ') +
                (miss.length > 3 ? ' 等 ' + miss.length + ' 项' : ''),
                '先 disk_organize cmd=plan（或 disk_scan）并把返回的 items 原样传回');
            }
            const r = await organize.apply(items, { roots: roots, dryRun: true });
            if (!r.ok) return r;
            return Object.assign({}, r, {
              confirmToken: token.issue(ctx.session, {
                tool: 'disk_organize', action: 'apply',
                payload: { items: items }, data: { items: items },
                report: reportFingerprint(),
              }),
              next: '确认后用 confirm=true + confirmToken 执行',
            });
          }
          // v0.41.0：账本校验放在 token.consume 之前（账本拒绝不消耗一次性 token）；
          // 先用不消费的 peek 校验 token 本身，保持“无 token / token 失效”报错优先。
          const pkOrg = token.peek(ctx.session, String(args.confirmToken || ''), {
            tool: 'disk_organize', action: 'apply', report: reportFingerprint(),
          });
          if (!pkOrg.ok) return fail(pkOrg.reason, pkOrg.hint);
          const missExec = ledger.missing(ctx.session, itemPaths);
          if (missExec.length) {
            return fail('整理项不在本会话已见的 plan/scan 候选中：' + missExec.slice(0, 3).join(', ') +
              (missExec.length > 3 ? ' 等 ' + missExec.length + ' 项' : ''),
              '先 disk_organize cmd=plan（或 disk_scan）并把返回的 items 原样传回');
          }
          const tok = token.consume(ctx.session, String(args.confirmToken || ''), {
            tool: 'disk_organize', action: 'apply',
            payload: { items: items }, report: reportFingerprint(),
          });
          if (!tok.ok) return fail(tok.reason, tok.hint);
          const r = await taskRunner.runTask('organizeApply', { items: tok.record.data.items, roots: roots }, taskOpts(ctx));
          if (r.ok) r.rollbackHint = '可调用 disk_organize cmd=rollback confirm=true 回滚最后一批';
          return r;
        }
        if (cmd === 'rollback') {
          if (args.confirm !== true) {
            const r = await organize.rollback({ dryRun: true });
            if (!r.ok) return r;
            return Object.assign({}, r, {
              confirmToken: token.issue(ctx.session, {
                tool: 'disk_organize', action: 'rollback',
                // 绑定批次摘要，而不是条数：条数相同、内容不同的另一批不能被旧 token 授权。
                payload: { batch: r.batch }, data: null,
                report: reportFingerprint(),
              }),
              next: '确认后用 confirm=true + confirmToken 回滚',
            });
          }
          // 先 unpreview 当前最后一批：token 只对"预览过的那一批"有效。
          const pre = await organize.rollback({ dryRun: true });
          if (!pre.ok) return pre;
          const tok = token.consume(ctx.session, String(args.confirmToken || ''), {
            tool: 'disk_organize', action: 'rollback',
            payload: { batch: pre.batch }, report: reportFingerprint(),
          });
          if (!tok.ok) return fail(tok.reason, tok.hint);
          // 执行时再次核对批次摘要（consume 到执行之间仍有极小窗口）。
          const rr = await taskRunner.runTask('organizeRollback', { expectBatch: pre.batch }, taskOpts(ctx));
          return rr || { ok: false, error: '整理回滚失败' };
        }
        return fail('未知命令：' + cmd, '可用：plan / apply / rollback');
      },
    },
    {
      name: 'disk_dedup',
      description: '重复文件处理。cmd=scan 按大小→头尾哈希→（小文件）全哈希查重，自动跳过系统/程序目录与 OneDrive 云同步目录，默认只看 ≥1MB 文件，并返回 confirmToken；cmd=hardlink 把每组重复合并为硬链接（保留每组第一个文件，其余转硬链接指向它，省空间、内容等价，需 confirm:true + confirmToken）；cmd=rollback 把上次合并的硬链接还原为独立副本（需 confirm:true + confirmToken）。R2 会话路径约束：hardlink 的 groups 必须来自本会话 cmd=scan 返回过的路径，自造路径被拒绝。',
      annotations: { title: '重复文件查重与硬链接合并', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          cmd: { type: 'string', enum: ['scan', 'hardlink', 'rollback'], description: '操作命令' },
          roots: { type: 'array', items: { type: 'string' }, description: 'cmd=scan：扫描根（省略则用最近报告的扫描范围）' },
          minBytes: { type: 'number', description: 'cmd=scan：重复候选最小字节（默认 1MB）' },
          groups: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'cmd=hardlink：重复组数组（原样取自 scan 输出的 groups）' },
          confirm: { type: 'boolean', description: 'hardlink / rollback 需 true 才执行' },
          confirmToken: { type: 'string', description: 'scan 或 dry-run 返回的一次性确认 token；confirm:true 时必填' },
        },
        required: ['cmd'],
      },
      handler: async function (args, ctx) {
        const cmd = String(args.cmd || '');
        if (!ctx || !ctx.session) return fail('缺少 MCP 会话上下文', '通过 MCP server 调用本工具');
        toolProgress(ctx, 0, undefined, 'dedup: ' + cmd + ' starting');
        if (cmd === 'scan') {
          const rep = readReport();
          const roots = Array.isArray(args.roots) ? args.roots.filter(Boolean) : [];
          let scanRoots = roots.length ? roots : rootsOf(rep);
          if (!scanRoots.length) return fail('缺少 roots，且最近报告里没有扫描范围', '传入 roots，或先 disk_scan');
          const drivesLib = require('../drives.js');
          scanRoots = scanRoots.map(function (r) { return drivesLib.normalizeRoot(r); });
          // 根不可访问时必须报错：否则会静默返回“0 组重复”，被误读成“没有重复文件”
          const fsLib = require('fs');
          const missing = scanRoots.filter(function (r) { try { return !fsLib.existsSync(r) } catch (e) { return true } });
          const usable = scanRoots.filter(function (r) { return missing.indexOf(r) < 0 });
          if (!usable.length) return fail('扫描根全部不可访问：' + missing.join(', '), '检查盘符/路径是否存在且可读');
          const minBytes = Number(args.minBytes) > 0 ? Number(args.minBytes) : undefined;
          const r = await dedup.scan(usable, { minBytes: minBytes });
          if (!r.ok) return r;
          const groups = (r.groups || []).map(function (g) {
            return { size: g.size, sizeText: fmtBytes(g.size), approx: !!g.approx, files: g.files, removable: g.files.slice(1).map(function (f) { return f.path }),
              volumes: g.volumes, crossVolume: !!g.crossVolume };
          });
          const tokenGroups = normalizeDedupGroups(groups.slice(0, 50).filter(function (g) { return g.approx !== true && g.crossVolume !== true; }));
          // 会话路径账本：scan 返回的重复组文件路径是后续 hardlink 的合法来源。
          ledger.registerGroups(ctx.session, groups);
          return {
            ok: true, roots: usable,
            rootsMissing: missing.length ? missing : undefined,
            rootsSkipped: (r.skippedRoots && r.skippedRoots.length) ? r.skippedRoots : undefined,
            groupCount: groups.length,
            scannedFiles: r.scannedFiles,
            totalSaveBytes: r.totalSaveBytes, totalSaveText: fmtBytes(r.totalSaveBytes),
            crossVolumeGroups: r.crossVolumeGroups, crossVolumeBytes: r.crossVolumeBytes,
            crossVolumeText: r.crossVolumeBytes ? fmtBytes(r.crossVolumeBytes) : null,
            sameVolumeSaveBytes: r.sameVolumeSaveBytes,
            note: r.crossVolumeGroups ? ('其中 ' + r.crossVolumeGroups + ' 组跨卷重复（' + fmtBytes(r.crossVolumeBytes) + '）：硬链接只能同卷，仅报告；可人工移盘后再合并') : undefined,
            elapsedMs: r.elapsedMs,
            groups: groups.slice(0, 50),
            truncated: groups.length > 50,
            confirmToken: token.issue(ctx.session, {
              tool: 'disk_dedup', action: 'hardlink',
              payload: { groups: tokenGroups }, data: { groups: tokenGroups },
              report: reportFingerprint(),
            }),
            next: '两种处理方式：① disk_clean type=duplicates（把多余副本移入回收站，推荐）② disk_dedup cmd=hardlink confirm=true + confirmToken（合并为硬链接，保留全部路径；token 只覆盖上面返回的前 50 组中的精确组）',
          };
        }
        if (cmd === 'hardlink') {
          const groups = Array.isArray(args.groups) ? args.groups : [];
          if (!groups.length) return fail('缺少 groups', '先 disk_dedup cmd=scan 取得重复组');
          // 评审 A1：approx 组（>32MB 仅 head+tail 抽样）不得合并为硬链接。
          // 这里显式分流，让模型看到"为什么这些组不能合并、该改用什么"，
          // 而不是把它们混进 normalized 后被底层静默拒绝。
          const approxGroups = groups.filter(function (g) { return g && g.approx === true; });
          const exactGroups = groups.filter(function (g) { return g && g.approx !== true; });
          const normalized = normalizeDedupGroups(exactGroups);
          const approxNote = approxGroups.length
            ? { approxGroupsRejected: approxGroups.length, approxReason: '这些组仅经 head+tail 各 64KB 抽样比对（approx=true），大文件内容可能不同；建立硬链接会造成不可逆的内容损坏。请改用 disk_clean type=duplicates（移入回收站，可恢复）。' }
            : null;
          if (!normalized.length) {
            if (approxNote) {
              return { ok: false, error: '没有可安全合并的组：' + approxGroups.length + ' 组是近似组（approx=true）', hint: approxNote.approxReason };
            }
            return fail('groups 里没有可合并的组（每组需含 >1 个文件）');
          }
          // 服务端内容校验：调用方传入的 groups 不被信任。dry-run 就做全量哈希核对，
          // 任何一组不是"存在、同大小、≤32MB、内容完全一致"的文件都直接拒绝，
          // 不给任何一组签发 token（token 只绑定服务端验证过的计划）。
          const badGroups = [];
          for (const g of normalized) {
            const v = dedup.validateGroupForHardlink(g);
            if (!v.ok) badGroups.push(v.error);
          }
          if (badGroups.length) {
            return {
              ok: false,
              error: 'groups 未通过内容/安全校验（' + badGroups.length + '/' + normalized.length + ' 组）：' + badGroups[0],
              hint: '只有经服务端全量哈希确认相同的文件才可合并；请重新 disk_dedup cmd=scan 并原样传回 groups',
            };
          }
          const groupPaths = [];
          for (const g of normalized) for (const f of g.files) groupPaths.push(f.path);
          if (args.confirm !== true) {
            // 会话路径约束（R2/L2）：内容校验通过后，路径还必须来自本会话 disk_dedup cmd=scan 的结果。
            const miss = ledger.missing(ctx.session, groupPaths);
            if (miss.length) {
              return fail('硬链接组包含本会话 disk_dedup cmd=scan 未返回过的路径：' + miss.slice(0, 3).join(', ') +
                (miss.length > 3 ? ' 等 ' + miss.length + ' 项' : ''),
                '先 disk_dedup cmd=scan 并把返回的 groups 原样传回');
            }
            const wouldSave = normalized.reduce(function (a, g) { return a + (g.size || 0) * (g.files.length - 1) }, 0);
            return { ok: true, dryRun: true, groups: normalized.length, approxGroupsRejected: approxNote ? approxNote.approxGroupsRejected : 0, approxReason: approxNote ? approxNote.approxReason : undefined, wouldSaveBytes: wouldSave, wouldSaveText: fmtBytes(wouldSave), confirmToken: token.issue(ctx.session, { tool: 'disk_dedup', action: 'hardlink', payload: { groups: normalized }, data: { groups: normalized }, report: reportFingerprint() }), note: 'dry-run：传 confirm:true + confirmToken 才合并为硬链接（可 rollback 回滚）' };
          }
          // v0.41.0：账本校验放在 token.consume 之前（账本拒绝不消耗一次性 token）；
          // 先用不消费的 peek 校验 token 本身，保持“无 token / token 失效”报错优先。
          const pkDedup = token.peek(ctx.session, String(args.confirmToken || ''), {
            tool: 'disk_dedup', action: 'hardlink', report: reportFingerprint(),
          });
          if (!pkDedup.ok) return fail(pkDedup.reason, pkDedup.hint);
          const missExec = ledger.missing(ctx.session, groupPaths);
          if (missExec.length) {
            return fail('硬链接组包含本会话 disk_dedup cmd=scan 未返回过的路径：' + missExec.slice(0, 3).join(', ') +
              (missExec.length > 3 ? ' 等 ' + missExec.length + ' 项' : ''),
              '先 disk_dedup cmd=scan 并把返回的 groups 原样传回');
          }
          const tok = token.consume(ctx.session, String(args.confirmToken || ''), {
            tool: 'disk_dedup', action: 'hardlink',
            payload: { groups: normalized }, report: reportFingerprint(),
          });
          if (!tok.ok) return fail(tok.reason, tok.hint);
          const execGroups = tok.record.data.groups;
          // R3：真实合并放子进程（逐组落盘回滚记录）；不可硬杀。审计仍由父进程写。
          const taskRes = await taskRunner.runTask('dedupHardlink', { groups: execGroups }, taskOpts(ctx));
          if (!taskRes || !taskRes.ok) return fail((taskRes && taskRes.error) || '硬链接合并失败');
          const failed = taskRes.failed || 0, refused = taskRes.refused || 0;
          const mergedCount = taskRes.hardlinked || 0;
          const mapWriteFailed = taskRes.mapWriteFailed || 0;
          const warnings = Array.isArray(taskRes.warnings) ? taskRes.warnings : [];
          audit.appendAudit({
            ts: new Date().toISOString(), type: 'dedup', action: 'hardlink',
            paths: (taskRes.victims || []).slice(0, 200),
            executed: mergedCount,
            result: (failed || refused || mapWriteFailed) ? 'partial' : 'ok',
            ...(mapWriteFailed ? { detail: '硬链接回滚映射写入失败：' + mapWriteFailed + ' 项' } : {}),
          });
          if (!mergedCount) {
            return fail('没有任何文件被合并为硬链接（' + failed + ' 个失败，' + refused + ' 个被安全闸门拒绝）', '检查目标文件是否被占用、是否与保留文件同卷；被拒绝的多为受保护路径或近似组');
          }
          const out = {
            ok: true, merged: mergedCount, failed: failed, refused: refused,
            // R3 之后合并由子进程完成，结果在 taskRes 里；旧代码这里引用了已不存在的
            // `results` 局部变量，成功路径会抛 ReferenceError（客户端收到 isError）。
            results: (taskRes.victims || []).slice(0, MAX_LIST),
            note: '已合并 ' + mergedCount + ' 个重复文件为硬链接' + (failed ? '，' + failed + ' 个失败' : '') + (refused ? '，' + refused + ' 个被安全闸门拒绝' : '') + (mapWriteFailed ? '，' + mapWriteFailed + ' 项回滚映射写入失败（无法完整回滚）' : '') + '（所有路径仍可正常访问）',
            rollbackHint: '可调用 disk_dedup cmd=rollback confirm=true 还原为独立副本',
          };
          if (mapWriteFailed) {
            out.partial = true;
            out.mapWriteFailed = mapWriteFailed;
            out.warnings = warnings;
            out.warning = '硬链接回滚映射写入失败（' + mapWriteFailed + ' 项）：这些合并可能无法通过 rollback 还原，请检查状态目录权限/磁盘';
          }
          return out;
        }
        if (cmd === 'rollback') {
          const entries = readDedupMap().entries;
          if (!entries.length) return fail('没有可回滚的硬链接合并记录', '只有 disk_dedup cmd=hardlink 执行过才有记录');
          const entriesFp = entries.map(function (e) { return { victim: e.victim, size: e.size, at: e.at }; });
          if (args.confirm !== true) {
            return { ok: true, dryRun: true, wouldRestore: entries.length, confirmToken: token.issue(ctx.session, { tool: 'disk_dedup', action: 'rollback', payload: { entries: entriesFp }, data: { entries: entries }, report: reportFingerprint() }), note: 'dry-run：传 confirm:true + confirmToken 才还原为独立副本（会重新占用磁盘空间）' };
          }
          const tok = token.consume(ctx.session, String(args.confirmToken || ''), {
            tool: 'disk_dedup', action: 'rollback',
            payload: { entries: entriesFp }, report: reportFingerprint(),
          });
          if (!tok.ok) return fail(tok.reason, tok.hint);
          const execEntries = tok.record.data.entries;
          // R3：回滚放子进程（不可硬杀）；map 移除仍在父进程锁内完成。
          const taskRes = await taskRunner.runTask('dedupRollback', { entries: execEntries }, taskOpts(ctx));
          if (!taskRes || !taskRes.ok) return fail((taskRes && taskRes.error) || '回滚失败');
          const okPaths = new Set(taskRes.okPaths || []);
          const failedList = taskRes.failedList || [];
          // 回滚期间可能又有新的 hardlink 写入 map：必须在锁内重新读取当前 map 再移除
          // 本次成功项，不能把 token 里预览时的旧 entries 整份写回（会丢掉新增记录）。
          const rem = dedup.removeDedupEntries(function (e) { return okPaths.has(low(e.victim)); });
          const mapWarning = rem.ok ? null : ('回滚记录更新失败：' + rem.error);
          audit.appendAudit({
            ts: new Date().toISOString(), type: 'dedup', action: 'rollback',
            paths: (taskRes.paths || []).slice(0, 200),
            executed: okPaths.size, result: failedList.length ? 'partial' : 'ok',
          });
          if (!okPaths.size) return fail('还原失败（0/' + execEntries.length + '）', (failedList[0] && failedList[0].error) || '文件可能已被删除或被占用');
          const out = {
            ok: true, restored: okPaths.size, failed: failedList.length,
            failedList: failedList.slice(0, 20),
            note: '已还原 ' + okPaths.size + '/' + execEntries.length + ' 个硬链接为独立副本',
          };
          if (mapWarning) out.warning = mapWarning;
          return out;
        }
        return fail('未知命令：' + cmd, '可用：scan / hardlink / rollback');
      },
    },
    {
      name: 'disk_health',
      description: '物理磁盘健康检查（需管理员权限）：型号/介质/总线/固件/序列号、温度、SSD 剩余寿命、通电小时与次数、启停与磁头加载次数、读写纠错与不可纠正错误计数、健康分级与问题列表，以及物理盘到盘符卷的映射。同时返回每盘最近 20 次采样趋势（同一盘 60 秒内只采一次，避免频繁调用磨损/抖动）。',
      annotations: { title: '磁盘健康检查', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {}, required: [] },
      handler: async function (args, ctx) {
        toolProgress(ctx, 0, undefined, 'health: starting');
        // T-03：健康检查内部同步 PowerShell（最长 60s）放子进程，MCP 进程保持响应。
        const r = await taskRunner.runTask('healthCheck', {}, taskOpts(ctx));
        if (!r || !r.ok) return fail((r && r.error) || '健康检查失败', '请以管理员身份运行；部分虚拟机/RAID 控制器不暴露 SMART');
        return { ok: true, diskCount: r.disks.length, disks: r.disks, trend: r.trend, rawFile: r.file };
      },
    },
    {
      name: 'disk_quota',
      description: '按用户统计某盘占用（需管理员权限，直读 NTFS MFT）：每个用户账户的总占用与 Downloads/Documents/Desktop 等子目录明细，以及系统区占用。适合定位“谁把盘占满了”。与 disk_mftscan 共用增量缓存（refresh:true 强制全量）。',
      annotations: { title: '按用户统计磁盘占用', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          drive: { type: 'string', description: '盘符，如 "C:" 或 "D:"' },
          refresh: { type: 'boolean', description: '忽略 MFT 增量缓存并强制全量重读（默认 false）' },
        },
        required: ['drive'],
      },
      handler: async function (args, ctx) {
        const drive = parseDrive(args.drive);
        if (!drive) return fail('无效盘符：' + String(args.drive || ''), '形如 "C:" 或 "D:"');
        toolProgress(ctx, 0, undefined, 'quota: ' + drive + ' starting');
        const r = await taskRunner.runTask('quota', { drive: drive, refresh: args.refresh === true }, taskOpts(ctx));
        if (!r || !r.ok) return fail((r && r.error) || '统计失败', '请以管理员身份运行，且目标卷需为 NTFS');
        return {
          ok: true, drive: r.drive, mftRecords: r.mftRecords, elapsedMs: r.elapsedMs,
          systemBytes: r.systemBytes, systemText: fmtBytes(r.systemBytes),
          cache: r.cache || null,
          runlistTruncated: r.runlistTruncated === true ? true : undefined,
          warnings: Array.isArray(r.warnings) && r.warnings.length ? r.warnings : undefined,
          users: (r.users || []).map(function (u) {
            return { name: u.name, bytes: u.bytes, text: fmtBytes(u.bytes), subdirs: u.subdirs.map(function (s) { return { name: s.name, bytes: s.bytes, text: fmtBytes(s.bytes) } }) };
          }),
          note: '统计来自 $MFT 目录项，已去重硬链接，结果可能略小于资源管理器显示值。',
        };
      },
    },
    {
      name: 'disk_mftscan',
      description: 'MFT 直读快速扫描（需管理员权限，仅 NTFS）：直接解析 $MFT 元数据，比目录遍历快约 8 倍，适合整盘快速摸底。返回概要、类别分布、扩展名 Top、大目录 Top 与大文件 Top。重复调用默认使用 USN 日志驱动的增量缓存（refresh:true 可忽略缓存全量重读）。注意：结果只读、不落盘报告，因此不能直接用于 disk_clean 的白名单校验（清理请用 disk_scan）。',
      annotations: { title: 'MFT 直读快速扫描', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          drive: { type: 'string', description: '盘符，如 "D:"' },
          refresh: { type: 'boolean', description: '忽略 MFT 增量缓存并强制全量重读（默认 false）' },
          limit: { type: 'number', description: '各 Top 列表返回条数（默认 15，最大 100）' },
          offset: { type: 'number', description: '各 Top 列表起始偏移（默认 0；配合 nextOffset 翻页）' },
        },
        required: ['drive'],
      },
      handler: async function (args, ctx) {
        const drive = parseDrive(args.drive);
        if (!drive) return fail('无效盘符：' + String(args.drive || ''), '形如 "C:" 或 "D:"');
        toolProgress(ctx, 0, undefined, 'mftscan: ' + drive + ' starting');
        const limit = Math.min(MAX_LIST, Math.max(1, Number(args.limit) || 15));
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
        const r = await taskRunner.runTask('mftscan', { drive: drive, refresh: args.refresh === true }, taskOpts(ctx));
        if (!r || !r.ok) return fail((r && r.error) || '扫描失败', '需要管理员权限且目标卷需为 NTFS（FAT32/exFAT/网络盘不支持）');
        const sum = r.summary || {};
        const page = function (arr) { return (arr || []).slice(offset, offset + limit); };
        const more = [r.category, r.extTop, r.topDirs, r.topFiles].some(function (arr) { return (arr || []).length > offset + limit; });
        return {
          ok: true, drive: r.drive, elapsedMs: r.elapsedMs, offset: offset, limit: limit,
          nextOffset: more ? offset + limit : null,
          // 缓存模式如实返回（hit/incremental/full + checkpoint），调用方可据此判断是否二次扫描。
          cache: r.cache || null,
          runlistTruncated: r.runlistTruncated === true ? true : undefined,
          warnings: Array.isArray(r.warnings) && r.warnings.length ? r.warnings : undefined,
          summary: Object.assign({}, sum, {
            totalBytesText: fmtBytes(sum.totalBytes),
            sysBytesText: fmtBytes(sum.sysBytes),
          }),
          category: page(r.category),
          extTop: page(r.extTop),
          topDirs: page(r.topDirs),
          topFiles: page(r.topFiles),
        };
      },
    },
    {
      name: 'disk_similar_images',
      description: '相似图片检测（只读）：解码 JPEG/PNG，用感知哈希（dHash）分组，找出缩放/重编码后的同一张图。返回相似组与文件路径，不删除任何文件。默认单文件上限 64MB、解码前尺寸上限 40MP（超限计入 skipped 对应计数）；webp/gif/bmp/tif/heic 等已知但未支持的格式计入 skipped.unsupportedFormat。相似 ≠ 完全相同，删除前应人工确认。',
      annotations: { title: '相似图片检测', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          roots: { type: 'array', items: { type: 'string' }, description: '扫描根目录（默认取最近报告的扫描范围）' },
          threshold: { type: 'number', description: '汉明距离阈值（默认 5，越大越宽松）' },
          minBytes: { type: 'number', description: '最小文件字节数（默认 4096）' },
          maxFiles: { type: 'number', description: '最多比对张数（默认 20000）' },
          maxFileBytes: { type: 'number', description: '单文件字节上限（默认 64MB；超限计入 skipped.tooLarge）' },
          maxPixels: { type: 'number', description: '解码前像素数上限（默认 40MP；超限计入 skipped.tooManyPixels）' },
          limit: { type: 'number', description: '返回的相似组数上限（默认 20，最大 100）' },
          offset: { type: 'number', description: '相似组起始偏移（默认 0；配合 nextOffset 翻页）' },
        },
        required: [],
      },
      handler: async function (args, ctx) {
        const rep = readReport();
        let roots = Array.isArray(args.roots) ? args.roots.filter(Boolean) : [];
        if (!roots.length) roots = rootsOf(rep);
        if (!roots.length) return fail('缺少 roots，且最近报告里没有扫描范围', '传入 roots，或先 disk_scan');
        toolProgress(ctx, 0, undefined, 'similar: starting');
        const limit = Math.min(MAX_LIST, Math.max(1, Number(args.limit) || 20));
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
        const r = await taskRunner.runTask('similar', {
          roots: roots,
          threshold: Number(args.threshold) >= 0 ? Number(args.threshold) : undefined,
          minBytes: args.minBytes !== undefined ? Number(args.minBytes) : undefined,
          maxFiles: Number(args.maxFiles) > 0 ? Number(args.maxFiles) : undefined,
          maxFileBytes: args.maxFileBytes !== undefined ? Number(args.maxFileBytes) : undefined,
          maxPixels: args.maxPixels !== undefined ? Number(args.maxPixels) : undefined,
        }, taskOpts(ctx));
        if (!r || !r.ok) return fail((r && r.error) || '相似图片扫描失败');
        const allGroups = r.groups || [];
        const groups = allGroups.slice(offset, offset + limit);
        const truncated = offset + groups.length < allGroups.length;
        return {
          ok: true, roots: roots,
          scanned: r.scanned, groupCount: r.groupCount, redundantFiles: r.redundantFiles,
          groups: groups, offset: offset, limit: limit,
          groupsTruncated: truncated,
          nextOffset: truncated ? offset + groups.length : null,
          skipped: r.skipped, truncated: r.truncated,
          threshold: r.threshold, maxFileBytes: r.maxFileBytes, maxPixels: r.maxPixels,
          elapsedMs: r.elapsedMs,
          note: '只读检查，不删除文件；相似 ≠ 完全相同。用 disk_safety_check 在删除前核对路径。',
        };
      },
    },
    {
      name: 'disk_oddities',
      description: '问题文件只读检测：递归扫描给定目录（默认最近报告的扫描范围），列出空文件、不可读文件（打开/读取失败，带错误码）与失效链接（符号链接/junction 目标不存在）。不删除、不移动任何文件；受保护系统目录与 OneDrive 云同步目录会被跳过，不读文件内容（可读性只读 1 字节），结果有上限。空文件常是有意义的占位（.gitkeep/.lock 已默认排除），删除前请人工确认。',
      annotations: { title: '问题文件检测', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          roots: { type: 'array', items: { type: 'string' }, description: '扫描根目录（默认取最近报告的扫描范围）' },
          maxItems: { type: 'number', description: '每类最多返回条数（默认 2000）' },
          maxFiles: { type: 'number', description: '最多检查文件数（默认 200000）' },
          maxMs: { type: 'number', description: '时间预算毫秒（默认 30000；超时提前停止并标记 timedOut）' },
          minAgeDays: { type: 'number', description: '空文件最小年龄天数（默认 0 = 全部）' },
          limit: { type: 'number', description: '每类返回条数（默认 100，最大 100）' },
        },
        required: [],
      },
      handler: async function (args, ctx) {
        const rep = readReport();
        let roots = Array.isArray(args.roots) ? args.roots.filter(Boolean) : [];
        if (!roots.length) roots = rootsOf(rep);
        if (!roots.length) return fail('缺少 roots，且最近报告里没有扫描范围', '传入 roots，或先 disk_scan');
        toolProgress(ctx, 0, undefined, 'oddities: starting');
        const limit = Math.min(MAX_LIST, Math.max(1, Number(args.limit) || MAX_LIST));
        // 走子进程执行器：可取消、不阻塞 MCP 队列（全盘可能遍历 20 万文件）。
        const r = await taskRunner.runTask('oddities', {
          roots: roots,
          maxItems: args.maxItems !== undefined ? Number(args.maxItems) : undefined,
          maxFiles: args.maxFiles !== undefined ? Number(args.maxFiles) : undefined,
          maxMs: args.maxMs !== undefined ? Number(args.maxMs) : undefined,
          minAgeDays: args.minAgeDays !== undefined ? Number(args.minAgeDays) : undefined,
        }, taskOpts(ctx));
        if (!r || !r.ok) return fail((r && r.error) || '问题文件检测失败');
        return {
          ok: true, roots: r.roots, counts: r.counts, scanned: r.scanned, truncated: r.truncated, timedOut: !!r.timedOut,
          emptyFiles: (r.emptyFiles || []).slice(0, limit),
          unreadable: (r.unreadable || []).slice(0, limit),
          brokenLinks: (r.brokenLinks || []).slice(0, limit),
          elapsedMs: r.elapsedMs, note: r.note,
        };
      },
    },
    {
      name: 'disk_audit',
      description: '读取本工具的操作审计日志（JSONL）：每次清理/整理/查重/回收站恢复的时间、类型、动作、涉及路径、释放字节、成功项数与结果。用于回答“刚才到底动了什么”以及排查失败原因。',
      annotations: { title: '读取操作审计日志', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '返回最近多少条（默认 50，最大 500）' },
          offset: { type: 'number', description: '分页偏移（默认 0；按时间倒序，配合 nextOffset 翻页）' },
          type: { type: 'string', description: '只返回该类型：junk-temp / empty-dirs / duplicates / stale-large / old-files / recycle-bin / recycle-restore / organize / dedup / shortcuts（兼容旧值 clean）' },
        },
        required: [],
      },
      handler: async function (args) {
        let all = audit.readAudit();
        if (args.type) {
          const t = String(args.type);
          all = all.filter(function (e) {
            if (!e) return false;
            if (e.type === t || e.action === t) return true;
            // 兼容旧描述里的 type=clean：匹配全部清理类审计
            if (t === 'clean' && (CLEAN_TYPES.indexOf(e.type) >= 0)) return true;
            return false;
          });
        }
        const limit = Math.min(500, Math.max(1, Number(args.limit) || 50));
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
        const total = all.length;
        const ordered = all.slice().reverse();
        const entries = ordered.slice(offset, offset + limit);
        const nextOffset = offset + entries.length < total ? offset + entries.length : null;
        return {
          ok: true, total: total, returned: entries.length, offset: offset, limit: limit, nextOffset: nextOffset,
          entries: entries,
          auditFile: audit.auditFile(),
          note: '按时间倒序（最新在前）。freedBytes 为实测释放量（旧版本记录或为估算）；recycle-bin 类型为永久删除。',
        };
      },
    },
    {
      name: 'disk_recycle',
      description: '回收站操作。cmd=list 列出可恢复条目（只列出经本工具清理的项，按审计日志匹配，避免误恢复别人的文件）；cmd=restore keys=[...] 恢复到原路径（同名时自动加 " (restored)" 后缀，需 confirm:true）。只能恢复本工具删除的文件。R2 会话路径约束：restore 的 keys 必须来自本会话 cmd=list 返回过的条目。',
      annotations: { title: '回收站列出与恢复', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          cmd: { type: 'string', enum: ['list', 'restore'], description: '操作命令' },
          keys: { type: 'array', items: { type: 'string' }, description: 'cmd=restore：条目标识（原样取自 list 输出的 key）' },
          confirm: { type: 'boolean', description: 'restore 需 true 才执行' },
          limit: { type: 'number', description: 'cmd=list：每页条数（默认/最大 100）' },
          offset: { type: 'number', description: 'cmd=list：分页偏移（默认 0；配合 nextOffset 翻页）' },
        },
        required: ['cmd'],
      },
      handler: async function (args, ctx) {
        const cmd = String(args.cmd || '');
        const all = recyclebin.list();
        const matched = recycleIndex.matchToolCleaned(all);
        if (cmd === 'list') {
          const limit = Math.min(MAX_LIST, Math.max(1, Number(args.limit) || MAX_LIST));
          const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
          const page = matched.slice(offset, offset + limit);
          const items = page.map(function (x) {
            const o = { key: x.key, originalPath: x.originalPath, size: x.size, sizeText: fmtBytes(x.size), deletedAt: x.deletedAt, restorable: x.restorable !== false };
            if (x.restorable === false) o.reason = x.reason || '只读展示（无法确定原始位置）';
            return o;
          });
          // 会话路径账本：list 返回的 key/originalPath 是 restore 的合法来源。
          ledger.registerRecycleItems(ctx.session, items);
          const nextOffset = offset + items.length < matched.length ? offset + items.length : null;
          const out = {
            ok: true, toolMatched: matched.length, totalMatched: matched.length, totalInBin: all.length,
            offset: offset, limit: limit, returned: items.length, nextOffset: nextOffset,
            items: items,
            note: matched.length ? '这些是本工具清理过的项，可用 keys 恢复' : '回收站中没有本工具清理过的项（非本工具删除的文件不在此列，请用资源管理器还原）',
          };
          // 回收站非空但一项都匹配不上时，说明审计里没有对应记录：
          // 要么清理是别的工具/手工做的，要么审计已被轮转清掉。
          // 明确说出来，避免被读成"回收站是空的"。
          if (!matched.length && all.length) {
            out.hint = '回收站里有 ' + all.length + ' 项，但审计日志中没有匹配的清理记录（可能由其它工具或手工删除，或审计日志已轮转）。本工具只能恢复自己清理过的项。';
          }
          return out;
        }
        if (cmd === 'restore') {
          const keys = Array.isArray(args.keys) ? args.keys.filter(Boolean) : [];
          if (!keys.length) {
            const hint = matched.length
              ? '先 disk_recycle cmd=list 取得 key（当前有 ' + matched.length + ' 项可恢复）'
              : '先 disk_recycle cmd=list 取得 key；若 list 返回 toolMatched=0，说明回收站里没有本工具清理过的项';
            return fail('缺少 keys', hint);
          }
          const allowed = new Set(matched.map(function (x) { return low(x.key) }));
          const rejected = keys.filter(function (k) { return !allowed.has(low(k)) });
          if (rejected.length) return fail('只能恢复本工具清理过的项，拒绝 ' + rejected.length + ' 个 key', '先用 cmd=list 确认可用 key');
          // 会话路径约束（R2/L2）：key 必须是本会话 disk_recycle cmd=list 返回过的，跨会话/自造 key 拒绝。
          if (!ctx || !ctx.session) return fail('缺少 MCP 会话上下文', '通过 MCP server 调用本工具');
          const missKeys = ledger.missing(ctx.session, keys);
          if (missKeys.length) {
            return fail('只能恢复本会话 disk_recycle cmd=list 返回过的 key：' + missKeys.slice(0, 3).join(', ') +
              (missKeys.length > 3 ? ' 等 ' + missKeys.length + ' 项' : ''),
              '先在本会话 disk_recycle cmd=list 查看并原样使用返回的 key');
          }
          if (args.confirm !== true) {
            return { ok: true, dryRun: true, wouldRestore: keys.length, note: 'dry-run：传 confirm:true 才恢复（同名文件会自动改名，不覆盖）' };
          }
          const results = recyclebin.restore(keys);
          recycleIndex.forgetRestored(results);
          const okResults = results.filter(function (r) { return r.ok });
          audit.appendAudit({
            ts: new Date().toISOString(), type: 'recycle-restore', action: 'recycle-restore',
            paths: okResults.map(function (r) { return r.restoredTo }),
            executed: okResults.length, result: okResults.length ? 'ok' : 'error',
          });
          if (!okResults.length) return fail('恢复失败（0/' + keys.length + '）', (results[0] && results[0].error) || '条目可能已被清空或原路径不可写');
          return {
            ok: true, restored: okResults.length, failed: results.length - okResults.length,
            results: results.slice(0, MAX_LIST),
            note: '已恢复 ' + okResults.length + '/' + keys.length + ' 项',
          };
        }
        return fail('未知命令：' + cmd, '可用：list / restore');
      },
    },
    {
      name: 'disk_config',
      description: '读取或修改规则配置（~/.disk-clean/config.json）：清理/整理阈值（散落目录与陈旧文件的大小与天数、重复文件最小字节）、exclude 排除前缀、审计日志上限（retention.auditLines）、报告历史保留份数（retention.reports）。cmd=get 读当前配置（含默认值合并结果）；cmd=set 改一项（数值字段自动转数字，布尔字段接受 true/false 或字符串 "true"/"false"）；cmd=reset 恢复默认。注意：配置只能收窄而不能放宽安全边界——系统目录与 OneDrive 始终由 lib/guard.js 拒绝，不受配置影响。',
      annotations: { title: '读写规则配置', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          cmd: { type: 'string', enum: ['get', 'set', 'reset'], description: '操作命令' },
          key: { type: 'string', description: 'cmd=set：配置键，支持点号路径，如 thresholds.staleMinDays' },
          value: { type: 'string', description: 'cmd=set：值（纯数字会自动转成数字，其余按字符串）' },
        },
        required: ['cmd'],
      },
      handler: async function (args) {
        const file = configLib.configPath();
        const cmd = String(args.cmd || 'get');
        if (cmd === 'get') {
          const st = configLib.loadWithStatus(file);
          const out = { ok: true, config: st.config, file: file };
          if (st.warning) out.warning = st.warning;
          return out;
        }
        if (cmd === 'reset') {
          const r = configLib.reset(file);
          return r.ok ? { ok: true, reset: true, file: r.file, config: configLib.DEFAULT_CONFIG } : fail(r.error || '重置配置失败');
        }
        if (cmd === 'set') {
          const key = String(args.key || '');
          if (!key) return fail('缺少 key', '如 thresholds.staleMinDays');
          if (args.value === undefined || args.value === null) return fail('缺少 value');
          // 只允许 DEFAULT_CONFIG 已声明的标量叶子（拒绝未知键/数组对象/原型键）；
          // updateKey 在文件锁内完成 load→setKey→save，且不会覆盖损坏的配置文件。
          const r = configLib.updateKey(file, key, args.value);
          if (!r.ok) return fail(r.error || '写入配置失败', '检查 ~/.disk-clean 是否可写');
          return { ok: true, saved: true, key: r.key, value: r.value, file: r.file, note: '配置对后续 disk_scan 生效' };
        }
        return fail('未知命令：' + cmd, '可用：get / set / reset');
      },
    },
    {
      name: 'disk_job',
      description: '后台执行只读长任务（T-03 子进程隔离）：支持 start/status/cancel/list。可用 kind：similar（相似图片）、mftscan（MFT 直读）、quota（配额）、healthCheck（SMART 健康）、dedupScan（重复文件扫描）、oddities（问题文件检测）。任务在独立子进程运行，不阻塞 MCP 进程；只允许只读任务，清理/整理/硬链接等破坏性操作仍走各自的同步确认流程。任务记录/结果会持久化到状态目录 jobs/（默认 30 分钟 TTL）：服务重启后仍可查询已完成任务，运行中的任务若被重启打断会如实标记为 failed+interrupted（结果不可恢复，请重新启动）；已过期与不存在分别返回 JOB_EXPIRED / JOB_NOT_FOUND。',
      annotations: { title: '后台只读任务', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          cmd: { type: 'string', enum: ['start', 'status', 'cancel', 'list'], description: '操作：start 启动、status 查询、cancel 取消、list 列出' },
          kind: { type: 'string', enum: ['similar', 'mftscan', 'quota', 'healthCheck', 'dedupScan', 'oddities'], description: '任务类型（仅只读）' },
          args: { type: 'object', description: '任务参数：similar {roots,threshold,minBytes,maxFiles}；mftscan/quota {drive,refresh}；healthCheck {}；dedupScan {roots,minBytes}；oddities {roots,maxItems,maxFiles,minAgeDays}' },
          jobId: { type: 'string', description: 'status/cancel 的任务 id' },
          limit: { type: 'number', description: 'list 返回条数（默认 20，最大 100）' },
        },
        required: ['cmd'],
      },
      handler: async function (args) {
        const cmd = String(args.cmd || '');
        if (cmd === 'start') {
          const kind = String(args.kind || '');
          if (!kind) return fail('缺少 kind', '可选：' + workerTasks.listReadOnlyKinds().join(' / '));
          const passed = (args.args && typeof args.args === 'object' && !Array.isArray(args.args)) ? args.args : {};
          const r = jobRegistry.start(kind, passed);
          if (!r.ok) return fail(r.error);
          return { ok: true, jobId: r.jobId, kind: r.kind, state: r.state, note: '只读任务已在后台启动；用 cmd=status 查询、cmd=cancel 取消' };
        }
        if (cmd === 'status') {
          const id = String(args.jobId || '');
          if (!id) return fail('缺少 jobId');
          const r = jobRegistry.status(id);
          if (!r.ok) { const o = { ok: false, error: r.error }; if (r.code) o.code = r.code; return o; }
          return r;
        }
        if (cmd === 'cancel') {
          const id = String(args.jobId || '');
          if (!id) return fail('缺少 jobId');
          const r = jobRegistry.cancel(id);
          if (!r.ok) { const o = { ok: false, error: r.error }; if (r.code) o.code = r.code; return o; }
          return r;
        }
        if (cmd === 'list') {
          // 只列可后台执行的只读任务；mutating（clean/organize/hardlink…）不在这里。
          return { ok: true, jobs: jobRegistry.list(args.limit), kinds: workerTasks.listReadOnlyKinds() };
        }
        return fail('未知命令：' + cmd, '可用：start / status / cancel / list');
      },
    },
  ];
}

// 进程关闭时取消/终止仍在运行的后台只读任务（bin/disk-clean-mcp.js 在 stdin close 时调用）。
function shutdownJobs() {
  try { jobRegistry.cancelAll(); } catch (e) { /* ignore */ }
}

module.exports = {
  tools: tools,
  pathsFor: pathsFor,
  planOptsForClean: planOptsForClean,
  readReport: readReport,
  canonKey: canonKey,
  CLEAN_TYPES: CLEAN_TYPES,
  shutdownJobs: shutdownJobs,
  reportFingerprint: reportFingerprint,
  resetReportFingerprintCache: resetReportFingerprintCache,
  SERVER_INFO: { name: 'disk-clean', version: version.VERSION },
};
