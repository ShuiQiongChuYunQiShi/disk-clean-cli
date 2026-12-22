// lib/worker-tasks.js — 内部子进程任务表（T-03 执行隔离）
//
// 为什么用子进程而不是重构 engine-core 为实例化上下文：
//   · 现有长任务（相似图片、MFT、配额、健康、查重扫描）大多是同步循环/同步
//     spawnSync，跑在 serve/MCP 进程里会阻塞事件循环；子进程天然隔离事件循环、
//     崩溃域与超时/取消边界，也复用已有的 SEA 自我调用机制（--internal-scan）。
//   · 任务表必须是显式静态 allowlist + 字面量 require：SEA/esbuild 才能把所有
//     依赖打进单文件 exe；绝不能按 argv 动态 require 任意模块。
//
// 安全边界：本文件只登记**只读**任务（不移动/删除用户文件）；mutating 任务
// （clean/organize/dedup-hardlink/rollback/recycle-restore/schedule）仍留在主进程，
// 不通过后台 worker 暴露，避免被硬杀在写操作中途。
'use strict';
const drivesLib = require('./drives.js');
const similarLib = require('./similar-images.js');
const mftLib = require('./mftscan.js');
const quotaLib = require('./quota.js');
const healthLib = require('./health.js');
const dedupLib = require('./dedup.js');

function normCancelError(r) {
  if (r && /CANCELLED/i.test(String(r.error || ''))) {
    return { ok: false, cancelled: true, error: '任务已取消' };
  }
  return null;
}

const TASKS = {
  // 相似图片（只读）：返回 similar.scan 原始结果（含 skipped/groups 等）
  similar: {
    readOnly: true,
    run: async function (args) {
      const roots = Array.isArray(args.roots) ? args.roots : (args.roots ? [args.roots] : []);
      return similarLib.scan(roots, {
        threshold: args.threshold,
        minBytes: args.minBytes,
        maxFiles: args.maxFiles,
        maxFileBytes: args.maxFileBytes,
        maxPixels: args.maxPixels,
      });
    },
  },
  // MFT 直读（只读；需管理员+NTFS；结果由调用方裁剪）
  mftscan: {
    readOnly: true,
    run: async function (args, ctx) {
      const raw = String(args.drive || '');
      const m = /^([a-zA-Z]):$/.exec(raw);
      if (!m) return { ok: false, error: '无效盘符: ' + raw };
      const drive = m[1].toUpperCase() + ':';
      if (ctx.isCancelled()) return { ok: false, cancelled: true, error: '任务已取消' };
      const r = mftLib.scan(drive, { shouldCancel: ctx.isCancelled });
      if (!r || !r.ok) {
        const c = normCancelError(r);
        if (c) return c;
        return { ok: false, error: (r && r.error) || 'MFT 扫描失败' };
      }
      return {
        ok: true,
        drive: r.drive || drive,
        elapsedMs: r.elapsedMs,
        summary: r.summary,
        category: r.category || [],
        extTop: r.extTop || [],
        topDirs: r.topDirs || [],
        topFiles: r.topFiles || [],
      };
    },
  },
  // 配额分析（只读；基于 MFT 目录聚合）
  quota: {
    readOnly: true,
    run: async function (args, ctx) {
      const raw = String(args.drive || '');
      const m = /^([a-zA-Z]):$/.exec(raw);
      if (!m) return { ok: false, error: '无效盘符: ' + raw };
      const drive = m[1].toUpperCase() + ':';
      if (ctx.isCancelled()) return { ok: false, cancelled: true, error: '任务已取消' };
      const r = quotaLib.analyze(drive, { shouldCancel: ctx.isCancelled });
      if (!r || !r.ok) {
        const c = normCancelError(r);
        if (c) return c;
        return { ok: false, error: (r && r.error) || '配额分析失败' };
      }
      return {
        ok: true,
        drive: r.drive || drive,
        users: r.users || [],
        systemBytes: r.systemBytes || 0,
        mftRecords: r.mftRecords,
        elapsedMs: r.elapsedMs,
      };
    },
  },
  // SMART/SSD 健康检查（只读；内部 powershell 最长 60s）
  healthCheck: {
    readOnly: true,
    run: async function () {
      const r = healthLib.check();
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || '健康检查失败' };
      return { ok: true, disks: r.disks || [], trend: r.trend || null, file: r.file };
    },
  },
  // 重复文件扫描阶段（只读；hardlink/rollback 仍在主进程执行）
  dedupScan: {
    readOnly: true,
    run: async function (args) {
      const roots = Array.isArray(args.roots) ? args.roots : (args.roots ? [args.roots] : []);
      const normalized = roots.filter(Boolean).map(function (r) { return drivesLib.normalizeRoot(r); }).filter(Boolean);
      if (!normalized.length) return { ok: false, error: '未指定扫描范围' };
      const r = await dedupLib.scan(normalized, { minBytes: args.minBytes });
      return r;
    },
  },
};

function listKinds() { return Object.keys(TASKS); }
function getTask(name) {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(TASKS, name)) return null;
  return TASKS[name];
}
function isReadOnly(name) { const t = getTask(name); return !!(t && t.readOnly); }

async function runInternal(name, request, ctx) {
  const task = getTask(name);
  if (!task) {
    const e = new Error('未知内部任务: ' + String(name));
    e.code = 'UNKNOWN_TASK';
    throw e;
  }
  const args = (request && request.args && typeof request.args === 'object' && !Array.isArray(request.args)) ? request.args : {};
  if (ctx.isCancelled()) return { ok: false, cancelled: true, error: '任务已取消' };
  const out = await task.run(args, ctx);
  return (out && typeof out === 'object') ? out : { ok: true, result: out };
}

module.exports = { TASKS, listKinds, getTask, isReadOnly, runInternal };
