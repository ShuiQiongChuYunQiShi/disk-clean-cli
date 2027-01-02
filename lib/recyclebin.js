'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// $I file format (Windows 10+ v2): version 8 bytes (02 00 00 00 00 00 00 00),
// FileSize int64 LE at 8, deletion FILETIME at 16, pathLen (chars) uint32 LE at 24,
// UTF-16LE original path at 28. Legacy v1 has no pathLen; path starts at 24.
function fileTimeToIso(ftLow, ftHigh) {
  try {
    const ft = BigInt(ftHigh) * 4294967296n + BigInt(ftLow);
    if (ft <= 0n) return null;
    const msSince1601 = ft / 10000n;
    const msSince1970 = Number(msSince1601 - 11644473600000n);
    const d = new Date(msSince1970);
    if (!isFinite(d.getTime())) return null;
    return d.toISOString();
  } catch (e) { return null; }
}

function isAbsoluteWindowsPath(p) {
  const s = String(p || '');
  if (/^[A-Za-z]:[\\/]/.test(s)) return true;
  if (/^\\\\\?\\(?:[A-Za-z]:[\\/]|UNC\\[^\\/]+\\[^\\/]+)/i.test(s)) return true;
  // UNC \\server\share\...（排除 \\?\ 与空段）
  if (/^\\\\[^\\/?]+\\[^\\/]+/.test(s)) return true;
  return false;
}

function parseIFile(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  let version;
  try { version = Number(buf.readBigUInt64LE(0)); } catch (e) { return null; }
  // 只接受明确的 v1/v2；未知版本不做路径猜测（交给 Shell fallback 只读展示）
  if (version !== 1 && version !== 2) return null;
  let sizeBig;
  try { sizeBig = buf.readBigInt64LE(8); } catch (e) { return null; }
  if (sizeBig < 0n || sizeBig > 9007199254740991n) return null;
  const size = Number(sizeBig);
  const ftLow = buf.readUInt32LE(16);
  const ftHigh = buf.readUInt32LE(20);
  const deletedAt = fileTimeToIso(ftLow, ftHigh);
  let originalPath = '';
  if (version === 2) {
    if (buf.length < 28) return null;
    const pathLen = buf.readUInt32LE(24);
    if (!pathLen || pathLen > 32767) return null;
    const end = 28 + pathLen * 2;
    if (end > buf.length) return null;
    // 尾部只允许 NUL 填充；出现其它字节说明 pathLen/文件结构不可信，拒绝猜测。
    for (let i = end; i < buf.length; i++) if (buf[i] !== 0) return null;
    originalPath = buf.slice(28, end).toString('utf16le');
  } else {
    const raw = buf.slice(24).toString('utf16le');
    const nul = raw.indexOf('\u0000');
    originalPath = nul >= 0 ? raw.slice(0, nul) : raw;
  }
  originalPath = originalPath.replace(/\0+$/, '').trim();
  if (originalPath.indexOf('\u0000') >= 0) return null;
  if (!isAbsoluteWindowsPath(originalPath)) return null;
  return { size: size, deletedAt: deletedAt, originalPath: originalPath, version: version };
}

// Shell fallback 的 JSON 输出解析（纯函数，便于单测）：只有拿到绝对原始路径的条目
// 才标记 restorable:true；否则只读展示，restore() 明确拒绝而不是拿显示名猜路径。
function parseShellFallbackJson(text) {
  let data;
  try { data = JSON.parse(String(text || '').trim() || '[]'); } catch (e) { return []; }
  if (data && !Array.isArray(data)) data = [data];
  const out = [];
  for (const it of (Array.isArray(data) ? data : [])) {
    if (!it || !it.Path) continue;
    const p = String(it.Path);
    const name = String(it.Name || path.win32.basename(p) || '').trim();
    const loc = (it.DeletedFrom === null || it.DeletedFrom === undefined) ? '' : String(it.DeletedFrom).trim();
    let originalPath = null;
    if (loc && isAbsoluteWindowsPath(loc) && name) originalPath = path.win32.join(loc, name);
    let deletedAt = null;
    if (it.DateDeleted) {
      const d = new Date(it.DateDeleted);
      if (!isNaN(d.getTime())) deletedAt = d.toISOString();
    }
    const nSize = Number(it.Size);
    const size = (Number.isFinite(nSize) && nSize >= 0) ? Math.floor(nSize) : 0;
    out.push({
      key: p,
      originalPath: originalPath || name,
      rPath: p,
      size: size,
      deletedAt: deletedAt,
      drive: originalPath ? originalPath.slice(0, 2) : '',
      sid: '',
      fallback: true,
      restorable: !!originalPath,
      reason: originalPath ? null : '无法从 Shell 属性确定原始位置（只读展示，请在资源管理器中恢复）',
    });
  }
  return out;
}

function list() {
  const drives = [];
  for (let c = 67; c <= 90; c++) {
    const d = String.fromCharCode(c) + ':\\';
    try { fs.accessSync(d); drives.push(d); } catch (e) {}
  }
  const items = [];
  let sawRFile = false;
  for (const drive of drives) {
    const binRoot = path.join(drive, '$Recycle.Bin');
    let sids = [];
    try { sids = fs.readdirSync(binRoot); } catch (e) { continue; }
    for (const sid of sids) {
      const sidDir = path.join(binRoot, sid);
      let entries = [];
      try { entries = fs.readdirSync(sidDir); } catch (e) { continue; }
      if (entries.some(function (n) { return n.startsWith('$R'); })) sawRFile = true;
      for (const name of entries) {
        if (!name.startsWith('$I')) continue;
        const iPath = path.join(sidDir, name);
        const rPath = path.join(sidDir, '$R' + name.slice(2));
        let stat;
        try { stat = fs.statSync(iPath); } catch (e) { continue; }
        let buf;
        try { buf = fs.readFileSync(iPath); } catch (e) { continue; }
        const parsed = parseIFile(buf);
        if (!parsed || !parsed.originalPath) continue;
        // R file may have been already restored/deleted
        let rExists = false;
        try { fs.accessSync(rPath); rExists = true; } catch (e) {}
        if (!rExists) continue;
        const key = iPath; // unique key is the $I path
        items.push({
          key: key,
          originalPath: parsed.originalPath,
          rPath: rPath,
          size: parsed.size,
          deletedAt: parsed.deletedAt || '',
          drive: drive,
          sid: sid,
          restorable: true,
        });
      }
    }
  }
  // Shell.Application fallback 只在确实存在 $R 文件却没有可解析的 $I 时尝试；
  // 空回收站也调用 PowerShell 会每次同步阻塞最多 10 秒（validate/api list 都受影响）。
  // 用 Shell ExtendedProperty 取原始删除位置/时间/大小（JSON 输出），不再拿显示名冒充原路径。
  if (items.length === 0 && sawRFile) {
    try {
      const script = [
        "$ErrorActionPreference = 'SilentlyContinue'",
        "$items = @((New-Object -ComObject Shell.Application).NameSpace(10).Items() | ForEach-Object {",
        "  [PSCustomObject]@{",
        "    Name = $_.Name;",
        "    Path = $_.Path;",
        "    DeletedFrom = $_.ExtendedProperty('System.Recycle.DeletedFrom');",
        "    DateDeleted = $_.ExtendedProperty('System.Recycle.DateDeleted');",
        "    Size = $_.ExtendedProperty('System.Size')",
        "  }",
        "})",
        "$items | ConvertTo-Json -Compress -Depth 3",
      ].join('\n');
      const psOut = require('./ps.js').runScript(script, { timeoutMs: 10000, maxBuffer: 4 << 20 });
      if (psOut && psOut.out) {
        for (const it of parseShellFallbackJson(psOut.out)) items.push(it);
      }
    } catch (e) {}
  }
  return items;
}

let _currentSid;
let _currentSidResolved = false;
// 当前进程用户 SID：回收站目录按 SID 分桶，而 Clear-RecycleBin 只清当前用户；
// 统计/清空范围必须与执行器一致（否则存在孤立/其他用户 SID 时必然 partial）。
// R2（v0.25.0）：解析失败不置 resolved —— whoami 一次失败（PATH 抖动等）后下次调用重试；
// 旧实现把 null 缓存到进程结束，长驻 serve 进程随后一直退化为全 SID 统计。
function currentUserSid() {
  if (_currentSidResolved) return _currentSid;
  if (process.platform !== 'win32') { _currentSidResolved = true; _currentSid = null; return _currentSid; }
  let sid = null;
  try {
    // 绝对路径优先：Git Bash 等环境里 PATH 可能先命中 Unix 版 whoami（参数不兼容 → 恒失败）。
    const abs = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe');
    const exe = fs.existsSync(abs) ? abs : 'whoami';
    const r = spawnSync(exe, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const m = String((r && r.stdout) || '').match(/S-\d+(?:-\d+)+/i);
    if (m) sid = m[0];
  } catch (e) { sid = null; }
  if (sid) { _currentSid = sid; _currentSidResolved = true; }
  return sid;
}

function ensureDirFor(filePath) {
  const dir = path.dirname(filePath);
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
}

function uniquePath(target) {
  if (!fs.existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  let n = 1;
  let cand;
  do {
    cand = path.join(dir, base + ' (restored' + (n > 1 ? ' ' + n : '') + ')' + ext);
    n++;
  } while (fs.existsSync(cand) && n < 1000);
  if (fs.existsSync(cand)) throw new Error('同名冲突过多，无法生成唯一恢复路径：' + target);
  return cand;
}

function restore(keys) {
  const results = [];
  for (const key of (keys || [])) {
    let iPath = String(key);
    const iBase = path.basename(iPath);
    // key 前缀校验（评审 P3-6）：直接恢复路径必须是回收站 $I 条目；非 $I 前缀只接受
    // 回收站列表里真实存在的 fallback 条目（按 originalPath / rPath 精确匹配）。
    // 旧实现不校验前缀，任意路径都会进入 $I 解析并被当作恢复入口。
    if (!/^\$I/i.test(iBase)) {
      const all = list();
      const hit = all.find(x => x.originalPath.toLowerCase() === iPath.toLowerCase() || x.rPath.toLowerCase() === iPath.toLowerCase());
      if (!hit) {
        results.push({ key: key, ok: false, error: '拒绝：恢复 key 必须是回收站 $I 条目路径（不是 $I 前缀且不在回收站列表中）' });
        continue;
      }
    }
    // v0.41.0：前缀判定必须与上面的 /^\$I/i 一致（大小写不敏感）。旧实现这里用
    // startsWith('$I')，小写 $i key 会把 $I 元数据文件本身当成 $R 改名成“原文件”，
    // 留下孤儿 $R。NTFS 大小写不敏感，$i 与 $I 指向同一文件，应正确解析为 $R。
    let rPath = path.join(path.dirname(iPath), /^\$i/i.test(iBase) ? '$R' + iBase.slice(2) : iBase);
    // key may be originalPath-style fallback entry; try to find matching $I
    let parsed = null;
    let buf;
    try { buf = fs.readFileSync(iPath); parsed = parseIFile(buf); } catch (e) {}
    let originalPath = parsed ? parsed.originalPath : null;
    // Fallback entry (no $I): key is already rPath/originalPath
    if (!originalPath) {
      // Try to locate $I file that maps to this key as originalPath
      const all = list();
      const hit = all.find(x => x.originalPath.toLowerCase() === iPath.toLowerCase() || x.rPath.toLowerCase() === iPath.toLowerCase());
      if (hit) {
        if (hit.restorable === false) {
          results.push({ key: key, ok: false, error: '该回收站条目无法确定原始位置，只能只读查看，请在资源管理器中恢复：' + hit.originalPath });
          continue;
        }
        iPath = hit.key; rPath = hit.rPath; originalPath = hit.originalPath;
      }
      else { results.push({ key: key, ok: false, error: 'not found in recycle bin' }); continue; }
    }
    if (!originalPath) { results.push({ key: key, ok: false, error: 'original path unknown' }); continue; }
    // 回退枚举只拿到显示名（通常只是 basename）或非绝对路径时，不能把它当相对路径恢复到当前工作目录
    if (!isAbsoluteWindowsPath(originalPath)) {
      results.push({ key: key, ok: false, error: '无法确定原路径（条目只提供显示名或相对路径），请用资源管理器恢复：' + originalPath });
      continue;
    }
    let rExists = false;
    try { fs.accessSync(rPath); rExists = true; } catch (e) {}
    if (!rExists) { results.push({ key: key, ok: false, error: 'R file missing: ' + rPath }); continue; }
    const dest = uniquePath(originalPath);
    try {
      ensureDirFor(dest);
      fs.renameSync(rPath, dest);
      try { fs.unlinkSync(iPath); } catch (e) {}
      results.push({ key: key, ok: true, restoredTo: dest });
    } catch (e) {
      results.push({ key: key, ok: false, error: e.message });
    }
  }
  return results;
}

module.exports = { list, restore, parseIFile, parseShellFallbackJson, isAbsoluteWindowsPath, currentUserSid };
