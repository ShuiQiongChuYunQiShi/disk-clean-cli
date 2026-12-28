// test/mft-cache.js — MFT 增量缓存（版本 L）
//
// 为什么需要合成 NTFS 镜像：真实 $MFT 读取需要管理员权限和整盘，CI 上不可重复。
// 这里在临时目录里造一个最小 NTFS 卷镜像（引导扇区 + $MFT runlist + 若干 MFT 记录），
// 通过注入 openVolume/readSync/usn 让 mftscan.scan 走**真实**的缓存编排路径：
//   全量读取 → 写快照 → 命中 → USN 重放 → 脏记录重读 → 用同一个 deriveResult 重算。
// 断言的核心是“增量结果必须与全量结果逐字段相等”，以及任何不确定因素都回退全量。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const mft = require('../lib/mftscan.js');
const mftcache = require('../lib/mftcache.js');
const usnLib = require('../lib/usn.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
let n = 0;

// ---------------- 合成 NTFS 镜像 ----------------
const BPS = 512, SPC = 8, CLUSTER = BPS * SPC, MFT_LCN = 4, MAX_RECS = 32;
const RUN_CLUSTERS = Math.ceil(MAX_RECS * 1024 / CLUSTER);
const MFT_OFF = MFT_LCN * CLUSTER;

function align8(n) { return (n + 7) & ~7; }

// 构造一条 MFT 记录：FILE 头 + 可选 FILE_NAME + 可选 DATA + 结束标记。
function mkRecord(o) {
  const rec = Buffer.alloc(1024, 0);
  rec.write('FILE', 0, 'ascii');
  rec.writeUInt16LE(0x38, 20); // firstAttr
  const inUse = o.inUse !== false;
  rec.writeUInt16LE(inUse ? (o.isDir ? 3 : 1) : 0, 22);
  rec.writeUInt32LE(o.recNo !== undefined ? o.recNo : 0, 44);
  let off = 0x38;
  if (o.name) {
    const nameBuf = Buffer.from(o.name, 'utf16le');
    const vLen = 66 + nameBuf.length;
    const aLen = align8(24 + vLen);
    rec.writeUInt32LE(0x30, off);
    rec.writeUInt32LE(aLen, off + 4);
    rec.writeUInt8(0, off + 8);         // resident
    rec.writeUInt16LE(24, off + 10);    // name offset
    rec.writeUInt32LE(vLen, off + 16);  // value length
    rec.writeUInt16LE(24, off + 20);    // value offset
    const vp = off + 24;
    rec.writeUInt32LE(o.parent === undefined ? 5 : o.parent, vp); // 父目录记录号（低 32 位）
    rec.writeUInt8(nameBuf.length / 2, vp + 64);
    rec.writeUInt8(3, vp + 65); // Win32&DOS
    nameBuf.copy(rec, vp + 66);
    off += aLen;
  }
  if (o.run) {
    // 非驻留 DATA：runlist 编码 lcn/clusters（单字节偏移/长度足够本测试）
    const aLen = 72;
    rec.writeUInt32LE(0x80, off);
    rec.writeUInt32LE(aLen, off + 4);
    rec.writeUInt8(1, off + 8);           // non-resident
    rec.writeUInt32LE(64, off + 32);      // runlist offset
    rec.writeBigUInt64LE(BigInt(o.run.clusters * CLUSTER), off + 40); // allocated
    rec.writeBigUInt64LE(BigInt(o.run.clusters * CLUSTER), off + 48); // real
    let rp = off + 64;
    rec.writeUInt8(0x11, rp++);           // lenBytes=1, offBytes=1
    rec.writeUInt8(o.run.clusters, rp++);
    rec.writeUInt8(o.run.lcn, rp++);
    rec.writeUInt8(0, rp++);              // 结束
    off += aLen;
  } else if (o.size !== undefined && o.size !== null) {
    const aLen = 72;
    rec.writeUInt32LE(0x80, off);
    rec.writeUInt32LE(aLen, off + 4);
    rec.writeUInt8(1, off + 8);
    rec.writeUInt32LE(64, off + 32);
    rec.writeBigUInt64LE(BigInt(o.size), off + 40);
    rec.writeBigUInt64LE(BigInt(o.size), off + 48);
    rec.writeUInt8(0x01, off + 64); // 一个稀疏 run：长度 1，无 LCN 偏移
    rec.writeUInt8(1, off + 65);
    rec.writeUInt8(0, off + 66);
    off += aLen;
  }
  if (o.attrList) {
    // ATTRIBUTE_LIST(0x20)：高度碎片化的 $MFT 用它把 DATA 的后续 extent 放到扩展记录。
    // 本测试只验证检测与告警，因此写一个最小的合法属性头（解析器只标记存在）。
    const aLen = 32;
    rec.writeUInt32LE(0x20, off);
    rec.writeUInt32LE(aLen, off + 4);
    rec.writeUInt8(0, off + 8);
    off += aLen;
  }
  rec.writeUInt32LE(0xFFFFFFFF, off);
  return rec;
}

function makeImage(dir, records, opts) {
  const o = opts || {};
  const totalClusters = MFT_LCN + RUN_CLUSTERS + 2;
  const buf = Buffer.alloc(totalClusters * CLUSTER, 0);
  buf.write('NTFS', 3, 'ascii');
  buf.writeUInt16LE(BPS, 11);
  buf.writeUInt8(SPC, 13);
  buf.writeBigUInt64LE(BigInt(totalClusters * CLUSTER / BPS), 40);
  buf.writeBigUInt64LE(BigInt(MFT_LCN), 48);
  buf.writeBigUInt64LE(o.serial !== undefined ? BigInt(o.serial) : 0x12345678n, 72);
  mkRecord({ recNo: 0, run: { lcn: MFT_LCN, clusters: RUN_CLUSTERS }, attrList: !!o.attrList }).copy(buf, MFT_OFF);
  for (const r of records) mkRecord(r).copy(buf, MFT_OFF + r.recNo * 1024);
  const file = path.join(dir, o.name || 'vol.img');
  fs.writeFileSync(file, buf);
  return { file: file, cache: path.join(dir, (o.name || 'vol') + '.cache') };
}

function writeRecord(img, r) {
  const fd = fs.openSync(img.file, 'r+');
  try { fs.writeSync(fd, mkRecord(r), 0, 1024, MFT_OFF + r.recNo * 1024); }
  finally { fs.closeSync(fd); }
}
function clearRecord(img, recNo) {
  const fd = fs.openSync(img.file, 'r+');
  try { fs.writeSync(fd, Buffer.alloc(1024), 0, 1024, MFT_OFF + recNo * 1024); }
  finally { fs.closeSync(fd); }
}

// 与 mft.openVolume 同布局，但读的是普通镜像文件（测试无需管理员）。
function openImage(file) {
  const fd = fs.openSync(file, 'r');
  const boot = Buffer.alloc(512);
  fs.readSync(fd, boot, 0, 512, 0);
  const bps = boot.readUInt16LE(11), spc = boot.readUInt8(13);
  const mftLcn = Number(boot.readBigUInt64LE(48));
  const totalSectors = Number(boot.readBigUInt64LE(40));
  return {
    fd: fd, bps: bps, spc: spc, clusterSize: bps * spc, mftOff: mftLcn * bps * spc,
    volumeBytes: totalSectors * bps, volumeSerial: boot.readBigUInt64LE(72).toString(16),
  };
}

// ---------------- 假 USN 日志 ----------------
function makeUsn() {
  const st = {
    journalId: 4242n, firstUsn: 0n, nextUsn: 100n, lowestValidUsn: 0n,
    maxUsn: 1n << 62n, changes: [], reads: 0,
  };
  return {
    st: st,
    queryJournal() {
      return {
        ok: true, journalId: st.journalId.toString(16),
        firstUsn: st.firstUsn.toString(), nextUsn: st.nextUsn.toString(),
        lowestValidUsn: st.lowestValidUsn.toString(), maxUsn: st.maxUsn.toString(),
        maximumSize: '0', allocationDelta: '0', source: 'fake',
      };
    },
    readChanges(drive, start, end) {
      st.reads++;
      const s = BigInt(start), e = BigInt(end);
      if (s < st.firstUsn || s < st.lowestValidUsn) return { ok: false, code: 'JOURNAL_TRUNCATED', error: 'truncated' };
      const dirty = new Set();
      for (const c of st.changes) if (BigInt(c.usn) >= s && BigInt(c.usn) < e) dirty.add(c.recNo);
      return { ok: true, dirty: dirty, records: [], bytes: 0 };
    },
    change(recNo, usn) { st.changes.push({ recNo: recNo, usn: usn === undefined ? st.nextUsn : usn }); },
    advance(k) { st.nextUsn += BigInt(k || 1); },
  };
}

function scanImg(img, usn, extra) {
  return mft.scan('D:', Object.assign({
    openVolume: function () { return openImage(img.file); },
    usn: usn,
    cacheFile: img.cache,
  }, extra || {}));
}

// 比较“可重建结果”：去掉本次调用瞬时字段与时间戳。
function comparable(r) {
  const c = JSON.parse(JSON.stringify(r));
  delete c.elapsedMs;
  delete c.cache;
  if (c.summary) delete c.summary.scannedAt;
  return c;
}
function sameResult(a, b, label) {
  assert(JSON.stringify(comparable(a)) === JSON.stringify(comparable(b)),
    label + '：增量结果必须与全量结果逐字段相等\n  增量=' + JSON.stringify(comparable(a)).slice(0, 400) +
    '\n  全量=' + JSON.stringify(comparable(b)).slice(0, 400));
}

// 基础记录集（避开记录号 5 = NTFS 根）
function baseRecords() {
  return [
    { recNo: 1, isDir: true, name: 'Users', parent: 5 },
    { recNo: 2, isDir: true, name: 'Alice', parent: 1 },
    { recNo: 3, name: 'a.txt', parent: 2, size: 1000 },
    { recNo: 4, name: 'b.log', parent: 2, size: 2000 },
    { recNo: 6, isDir: true, name: 'Games', parent: 5 },
    { recNo: 7, name: 'g.dat', parent: 6, size: 5000 },
    { recNo: 8, name: '$Secure', parent: 9, size: 4096 },
    { recNo: 10, isDir: true, name: 'deep', parent: 6 },
    { recNo: 11, name: 'd.bin', parent: 10, size: 700 },
  ];
}
const CAT = { txt: '文档', log: '日志', dat: '数据', bin: '其他' };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mftcache-'));
try {
  // ================= 1. 快照编解码（纯函数） =================
  {
    const meta = {
      drive: 'D:', volumeSerial: 'abcdef', journalId: '10f', nextUsn: '12345678901234',
      firstUsnAtSave: '0', bps: 512, spc: 8, clusterSize: 4096, volumeBytes: 1e12,
      mftOff: 4096, recordCount: 3, rulesFingerprint: 'abc', updatedAt: '2026-12-22T00:00:00Z',
    };
    const map = new Map([
      [1, { recNo: 1, isDir: true, sysfile: false, name: '目录', parentRef: 5, size: 0, haveSize: true }],
      [2, { recNo: 2, isDir: false, sysfile: false, name: 'a.txt', parentRef: 1, size: 123456789, haveSize: true }],
      [3, { recNo: 3, isDir: false, sysfile: true, name: '$X', parentRef: null, size: 7, haveSize: true }],
    ]);
    const buf = mftcache.encodeSnapshot(meta, { ok: true, summary: { x: 1 } }, map, {});
    const dec = mftcache.decodeSnapshot(buf);
    assert(dec.ok, '快照解码应成功：' + dec.error);
    assert(dec.meta.drive === 'D:' && dec.meta.recordCount === 3, 'meta 往返');
    const res = mftcache.inflateResult(dec);
    assert(res.ok && res.result.summary.x === 1, '结果区往返');
    const recs = mftcache.inflateRecords(dec);
    assert(recs.ok && recs.map.size === 3, '记录区往返：' + recs.error);
    assert(recs.map.get(2).size === 123456789 && recs.map.get(2).name === 'a.txt', '记录字段往返');
    assert(recs.map.get(1).isDir === true && recs.map.get(3).sysfile === true && recs.map.get(1).parentRef === 5, '标志位往返');
    assert(recs.map.get(3).parentRef === null, 'null parentRef 往返');
    // 孤立代理项（NTFS 合法、UTF-8 不合法）：UTF-16LE 存储必须原样保留
    const lone = new Map([[9, { recNo: 9, isDir: false, sysfile: false, name: 'x\uD800y', parentRef: 5, size: 1, haveSize: true }]]);
    const meta9 = Object.assign({}, meta, { recordCount: 1 });
    const dec9 = mftcache.decodeSnapshot(mftcache.encodeSnapshot(meta9, {}, lone, {}));
    const r9 = mftcache.inflateRecords(dec9);
    assert(r9.ok && r9.map.get(9).name === 'x\uD800y', '孤立代理项必须无损往返（UTF-8 会替换成 U+FFFD）');
    // 损坏：翻转一个字节 → 校验和失败
    const bad = Buffer.from(buf); bad[20] ^= 0xFF;
    assert(!mftcache.decodeSnapshot(bad).ok, '翻转字节必须被校验和拒绝');
    const trunc = buf.subarray(0, buf.length - 10);
    assert(!mftcache.decodeSnapshot(trunc).ok, '截断文件必须被拒绝');
    const badCount = Object.assign({}, meta, { recordCount: 4 });
    const decBad = mftcache.decodeSnapshot(mftcache.encodeSnapshot(badCount, {}, map, {}));
    assert(decBad.ok && !mftcache.inflateRecords(decBad).ok, '记录数与头部不一致必须被拒绝');
    // P2-2：记录区解压上限按 meta.recordCount 估算；旧实现固定 4GB 可被压缩炸弹撑爆内存
    {
      const bomb = zlib.deflateSync(Buffer.alloc(10000, 0x41), { level: 1 });
      const snapBomb = { meta: Object.assign({}, meta, { recordCount: 1 }), recordsBuf: bomb };
      const rb = mftcache.inflateRecords(snapBomb);
      assert(!rb.ok && /记录区解压失败/.test(rb.error || ''), '记录区解压必须按 recordCount 限长：' + JSON.stringify(rb));
      // 边界：单条最长名字（2048 字节）恰好等于上限 4 + 19 + 2048，不应误杀
      const maxName = 'a'.repeat(1024); // UTF-16LE = 2048 字节 = MAX_NAME_BYTES
      const maxMeta = Object.assign({}, meta, { recordCount: 1 });
      const maxMap = new Map([[1, { recNo: 1, isDir: false, sysfile: false, name: maxName, parentRef: 5, size: 1, haveSize: true }]]);
      const maxDec = mftcache.decodeSnapshot(mftcache.encodeSnapshot(maxMeta, {}, maxMap, {}));
      const maxRecs = mftcache.inflateRecords(maxDec);
      assert(maxRecs.ok && maxRecs.map.get(1).name === maxName, 'recordCount 上限内的合法记录区应能解压：' + (maxRecs.error || ''));
    }
    // P2-2：命中结果与 meta 交叉校验（纯函数）
    {
      const good = { drive: 'D:', summary: { mftRecords: 2, totalFiles: 1, totalDirs: 0, sysFiles: 1 } };
      assert(mftcache.crossCheckHit({ drive: 'D:', recordCount: 2 }, good) === null, '一致的结果应通过交叉校验');
      assert(/盘符/.test(mftcache.crossCheckHit({ drive: 'D:', recordCount: 2 }, Object.assign({}, good, { drive: 'E:' })) || ''), '盘符不一致必须被拒绝');
      assert(/记录数/.test(mftcache.crossCheckHit({ drive: 'D:', recordCount: 3 }, good) || ''), '记录数不一致必须被拒绝');
      const badSum = { drive: 'D:', summary: { mftRecords: 2, totalFiles: 1, totalDirs: 0, sysFiles: 0 } };
      assert(/分类计数/.test(mftcache.crossCheckHit({ drive: 'D:', recordCount: 2 }, badSum) || ''), '分类计数与记录数不一致必须被拒绝');
      assert(/summary/.test(mftcache.crossCheckHit({ drive: 'D:', recordCount: 2 }, { drive: 'D:' }) || ''), '缺少 summary 必须被拒绝');
      assert(/meta.recordCount/.test(mftcache.crossCheckHit({ drive: 'D:', recordCount: -1 }, good) || ''), '非法 recordCount 必须被拒绝');
      assert(mftcache.crossCheckHit(null, good) !== null && mftcache.crossCheckHit({ drive: 'D:', recordCount: 2 }, null) !== null, '空 meta/结果必须被拒绝');
    }
    n++;
  }

  // ================= 2. planUpdate 失效矩阵（纯函数） =================
  {
    const meta = {
      drive: 'D:', volumeSerial: 'aa', journalId: '10', nextUsn: '100', firstUsnAtSave: '0',
      bps: 512, spc: 8, clusterSize: 4096, volumeBytes: 100, mftOff: 4096, recordCount: 1,
      rulesFingerprint: 'fp', updatedAt: 't',
    };
    const geom = { drive: 'D:', bps: 512, spc: 8, clusterSize: 4096, volumeBytes: 100, mftOff: 4096 };
    const j = { ok: true, journalId: '10', firstUsn: '0', nextUsn: '100', lowestValidUsn: '0' };
    assert(mftcache.planUpdate({ meta, journal: j, geometry: geom, volumeSerial: 'aa', rulesFingerprint: 'fp' }).mode === 'hit', '无变化应命中');
    assert(mftcache.planUpdate({ meta, journal: j, geometry: geom, volumeSerial: 'aa', rulesFingerprint: 'other' }).reason === 'rules-changed', '规则变化应重算而非命中');
    assert(mftcache.planUpdate({ meta, journal: Object.assign({}, j, { nextUsn: '150' }), geometry: geom, volumeSerial: 'aa', rulesFingerprint: 'fp' }).mode === 'incremental', '有新变更应增量');
    assert(mftcache.planUpdate({ meta, journal: Object.assign({}, j, { journalId: '11' }), geometry: geom, volumeSerial: 'aa', rulesFingerprint: 'fp' }).reason === 'journal-id-changed', '日志 ID 变化必须失效');
    assert(mftcache.planUpdate({ meta, journal: Object.assign({}, j, { firstUsn: '200', lowestValidUsn: '200', nextUsn: '300' }), geometry: geom, volumeSerial: 'aa', rulesFingerprint: 'fp' }).reason === 'journal-wrapped', '日志回绕必须失效');
    assert(mftcache.planUpdate({ meta, journal: j, geometry: geom, volumeSerial: 'bb', rulesFingerprint: 'fp' }).reason === 'volume-serial-changed', '卷序列号变化必须失效');
    assert(mftcache.planUpdate({ meta, journal: j, geometry: Object.assign({}, geom, { mftOff: 8192 }), volumeSerial: 'aa', rulesFingerprint: 'fp' }).reason === 'geometry-changed:mftOff', '几何变化必须失效');
    assert(mftcache.planUpdate({ meta, journal: Object.assign({}, j, { nextUsn: '50' }), geometry: geom, volumeSerial: 'aa', rulesFingerprint: 'fp' }).reason === 'checkpoint-ahead-of-journal', '检查点超前必须失效');
    assert(mftcache.planUpdate({ meta, journal: { ok: false }, geometry: geom, volumeSerial: 'aa', rulesFingerprint: 'fp' }).reason === 'usn-unavailable', 'USN 不可用必须失效');
    assert(mftcache.planUpdate({ meta: null, journal: j, geometry: geom, volumeSerial: 'aa', rulesFingerprint: 'fp' }).reason === 'no-snapshot', '无快照');
    n++;
  }

  // ================= 3. USN 记录解析（纯函数） =================
  {
    function usnRec(o) {
      const nameBuf = Buffer.from(o.name, 'utf16le');
      const recLen = align8(60 + nameBuf.length);
      const b = Buffer.alloc(recLen, 0);
      b.writeUInt32LE(recLen, 0);
      b.writeUInt16LE(o.major === undefined ? 2 : o.major, 4);
      b.writeBigUInt64LE(o.fileRef, 8);
      b.writeBigUInt64LE(o.parent || 5n, 16);
      b.writeBigInt64LE(BigInt(o.usn), 24);
      b.writeUInt32LE(o.reason || 0x100, 40);
      b.writeUInt16LE(nameBuf.length, 56);
      b.writeUInt16LE(60, 58);
      nameBuf.copy(b, 60);
      return b;
    }
    const buf = Buffer.concat([
      usnRec({ fileRef: (7n << 48n) | 123n, usn: 100, name: 'a.txt' }),
      usnRec({ fileRef: 456n, usn: 101, name: '目录' }),
    ]);
    const p = usnLib.parseUsnRecords(buf);
    assert(p.ok && p.dirty.size === 2 && p.dirty.has(123) && p.dirty.has(456), 'USN 记录应解析出低 48 位记录号：' + JSON.stringify(Array.from(p.dirty || [])));
    assert(p.records[1].name === '目录', 'USN 文件名应正确解码');
    const pEnd = usnLib.parseUsnRecords(buf, { endUsn: 101 });
    assert(pEnd.ok && pEnd.dirty.size === 1 && pEnd.dirty.has(123), 'endUsn 之后的记录不应计入脏集合');
    const pTrunc = usnLib.parseUsnRecords(buf.subarray(0, buf.length - 5));
    assert(!pTrunc.ok && pTrunc.code === 'TRUNCATED', '截断的 USN 流必须被拒绝');
    const pV3 = usnLib.parseUsnRecords(usnRec({ fileRef: 1n, usn: 1, name: 'x', major: 3 }));
    assert(!pV3.ok && pV3.code === 'UNSUPPORTED_VERSION', 'V3 记录必须被明确拒绝');
    n++;
  }

  // ================= 4. fsutil 输出解析（纯函数） =================
  {
    const en = [
      'Usn Journal ID   :          0x01d9a5a5b0c0d0e0',
      'First Usn        :                 0x0',
      'Next Usn         :         0x1a2b3c4d',
      'Lowest Valid Usn :                 0x0',
      'Max Usn          :        0x7fffffffffff',
      'Maximum Size     :        0x4000000',
      'Allocation Delta :        0x800000',
    ].join('\r\n');
    const p = usnLib.parseFsutilJournal(en);
    assert(p.ok && p.journalId === '1d9a5a5b0c0d0e0' && p.nextUsn === String(0x1a2b3c4d), '英文 fsutil 输出应被解析：' + JSON.stringify(p));
    // 本机实测的中文措辞（Windows 11）：注意“最低的有效 Usn”“分配差”，
    // 与直译不同；解析必须按语义匹配而不是钉死一种翻译。
    const zh = [
      'Usn 日志 ID   : 0x01d9a1c6f46a8891',
      '第一个 Usn        : 0x00000002a3000000',
      '下一个 Usn         : 0x00000002a543ae60',
      '最低的有效 Usn : 0x0000000000000000',
      '最大 Usn          : 0x00000fffffff0000',
      '最大大小     : 0x0000000002000000 (32.0 MB)',
      '分配差 : 0x0000000000800000 ( 8.0 MB)',
      '支持的最小记录版本: 2',
      '支持的最大记录版本: 4',
      '写入范围跟踪: 已禁用',
    ].join('\r\n');
    const pz = usnLib.parseFsutilJournal(zh);
    assert(pz.ok && pz.nextUsn === String(0x2a543ae60) && pz.firstUsn === String(0x2a3000000) && pz.lowestValidUsn === '0',
      '中文 fsutil 输出应被解析（含“最低的有效 Usn”“分配差”）：' + JSON.stringify(pz));
    assert(!usnLib.parseFsutilJournal('garbage 0x1').ok, '无法识别的输出必须失败（上层回退 C#）');
    assert(!usnLib.parseFsutilJournal(en.replace('Max Usn          :        0x7fffffffffff', 'Max Usn          :        0x1')).ok, 'Max < Next 的矛盾输出必须被关系式校验拒绝');
    n++;
  }

  // ================= 4b. queryJournal / readChanges（注入执行器，确定性覆盖） ==========
  // 为什么必须注入：真实 fsutil/PowerShell 调用是否走通取决于 PATH、管理员与系统语言。
  // CI 上 fsutil 成功而本机走 PowerShell 回退，曾让 lib/usn.js 覆盖率在 CI 比本机低 13 个点
  // （75.9% < 80% 阈值）。这里把两条查询路径与 readChanges 的成败分支都固定覆盖。
  {
    const fsutilOk = {
      status: 0,
      stdout: [
        'Usn Journal ID   :          0x01d9a5a5b0c0d0e0',
        'First Usn        :                 0x0',
        'Next Usn         :         0x1a2b3c4d',
        'Lowest Valid Usn :                 0x0',
        'Max Usn          :        0x7fffffffffff',
        'Maximum Size     :        0x4000000',
        'Allocation Delta :        0x800000',
      ].join('\r\n'),
    };
    const q1 = usnLib.queryJournal('c:\\', { fsutilRunner: () => fsutilOk, psRunner: () => { throw new Error('不应回退'); } });
    assert(q1.ok && q1.source === 'fsutil' && q1.nextUsn === String(0x1a2b3c4d), 'fsutil 成功时不应调用 PowerShell：' + JSON.stringify(q1));

    let psFile = '';
    let psScript = '';
    const q2 = usnLib.queryJournal('D:', {
      fsutilRunner: () => ({ status: 1, stdout: '' }),
      psRunner: (file) => {
        psFile = file;
        psScript = fs.readFileSync(file, 'utf8');
        return { status: 0, stdout: 'OK 1 0 100 0 17592185978880 33554432 8388608\n' };
      },
    });
    assert(q2.ok && q2.source === 'powershell' && q2.journalId === '1' && q2.nextUsn === '100',
      'fsutil 失败时应回退 PowerShell 并解析结果：' + JSON.stringify(q2));
    assert(/DskUsn/.test(psScript), 'PowerShell 脚本应包含内联 C# 查询类');
    assert(psFile && !fs.existsSync(psFile), '临时 PowerShell 脚本执行后应被删除');
    const q3 = usnLib.queryJournal('D:', {
      fsutilRunner: () => ({ status: 1, stdout: '' }),
      psRunner: () => ({ status: 0, stdout: 'garbage' }),
    });
    assert(!q3.ok && /powershell/.test(q3.error || ''), 'PowerShell 输出不可解析必须失败：' + JSON.stringify(q3));
    const q4 = usnLib.queryJournal('D:', {
      fsutilRunner: () => { throw new Error('boom'); },
      psRunner: () => { throw new Error('ps boom'); },
    });
    assert(!q4.ok && /fsutil: boom/.test(q4.error || '') && /powershell: ps boom/.test(q4.error || ''),
      '两个执行器都抛错时必须带两段原因：' + JSON.stringify(q4));

    function mkUsnV2(fileRef, usn, name) {
      const nb = Buffer.from(name, 'utf16le');
      const len = (60 + nb.length + 7) & ~7;
      const b = Buffer.alloc(len, 0);
      b.writeUInt32LE(len, 0);
      b.writeUInt16LE(2, 4);
      b.writeBigUInt64LE(fileRef, 8);
      b.writeBigUInt64LE(5n, 16);
      b.writeBigInt64LE(BigInt(usn), 24);
      b.writeUInt32LE(0x100, 40);
      b.writeUInt16LE(nb.length, 56);
      b.writeUInt16LE(60, 58);
      nb.copy(b, 60);
      return b;
    }
    const recBuf = Buffer.concat([mkUsnV2(10n, 100, 'a.txt'), mkUsnV2(11n, 101, 'b.txt')]);
    let outFileSeen = '';
    const psReadOk = (file, args) => {
      assert(args[0] === '\\\\.\\D:' && args[1] === '50' && args[2] === '200' && args[3] === '16' &&
        args[5] === String(usnLib.DEFAULT_MAX_CHANGE_BYTES), 'readChanges 传给 PowerShell 的参数应正确：' + JSON.stringify(args));
      outFileSeen = args[4];
      fs.writeFileSync(outFileSeen, recBuf);
      return { status: 0, stdout: 'OK\n' };
    };
    const rc = usnLib.readChanges('d:', '50', '200', '10', { psRunner: psReadOk });
    assert(rc.ok && rc.dirty.size === 2 && rc.dirty.has(10) && rc.dirty.has(11) && rc.records[0].name === 'a.txt',
      'readChanges 应解析临时文件里的 USN 记录：' + JSON.stringify(rc));
    assert(outFileSeen && !fs.existsSync(outFileSeen), 'USN 临时文件读取后应被删除');
    const rcEmpty = usnLib.readChanges('d:', '5', '5', '1');
    assert(rcEmpty.ok && rcEmpty.dirty.size === 0, 'end === start 应返回空变更且不启动执行器');
    assert(usnLib.readChanges('d:', '9', '3', '1').code === 'BAD_RANGE', 'end < start 应返回 BAD_RANGE');
    assert(usnLib.readChanges('d:', 'x', '3', '1').code === 'BAD_INPUT', '非数字 startUsn 应返回 BAD_INPUT');
    assert(usnLib.readChanges('d:', '1', '2', 'zz').code === 'BAD_INPUT', '非法 Journal ID 应返回 BAD_INPUT');
    assert(usnLib.readChanges('d:', '1', '2', '1', { shouldCancel: () => true }).code === 'CANCELLED', 'shouldCancel 应为 CANCELLED');
    assert(usnLib.readChanges('d:', '1', '2', '1', { psRunner: () => ({ status: 0, stdout: 'LIMIT' }) }).code === 'LIMIT', 'LIMIT 应为 LIMIT');
    assert(usnLib.readChanges('d:', '1', '2', '1', { psRunner: () => ({ status: 0, stdout: 'IO_FAIL:5' }) }).code === 'READ_FAILED', '非 OK 输出应为 READ_FAILED');
    assert(usnLib.readChanges('d:', '1', '2', '1', { psRunner: () => ({ status: 0, stdout: 'OK' }) }).code === 'READ_FAILED', '临时文件缺失应为 READ_FAILED');
    assert(usnLib.parseUsnRecords('not buffer').code === 'BAD_INPUT', '非 Buffer 输入应为 BAD_INPUT');
    assert(usnLib.parseUsnRecords(recBuf, { maxRecords: 1 }).code === 'LIMIT', '记录数超限应为 LIMIT');
    assert(usnLib.parseUsnRecords(recBuf, { maxDirty: 1 }).code === 'LIMIT', '脏记录数超限应为 LIMIT');
    assert(usnLib.toDecimalString('0x10') === '16' && usnLib.toHexString('16') === '10' && usnLib.asBig('nope') === null, 'USN 数值转换应正确');
    n++;
  }

  // ================= 5. 集成：全量 → 命中 → 增量 =================
  {
    const dir = path.join(TMP, 'integ'); fs.mkdirSync(dir, { recursive: true });
    const img = makeImage(dir, baseRecords());
    const usn = makeUsn();
    const r1 = scanImg(img, usn, { categoryMap: CAT });
    assert(r1.ok && r1.cache.mode === 'full' && r1.cache.saved === true, '首次扫描应为全量并写缓存：' + JSON.stringify(r1.cache));
    assert(fs.existsSync(img.cache), '缓存文件应已写入');
    assert(r1.summary.totalFiles === 4, '首次扫描文件数（系统文件除外）：' + r1.summary.totalFiles);
    const r2 = scanImg(img, usn, { categoryMap: CAT });
    assert(r2.cache.mode === 'hit', '无变化时第二次应为命中：' + JSON.stringify(r2.cache));
    assert(r2.cache.saved === false, '命中途不写盘，cache.saved 必须如实为 false：' + JSON.stringify(r2.cache));
    sameResult(r1, r2, '命中与首次全量');
    const snap100 = fs.readFileSync(img.cache); // 检查点 100 的快照，用于“同一变更重放”验证

    // 变更：改大小 / 改名 / 新文件 / 删除 / 目录移动 / 父目录改名 / 记录号复用
    usn.advance(10);
    writeRecord(img, { recNo: 3, name: 'a.txt', parent: 2, size: 1500 }); usn.change(3);
    writeRecord(img, { recNo: 4, name: 'b2.log', parent: 2, size: 2000 }); usn.change(4);
    writeRecord(img, { recNo: 9, name: 'new.bin', parent: 2, size: 300 }); usn.change(9);
    clearRecord(img, 7); usn.change(7);
    writeRecord(img, { recNo: 6, isDir: true, name: 'Games', parent: 2 }); usn.change(6); // 移动目录 → 后代路径变化
    writeRecord(img, { recNo: 2, isDir: true, name: 'Alice2', parent: 1 }); usn.change(2); // 父目录改名 → 后代路径变化
    clearRecord(img, 11);
    writeRecord(img, { recNo: 11, name: 'reused.bin', parent: 10, size: 42 }); usn.change(11); // 记录号复用
    usn.advance(1);
    const r3 = scanImg(img, usn, { categoryMap: CAT });
    assert(r3.cache.mode === 'incremental', '有 USN 变更时应走增量：' + JSON.stringify(r3.cache));
    assert(r3.cache.dirtyRecords === 7, '脏记录数应为 7：' + r3.cache.dirtyRecords);
    const r4 = scanImg(img, usn, { categoryMap: CAT, refresh: true });
    assert(r4.cache.mode === 'full' && r4.cache.reason === 'refresh', '--refresh 必须绕过缓存：' + JSON.stringify(r4.cache));
    sameResult(r3, r4, '增量与全量（refresh）');

    // 幂等重放：把检查点 100 的旧快照放回去，同一批变更必须被重放出相同结果。
    fs.writeFileSync(img.cache, snap100);
    const r5 = scanImg(img, usn, { categoryMap: CAT });
    assert(r5.cache.mode === 'incremental' && r5.cache.dirtyRecords === 7, '旧检查点应重放同一批 7 条变更：' + JSON.stringify(r5.cache));
    sameResult(r3, r5, '同一变更重放');
    const r6 = scanImg(img, usn, { categoryMap: CAT });
    assert(r6.cache.mode === 'hit', '重放保存后应再次命中：' + JSON.stringify(r6.cache));
    n++;
  }

  // ================= 5b. 盘符形态统一（P1-1：'D:\\' 与 'D:' 等价） =================
  {
    const dir = path.join(TMP, 'drive-slash'); fs.mkdirSync(dir, { recursive: true });
    const img = makeImage(dir, baseRecords());
    const usn = makeUsn();
    const scanSlash = function (extra) {
      return mft.scan('D:\\', Object.assign({
        openVolume: function () { return openImage(img.file); },
        usn: usn, cacheFile: img.cache,
      }, extra || {}));
    };
    const r1 = scanSlash({ categoryMap: CAT });
    assert(r1.ok && r1.cache.mode === 'full' && r1.cache.saved === true, '带尾斜杠盘符首次应全量并写缓存：' + JSON.stringify(r1.cache));
    assert(r1.drive === 'D:', "带尾斜杠盘符结果应收敛为 'D:'：" + r1.drive);
    const r2 = scanSlash({ categoryMap: CAT });
    assert(r2.cache.mode === 'hit', '带尾斜杠盘符第二次应命中缓存（P1-1）：' + JSON.stringify(r2.cache));
    sameResult(r1, r2, '带尾斜杠盘符命中与全量');
    const badDirs = (r1.topDirs || []).filter(function (d) { return /\\\\/.test(d.path) || !/^D:\\/.test(d.path); });
    assert(badDirs.length === 0, 'topDirs 路径不能有双反斜杠且应以 D:\\ 开头：' + JSON.stringify(badDirs.slice(0, 3)));
    const badFull = (r1.dirsFull || []).filter(function (d) { return /\\\\/.test(d.path) || !/^D:\\/.test(d.path); });
    assert(badFull.length === 0, 'dirsFull 路径同样不能有双反斜杠：' + JSON.stringify(badFull.slice(0, 3)));
    const tf = (r1.topFiles || []).filter(function (f) { return /\\\\/.test(f.path) || !/^D:\\/.test(f.path); });
    assert(tf.length === 0, 'topFiles 路径不能有双反斜杠：' + JSON.stringify(tf.slice(0, 3)));
    n++;
  }

  // ================= 6. 失效与回退矩阵（集成） =================
  {
    const dir = path.join(TMP, 'inval'); fs.mkdirSync(dir, { recursive: true });
    const img = makeImage(dir, baseRecords());
    const usn = makeUsn();
    assert(scanImg(img, usn, { categoryMap: CAT }).cache.mode === 'full', '基线全量');

    // 6a. 缓存文件损坏 → 全量
    {
      const buf = fs.readFileSync(img.cache); buf[30] ^= 0xFF; fs.writeFileSync(img.cache, buf);
      const r = scanImg(img, usn, { categoryMap: CAT });
      assert(r.cache.mode === 'full' && /校验和/.test(r.cache.reason || ''), '损坏缓存必须回退全量：' + JSON.stringify(r.cache));
    }
    // 6b. 日志 ID 变化 → 全量
    {
      usn.st.journalId = 9999n;
      const r = scanImg(img, usn, { categoryMap: CAT });
      assert(r.cache.mode === 'full' && r.cache.reason === 'journal-id-changed', '日志 ID 变化必须失效：' + JSON.stringify(r.cache));
    }
    // 6c. 日志回绕 → 全量
    {
      usn.st.firstUsn = 10n ** 6n; usn.st.lowestValidUsn = 10n ** 6n; usn.st.nextUsn = 2n * 10n ** 6n;
      const r = scanImg(img, usn, { categoryMap: CAT });
      assert(r.cache.mode === 'full' && r.cache.reason === 'journal-wrapped', '日志回绕必须失效：' + JSON.stringify(r.cache));
      usn.st.firstUsn = 0n; usn.st.lowestValidUsn = 0n;
    }
    // 6d. 卷序列号变化 → 全量
    {
      makeImage(dir, baseRecords(), { name: 'vol.img', serial: 0xABCDEF });
      const r = scanImg(img, usn, { categoryMap: CAT });
      assert(r.cache.mode === 'full' && r.cache.reason === 'volume-serial-changed', '卷序列号变化必须失效：' + JSON.stringify(r.cache));
    }
    // 6e. 规则变化 → 增量重算（脏记录 0）
    {
      const r = scanImg(img, usn, { categoryMap: { txt: '文档2' } });
      assert(r.cache.mode === 'incremental' && r.cache.reason === 'rules-changed' && r.cache.dirtyRecords === 0, '规则变化应复用快照并重算：' + JSON.stringify(r.cache));
      const rFull = scanImg(img, usn, { categoryMap: { txt: '文档2' }, refresh: true });
      sameResult(r, rFull, '规则变化重算与全量');
    }
    // 6f. 脏记录越界 → 全量
    {
      usn.change(5000); usn.advance(1);
      const r = scanImg(img, usn, { categoryMap: { txt: '文档2' } });
      assert(r.cache.mode === 'full' && /out-of-range/.test(r.cache.reason || ''), '越界脏记录必须回退全量：' + JSON.stringify(r.cache));
    }
    // 6g. 记录头号与槽位不一致 → 全量
    {
      writeRecord(img, { recNo: 12, name: 'wrong-slot.bin', parent: 2, size: 1 }); // 写在槽位 12，但头里写 13
      const fd = fs.openSync(img.file, 'r+');
      try { const b = Buffer.alloc(4); b.writeUInt32LE(13, 0); fs.writeSync(fd, b, 0, 4, MFT_OFF + 12 * 1024 + 44); }
      finally { fs.closeSync(fd); }
      usn.change(12); usn.advance(1);
      const r = scanImg(img, usn, { categoryMap: { txt: '文档2' } });
      assert(r.cache.mode === 'full' && /record-number-mismatch/.test(r.cache.reason || ''), '记录号不一致必须回退全量：' + JSON.stringify(r.cache));
    }
    // 6h. 缓存不可写 → 扫描仍成功且不谎报
    {
      const blocker = path.join(dir, 'blocker'); fs.writeFileSync(blocker, 'x');
      const r = scanImg(img, usn, { categoryMap: CAT, cacheFile: path.join(blocker, 'x.cache'), refresh: true });
      assert(r.ok && r.cache.mode === 'full' && r.cache.saved === false && !!r.cache.saveError, '缓存写失败必须如实报告且不影响扫描：' + JSON.stringify(r.cache));
    }
    // 6i. cache:false → 不读写缓存
    {
      const r = scanImg(img, usn, { categoryMap: CAT, cache: false });
      assert(r.ok && r.cache.mode === 'full' && r.cache.reason === 'cache-disabled', 'cache:false 必须完全绕过：' + JSON.stringify(r.cache));
    }
    // 6j. 命中结果与 meta 交叉校验失败 → 回退全量重建（P2-2）
    {
      const cdir = path.join(dir, 'cross'); fs.mkdirSync(cdir, { recursive: true });
      const cimg = makeImage(cdir, baseRecords());
      const cusn = makeUsn();
      const base = scanImg(cimg, cusn, { categoryMap: CAT });
      assert(base.cache.mode === 'full' && base.cache.saved === true, '交叉校验用例基线应为全量');
      const dec = mftcache.decodeSnapshot(fs.readFileSync(cimg.cache));
      const rr = dec.ok ? mftcache.inflateResult(dec) : { ok: false };
      const rcs = dec.ok ? mftcache.inflateRecords(dec) : { ok: false };
      assert(dec.ok && rr.ok && rcs.ok, '交叉校验用例应能解开基线快照');
      const tampered = JSON.parse(JSON.stringify(rr.result));
      tampered.summary.mftRecords = 999; // 与 meta.recordCount 不一致
      fs.writeFileSync(cimg.cache, mftcache.encodeSnapshot(dec.meta, tampered, rcs.map, {}));
      const r = scanImg(cimg, cusn, { categoryMap: CAT });
      assert(r.cache.mode === 'full' && /hit-meta/.test(r.cache.reason || '') && /记录数/.test(r.cache.reason || ''),
        '命中结果与 meta 不一致必须回退全量：' + JSON.stringify(r.cache));
      assert(r.summary.mftRecords === base.summary.mftRecords, '回退全量后的结果应来自真实记录');
      const again = scanImg(cimg, cusn, { categoryMap: CAT });
      assert(again.cache.mode === 'hit' && again.summary.mftRecords === base.summary.mftRecords,
        '回退全量应重建可用快照：' + JSON.stringify(again.cache));
    }
    n++;
  }

  // ================= 7. 命中路径不读 MFT（用注入 readSync 计数） =================
  {
    const dir = path.join(TMP, 'count'); fs.mkdirSync(dir, { recursive: true });
    const img = makeImage(dir, baseRecords());
    const usn = makeUsn();
    let reads = 0;
    const countRead = function (fd, buf, off, len, pos) { reads++; return fs.readSync(fd, buf, off, len, pos); };
    const r1 = scanImg(img, usn, { categoryMap: CAT, readSync: countRead });
    const afterFull = reads;
    assert(afterFull > 0, '全量扫描应当读取 MFT');
    reads = 0;
    const r2 = scanImg(img, usn, { categoryMap: CAT, readSync: countRead });
    assert(r2.cache.mode === 'hit', '应命中');
    assert(reads === 0, '命中路径不应通过 readSync 读任何 $MFT 数据，实际 reads=' + reads);
    assert(r1.summary.totalFiles === r2.summary.totalFiles, '命中的结果来自快照');
    n++;
  }

  // ================= 8. applyDirty 取消与错误 ----------
  {
    const map = new Map([[1, { recNo: 1 }]]);
    let calls = 0;
    const res = mftcache.applyDirty(map, new Set([1, 2, 3]), function (rno) {
      calls++;
      return { recNo: rno };
    }, { shouldCancel: function () { return calls >= 2; } });
    let caught = null;
    try {
      mftcache.applyDirty(map, new Set([1, 2, 3]), function (rno) { return { recNo: rno }; }, { shouldCancel: function () { return true; } });
    } catch (e) { caught = e; }
    assert(caught && caught.code === 'CANCELLED', 'applyDirty 必须响应取消');
    const bad = mftcache.applyDirty(map, new Set([4]), function () { return { error: 'boom' }; });
    assert(!bad.ok && /record-read-failed/.test(bad.reason), '读失败必须返回原因');
    n++;
  }

  // ================= 9. ATTRIBUTE_LIST / runlist 截断告警（P2-2） =================
  {
    // 纯函数：parseRunsInfo 检测 ATTRIBUTE_LIST，同时保留 parseRuns 兼容返回数组
    const recAttr = mkRecord({ recNo: 0, run: { lcn: 4, clusters: 3 }, attrList: true });
    const info = mft.parseRunsInfo(recAttr);
    assert(info.runs.length === 1 && info.runs[0].lcn === 4 && info.runs[0].lenClusters === 3, 'parseRunsInfo 应仍解析基础 runlist：' + JSON.stringify(info.runs));
    assert(info.attributeList === true, 'parseRunsInfo 应检测 ATTRIBUTE_LIST 属性');
    assert(mft.parseRuns(recAttr).length === 1, 'parseRuns 兼容返回 runs 数组');
    const plain = mkRecord({ recNo: 0, run: { lcn: 4, clusters: 3 } });
    const info2 = mft.parseRunsInfo(plain);
    assert(info2.attributeList === false && info2.vcnMismatch === false, '无属性列表不应误报：' + JSON.stringify(info2));
    // 起始 VCN 非 0 / lastVCN 与解析簇数不符：同样说明 runlist 不完整
    const badStart = Buffer.from(plain);
    badStart.writeUInt32LE(5, 0x38 + 16);
    assert(mft.parseRunsInfo(badStart).vcnMismatch === true, '起始 VCN 非 0 必须被视为 runlist 不完整');
    const badLast = Buffer.from(plain);
    badLast.writeUInt32LE(99, 0x38 + 24);
    assert(mft.parseRunsInfo(badLast).vcnMismatch === true, 'lastVCN 与簇数不符必须被视为 runlist 不完整');

    // 集成：含 ATTRIBUTE_LIST 的卷 → 全量/增量/命中都带截断告警；正常卷不误报
    const dir = path.join(TMP, 'attrlist'); fs.mkdirSync(dir, { recursive: true });
    const img = makeImage(dir, baseRecords(), { attrList: true });
    const usn = makeUsn();
    const r1 = scanImg(img, usn, { categoryMap: CAT });
    assert(r1.ok && r1.runlistTruncated === true && Array.isArray(r1.warnings) && r1.warnings.some(function (w) { return /ATTRIBUTE_LIST|runlist/.test(w); }),
      '含 ATTRIBUTE_LIST 的 $MFT 必须带截断告警：' + JSON.stringify({ t: r1.runlistTruncated, w: r1.warnings }));
    assert(r1.cache.mode === 'full' && r1.cache.saved === true, '仍应正常保存快照');
    const r2 = scanImg(img, usn, { categoryMap: CAT });
    assert(r2.cache.mode === 'hit' && r2.runlistTruncated === true && Array.isArray(r2.warnings) && r2.warnings.length >= 1,
      '命中快照也必须保留截断告警：' + JSON.stringify({ mode: r2.cache && r2.cache.mode, t: r2.runlistTruncated, w: r2.warnings }));
    usn.change(3); usn.advance(1);
    const r3 = scanImg(img, usn, { categoryMap: CAT });
    assert(r3.ok && r3.cache.mode === 'incremental' && r3.runlistTruncated === true && Array.isArray(r3.warnings) && r3.warnings.length >= 1,
      '增量路径也必须保留截断告警：' + JSON.stringify({ mode: r3.cache && r3.cache.mode, t: r3.runlistTruncated, w: r3.warnings }));
    const r4 = scanImg(img, usn, { categoryMap: CAT });
    assert(r4.cache.mode === 'hit' && r4.runlistTruncated === true && Array.isArray(r4.warnings) && r4.warnings.length >= 1,
      '增量后命中仍保留截断告警');
    const img2 = makeImage(dir, baseRecords(), { name: 'vol2.img' });
    const usn2 = makeUsn();
    const r5 = scanImg(img2, usn2, { categoryMap: CAT });
    assert(r5.ok && !r5.runlistTruncated && !r5.warnings, '正常 $MFT 不应报告截断：' + JSON.stringify({ t: r5.runlistTruncated, w: r5.warnings }));
    n++;
  }

  // ================= 10. TopN 最小堆（P2-6）：deriveResult 保留最大的 100 个且降序 =================
  {
    const recs = new Map();
    for (let i = 1; i <= 250; i++) {
      recs.set(i, { recNo: i, isDir: false, sysfile: false, name: 'f' + i + '.bin', parentRef: 5, size: i, haveSize: true });
    }
    const out = mft.deriveResult(recs, 'D:', { bin: '其他' });
    assert(out.topFiles.length === 100, 'topFiles 应保留 100 条，实际 ' + out.topFiles.length);
    assert(out.topFiles.every(function (x, i, arr) { return i === 0 || arr[i - 1].bytes >= x.bytes; }), 'topFiles 必须按字节降序');
    assert(out.topFiles[0].bytes === 250 && out.topFiles[99].bytes === 151,
      'topFiles 应是最大的 100 个（250..151）：' + JSON.stringify([out.topFiles[0].bytes, out.topFiles[99].bytes]));
    n++;
  }

  // ================= 11. v0.15：USA fixup / 短读 / 记录号校验 / ATTRIBUTE_LIST 扩展 DATA =================
  {
    // 11a. applyFixup：扇区末 2 字节存的是 USN，真实字节在 USA 数组里
    {
      const b = Buffer.alloc(1024, 0);
      b.write('FILE', 0, 'ascii');
      b.writeUInt16LE(48, 4);   // usaOff
      b.writeUInt16LE(3, 6);    // usaCnt = 1 USN + 2 扇区
      b.writeUInt16LE(0x1f62, 48);        // USN
      b.writeUInt16LE(0x1100, 50);        // 扇区 0 真实末尾 2 字节
      b.writeUInt16LE(0x0000, 52);        // 扇区 1 真实末尾 2 字节
      b.writeUInt16LE(0x1f62, 510);
      b.writeUInt16LE(0x1f62, 1022);
      assert(mft.applyFixup(b) === true, 'applyFixup 应成功');
      assert(b.readUInt16LE(510) === 0x1100 && b.readUInt16LE(1022) === 0x0000,
        'fixup 应还原扇区末 2 字节，实际 ' + b.readUInt16LE(510).toString(16) + '/' + b.readUInt16LE(1022).toString(16));
      const bad = Buffer.from(b);
      bad.writeUInt16LE(0x1f62, 510);       // 510 改回 USN（≠ 新 USN）
      bad.writeUInt16LE(0x7777, 48);        // 新 USN 与扇区尾不符
      assert(mft.applyFixup(bad) === false, '扇区尾与 USN 不符应返回 false');
      const noUsa = Buffer.alloc(1024, 0);
      noUsa.write('FILE', 0, 'ascii');
      assert(mft.applyFixup(noUsa) === true, '没有 USA 字段的记录应原样通过');
    }

    // 11b. parseRunsInfo 应用 fixup：runlist 长度压在 510-511（与真实 C: 盘同款场景）
    {
      const b = Buffer.alloc(1024, 0);
      b.write('FILE', 0, 'ascii');
      b.writeUInt16LE(48, 4); b.writeUInt16LE(3, 6);
      b.writeUInt16LE(0x1f62, 48); b.writeUInt16LE(0x1100, 50); b.writeUInt16LE(0, 52);
      b.writeUInt16LE(445, 20);               // firstAttr → DATA 属性起始 445，使 runlist 长度落在 510-511
      b.writeUInt32LE(0x80, 445);
      b.writeUInt32LE(72, 449);
      b.writeUInt8(1, 453);                   // nonResident
      b.writeBigUInt64LE(0n, 445 + 16);       // startVcn 0
      b.writeBigUInt64LE(4351n, 445 + 24);    // lastVcn 4351（= 4352 簇 - 1）
      b.writeUInt16LE(64, 445 + 32);          // runOff
      b.writeUInt8(0x32, 509);                // header: lenBytes=2, offBytes=3
      b.writeUInt8(0x62, 510); b.writeUInt8(0x1f, 511);   // 磁盘上被 USN 0x1f62 覆盖
      b.writeUInt8(0x04, 512); b.writeUInt8(0, 513); b.writeUInt8(0, 514); // lcn 4
      b.writeUInt8(0, 515);                   // 终止符
      b.writeUInt32LE(0xFFFFFFFF, 517);
      b.writeUInt16LE(0x1f62, 1022);
      const info = mft.parseRunsInfo(b);
      assert(info.fixupOk === true && info.runs.length === 1 && info.runs[0].lenClusters === 4352 &&
        info.vcnMismatch === false && info.runs[0].lcn === 4,
        'fixup 后 runlist 长度应还原为 4352 且 vcnMismatch=false：' + JSON.stringify(info));
      const b2 = Buffer.from(b);
      b2.writeUInt16LE(0, 510);               // 扇区尾与 USN 不符
      const info2 = mft.parseRunsInfo(b2);
      assert(info2.fixupOk === false && info2.runs.length === 0, 'fixup 失败必须返回 fixupOk:false 且无 runs');
    }

    // 11c. readChunksWithCancel：短读续读与计数
    {
      const chunks = [];
      const st = mft.readChunksWithCancel({}, 4, function (offset, want) {
        if (offset === 0) return Math.min(want, 3584);   // 第一次短读 3.5 条记录（消耗 3 条）
        return Math.min(want, 1024);
      }, function (n) { chunks.push(n); });
      assert(chunks.length === 2 && chunks[0] === 3584 && chunks[1] === 1024, '短读后应推进消费量并续读剩余：' + JSON.stringify(chunks));
      assert(st.shortReads === 1, 'shortReads 应为 1，实际 ' + st.shortReads);
      const st0 = mft.readChunksWithCancel({}, 4, function () { return 0; }, function () {});
      assert(st0.zeroReads === 1, '零读应计数并停止');
      const stHalf = mft.readChunksWithCancel({}, 4, function () { return 512; }, function () {});
      assert(stHalf.shortReads === 1 && stHalf.zeroReads === 0, '短读到不足一条记录应停止');
    }

    function fakeImage(sizeClusters) { return Buffer.alloc(sizeClusters * CLUSTER, 0); }
    function fakeReadFrom(buf) {
      return function (fd, b, off, len, pos) {
        if (pos < 0 || pos >= buf.length) return 0;
        const n = Math.min(len, buf.length - pos);
        buf.copy(b, off, pos, pos + n);
        return n;
      };
    }
    const MFT_LCN2 = 10;
    const MFT_OFF2 = MFT_LCN2 * CLUSTER;

    // 11d. readAllRecords：记录号与槽位不符应跳过并计数（不静默错位）
    {
      const vol2 = { fd: 1, bps: BPS, spc: SPC, clusterSize: CLUSTER, mftOff: MFT_OFF2, volumeBytes: 64 * CLUSTER };
      const imgBuf = fakeImage(64);
      mkRecord({ recNo: 0, run: { lcn: MFT_LCN2, clusters: 1 } }).copy(imgBuf, MFT_OFF2); // 1 簇 = 4 个槽位
      mkRecord({ recNo: 1, name: 'a.txt', run: { lcn: 40, clusters: 1 } }).copy(imgBuf, MFT_OFF2 + 1024);
      const badRec = mkRecord({ recNo: 2, name: 'b.txt', run: { lcn: 41, clusters: 1 } });
      badRec.writeUInt32LE(99, 44); // header recNo 与槽位 2 不符
      badRec.copy(imgBuf, MFT_OFF2 + 2048);
      mkRecord({ recNo: 3, name: 'c.txt', run: { lcn: 42, clusters: 1 } }).copy(imgBuf, MFT_OFF2 + 3072);
      const r = mft.readAllRecords(vol2, {}, fakeReadFrom(imgBuf));
      assert(r.recs.size === 2 && !r.recs.has(2) && r.recs.has(1) && r.recs.has(3),
        'recNo 不符的记录必须跳过（只剩 1、3）：size=' + r.recs.size + ' has2=' + r.recs.has(2));
      assert(r.readStats.recordMismatch === 1, 'recordMismatch 应为 1，实际 ' + r.readStats.recordMismatch);
      assert(r.runlistTruncated === false, '正常 run 不应截断');
    }

    // 11e. ATTRIBUTE_LIST 扩展 DATA extent 合并（VCN 1..2 在扩展记录 2 指向的另一个 LCN）
    {
      const totalClusters = 200;
      const imgBuf = fakeImage(totalClusters);
      const vol3 = { fd: 1, bps: BPS, spc: SPC, clusterSize: CLUSTER, mftOff: MFT_OFF2, volumeBytes: totalClusters * CLUSTER };
      // rec0：DATA 第一段 VCN 0（1 簇 @ MFT_LCN2）+ ATTRIBUTE_LIST（resident，2 条 DATA 项）
      const rec0 = Buffer.alloc(1024, 0);
      rec0.write('FILE', 0, 'ascii');
      rec0.writeUInt16LE(0x38, 20);
      rec0.writeUInt16LE(1, 22);
      let off = 0x38;
      rec0.writeUInt32LE(0x80, off);
      rec0.writeUInt32LE(72, off + 4);
      rec0.writeUInt8(1, off + 8);
      rec0.writeUInt16LE(64, off + 32);
      rec0.writeBigUInt64LE(0n, off + 16);
      rec0.writeBigUInt64LE(0n, off + 24);
      rec0.writeBigUInt64LE(BigInt(CLUSTER), off + 40);
      rec0.writeBigUInt64LE(BigInt(CLUSTER), off + 48);
      rec0.writeUInt8(0x11, off + 64); rec0.writeUInt8(1, off + 65); rec0.writeUInt8(MFT_LCN2, off + 66); rec0.writeUInt8(0, off + 67);
      off += 72;
      const vLen = 64;
      const aLen = align8(24 + vLen);
      rec0.writeUInt32LE(0x20, off);
      rec0.writeUInt32LE(aLen, off + 4);
      rec0.writeUInt8(0, off + 8);
      rec0.writeUInt32LE(vLen, off + 16);
      rec0.writeUInt16LE(24, off + 20);
      const vp = off + 24;
      rec0.writeUInt32LE(0x80, vp); rec0.writeUInt16LE(32, vp + 4); rec0.writeUInt16LE(26, vp + 6);
      rec0.writeBigUInt64LE(0n, vp + 8); rec0.writeBigUInt64LE(0n, vp + 16); rec0.writeUInt16LE(6, vp + 24);
      rec0.writeUInt32LE(0x80, vp + 32); rec0.writeUInt16LE(32, vp + 36); rec0.writeUInt16LE(26, vp + 38);
      rec0.writeBigUInt64LE(1n, vp + 40); rec0.writeBigUInt64LE(2n, vp + 48); rec0.writeUInt16LE(7, vp + 56);
      off += aLen;
      rec0.writeUInt32LE(0xFFFFFFFF, off);
      rec0.copy(imgBuf, MFT_OFF2);
      // slot 2 = 扩展记录：DATA startVcn 1 lastVcn 2，2 簇 @ LCN 100
      const ext = Buffer.alloc(1024, 0);
      ext.write('FILE', 0, 'ascii');
      ext.writeUInt16LE(0x38, 20);
      ext.writeUInt16LE(1, 22);
      ext.writeUInt32LE(2, 44);
      let eo = 0x38;
      ext.writeUInt32LE(0x80, eo);
      ext.writeUInt32LE(72, eo + 4);
      ext.writeUInt8(1, eo + 8);
      ext.writeUInt16LE(64, eo + 32);
      ext.writeBigUInt64LE(1n, eo + 16);
      ext.writeBigUInt64LE(2n, eo + 24);
      ext.writeBigUInt64LE(BigInt(2 * CLUSTER), eo + 40);
      ext.writeBigUInt64LE(BigInt(2 * CLUSTER), eo + 48);
      ext.writeUInt8(0x11, eo + 64); ext.writeUInt8(2, eo + 65); ext.writeUInt8(100, eo + 66); ext.writeUInt8(0, eo + 67);
      eo += 72;
      ext.writeUInt32LE(0xFFFFFFFF, eo);
      ext.copy(imgBuf, MFT_OFF2 + 2 * 1024);
      // 文件记录：slot 3 @ base（LCN MFT_LCN2），slot 5 @ 扩展 VCN1（LCN 100），slot 10 @ 扩展 VCN2（LCN 101）
      mkRecord({ recNo: 3, name: 'fileA.txt', run: { lcn: 120, clusters: 1 } }).copy(imgBuf, MFT_OFF2 + 3 * 1024);
      mkRecord({ recNo: 5, name: 'fileB.txt', run: { lcn: 121, clusters: 1 } }).copy(imgBuf, 100 * CLUSTER + (5 - 4) * 1024);
      mkRecord({ recNo: 10, name: 'fileC.txt', run: { lcn: 122, clusters: 1 } }).copy(imgBuf, 101 * CLUSTER + (10 - 8) * 1024);
      const r = mft.readAllRecords(vol3, {}, fakeReadFrom(imgBuf));
      assert(r.runlistTruncated === false, '可解析的 ATTRIBUTE_LIST 不应再告警截断');
      assert(r.recs.has(3) && r.recs.has(5) && r.recs.has(10),
        '扩展 extent 中的记录应被读到：' + JSON.stringify(Array.from(r.recs.keys()).sort()));
      assert(r.recs.get(5).name === 'fileB.txt' && r.recs.get(10).name === 'fileC.txt', '扩展记录文件名应正确');
      assert(r.readStats.recordMismatch === 0, '记录号与槽位一致，实际 mismatch=' + r.readStats.recordMismatch);
      // 扩展记录的 startVcn 与 ATTRIBUTE_LIST 声明不一致 → 保守告警截断
      const extBad = Buffer.from(imgBuf);
      extBad.writeBigUInt64LE(5n, MFT_OFF2 + 2 * 1024 + 0x38 + 16);
      const rb = mft.readAllRecords(vol3, {}, fakeReadFrom(extBad));
      assert(rb.runlistTruncated === true, '扩展 extent 不匹配必须保守告警截断');
    }
    n++;
  }

  // ================= 12. v0.21：MFT 边界加固（USA 越界/属性头越界/512 簇拒绝/ATTRIBUTE_LIST 超限/zeroReads） =================
  {
    // 12a. applyFixup 越界/畸形 USA 返回 false（旧实现返回 true → 调用方按无 fixup 继续解析垃圾数据）
    {
      const b = Buffer.alloc(1024, 0);
      b.write('FILE', 0, 'ascii');
      b.writeUInt16LE(48, 4); b.writeUInt16LE(3, 6);
      b.writeUInt16LE(0x1f62, 48); b.writeUInt16LE(0x1100, 50); b.writeUInt16LE(0, 52);
      b.writeUInt16LE(0x1f62, 510); b.writeUInt16LE(0x1f62, 1022);
      const secOver = Buffer.from(b); secOver.writeUInt16LE(9, 6);
      assert(mft.applyFixup(secOver) === false, 'USA 扇区数超过缓冲区应返回 false');
      const arrOver = Buffer.from(b); arrOver.writeUInt16LE(1020, 4);
      assert(mft.applyFixup(arrOver) === false, 'USA 数组越界应返回 false');
      const shortBuf = Buffer.alloc(200, 0); shortBuf.write('FILE', 0, 'ascii'); shortBuf.writeUInt16LE(48, 4); shortBuf.writeUInt16LE(3, 6);
      assert(mft.applyFixup(shortBuf) === false, '短缓冲区 + USA 越界应返回 false');
    }

    // 12b. parseRecord / parseRunsInfo 属性头/len 越界保护（不得抛 RangeError）
    {
      const bad1 = Buffer.alloc(1024, 0);
      bad1.write('FILE', 0, 'ascii'); bad1.writeUInt16LE(1, 22); bad1.writeUInt32LE(7, 44);
      bad1.writeUInt16LE(1016, 20);
      bad1.writeUInt32LE(0x80, 1016); bad1.writeUInt32LE(60000, 1020);
      assert(mft.parseRecord(bad1) === null, '越界属性 len 应安全返回 null（不抛错）');
      const bad2 = Buffer.alloc(1024, 0);
      bad2.write('FILE', 0, 'ascii'); bad2.writeUInt16LE(1, 22); bad2.writeUInt32LE(8, 44);
      bad2.writeUInt16LE(980, 20);
      bad2.writeUInt32LE(0x80, 980); bad2.writeUInt32LE(44, 984);
      bad2.writeUInt8(1, 988);
      assert(mft.parseRecord(bad2) === null, '非驻留 DATA 头越界应安全返回 null（旧实现 readBigUInt64LE 会 RangeError）');
      const bad3 = Buffer.alloc(1024, 0);
      bad3.write('FILE', 0, 'ascii'); bad3.writeUInt16LE(1, 22); bad3.writeUInt32LE(9, 44);
      bad3.writeUInt16LE(1017, 20);
      assert(mft.parseRecord(bad3) === null, '属性头起点越界应安全返回 null');
      const bad4 = Buffer.alloc(1024, 0);
      bad4.write('FILE', 0, 'ascii'); bad4.writeUInt16LE(1, 22); bad4.writeUInt32LE(10, 44);
      bad4.writeUInt16LE(1010, 20);
      bad4.writeUInt32LE(0x30, 1010); bad4.writeUInt32LE(14, 1014); bad4.writeUInt8(0, 1018);
      assert(mft.parseRecord(bad4) === null, 'resident FILE_NAME 头越界应安全返回 null');
      const runsBad = Buffer.alloc(1024, 0);
      runsBad.write('FILE', 0, 'ascii'); runsBad.writeUInt16LE(1, 22); runsBad.writeUInt32LE(11, 44);
      runsBad.writeUInt16LE(1000, 20);
      runsBad.writeUInt32LE(0x80, 1000); runsBad.writeUInt32LE(24, 1004); runsBad.writeUInt8(1, 1008);
      const ri = mft.parseRunsInfo(runsBad);
      assert(ri.fixupOk === true && ri.runs.length === 0, 'parseRunsInfo 属性头越界不得抛错（runs 为空）');
    }

    // 12c. ATTRIBUTE_LIST 条目超过 256：截断并标 truncated（merge 必须透传为保守告警）
    {
      const N_ENTRIES = 257, ENTRY = 26, LCN = 3;
      const real = N_ENTRIES * ENTRY;
      const buf = Buffer.alloc(4096 * 6, 0);
      for (let i = 0; i < N_ENTRIES; i++) {
        const p = LCN * CLUSTER + i * ENTRY;
        buf.writeUInt32LE(0x80, p);
        buf.writeUInt16LE(ENTRY, p + 4);
        buf.writeBigUInt64LE(BigInt(i), p + 8);
        buf.writeBigUInt64LE(BigInt(i), p + 16);
      }
      const rec = Buffer.alloc(1024, 0);
      rec.write('FILE', 0, 'ascii');
      rec.writeUInt16LE(1, 22); rec.writeUInt32LE(0, 44);
      rec.writeUInt16LE(0x38, 20);
      const off = 0x38;
      rec.writeUInt32LE(0x20, off);
      rec.writeUInt32LE(72, off + 4);
      rec.writeUInt8(1, off + 8);
      rec.writeBigUInt64LE(0n, off + 16);
      rec.writeUInt16LE(64, off + 32);
      rec.writeBigUInt64LE(BigInt(real), off + 48);
      rec.writeUInt8(0x11, off + 64); rec.writeUInt8(5, off + 65); rec.writeUInt8(LCN, off + 66); rec.writeUInt8(0, off + 67);
      rec.writeUInt32LE(0xFFFFFFFF, off + 72);
      const volS = { fd: -1, bps: BPS, spc: SPC, clusterSize: CLUSTER, mftOff: 0, volumeBytes: buf.length, volumeSerial: '3' };
      const readSync = function (fd, b, o, len, pos) {
        if (pos < 0 || pos >= buf.length) return 0;
        const n = Math.min(len, buf.length - pos); buf.copy(b, o, pos, pos + n); return n;
      };
      const entries = mft.readAttributeListEntries(rec, readSync, volS);
      assert(Array.isArray(entries) && entries.length === 256 && entries.truncated === true,
        'ATTRIBUTE_LIST 条目超过 256 应截断并标 truncated：' + JSON.stringify({ len: entries && entries.length, tr: entries && entries.truncated }));
      const merged = mft.mergeAttributeListData(rec, mft.parseRunsInfo(rec), readSync, volS);
      assert(merged.truncated === true, 'entries 截断时 mergeAttributeListData 必须告警 truncated');
    }

    // 12d. zeroReads 进 warnings / mftReadIssues
    {
      const total = 40, LCN = 12;
      const img = Buffer.alloc(total * CLUSTER, 0);
      mkRecord({ recNo: 0, run: { lcn: 20, clusters: 1 } }).copy(img, LCN * CLUSTER);
      const readSync = function (fd, b, off, len, pos) {
        if (pos === LCN * CLUSTER && len === 1024) { img.copy(b, off, pos, pos + 1024); return 1024; }
        return 0;
      };
      const vol = { fd: -1, bps: BPS, spc: SPC, clusterSize: CLUSTER, mftOff: LCN * CLUSTER, volumeBytes: total * CLUSTER, volumeSerial: '1' };
      const out = mft.scan('D:', {
        openVolume: function () { return vol; }, readSync: readSync, cache: false,
        usn: { queryJournal: function () { return { ok: false }; }, readChanges: function () { return { ok: false }; } },
      });
      assert(out.ok === true, 'zeroReads 场景 scan 仍应返回结果：' + JSON.stringify(out && out.error));
      assert(out.mftReadIssues && out.mftReadIssues.zeroReads === 1, 'mftReadIssues 应记录 zeroReads=1：' + JSON.stringify(out.mftReadIssues));
      assert(Array.isArray(out.warnings) && out.warnings.some(function (w) { return /零读/.test(w) && /zeroReads=1/.test(w); }),
        'warnings 应包含零读告警：' + JSON.stringify(out.warnings));
    }

    // 12e. clusterSize < 1024 显式拒绝（1KB 记录跨簇无法安全解析）
    {
      const volSmall = { fd: -1, bps: 512, spc: 1, clusterSize: 512, mftOff: 0, volumeBytes: 1024 * 1024, volumeSerial: '2' };
      const out = mft.scan('D:', {
        openVolume: function () { return volSmall; }, readSync: function () { return 0; }, cache: false,
        usn: { queryJournal: function () { return { ok: false }; }, readChanges: function () { return { ok: false }; } },
      });
      assert(out.ok === false && /簇大小/.test(out.error || '') && /1024/.test(out.error || ''),
        '512 字节簇应显式拒绝：' + JSON.stringify(out));
    }

    // 12f. deriveResult 逆序聚合：父目录 recNo 大于子目录也能正确汇总（并与后代目录合计一致）
    {
      const recs = new Map();
      recs.set(5, { recNo: 5, isDir: true, name: '', parentRef: 5, sysfile: true, size: 0 });
      recs.set(10, { recNo: 10, isDir: true, name: 'deep', parentRef: 20, size: 0 });
      recs.set(20, { recNo: 20, isDir: true, name: 'parent', parentRef: 5, size: 0 });
      recs.set(30, { recNo: 30, isDir: false, name: 'x.bin', parentRef: 10, size: 1000, sysfile: false });
      recs.set(31, { recNo: 31, isDir: false, name: 'y.bin', parentRef: 20, size: 500, sysfile: false });
      const out = mft.deriveResult(recs, 'D:', { bin: '其他' });
      const by = {};
      for (const d of out.dirsFull) by[d.path] = d;
      assert(by['D:\\parent'] && by['D:\\parent'].bytes === 1500 && by['D:\\parent'].files === 2,
        '父目录应汇总自身+后代文件：' + JSON.stringify(by));
      assert(by['D:\\parent\\deep'] && by['D:\\parent\\deep'].bytes === 1000 && by['D:\\parent\\deep'].files === 1,
        '深层目录逆序聚合应正确：' + JSON.stringify(by));
    }
    n++;
  }

  console.log('PASS mft-cache.js（' + n + ' 组：快照编解码/失效矩阵/USN 解析/fsutil 解析/全量→命中→增量/失效回退/命中零 MFT 读/取消/ATTRIBUTE_LIST 截断告警/v0.15 fixup+短读+记录号+扩展 extent/v0.21 边界加固）');
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
