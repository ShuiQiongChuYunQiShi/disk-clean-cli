// lib/audit.js — 审计日志（JSONL，追加写）
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const statefile = require('./statefile.js');

function dskDir() {
  const d = path.join(os.homedir(), '.disk-clean');
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* ignore */ }
  return d;
}
function auditFile() { return path.join(dskDir(), 'audit.jsonl') }
function mapFile() { return path.join(dskDir(), 'organize-map.json') }
function reportFile() { return path.join(dskDir(), 'report.json') }
function mdFile() { return path.join(dskDir(), 'report.md') }
function fixFile() { return path.join(dskDir(), 'fix-shortcuts.json') }
function restoreFile() { return path.join(dskDir(), 'restore-shortcuts.json') }
function planFile() { return path.join(dskDir(), 'organize-plan.json') }
function dedupMapFile() { return path.join(dskDir(), 'dedup-map.json') }
// T3：报告历史目录。此前 lib/schedule.js 自己写了一份同样的路径计算——
// 「同一个目录两处定义」正是这类不一致反复发生的来源，所以统一到这里。
function reportsDir() { return path.join(dskDir(), 'reports') }
// 扫描缓存目录（版本 L）：MFT 派生扫描的增量快照。CLI/MCP/serve 共用同一路径定义，
// 避免三面各拼一份（与 reportsDir 同理）。缓存只是加速层：删掉它只会让下次全量重扫。
function cacheDir() { return path.join(dskDir(), 'cache') }
// MCP 后台任务持久化目录（R3）：disk_job 的任务记录/结果落盘，父进程重启后可查询与 TTL 清理。
function jobsDir() { return path.join(dskDir(), 'jobs') }
function mftCacheFile(drive) {
  const d = String(drive || '').replace(/[^A-Za-z]/g, '').toUpperCase() || 'X';
  return path.join(cacheDir(), 'mft-' + d + '.cache');
}
// 报告历史的保留份数（retention.reports）。惰性读配置：改完立即生效，
// 与 maxAuditLines() 同样的处理方式；非法值回落默认值而不是当场崩掉。
const DEFAULT_MAX_REPORTS = 30;
function maxReports() {
  try {
    const v = require('./config.js').load().retention.reports;
    if (typeof v === 'number' && isFinite(v) && v >= 0) return Math.floor(v);
  } catch (e) { /* 配置读取失败就用默认值 */ }
  return DEFAULT_MAX_REPORTS;
}

function appendAudit(entry) {
  try {
    const f = auditFile();
    const line = JSON.stringify(entry) + '\n';
    // 追加与轮转必须在同一把锁里：旧实现边追加边整文件覆盖轮转，
    // 并发进程追加的条目会被另一进程的轮转写回覆盖掉。
    try {
      statefile.withLockSync(f, function () {
        ensureDir(f);
        fs.appendFileSync(f, line, 'utf8');
        rotateAuditIfNeededLocked(Buffer.byteLength(line, 'utf8'));
      });
    } catch (e) {
      // 锁不可用（如极端权限/占用）时仍尽量留下审计行；轮转交给下次成功加锁。
      // 若连追加也失败（目录不可写/文件被占用）则向上报告失败，让调用方如实告知用户。
      ensureDir(f);
      fs.appendFileSync(f, line, 'utf8');
    }
    return true;
  } catch (e) { /* 审计失败不中止主流程，但返回 false 供调用方标记 auditFailed */ return false; }
}
function ensureDir(file) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (e) { /* ignore */ }
}

// 轮转：超过上限时只保留最近一半（防无限增长）
// v0.7.0（v7-6）：此前这里硬编码 2000，而 config.js 的 `retention.auditLines`
// 默认 5000 —— 该配置项永远不生效（写了没人读）。现改为惰性读取 config：
// 惰性 require 而非顶层 require，既避免 audit ← config 的模块环，
// 也让"改完配置立刻生效"不需要重启进程。读不到/非法时回落到 2000。
const DEFAULT_MAX_AUDIT_LINES = 2000;
function maxAuditLines() {
  let n = 0;
  try {
    const cfg = require('./config.js').load();
    n = cfg && cfg.retention ? Number(cfg.retention.auditLines) : 0;
  } catch (e) { n = 0; }
  return (Number.isFinite(n) && n > 0) ? Math.floor(n) : DEFAULT_MAX_AUDIT_LINES;
}
let lastRotateSize = -1;
// 轮转状态缓存（评审 P2-6）：旧实现每次 appendAudit 都 fs.statSync(audit.jsonl)。
// 本进程内追加的字节数已知，未到阈值前无需每次 stat；每 64 次或越过阈值时以真实
// stat 校准（其它进程可能同时在追加；缓存只做乐观加速，绝不在未确认前跳过轮转判断）。
const auditRotateCache = { file: '', size: -1, lastRotateSize: -1, sinceCheck: 0 };
const ROTATE_CHECK_EVERY = 64;
// 调用方必须已持有 audit.jsonl 的锁（appendAudit 内部）。轮转用原子写：
// 旧实现直接 writeFileSync 覆盖，崩溃或并发读取会看到半截文件。
// 2026-12-22：阈值按 auditLines 动态缩放（min(512KB, max(1KB, limit*256))），
// 小配置（如 auditLines=10）不再等文件涨到 512KB 才生效；同大小不重复读整个文件。
function auditRotateThreshold(limit) {
  return Math.max(1024, Math.min(512 * 1024, Math.max(1, limit) * 256));
}
function rotateAuditIfNeededLocked(addedBytes) {
  try {
    const f = auditFile();
    const limit = maxAuditLines();
    const threshold = auditRotateThreshold(limit);
    const added = Number.isFinite(addedBytes) ? addedBytes : 0;
    const cacheHit = auditRotateCache.file === f && auditRotateCache.size >= 0;
    const nextSize = cacheHit ? auditRotateCache.size + added : -1;
    // 快路径：连续追加、缓存明确低于阈值且未到周期校准 → 不 stat。
    if (cacheHit && nextSize < threshold && auditRotateCache.sinceCheck < ROTATE_CHECK_EVERY) {
      auditRotateCache.size = nextSize;
      auditRotateCache.sinceCheck++;
      return;
    }
    const st = fs.statSync(f);
    auditRotateCache.file = f;
    auditRotateCache.size = st.size;
    auditRotateCache.sinceCheck = 0;
    if (st.size < threshold) return;
    if (st.size === lastRotateSize) return;
    lastRotateSize = st.size;
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    if (lines.length <= limit) return;
    const keep = Math.max(1, Math.floor(limit / 2));
    const kept = lines.slice(-keep).join('\n') + '\n';
    statefile.atomicWriteFileSync(f, kept);
    if (auditRotateCache.file === f) auditRotateCache.size = Buffer.byteLength(kept, 'utf8');
  } catch (e) { /* 轮转失败不中止 */ }
}

function readAudit() {
  try {
    const raw = fs.readFileSync(auditFile(), 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    return lines.map(function(l) {
      try { return JSON.parse(l); } catch (e) { return null; }
    }).filter(Boolean);
  } catch (e) { return []; }
}

function readJson(p) {
  try {
    // T3：报告历史以 .json.gz 归档。磁盘清理工具不该为了存历史自己吃掉几百 MB，
    // 而报告内容（大量重复的路径字符串）压缩率很高，所以归档用 gzip。
    // 读懂归档是读取端的责任，调用方不必区分是不是压缩文件。
    if (/\.gz$/i.test(p)) {
      return JSON.parse(require('zlib').gunzipSync(fs.readFileSync(p)).toString('utf8'));
    }
    let raw = fs.readFileSync(p, 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1); // 容忍 PowerShell 写入的 UTF-8 BOM
    return JSON.parse(raw);
  } catch (e) { return null; }
}
function writeJson(p, v) {
  // 原子写（同目录临时文件 + fsync + rename 重试）：dedup-map 每组硬链接后都会落盘，
  // 中途崩溃若留下半截 JSON，readJson 会静默返回 null，之前的回滚记录就全丢了。
  const r = statefile.atomicWriteJson(p, v);
  return !!r.ok;
}

module.exports = {
  dskDir, auditFile, mapFile, reportFile, mdFile, fixFile, restoreFile, planFile, dedupMapFile, reportsDir,
  cacheDir, mftCacheFile, jobsDir,
  appendAudit, readAudit, readJson, writeJson,
  maxAuditLines, DEFAULT_MAX_AUDIT_LINES, maxReports, DEFAULT_MAX_REPORTS,
};
