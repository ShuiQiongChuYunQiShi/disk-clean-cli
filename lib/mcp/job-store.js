// lib/mcp/job-store.js — MCP 后台任务持久化（R3 / L2 后半）
//
// 目的：`disk_job` 的任务元数据/结果落盘到 `~/.disk-clean/jobs/<jobId>.json`，
// 父进程（MCP server）重启后仍可查询已完成任务与中断原因，并按 TTL 清理旧记录。
//
// 边界：
//   · 仅持久化只读后台任务的结果记录；不持久化确认 token、不跨进程恢复正在运行的子进程；
//   · 运行中的任务被服务重启打断 → 由 TaskRegistry 启动扫描如实标为 failed/interrupted；
//   · 文件名使用严格安全字符白名单（拒绝 .. / 路径分隔符），写入走 statefile 原子写；
//   · 这是本工具自己的缓存/状态文件，损坏条目跳过（不删除），过期条目由 pruneExpired 清理。
'use strict';
const fs = require('fs');
const path = require('path');
const statefile = require('../statefile.js');

function safeId(id) {
  return (typeof id === 'string' && /^[A-Za-z0-9._-]+$/.test(id) && id !== '.' && id !== '..') ? id : null;
}

function validRecord(r) {
  if (!r || typeof r !== 'object') return false;
  if (!safeId(r.jobId)) return false;
  if (typeof r.kind !== 'string' || !r.kind) return false;
  if (['running', 'done', 'cancelled', 'failed'].indexOf(r.state) < 0) return false;
  if (typeof r.startedAt !== 'string' || !r.startedAt) return false;
  return true;
}

class JobStore {
  constructor(opts) {
    const o = opts || {};
    this.dir = o.dir || '';
  }
  ensureDir() {
    if (!this.dir) return false;
    try { fs.mkdirSync(this.dir, { recursive: true }); return true; }
    catch (e) { return false; }
  }
  fileFor(id) {
    const s = safeId(id);
    return (s && this.dir) ? path.join(this.dir, s + '.json') : null;
  }
  save(record) {
    try {
      const f = this.fileFor(record && record.jobId);
      if (!f) return { ok: false, error: '非法 jobId' };
      if (!this.ensureDir()) return { ok: false, error: '无法创建任务目录：' + this.dir };
      const w = statefile.atomicWriteJson(f, record);
      return w.ok ? { ok: true, file: f } : { ok: false, error: w.error };
    } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  }
  loadAll() {
    const out = [];
    let skipped = 0;
    let names = [];
    try { names = fs.readdirSync(this.dir); }
    catch (e) { return { records: out, skipped: skipped, missing: true }; }
    for (const name of names) {
      if (!/\.json$/i.test(name)) continue;
      const base = name.replace(/\.json$/i, '');
      const id = safeId(base);
      if (!id) { skipped++; continue; }
      let rec;
      try { rec = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')); }
      catch (e) { skipped++; continue; }
      if (!validRecord(rec) || rec.jobId !== id) { skipped++; continue; }
      out.push(rec);
    }
    return { records: out, skipped: skipped };
  }
  remove(id) {
    const f = this.fileFor(id);
    if (!f) return false;
    try { fs.unlinkSync(f); return true; }
    catch (e) { return !!(e && e.code === 'ENOENT'); }
  }
  // 清理超过 ttlMs 的记录（done 以 finishedAt 计，running 以 startedAt 计）。
  pruneExpired(ttlMs, now) {
    const base = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : 0;
    let removed = 0;
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch (e) { return { ok: true, removed: 0 }; }
    for (const name of names) {
      if (!/\.json$/i.test(name)) continue;
      const full = path.join(this.dir, name);
      let rec;
      try { rec = JSON.parse(fs.readFileSync(full, 'utf8')); } catch (e) { continue; }
      const ts = (rec && rec.done && rec.finishedAt) ? Date.parse(rec.finishedAt) : Date.parse(rec && rec.startedAt);
      if (!Number.isFinite(ts)) continue;
      if (base - ts > ttl) {
        try { fs.unlinkSync(full); removed++; } catch (e) { /* ignore */ }
      }
    }
    return { ok: true, removed: removed };
  }
}

module.exports = { JobStore, safeId, validRecord };
