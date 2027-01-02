// scripts/mcp-dialog-bench.js — MCP 固定对话基准（v0.35.0）
//
// 目的：把「占用解释 → 可释放量」的口径固定成 18 组可复现的对话（合成树 + 只读）。
//   - 只调用只读/预览工具：disk_scan / disk_report / disk_explain_usage / disk_clean(dry-run)。
//   - 不执行 confirm（不删除/不移动任何文件）；合成树建在仓库内 .dsk-dialog-*（避免
//     位于 ...\Temp\ 下被 junk 规则整体吞掉），结束后自清理。
//   - 每组独立隔离 HOME（临时目录）并调低 thresholds，避免依赖 500MB/730 天默认门槛。
//   - 不是计时门禁：只看口径与计数是否一致（耗时仅记录）。
// 用法：node scripts/mcp-dialog-bench.js [--json] [--out <file>] [--only g01,g02]
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO_ROOT = path.join(__dirname, '..');
const MCP_ENTRY = path.join(REPO_ROOT, 'bin', 'disk-clean-mcp.js');
const VERSION = require('../lib/version.js').VERSION;

const argv = process.argv.slice(2);
const AS_JSON = argv.indexOf('--json') >= 0;
const outIdx = argv.indexOf('--out');
const OUT_FILE = outIdx >= 0 ? argv[outIdx + 1] : null;
const onlyIdx = argv.indexOf('--only');
const ONLY = onlyIdx >= 0 && argv[onlyIdx + 1] ? String(argv[onlyIdx + 1]).split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : null;

function assert(cond, msg) { if (!cond) throw new Error(msg); }
function nowIso() { return new Date().toISOString(); }

// 合成树的父目录：仓库内 .dsk-dialog-*（.gitignore 的 .dsk-* 已忽略；finally 自清理）
let BASE = null;
function makeBase() {
  BASE = fs.mkdtempSync(path.join(REPO_ROOT, '.dsk-dialog-'));
  return BASE;
}
function makeTree(name) {
  const root = path.join(BASE, name);
  fs.mkdirSync(root, { recursive: true });
  return root;
}
function w(root, rel, bytes, opts) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.alloc(Number(bytes) || 0, 0x41);
  fs.writeFileSync(p, buf);
  if (opts && opts.daysOld) {
    const t = new Date(Date.now() - opts.daysOld * 86400000);
    fs.utimesSync(p, t, t);
  }
  return p;
}
function mkdirp(root, rel) {
  const p = path.join(root, rel);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

// 隔离 HOME：写一份调低阈值的 config（engine 从 os.homedir()/.disk-clean/config.json 读取）
function makeHome(thresholds) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-dialog-home-'));
  const dir = path.join(home, '.disk-clean');
  fs.mkdirSync(dir, { recursive: true });
  const th = Object.assign({
    staleMinBytes: 100, staleMinDays: 30,
    dupMinBytes: 1,
    oldMinBytes: 50, oldMinDays: 10,
    looseMinBytes: 100000000, looseMinDays: 99999,
  }, thresholds || {});
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ thresholds: th }), 'utf8');
  return home;
}
function reportFileOf(home) { return path.join(home, '.disk-clean', 'report.json'); }
function writeReport(home, rep) {
  const f = reportFileOf(home);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(rep), 'utf8');
}
function readReport(home) {
  try { return JSON.parse(fs.readFileSync(reportFileOf(home), 'utf8')); } catch (e) { return null; }
}

// ---- 真实 MCP 子进程（stdio JSON-RPC 2.0）----
function startMcp(home) {
  const child = spawn(process.execPath, [MCP_ENTRY], {
    env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }),
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  let buf = '';
  let err = '';
  const pending = new Map();
  let nextId = 1;
  child.stdout.on('data', function (d) {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg = null;
      try { msg = JSON.parse(line); } catch (e) { continue; }
      if (msg && msg.id != null && pending.has(msg.id)) {
        const r = pending.get(msg.id);
        pending.delete(msg.id);
        r(msg);
      }
    }
  });
  child.stderr.on('data', function (d) { err += d.toString('utf8'); });
  function rpc(method, params, timeoutMs) {
    const id = nextId++;
    return new Promise(function (resolve, reject) {
      const t = setTimeout(function () {
        pending.delete(id);
        reject(new Error('MCP timeout: ' + method + (params && params.name ? ' ' + params.name : '')));
      }, timeoutMs || 180000);
      pending.set(id, function (m) { clearTimeout(t); resolve(m); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: id, method: method, params: params }) + '\n');
    });
  }
  async function call(name, args, timeoutMs) {
    const r = await rpc('tools/call', { name: name, arguments: args || {} }, timeoutMs);
    if (!r || !r.result || !r.result.content || !r.result.content[0]) {
      throw new Error('MCP bad response for ' + name + ': ' + JSON.stringify(r).slice(0, 200));
    }
    const txt = r.result.content[0].text;
    let v;
    try { v = JSON.parse(txt); } catch (e) { v = { _raw: txt }; }
    return { isError: !!r.result.isError, v: v };
  }
  return {
    init: async function () {
      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mcp-dialog-bench', version: '1' } });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    },
    call: call,
    close: async function () {
      try { child.stdin.end(); } catch (e) { /* ignore */ }
      await new Promise(function (resolve) {
        const t = setTimeout(resolve, 4000);
        child.on('close', function () { clearTimeout(t); resolve(); });
      });
    },
    stderr: function () { return err; },
  };
}

async function withSession(thresholds, fn) {
  const home = makeHome(thresholds);
  const sess = startMcp(home);
  try {
    await sess.init();
    return await fn(sess, home);
  } finally {
    try { await sess.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  }
}

// 扫描一棵合成树并返回 explain 结果（多数真实 scan 组共用）
async function scanAndExplain(sess, root, scanArgs) {
  const scan = await sess.call('disk_scan', Object.assign({ roots: [root], mft: false, lang: 'zh' }, scanArgs || {}));
  assert(scan.v && scan.v.ok, 'disk_scan 失败：' + JSON.stringify(scan.v).slice(0, 240));
  const ex = await sess.call('disk_explain_usage', {});
  assert(!ex.isError && ex.v && ex.v.ok, 'disk_explain_usage 失败：' + JSON.stringify(ex.v).slice(0, 240));
  assert(ex.v.reclaim && Array.isArray(ex.v.reclaim.clean), 'disk_explain_usage 缺少 reclaim.clean 分层');
  return { scan: scan.v, ex: ex.v };
}
function cleanItem(ex, type) {
  return (ex.reclaim.clean || []).filter(function (x) { return x.type === type; })[0] || null;
}

// ============================================================================
// 18 组固定对话：每组 = 一个「占用解释 → 可释放量」场景
// ============================================================================
const GROUPS = [
  {
    id: 'g01', ask: '用户临时目录占了 12 KB，哪些能释放？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g01');
        w(root, 'Users/Test/AppData/Local/Temp/junk1.tmp', 4096);
        w(root, 'Users/Test/AppData/Local/Temp/junk2.tmp', 8192);
        w(root, 'Users/Test/Documents/keep.txt', 100);
        const { scan, ex } = await scanAndExplain(sess, root);
        assert(ex.totalBytes === 12388, 'totalBytes 应为 12388，实际 ' + ex.totalBytes);
        assert(scan.summary.totalBytes === 12388, 'scan summary.totalBytes 应为 12388');
        const jt = cleanItem(ex, 'junk-temp');
        assert(jt && jt.estBytes === 12288, 'reclaim.clean junk-temp.estBytes 应为 12288，实际 ' + JSON.stringify(jt));
        assert(ex.reclaim.cleanTotal === 12288, 'cleanTotal 应为 12288，实际 ' + ex.reclaim.cleanTotal);
        assert(ex.junkTotal >= 12288, 'junkTotal 应 >= 12288，实际 ' + ex.junkTotal);
        assert(typeof ex.junkTotalNote === 'string' && /不等于安全可清理量/.test(ex.junkTotalNote),
          '缺少 junkTotalNote 口径说明（junkTotal 不是安全可清理量）');
        assert(typeof ex.reclaim.note === 'string' && /建议级估算/.test(ex.reclaim.note) && /space\.deltaBytes/.test(ex.reclaim.note),
          'reclaim.note 应说明「建议级估算」与「实际释放看 space.deltaBytes」口径');
        const dry = await sess.call('disk_clean', { type: 'junk-temp' });
        assert(!dry.isError && dry.v && dry.v.ok && dry.v.dryRun === true, 'dry-run 失败：' + JSON.stringify(dry.v).slice(0, 200));
        assert(dry.v.estBytes === 12288, 'dry-run estBytes 应为 12288，实际 ' + dry.v.estBytes);
        assert((dry.v.paths || []).length === 2, 'dry-run 应列出 2 个候选，实际 ' + (dry.v.paths || []).length);
        assert(typeof dry.v.confirmToken === 'string' && dry.v.confirmToken.length > 10, 'dry-run 应签发 confirmToken');
        assert(fs.existsSync(path.join(root, 'Users/Test/AppData/Local/Temp/junk1.tmp')), 'dry-run 不得移动/删除文件');
        return 'totalBytes=12388; junk-temp=12288; dry-run=12288; 零副作用';
      });
    },
  },
  {
    id: 'g02', ask: 'junkTotal 里的崩溃转储算「可释放量」吗？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g02');
        w(root, 'Users/Test/Documents/dump.dmp', 3000);
        w(root, 'Users/Test/Documents/note.txt', 200);
        const { ex } = await scanAndExplain(sess, root);
        assert(ex.junkTotal === 3000, 'junkTotal 应计入扩展名垃圾 3000，实际 ' + ex.junkTotal);
        assert(ex.junk && ex.junk.some(function (j) { return j.label === '崩溃转储'; }), 'junk 应含 崩溃转储');
        assert(!cleanItem(ex, 'junk-temp'), '非 Temp 的 .dmp 不应进入 junk-temp 可清理估算');
        assert(ex.reclaim.cleanTotal === 0, 'cleanTotal 应为 0（junkTotal 不等于可清理量），实际 ' + ex.reclaim.cleanTotal);
        assert(typeof ex.junkTotalNote === 'string' && /不等于安全可清理量/.test(ex.junkTotalNote), '缺少 junkTotalNote');
        const dry = await sess.call('disk_clean', { type: 'junk-temp' });
        const paths = (dry.v && dry.v.paths) || [];
        assert(!paths.some(function (p) { return /dump\.dmp$/i.test(String(p)); }), 'dry-run junk-temp 不得把 dump.dmp 当候选');
        return 'junkTotal=3000; cleanTotal=0（junkTotal ≠ 可清理量）';
      });
    },
  },
  {
    id: 'g03', ask: '回收站 5 KB 和临时文件 1 KB，可释放量怎么分？',
    fn: async function () {
      return withSession({}, async function (sess, home) {
        writeReport(home, {
          generatedAt: nowIso(),
          summary: { totalBytes: 10000, roots: ['C:\\Fixture\\'], excludes: [] },
          category: [],
          junk: [{ label: '回收站', bytes: 5000, count: 3 }],
          suggestions: [
            { type: 'recycle-bin', title: '清空回收站', risk: 'high-irreversible', estBytes: 5000, items: [{ path: '回收站', bytes: 5000, count: 3 }] },
            { type: 'junk-temp', title: '清理临时与缓存文件', risk: 'low', estBytes: 1000, items: [], paths: [] },
          ],
        });
        const ex = (await sess.call('disk_explain_usage', {})).v;
        assert(ex.reclaim && Array.isArray(ex.reclaim.irreversible), '缺少 reclaim.irreversible 分层');
        const rb = ex.reclaim.irreversible.filter(function (x) { return x.type === 'recycle-bin'; })[0];
        assert(rb && rb.estBytes === 5000, 'recycle-bin 应进入 irreversible 且 estBytes=5000，实际 ' + JSON.stringify(rb));
        assert(!ex.reclaim.clean.some(function (x) { return x.type === 'recycle-bin'; }), 'recycle-bin 不得计入 clean 桶');
        assert(ex.reclaim.cleanTotal === 1000, 'cleanTotal 只算 clean 桶（1000），实际 ' + ex.reclaim.cleanTotal);
        assert(typeof ex.reclaim.note === 'string' && /irreversible/.test(ex.reclaim.note), 'reclaim.note 应说明 irreversible 单列');
        return 'irreversible=5000（单列）; cleanTotal=1000';
      });
    },
  },
  {
    id: 'g04', ask: '两个同内容 1 KB 文件，能释放多少？保留哪一个？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g04');
        const buf = Buffer.alloc(1024, 0x5A);
        w(root, 'Users/Test/Documents/a.bin', buf);
        w(root, 'Users/Test/Documents/longer-name.bin', buf);
        w(root, 'Users/Test/Documents/other.bin', Buffer.alloc(1024, 0x33));
        const { ex } = await scanAndExplain(sess, root);
        const dup = cleanItem(ex, 'duplicates');
        assert(dup && dup.estBytes === 1024, 'duplicates estBytes 应为 1024，实际 ' + JSON.stringify(dup));
        const dry = await sess.call('disk_clean', { type: 'duplicates' });
        assert(!dry.isError && dry.v && dry.v.ok && dry.v.dryRun === true, 'dry-run duplicates 失败：' + JSON.stringify(dry.v).slice(0, 200));
        assert(dry.v.estBytes === 1024, 'dry-run estBytes 应为 1024，实际 ' + dry.v.estBytes);
        const paths = (dry.v.paths || []).map(function (p) { return String(p).toLowerCase(); });
        assert(paths.length === 1 && /longer-name\.bin$/.test(paths[0]), '候选应只有 longer-name.bin（保留最短路径 a.bin），实际 ' + JSON.stringify(paths));
        assert(ex.reclaim.cleanTotal === 1024, 'cleanTotal 应为 1024，实际 ' + ex.reclaim.cleanTotal);
        return 'duplicates=1024; keep=a.bin; removable=longer-name.bin';
      });
    },
  },
  {
    id: 'g05', ask: '长期未使用的大文件：估算量 vs 默认清理计划量一致吗？',
    fn: async function () {
      return withSession({}, async function (sess, home) {
        // 5a：单文件（≤50 项）→ explain 与 dry-run 一致；放在非用户区 Media 下，避免同时命中 old-files
        const r1 = makeTree('g05a');
        w(r1, 'Media/old.mkv', 2000, { daysOld: 60 });
        w(r1, 'Media/new.mkv', 2000);
        const a = await scanAndExplain(sess, r1);
        const st = cleanItem(a.ex, 'stale-large');
        assert(st && st.estBytes === 2000, 'stale-large estBytes 应为 2000，实际 ' + JSON.stringify(st));
        const d1 = await sess.call('disk_clean', { type: 'stale-large' });
        assert(!d1.isError && d1.v && d1.v.ok && d1.v.dryRun === true, 'dry-run stale-large 失败');
        assert(d1.v.estBytes === 2000, 'dry-run estBytes 应为 2000，实际 ' + d1.v.estBytes);
        assert((d1.v.paths || []).some(function (p) { return /old\.mkv$/i.test(String(p)); }), 'dry-run 应含 old.mkv');
        assert(!(d1.v.paths || []).some(function (p) { return /new\.mkv$/i.test(String(p)); }), 'dry-run 不得含 new.mkv');
        // 5b：51 项（>50）→ 建议 estBytes 是全量、items 只列前 50；dry-run 默认只取前 50 项
        const r2 = makeTree('g05b');
        for (let i = 0; i < 51; i++) w(r2, 'Media/f' + (i < 10 ? '0' : '') + i + '.mkv', 100, { daysOld: 60 });
        const b = await scanAndExplain(sess, r2);
        const st2 = cleanItem(b.ex, 'stale-large');
        assert(st2 && st2.estBytes === 5100, '51 项 stale-large estBytes 应为 5100，实际 ' + JSON.stringify(st2));
        const rep2 = readReport(home);
        const sugg = ((rep2 && rep2.suggestions) || []).filter(function (s) { return s.type === 'stale-large'; })[0] || {};
        assert(sugg.itemsTruncated === true, 'stale-large 应标 itemsTruncated=true（>50 项）');
        const d2 = await sess.call('disk_clean', { type: 'stale-large' });
        assert(!d2.isError && d2.v && d2.v.ok && d2.v.dryRun === true, 'dry-run stale-large(51) 失败');
        assert(d2.v.estBytes === 5000, 'dry-run 默认只取前 50 项 → estBytes 应为 5000，实际 ' + d2.v.estBytes);
        assert(st2.estBytes > d2.v.estBytes, '口径差异：解释 estBytes（全量 5100）> 默认计划 estBytes（前 50 项 5000）');
        return 'est=2000/dry=2000; 51 项：est=5100 vs dry=5000（items 截断 50）';
      });
    },
  },
  {
    id: 'g06', ask: '用户区老旧文件（20 天前、200 B）能释放多少？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g06');
        w(root, 'Users/Test/Downloads/old.zip', 200, { daysOld: 20 });
        // 内容与 old.zip 不同：否则两个同大小文件会被判为重复组，cleanTotal 会混入 duplicates
        w(root, 'Users/Test/Downloads/new.zip', Buffer.alloc(200, 0x42));
        const { ex } = await scanAndExplain(sess, root);
        const of = cleanItem(ex, 'old-files');
        assert(of && of.estBytes === 200, 'old-files estBytes 应为 200，实际 ' + JSON.stringify(of));
        const dry = await sess.call('disk_clean', { type: 'old-files' });
        assert(!dry.isError && dry.v && dry.v.ok && dry.v.dryRun === true, 'dry-run old-files 失败');
        assert(dry.v.estBytes === 200, 'dry-run estBytes 应为 200，实际 ' + dry.v.estBytes);
        assert((dry.v.paths || []).some(function (p) { return /old\.zip$/i.test(String(p)); }), 'dry-run 应含 old.zip');
        assert(!(dry.v.paths || []).some(function (p) { return /new\.zip$/i.test(String(p)); }), 'dry-run 不得含 new.zip');
        assert(ex.reclaim.cleanTotal === 200, 'cleanTotal 应为 200，实际 ' + ex.reclaim.cleanTotal);
        return 'old-files=200; dry-run=200';
      });
    },
  },
  {
    id: 'g07', ask: '空目录的可释放量是多少？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g07');
        mkdirp(root, 'Users/Test/empty-dir');
        w(root, 'Users/Test/Documents/a.txt', 10);
        const { ex } = await scanAndExplain(sess, root);
        const ed = cleanItem(ex, 'empty-dirs');
        assert(ed && ed.estBytes === 0, 'empty-dirs estBytes 应为 0（空目录不占数据），实际 ' + JSON.stringify(ed));
        assert(ex.reclaim.cleanTotal === 0, 'cleanTotal 应为 0，实际 ' + ex.reclaim.cleanTotal);
        const dry = await sess.call('disk_clean', { type: 'empty-dirs' });
        assert(!dry.isError && dry.v && dry.v.ok && dry.v.dryRun === true, 'dry-run empty-dirs 失败：' + JSON.stringify(dry.v).slice(0, 200));
        assert(dry.v.estBytes === 0, 'dry-run estBytes 应为 0，实际 ' + dry.v.estBytes);
        assert((dry.v.paths || []).some(function (p) { return /empty-dir$/i.test(String(p)); }), 'dry-run 应列出空目录路径');
        return 'empty-dirs=0 B（仍列出候选路径）';
      });
    },
  },
  {
    id: 'g08', ask: '混合树：哪些能释放、哪些只是提示？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g08');
        w(root, 'Users/Test/AppData/Local/Temp/j.tmp', 1000);
        const buf = Buffer.alloc(500, 0x5A);
        w(root, 'Users/Test/Documents/a.bin', buf);
        w(root, 'Users/Test/Documents/longer-name.bin', buf);
        w(root, 'Media/old.mkv', 2000, { daysOld: 60 });
        w(root, 'Users/Test/Downloads/old.zip', 300, { daysOld: 20 });
        mkdirp(root, 'Users/Test/empty-dir');
        const { ex } = await scanAndExplain(sess, root);
        const expect = { 'junk-temp': 1000, duplicates: 500, 'stale-large': 2000, 'old-files': 300, 'empty-dirs': 0 };
        let sum = 0;
        for (const type of Object.keys(expect)) {
          const item = cleanItem(ex, type);
          assert(item && item.estBytes === expect[type], type + ' estBytes 应为 ' + expect[type] + '，实际 ' + JSON.stringify(item));
          sum += expect[type];
          const dry = await sess.call('disk_clean', { type: type });
          assert(!dry.isError && dry.v && dry.v.ok && dry.v.dryRun === true, type + ' dry-run 失败：' + JSON.stringify(dry.v).slice(0, 200));
          assert(dry.v.estBytes === expect[type], type + ' dry-run estBytes 应为 ' + expect[type] + '，实际 ' + dry.v.estBytes);
        }
        assert(ex.reclaim.cleanTotal === sum, 'cleanTotal 应为各 clean 建议之和 ' + sum + '，实际 ' + ex.reclaim.cleanTotal);
        assert(!ex.reclaim.clean.some(function (x) { return x.type === 'unused-programs' || x.type === 'manual-cleanup' || x.type === 'created-old'; }),
          'review 类（unused-programs/manual-cleanup/created-old）不得进入 clean 桶');
        assert(Array.isArray(ex.reclaim.review), 'reclaim.review 应为数组');
        return 'cleanTotal=3800; 各类型 estBytes 与 dry-run 一致；review 不计入';
      });
    },
  },
  {
    id: 'g09', ask: 'OneDrive 云同步目录里的 4 KB 能释放吗？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g09');
        w(root, 'Users/Test/OneDrive/Temp/cloud.tmp', 4096);
        w(root, 'Users/Test/Documents/keep.txt', 10);
        const { ex } = await scanAndExplain(sess, root);
        assert(ex.totalBytes === 4106, 'totalBytes 应统计云同步文件（4106），实际 ' + ex.totalBytes);
        assert(ex.reclaim.cleanTotal === 0, 'OneDrive 文件不得计入可释放量，实际 cleanTotal=' + ex.reclaim.cleanTotal);
        assert(!cleanItem(ex, 'junk-temp'), 'OneDrive/Temp 不应产生 junk-temp 建议');
        const dry = await sess.call('disk_clean', { type: 'junk-temp' });
        const paths = (dry.v && dry.v.paths) || [];
        assert(!paths.some(function (p) { return /cloud\.tmp$/i.test(String(p)); }), 'dry-run junk-temp 不得含 OneDrive 文件');
        return 'totalBytes=4106; cleanTotal=0（云同步不参与清理）';
      });
    },
  },
  {
    id: 'g10', ask: '只读清单（WSL vhdx）4 KB 能自动清理吗？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g10');
        w(root, 'Users/Test/AppData/Local/Docker/wsl/data/ext4.vhdx', 4096);
        const { ex } = await scanAndExplain(sess, root);
        const mc = (ex.reclaim.review || []).filter(function (x) { return x.type === 'manual-cleanup'; })[0];
        assert(mc && mc.estBytes === 4096, 'manual-cleanup 应进入 review 且 estBytes=4096，实际 ' + JSON.stringify(mc));
        assert(ex.reclaim.cleanTotal === 0, '只读提示不得计入 cleanTotal，实际 ' + ex.reclaim.cleanTotal);
        assert(!ex.reclaim.clean.some(function (x) { return x.type === 'manual-cleanup'; }), 'manual-cleanup 不得进 clean 桶');
        const up = (ex.reclaim.review || []).filter(function (x) { return x.type === 'unused-programs'; })[0];
        if (up) assert(up.risk === 'unknown', 'unused-programs 若存在其 risk 必须为 unknown，实际 ' + up.risk);
        const dry = await sess.call('disk_clean', { type: 'junk-temp' });
        const paths = (dry.v && dry.v.paths) || [];
        assert(!paths.some(function (p) { return /ext4\.vhdx$/i.test(String(p)); }), '只读保留对象不得成为清理候选');
        return 'review manual-cleanup=4096; cleanTotal=0';
      });
    },
  },
  {
    id: 'g11', ask: '还没扫描过，能解释占用吗？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const ex = await sess.call('disk_explain_usage', {});
        assert(ex.isError === true, '无报告时 explain 应报错（isError）');
        assert(/尚无扫描报告/.test(ex.v.error || '') && /disk_scan/.test(ex.v.error || ''),
          '无报告错误应说明并提示先 disk_scan，实际：' + JSON.stringify(ex.v).slice(0, 200));
        return '拒绝：尚无扫描报告 + 提示 disk_scan（可重试）';
      });
    },
  },
  {
    id: 'g12', ask: '这份报告是 48 小时前的，还能当真吗？',
    fn: async function () {
      return withSession({}, async function (sess, home) {
        writeReport(home, {
          generatedAt: new Date(Date.now() - 48 * 3600000).toISOString(),
          summary: { totalBytes: 4096, roots: ['C:\\Fixture\\'], excludes: [] },
          category: [], junk: [],
          suggestions: [{ type: 'junk-temp', title: '清理临时与缓存文件', risk: 'low', estBytes: 1000, items: [], paths: [] }],
        });
        const ex = (await sess.call('disk_explain_usage', {})).v;
        assert(ex.provenance && ex.provenance.stale === true, '过期报告应标 provenance.stale=true，实际 ' + JSON.stringify(ex.provenance));
        assert(ex.reclaim.cleanTotal === 1000, 'reclaim 仍来自该报告（1000），实际 ' + ex.reclaim.cleanTotal);
        assert(/不重新扫描/.test(ex.note || '') || /provenance/.test(ex.note || ''), 'note 应提示数字来自报告且可能过期');
        return 'provenance.stale=true; cleanTotal=1000（标注过期）';
      });
    },
  },
  {
    id: 'g13', ask: '只看某一类（junk/stale/duplicates/uncategorized）时口径如何？',
    fn: async function () {
      return withSession({}, async function (sess, home) {
        writeReport(home, {
          generatedAt: nowIso(),
          summary: { totalBytes: 10000, roots: ['C:\\Fixture\\'], excludes: [] },
          category: [{ label: '临时/缓存', bytes: 1000, count: 1 }],
          topDirs: [],
          junk: [{ label: '用户临时目录', bytes: 1000, count: 1 }],
          suggestions: [
            { type: 'junk-temp', title: '清理临时与缓存文件', risk: 'low', estBytes: 1000, items: [], paths: [] },
            { type: 'stale-large', title: '清理长期未使用的大文件', risk: 'medium', estBytes: 2000, items: [], paths: [] },
            { type: 'duplicates', title: '删除重复文件', risk: 'medium', estBytes: 500, groups: [] },
          ],
          uncategorizedTop: [{ ext: 'xyz', bytes: 3000 }],
        });
        const junk = (await sess.call('disk_explain_usage', { section: 'junk' })).v;
        assert(junk.junkTotal === 1000 && !junk.reclaim, 'section=junk 应只返回 junk 相关（无 reclaim）');
        const stale = (await sess.call('disk_explain_usage', { section: 'stale' })).v;
        assert(Array.isArray(stale.stale) && stale.stale.some(function (s) { return s.type === 'stale-large'; }) && !stale.junkTotal,
          'section=stale 应只返回 stale 列表');
        const dup = (await sess.call('disk_explain_usage', { section: 'duplicates' })).v;
        assert(Array.isArray(dup.duplicates) && dup.duplicates.length === 1 && !dup.junkTotal, 'section=duplicates 应只返回 duplicates');
        const unc = (await sess.call('disk_explain_usage', { section: 'uncategorized' })).v;
        assert(Array.isArray(unc.uncategorizedTop) && unc.uncategorizedTop[0].ext === 'xyz', 'section=uncategorized 应返回 uncategorizedTop');
        const all = (await sess.call('disk_explain_usage', { section: 'all' })).v;
        assert(all.reclaim && all.reclaim.cleanTotal === 3500, 'section=all 应给出 reclaim.cleanTotal=3500，实际 ' + (all.reclaim && all.reclaim.cleanTotal));
        return 'junk/stale/duplicates/uncategorized 子段语义保持；all 给 reclaim';
      });
    },
  },
  {
    id: 'g14', ask: 'limit 与非法 section 的边界？',
    fn: async function () {
      return withSession({}, async function (sess, home) {
        const topDirs = [];
        for (let i = 0; i < 5; i++) topDirs.push({ path: 'C:\\Fixture\\Users\\Test\\AppData\\Local\\Temp\\cache' + i, bytes: 1000 });
        writeReport(home, {
          generatedAt: nowIso(),
          summary: { totalBytes: 5000, roots: ['C:\\Fixture\\'], excludes: [] },
          category: [{ label: '临时/缓存', bytes: 5000, count: 5 }],
          topDirs: topDirs, junk: [],
          suggestions: [],
        });
        const lo = (await sess.call('disk_explain_usage', { limit: -5 })).v;
        const loCat = (lo.categories || []).filter(function (c) { return c.label === '临时/缓存'; })[0];
        assert(loCat && loCat.examples.length === 1, 'limit=-5 应夹到 1，实际 examples=' + (loCat && loCat.examples.length));
        const hi = (await sess.call('disk_explain_usage', { limit: 99 })).v;
        const hiCat = (hi.categories || []).filter(function (c) { return c.label === '临时/缓存'; })[0];
        assert(hiCat && hiCat.examples.length === 5 && hiCat.examples.length <= 20, 'limit=99 应夹到 20 且只有 5 条示例，实际 ' + (hiCat && hiCat.examples.length));
        const bad = await sess.call('disk_explain_usage', { section: 'bogus' });
        assert(bad.isError === true && /未知 section/.test(bad.v.error || '') && /all/.test(bad.v.error || ''),
          '非法 section 应拒绝并列出可用值，实际：' + JSON.stringify(bad.v).slice(0, 160));
        return 'limit 夹取 [1,20]；非法 section 拒绝并给可用值';
      });
    },
  },
  {
    id: 'g15', ask: '未分类的 4 KB 能算可释放量吗？',
    fn: async function () {
      return withSession({}, async function (sess, home) {
        writeReport(home, {
          generatedAt: nowIso(),
          summary: { totalBytes: 10000, roots: ['C:\\Fixture\\'], excludes: [] },
          category: [], junk: [], suggestions: [],
          uncategorizedTop: [{ ext: 'xyz', bytes: 4000 }],
        });
        const ex = (await sess.call('disk_explain_usage', {})).v;
        assert(ex.uncategorizedTop && ex.uncategorizedTop[0].ext === 'xyz' && ex.uncategorizedTop[0].pct === 40,
          'uncategorizedTop 应显示 xyz 40%，实际 ' + JSON.stringify(ex.uncategorizedTop));
        assert(ex.reclaim && ex.reclaim.clean.length === 0 && ex.reclaim.cleanTotal === 0,
          '未分类占用不得计入可释放量，实际 cleanTotal=' + (ex.reclaim && ex.reclaim.cleanTotal));
        return 'uncategorized xyz=40%; cleanTotal=0';
      });
    },
  },
  {
    id: 'g16', ask: '没带 token 就想执行？篡改候选？拒绝后能重试吗？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g16');
        w(root, 'Users/Test/AppData/Local/Temp/j.tmp', 1000);
        const keep = w(root, 'Users/Test/Documents/keep.txt', 10);
        await scanAndExplain(sess, root);
        const dry = await sess.call('disk_clean', { type: 'junk-temp' });
        assert(dry.v && dry.v.ok && dry.v.dryRun === true, '首次 dry-run 失败');
        const tok = dry.v.confirmToken;
        const noTok = await sess.call('disk_clean', { type: 'junk-temp', confirm: true });
        assert(noTok.isError === true && /confirmToken/.test(noTok.v.error || ''), '无 token 执行应被拒，实际 ' + JSON.stringify(noTok.v).slice(0, 160));
        const tamper = await sess.call('disk_clean', { type: 'junk-temp', paths: [keep], confirm: true, confirmToken: tok });
        assert(tamper.isError === true && /不匹配/.test(tamper.v.error || ''), '篡改 paths 应被拒，实际 ' + JSON.stringify(tamper.v).slice(0, 160));
        const retry = await sess.call('disk_clean', { type: 'junk-temp' });
        assert(!retry.isError && retry.v && retry.v.ok && retry.v.dryRun === true && retry.v.estBytes === 1000,
          '拒绝后应可重新 dry-run 成功（estBytes=1000），实际 ' + JSON.stringify(retry.v).slice(0, 200));
        assert(fs.existsSync(keep) && fs.existsSync(path.join(root, 'Users/Test/AppData/Local/Temp/j.tmp')),
          '只读基准不得执行清理（文件应仍在）');
        return '无 token 拒 / 篡改拒 / 重新 dry-run=1000；文件未动';
      });
    },
  },
  {
    id: 'g17', ask: 'quick 定向扫描后，可释放量只来自垃圾根吗？',
    fn: async function () {
      return withSession({}, async function (sess) {
        const root = makeTree('g17');
        w(root, 'Users/Test/AppData/Local/Temp/j.tmp', 1000);
        w(root, 'Media/old.mkv', 2000, { daysOld: 60 });
        const scan = await sess.call('disk_scan', { roots: [root], quick: true, mft: false, lang: 'zh' });
        assert(scan.v && scan.v.ok, 'quick scan 失败：' + JSON.stringify(scan.v).slice(0, 200));
        assert(scan.v.quick === true && scan.v.quickScope, 'quick 报告应带 quick:true 与 quickScope');
        assert((scan.v.summary.roots || []).length >= 1 && !(scan.v.summary.roots || []).some(function (p) { return path.resolve(String(p)).toLowerCase() === path.resolve(root).toLowerCase(); }),
          'quick 报告 summary.roots 应是垃圾根而不是扫描根整棵树，实际 ' + JSON.stringify(scan.v.summary.roots));
        const ex = (await sess.call('disk_explain_usage', {})).v;
        const jt = cleanItem(ex, 'junk-temp');
        assert(jt && jt.estBytes === 1000, 'quick 的 junk-temp 应为 1000，实际 ' + JSON.stringify(jt));
        assert(!cleanItem(ex, 'stale-large'), 'quick 未扫的 Media/old.mkv 不得计入 stale-large');
        assert(ex.totalBytes === 1000, 'quick totalBytes 应只含垃圾根（1000），实际 ' + ex.totalBytes);
        assert(ex.reclaim.cleanTotal === 1000, 'quick cleanTotal 应为 1000，实际 ' + ex.reclaim.cleanTotal);
        return 'quick:true; roots=垃圾根; total=1000; 未扫区域不计';
      });
    },
  },
  {
    id: 'g18', ask: '报告总大小为 0 时还能算占比吗？',
    fn: async function () {
      return withSession({}, async function (sess, home) {
        writeReport(home, {
          generatedAt: nowIso(),
          summary: { totalBytes: 0, roots: [], excludes: [] },
          category: [], junk: [], suggestions: [],
        });
        const ex = await sess.call('disk_explain_usage', {});
        assert(ex.isError === true, 'totalBytes=0 时 explain 应拒绝');
        assert(/总大小为 0/.test(ex.v.error || '') && /disk_scan/.test(ex.v.error || ''),
          '错误应说明总大小为 0 并提示重新 disk_scan，实际：' + JSON.stringify(ex.v).slice(0, 200));
        return '拒绝：总大小为 0 + 提示重新 disk_scan';
      });
    },
  },
];

async function runGroup(g) {
  const t0 = Date.now();
  try {
    const detail = await g.fn();
    return { id: g.id, ask: g.ask, pass: true, detail: detail || '', ms: Date.now() - t0 };
  } catch (e) {
    return { id: g.id, ask: g.ask, pass: false, detail: (e && e.message) || String(e), ms: Date.now() - t0 };
  }
}

(async function main() {
  makeBase();
  const selected = GROUPS.filter(function (g) { return !ONLY || ONLY.indexOf(g.id) >= 0; });
  const results = [];
  try {
    for (const g of selected) {
      const r = await runGroup(g);
      results.push(r);
      if (!AS_JSON) {
        console.log((r.pass ? 'PASS ' : 'FAIL ') + r.id + '  ' + r.ask + (r.pass ? '' : '\n      ' + r.detail) + (r.pass ? '  [' + r.ms + 'ms]' : ''));
      }
    }
  } finally {
    try { if (BASE) fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  }
  const passed = results.filter(function (r) { return r.pass; }).length;
  const failed = results.length - passed;
  const out = {
    mode: 'mcp-dialog-bench',
    version: VERSION,
    groups: results,
    summary: { total: results.length, passed: passed, failed: failed },
    env: { node: process.version, platform: process.platform, arch: process.arch },
  };
  if (OUT_FILE) {
    try { fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2), 'utf8'); } catch (e) { /* 忽略写失败，stdout 仍有结果 */ }
  }
  if (AS_JSON) console.log(JSON.stringify(out, null, 2));
  else console.log('\n==== MCP DIALOG BENCH: ' + passed + '/' + results.length + ' passed ====');
  if (failed > 0) process.exit(1);
})().catch(function (e) {
  console.error('FATAL: ' + ((e && e.stack) || String(e)));
  process.exit(1);
});
