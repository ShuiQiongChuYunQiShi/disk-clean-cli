// lib/dedup.js — 全盘哈希去重检测（可选硬链接合并）
// 策略：遍历收集 >minBytes 文件（排除系统/程序目录）→ 按大小分组 →
//       head/tail 两阶段哈希 → 小文件全哈希确认 → 输出重复组 + 可释放空间。
// 硬链接合并默认关闭（--hardlink --yes 才执行），可回滚（保留原始文件先备份）。
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const guard = require('./guard.js');
const audit = require('./audit.js');
const statefile = require('./statefile.js');
const drivesLib = require('./drives.js');
const limiterLib = require('./limiter.js');

const DUP_MIN_DEFAULT = 1 << 20;        // 默认 ≥1MB
const HEAD_LEN = 64 * 1024;             // head 哈希长度
const TAIL_LEN = 64 * 1024;             // tail 哈希长度
const FULL_LIMIT = 32 * 1024 * 1024;    // ≤32MB 直接全哈希
const CONCURRENCY = 16;

// 排除的系统目录段（小写，命中任意即跳过该目录树）
const SKIP_SEGS = ['windows', 'program files', 'program files (x86)', 'programdata', 'winsxs',
  'system volume information', '$recycle.bin', 'recycler', 'system32', 'syswow64',
  'node_modules', '\\$extend', 'appdata', 'onedrive'];
const SKIP_APP_ZONE = ['steamapps', 'wegameapps', 'epic', 'battlenet', 'gog games'];

function low(s) { return String(s || '').toLowerCase(); }

function isSkip(segs) {
  for (const s of segs) {
    const l = low(s);
    if (SKIP_SEGS.indexOf(l) >= 0) return true;
    if (l.charAt(0) === '$') return true;
  }
  // 程序目录（第二层 Program Files 下的应用数据跳过？不——跳过 Program Files 本身）
  return false;
}

function hashRange(p, start, len) {
  return new Promise(function(resolve, reject) {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(p, { start: start, end: start + Math.max(0, len - 1) });
    s.on('data', function(d) { h.update(d); });
    s.on('end', function() { resolve(h.digest('hex')); });
    s.on('error', reject);
  });
}
function hashFull(p) {
  return new Promise(function(resolve, reject) {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(p);
    s.on('data', function(d) { h.update(d); });
    s.on('end', function() { resolve(h.digest('hex')); });
    s.on('error', reject);
  });
}

// ---------- 跨卷统计 ----------
// 硬链接只能在同一卷内建立，所以跨卷重复组只能“报告 + 建议人工移盘”，不能合并。
// 返回每组的卷列表与是否跨卷，并汇总“可硬链接节省”与“仅报告”的字节数。
function summarizeVolumes(groups) {
  let crossVolumeGroups = 0, crossVolumeBytes = 0, sameVolumeSaveBytes = 0;
  const annotated = (groups || []).map(function (g) {
    const vols = [];
    for (const f of (g && g.files) || []) {
      const p = f && typeof f === 'object' ? f.path : f;
      const root = String(path.parse(String(p || '')).root || '').replace(/\//g, '\\').toUpperCase();
      if (root && vols.indexOf(root) < 0) vols.push(root);
    }
    const crossVolume = vols.length > 1;
    const save = (g && g.size || 0) * Math.max(0, ((g && g.files) || []).length - 1);
    if (crossVolume) { crossVolumeGroups++; crossVolumeBytes += save; }
    else sameVolumeSaveBytes += save;
    return { group: g, volumes: vols, crossVolume: crossVolume, saveBytes: save };
  });
  return {
    groups: annotated,
    crossVolumeGroups: crossVolumeGroups,
    crossVolumeBytes: crossVolumeBytes,
    sameVolumeSaveBytes: sameVolumeSaveBytes,
  };
}

// 跨卷“移盘预览”（只读）：把每个跨卷组的副本集中到文件最多的那个盘，
// 之后就能同卷硬链接。按目标盘汇总：可合并的组数/字节、需要移动的副本数。
// 只是建议，不移动任何文件。
function crossVolumePlan(groups) {
  const summary = summarizeVolumes(groups);
  const targets = {};
  for (const a of summary.groups) {
    if (!a.crossVolume) continue;
    const g = a.group || {};
    const byVol = {};
    for (const f of (g.files || [])) {
      const p = f && typeof f === 'object' ? f.path : f;
      const root = String(path.parse(String(p || '')).root || '').replace(/\//g, '\\').toUpperCase();
      if (root) byVol[root] = (byVol[root] || 0) + 1;
    }
    const vols = Object.keys(byVol);
    if (vols.length < 2) continue;
    // 目标盘 = 该组副本最多的盘（移动次数最少）；平手时按盘符稳定排序。
    vols.sort(function (x, y) { return (byVol[y] - byVol[x]) || (x < y ? -1 : 1); });
    const target = vols[0];
    const total = (g.files || []).length;
    const rec = targets[target] || (targets[target] = { target: target, groups: 0, mergeableBytes: 0, moves: 0 });
    rec.groups++;
    rec.mergeableBytes += a.saveBytes;
    rec.moves += Math.max(0, total - byVol[target]);
  }
  return Object.keys(targets).sort().map(function (k) { return targets[k]; });
}

// ---------- 扫描 ----------
// roots: ['C:\\','D:\\']；返回 { ok, groups, totalDupBytes, totalSaveBytes, scannedFiles, elapsedMs }
// 新增（2026-12-22）：每组 volumes/crossVolume/saveBytes，以及 crossVolumeGroups/
// crossVolumeBytes/sameVolumeSaveBytes。totalSaveBytes 仍是“理论可省”，跨卷部分只能人工移盘。
async function scan(roots, opts) {
  opts = opts || {};
  const t0 = Date.now();
  const minBytes = (opts.minBytes !== undefined && opts.minBytes !== null && Number.isFinite(Number(opts.minBytes)))
    ? Math.max(0, Number(opts.minBytes)) : DUP_MIN_DEFAULT;
  const bySize = new Map();   // size -> [{path, size}]
  let scannedFiles = 0;
  const skippedRoots = [];    // 被拒绝的扫描根（受保护树），见下方说明

  // 全局信号量（评审 P2-6）：目录遍历用单一工作队列，所有异步 IO（readdir/stat/哈希）
  // 共享 CONCURRENCY 个名额。旧实现 walk 在每层目录各开一组 pool（root → childDirs
  // pool → 每层 walk 的文件 pool），深树在途 IO 理论上按深度相乘。
  const ioLimited = limiterLib.create(CONCURRENCY);
  async function pool(items, fn) {
    let i = 0;
    const workers = [];
    const limit = Math.min(CONCURRENCY, items.length);
    for (let w = 0; w < limit; w++) {
      workers.push((async function() {
        while (i < items.length) {
          const item = items[i++];
          try { await ioLimited(function () { return fn(item); }); } catch (e) { /* 单个失败跳过 */ }
        }
      })());
    }
    await Promise.all(workers);
  }

  // 目录遍历队列：CONCURRENCY 个 worker 从共享队列取目录；目录任务不占 IO 名额，
  // 只有真正的 readdir/stat 才通过 ioLimited 限流，因此不会因递归嵌套而死锁/放大。
  const dirQueue = [];
  const dirWaiters = [];
  let dirPending = 0;
  function pushDir(task) {
    dirPending++;
    dirQueue.push(task);
    if (dirWaiters.length) dirWaiters.shift()();
  }
  function dirDone() {
    dirPending--;
    if (dirPending === 0 && dirWaiters.length) {
      const ws = dirWaiters.splice(0);
      for (const w of ws) w();
    }
  }
  async function takeDir() {
    for (;;) {
      if (dirQueue.length) return dirQueue.shift();
      if (dirPending === 0) return null;
      await new Promise(function (resolve) { dirWaiters.push(resolve); });
    }
  }
  async function processDir(task) {
    const dir = task.dir;
    const segs = task.segs;
    if (isSkip(segs)) return;
    let entries;
    try { entries = await ioLimited(function () { return fsp.readdir(dir, { withFileTypes: true }); }); }
    catch (e) { return; }
    const childDirs = [], files = [];
    for (const en of entries) {
      if (en.isDirectory()) childDirs.push(en);
      else if (en.isFile()) files.push(en);
    }
    // 文件 stat 按批走全局信号量（与 engine-core 同一模型；单批最多 CONCURRENCY 个）。
    for (let i = 0; i < files.length; i += CONCURRENCY) {
      const batch = files.slice(i, i + CONCURRENCY);
      await Promise.all(batch.map(function (en) {
        return ioLimited(async function () {
          const full = path.join(dir, en.name);
          let st;
          try { st = await fsp.stat(full); } catch (e) { return; }
          if (st.size < minBytes) return;
          const arr = bySize.get(st.size);
          if (arr) arr.push({ path: full, size: st.size });
          else bySize.set(st.size, [{ path: full, size: st.size }]);
          scannedFiles++;
        }).catch(function () { /* 单个失败跳过 */ });
      }));
    }
    for (const en of childDirs) {
      pushDir({ dir: path.join(dir, en.name), segs: segs.concat(en.name) });
    }
  }
  async function walk(root) {
    pushDir({ dir: root, segs: [] });
    const workers = [];
    for (let w = 0; w < CONCURRENCY; w++) {
      workers.push((async function () {
        for (;;) {
          const task = await takeDir();
          if (!task) return;
          try { await processDir(task); } finally { dirDone(); }
        }
      })());
    }
    await Promise.all(workers);
  }
  // 扫描根自身也必须校验（评审 A2）：旧实现对 root 传 segs=[]，
  // 于是 roots=['C:\\Windows\\System32\\drivers'] 会直接放行并开始哈希系统文件。
  // 注意：这里只做**安全闸门**判断（guard.isProtectedPath），不能复用遍历用的 isSkip——
  // isSkip 含 appdata/node_modules 等"扫描卫生"段，用它判根会把 %TEMP%
  // （位于 AppData 下）这类合法根整个跳过（本套件曾因此抓到该回归）。
  const rootList = (Array.isArray(roots) ? roots : [roots])
    .map(function (r) { return drivesLib.normalizeRoot(r); }).filter(Boolean);
  const invalidRoots = [];
  for (const r of rootList) {
    const rl = String(r || '').toLowerCase();
    if (!rl || guard.isProtectedPath(rl)) { skippedRoots.push(String(r)); continue; }
    // 根必须是真实目录：旧实现对普通文件根走 walk → readdir 失败被静默吞掉 →
    // 返回“0 组重复”成功，输入错误被当成“没有重复文件”。
    let st = null;
    try { st = fs.statSync(r); } catch (e) { invalidRoots.push(String(r) + '（' + ((e && e.code) || (e && e.message) || '不可访问') + '）'); continue; }
    if (!st.isDirectory()) { invalidRoots.push(String(r) + '（不是目录）'); continue; }
    await walk(r);
  }
  if (invalidRoots.length) {
    return { ok: false, error: '扫描根不存在或不是目录：' + invalidRoots.join('；'), skippedRoots: skippedRoots };
  }
  // 分组确认
  const groups = [];
  const sizeCandidates = [];
  for (const [size, arr] of bySize) {
    if (arr.length > 1) sizeCandidates.push({ size: size, files: arr });
  }
  for (const c of sizeCandidates) {
    // head 哈希
    const headMap = new Map();
    await pool(c.files, async function(f) {
      try {
        const h = await hashRange(f.path, 0, Math.min(HEAD_LEN, f.size));
        f._head = h;
      } catch (e) { f._err = true; }
    });
    const byHead = new Map();
    for (const f of c.files) {
      if (f._err || !f._head) continue;
      const arr = byHead.get(f._head);
      if (arr) arr.push(f); else byHead.set(f._head, [f]);
    }
    for (const [head, arr] of byHead) {
      if (arr.length < 2) continue;
      // tail 哈希（>HEAD 的文件）
      const tailMap = new Map();
      await pool(arr, async function(f) {
        if (f.size > HEAD_LEN) {
          try { f._tail = await hashRange(f.path, Math.max(0, f.size - TAIL_LEN), TAIL_LEN); } catch (e) { f._err = true; }
        }
      });
      const byKey = new Map();
      for (const f of arr) {
        if (f._err) continue;
        const key = f.size > HEAD_LEN ? (f._tail || '') : head;
        const k2 = byKey.get(key);
        if (k2) k2.push(f); else byKey.set(key, [f]);
      }
      for (const [key, arr2] of byKey) {
        if (arr2.length < 2) continue;
        // 小文件全哈希确认；大文件 head+tail 视为近似重复
        if (arr2[0].size <= FULL_LIMIT) {
          const fullMap = new Map();
          await pool(arr2, async function(f) {
            try { f._full = await hashFull(f.path); } catch (e) { f._err = true; }
          });
          const byFull = new Map();
          for (const f of arr2) {
            if (f._err) continue;
            const k3 = byFull.get(f._full);
            if (k3) k3.push(f); else byFull.set(f._full, [f]);
          }
          for (const [fh, arr3] of byFull) {
            if (arr3.length > 1) {
              groups.push({ size: c.size, approx: false, files: arr3.map(function(f) { return { path: f.path, size: f.size }; }) });
            }
          }
        } else {
          groups.push({ size: c.size, approx: true, files: arr2.map(function(f) { return { path: f.path, size: f.size }; }) });
        }
      }
    }
  }
  // 汇总
  let totalDupBytes = 0, totalSaveBytes = 0;
  for (const g of groups) {
    totalDupBytes += g.size * g.files.length;
    totalSaveBytes += g.size * (g.files.length - 1);
  }
  const vol = summarizeVolumes(groups);
  for (const a of vol.groups) {
    a.group.volumes = a.volumes;
    a.group.crossVolume = a.crossVolume;
    a.group.saveBytes = a.saveBytes;
  }
  groups.sort(function(a, b) { return b.size * b.files.length - a.size * a.files.length; });
  return {
    ok: true,
    groups: groups,
    skippedRoots: skippedRoots,
    totalDupBytes: totalDupBytes,
    totalSaveBytes: totalSaveBytes,
    crossVolumeGroups: vol.crossVolumeGroups,
    crossVolumeBytes: vol.crossVolumeBytes,
    sameVolumeSaveBytes: vol.sameVolumeSaveBytes,
    scannedFiles: scannedFiles,
    elapsedMs: Date.now() - t0
  };
}

// ---------- 硬链接合并（可选，危险） ----------
// group: { files: [{path, size}] }；保留 files[0]，其余转硬链接指向 files[0]
// 需要：同卷（保证）、原文件删除 + 硬链接创建（NTFS 硬链接不能跨目录的目录项？可以跨目录同卷）
//
// 评审 A1（严重）：>32MB 的组只比对 head 64KB + tail 64KB 就标 approx:true
// （见上方 FULL_LIMIT 分支）。approx 组此前在 CLI / MCP / GUI 三条路径上都能被直接
// 合并成硬链接——而硬链接一旦建立，两个"内容不同"的文件就共用同一份数据，
// 改一即改二，且备份 .dsk-dup-bak 在成功后被删除 → **静默、不可逆的内容破坏**。
// 本函数是所有合并路径的唯一收口，因此在此处硬性拒绝 approx 组（fail-closed），
// 三个调用方无需各自过滤。
function approxRefusal(group) {
  return '该重复组仅经过 head+tail 各 64KB 抽样比对（approx=true），' +
    '大文件内容可能不同，拒绝建立硬链接（可能造成不可逆的内容损坏）。' +
    '请改用 clean duplicates（移入回收站，可恢复），或先用全量哈希确认。';
}

// 创建硬链接（v0.7.0 v7-2）。
//
// 此前每个 victim 都 spawnSync 一次 PowerShell New-Item，实测 **141ms/个** ——
// 1000 个 victim 要 ~2.4 分钟，且评审把它误估成 30–50 分钟。
// 实测发现 Node 内建 `fs.linkSync` 在本机直接可用（同 inode、nlink=2、共享数据），
// 耗时 **0ms**，于是这里改为原生优先 —— 不是"批量化 PowerShell"，而是**不再用 PowerShell**。
//
// 保留 PowerShell 回退：两者最终都调用 Win32 CreateHardLink，语义一致；
// 极少数环境/非 NTFS 卷上原生调用可能失败，回退可避免功能回归。
// 任何一条路径失败时，调用方都会把备份改回原位，**不会丢数据**。
function createHardlink(keep, victim) {
  try {
    fs.linkSync(keep, victim);   // fs.linkSync(existingPath, newPath)
    return { ok: true, via: 'fs.linkSync' };
  } catch (e) {
    // 回退 PowerShell：绝不能把路径拼进 -Command 字符串（$ / 反引号 / 引号会被
    // PowerShell 解释成变量、转义或命令分隔 —— 命令注入面，评审 P1-15）。
    // 路径放进 UTF-8 JSON 数据文件，脚本只接收数据文件路径（-File 参数是纯 ASCII 临时名）：
    // 即使文件名含 `$`、反引号、`&`、分号与空格，也不会经过任何 shell/PowerShell 字符串求值。
    const tmpBase = 'dsk-hardlink-' + process.pid + '-' + Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
    const psFile = path.join(os.tmpdir(), tmpBase + '.ps1');
    const dataFile = path.join(os.tmpdir(), tmpBase + '.json');
    const ps = [
      '$ErrorActionPreference = "Stop"',
      '$d = Get-Content -Raw -Encoding UTF8 -LiteralPath $args[0] | ConvertFrom-Json',
      'New-Item -ItemType HardLink -Path ([string]$d.victim) -Target ([string]$d.keep) -ErrorAction Stop | Out-Null',
    ].join('\n');
    let psErr = '';
    try {
      fs.writeFileSync(psFile, ps, { encoding: 'ascii', flag: 'wx' });
      fs.writeFileSync(dataFile, JSON.stringify({ victim: victim, keep: keep }), { encoding: 'utf8', flag: 'wx' });
      const r = require('./ps.js').runFile(psFile, [dataFile], { timeoutMs: 30000 });
      if (r && r.status === 0) return { ok: true, via: 'powershell' };
      psErr = (r && r.err ? String(r.err).slice(0, 200) : '');
    } catch (e2) {
      psErr = (e2 && e2.code ? e2.code + ': ' : '') + (e2 && e2.message ? e2.message : String(e2));
    } finally {
      try { fs.unlinkSync(psFile); } catch (e3) { /* ignore */ }
      try { fs.unlinkSync(dataFile); } catch (e3) { /* ignore */ }
    }
    return { ok: false, error: (e && e.code ? e.code + ': ' : '') + (e && e.message ? e.message : String(e)) + (psErr ? ' | PowerShell: ' + psErr : '') };
  }
}

// 同步分块全量哈希（仅用于 ≤32MB 的硬链接前校验；不把整文件读入内存）
function hashFullSync(p) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let pos = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
    return h.digest('hex');
  } finally { fs.closeSync(fd); }
}

// 硬链接前的内容校验（单一收口）：调用方（CLI/GUI/MCP）可能传来自造的 groups，
// 而旧实现只信 approx 标志与 guard——两个大小相同但内容不同的文件会被直接链成
// 同一份数据，原件内容静默丢失。这里强制：存在、普通文件、大小一致、≤32MB、
// 全量 SHA-256 一致。任一不满足都返回 refused（绝不部分执行）。
function validateGroupForHardlink(group) {
  if (group && group.approx === true) return { ok: false, error: approxRefusal(group) };
  if (!group || !Array.isArray(group.files) || group.files.length < 2) {
    return { ok: false, error: '重复组格式无效（需要至少 2 个文件）' };
  }
  const seen = new Set();
  const files = [];
  for (const f of group.files) {
    const p = f && typeof f === 'object' ? f.path : f;
    if (!p) return { ok: false, error: '重复组包含无效路径' };
    const g = guard.checkDestructivePath(String(p));
    if (!g.ok) return { ok: false, error: g.error };
    const k = low(p);
    if (seen.has(k)) continue;
    seen.add(k);
    files.push(String(p));
  }
  if (files.length < 2) return { ok: false, error: '重复组至少需要两个不同文件' };
  // 硬链接不能跨卷：提前给出明确原因，而不是依赖 fs.linkSync 的 EXDEV。
  const roots = new Set(files.map(function (p) { return String(path.parse(p).root || '').replace(/\//g, '\\').toUpperCase(); }));
  if (roots.size > 1) {
    return { ok: false, error: '重复组跨越多个卷（' + Array.from(roots).join(' / ') + '），硬链接只能在同一卷内建立；请人工移盘后再合并' };
  }
  let size = null;
  for (const p of files) {
    let st;
    try { st = fs.statSync(p); } catch (e) {
      return { ok: false, error: '文件不可访问：' + p + '（' + (e && e.code ? e.code : String(e && e.message || e)) + '）' };
    }
    if (!st.isFile()) return { ok: false, error: '不是普通文件：' + p };
    if (size === null) size = st.size;
    else if (st.size !== size) return { ok: false, error: '文件大小不一致，拒绝合并：' + p };
  }
  if (size > FULL_LIMIT) {
    return { ok: false, error: '文件超过 ' + Math.floor(FULL_LIMIT / (1024 * 1024)) + 'MB 全量校验上限（扫描会把这类组标为 approx 并拒绝），拒绝建立硬链接' };
  }
  let baseline = null;
  for (const p of files) {
    let h;
    try { h = hashFullSync(p); } catch (e) {
      return { ok: false, error: '读取文件失败：' + p + '（' + (e && e.code ? e.code : String(e && e.message || e)) + '）' };
    }
    if (baseline === null) baseline = h;
    else if (h !== baseline) return { ok: false, error: '文件内容不一致，拒绝合并：' + p };
  }
  return { ok: true, files: files, size: size };
}

function hardlinkGroup(group, dryRun) {
  const results = [];
  const check = validateGroupForHardlink(group);

  // A1：近似组/非法组一律拒绝（预览态也要如实报告，不能预览说"将合并"而执行时说不行）
  if (!check.ok) {
    const fl = (group && Array.isArray(group.files)) ? group.files : [];
    for (let i = 1; i < fl.length; i++) {
      const from = fl[0] && typeof fl[0] === 'object' ? fl[0].path : fl[0];
      const to = fl[i] && typeof fl[i] === 'object' ? fl[i].path : fl[i];
      results.push({ from: from, to: to, action: 'refused', error: check.error });
    }
    return results;
  }

  const keep = check.files[0];
  for (let i = 1; i < check.files.length; i++) {
    const victim = check.files[i];
    if (low(keep) === low(victim)) continue;
    if (dryRun) {
      results.push({ from: keep, to: victim, action: 'hardlink(预览)' });
      continue;
    }
    const bak = victim + '.dsk-dup-bak';
    let renamed = false;
    try {
      // 备份受害者到同目录 .dsk-dup-bak（可回滚）
      if (fs.existsSync(bak)) {
        if (!fs.existsSync(victim)) {
          // 上次在 rename(victim→bak) 之后、建硬链接之前崩溃：bak 是唯一原件，
          // 绝不能删掉它。先恢复原文件，让用户重新确认后再操作。
          try {
            fs.renameSync(bak, victim);
            results.push({ from: keep, to: victim, action: 'fail', error: '发现上次中断留下的备份，已恢复原文件，请重新确认后再试' });
          } catch (e2) {
            results.push({ from: keep, to: victim, action: 'fail', error: '发现上次中断留下的备份，但恢复失败（备份保留在 ' + bak + '）：' + (e2 && e2.message || e2) });
          }
          continue;
        }
        fs.unlinkSync(bak); // 目标存在时 bak 是已成功合并后未删掉的旧链接，可安全删除
      }
      fs.renameSync(victim, bak);
      renamed = true;
      const r = createHardlink(keep, victim);
      if (r.ok) {
        let warning = null;
        try { fs.unlinkSync(bak); } catch (e2) { warning = '硬链接已建立，但备份未能删除：' + bak; }
        const item = { from: keep, to: victim, action: 'hardlink', via: r.via };
        if (warning) item.warning = warning;
        results.push(item);
      } else {
        try { fs.renameSync(bak, victim); renamed = false; } catch (e2) {
          results.push({ from: keep, to: victim, action: 'fail', error: r.error + '；还原失败，备份保留在 ' + bak });
          continue;
        }
        results.push({ from: keep, to: victim, action: 'fail', error: r.error });
      }
    } catch (e) {
      // 现场复原：备份还在且目标缺失，就把原文件放回去
      if (renamed && !fs.existsSync(victim) && fs.existsSync(bak)) {
        try { fs.renameSync(bak, victim); } catch (e2) { /* ignore */ }
      }
      results.push({ from: keep, to: victim, action: 'fail', error: e && e.message ? e.message : String(e) });
    }
  }
  return results;
}

// ---------- 硬链接回滚 ----------
// 评审 P1-4：旧实现 readFileSync + writeFileSync 把整个文件读进 JS 内存
// （几 GB 的视频会直接打爆内存），且先 unlink 再 write —— 中途失败数据就没了。
// 现改为原子序列：
//   1) 把硬链接 p 原子改名到 p.dsk-unlink-bak（此时数据仍由保留副本持有，零丢失风险）
//   2) 从保留副本 copyFileSync 出独立文件（copyFileSync 走内核，不占 JS 堆）
//   3) 校验大小一致才删除备份；任何一步失败都把备份改回原位
// entries 支持两种形态：{victim, keep, size}（新）与 'path'（旧的 merged 数组）
function streamCopySync(src, dst) {
  // 兜底：keep 未知时（旧格式记录）用流式复制，避免整文件读入内存
  const bufSize = 1 << 20;
  const fd = fs.openSync(src, 'r');
  try {
    const out = fs.openSync(dst, 'w');
    try {
      const buf = Buffer.allocUnsafe(bufSize);
      let pos = 0;
      for (;;) {
        const n = fs.readSync(fd, buf, 0, bufSize, pos);
        if (n <= 0) break;
        let written = 0;
        while (written < n) {
          const w = fs.writeSync(out, buf, written, n - written, pos + written);
          if (!(w > 0)) throw new Error('写入未推进（磁盘已满？）');
          written += w;
        }
        pos += n;
      }
    } finally { fs.closeSync(out) }
  } finally { fs.closeSync(fd) }
}

function rollbackHardlinks(entries) {
  const results = [];
  for (const e of (entries || [])) {
    const p = (typeof e === 'string') ? e : (e && (e.victim || e.path));
    const keep = (e && typeof e === 'object') ? (e.keep || null) : null;
    if (!p) { results.push({ path: String(p), action: 'fail', error: '条目缺少路径' }); continue }
    const bak = p + '.dsk-unlink-bak';
    if (!fs.existsSync(p)) {
      if (fs.existsSync(bak)) {
        // 上次回滚在 rename(p→bak) 后中断：bak 仍持有数据，先恢复原硬链接（不删除）
        try {
          fs.renameSync(bak, p);
          results.push({ path: p, action: 'fail', error: '发现上次中断留下的备份，已恢复原硬链接，请重试回滚' });
        } catch (e2) {
          results.push({ path: p, action: 'fail', error: '文件缺失且备份恢复失败（备份保留在 ' + bak + '）：' + (e2 && e2.message || e2) });
        }
      } else {
        results.push({ path: p, action: 'fail', error: '文件不存在（可能已被删除或移动）' });
      }
      continue;
    }
    try {
      if (fs.existsSync(bak)) {
        // p 仍存在时 bak 是上次回滚成功/失败后残留的备份副本，可删除
        fs.unlinkSync(bak);
      }
      fs.renameSync(p, bak);
      const from = (keep && fs.existsSync(keep)) ? keep : bak;
      if (from === bak) streamCopySync(bak, p);
      else fs.copyFileSync(from, p);
      const sa = fs.statSync(p).size;
      const sb = fs.statSync(bak).size;
      if (sa !== sb) {
        try { fs.unlinkSync(p) } catch (e2) { /* ignore */ }
        fs.renameSync(bak, p);
        results.push({ path: p, action: 'fail', error: '复制后大小不一致（' + sa + ' ≠ ' + sb + '），已恢复原硬链接' });
        continue;
      }
      fs.unlinkSync(bak);
      results.push({ path: p, action: 'restored', bytes: sa });
    } catch (err) {
      // 现场复原（v0.41.0）：备份还在时先删掉可能写了一半的 p，再把硬链接放回去。
      // 旧实现只在 p 缺失时还原；若 openSync/copy 中途失败留下半成品，原路径会变成损坏文件。
      try {
        if (fs.existsSync(bak)) {
          try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e3) { /* ignore */ }
          fs.renameSync(bak, p);
        }
      } catch (e2) { /* ignore */ }
      results.push({ path: p, action: 'fail', error: err && err.message ? err.message : String(err) });
    }
  }
  return results;
}

// ---------- 去重映射（单源，评审 A6） ----------// 此前有两种互斥 schema：MCP 写 {entries:[{victim,keep,size,at}]}，
// CLI 与 GUI 写 {merged:[path]}，而读取端各读各的 —— 结果是
// "AI 合并的文件，GUI/CLI 回滚不了"（读取端拿到的 merged 为空，报"没有可回滚记录"）。
// 现在读写只此一处：一律写 entries，读取时兼容旧 merged（无 keep → 回滚退化为流式复制）。
const MAX_DEDUP_ENTRIES = 5000;

function normalizeMapEntries(raw) {
  const entries = [];
  if (raw && Array.isArray(raw.entries)) {
    for (const e of raw.entries) {
      if (e && e.victim) entries.push({ victim: String(e.victim), keep: e.keep ? String(e.keep) : null, size: e.size || 0, at: e.at || null });
    }
  } else if (raw && Array.isArray(raw.merged)) {
    for (const p of raw.merged) if (p) entries.push({ victim: String(p), keep: null, size: 0, at: null });
  }
  return entries;
}

function readDedupMap() {
  const raw = audit.readJson(audit.dedupMapFile());
  return { entries: normalizeMapEntries(raw) };
}

function mapObject(entries) {
  const capped = (entries || []).slice(-MAX_DEDUP_ENTRIES);
  return {
    value: {
      at: new Date().toISOString(),
      entries: capped,
      truncated: (entries || []).length > capped.length
    },
    count: capped.length
  };
}

// 写入整份 map（保留给旧调用方/测试）：走文件锁 + 原子写，避免并发覆盖。
function writeDedupMap(entries) {
  const built = mapObject(entries);
  const r = statefile.mutateJsonSync(audit.dedupMapFile(), function () {
    return { value: built.value, result: { count: built.count } };
  });
  if (!r.ok) return { ok: false, count: 0, error: r.error, code: r.code };
  return { ok: true, count: built.count };
}

// 追加式写入：锁内重新读取旧记录再合并，保证任何一侧（CLI/MCP/GUI）新增都能被其它侧回滚；
// 并发进程同时合并不同组时不会互相覆盖（旧实现读-改-写无锁，后写者丢先写者条目）。
function appendDedupEntries(newOnes) {
  let count = 0;
  const r = statefile.mutateJsonSync(audit.dedupMapFile(), function (current) {
    const merged = normalizeMapEntries(current).concat(newOnes || []);
    const built = mapObject(merged);
    count = built.count;
    return { value: built.value, result: { count: built.count } };
  });
  if (!r.ok) return { ok: false, count: 0, error: r.error, code: r.code };
  return { ok: true, count: count };
}

// 回滚完成后按“当前 map”移除成功项：必须在锁内重新读取再过滤，
// 不能拿回滚开始前的旧快照覆盖（会丢掉回滚期间新增的硬链接记录）；空则删文件。
function removeDedupEntries(matchFn) {
  const fn = typeof matchFn === 'function' ? matchFn : function () { return false; };
  let removed = 0;
  let remaining = 0;
  const r = statefile.mutateJsonSync(audit.dedupMapFile(), function (current, meta) {
    if (!meta.exists) return { skip: true, result: { removed: 0, remaining: 0 } };
    const entries = normalizeMapEntries(current);
    const keep = [];
    for (const e of entries) {
      if (fn(e)) removed++;
      else keep.push(e);
    }
    if (keep.length === 0) {
      remaining = 0;
      return { value: statefile.DELETE, result: { removed: removed, remaining: 0 } };
    }
    const capped = keep.slice(-MAX_DEDUP_ENTRIES);
    remaining = capped.length;
    return { value: { at: new Date().toISOString(), entries: capped, truncated: keep.length > capped.length }, result: { removed: removed, remaining: capped.length } };
  });
  if (!r.ok) return { ok: false, removed: 0, remaining: -1, error: r.error, code: r.code };
  if (r.skipped) return { ok: true, removed: 0, remaining: 0 };
  return { ok: true, removed: removed, remaining: remaining };
}

// 逐组执行硬链接合并，并在每组成功后**立即**持久化回滚记录。
// 旧实现先跑完所有组、最后统一写 map：中途崩溃/断电时，已经建立的硬链接
// 没有任何回滚记录（数据没丢，但“可回滚”的承诺失效了）。
// onGroupDone 在记录落盘之后调用，便于调用方统计/打印，也便于测试模拟中断。
function hardlinkGroupsPersisting(groups, onGroupDone) {
  const results = [];
  for (const g of (groups || [])) {
    const rs = hardlinkGroup(g, false);
    const entries = [];
    for (const x of rs) {
      if (x.action === 'hardlink') {
        let sz = g && g.size || 0;
        try { sz = fs.statSync(x.to).size; } catch (e) { /* 保留 group.size */ }
        entries.push({ victim: x.to, keep: x.from, size: sz, at: new Date().toISOString() });
      }
      results.push(x);
    }
    if (entries.length) {
      const w = appendDedupEntries(entries);
      if (!w || w.ok === false) {
        // 硬链接已建立但回滚记录写入失败：显式标注，不能静默宣称“可回滚”
        for (const x of rs) if (x.action === 'hardlink') x.warning = '回滚记录写入失败（' + audit.dedupMapFile() + '），请检查磁盘/权限';
      }
    }
    if (onGroupDone) onGroupDone(rs);
  }
  return results;
}

module.exports = {
  scan, hardlinkGroup, createHardlink, rollbackHardlinks, hashRange, hashFull, validateGroupForHardlink, summarizeVolumes, crossVolumePlan,
  readDedupMap, writeDedupMap, appendDedupEntries, removeDedupEntries, hardlinkGroupsPersisting, MAX_DEDUP_ENTRIES
};
