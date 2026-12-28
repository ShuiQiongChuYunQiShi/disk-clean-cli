// lib/programs.js — 程序使用证据（v0.14，只读）
//
// 目的：给「装了但很久没用过的程序」一个可解释的只读提示（suggestion type unused-programs）。
//
// 证据优先级：
//   1) Prefetch：%SystemRoot%\Prefetch\*.pf —— 文件 mtime = 最后运行时间，birthtime = 首次运行
//      （Win8+ 记录最近 8 次，这里只取文件时间，不做二进制解析）；文件名形如 `APP.EXE-<hash>.pf`。
//   2) 注册表卸载项：InstallDate 只到日期（YYYYMMDD，本地日期，不含时间）→ 只证明「安装过」。
//
// 明确不做 / 不信：
//   · 不读 LastAccessTime（Windows 默认关闭/延迟更新，不能当使用证据）；
//   · 无数据 ≠ 未使用：Prefetch 可能被禁用/未记录/目录不可读 → evidence='no-evidence'，
//     不能把「没有记录」写成「未使用」；
//   · 不删除、不卸载——建议的 action 是 review，只列清单。
//
// 为什么匹配要两档（confidence）：
//   · high：InstallLocation 顶层 .exe 名与 Prefetch 文件名一致；
//   · low：无 InstallLocation 时，显示名去符号后包含 exe 基名（≥5 字符、非通用名）；
//   · 都匹配不上 → no-evidence（不是「没用过」）。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DAY_MS = 24 * 3600 * 1000;
const UNUSED_DAYS = 180;      // 超过这个天数未运行（有证据时）→ stale
const MAX_ITEMS = 50;

const PREFETCH_DIR = path.join(process.env.SystemRoot || 'C:\\Windows', 'Prefetch');

// 通用/辅助可执行名：即使显示名里出现也不做低置信度匹配（"setup"/"launcher" 之类几乎必然误判）
const GENERIC_EXES = new Set([
  'setup.exe', 'unins000.exe', 'unins001.exe', 'update.exe', 'install.exe', 'installer.exe',
  'launcher.exe', 'helper.exe', 'service.exe', 'config.exe', 'cmd.exe', 'powershell.exe',
  'msiexec.exe', 'rundll32.exe', 'svchost.exe',
]);

function pad2(n) { return n < 10 ? '0' + n : String(n); }

// "CHROME.EXE-1A2B3C4D.pf" → "chrome.exe"；非法/非 .pf → null
function parsePrefetchName(name) {
  const base = String(name || '');
  if (!/\.pf$/i.test(base)) return null;
  const noExt = base.slice(0, -3);
  const i = noExt.lastIndexOf('-');
  if (i <= 0) return null;
  const exe = noExt.slice(0, i).trim();
  return exe ? exe.toLowerCase() : null;
}

// "20240131" → "2024-01-31"；非法 → null（InstallDate 只到日期）
function parseInstallDate(v) {
  const s = String(v == null ? '' : v).trim();
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return m[1] + '-' + m[2] + '-' + m[3];
}

// 注册表卸载项的 PowerShell 查询（只读；输出 UTF-8 JSON）
const PS_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
  '$ErrorActionPreference = "SilentlyContinue";',
  '$paths = @(',
  '  "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*",',
  '  "HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*",',
  '  "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*"',
  ');',
  'Get-ItemProperty -Path $paths | Where-Object { $_.DisplayName -and -not $_.SystemComponent -and -not $_.ParentKeyName } |',
  ' Select-Object DisplayName, DisplayVersion, Publisher, InstallDate, InstallLocation, EstimatedSize |',
  ' ConvertTo-Json -Compress'
].join(' ');

function runPS(script, timeoutMs) {
  try {
    const b64 = Buffer.from(script, 'utf16le').toString('base64');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', b64], {
      encoding: 'utf8', timeout: timeoutMs || 15000, maxBuffer: 8 << 20, windowsHide: true,
    });
    if (r.error || r.status !== 0) return { ok: false, out: '', err: String((r.stderr || '') + (r.error ? r.error.message : '')).slice(0, 300) };
    return { ok: true, out: r.stdout || '', err: '' };
  } catch (e) {
    return { ok: false, out: '', err: e && e.message ? e.message : String(e) };
  }
}

// 纯函数：解析 PowerShell ConvertTo-Json 的输出（单个对象或数组；空/损坏 → []）
function parseRegistryJson(text) {
  let data;
  try { data = JSON.parse(String(text || '').trim() || '[]'); }
  catch (e) { return []; }
  if (!Array.isArray(data)) data = (data && typeof data === 'object') ? [data] : [];
  const out = [];
  for (const x of data) {
    if (!x || typeof x !== 'object') continue;
    if (x.SystemComponent || x.ParentKeyName) continue;
    const name = String(x.DisplayName || '').trim();
    if (!name) continue;
    const kb = Number(x.EstimatedSize);
    out.push({
      name: name,
      version: x.DisplayVersion ? String(x.DisplayVersion) : null,
      publisher: x.Publisher ? String(x.Publisher) : null,
      installDate: parseInstallDate(x.InstallDate),
      installLocation: x.InstallLocation ? String(x.InstallLocation) : null,
      sizeBytes: Number.isFinite(kb) && kb > 0 ? kb * 1024 : null,
    });
  }
  return out;
}

function collectRegistry() {
  if (process.platform !== 'win32') return [];
  const r = runPS(PS_SCRIPT);
  return r.ok ? parseRegistryJson(r.out) : [];
}

// ---- UserAssist（第二证据源）：%HKCU%\...\Explorer\UserAssist\{GUID}\Count ----
// 值名是 ROT13 编码；值体是二进制（Vista+ 72 字节），偏移 60 的 8 字节 FILETIME = 最后运行。
// 本机 Prefetch 可能被禁用（Win11 SSD 上常见）——此时 UserAssist 仍可能有记录。
// 无数据 ≠ 未使用：两个来源都没有，只能标 no-evidence。
const PS_USERASSIST = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
  '$ErrorActionPreference = "SilentlyContinue";',
  '$out = New-Object System.Collections.ArrayList;',
  '$root = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UserAssist");',
  'if ($root) {',
  '  foreach ($s in $root.GetSubKeyNames()) {',
  '    $k = $root.OpenSubKey($s + "\\Count");',
  '    if (-not $k) { continue }',
  '    foreach ($n in $k.GetValueNames()) {',
  '      $v = $k.GetValue($n);',
  '      if ($v -is [byte[]]) { [void]$out.Add(@{ n = $n; b = [Convert]::ToBase64String($v) }) }',
  '    }',
  '  }',
  '}',
  'ConvertTo-Json -InputObject @($out) -Compress'
].join(' ');

function rot13(s) {
  return String(s || '').replace(/[A-Za-z]/g, function (c) {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(base + ((c.charCodeAt(0) - base + 13) % 26));
  });
}

function filetimeToMs(ft) {
  if (typeof ft !== 'bigint' || ft <= 0n) return null;
  if (ft < 116444736000000000n) return null;
  const ms = Number((ft - 116444736000000000n) / 10000n);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

// 解析单条 UserAssist 值（base64）：>=68 字节时偏移 60 的 FILETIME 为最后运行；偏移 4 为运行计数
function parseUserAssistValue(b64) {
  let b;
  try { b = Buffer.from(String(b64 || ''), 'base64'); } catch (e) { return null; }
  if (!b || b.length < 68) return null;
  const ms = filetimeToMs(b.readBigUInt64LE(60));
  if (ms === null) return null;
  return { lastRunMs: ms, runCount: b.length >= 8 ? b.readUInt32LE(4) : null };
}

// 从解码后的 UserAssist 值名里取 exe 文件名（如 "UEME_RUNPATH:C:\...\chrome.exe" → "chrome.exe"）
function exeFromUserAssistName(decoded) {
  const s = String(decoded || '');
  const i = s.toLowerCase().lastIndexOf('.exe');
  if (i < 0) return null;
  const before = s.slice(0, i);
  const j = Math.max(before.lastIndexOf('\\'), before.lastIndexOf('/'));
  const exe = (before.slice(j + 1) + s.slice(i, i + 4)).trim().toLowerCase();
  return exe.length > 4 ? exe : null;
}

// exe（小写）→ { lastRunMs, runCount }
function collectUserAssist() {
  if (process.platform !== 'win32') return new Map();
  const r = runPS(PS_USERASSIST);
  if (!r.ok) return new Map();
  let arr;
  try { arr = JSON.parse(String(r.out || '').trim() || '[]'); } catch (e) { return new Map(); }
  if (!Array.isArray(arr)) arr = arr ? [arr] : [];
  const entries = new Map();
  for (const x of arr) {
    if (!x || typeof x !== 'object' || !x.n || !x.b) continue;
    const exe = exeFromUserAssistName(rot13(x.n));
    if (!exe) continue;
    const pv = parseUserAssistValue(x.b);
    if (!pv) continue;
    const cur = entries.get(exe);
    if (!cur || pv.lastRunMs > cur.lastRunMs) entries.set(exe, { lastRunMs: pv.lastRunMs, runCount: pv.runCount });
  }
  return entries;
}

// 读取 Prefetch 目录：exe（小写）→ 最近运行/首次运行时间
function collectPrefetch(dir) {
  const d = dir || PREFETCH_DIR;
  let ents;
  try { ents = fs.readdirSync(d, { withFileTypes: true }); }
  catch (e) { return { available: false, reason: 'unreadable', entries: new Map() }; }
  const entries = new Map();
  for (const en of ents) {
    if (!en.isFile()) continue;
    const exe = parsePrefetchName(en.name);
    if (!exe) continue;
    let st;
    try { st = fs.statSync(path.join(d, en.name)); } catch (e) { continue; }
    const last = Number(st.mtimeMs) || 0;
    const first = Number.isFinite(Number(st.birthtimeMs)) ? Number(st.birthtimeMs) : null;
    const cur = entries.get(exe);
    if (!cur || last > cur.lastRunMs) entries.set(exe, { lastRunMs: last, firstRunMs: first });
  }
  // 目录可读但一个 .pf 都没有：多半是 Prefetch 被禁用 → 按「无证据」处理，而不是「都没用过」
  if (entries.size === 0) return { available: false, reason: 'empty', entries: entries };
  return { available: true, reason: null, entries: entries };
}

function listExes(dir) {
  if (!dir) return [];
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; }
  const out = [];
  for (const en of ents) {
    if (en.isFile() && /\.exe$/i.test(en.name)) out.push(en.name.toLowerCase());
    if (out.length >= 200) break;
  }
  return out;
}

function normDisplay(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }

// 返回 { entry, confidence } 或 null（entries: Map<exe小写, {lastRunMs,...}>）
function matchExeMap(program, entries, exeLister) {
  let best = null;
  let confidence = null;
  // ① 安装目录顶层 .exe 名 ←→ 记录里的 exe 名（高置信度）
  const exes = program.installLocation ? (exeLister(program.installLocation) || []) : [];
  for (const exe of exes) {
    const e = entries.get(String(exe).toLowerCase());
    if (e && (!best || e.lastRunMs > best.lastRunMs)) { best = e; confidence = 'high'; }
  }
  if (best) return { entry: best, confidence: confidence };
  // ② 无安装目录时的保守名字匹配（低置信度）
  const nd = normDisplay(program.name);
  if (!nd) return null;
  for (const [exe, e] of entries) {
    if (!/\.exe$/.test(exe) || GENERIC_EXES.has(exe)) continue;
    const base = exe.slice(0, -4);
    if (base.length < 5) continue;
    if (nd.indexOf(base) >= 0 && (!best || e.lastRunMs > best.lastRunMs)) { best = e; confidence = 'low'; }
  }
  return best ? { entry: best, confidence: confidence } : null;
}

function toDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

// 核心分析（纯函数，依赖全部可注入）
function analyze(opts) {
  const o = opts || {};
  const now = Number.isFinite(o.now) ? o.now : Date.now();
  const unusedDays = Number.isFinite(o.unusedDays) ? o.unusedDays : UNUSED_DAYS;
  const programs = Array.isArray(o.programs) ? o.programs : [];
  const prefetch = o.prefetch || { available: false, reason: 'unavailable', entries: new Map() };
  const prefEntries = prefetch.entries instanceof Map ? prefetch.entries : new Map(Object.entries(prefetch.entries || {}));
  const uaEntries = o.userAssist instanceof Map ? o.userAssist : new Map(Object.entries(o.userAssist || {}));
  const haveAnyEvidence = !!prefetch.available || uaEntries.size > 0;
  const exeLister = typeof o.exeLister === 'function' ? o.exeLister : listExes;
  const out = [];
  for (const p of programs) {
    if (!p || !p.name) continue;
    let lastRunMs = null;
    let evidence = null;
    let confidence = null;
    if (prefetch.available) {
      const m = matchExeMap(p, prefEntries, exeLister);
      if (m) { lastRunMs = m.entry.lastRunMs; evidence = 'prefetch'; confidence = m.confidence; }
    }
    if (lastRunMs === null && uaEntries.size > 0) {
      const m2 = matchExeMap(p, uaEntries, exeLister);
      if (m2) { lastRunMs = m2.entry.lastRunMs; evidence = 'userassist'; confidence = m2.confidence; }
    }
    if (!evidence) evidence = haveAnyEvidence ? 'no-evidence' : 'prefetch-unavailable';
    const lastRunDays = lastRunMs === null ? null : Math.floor((now - lastRunMs) / DAY_MS);
    const candidate = haveAnyEvidence && (evidence === 'no-evidence' || (lastRunDays !== null && lastRunDays > unusedDays));
    out.push({
      name: p.name,
      version: p.version || null,
      publisher: p.publisher || null,
      installDate: p.installDate || null,
      sizeBytes: (typeof p.sizeBytes === 'number' && isFinite(p.sizeBytes)) ? p.sizeBytes : null,
      lastRun: toDate(lastRunMs),
      lastRunDays: lastRunDays,
      evidence: evidence,
      confidence: confidence,
      candidate: candidate,
    });
  }
  return {
    total: out.length,
    programs: out,
    prefetchAvailable: !!prefetch.available,
    prefetchReason: prefetch.reason || null,
    userAssistAvailable: uaEntries.size > 0,
    unusedDays: unusedDays,
  };
}

// 进程内短缓存：同一进程里反复扫描（GUI 连点/多次 scan）不必每次 spawn PowerShell。
// 60 秒的「使用证据」陈旧度对只读提示完全可接受。
let signalsCache = null;
const SIGNALS_TTL_MS = 60 * 1000;
// v0.21：跨进程落盘缓存（默认 24h）。CLI/GUI 每次 scan 都是新进程，旧实现只靠 60s 进程内
// 缓存 → 每次 scan 都同步 spawn 两次 PowerShell（注册表 + UserAssist，各数百毫秒到数秒）。
// 只存只读证据数据（不存路径/凭据）；写入走 statefile 原子写；`refresh:true` / `--refresh`
// 强制重采，环境变量 DSK_PROGRAMS_CACHE=0 可整体关闭落盘缓存。
const SIGNALS_DISK_TTL_MS = 24 * 3600 * 1000;

function signalsCachePath() {
  try { return path.join(require('./audit.js').cacheDir(), 'programs-signals.json'); }
  catch (e) { return null; }
}

function serializeSignals(sig) {
  return {
    at: sig.at,
    programs: sig.programs,
    prefetch: {
      available: !!(sig.prefetch && sig.prefetch.available),
      reason: (sig.prefetch && sig.prefetch.reason) || null,
      entries: Array.from((sig.prefetch && sig.prefetch.entries instanceof Map ? sig.prefetch.entries : new Map()).entries()),
    },
    userAssist: Array.from((sig.userAssist instanceof Map ? sig.userAssist : new Map()).entries()),
  };
}

function deserializeSignals(doc) {
  if (!doc || typeof doc !== 'object' || !Number.isFinite(doc.at)) return null;
  if (!Array.isArray(doc.programs) || !doc.prefetch || !Array.isArray(doc.prefetch.entries) || !Array.isArray(doc.userAssist)) return null;
  return {
    at: doc.at,
    programs: doc.programs,
    prefetch: { available: !!doc.prefetch.available, reason: doc.prefetch.reason || null, entries: new Map(doc.prefetch.entries) },
    userAssist: new Map(doc.userAssist),
  };
}

function writeDiskSignals(file, sig) {
  if (!file) return false;
  try {
    const statefile = require('./statefile.js');
    const w = statefile.atomicWriteJson(file, Object.assign({ version: 1 }, serializeSignals(sig)), { timeoutMs: 2000 });
    return !!(w && w.ok);
  } catch (e) { return false; }
}

function readDiskSignals(file, now, ttlMs) {
  if (!file) return null;
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (doc.version !== 1) return null;
    const ttl = Number.isFinite(ttlMs) ? ttlMs : SIGNALS_DISK_TTL_MS;
    const at = Number(doc.at);
    if (!Number.isFinite(at)) return null;
    if (now < at || now - at > ttl) return null;
    return deserializeSignals(doc);
  } catch (e) { return null; }
}

function resetSignalsCache() { signalsCache = null; }

function collectSignals(opts) {
  const o = opts || {};
  const now = Number.isFinite(o.now) ? Number(o.now) : Date.now();
  const ttlMs = Number.isFinite(o.ttlMs) ? Number(o.ttlMs) : SIGNALS_DISK_TTL_MS;
  const refresh = o.refresh === true;
  if (!refresh && signalsCache && now - signalsCache.at < SIGNALS_TTL_MS && now >= signalsCache.at) return signalsCache;
  const cacheDisabled = process.env.DSK_PROGRAMS_CACHE === '0';
  const file = cacheDisabled ? null : (o.cacheFile !== undefined ? o.cacheFile : signalsCachePath());
  if (!refresh && file) {
    const disk = readDiskSignals(file, now, ttlMs);
    if (disk) { signalsCache = disk; return disk; }
  }
  const collectors = o.collectors || {
    registry: collectRegistry,
    prefetch: function () { return collectPrefetch(o.prefetchDir); },
    userAssist: collectUserAssist,
  };
  const sig = { at: now, programs: collectors.registry(), prefetch: collectors.prefetch(), userAssist: collectors.userAssist() };
  signalsCache = sig;
  if (file && !cacheDisabled) writeDiskSignals(file, sig);
  return sig;
}

// 生成 suggestion（只读）。两个证据源都不可用 / 无候选 → null（不硬凑「未使用」清单）。
function suggestUnusedPrograms(opts) {
  const o = opts || {};
  if (process.platform !== 'win32' && o.programs === undefined) return null;
  let programs;
  let prefetch;
  let userAssist;
  try {
    if (o.programs === undefined && o.prefetch === undefined && o.userAssist === undefined) {
      const sig = collectSignals({ refresh: o.refresh === true, now: o.now, ttlMs: o.cacheTtlMs, cacheFile: o.cacheFile, prefetchDir: o.prefetchDir });
      programs = sig.programs; prefetch = sig.prefetch; userAssist = sig.userAssist;
    } else {
      programs = Array.isArray(o.programs) ? o.programs : collectRegistry();
      prefetch = (o.prefetch !== undefined) ? o.prefetch : collectPrefetch(o.prefetchDir);
      userAssist = (o.userAssist !== undefined) ? o.userAssist : collectUserAssist();
    }
  } catch (e) { return null; }
  const uaSize = (userAssist instanceof Map) ? userAssist.size : Object.keys(userAssist || {}).length;
  if ((!prefetch || !prefetch.available) && uaSize === 0) return null;
  const res = analyze({ programs: programs, prefetch: prefetch, userAssist: userAssist, now: o.now, unusedDays: o.unusedDays, exeLister: o.exeLister });
  const cands = res.programs.filter(function (x) { return x.candidate; });
  if (cands.length === 0) return null;
  cands.sort(function (a, b) {
    return (b.sizeBytes || 0) - (a.sizeBytes || 0) || (b.lastRunDays || 0) - (a.lastRunDays || 0) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  });
  const items = cands.slice(0, MAX_ITEMS).map(function (x) {
    return {
      name: x.name, version: x.version, publisher: x.publisher, installDate: x.installDate,
      sizeBytes: x.sizeBytes, lastRun: x.lastRun, lastRunDays: x.lastRunDays,
      evidence: x.evidence, confidence: x.confidence,
    };
  });
  const note = '只读提示，不自动卸载。依据：Prefetch 最后运行时间（.pf 修改时间）/ UserAssist 运行记录，与注册表卸载项（InstallDate 只到日期、大小取 EstimatedSize）。' +
    '超过 ' + res.unusedDays + ' 天未运行或未找到运行记录；无数据 ≠ 未使用（Prefetch 可能被禁用/未记录，UserAssist 只记录经由资源管理器启动的 GUI 程序）。卸载前请自行确认。' +
    (cands.length > MAX_ITEMS ? ' 仅列前 ' + MAX_ITEMS + ' 个（按大小排序）。' : '');
  return {
    type: 'unused-programs',
    title: '久未使用的程序（只读）',
    risk: 'low',
    estBytes: null,
    items: items,
    note: note,
  };
}

module.exports = {
  DAY_MS, UNUSED_DAYS, MAX_ITEMS, PREFETCH_DIR, GENERIC_EXES, SIGNALS_DISK_TTL_MS,
  parsePrefetchName, parseInstallDate, parseRegistryJson,
  collectRegistry, collectPrefetch, collectUserAssist, listExes,
  rot13, parseUserAssistValue, exeFromUserAssistName,
  matchExeMap, analyze, suggestUnusedPrograms,
  serializeSignals, deserializeSignals, writeDiskSignals, readDiskSignals,
  collectSignals, resetSignalsCache,
};
