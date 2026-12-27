// lib/mftcache.js — MFT 派生扫描的增量快照缓存（版本 L）
//
// 定位：它是**加速层**，不是事实源。$MFT 记录永远是唯一事实源，USN 日志只回答
// “哪些记录号可能变了”，本模块负责：
//   · 快照的二进制编解码（头部 meta + 压缩结果 + 压缩记录区 + SHA-256 尾部）；
//   · 严格校验（magic/版本/校验和/结构/记录数）与失效判定（卷序列号/几何/日志 ID/回绕）；
//   · 把 USN 脏记录号应用到快照（纯函数，读记录由调用方注入）。
//
// 安全不变量：本模块的结果只用于 MFT 概览 / 配额（它们本来就不参与清理决策）。
// walk 的完整扫描与 clean/organize/dedup 的决策路径绝不读缓存（test/mft-twophase.js 守门）。
//
// 文件布局（单文件、原子替换；任何字段不符即视为无缓存）：
//   magic(8)='DSKMFTC1' | formatVersion(u32) | metaLen(u32) | meta(JSON UTF-8)
//   | resultLen(u32) | result(deflate) | recordsLen(u32) | records(deflate) | sha256(32)
// 记录区（deflate 前）：
//   count(u32) | 每条 { recNo(u32), parentRef(u32|0xFFFFFFFF), size(f64), flags(u8), nameLen(u16), name(UTF-16LE) }
// 文件名用 UTF-16LE 而不是 UTF-8：NTFS 名允许孤立代理项，UTF-8 往返会把它们替换成 U+FFFD，
// 于是增量结果与全量结果不再逐字节相等（而“严格相等”正是本缓存的可信前提）。
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const statefile = require('./statefile.js');

const MAGIC = 'DSKMFTC1';
// v2（v0.15）：旧快照由未应用 USA fixup 的 runlist 解析生成，记录集可能错位/偏小；
// 版本号不匹配即视为无缓存，强制全量重读重建（decodeSnapshot 会报「不支持的缓存格式版本」）。
const FORMAT_VERSION = 2;
const MAX_META_BYTES = 1 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024 * 1024;   // 读文件上限
const MAX_RECORDS = 50000000;                        // 记录数上限（防解压炸弹）
const MAX_NAME_BYTES = 2048;                         // UTF-16LE 字节数（NTFS 名 ≤255 字符）
const FLAG_DIR = 1;
const FLAG_SYSFILE = 2;

// 规则表指纹：EXT_CAT 变化会改变分类结果，此时记录快照仍可复用，但结果必须重算。
function rulesFingerprint(categoryMap) {
  const obj = categoryMap || {};
  const parts = Object.keys(obj).sort().map(function (k) { return k + '=' + String(obj[k]); });
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

// ---------- 记录区编解码 ----------
// 两遍扫描 + 一次性预分配：旧实现给每条记录分配一个小 Buffer 再 Buffer.concat，
// 2M 记录 = 约 400 万次分配 + 一次 135MB 拼接（实测 2.1s，占整个保存的一半以上）。
// UTF-16LE 的字节数恒为 2×字符串长度（含孤立代理项），所以第一遍不用真的编码名字。
function encodeRecords(map) {
  const keys = Array.from(map.keys()).sort(function (a, b) { return a - b; });
  let total = 4;
  for (const k of keys) total += 19 + String((map.get(k).name) || '').length * 2;
  const out = Buffer.allocUnsafe(total);
  out.writeUInt32LE(keys.length, 0);
  let off = 4;
  for (const k of keys) {
    const r = map.get(k);
    const name = String(r.name || '');
    const nameBytes = name.length * 2;
    out.writeUInt32LE(k >>> 0, off);
    out.writeUInt32LE((r.parentRef === null || r.parentRef === undefined) ? 0xFFFFFFFF : (r.parentRef >>> 0), off + 4);
    out.writeDoubleLE(Number(r.size) || 0, off + 8);
    out.writeUInt8((r.isDir ? FLAG_DIR : 0) | (r.sysfile ? FLAG_SYSFILE : 0), off + 16);
    out.writeUInt16LE(nameBytes, off + 17);
    out.write(name, off + 19, nameBytes, 'utf16le');
    off += 19 + nameBytes;
  }
  return out;
}

function decodeRecords(buf, expectedCount, opts) {
  const o = opts || {};
  const maxRecords = Number(o.maxRecords) > 0 ? Number(o.maxRecords) : MAX_RECORDS;
  if (!Buffer.isBuffer(buf) || buf.length < 4) return { ok: false, error: '记录区过短' };
  const count = buf.readUInt32LE(0);
  if (count > maxRecords) return { ok: false, error: '记录数异常：' + count };
  if (expectedCount !== undefined && expectedCount !== null && count !== expectedCount) {
    return { ok: false, error: '记录数与头部不一致：' + count + ' != ' + expectedCount };
  }
  const map = new Map();
  let off = 4, prev = -1;
  for (let i = 0; i < count; i++) {
    if (off + 19 > buf.length) return { ok: false, error: '记录区截断 @' + i };
    const recNo = buf.readUInt32LE(off);
    const parentRaw = buf.readUInt32LE(off + 4);
    const size = buf.readDoubleLE(off + 8);
    const flags = buf.readUInt8(off + 16);
    const nameLen = buf.readUInt16LE(off + 17);
    off += 19;
    if (recNo <= prev) return { ok: false, error: '记录号非严格递增：' + recNo };
    prev = recNo;
    if (!Number.isFinite(size) || size < 0) return { ok: false, error: '文件大小非法：' + size };
    if (nameLen === 0 || nameLen > MAX_NAME_BYTES || nameLen % 2 !== 0 || off + nameLen > buf.length) {
      return { ok: false, error: '文件名长度越界：' + nameLen };
    }
    const name = buf.toString('utf16le', off, off + nameLen);
    off += nameLen;
    map.set(recNo, {
      recNo: recNo,
      isDir: !!(flags & FLAG_DIR),
      sysfile: !!(flags & FLAG_SYSFILE),
      name: name,
      parentRef: parentRaw === 0xFFFFFFFF ? null : parentRaw,
      size: size,
      haveSize: true,
    });
  }
  if (off !== buf.length) return { ok: false, error: '记录区有多余字节：' + (buf.length - off) };
  return { ok: true, map: map };
}

// ---------- 快照编解码 ----------
function encodeSnapshot(meta, result, records, opts) {
  const o = opts || {};
  // 默认 level 1：快照是纯加速层，写它不该比被加速的扫描还慢。
  // 实测（D: 2.4M 记录）：level 1 与 level 4 的耗时几乎相同，但 level 1 更省 CPU
  // 抖动；真正的瓶颈是记录区序列化（已改为预分配单缓冲）。
  const level = Number.isInteger(o.level) ? o.level : 1;
  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
  const resultBuf = zlib.deflateSync(Buffer.from(JSON.stringify(result), 'utf8'), { level: level });
  const recBuf = zlib.deflateSync(encodeRecords(records), { level: level });
  const head = Buffer.alloc(16);
  head.write(MAGIC, 0, 'ascii');
  head.writeUInt32LE(FORMAT_VERSION, 8);
  head.writeUInt32LE(metaBuf.length, 12);
  const rlen = Buffer.alloc(4); rlen.writeUInt32LE(resultBuf.length, 0);
  const clen = Buffer.alloc(4); clen.writeUInt32LE(recBuf.length, 0);
  const body = Buffer.concat([head, metaBuf, rlen, resultBuf, clen, recBuf]);
  const sum = crypto.createHash('sha256').update(body).digest();
  return Buffer.concat([body, sum]);
}

// 返回 {ok:true, meta, resultBuf, recordsBuf}（压缩块，按需解压）或 {ok:false, error}
function decodeSnapshot(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16 + 4 + 4 + 32) return { ok: false, error: '缓存文件过短' };
  if (buf.length > MAX_SNAPSHOT_BYTES) return { ok: false, error: '缓存文件过大' };
  if (buf.toString('ascii', 0, 8) !== MAGIC) return { ok: false, error: 'magic 不匹配' };
  const body = buf.subarray(0, buf.length - 32);
  const sum = buf.subarray(buf.length - 32);
  const want = crypto.createHash('sha256').update(body).digest();
  if (!crypto.timingSafeEqual(sum, want)) return { ok: false, error: '校验和不匹配（文件损坏）' };
  const ver = buf.readUInt32LE(8);
  if (ver !== FORMAT_VERSION) return { ok: false, error: '不支持的缓存格式版本：' + ver };
  const metaLen = buf.readUInt32LE(12);
  if (metaLen === 0 || metaLen > MAX_META_BYTES) return { ok: false, error: 'meta 长度异常：' + metaLen };
  let off = 16;
  if (off + metaLen + 8 > body.length) return { ok: false, error: 'meta 越界' };
  let meta;
  try { meta = JSON.parse(buf.toString('utf8', off, off + metaLen)); } catch (e) { return { ok: false, error: 'meta JSON 损坏' }; }
  off += metaLen;
  const v = validateMeta(meta);
  if (v) return { ok: false, error: v };
  const resultLen = buf.readUInt32LE(off); off += 4;
  if (resultLen === 0 || off + resultLen + 4 > body.length) return { ok: false, error: '结果区越界' };
  const resultBuf = buf.subarray(off, off + resultLen);
  off += resultLen;
  const recordsLen = buf.readUInt32LE(off); off += 4;
  if (recordsLen === 0 || off + recordsLen !== body.length) return { ok: false, error: '记录区越界/尾部多余字节' };
  const recordsBuf = buf.subarray(off, off + recordsLen);
  return { ok: true, meta: meta, resultBuf: resultBuf, recordsBuf: recordsBuf };
}

function validateMeta(m) {
  if (!m || typeof m !== 'object') return 'meta 不是对象';
  if (typeof m.drive !== 'string' || !/^[A-Z]:$/.test(m.drive)) return 'meta.drive 非法';
  if (typeof m.volumeSerial !== 'string' || !m.volumeSerial) return 'meta.volumeSerial 非法';
  if (typeof m.journalId !== 'string' || !/^[0-9a-f]+$/.test(m.journalId)) return 'meta.journalId 非法';
  for (const k of ['nextUsn', 'firstUsnAtSave']) {
    if (typeof m[k] !== 'string' || !/^\d+$/.test(m[k])) return 'meta.' + k + ' 必须是十进制字符串';
  }
  for (const k of ['bps', 'spc', 'clusterSize', 'volumeBytes', 'mftOff', 'recordCount']) {
    if (!Number.isFinite(m[k]) || m[k] < 0) return 'meta.' + k + ' 非法';
  }
  if (!Number.isInteger(m.recordCount)) return 'meta.recordCount 必须是整数';
  if (typeof m.rulesFingerprint !== 'string' || !m.rulesFingerprint) return 'meta.rulesFingerprint 非法';
  if (typeof m.updatedAt !== 'string' || !m.updatedAt) return 'meta.updatedAt 非法';
  return null;
}

function inflateResult(snap) {
  try {
    const result = JSON.parse(zlib.inflateSync(snap.resultBuf).toString('utf8'));
    if (!result || typeof result !== 'object') return { ok: false, error: '结果不是对象' };
    return { ok: true, result: result };
  } catch (e) { return { ok: false, error: '结果解压失败：' + (e && e.message) }; }
}

function inflateRecords(snap, opts) {
  let raw;
  try {
    const meta = snap && snap.meta ? snap.meta : {};
    const recordCount = Number.isInteger(meta.recordCount) && meta.recordCount >= 0 ? meta.recordCount : 0;
    // 按声明记录数估算解压上限（评审 P2-2）：4 字节 count 头 + 每条最坏
    // recNo(4)+parentRef(4)+size(8)+flags(1)+nameLen(2)+name(MAX_NAME_BYTES)。
    // 旧实现固定 4GB：损坏/特制的压缩记录区可在解压阶段撑爆内存。
    const maxBytes = Math.min(4 * 1024 * 1024 * 1024, 4 + recordCount * (19 + MAX_NAME_BYTES));
    raw = zlib.inflateSync(snap.recordsBuf, { maxOutputLength: maxBytes });
  } catch (e) { return { ok: false, error: '记录区解压失败：' + (e && e.message) }; }
  const dec = decodeRecords(raw, snap.meta.recordCount, opts);
  if (!dec.ok) return dec;
  return { ok: true, map: dec.map };
}

// 命中路径只解压结果区、不解压记录区（性能前提），因此必须用 meta 交叉校验结果的关键
// 字段（评审 P2-2）：盘符一致、记录数等于 meta.recordCount，且 deriveResult 的不变量
// （文件 + 目录 + 系统文件 === 记录数）成立。返回 null 表示一致；否则返回原因字符串，
// 由调用方回退全量，绝不把可疑快照当事实返回。
function crossCheckHit(meta, result) {
  if (!meta || typeof meta !== 'object') return 'meta 缺失';
  if (!result || typeof result !== 'object') return '结果不是对象';
  const norm = function (d) { return String(d || '').toUpperCase(); };
  if (norm(result.drive) !== norm(meta.drive)) return '结果盘符与 meta 不一致：' + String(result.drive) + ' != ' + String(meta.drive);
  const s = result.summary;
  if (!s || typeof s !== 'object') return '结果缺少 summary';
  const rc = Number(meta.recordCount);
  if (!Number.isInteger(rc) || rc < 0) return 'meta.recordCount 非法';
  if (Number(s.mftRecords) !== rc) return '结果记录数与 meta 不一致：' + s.mftRecords + ' != ' + rc;
  const counted = Number(s.totalFiles) + Number(s.totalDirs) + Number(s.sysFiles);
  if (!Number.isFinite(counted) || counted !== rc) return '结果分类计数与记录数不一致：' + counted + ' != ' + rc;
  return null;
}

// ---------- 磁盘读写 ----------
function loadSnapshot(file) {
  if (!file) return { ok: false, error: '未指定缓存文件' };
  let buf;
  try {
    const st = fs.statSync(file);
    if (st.size > MAX_SNAPSHOT_BYTES) return { ok: false, error: '缓存文件过大' };
    buf = fs.readFileSync(file);
  } catch (e) {
    return { ok: false, error: e && e.code === 'ENOENT' ? '无缓存' : ('读取缓存失败：' + (e && e.message)) };
  }
  return decodeSnapshot(buf);
}

// 原子写：同目录临时文件 + fsync + rename（statefile 单源）。失败不抛异常。
function saveSnapshot(file, buf) {
  if (!file) return { ok: false, error: '未指定缓存文件' };
  try { return statefile.atomicWriteFileSync(file, buf); }
  catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
}

// ---------- 失效判定（纯函数） ----------
// 返回 {mode:'hit'} | {mode:'incremental', reason, startUsn, endUsn} | {mode:'full', reason}
function planUpdate(input) {
  const meta = input && input.meta;
  const journal = input && input.journal;
  const g = (input && input.geometry) || {};
  const serial = input && input.volumeSerial;
  const fp = input && input.rulesFingerprint;
  if (!meta) return { mode: 'full', reason: 'no-snapshot' };
  if (!journal || journal.ok !== true) return { mode: 'full', reason: 'usn-unavailable' };
  if (String(meta.drive) !== String(g.drive)) return { mode: 'full', reason: 'drive-changed' };
  if (String(meta.volumeSerial) !== String(serial)) return { mode: 'full', reason: 'volume-serial-changed' };
  const geomKeys = ['bps', 'spc', 'clusterSize', 'volumeBytes', 'mftOff'];
  for (const k of geomKeys) {
    if (Number(meta[k]) !== Number(g[k])) return { mode: 'full', reason: 'geometry-changed:' + k };
  }
  if (String(meta.journalId) !== String(journal.journalId)) return { mode: 'full', reason: 'journal-id-changed' };
  const cached = asBig(meta.nextUsn);
  const next = asBig(journal.nextUsn);
  const first = asBig(journal.firstUsn);
  const low = asBig(journal.lowestValidUsn);
  if (cached === null || next === null || first === null || low === null) return { mode: 'full', reason: 'journal-values-invalid' };
  if (cached > next) return { mode: 'full', reason: 'checkpoint-ahead-of-journal' };
  if (cached < low || cached < first) return { mode: 'full', reason: 'journal-wrapped' };
  if (cached === next) {
    if (String(meta.rulesFingerprint) === String(fp)) return { mode: 'hit' };
    return { mode: 'incremental', reason: 'rules-changed', startUsn: cached.toString(10), endUsn: next.toString(10) };
  }
  return { mode: 'incremental', reason: 'changes', startUsn: cached.toString(10), endUsn: next.toString(10) };
}

function asBig(v) {
  try { return BigInt(v); } catch (e) { return null; }
}

// ---------- 应用脏记录（纯函数） ----------
// readRecord(recNo) 必须返回：
//   {record}  已解析的 MFT 记录（record.recNo 必须等于 recNo）
//   null      该槽位不存在/已释放（从快照删除）
//   {error}   读失败（保守起见上层回退全量）
// 每条记录之间检查 shouldCancel（长任务必须可取消）。
function applyDirty(map, dirtyRecNos, readRecord, opts) {
  const o = opts || {};
  const shouldCancel = typeof o.shouldCancel === 'function' ? o.shouldCancel : null;
  let n = 0, applied = 0, deleted = 0;
  for (const rno of dirtyRecNos) {
    if (shouldCancel && (n++ % 256 === 0) && shouldCancel()) {
      const e = new Error('CANCELLED'); e.code = 'CANCELLED'; throw e;
    }
    const r = readRecord(rno);
    if (r && r.error) return { ok: false, reason: 'record-read-failed:' + rno + ':' + r.error };
    if (!r) { if (map.delete(rno)) deleted++; continue; }
    if (Number(r.recNo) !== Number(rno)) return { ok: false, reason: 'record-number-mismatch:' + rno + '!=' + r.recNo };
    map.set(rno, r);
    applied++;
  }
  return { ok: true, applied: applied, deleted: deleted };
}

module.exports = {
  MAGIC: MAGIC,
  FORMAT_VERSION: FORMAT_VERSION,
  rulesFingerprint: rulesFingerprint,
  encodeRecords: encodeRecords,
  decodeRecords: decodeRecords,
  encodeSnapshot: encodeSnapshot,
  decodeSnapshot: decodeSnapshot,
  validateMeta: validateMeta,
  inflateResult: inflateResult,
  inflateRecords: inflateRecords,
  crossCheckHit: crossCheckHit,
  loadSnapshot: loadSnapshot,
  saveSnapshot: saveSnapshot,
  planUpdate: planUpdate,
  applyDirty: applyDirty,
};
