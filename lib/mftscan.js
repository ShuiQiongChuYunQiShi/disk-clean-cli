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

// ---------- MFT 记录解析 ----------
// 返回 { recNo, flags, inUse, isDir, fileName, parentRef, size, resident } 或 null
function parseRecord(rec) {
  if (rec.toString('ascii', 0, 4) !== 'FILE') return null;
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
    const nonResident = rec.readUInt8(off + 8);
    if (type === ATTR_FILE_NAME && !nonResident) {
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
        // 占用口径：allocated 合理（≤ real×2+4MB）时用占用，否则回退 real（稀疏/异常时 real 更可靠）
        const alloc = Number(rec.readBigUInt64LE(off + 40));
        const real = Number(rec.readBigUInt64LE(off + 48));
        out.size = (alloc > 0 && alloc <= real * 2 + 4 * 1024 * 1024) ? alloc : real;
        out.haveSize = true;
      } else {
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
// 返回 { runs:[{lcn,lenClusters}], attributeList, vcnMismatch }（评审 P2-2）：
//   · attributeList：记录里存在 ATTRIBUTE_LIST(0x20)。高度碎片化的 $MFT 会把 DATA 的
//     后续 extent（runlist 分段）放进扩展 MFT 记录，基础记录只带第一段 runlist；
//     当前只解析基础记录，必须把它当作“可能不完整”向上层显式告警，而不是静默返回偏小结果。
//   · vcnMismatch：DATA 属性的起始 VCN 非 0，或声明的 lastVCN 与解析出的簇数不一致，
//     同样说明 runlist 不完整。
function parseRunsInfo(rec) {
  let off = rec.readUInt16LE(20);
  let guard = 0;
  let attributeList = false;
  let vcnMismatch = false;
  let foundRuns = null;
  while (off + 8 <= REC_SIZE && guard++ < MAX_NAME_ATTRS) {
    const type = rec.readUInt32LE(off);
    if (type === 0xFFFFFFFF) break;
    const len = rec.readUInt32LE(off + 4);
    if (len < 8 || off + len > REC_SIZE) break;
    const nonResident = rec.readUInt8(off + 8);
    if (type === ATTR_ATTRIBUTE_LIST) attributeList = true;
    if (type === ATTR_DATA && nonResident && foundRuns === null) {
      const startVcnLow = rec.readUInt32LE(off + 16);
      const lastVcnLow = rec.readUInt32LE(off + 24);
      const runOff = rec.readUInt32LE(off + 32);
      const runs = [];
      let rp = off + runOff, prevLcn = 0, k = 0, totalClusters = 0;
      while (rp + 1 < REC_SIZE && k++ < 4096) {
        const h = rec.readUInt8(rp);
        if (h === 0) break;
        const lenBytes = h & 0x0F, offBytes = (h >> 4) & 0x0F;
        if (lenBytes === 0 || offBytes > 8 || rp + 1 + lenBytes + offBytes > REC_SIZE) break;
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
        totalClusters += rlen;
        rp += 1 + lenBytes + offBytes;
      }
      if (startVcnLow !== 0) vcnMismatch = true;
      if (lastVcnLow !== 0 && totalClusters > 0 && (lastVcnLow + 1) !== totalClusters) vcnMismatch = true;
      foundRuns = runs;
    }
    off += len;
  }
  return { runs: foundRuns || [], attributeList: attributeList, vcnMismatch: vcnMismatch };
}

function parseRuns(rec) {
  return parseRunsInfo(rec).runs;
}

// ---------- 读取 ----------
// 可注入的读取循环：每读一块前检查取消。readFn(offset, len) 返回实际字节数，
// onChunk(n, want) 处理这一块。抽出来是为了能用假 readFn 测试取消语义
// （真实卷需要管理员权限，CI 上只能跳过）。
function readChunksWithCancel(opts, totalRecs, readFn, onChunk) {
  let i = 0;
  while (i < totalRecs) {
    // 同步读取期间也要响应取消：否则 SIGTERM 之后进程仍会跑完整盘。
    if (opts && opts.shouldCancel && opts.shouldCancel()) throw cancelError();
    const nRecs = Math.min(CHUNK_RECS, totalRecs - i);
    const want = nRecs * REC_SIZE;
    const n = readFn(i * REC_SIZE, want);
    if (n <= 0) break;
    onChunk(n, want);
    i += nRecs;
    if (n < want) break;
  }
}

// 全量读取 $MFT（唯一事实源）。返回 { recs: Map<recNo, parsed>, runs, runlistTruncated }。
function readAllRecords(vol, opts, readSync) {
  const buf = Buffer.alloc(CHUNK_RECS * REC_SIZE);
  const clusterSize = vol.bps * vol.spc;
  let runs = [];
  let runlistTruncated = false;
  try {
    const rec0 = Buffer.alloc(REC_SIZE);
    readSync(vol.fd, rec0, 0, REC_SIZE, vol.mftOff);
    const info = parseRunsInfo(rec0);
    runs = info.runs;
    // ATTRIBUTE_LIST / VCN 不一致都代表基础记录的 runlist 可能只是 $MFT 的一部分。
    runlistTruncated = !!(info.attributeList || info.vcnMismatch);
  } catch (e) { /* 无 runlist 时退回顺序读 */ }
  const recs = new Map();
  function take(parsed) {
    if (!parsed) return;
    // 卷容量兜底：size 不可能超过卷大小（稀疏文件逻辑大小不计入磁盘占用）
    if (parsed.size > vol.volumeBytes) parsed.size = 0;
    recs.set(parsed.recNo, parsed);
  }
  function readRun(physBase, runRecs) {
    // 循环骨架抽成 readChunksWithCancel：取消语义可以用假 readFn 测试，
    // 不需要管理员权限，也不依赖真实卷。
    readChunksWithCancel(opts, runRecs, function (offset, want) {
      try { return readSync(vol.fd, buf, 0, want, physBase + offset); }
      catch (e) { if (e.code === 'EINVAL' || e.code === 'EIO') return 0; throw e; }
    }, function (n, want) {
      const usable = Math.min(n, want);
      for (let j = 0; j + REC_SIZE <= usable; j += REC_SIZE) take(parseRecord(buf.slice(j, j + REC_SIZE)));
    });
  }
  if (runs.length > 0) {
    for (const run of runs) {
      if (run.lcn < 0) continue;                       // 无效 LCN
      if (run.lcn * clusterSize >= vol.volumeBytes) continue; // 超出卷容量
      const runBytes = run.lenClusters * clusterSize;
      const runRecs = Math.floor(runBytes / REC_SIZE);
      if (runRecs <= 0) continue;
      readRun(run.lcn * clusterSize, runRecs);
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
  return { recs: recs, runs: runs, runlistTruncated: runlistTruncated };
}

// ---------- 随机记录读（增量路径用） ----------
// 把 $MFT 的逻辑字节偏移映射到 runlist 的物理偏移；支持跨 run 与稀疏 run。
function buildRunIndex(runs) {
  const index = [];
  let acc = 0;
  for (const r of runs) {
    index.push({ startCluster: acc, lenClusters: r.lenClusters, lcn: r.lcn });
    acc += r.lenClusters;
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
  // 重建路径：向上链到卷根（记录号 5），用父目录引用（迭代 + 环检测）
  const nameCache = new Map();
  function pathOf(rec) {
    const cached = nameCache.get(rec);
    if (cached !== undefined) return cached;
    if (rec === ROOT_REC) { nameCache.set(rec, ''); return ''; }
    const parts = [];
    const seen = new Set();
    let cur = rec;
    let ok = true;
    while (cur !== undefined && cur !== null && !seen.has(cur)) {
      if (nameCache.has(cur)) {
        const base = nameCache.get(cur);
        if (base === null) { ok = false; break; }
        if (base !== '') parts.push(base);
        break;
      }
      seen.add(cur);
      const r = recs.get(cur);
      if (!r || r.name === null) { ok = false; break; }
      parts.push(r.name);
      cur = r.parentRef;
      if (cur === ROOT_REC) break;
    }
    if (!ok || cur === undefined || cur === null || (cur !== ROOT_REC && seen.has(cur))) {
      nameCache.set(rec, null);
      return null;
    }
    // parts 顺序 rec→root，反转为 root→rec
    let full = '';
    for (let i = parts.length - 1; i >= 0; i--) {
      full = full === '' ? parts[i] : full + '\\' + parts[i];
    }
    nameCache.set(rec, full);
    return full;
  }
  // 统计聚合
  const catBytes = {};
  const catCount = {};
  const extBytes = {};
  const dirBytes = {};
  const dirFiles = {};
  const topFiles = [];
  for (const rno of order) {
    const r = recs.get(rno);
    if (!r || r.sysfile) continue;
    const p = pathOf(rno);
    if (r.isDir) {
      if (p) dirBytes[p] = 0; // 目录聚合：先建 key，文件累加时向上加
    }
  }
  // 文件累加（向父目录链聚合到顶层）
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
    // 父链聚合（全部祖先；含环保护）
    aggregateAncestors(dirBytes, dirFiles, nameCache, recs, r.parentRef, r.size);
  }
  const topDirs = Object.keys(dirBytes).map(function(d) {
    return { path: drive + '\\' + d, bytes: dirBytes[d], files: dirFiles[d] || 0, dirs: 0 };
  }).sort((a, b) => b.bytes - a.bytes).slice(0, 100);
  const dirsFull = Object.keys(dirBytes).map(function(d) {
    return { path: drive + '\\' + d, bytes: dirBytes[d], files: dirFiles[d] || 0 };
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

function snapshotResult(out) {
  const r = {
    ok: out.ok, drive: out.drive,
    summary: out.summary, category: out.category, extTop: out.extTop,
    topDirs: out.topDirs, topFiles: out.topFiles, dirsFull: out.dirsFull,
  };
  if (out.runlistTruncated) r.runlistTruncated = true;
  if (Array.isArray(out.warnings) && out.warnings.length) r.warnings = out.warnings.slice();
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
  const runs = parseRuns(rec0);
  if (!runs.length) return { ok: false, reason: 'mft-runlist-missing' };
  const runIndex = buildRunIndex(runs);
  const applied = cacheLib.applyDirty(recs.map, ch.dirty, function (rno) {
    return readMftRecord(readSync, vol.fd, runIndex, vol.clusterSize, rno);
  }, { shouldCancel: opts.shouldCancel });
  if (!applied.ok) return { ok: false, reason: applied.reason };

  const out = deriveResult(recs.map, drive, opts.categoryMap);
  const wasTruncated = !!(cached.meta && cached.meta.runlistTruncated);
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
};
