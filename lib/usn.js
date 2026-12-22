// lib/usn.js — NTFS USN 变更日志查询与变更读取（版本 L，增量扫描缓存的“脏记录 oracle”）
//
// 为什么需要它：目录 mtime 不可靠（文件内容变化不改父目录 mtime），要判断“自上次扫描以来
// 卷上有什么变了”，唯一可信的来源是 NTFS 的 USN 日志。它只回答“哪些 MFT 记录号可能变了”，
// 真正的文件大小/名字/父目录仍从 $MFT 记录读取（MFT 是唯一事实源，USN 只当索引）。
//
// 实现约束（与仓库既有风格一致）：
//   · Node 没有 DeviceIoControl，所以通过 PowerShell + 内联 C# P/Invoke 调 kernel32；
//   · 查询日志优先用 `fsutil usn queryjournal`（快、无需编译 C#），解析失败再回退 C#；
//   · 所有 USN 值是 64 位无符号数：对外一律用十进制/十六进制**字符串**（BigInt 安全），
//     绝不用 Number（超过 2^53 会静默丢精度，checkpoint 一旦错位就会漏重放变更）；
//   · 读取的原始 USN_RECORD 流写入临时文件，由本模块的纯函数解析（可单测）；
//   · 只支持 USN_RECORD_V2（NTFS 的 MajorVersion=2）。V3/V4 是 ReFS 等格式：
//     明确拒绝并让上层回退全量，而不是猜字段布局。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

// 读取上限：超过就回退全量重建（缓存是加速层，不值得为了它吃满内存）。
const DEFAULT_MAX_CHANGE_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_RECORDS = 1000000;
const DEFAULT_MAX_DIRTY = 500000;

// ---------- USN 值类型 ----------
// 统一成字符串：fsutil 输出是 0x 十六进制，C# 输出是十进制；两者都在这里规范化。
function toDecimalString(v) {
  try { return BigInt(v).toString(10); } catch (e) { return null; }
}
function toHexString(v) {
  try { return BigInt(v).toString(16); } catch (e) { return null; }
}
function asBig(v) {
  try { return BigInt(v); } catch (e) { return null; }
}

function normDrive(drive) {
  return String(drive || '').replace(/[\\/]+$/, '').toUpperCase();
}
function volumePath(drive) {
  return '\\\\.\\' + normDrive(drive);
}

// ---------- fsutil 输出解析（纯函数） ----------
// 输出随系统语言变化，所以按关键词匹配而不是行号：
//   英文：Journal ID / First Usn / Next Usn / Lowest Valid Usn / Max Usn / Maximum Size / Allocation Delta
//   中文：Usn 日志 ID / 第一个 Usn / 下一个 Usn / 最低的有效 Usn / 最大 Usn / 最大大小 / 分配差
// 中文措辞在不同 Windows 版本上不完全一致（实测有“最低的有效 Usn”“分配差”），
// 所以关键词要容忍可选的虚词/同义词，而不是钉死一种翻译。
// 顺序有讲究：Lowest Valid 必须在 Max 之前判断（都含 “USN”）。
const FSUTIL_FIELDS = [
  ['lowestValidUsn', /lowest\s*valid|最低(的)?有效/i],
  ['journalId', /journal\s*id|日志\s*id/i],
  ['firstUsn', /first\s*usn|第一个\s*usn/i],
  ['nextUsn', /next\s*usn|下一个\s*usn/i],
  ['maxUsn', /max\s*usn|最大\s*usn/i],
  ['maximumSize', /maximum\s*size|最大大小/i],
  ['allocationDelta', /allocation\s*delta|分配(增量|差)/i],
];

function parseFsutilJournal(text) {
  const src = String(text || '');
  if (!src.trim()) return { ok: false, error: 'fsutil 无输出' };
  const got = {};
  const hexRe = /0x([0-9a-fA-F]+)/;
  for (const line of src.split(/\r?\n/)) {
    const m = hexRe.exec(line);
    if (!m) continue;
    for (const f of FSUTIL_FIELDS) {
      if (got[f[0]] !== undefined) continue;
      if (f[1].test(line)) { got[f[0]] = BigInt('0x' + m[1]); break; }
    }
  }
  const missing = FSUTIL_FIELDS.map((f) => f[0]).filter((k) => got[k] === undefined);
  if (missing.length) return { ok: false, error: 'fsutil 输出缺少字段：' + missing.join(',') };
  const j = {
    ok: true,
    journalId: got.journalId.toString(16),
    firstUsn: got.firstUsn.toString(10),
    nextUsn: got.nextUsn.toString(10),
    lowestValidUsn: got.lowestValidUsn.toString(10),
    maxUsn: got.maxUsn.toString(10),
    maximumSize: got.maximumSize.toString(10),
    allocationDelta: got.allocationDelta.toString(10),
    source: 'fsutil',
  };
  const bad = validateJournal(j);
  if (bad) return { ok: false, error: bad };
  return j;
}

// 关系式校验：字段解析出来不代表它是一份合理的日志（乱序/串行/被截断的输出要能识别）。
function validateJournal(j) {
  if (!j) return '无数据';
  const jid = asBig(j.journalId === undefined ? null : '0x' + j.journalId);
  if (!jid || jid <= 0n) return 'Journal ID 无效';
  const first = asBig(j.firstUsn), next = asBig(j.nextUsn), low = asBig(j.lowestValidUsn), max = asBig(j.maxUsn);
  if (first === null || next === null || low === null || max === null) return 'USN 字段不是数字';
  if (next < first) return 'Next USN 小于 First USN';
  if (max < next) return 'Max USN 小于 Next USN';
  if (low > next) return 'Lowest Valid USN 大于 Next USN';
  return null;
}

// ---------- PowerShell + 内联 C# ----------
// 脚本全 ASCII（PS 5.1 会把无 BOM 的 UTF-8 当 ANSI 读，非 ASCII 可能破坏引号配对）。
const CS_COMMON = [
  'using System;',
  'using System.IO;',
  'using System.Runtime.InteropServices;',
  'public static class DskUsn {',
  '  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]',
  '  public static extern IntPtr CreateFileW(string p, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);',
  '  [DllImport("kernel32.dll", SetLastError=true)]',
  '  public static extern bool DeviceIoControl(IntPtr h, uint code, byte[] ib, uint il, byte[] ob, uint ol, out uint ret, IntPtr ov);',
  '  [DllImport("kernel32.dll", SetLastError=true)]',
  '  public static extern bool CloseHandle(IntPtr h);',
];

const CS_QUERY = CS_COMMON.concat([
  '  public static string Query(string vol) {',
  '    IntPtr h = CreateFileW(vol, 0x80000000u, 3u, IntPtr.Zero, 3u, 0u, IntPtr.Zero);',
  '    if (h == new IntPtr(-1)) return "OPEN_FAIL:" + Marshal.GetLastWin32Error();',
  '    try {',
  '      byte[] ob = new byte[64];',
  '      uint ret;',
  '      if (!DeviceIoControl(h, 0x000900F4u, null, 0u, ob, 64u, out ret, IntPtr.Zero)) return "IO_FAIL:" + Marshal.GetLastWin32Error();',
  '      return "OK " + BitConverter.ToUInt64(ob,0) + " " + BitConverter.ToUInt64(ob,8) + " " + BitConverter.ToUInt64(ob,16) + " " + BitConverter.ToUInt64(ob,24) + " " + BitConverter.ToUInt64(ob,32) + " " + BitConverter.ToUInt64(ob,40) + " " + BitConverter.ToUInt64(ob,48);',
  '    } finally { CloseHandle(h); }',
  '  }',
  '}',
]);

const CS_READ = CS_COMMON.concat([
  '  public static string Run(string vol, ulong start, ulong end, ulong jid, string outFile, long maxBytes) {',
  '    IntPtr h = CreateFileW(vol, 0x80000000u, 3u, IntPtr.Zero, 3u, 0u, IntPtr.Zero);',
  '    if (h == new IntPtr(-1)) return "OPEN_FAIL:" + Marshal.GetLastWin32Error();',
  '    try {',
  '      byte[] ib = new byte[40];',
  '      BitConverter.GetBytes(start).CopyTo(ib, 0);',
  '      BitConverter.GetBytes(0xFFFFFFFFu).CopyTo(ib, 8);',
  '      BitConverter.GetBytes(0u).CopyTo(ib, 12);',
  '      BitConverter.GetBytes((long)0).CopyTo(ib, 16);',
  '      BitConverter.GetBytes(0u).CopyTo(ib, 24);',
  '      BitConverter.GetBytes(jid).CopyTo(ib, 32);',
  '      byte[] ob = new byte[65536];',
  '      long total = 0;',
  '      using (FileStream f = new FileStream(outFile, FileMode.Create, FileAccess.Write)) {',
  '        while (start < end) {',
  '          uint ret;',
  '          bool ok = DeviceIoControl(h, 0x000900BBu, ib, 40u, ob, (uint)ob.Length, out ret, IntPtr.Zero);',
  '          if (!ok) {',
  '            int e = Marshal.GetLastWin32Error();',
  '            if (e == 38) return "OK";',
  '            return "IO_FAIL:" + e;',
  '          }',
  '          if (ret <= 8) return "OK";',
  '          ulong next = BitConverter.ToUInt64(ob, 0);',
  '          int n = (int)ret - 8;',
  '          f.Write(ob, 8, n);',
  '          total += n;',
  '          if (total > maxBytes) return "LIMIT";',
  '          if (next <= start) return "IO_FAIL:1";',
  '          start = next;',
  '          BitConverter.GetBytes(start).CopyTo(ib, 0);',
  '        }',
  '      }',
  '      return "OK";',
  '    } finally { CloseHandle(h); }',
  '  }',
  '}',
]);

const PS_QUERY = [
  '$ErrorActionPreference = "Stop"',
  '$code = @"',
].concat(CS_QUERY).concat([
  '"@',
  'Add-Type -TypeDefinition $code',
  'Write-Output ([DskUsn]::Query($args[0]))',
]).join('\n');

const PS_READ = [
  '$ErrorActionPreference = "Stop"',
  '$code = @"',
].concat(CS_READ).concat([
  '"@',
  'Add-Type -TypeDefinition $code',
  'Write-Output ([DskUsn]::Run($args[0], [UInt64]$args[1], [UInt64]$args[2], [UInt64]$args[3], $args[4], [Int64]$args[5]))',
]).join('\n');

// 默认执行器：spawnSync（可注入，测试不碰真实卷）。
function defaultFsutilRunner(drive) {
  return spawnSync('fsutil', ['usn', 'queryjournal', normDrive(drive)], { encoding: 'utf8', timeout: 30000, windowsHide: true });
}
function defaultPsRunner(scriptFile, args) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile].concat(args || []), {
    encoding: 'utf8', timeout: 180000, windowsHide: true, maxBuffer: 16 << 20,
  });
}

// 把 ASCII 脚本落到临时文件再执行，结束后一定删除（与 restore/health 的临时脚本同思路）。
function runPsScript(script, args, runner) {
  const dir = os.tmpdir();
  const file = path.join(dir, 'dsk-usn-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.ps1');
  try {
    fs.writeFileSync(file, script, 'ascii');
    return runner(file, args) || {};
  } finally {
    try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
  }
}

function parseQueryOutput(stdout) {
  const text = String(stdout || '').trim();
  const m = /^OK\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/.exec(text);
  if (!m) return { ok: false, error: text ? '无法解析查询结果：' + text.slice(0, 120) : '查询无输出' };
  const j = {
    ok: true,
    journalId: BigInt(m[1]).toString(16),
    firstUsn: m[2],
    nextUsn: m[3],
    lowestValidUsn: m[4],
    maxUsn: m[5],
    maximumSize: m[6],
    allocationDelta: m[7],
    source: 'powershell',
  };
  const bad = validateJournal(j);
  if (bad) return { ok: false, error: bad };
  return j;
}

// 查询卷的 USN 日志状态。返回 {ok:true, journalId, firstUsn, nextUsn, lowestValidUsn, maxUsn, ...}
// 或 {ok:false, error}。opts.fsutilRunner / opts.psRunner 可注入（测试）。
function queryJournal(drive, opts) {
  const o = opts || {};
  const fsutilRunner = o.fsutilRunner || defaultFsutilRunner;
  const psRunner = o.psRunner || defaultPsRunner;
  const reasons = [];
  // 1) fsutil（快）
  try {
    const r = fsutilRunner(normDrive(drive));
    if (r && r.status === 0 && r.stdout) {
      const parsed = parseFsutilJournal(r.stdout);
      if (parsed.ok) return parsed;
      reasons.push('fsutil: ' + parsed.error);
    } else {
      reasons.push('fsutil exit=' + (r && r.status));
    }
  } catch (e) { reasons.push('fsutil: ' + (e && e.message)); }
  // 2) PowerShell + C#（慢但可靠，不依赖本地化输出）
  try {
    const r = runPsScript(PS_QUERY, [volumePath(drive)], psRunner);
    const out = String((r && r.stdout) || '').trim();
    if (r && r.status === 0 && out) {
      const parsed = parseQueryOutput(out.split(/\r?\n/).filter(Boolean).pop());
      if (parsed.ok) return parsed;
      reasons.push('powershell: ' + parsed.error);
    } else {
      reasons.push('powershell exit=' + (r && r.status) + (out ? ' ' + out.slice(0, 120) : ''));
    }
  } catch (e) { reasons.push('powershell: ' + (e && e.message)); }
  return { ok: false, error: reasons.join('; ') || 'USN 日志不可用' };
}

// ---------- USN_RECORD 解析（纯函数） ----------
// V2 布局（微软文档）：
//   RecordLength(4) Major(2) Minor(2) FileReferenceNumber(8) ParentFileReferenceNumber(8)
//   Usn(8) TimeStamp(8) Reason(4) SourceInfo(4) SecurityId(4) FileAttributes(4)
//   FileNameLength(2) FileNameOffset(2) FileName(UTF-16LE)
// 文件引用号是 64 位：低 48 位是 MFT 记录号，高 16 位是序列号。
const MFT_RECORD_MASK = 0xFFFFFFFFFFFFn;

function parseUsnRecords(buf, opts) {
  const o = opts || {};
  const maxRecords = o.maxRecords || DEFAULT_MAX_RECORDS;
  const maxDirty = o.maxDirty || DEFAULT_MAX_DIRTY;
  const endUsn = o.endUsn !== undefined && o.endUsn !== null ? asBig(o.endUsn) : null;
  if (!Buffer.isBuffer(buf)) return { ok: false, code: 'BAD_INPUT', error: '不是 Buffer' };
  const dirty = new Set();
  const records = [];
  let off = 0;
  while (off + 4 <= buf.length) {
    const recLen = buf.readUInt32LE(off);
    if (recLen === 0) break;                    // 尾部填充
    if (recLen < 60 || off + recLen > buf.length) {
      return { ok: false, code: 'TRUNCATED', error: 'USN 记录长度越界：' + recLen + ' @' + off + '（可用 ' + (buf.length - off) + '）' };
    }
    const major = buf.readUInt16LE(off + 4);
    if (major !== 2) return { ok: false, code: 'UNSUPPORTED_VERSION', error: '不支持的 USN 记录版本：' + major + '（仅支持 NTFS V2）' };
    const fileRef = buf.readBigUInt64LE(off + 8);
    const parentRef = buf.readBigUInt64LE(off + 16);
    const usn = buf.readBigInt64LE(off + 24);
    const reason = buf.readUInt32LE(off + 40);
    const nameLen = buf.readUInt16LE(off + 56);
    const nameOff = buf.readUInt16LE(off + 58);
    if (nameOff + nameLen > recLen || nameOff < 60) {
      return { ok: false, code: 'TRUNCATED', error: 'USN 文件名字段越界 @' + off };
    }
    const name = buf.toString('utf16le', off + nameOff, off + nameOff + nameLen);
    const recNo = Number(fileRef & MFT_RECORD_MASK);
    records.push({
      recNo: recNo,
      parentRecNo: Number(parentRef & MFT_RECORD_MASK),
      usn: usn.toString(10),
      reason: reason,
      name: name,
    });
    if (!endUsn || usn < endUsn) dirty.add(recNo);
    if (records.length > maxRecords) return { ok: false, code: 'LIMIT', error: 'USN 记录过多（>' + maxRecords + '）' };
    if (dirty.size > maxDirty) return { ok: false, code: 'LIMIT', error: '脏记录过多（>' + maxDirty + '）' };
    off += recLen;
  }
  return { ok: true, dirty: dirty, records: records, bytes: off };
}

// 读取 [startUsn, endUsn) 的变更。返回 {ok:true, dirty:Set<number>, records, bytes}
// 或 {ok:false, code, error}。opts.psRunner(scriptFile, args) 可注入。
function readChanges(drive, startUsn, endUsn, journalId, opts) {
  const o = opts || {};
  const start = asBig(startUsn), end = asBig(endUsn);
  const jid = journalId === undefined || journalId === null ? null : asBig('0x' + String(journalId).replace(/^0x/i, ''));
  if (start === null || end === null) return { ok: false, code: 'BAD_INPUT', error: 'USN 区间不是数字' };
  if (jid === null || jid <= 0n) return { ok: false, code: 'BAD_INPUT', error: 'Journal ID 无效' };
  if (end < start) return { ok: false, code: 'BAD_RANGE', error: 'endUsn < startUsn' };
  if (end === start) return { ok: true, dirty: new Set(), records: [], bytes: 0 };
  const maxBytes = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : DEFAULT_MAX_CHANGE_BYTES;
  const outFile = path.join(os.tmpdir(), 'dsk-usnrec-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.bin');
  const psRunner = o.psRunner || defaultPsRunner;
  try {
    if (typeof o.shouldCancel === 'function' && o.shouldCancel()) return { ok: false, code: 'CANCELLED', error: '已取消' };
    const r = runPsScript(PS_READ, [volumePath(drive), start.toString(10), end.toString(10), jid.toString(10), outFile, String(maxBytes)], psRunner);
    const out = String((r && r.stdout) || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
    if (typeof o.shouldCancel === 'function' && o.shouldCancel()) return { ok: false, code: 'CANCELLED', error: '已取消' };
    if (out === 'LIMIT') return { ok: false, code: 'LIMIT', error: 'USN 变更数据超过上限（' + maxBytes + ' 字节）' };
    if (out !== 'OK') return { ok: false, code: 'READ_FAILED', error: '读取 USN 变更失败：' + (out || ('exit ' + (r && r.status))) };
    let buf;
    try { buf = fs.readFileSync(outFile); } catch (e) { return { ok: false, code: 'READ_FAILED', error: '无法读取 USN 临时文件：' + (e && e.message) }; }
    const parsed = parseUsnRecords(buf, { maxRecords: o.maxRecords, maxDirty: o.maxDirty, endUsn: end });
    return parsed;
  } finally {
    try { fs.unlinkSync(outFile); } catch (e) { /* ignore */ }
  }
}

module.exports = {
  DEFAULT_MAX_CHANGE_BYTES,
  DEFAULT_MAX_RECORDS,
  DEFAULT_MAX_DIRTY,
  parseFsutilJournal,
  validateJournal,
  parseUsnRecords,
  queryJournal,
  readChanges,
  toDecimalString,
  toHexString,
  asBig,
  volumePath: volumePath,
  normDrive: normDrive,
};
