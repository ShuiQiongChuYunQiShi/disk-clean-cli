// test/age-clean.js — v0.12 按年龄清理（lib/age.js + old-files 建议 + clean --older-than）
//
// 覆盖：
//   1) duration 解析 / isOldEnough（mtime+birthtime，atime 不参与）/ 年龄分桶；
//   2) junkRootFor（垃圾根目录 = 最浅命中前缀）；
//   3) 隔离合成树扫描：old-files 建议（阈值/云同步排除/ageDays）、ageBuckets、junk-temp 根目录；
//   4) clean.validate/execute 的 olderThan：junk-temp 子树年龄展开、stale-large/old-files 过滤、
//      非法格式、不支持的类型、dry-run 提示；
//   5) CLI 端到端（隔离 HOME 的 dry-run）。
//
// 注：Windows 上 Node 只能改 mtime，改不了 CreationTime；测试用一段 PowerShell 把夹具的
// CreationTime/LastWriteTime 一起回拨（与真实「旧文件」的语义一致：两个时间戳都旧）。
'use strict';
require('./_isolate.js');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync, execFileSync } = require('child_process');
const age = require('../lib/age.js');
const rules = require('../lib/rules.js');
const clean = require('../lib/clean.js');
const engine = require('../lib/engine.js');

const repo = path.join(__dirname, '..');
const cli = path.join(repo, 'bin', 'disk-clean.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
function low(p) { return String(p || '').toLowerCase(); }

function backdate(paths, daysAgo) {
  const list = paths.filter(function (p) { return fs.existsSync(p); });
  if (!list.length) return;
  const lines = list.map(function (p) {
    const q = String(p).replace(/'/g, "''");
    return "$i = Get-Item -LiteralPath '" + q + "' -Force; $i.CreationTime = (Get-Date).AddDays(-" + daysAgo + "); $i.LastWriteTime = (Get-Date).AddDays(-" + daysAgo + ");";
  }).join(' ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lines], { encoding: 'utf8', timeout: 120000, windowsHide: true });
  if (r.status !== 0) throw new Error('backdate failed: ' + String((r.stderr || r.stdout || '')).slice(0, 200));
}

function runCli(args, home) {
  return execFileSync('node', [cli].concat(args), {
    encoding: 'utf8', timeout: 120000, windowsHide: true,
    env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }),
  });
}
function runCliFail(args, home) {
  try { return { status: 0, out: runCli(args, home), err: '' }; }
  catch (e) { return { status: e.status || 1, out: String(e.stdout || ''), err: String(e.stderr || '') }; }
}

(async function () {
  const DAY = age.DAY_MS;

  // ---------------- 1) parseDuration ----------------
  assert(age.parseDuration('24h') === 24 * 3600 * 1000, '24h');
  assert(age.parseDuration('7d') === 7 * DAY, '7d');
  assert(age.parseDuration('2w') === 14 * DAY, '2w');
  assert(age.parseDuration('1y') === 365 * DAY, '1y');
  assert(age.parseDuration(' 30D ') === 30 * DAY, '大小写/空白容忍');
  for (const bad of ['', '0h', '-1d', '1.5d', '30', 'h', '30m', 'abc', '1000y', null, 5]) {
    assert(age.parseDuration(bad) === null, '非法 duration 应返回 null：' + JSON.stringify(bad));
  }

  // ---------------- 2) isOldEnough / bucketKey ----------------
  const T0 = 1700000000000;
  assert(age.isOldEnough({ mtimeMs: T0 - 2 * DAY, birthtimeMs: T0 - 10 * DAY }, T0 - DAY) === true, 'mtime+birthtime 都旧 → true');
  assert(age.isOldEnough({ mtimeMs: T0 - 0.5 * DAY, birthtimeMs: T0 - 10 * DAY }, T0 - DAY) === false, 'mtime 较新 → false');
  assert(age.isOldEnough({ mtimeMs: T0 - 10 * DAY, birthtimeMs: T0 - 0.5 * DAY }, T0 - DAY) === false, 'birthtime 较新 → false');
  assert(age.isOldEnough({ mtimeMs: T0 - 10 * DAY }, T0 - DAY) === true, '缺 birthtime 时只看 mtime');
  assert(age.isOldEnough({ mtimeMs: NaN, birthtimeMs: T0 - 10 * DAY }, T0 - DAY) === false, '没有有效 mtime → 判否');
  assert(age.isOldEnough({ mtimeMs: T0 - 10 * DAY, atimeMs: T0 }, T0 - DAY) === true, 'atime 不参与判定');
  assert(age.isOldEnough({ mtimeMs: T0 - DAY }, T0 - DAY) === false, '恰好等于 cutoff 不算旧');
  assert(age.bucketKey(10 * DAY) === '<30d', 'bucket <30d');
  assert(age.bucketKey(45 * DAY) === '30-90d', 'bucket 30-90d');
  assert(age.bucketKey(200 * DAY) === '90-365d', 'bucket 90-365d');
  assert(age.bucketKey(500 * DAY) === '365-730d', 'bucket 365-730d');
  assert(age.bucketKey(900 * DAY) === '>730d', 'bucket >730d');
  assert(age.BUCKET_KEYS.length === 5, '5 个年龄分桶');

  // ---------------- 3) junkRootFor ----------------
  function segsOf(p) { return low(p).replace(/^[a-z]:[\\/]/, '').split(/[\\/]+/).filter(Boolean); }
  const r1 = rules.junkRootFor(segsOf('C:\\Users\\X\\AppData\\Local\\Temp\\sop-abc\\deep'));
  assert(r1 && r1.label === '用户临时目录' && r1.segs.join('/') === 'users/x/appdata/local/temp', 'junkRootFor → AppData/Local/Temp，实际 ' + JSON.stringify(r1));
  const r2 = rules.junkRootFor(segsOf('C:\\Users\\X\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache\\Cache_Data'));
  assert(r2 && r2.label === '浏览器缓存' && r2.segs[r2.segs.length - 1] === 'cache', 'junkRootFor → .../Cache，实际 ' + JSON.stringify(r2));
  const r3 = rules.junkRootFor(segsOf('C:\\Windows\\Prefetch'));
  assert(r3 && r3.label === 'Windows 预读取' && r3.segs.join('/') === 'windows/prefetch', 'junkRootFor → Windows/Prefetch');
  assert(rules.junkRootFor(segsOf('C:\\Users\\X\\Downloads\\proj')) === null, '无规则命中 → null');

  // ---------------- 4) 合成树扫描：old-files / ageBuckets / junk 根目录 ----------------
  // 夹具不能放在 os.tmpdir() 下：该路径本身含 AppData\Local\Temp，会让「用户临时目录」规则
  // 命中最外层前缀（junkRootFor 的语义正确，但测不到夹具自己的根）。改用 tmpdir 的上级目录。
  let tmp;
  try {
    tmp = path.join(path.dirname(os.tmpdir()), 'dsk-age-scratch-' + process.pid + '-' + Date.now());
    fs.mkdirSync(tmp, { recursive: true });
  } catch (e) {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-age-'));
  }
  try {
    const tree = path.join(tmp, 'tree');
    const dlProj = path.join(tree, 'Downloads', 'projA');
    const cloudDir = path.join(tree, 'Downloads', 'OneDrive');
    const cacheRoot = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Cache');
    const cacheSub = path.join(cacheRoot, 'Cache_Data');
    fs.mkdirSync(dlProj, { recursive: true });
    fs.mkdirSync(cloudDir, { recursive: true });
    fs.mkdirSync(cacheSub, { recursive: true });
    const oldFile = path.join(dlProj, 'old.bin');
    const newFile = path.join(dlProj, 'new.bin');
    const cloudFile = path.join(cloudDir, 'old.bin');
    const cacheFile = path.join(cacheSub, 'c.dat');
    fs.writeFileSync(oldFile, Buffer.alloc(2048, 'x'));
    fs.writeFileSync(newFile, Buffer.alloc(1024, 'y'));
    fs.writeFileSync(cloudFile, Buffer.alloc(2048, 'z'));
    fs.writeFileSync(cacheFile, Buffer.alloc(100, 't'));
    backdate([oldFile, cloudFile, cacheFile, cacheSub, cacheRoot], 3);

    const cfgFile = path.join(tmp, 'cfg.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ thresholds: { oldMinDays: 1, oldMinBytes: 1024 } }));
    const repFile = path.join(tmp, 'rep.json');
    const r = await engine.run(['--roots', tree, '--suggest', '--report', repFile, '--config', cfgFile]);
    assert(r && r.exitCode === 0, 'scan 应成功 exit=0，实际 ' + JSON.stringify(r && r.exitCode));
    const rep = JSON.parse(fs.readFileSync(repFile, 'utf8'));

    const of = (rep.suggestions || []).find(function (s) { return s.type === 'old-files'; });
    assert(of && Array.isArray(of.items) && of.items.length === 1, 'old-files 建议应只含 1 个老旧文件，实际 ' + JSON.stringify(of));
    assert(low(of.items[0].path) === low(oldFile), 'old-files 命中应为旧文件，实际 ' + of.items[0].path);
    assert(!of.items.some(function (it) { return low(it.path).indexOf('onedrive') >= 0; }), 'OneDrive 云同步文件不得进入 old-files');
    assert(of.items[0].ageDays >= 3, 'old-files 应带 ageDays >= 3，实际 ' + of.items[0].ageDays);
    assert(/1 天/.test(of.note) && /1\.0 KB/.test(of.note), 'old-files note 应读实际阈值，实际：' + of.note);

    const jt = (rep.suggestions || []).find(function (s) { return s.type === 'junk-temp'; });
    assert(jt && Array.isArray(jt.paths), 'junk-temp 建议应存在');
    assert(jt.paths.some(function (p) { return low(p) === low(cacheRoot); }), 'junk-temp 候选应是根目录 ' + cacheRoot + '，实际 ' + JSON.stringify(jt.paths));
    assert(!jt.paths.some(function (p) { return low(p) === low(cacheSub); }), 'junk-temp 不应记录采样的深层子目录');

    assert(Array.isArray(rep.ageBuckets) && rep.ageBuckets.length === 5, '报告应含 5 个年龄分桶');
    const sumB = rep.ageBuckets.reduce(function (a, b) { return a + (b.bytes || 0); }, 0);
    assert(sumB === rep.summary.totalBytes, 'ageBuckets 字节之和应等于总大小：' + sumB + ' vs ' + rep.summary.totalBytes);
    const lt30 = rep.ageBuckets.find(function (b) { return b.bucket === '<30d'; });
    assert(lt30 && lt30.files >= 4, '3 天前的文件应落在 <30d 桶，实际 ' + JSON.stringify(lt30));
    const md = fs.readFileSync(repFile.replace(/\.json$/i, '.md'), 'utf8');
    // F1：保留默认语言选择验证——不强制中文，按 i18n.detect 的实际选择断言对应语言段落。
    const defaultLang = require('../lib/i18n.js').detect('');
    if (defaultLang === 'zh') {
      assert(md.indexOf('文件年龄分布') >= 0 && md.indexOf('File age distribution') < 0, '默认 zh 时 Markdown 应包含中文年龄分布段');
    } else {
      assert(md.indexOf('File age distribution') >= 0 && md.indexOf('文件年龄分布') < 0, '默认 en 时 Markdown 应包含英文年龄分布段');
    }
    // F1：显式中英文各自可断言（不靠环境强设中文掩盖英文环境失败）
    const repZhFile = path.join(tmp, 'rep-zh.json');
    const repEnFile = path.join(tmp, 'rep-en.json');
    const rZh = await engine.run(['--roots', tree, '--suggest', '--report', repZhFile, '--config', cfgFile, '--lang', 'zh']);
    assert(rZh && rZh.exitCode === 0, 'zh 扫描应成功');
    assert(fs.readFileSync(repZhFile.replace(/\.json$/i, '.md'), 'utf8').indexOf('文件年龄分布') >= 0, '显式 zh 应输出中文年龄分布段');
    const rEn = await engine.run(['--roots', tree, '--suggest', '--report', repEnFile, '--config', cfgFile, '--lang', 'en']);
    assert(rEn && rEn.exitCode === 0, 'en 扫描应成功');
    const mdEn = fs.readFileSync(repEnFile.replace(/\.json$/i, '.md'), 'utf8');
    assert(mdEn.indexOf('File age distribution') >= 0 && mdEn.indexOf('文件年龄分布') < 0, '显式 en 应输出英文年龄分布段');
    const repEn = JSON.parse(fs.readFileSync(repEnFile, 'utf8'));
    const ofEn = (repEn.suggestions || []).find(function (s) { return s.type === 'old-files'; });
    assert(ofEn && ofEn.items.length === 1 && low(ofEn.items[0].path) === low(oldFile), 'en 环境 old-files 建议结构应与语言无关');

    // ---------------- 5) clean validate/execute 的 olderThan ----------------
    const jroot = path.join(tmp, 'clean', 'AppData', 'Local', 'Temp');
    fs.mkdirSync(path.join(jroot, 'oldDir'), { recursive: true });
    fs.mkdirSync(path.join(jroot, 'mixedDir'), { recursive: true });
    fs.mkdirSync(path.join(jroot, 'newDir'), { recursive: true });
    const oldF = path.join(jroot, 'oldfile.dat');
    const newF = path.join(jroot, 'newfile.dat');
    const oldDirFile = path.join(jroot, 'oldDir', 'x.dat');
    const mixOld = path.join(jroot, 'mixedDir', 'old.dat');
    const mixNew = path.join(jroot, 'mixedDir', 'new.dat');
    const newDirFile = path.join(jroot, 'newDir', 'y.dat');
    fs.writeFileSync(oldF, Buffer.alloc(1000, '1'));
    fs.writeFileSync(newF, Buffer.alloc(500, '2'));
    fs.writeFileSync(oldDirFile, Buffer.alloc(2000, '3'));
    fs.writeFileSync(mixOld, Buffer.alloc(300, '4'));
    fs.writeFileSync(mixNew, Buffer.alloc(100, '5'));
    fs.writeFileSync(newDirFile, Buffer.alloc(400, '6'));
    backdate([oldF, oldDirFile, path.join(jroot, 'oldDir'), mixOld], 2);

    const jrep = {
      summary: { excludes: [], roots: [tmp] },
      suggestions: [
        { type: 'junk-temp', estBytes: 9999, items: [{ label: '用户临时目录', bytes: 9999, count: 3 }], paths: [jroot] },
        { type: 'stale-large', estBytes: 1500, items: [{ path: oldF, bytes: 1000 }, { path: newF, bytes: 500 }] },
        { type: 'old-files', estBytes: 1500, items: [{ path: oldF, bytes: 1000 }, { path: newF, bytes: 500 }] },
        { type: 'empty-dirs', estBytes: 0, count: 0, items: [] },
      ],
      emptyDirSample: [],
    };

    const v1 = clean.validate('junk-temp', [jroot], jrep, { olderThan: '1d' });
    assert(v1.ok && Array.isArray(v1.paths), 'junk-temp olderThan validate 应通过：' + JSON.stringify(v1));
    assert(v1.paths.length === 2, 'junk-temp 展开应得 2 项（oldDir + oldfile），实际 ' + JSON.stringify(v1.paths));
    const lp = v1.paths.map(low);
    assert(lp.indexOf(low(path.join(jroot, 'oldDir'))) >= 0, '全旧目录应被收录');
    assert(lp.indexOf(low(oldF)) >= 0, '旧文件应被收录');
    assert(lp.indexOf(low(newF)) < 0 && lp.indexOf(low(path.join(jroot, 'mixedDir'))) < 0, '新文件/混合目录不得收录');
    assert(v1.estBytes === 3000, 'estBytes 应为实测和 3000，实际 ' + v1.estBytes);
    assert(v1.olderThan === '1d', 'olderThan 回显');

    const v1b = clean.validate('junk-temp', [jroot], jrep);
    assert(v1b.ok && v1b.paths.length === 1 && low(v1b.paths[0]) === low(jroot), '不带 olderThan 时保持原有整根候选行为');

    const v2 = clean.validate('junk-temp', [jroot], jrep, { olderThan: '30d' });
    assert(!v2.ok && /没有超过指定年龄/.test(v2.error), '没有超过 30d 的候选应报错，实际 ' + JSON.stringify(v2));

    const v3 = clean.validate('junk-temp', [jroot], jrep, { olderThan: 'abc' });
    assert(!v3.ok && /不支持的年龄格式/.test(v3.error), '非法年龄格式应报错，实际 ' + JSON.stringify(v3));

    const v4 = clean.validate('empty-dirs', [], jrep, { olderThan: '1d' });
    assert(!v4.ok && /不支持 --older-than/.test(v4.error), 'empty-dirs 不支持 older-than，实际 ' + JSON.stringify(v4));

    const s1 = clean.validate('stale-large', [oldF, newF], jrep, { olderThan: '1d' });
    assert(s1.ok && s1.paths.length === 1 && low(s1.paths[0]) === low(oldF), 'stale-large olderThan 只留旧文件：' + JSON.stringify(s1));
    assert(s1.estBytes === 1000, 'stale-large olderThan estBytes=1000，实际 ' + s1.estBytes);

    const s2 = clean.validate('old-files', [oldF, newF], jrep, { olderThan: '1d' });
    assert(s2.ok && s2.paths.length === 1 && low(s2.paths[0]) === low(oldF), 'old-files olderThan 只留旧文件：' + JSON.stringify(s2));

    const s3 = clean.validate('old-files', [oldF, newF], jrep);
    assert(s3.ok && s3.paths.length === 2 && s3.estBytes === 1500, 'old-files 不带 olderThan 保持清单内两项');

    // v0.41.0：0 字节条目不得因 estBytes=0 被误判为“不在清单中”
    {
      const zeroF = path.join(jroot, 'zero.dat');
      fs.writeFileSync(zeroF, '');
      const zrep = {
        summary: { excludes: [], roots: [tmp] },
        suggestions: [{ type: 'stale-large', estBytes: 0, items: [{ path: zeroF, bytes: 0 }] }],
        emptyDirSample: [],
      };
      const z = clean.validate('stale-large', [zeroF], zrep);
      assert(z.ok && z.paths.length === 1 && low(z.paths[0]) === low(zeroF),
        '0 字节条目应通过清单校验（hasOwnProperty 而非真值判断）：' + JSON.stringify(z));
      const zBad = clean.validate('stale-large', [path.join(jroot, 'not-listed.dat')], zrep);
      assert(!zBad.ok && /不在陈旧大文件清单中/.test(zBad.error), '不在清单中的路径仍必须拒绝：' + JSON.stringify(zBad));
    }

    const pfr = clean.pathsFromReport('old-files', jrep);
    assert(pfr.length === 2, 'pathsFromReport 支持 old-files，实际 ' + JSON.stringify(pfr));

    const ex = await clean.execute('junk-temp', [jroot], jrep, true, { olderThan: '1d' });
    assert(ex.ok && ex.dryRun && ex.paths.length === 2 && /仅 1d 前/.test(ex.note), 'execute dry-run 应带 olderThan 提示：' + ex.note);

    // ---------------- 5b. v0.19：计划快照（now / cutoffMs 可注入）+ 游标续跑 ----------------
    // cutoff 边界：isOldEnough 要求 mtime 严格小于 cutoff（恰好等于不算旧）。
    const stOld = fs.statSync(oldF);
    const pBoundary = clean.buildPlan('junk-temp', [jroot], jrep, { olderThan: '1d', now: stOld.mtimeMs + DAY });
    assert(pBoundary.ok === false && /没有超过指定年龄/.test(pBoundary.error),
      'cutoff 恰好等于 mtime 不算旧（注入 now）：' + JSON.stringify(pBoundary));
    const pJustOld = clean.buildPlan('junk-temp', [jroot], jrep, { olderThan: '1d', now: stOld.mtimeMs + DAY + 1 });
    assert(pJustOld.ok === true && pJustOld.paths.map(low).indexOf(low(oldF)) >= 0, 'cutoff 比 mtime 大 1ms 即算旧');
    assert(pJustOld.cutoffMs === stOld.mtimeMs + 1, 'plan.cutoffMs 应等于 now - ms：' + pJustOld.cutoffMs);
    assert(Object.isFrozen(pJustOld), 'buildPlan 返回的计划对象不可变');
    // 显式 cutoffMs 优先于 now：即使 now 很晚，阈值仍固定在 token 绑定的那一刻（防漂移）
    const pFixed = clean.buildPlan('junk-temp', [jroot], jrep, { olderThan: '1d', cutoffMs: stOld.mtimeMs + 1, now: stOld.mtimeMs + 1000 * DAY });
    assert(pFixed.ok && pFixed.cutoffMs === stOld.mtimeMs + 1 &&
      JSON.stringify(pFixed.paths) === JSON.stringify(pJustOld.paths),
      '显式 cutoffMs 应覆盖 now（展开结果与绑定时刻一致）：' + JSON.stringify({ c: pFixed.cutoffMs, n: pFixed.paths && pFixed.paths.length }));

    // 游标续跑：7 个旧文件 + 1 个新文件；limit=3 分 3 批（3+3+1）
    const croot = path.join(tmp, 'clean2', 'AppData', 'Local', 'Temp');
    fs.mkdirSync(croot, { recursive: true });
    const oldFiles = [];
    for (let i = 1; i <= 7; i++) {
      const fp = path.join(croot, 'f' + String(i).padStart(2, '0') + '.dat');
      fs.writeFileSync(fp, Buffer.alloc(100 * i, 1));
      oldFiles.push(fp);
    }
    const freshFile = path.join(croot, 'fresh.dat');
    fs.writeFileSync(freshFile, Buffer.alloc(10, 2));
    backdate(oldFiles, 2);
    const crep = { summary: { excludes: [], roots: [tmp] }, suggestions: [{ type: 'junk-temp', estBytes: 1, items: [], paths: [croot] }], emptyDirSample: [] };
    const full = clean.buildPlan('junk-temp', [croot], crep, { olderThan: '1d', limit: 3 });
    assert(full.ok && full.paths.length === 3 && full.totalCount === 7 && full.remaining === 4 &&
      full.truncated === true && full.estPartial === true,
      '首批应 3/7 项且标记 truncated/estPartial：' + JSON.stringify({ n: full.paths && full.paths.length, t: full.totalCount, r: full.remaining, tr: full.truncated }));
    assert(typeof full.nextCursor === 'string' && full.nextCursor.indexOf('k1:') === 0, 'nextCursor 应为可续跑游标');
    assert(full.estBytes === 100 * (1 + 2 + 3), 'estBytes 应只统计本批 3 项：' + full.estBytes);
    const p2 = clean.buildPlan('junk-temp', [croot], crep, { olderThan: '1d', limit: 3, cursor: full.nextCursor });
    assert(p2.ok && p2.paths.length === 3 && p2.remaining === 1 && p2.truncated === true &&
      p2.paths.every(function (p) { return low(p) > low(full.paths[2]); }), '第二批应 3 项且接在首批之后');
    const p3 = clean.buildPlan('junk-temp', [croot], crep, { olderThan: '1d', limit: 3, cursor: p2.nextCursor });
    assert(p3.ok && p3.paths.length === 1 && p3.remaining === 0 && p3.truncated === false &&
      p3.estPartial === false && p3.nextCursor === null, '第三批应 1 项且结束');
    const seenAll = full.paths.concat(p2.paths, p3.paths).map(low);
    assert(new Set(seenAll).size === 7 && oldFiles.every(function (p) { return seenAll.indexOf(low(p)) >= 0; }),
      '三批并集应恰好覆盖 7 个旧文件（不重不漏）');
    // pagePlan 复用同一份计划切片（不重新遍历磁盘），结果应与重建一致（同 limit）
    const pg2 = clean.pagePlan(full, { cursor: full.nextCursor, limit: 3 });
    assert(pg2.ok && JSON.stringify(pg2.paths) === JSON.stringify(p2.paths), 'pagePlan 切片应与 buildPlan 一致');
    const pgAll = clean.pagePlan(full, { cursor: full.nextCursor });
    assert(pgAll.ok && pgAll.paths.length === 4 && pgAll.remaining === 0 && pgAll.nextCursor === null,
      'pagePlan 默认 limit=500 应一次取完游标之后的 4 项');
    // 非法 / 过期游标
    const badCur = clean.buildPlan('junk-temp', [croot], crep, { olderThan: '1d', cursor: 'not-a-cursor' });
    assert(!badCur.ok && /无效的 cursor/.test(badCur.error), '非法 cursor 应报错');
    const beyond = clean.buildPlan('junk-temp', [croot], crep, { olderThan: '1d', cursor: clean.encodeCursor(oldFiles[6]) });
    assert(!beyond.ok && /cursor 之后/.test(beyond.error), 'cursor 之后无候选应报错（不静默 ok）');
    // 逐批执行（注入 runPS 模拟移走，不触碰真实回收站）
    const removed = [];
    const fakeRunPS = function (script) {
      const mm = /ReadAllText\('([^']+)'/.exec(script);
      const list = JSON.parse(fs.readFileSync(mm[1].replace(/''/g, "'"), 'utf8'));
      for (const p of list) { try { fs.rmSync(p, { force: true }); removed.push(p); } catch (e) { /* ignore */ } }
      return { ok: true, out: 'OK ' + list.length, err: '' };
    };
    let page = full;
    let execTotal = 0, execFreed = 0, guardLoop = 0;
    while (page && page.paths.length) {
      guardLoop++;
      const rr = await clean.execute('junk-temp', page.paths, crep, false, { olderThan: '1d', cutoffMs: full.cutoffMs, plan: page, runPS: fakeRunPS });
      assert(rr.ok && !rr.partial, '逐批执行应成功：' + JSON.stringify(rr));
      execTotal += rr.executed;
      execFreed += rr.freedBytes;
      if (!page.nextCursor) break;
      page = clean.pagePlan(full, { cursor: page.nextCursor, limit: 3 });
    }
    assert(guardLoop === 3 && execTotal === 7 && removed.length === 7 && execFreed === 100 * (1 + 2 + 3 + 4 + 5 + 6 + 7),
      '逐批执行应处理全部 7 项且实测释放 2800：' + JSON.stringify({ guardLoop, execTotal, removed: removed.length, execFreed }));
    assert(oldFiles.every(function (p) { return !fs.existsSync(p); }) && fs.existsSync(freshFile), '旧文件已移走、新文件保留');

    // ---------------- 6) CLI 端到端（隔离 HOME，仅 dry-run） ----------------
    const home = process.env.USERPROFILE;
    const repCli = path.join(tmp, 'cli-rep.json');
    fs.writeFileSync(repCli, JSON.stringify(jrep));
    const out1 = runCli(['clean', 'junk-temp', '--dry-run', '--older-than', '1d', '--report', repCli], home);
    assert(out1.indexOf(path.join(jroot, 'oldDir')) >= 0, 'CLI dry-run 应列出 oldDir：' + out1.slice(0, 400));
    assert(out1.indexOf(newF) < 0, 'CLI dry-run 不得列出新文件');
    const out2 = runCli(['clean', 'junk-temp', '--dry-run', '--report', repCli], home);
    assert(out2.indexOf(jroot) >= 0, 'CLI 不带 olderThan 应输出根目录');
    const bad = runCliFail(['clean', 'junk-temp', '--older-than', 'abc', '--report', repCli], home);
    assert(bad.status !== 0 && /不支持的年龄格式/.test(bad.err + bad.out), 'CLI 非法年龄应非零退出并报错：' + (bad.err + bad.out).slice(0, 200));
    // v0.19：--continue 作为布尔开关（不吞掉类型）并可预览；recycle-bin 不支持 --continue
    const out3 = runCli(['clean', 'junk-temp', '--dry-run', '--older-than', '1d', '--continue', '--report', repCli], home);
    assert(out3.indexOf(path.join(jroot, 'oldDir')) >= 0 && out3.indexOf('确认执行请加 --yes') >= 0,
      'CLI --continue dry-run 应正常预览：' + out3.slice(0, 300));
    const badRb = runCliFail(['clean', 'recycle-bin', '--continue', '--report', repCli], home);
    assert(badRb.status !== 0 && /不支持 --continue/.test(badRb.err + badRb.out), 'recycle-bin --continue 应明确拒绝：' + (badRb.err + badRb.out).slice(0, 200));
  } finally {
    rmrf(tmp);
  }

  console.log('PASS age-clean.js');
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
