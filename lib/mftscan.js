// lib/mftscan.js — NTFS $MFT 直读快速扫描（实验功能）
// 原理：打开卷设备 \\.\<drive>，读引导扇区定位 $MFT，顺序解析 MFT 记录
// （FILE 头 + FILE_NAME/DATA 属性），按父目录引用链重建路径。
// 依赖：管理员权限（普通用户无法打开卷设备）；仅 NTFS。
// 安全：只读卷设备，不写入任何内容。
//
// 版本 L（增量缓存）：scan() 默认读写 ~/.disk-clean/cache 的 MFT 快照，用 USN 日志判断
// 两次扫描之间的变更并只重读脏记录；任何不确定因素（非管理员、非 NTFS、USN 不可用、
// 缓存校验失败、日志回绕、超限、读失败）都回退到全量 $MFT 读取。缓存只是加速层：
// 结果永远由 $MFT 记录经同一个 deriveResult() 得出，不改变任何清理决策路径。
'use strict';
const fs = require('fs');
const path = require('path');
const topn = require('./topn.js');

const ATTR_STANDARD_INFO = 0x10;
const ATTR_ATTRIBUTE_LIST = 0x20;
const ATTR_FILE_NAME = 0x30;
const ATTR_DATA = 0x80;

const REC_SIZE = 1024;          // 标准 MFT 记录大小
const CHUNK_RECS = 65536;       // 每次读 65536 条 = 64MB
const MAX_NAME_ATTRS = 32;      // 单记录最多解析属性数（防异常）

// 卷根目录记录号（5 = \）
const ROOT_REC = 5;

function extOf(name) {
  const i = name.lastIndexOf('.');
  if (i <= 0 || i === name.length - 1) return '';
  return name.slice(i + 1).toLowerCase();
}

function driveKeyOf(drive) {
  const m = /^([A-Za-z]):/.exec(String(drive || ''));
  return m ? m[1].toUpperCase() + ':' : null;
}

function cancelError() {
  const e = new Error('CANCELLED');
  e.code = 'CANCELLED';
  return e;
}

// ---------- 打开卷 ----------
function openVolume(drive) {
  const vol = '\\\\.\\' + drive.replace(/[\\/]+$/, '');
  const fd = fs.openSync(vol, 'r');
  try {
    const boot = Buffer.alloc(512);
    fs.readSync(fd, boot, 0, 512, 0);
    const oem = boot.toString('ascii', 3, 11).trim();
    if (oem !== 'NTFS') throw new Error('非 NTFS 卷: ' + drive + ' (OEM=' + oem + ')');
    const bps = boot.readUInt16LE(11);
    const spc = boot.readUInt8(13);
    const mftLcn = Number(boot.readBigUInt64LE(48));
    const totalSectors = Number(boot.readBigUInt64LE(40));
    // 卷序列号（引导扇区 0x48，8 字节）：缓存按卷绑定，换盘/重格式化后必须失效。
    const volumeSerial = boot.readBigUInt64LE(72).toString(16);
    return { fd: fd, mftOff: mftLcn * bps * spc, bps: bps, spc: spc, clusterSize: bps * spc, volumeBytes: totalSectors * bps, volumeSerial: volumeSerial };
  } catch (e) {
    try { fs.closeSync(fd); } catch (e2) { /* ignore */ }
    throw e;
  }
}

// ---------- NTFS update sequence array（fixup）----------
// 每条 MFT 记录的每个 512 字节扇区最后 2 字节在磁盘上被替换成 USN，真实字节保存在记录头部
// 的 USA 数组里。不还原就直接解析，任何跨扇区末尾的字段都会被 USN 覆盖——2026-12-27 实测
// C: 盘 $MFT record 0 的 DATA runlist 长度字段正好压在字节 510-511，被 USN(0x1f62) 覆盖成
// 8034（真实 4352），run 映射整体偏移 3682 簇 → 351GB vs 485GB 与增量路径 743 万条
// header-record-number-mismatch。就地修改传入 buffer 的扇区末 2 字节。
// 返回 true=已应用（或记录没有 USA 字段，例如合成测试记录），false=扇区尾与 USN 不符。
function applyFixup(buf) {
  if (!buf || buf.length < 48) return true;
  if (buf.toString('ascii', 0, 4) !== 'FILE') return true;
  const usaOff = buf.readUInt16LE(4);
  const usaCnt = buf.readUInt16LE(6);
  if (usaOff < 48 || usaCnt < 2) return true;       // 没有 USA 字段 → 不处理
  const sectors = usaCnt - 1;
  // v0.21：越界/畸形 USA 视为损坏（返回 false），旧实现返回 true 会让调用方按「无 fixup」继续解析垃圾数据
  if (sectors > Math.floor(buf.length / 512) || usaOff + 2 * usaCnt > buf.length) return false;
  const usn = buf.readUInt16LE(usaOff);
  for (let i = 0; i < sectors; i++) {
    const pos = (i + 1) * 512 - 2;
    if (buf.readUInt16LE(pos) !== usn) return false;
    buf.writeUInt16LE(buf.readUInt16LE(usaOff + 2 + 2 * i), pos);
  }
  return true;
}

// 解码一段 runlist（不含 vcn；由调用方按起始 VCN 补）
function decodeRunlistBytes(rec, rp, limit) {
  const runs = [];
  let prevLcn = 0, total = 0, k = 0;
  while (rp + 1 < limit && k++ < 4096) {
    const h = rec.readUInt8(rp);
    if (h === 0) break;
    const lenBytes = h & 0x0F, offBytes = (h >> 4) & 0x0F;
    if (lenBytes === 0 || offBytes > 8 || rp + 1 + lenBytes + offBytes > limit) break;
    let rlen = 0;
    for (let i = 0; i < lenBytes; i++) rlen += rec.readUInt8(rp + 1 + i) * Math.pow(2, 8 * i);
    let roff = 0;
    for (let i = 0; i < offBytes; i++) roff += rec.readUInt8(rp + 1 + lenBytes + i) * Math.pow(2, 8 * i);
    if (offBytes > 0) {
      const max = Math.pow(2, 8 * offBytes); // 符号扩展（避免 32 位溢出）
      if (roff >= max / 2) roff -= max;
    }
    prevLcn += roff;
    runs.push({ lcn: prevLcn, lenClusters: rlen });
    total += rlen;
    rp += 1 + lenBytes + offBytes;
  }
  return { runs: runs, total: total };
}

// ---------- MFT 记录解析 ----------
// 返回 { recNo, flags, inUse, isDir, fileName, parentRef, size, resident } 或 null
function parseRecord(rec) {
  if (rec.toString('ascii', 0, 4) !== 'FILE') return null;
  if (!applyFixup(rec)) return null;
  const recNo = rec.readUInt32LE(44);
  const flags = rec.readUInt16LE(22);
  if (!(flags & 1)) return null; // 未使用记录
  const isDir = (flags & 2) !== 0;
  const firstAttr = rec.readUInt16LE(20);
  if (firstAttr < 24 || firstAttr > REC_SIZE - 8) return null;
  const out = { recNo: recNo, isDir: isDir, name: null, parentRef: null, size: 0, haveSize: false, sysfile: false };
  const names = []; // 收集所有 FILE_NAME（选长名）
  let off = firstAttr;
  let guard = 0;
  while (off + 8 <= REC_SIZE && guard++ < MAX_NAME_ATTRS) {
    const type = rec.readUInt32LE(off);
    if (type === 0xFFFFFFFF) break; // 属性列表结束
    const len = rec.readUInt32LE(off + 4);
    if (len < 8 || off + len > REC_SIZE) break;
    if (off + 9 > REC_SIZE) break;                 // v0.21：属性头非驻留标记越界保护
    const nonResident = rec.readUInt8(off + 8);
    if (type === ATTR_FILE_NAME && !nonResident) {
      if (off + 24 > REC_SIZE) break;              // resident 头（vLen@16 / vOff@20）越界保护
      const vLen = rec.readUInt32LE(off + 16);  // resident value length @ +16
      const vOff = rec.readUInt16LE(off + 20);  // resident value offset @ +20
      const vp = off + vOff;
      if (vLen >= 66 && vp + 66 <= REC_SIZE) {
        const parentRef = rec.readUInt32LE(vp);       // 父目录记录号（file reference 低 4 字节）
        const nameLen = rec.readUInt8(vp + 64);        // 文件名长度（字符数，value 内 offset 64）
        const ns = rec.readUInt8(vp + 65);             // 命名空间：0=POSIX 1=Win32 2=DOS 3=Win32&DOS
        if (nameLen > 0 && nameLen <= 255 && vp + 66 + nameLen * 2 <= REC_SIZE) {
          const nameBytes = Buffer.alloc(nameLen * 2);
          rec.copy(nameBytes, 0, vp + 66, vp + 66 + nameLen * 2);
          names.push({ name: nameBytes.toString('utf16le'), ns: ns });
          out.parentRef = parentRef;
        }
      }
    } else if (type === ATTR_DATA && !out.haveSize) {
      if (nonResident) {
        if (len < 64 || off + 64 > REC_SIZE) break; // v0.21：非驻留 DATA 头（alloc@40 / real@48）越界保护
        // 占用口径：allocated 合理（≤ real×2+4MB）时用占用，否则回退 real（稀疏/异常时 real 更可靠）
        const alloc = Number(rec.readBigUInt64LE(off + 40));
        const real = Number(rec.readBigUInt64LE(off + 48));
        out.size = (alloc > 0 && alloc <= real * 2 + 4 * 1024 * 1024) ? alloc : real;
        out.haveSize = true;
      } else {
        if (off + 20 > REC_SIZE) break;
        const vLen = rec.readUInt32LE(off + 16);
        out.size = vLen;
        out.haveSize = true;
      }
    }
    off += len;
  }
  // 选择 FILE_NAME：优先 Win32/POSIX 长名（ns 0/3），其次 Win32(1)，最后 DOS 短名(2)
  if (names.length > 0) {
    const pick = names.find(function(n) { return n.ns === 3 || n.ns === 0; }) ||
                 names.find(function(n) { return n.ns === 1; }) ||
                 names[0];
    out.name = pick.name;
  }
  if (out.name === null || out.name === '') return null; // 无文件名（通常是元文件）
  // 系统文件（$MFT 等）：名字以 $ 开头
  if (out.name.charAt(0) === '$') out.sysfile = true;
  return out;
}

// ---------- runlist 解析（rec0 = $MFT 的 DATA 属性） ----------
// 返回 { runs:[{lcn,lenClusters,vcn}], attributeList, vcnMismatch, fixupOk, startVcn, lastVcn }
//   · vcn 是每段 run 的起始逻辑簇号（= 属性 startVCN + 段内累计）；多 extent 时可能不连续，
//     buildRunIndex / readMftRange 按 vcn 而不是简单的顺序累加来映射。
//   · vcnMismatch：基础 extent 的起始 VCN 非 0，或声明的 lastVCN 与解析出的簇数不符。
function parseRunsInfo(rec) {
  let fixupOk = true;
  if (rec.toString('ascii', 0, 4) === 'FILE') fixupOk = applyFixup(rec);
  if (!fixupOk) return { runs: [], attributeList: false, vcnMismatch: true, fixupOk: false, startVcn: 0, lastVcn: 0 };
  let off = rec.readUInt16LE(20);
  let guard = 0;
  let attributeList = false;
  let vcnMismatch = false;
  let foundRuns = null;
  let dataStartVcn = 0;
  let dataLastVcn = 0;
  while (off + 8 <= REC_SIZE && guard++ < MAX_NAME_ATTRS) {
    const type = rec.readUInt32LE(off);
    if (type === 0xFFFFFFFF) break;
    const len = rec.readUInt32LE(off + 4);
    if (len < 8 || off + len > REC_SIZE) break;
    if (off + 9 > REC_SIZE) break;                 // v0.21：属性头越界保护
    const nonResident = rec.readUInt8(off + 8);
    if (type === ATTR_ATTRIBUTE_LIST) attributeList = true;
    if (type === ATTR_DATA && nonResident && foundRuns === null) {
      if (off + 48 > REC_SIZE) break;              // v0.21：startVcn/lastVcn/runOff 读取越界保护
      const startVcn = Number(rec.readBigUInt64LE(off + 16));
      const lastVcn = Number(rec.readBigUInt64LE(off + 24));
      const runOff = rec.readUInt16LE(off + 32);
      const dec = decodeRunlistBytes(rec, off + runOff, Math.min(REC_SIZE, off + len));
      let vcn = startVcn;
      for (const r of dec.runs) { r.vcn = vcn; vcn += r.lenClusters; }
      dataStartVcn = startVcn;
      dataLastVcn = lastVcn;
      if (startVcn !== 0) vcnMismatch = true;
      if (lastVcn !== 0 && dec.total > 0 && (startVcn + dec.total) !== (lastVcn + 1)) vcnMismatch = true;
      foundRuns = dec.runs;
    }
    off += len;
  }
  return { runs: foundRuns || [], attributeList: attributeList, vcnMismatch: vcnMismatch, fixupOk: true, startVcn: dataStartVcn, lastVcn: dataLastVcn };
}

function parseRuns(rec) {
  return parseRunsInfo(rec).runs;
}

// ---------- ATTRIBUTE_LIST 扩展 extent（多段 DATA） ----------
const ATTR_LIST_LIMIT = 16 * 1024 * 1024;

// 读取 $MFT 基础记录的 ATTRIBUTE_LIST 条目 [{type,startVcn,recNo}]；读不出返回 null。
function readAttributeListEntries(rec, readSync, vol) {
  let found = null;
  let off = rec.readUInt16LE(20), guard = 0;
  while (off + 8 <= REC_SIZE && guard++ < MAX_NAME_ATTRS) {
    const type = rec.readUInt32LE(off);
    if (type === 0xFFFFFFFF) break;
    const len = rec.readUInt32LE(off + 4);
    if (len < 8 || off + len > REC_SIZE) break;
    if (type === ATTR_ATTRIBUTE_LIST) { found = { off: off, len: len, nonResident: rec.readUInt8(off + 8) }; break; }
    off += len;
  }
  if (!found) return null;
  let buf = null;
  if (!found.nonResident) {
    if (found.off + 24 > REC_SIZE) return [];      // v0.21：resident 头越界保护
    const vLen = rec.readUInt32LE(found.off + 16);
    const vOff = rec.readUInt16LE(found.off + 20);
    if (vLen <= 0 || found.off + vOff + vLen > REC_SIZE) return [];
    buf = rec.subarray(found.off + vOff, found.off + vOff + vLen);
  } else {
    if (found.off + 56 > REC_SIZE) return null;    // v0.21：非驻留头读取越界保护
    const startVcn = Number(rec.readBigUInt64LE(found.off + 16));
    const runOff = rec.readUInt16LE(found.off + 32);
    const real = Number(rec.readBigUInt64LE(found.off + 48));
    if (startVcn !== 0 || !(real > 0) || real > ATTR_LIST_LIMIT) return null;
    const dec = decodeRunlistBytes(rec, found.off + runOff, Math.min(REC_SIZE, found.off + found.len));
    if (!dec.runs.length) return null;
    let acc = 0;
    const runs = dec.runs.map(function (r) { const x = { lcn: r.lcn, lenClusters: r.lenClusters, vcn: acc }; acc += r.lenClusters; return x; });
    const runIndex = buildRunIndex(runs);
    const want = Math.ceil(real / 512) * 512;   // 原始卷读必须按扇区对齐
    const raw = readMftRange(readSync, vol.fd, runIndex, vol.clusterSize, 0, want);
    if (!raw) return null;
    buf = raw.subarray(0, real);
  }
  const entries = [];
  let p = 0, g = 0;
  let truncated = false;
  while (p + 26 <= buf.length) {
    if (g++ >= 256) { truncated = true; break; }  // v0.21：条目超过上限 → 显式截断告警（旧实现静默丢弃）
    const etype = buf.readUInt32LE(p);
    const elen = buf.readUInt16LE(p + 4);
    if (elen < 26 || p + elen > buf.length) break;
    const startVcn = Number(buf.readBigUInt64LE(p + 8));
    const ref = buf.readBigUInt64LE(p + 16);
    const recNo = Number(ref & 0xFFFFFFFFFFFFn);
    entries.push({ type: etype, startVcn: startVcn, recNo: recNo });
    p += elen;
  }
  if (truncated) entries.truncated = true;
  return entries;
}

// ATTRIBUTE_LIST 里列了 DATA 扩展 extent 时：读取扩展记录并合并 runlist（各自 startVcn）。
// 只有基础 extent → truncated=false；任何无法合并的情况 → truncated=true（保守告警）。
function mergeAttributeListData(rec, info, readSync, vol) {
  const baseRuns = info.runs.slice();
  let entries;
  try { entries = readAttributeListEntries(rec, readSync, vol); } catch (e) { entries = null; }
  if (!entries) return { runs: baseRuns, truncated: true };
  const dataEntries = entries.filter(function (e) { return e.type === ATTR_DATA; });
  const hasBase = dataEntries.some(function (e) { return e.startVcn === 0 && e.recNo === 0; });
  if (!hasBase) return { runs: baseRuns, truncated: true };
  const extras = dataEntries.filter(function (e) { return !(e.startVcn === 0 && e.recNo === 0); });
  if (extras.length === 0) return { runs: baseRuns, truncated: entries.truncated === true };
  const runs = baseRuns.slice();
  const runIndex = buildRunIndex(baseRuns);
  // v0.21：ATTRIBUTE_LIST 解析被截断（entries.truncated）或扩展项超出 64 条上限都必须保守告警，
  // 旧实现静默丢弃第 65+ 项 → 可能少算 $MFT 覆盖范围却不告警。
  let truncated = entries.truncated === true;
  if (extras.length > 64) truncated = true;
  const seenVcn = new Set([0]);
  for (const e of extras.slice(0, 64)) {
    if (!(e.startVcn > 0) || e.recNo === 0 || seenVcn.has(e.startVcn)) { truncated = true; continue; }
    seenVcn.add(e.startVcn);
    const extRec = readMftRange(readSync, vol.fd, runIndex, vol.clusterSize, e.recNo * REC_SIZE, REC_SIZE);
    if (!extRec) { truncated = true; continue; }
    const ei = parseRunsInfo(extRec);   // 内含 fixup
    if (ei.fixupOk === false || !ei.runs.length || ei.startVcn !== e.startVcn) { truncated = true; continue; }
    for (const r of ei.runs) runs.push(r);
  }
  runs.sort(function (a, b) { return (a.vcn || 0) - (b.vcn || 0); });
  return { runs: runs, truncated: truncated };
}

// $MFT 的最终 runlist：基础 extent +（有 ATTRIBUTE_LIST 时）扩展到扩展记录的 DATA extent。
function resolveMftRuns(rec0, readSync, vol) {
  const info = parseRunsInfo(rec0);
  if (info.fixupOk === false) return { runs: [], truncated: true, info: info };
  if (!info.attributeList) return { runs: info.runs, truncated: !!info.vcnMismatch, info: info };
  const merged = mergeAttributeListData(rec0, info, readSync, vol);
  return { runs: merged.runs, truncated: merged.truncated || !!info.vcnMismatch, info: info };
}

// ---------- 读取 ----------
// 可注入的读取循环：每读一块前检查取消。readFn(offset, len) 返回实际字节数，
// onChunk(n, want) 处理这一块。抽出来是为了能用假 readFn 测试取消语义
// （真实卷需要管理员权限，CI 上只能跳过）。
function readChunksWithCancel(opts, totalRecs, readFn, onChunk) {
  let i = 0;
  let shortReads = 0, zeroReads = 0, stuck = 0;
  while (i < totalRecs) {
    // 同步读取期间也要响应取消：否则 SIGTERM 之后进程仍会跑完整盘。
    if (opts && opts.shouldCancel && opts.shouldCancel()) throw cancelError();
    const nRecs = Math.min(CHUNK_RECS, totalRecs - i);
    const want = nRecs * REC_SIZE;
    const n = readFn(i * REC_SIZE, want);
    if (n <= 0) { zeroReads++; break; }
    const usable = Math.min(n, want);
    onChunk(usable, want);
    const consumed = Math.floor(usable / REC_SIZE);
    if (n < want) {
      // 短读：只推进实际消费的整条记录数并重试剩余部分（旧实现直接 break，丢掉该 run 余下记录）
      shortReads++;
      if (consumed === 0) break;
      i += consumed;
      if (++stuck > 64) break;   // 持续短读（异常设备）→ 停止，避免死循环
      continue;
    }
    stuck = 0;
    i += nRecs;
  }
  return { shortReads: shortReads, zeroReads: zeroReads };
}

// 全量读取 $MFT（唯一事实源）。返回 { recs, runs, runlistTruncated, readStats }。
function readAllRecords(vol, opts, readSync) {
  const buf = Buffer.alloc(CHUNK_RECS * REC_SIZE);
  const clusterSize = vol.bps * vol.spc;
  let runs = [];
  let runlistTruncated = false;
  const readStats = { shortReads: 0, readErrors: 0, recordMismatch: 0, zeroReads: 0 };
  try {
    const rec0 = Buffer.alloc(REC_SIZE);
    readSync(vol.fd, rec0, 0, REC_SIZE, vol.mftOff);
    // fixup +（若有 ATTRIBUTE_LIST）合并 DATA 扩展 extent 后的最终 runlist
    const resolved = resolveMftRuns(rec0, readSync, vol);
    runs = resolved.runs;
    runlistTruncated = resolved.truncated;
  } catch (e) { /* 无 runlist 时退回顺序读 */ }
  const recs = new Map();
  function take(parsed) {
    if (!parsed) return;
    // 卷容量兜底：size 不可能超过卷大小（稀疏文件逻辑大小不计入磁盘占用）
    if (parsed.size > vol.volumeBytes) parsed.size = 0;
    recs.set(parsed.recNo, parsed);
  }
  function readRun(physBase, runRecs, vcnStart) {
    // 循环骨架抽成 readChunksWithCancel：取消语义可以用假 readFn 测试，
    // 不需要管理员权限，也不依赖真实卷。
    const recsPerCluster = Math.floor(clusterSize / REC_SIZE);
    const startSlot = (vcnStart || 0) * recsPerCluster;
    let chunkRecOffset = 0;
    const st = readChunksWithCancel(opts, runRecs, function (offset, want) {
      try { return readSync(vol.fd, buf, 0, want, physBase + offset); }
      catch (e) { if (e.code === 'EINVAL' || e.code === 'EIO') { readStats.readErrors++; return 0; } throw e; }
    }, function (usable) {
      const count = Math.floor(usable / REC_SIZE);
      for (let j = 0; j < count; j++) {
        const parsed = parseRecord(buf.slice(j * REC_SIZE, (j + 1) * REC_SIZE));
        if (!parsed) continue;
        // 记录头 recNo 必须与它的逻辑槽位一致；不一致说明 run 映射错位 → 跳过并计数。
        if (parsed.recNo !== startSlot + chunkRecOffset + j) { readStats.recordMismatch++; continue; }
        take(parsed);
      }
      chunkRecOffset += count;
    });
    readStats.shortReads += st.shortReads;
    readStats.zeroReads += st.zeroReads || 0;
  }
  if (runs.length > 0) {
    let vcnAcc = 0;   // 兜底：无 vcn 字段时按顺序累加
    for (const run of runs) {
      const runVcn = (typeof run.vcn === 'number') ? run.vcn : vcnAcc;
      vcnAcc = runVcn + run.lenClusters;
      if (run.lcn < 0) continue;                       // 无效 LCN
      if (run.lcn * clusterSize >= vol.volumeBytes) continue; // 超出卷容量
      const runBytes = run.lenClusters * clusterSize;
      const runRecs = Math.floor(runBytes / REC_SIZE);
      if (runRecs <= 0) continue;
      readRun(run.lcn * clusterSize, runRecs, runVcn);
      // 可选进度回调（只在 run 之间，粒度粗但真实；不传时行为不变）
      if (typeof opts.onProgress === 'function') opts.onProgress({ done: recs.size, phase: 'mft' });
    }
  } else {
    // 退回顺序读（无 runlist 信息）：读到卷尾前连续空洞超阈值即停
    let recNo = 0, blankRun = 0;
    const chunkBytes = CHUNK_RECS * REC_SIZE;
    while (true) {
      if (opts.shouldCancel && opts.shouldCancel()) throw cancelError();
      let n = 0;
      try { n = readSync(vol.fd, buf, 0, chunkBytes, vol.mftOff + recNo * REC_SIZE); }
      catch (e) { if (e.code === 'EINVAL' || e.code === 'EIO') break; throw e; }
      if (n <= 0) break;
      const usable = Math.min(n, chunkBytes);
      let blank = 0;
      for (let i = 0; i + REC_SIZE <= usable; i += REC_SIZE) {
        const parsed = parseRecord(buf.slice(i, i + REC_SIZE));
        if (parsed) { blank = 0; take(parsed); } else blank++;
      }
      blankRun += blank;
      if (blankRun >= 131072) break;
      if (blank < usable / REC_SIZE && blankRun > 65536) blankRun = 0;
      recNo += CHUNK_RECS;
      if (n < chunkBytes) break;
    }
  }
  return { recs: recs, runs: runs, runlistTruncated: runlistTruncated, readStats: readStats };
}

// ---------- 随机记录读（增量路径用） ----------
// 把 $MFT 的逻辑字节偏移映射到 runlist 的物理偏移；支持跨 run、稀疏 run 与
// 多 extent 间的 VCN 跳变（run.vcn 存在时按它定位；否则按顺序累加）。
function buildRunIndex(runs) {
  const index = [];
  let acc = 0;
  for (const r of runs) {
    const start = (typeof r.vcn === 'number') ? r.vcn : acc;
    index.push({ startCluster: start, lenClusters: r.lenClusters, lcn: r.lcn });
    acc = start + r.lenClusters;
  }
  return { index: index, totalClusters: acc };
}

function readMftRange(readSync, fd, runIndex, clusterSize, offset, len) {
  const out = Buffer.alloc(len);
  let done = 0;
  while (done < len) {
    const pos = offset + done;
    const ci = Math.floor(pos / clusterSize);
    const within = pos % clusterSize;
    // 二分查找所在 run（run 数可能上千，逐条线性查找在大量脏记录时会变慢）
    let lo = 0, hi = runIndex.index.length - 1, hit = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const e = runIndex.index[mid];
      if (ci < e.startCluster) hi = mid - 1;
      else if (ci >= e.startCluster + e.lenClusters) lo = mid + 1;
      else { hit = e; break; }
    }
    if (!hit) return null; // 超出 $MFT 数据范围
    const n = Math.min(len - done, clusterSize - within);
    if (hit.lcn >= 0) {
      const phys = hit.lcn * clusterSize + (ci - hit.startCluster) * clusterSize + within;
      let got = 0;
      try { got = readSync(fd, out, done, n, phys); } catch (e) { return null; }
      if (got !== n) return null;
    }
    done += n;
  }
  return out;
}

// 读一个 MFT 记录：返回 parsed 对象 | null（不存在/已释放）| { error }
function readMftRecord(readSync, fd, runIndex, clusterSize, recNo) {
  const buf = readMftRange(readSync, fd, runIndex, clusterSize, recNo * REC_SIZE, REC_SIZE);
  if (!buf) return { error: 'out-of-range-or-read-failed' };
  const parsed = parseRecord(buf);
  if (parsed && parsed.recNo !== recNo) return { error: 'header-record-number-mismatch:' + parsed.recNo };
  return parsed;
}

// 把文件大小累加到它的全部祖先目录（直到根），供配额/目录统计使用。
// 旧实现最多只上溯 8 层：更深的文件不会计入浅层祖先，于是 quota 出现
// “子目录 AppData 5.9GB > 用户总计 5.6GB”这种自相矛盾的数字（2026-12-22 真实验证）。
// 这里保留环保护（parentRef 异常时不会死循环），但不再有任意的深度上限。
function aggregateAncestors(dirBytes, dirFiles, nameCache, recs, startParent, size, maxLevels) {
  const cap = Number.isFinite(Number(maxLevels)) && Number(maxLevels) > 0 ? Number(maxLevels) : 1024;
  const seen = new Set();
  let cur = startParent, levels = 0;
  while (cur !== undefined && cur !== null && levels++ < cap) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const parent = recs.get(cur);
    if (!parent) break;
    const pp = nameCache.get(cur);
    if (pp !== undefined && pp !== null && pp !== '') {
      dirBytes[pp] = (dirBytes[pp] || 0) + size;
      dirFiles[pp] = (dirFiles[pp] || 0) + 1;
    }
    if (parent.parentRef === ROOT_REC) break;
    cur = parent.parentRef;
  }
  return levels;
}

// drive: 'D:' 等；返回 { ok, summary, files, topDirs, topFiles, category, elapsedMs }
// topFiles 路径必须是 <drive>\<相对路径>；已是绝对路径则原样保留。
function topFilePath(drive, relOrName) {
  const s = String(relOrName || '');
  if (/^[A-Za-z]:[\\/]/.test(s)) return s;
  const base = String(drive || '').replace(/[\\/]+$/, '');
  return base ? base + '\\' + s.replace(/^[\\/]+/, '') : s;
}

// ---------- 结果派生（全量与增量共用，唯一实现） ----------
// 输入是记录集合（Map<recNo, parsed>），输出与旧 scan() 的返回形状一致。
// 记录按 recNo 升序遍历：全量与增量必须给出**逐字段相同**的结果，
// 而 Map 的迭代顺序取决于写入顺序（增量只写脏记录），所以必须先排序。
function deriveResult(recs, drive, categoryMap) {
  const order = Array.from(recs.keys()).sort(function (a, b) { return a - b; });
  let bytes = 0, files = 0, dirs = 0, sysBytes = 0, sysFiles = 0;
  for (const rno of order) {
    const r = recs.get(rno);
    if (!r) continue;
    if (r.sysfile) { sysBytes += r.size; sysFiles++; continue; }
    if (r.isDir) dirs++; else { files++; bytes += r.size; }
  }
  // 重建路径：向上链到卷根（记录号 5），用父目录引用（迭代 + 环检测）。
  // v0.21 性能：解析一次就把沿途祖先一并写进 nameCache（旧实现只缓存起点）；
  // 失败也沿链标 null，避免重复回溯。
  const nameCache = new Map();
  function pathOf(rec) {
    const cached = nameCache.get(rec);
    if (cached !== undefined) return cached;
    if (rec === ROOT_REC) { nameCache.set(rec, ''); return ''; }
    const parts = [];
    const chain = [];
    const seen = new Set();
    let cur = rec;
    let basePath = null;
    let ok = true;
    while (cur !== undefined && cur !== null && !seen.has(cur)) {
      if (nameCache.has(cur)) {
        const base = nameCache.get(cur);
        if (base === null) { ok = false; break; }
        basePath = base;
        break;
      }
      seen.add(cur);
      const r = recs.get(cur);
      if (!r || r.name === null) { ok = false; break; }
      parts.push(r.name);
      chain.push(cur);
      cur = r.parentRef;
      if (cur === ROOT_REC) { basePath = ''; break; }
    }
    if (!ok || basePath === null) {
      for (const node of chain) nameCache.set(node, null);
      nameCache.set(rec, null);
      return null;
    }
    // parts 顺序 rec→root，反转为 root→rec；同时把沿途祖先的完整路径写回缓存
    let full = basePath;
    for (let i = parts.length - 1; i >= 0; i--) {
      full = full === '' ? parts[i] : full + '\\' + parts[i];
      nameCache.set(chain[i], full);
    }
    return full;
  }
  // 统计聚合
  const catBytes = {};
  const catCount = {};
  const extBytes = {};
  const dirBytes = {};
  const dirFiles = {};
  const topFiles = [];
  const validDirs = [];
  for (const rno of order) {
    const r = recs.get(rno);
    if (!r || r.sysfile) continue;
    if (r.isDir) {
      const p = pathOf(rno);
      if (p) {
        dirBytes[p] = 0; // 目录聚合：先建 key，文件/子目录在下方累加
        validDirs.push({ recNo: rno, path: p, depth: p.split('\\').length });
      }
    }
  }
  // 文件统计 + 直接父目录累计。
  // v0.21 性能：目录大小改为「逆序聚合」——文件只累加到直接父目录，随后按深度从深到浅
  // 把目录合计加到父目录（O(records)）；旧实现每个文件逐级上溯全部祖先（O(files × depth)）。
  // 语义保持一致：可达的父目录直接累加；父目录不可达/被跳过（如 $ 开头的系统目录）时
  // 仍按旧语义逐级上溯，只计入可达祖先。
  for (const rno of order) {
    const r = recs.get(rno);
    if (!r || r.sysfile || r.isDir) continue;
    const ext = extOf(r.name || '');
    const ek = ext === '' ? '(无扩展名)' : ext;
    extBytes[ek] = (extBytes[ek] || 0) + r.size;
    const cat = categoryMap ? (categoryMap[ext] || '其他') : '其他';
    catBytes[cat] = (catBytes[cat] || 0) + r.size;
    catCount[cat] = (catCount[cat] || 0) + 1;
    if (r.size > 0) {
      // topFiles 必须是完整路径（与 topDirs 一致）；旧实现只写 basename，调用方无法定位文件。
      // TopN 改用最小堆（评审 P2-6，见 lib/topn.js），输出前统一排序一次；仍保留
      // topFilePath(drive, pFile) 调用（test/mft-twophase 的源码契约断言）。
      const pFile = pathOf(rno);
      topn.push(topFiles, { path: pFile ? topFilePath(drive, pFile) : r.name, name: r.name, bytes: r.size }, 100);
    }
    const parent = r.parentRef;
    if (parent === undefined || parent === null) continue;
    const pp = nameCache.get(parent);
    if (pp && pp !== '') {
      dirBytes[pp] = (dirBytes[pp] || 0) + r.size;
      dirFiles[pp] = (dirFiles[pp] || 0) + 1;
      continue;
    }
    // 慢路径（罕见）：父目录不可达或未缓存 → 与旧 aggregateAncestors 同语义逐级上溯
    const seenA = new Set();
    let cur = parent, guard = 0;
    while (cur !== undefined && cur !== null && guard++ < 1024 && !seenA.has(cur)) {
      seenA.add(cur);
      const pr = recs.get(cur);
      if (!pr) break;
      const cp = nameCache.get(cur);
      if (cp) {
        dirBytes[cp] = (dirBytes[cp] || 0) + r.size;
        dirFiles[cp] = (dirFiles[cp] || 0) + 1;
      }
      if (pr.parentRef === ROOT_REC) break;
      cur = pr.parentRef;
    }
  }
  // 逆序聚合：深度从深到浅，把每个有效目录的合计（直接文件 + 后代目录）加到父目录。
  validDirs.sort(function (a, b) { return b.depth - a.depth; });
  const validDirSet = new Set(validDirs.map(function (x) { return x.recNo; }));
  for (const d of validDirs) {
    const totalB = dirBytes[d.path] || 0;
    const totalF = dirFiles[d.path] || 0;
    const rec = recs.get(d.recNo);
    const parent = rec && rec.parentRef;
    if (parent === undefined || parent === null || parent === ROOT_REC) continue;
    if (!recs.has(parent) || !validDirSet.has(parent)) continue;
    const pp = nameCache.get(parent);
    if (!pp || pp === '') continue;
    dirBytes[pp] = (dirBytes[pp] || 0) + totalB;
    dirFiles[pp] = (dirFiles[pp] || 0) + totalF;
  }
  const topDirs = Object.keys(dirBytes).map(function(d) {
    // 用 topFilePath 统一拼接（容忍 drive 是否带尾斜杠；直接 deriveResult 调用也不会出现双反斜杠）
    return { path: topFilePath(drive, d), bytes: dirBytes[d], files: dirFiles[d] || 0, dirs: 0 };
  }).sort((a, b) => b.bytes - a.bytes).slice(0, 100);
  const dirsFull = Object.keys(dirBytes).map(function(d) {
    return { path: topFilePath(drive, d), bytes: dirBytes[d], files: dirFiles[d] || 0 };
  }).sort((a, b) => b.bytes - a.bytes);
  const category = Object.keys(catBytes).map(function(c) {
    return { label: c, bytes: catBytes[c], count: catCount[c] || 0 };
  }).sort((a, b) => b.bytes - a.bytes);
  const extTop = Object.keys(extBytes).map(function(e) {
    return { ext: e, bytes: extBytes[e] };
  }).sort((a, b) => b.bytes - a.bytes).slice(0, 30);
  // TopN 最小堆的最终输出顺序：按字节降序（与旧实现每次插入后 sort 的结果一致）。
  topn.sortDesc(topFiles);
  return {
    ok: true, drive: drive, elapsedMs: 0,
    summary: {
      totalBytes: bytes, totalFiles: files, totalDirs: dirs,
      emptyDirs: 0, sysBytes: sysBytes, sysFiles: sysFiles,
      mftRecords: recs.size, scannedAt: new Date().toISOString()
    },
    category: category, extTop: extTop, topDirs: topDirs, topFiles: topFiles,
    dirsFull: dirsFull
  };
}

// 存入缓存的结果只保留“可重建的派生字段”：elapsedMs/cache 是本次调用的瞬时信息，
// 不能从缓存里回放（否则命中时会显示上次的耗时）。截断告警属于数据完整性事实，
// 必须随结果与 meta 一起保存，命中/增量时继续可见。
const RUNLIST_WARNING = '$MFT 的 DATA 属性可能跨 ATTRIBUTE_LIST 扩展记录（或 runlist 声明不完整）：当前只解析基础记录中的 runlist，结果可能未覆盖全部 $MFT 记录';

function attachRunlistWarning(out, truncated) {
  if (!truncated) return out;
  out.runlistTruncated = true;
  if (!Array.isArray(out.warnings)) out.warnings = [];
  if (out.warnings.indexOf(RUNLIST_WARNING) < 0) out.warnings.push(RUNLIST_WARNING);
  return out;
}

// 读取期问题（记录号与槽位不符 / 短读 / 读错误）如实告警，不静默丢记录。
function attachReadWarnings(out, stats) {
  if (!stats) return out;
  const msgs = [];
  if (stats.recordMismatch > 0) msgs.push('$MFT 记录号与槽位不符：' + stats.recordMismatch + ' 条（已跳过）');
  if (stats.shortReads > 0 || stats.readErrors > 0 || stats.zeroReads > 0) {
    msgs.push('$MFT 读取出现短读/零读/读错误：shortReads=' + stats.shortReads + ', zeroReads=' + (stats.zeroReads || 0) + ', readErrors=' + stats.readErrors);
  }
  if (msgs.length === 0) return out;
  if (!Array.isArray(out.warnings)) out.warnings = [];
  for (const m of msgs) if (out.warnings.indexOf(m) < 0) out.warnings.push(m);
  out.mftReadIssues = {
    recordMismatch: stats.recordMismatch, shortReads: stats.shortReads,
    readErrors: stats.readErrors, zeroReads: stats.zeroReads || 0,
  };
  return out;
}

function snapshotResult(out) {
  const r = {
    ok: out.ok, drive: out.drive,
    summary: out.summary, category: out.category, extTop: out.extTop,
    topDirs: out.topDirs, topFiles: out.topFiles, dirsFull: out.dirsFull,
  };
  if (out.runlistTruncated) r.runlistTruncated = true;
  if (Array.isArray(out.warnings) && out.warnings.length) r.warnings = out.warnings.slice();
  if (out.mftReadIssues) r.mftReadIssues = out.mftReadIssues;
  return r;
}

function makeMeta(driveKey, vol, journal, rulesFp, recordCount, runlistTruncated) {
  return {
    drive: driveKey,
    volumeSerial: String(vol.volumeSerial),
    journalId: String(journal.journalId),
    nextUsn: String(journal.nextUsn),
    firstUsnAtSave: String(journal.firstUsn),
    bps: vol.bps, spc: vol.spc, clusterSize: vol.clusterSize,
    volumeBytes: vol.volumeBytes, mftOff: vol.mftOff,
    recordCount: recordCount,
    runlistTruncated: !!runlistTruncated,
    rulesFingerprint: rulesFp,
    tool: { name: 'disk-clean', version: require('./version.js').VERSION },
    updatedAt: new Date().toISOString(),
  };
}

// scan(drive, opts)
// opts：
//   categoryMap   扩展名→类别（默认 lib/rules.js 的 EXT_CAT）
//   shouldCancel  每块/每条记录前检查取消
//   onProgress    ({done, phase})
//   cache         默认 true；false 完全不读写缓存
//   refresh       默认 false；true 跳过缓存并重建快照（相当于 --refresh）
//   cacheFile     覆盖缓存路径（默认 ~/.disk-clean/cache/mft-<D>.cache）
//   openVolume    注入打开卷（测试用）
//   readSync      注入读取函数（测试用，默认 fs.readSync）
//   usn           注入 USN provider {queryJournal, readChanges}（测试用）
//   psRunner / fsutilRunner  注入 PowerShell / fsutil 执行器（透传给 lib/usn.js）
function scan(drive, opts) {
  opts = opts || {};
  if (!opts.categoryMap) {
    // 从 rules.js 直接取 EXT_CAT —— 它才是真正的定义处。
    // 旧实现取 require('./engine.js').EXT_CAT，而 engine.js 只是 engine-core.js 的薄壳，
    // 于是 engine-core → mftscan → engine → engine-core 形成了循环依赖
    // （v0.7.3 引入 MFT 两阶段预扫时才暴露出来，棱镜 depGraph 报 1 个环）。
    // 依赖方向应当是单向的：mftscan → rules（纯数据模块，不依赖任何人）。
    try { opts.categoryMap = require('./rules.js').EXT_CAT; } catch (e) { /* 规则不可用则不分类 */ }
  }
  const t0 = Date.now();
  const readSync = typeof opts.readSync === 'function' ? opts.readSync : fs.readSync;
  const openFn = typeof opts.openVolume === 'function' ? opts.openVolume : openVolume;
  const usn = opts.usn || require('./usn.js');
  const cacheLib = require('./mftcache.js');
  const driveKey = driveKeyOf(drive) || String(drive);
  // 统一盘符形态为 'C:'（P1-1）：调用方可能传 'C:\'（引擎经 drives.normalizeRoot 的扫描根），
  // 而 meta/geometry 一直用 driveKey('C:') → crossCheckHit 字符串比较必然不等、命中永远失败，
  // topDirs 还会拼出 'C:\\Users'。从入口收敛后 openVolume/usn/deriveResult/meta 全链路一致。
  drive = driveKey;
  const cacheFile = opts.cacheFile !== undefined ? opts.cacheFile : require('./audit.js').mftCacheFile(driveKey);
  const cacheEnabled = opts.cache !== false && !!cacheFile;
  const refresh = opts.refresh === true;
  const usnOpts = {
    psRunner: opts.psRunner, fsutilRunner: opts.fsutilRunner, shouldCancel: opts.shouldCancel,
    maxBytes: opts.maxCacheChangeBytes, maxRecords: opts.maxCacheRecords, maxDirty: opts.maxCacheDirty,
  };
  const rulesFp = cacheLib.rulesFingerprint(opts.categoryMap);

  let vol;
  try { vol = openFn(drive); }
  catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  // v0.21：NTFS 记录固定 1KB；簇 < 1024 字节时一条记录跨簇、run 边界可能切断记录，
  // 现有按 run 读取的骨架无法安全解析 → 显式拒绝，不猜、不静默给错结果。
  if (!vol || !(Number(vol.clusterSize) >= REC_SIZE)) {
    try { if (vol && vol.fd !== undefined) fs.closeSync(vol.fd); } catch (e) { /* ignore */ }
    return { ok: false, error: '不支持的 NTFS 簇大小（' + (vol && vol.clusterSize) + ' 字节 < 1024）：$MFT 记录为 1KB，跨簇无法安全解析' };
  }

  const geometry = {
    drive: driveKey, bps: vol.bps, spc: vol.spc, clusterSize: vol.clusterSize,
    volumeBytes: vol.volumeBytes, mftOff: vol.mftOff,
  };
  let fallbackReason = null;

  try {
    // ---------- 1) 尝试命中 / 增量 ----------
    if (cacheEnabled && !refresh) {
      const cached = cacheLib.loadSnapshot(cacheFile);
      if (cached.ok) {
        const q = usn.queryJournal(drive, usnOpts);
        const plan = cacheLib.planUpdate({ meta: cached.meta, journal: q, geometry: geometry, volumeSerial: String(vol.volumeSerial), rulesFingerprint: rulesFp });
        if (plan.mode === 'hit') {
          const res = cacheLib.inflateResult(cached);
          if (res.ok) {
            // 命中前与 meta 交叉校验（评审 P2-2）：结果盘符/记录数/分类合计必须与 meta 一致。
            // 不一致视为可疑快照，回退全量重建。
            const mismatch = cacheLib.crossCheckHit(cached.meta, res.result);
            if (!mismatch) {
              const out = res.result;
              attachRunlistWarning(out, !!cached.meta.runlistTruncated || out.runlistTruncated === true);
              // 命中不写盘：saved 如实为 false（旧实现写 saved:true 却并未写回快照）。
              out.cache = { mode: 'hit', reason: 'no-changes', dirtyRecords: 0, checkpointUsn: cached.meta.nextUsn, snapshotAt: cached.meta.updatedAt, saved: false };
              out.elapsedMs = Date.now() - t0;
              return out;
            }
            fallbackReason = 'hit-meta:' + mismatch;
          } else {
            fallbackReason = 'result:' + res.error;
          }
        } else if (plan.mode === 'incremental') {
          try {
            const inc = tryIncremental({
              drive: drive, driveKey: driveKey, vol: vol, cached: cached, plan: plan, opts: opts,
              readSync: readSync, usn: usn, usnOpts: usnOpts, cacheLib: cacheLib,
              cacheFile: cacheFile, rulesFp: rulesFp,
            });
            if (inc.ok) { inc.result.elapsedMs = Date.now() - t0; return inc.result; }
            fallbackReason = inc.reason;
          } catch (e) {
            if (e && e.code === 'CANCELLED') throw e;
            fallbackReason = 'incremental:' + (e && e.message ? e.message : String(e));
          }
        } else {
          fallbackReason = plan.reason;
        }
      } else {
        fallbackReason = cached.error === '无缓存' ? null : cached.error;
      }
    } else if (refresh) {
      fallbackReason = 'refresh';
    } else {
      fallbackReason = 'cache-disabled';
    }

    // ---------- 2) 全量读取 ----------
    // 快照的 checkpoint 在读取 $MFT **之前**查询：读取期间发生的变更下次会被重放
    // （重放是幂等的——只是把脏记录号对应的 MFT 记录再读一次），不会漏。
    let preJournal = null;
    if (cacheEnabled) {
      const q = usn.queryJournal(drive, usnOpts);
      if (q && q.ok) preJournal = q;
    }
    const read = readAllRecords(vol, opts, readSync);
    const out = deriveResult(read.recs, drive, opts.categoryMap);
    attachRunlistWarning(out, read.runlistTruncated);
    attachReadWarnings(out, read.readStats);

    // ---------- 3) 保存快照（失败不中断扫描，也不谎报已缓存） ----------
    const cacheInfo = { mode: 'full', reason: fallbackReason || 'no-snapshot', saved: false };
    if (cacheEnabled) {
      if (preJournal) {
        try {
          const meta = makeMeta(driveKey, vol, preJournal, rulesFp, read.recs.size, read.runlistTruncated);
          const buf = cacheLib.encodeSnapshot(meta, snapshotResult(out), read.recs, {});
          const w = cacheLib.saveSnapshot(cacheFile, buf);
          cacheInfo.saved = !!w.ok;
          cacheInfo.checkpointUsn = meta.nextUsn;
          cacheInfo.snapshotAt = meta.updatedAt;
          if (!w.ok) cacheInfo.saveError = w.error;
        } catch (e) {
          cacheInfo.saveError = e && e.message ? e.message : String(e);
        }
      } else {
        cacheInfo.reason = (cacheInfo.reason || '') + ';usn-unavailable';
      }
    }
    out.cache = cacheInfo;
    out.elapsedMs = Date.now() - t0;
    return out;
  } finally {
    try { fs.closeSync(vol.fd); } catch (e) { /* ignore */ }
  }
}

// 增量路径：重放 USN 变更 → 重读脏记录 → 用同一个 deriveResult 重算 → 原子写回快照。
// 任何一步不满足都返回 {ok:false, reason}，由 scan 回退全量（绝不使用不确定的结果）。
function tryIncremental(env) {
  const { drive, vol, cached, plan, opts, readSync, usn, usnOpts, cacheLib, cacheFile, rulesFp, driveKey } = env;
  const ch = usn.readChanges(drive, plan.startUsn, plan.endUsn, cached.meta.journalId, usnOpts);
  if (!ch || !ch.ok) {
    if (ch && ch.code === 'CANCELLED') throw cancelError();
    return { ok: false, reason: 'usn-read:' + ((ch && ch.error) || 'failed') };
  }
  const recs = cacheLib.inflateRecords(cached);
  if (!recs.ok) return { ok: false, reason: 'records:' + recs.error };
  let rec0;
  try {
    rec0 = Buffer.alloc(REC_SIZE);
    if (readSync(vol.fd, rec0, 0, REC_SIZE, vol.mftOff) !== REC_SIZE) return { ok: false, reason: 'mft-record0-unreadable' };
  } catch (e) {
    return { ok: false, reason: 'mft-record0-error:' + (e && e.message) };
  }
  const resolved = resolveMftRuns(rec0, readSync, vol);
  if (!resolved.runs.length) return { ok: false, reason: 'mft-runlist-missing' };
  const runIndex = buildRunIndex(resolved.runs);
  const applied = cacheLib.applyDirty(recs.map, ch.dirty, function (rno) {
    return readMftRecord(readSync, vol.fd, runIndex, vol.clusterSize, rno);
  }, { shouldCancel: opts.shouldCancel });
  if (!applied.ok) return { ok: false, reason: applied.reason };

  const out = deriveResult(recs.map, drive, opts.categoryMap);
  const wasTruncated = !!(cached.meta && cached.meta.runlistTruncated) || resolved.truncated;
  attachRunlistWarning(out, wasTruncated);
  const journal = { journalId: cached.meta.journalId, nextUsn: plan.endUsn, firstUsn: cached.meta.firstUsnAtSave };
  const meta = makeMeta(driveKey, vol, journal, rulesFp, recs.map.size, wasTruncated);
  const save = cacheLib.saveSnapshot(cacheFile, cacheLib.encodeSnapshot(meta, snapshotResult(out), recs.map, {}));
  out.cache = {
    mode: 'incremental', reason: plan.reason, dirtyRecords: ch.dirty.size,
    checkpointUsn: plan.endUsn, snapshotAt: meta.updatedAt, saved: !!save.ok,
  };
  if (!save.ok) out.cache.saveError = save.error;
  return { ok: true, result: out };
}

module.exports = {
  scan, openVolume, parseRecord, parseRuns, parseRunsInfo, readChunksWithCancel, topFilePath, aggregateAncestors,
  deriveResult, readAllRecords, buildRunIndex, readMftRange, readMftRecord,
  applyFixup, decodeRunlistBytes, resolveMftRuns, readAttributeListEntries, mergeAttributeListData,
};
