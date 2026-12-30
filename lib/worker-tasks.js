// lib/worker-tasks.js — 内部子进程任务表（T-03 执行隔离）
//
// 为什么用子进程而不是重构 engine-core 为实例化上下文：
//   · 现有长任务（相似图片、MFT、配额、健康、查重扫描）大多是同步循环/同步
//     spawnSync，跑在 serve/MCP 进程里会阻塞事件循环；子进程天然隔离事件循环、
//     崩溃域与超时/取消边界，也复用已有的 SEA 自我调用机制（--internal-scan）。
//   · 任务表必须是显式静态 allowlist + 字面量 require：SEA/esbuild 才能把所有
//     依赖打进单文件 exe；绝不能按 argv 动态 require 任意模块。
//
// 安全边界：只读任务可被后台调度并在超时/取消时终止；mutating 任务
// （clean/organize/dedup-hardlink/rollback）只能在请求内 await，不可取消、不可硬杀。
'use strict';
const drivesLib = require('./drives.js');
const similarLib = require('./similar-images.js');
const mftLib = require('./mftscan.js');
const quotaLib = require('./quota.js');
const healthLib = require('./health.js');
const dedupLib = require('./dedup.js');
const cleanLib = require('./clean.js');
const organizeLib = require('./organize.js');
const auditLib = require('./audit.js');
const odditiesLib = require('./oddities.js');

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
    run: async function (args, ctx) {
      const roots = Array.isArray(args.roots) ? args.roots : (args.roots ? [args.roots] : []);
      return similarLib.scan(roots, {
        threshold: args.threshold,
        minBytes: args.minBytes,
        maxFiles: args.maxFiles,
        maxFileBytes: args.maxFileBytes,
        maxPixels: args.maxPixels,
        // ctx 必须来自参数：旧实现签名漏了 ctx，进度回调一触发就是 ReferenceError。
        onProgress: function (p) { if (ctx && typeof ctx.progress === 'function') ctx.progress(p); },
      });
    },
  },
  // 问题文件（只读）：空文件/不可读/失效链接；可取消，达到上限即停止遍历
  oddities: {
    readOnly: true,
    run: async function (args, ctx) {
      const roots = Array.isArray(args.roots) ? args.roots : (args.roots ? [args.roots] : []);
      return odditiesLib.scan(roots, {
        maxItems: args.maxItems,
        maxFiles: args.maxFiles,
        maxMs: args.maxMs,
        minAgeDays: args.minAgeDays,
        shouldCancel: ctx.isCancelled,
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
      const r = mftLib.scan(drive, {
        shouldCancel: ctx.isCancelled,
        onProgress: function (p) { ctx.progress(p); },
        // 增量缓存：默认开启；refresh 强制全量重读（--refresh / MCP refresh:true / GUI 复选项）。
        refresh: args.refresh === true,
        cache: args.cache !== false,
      });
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
        cache: r.cache || null,
        runlistTruncated: r.runlistTruncated === true ? true : undefined,
        warnings: Array.isArray(r.warnings) && r.warnings.length ? r.warnings : undefined,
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
      const r = quotaLib.analyze(drive, {
        shouldCancel: ctx.isCancelled,
        onProgress: function (p) { ctx.progress(p); },
        refresh: args.refresh === true,
        cache: args.cache !== false,
      });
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
        cache: r.cache || null,
        runlistTruncated: r.runlistTruncated === true ? true : undefined,
        warnings: Array.isArray(r.warnings) && r.warnings.length ? r.warnings : undefined,
      };
    },
  },
  // SMART/SSD 健康检查（只读；内部 powershell 最长 60s）
  healthCheck: {
    readOnly: true,
    run: async function (args, ctx) {
      ctx.progress({ phase: 'health', done: 0 });
      const r = healthLib.check();
      ctx.progress({ phase: 'health', done: 1 });
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || '健康检查失败' };
      return { ok: true, disks: r.disks || [], trend: r.trend || null, file: r.file };
    },
  },
  // 重复文件扫描阶段（只读；hardlink/rollback 见下方 mutating 任务）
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

  // ---------- mutating（不可硬杀；仅在请求内 await，不进入后台 disk_job） ----------
  // 清理（validate + execute，含 dry-run）。父进程已做参数/报告校验，这里再次 validate 是防御。
  clean: {
    readOnly: false,
    run: async function (args, ctx) {
      const type = String(args.type || '');
      const paths = Array.isArray(args.paths) ? args.paths : [];
      const rep = auditLib.readJson(args.reportPath ? String(args.reportPath) : auditLib.reportFile());
      // P1-3：清空回收站不依赖扫描报告（clean.validate / MCP handler / serve 都允许无报告），
      // worker 此前无条件要求报告导致 MCP/GUI 的「无报告清空回收站」必失败。
      if (!rep && type !== 'recycle-bin') return { ok: false, error: '未找到扫描报告（请先运行 scan）' };
      ctx.progress({ phase: 'clean', type: type, done: 0 });
      // v0.19：沿用父进程算好的 cutoffMs（不再在 worker 里 Date.now() 重算年龄阈值）；
      // 输入已是父进程计划中的本批路径（≤500），worker 只做白名单/guard 复核与执行。
      // B 整改：父进程传入 expectedPlanId（父进程预览/确认时算出的计划指纹）与原始输入路径；
      // worker 在子进程重新读取报告并构建计划，指纹不一致（报告/候选/对象已变）即拒绝，不写。
      const opts = {};
      if (args.olderThan) opts.olderThan = String(args.olderThan);
      if (typeof args.cutoffMs === 'number' && Number.isFinite(args.cutoffMs)) opts.cutoffMs = args.cutoffMs;
      if (args.cursor !== undefined && args.cursor !== null && args.cursor !== '') opts.cursor = String(args.cursor);
      if (args.expectedPlanId) {
        const inputPaths = Array.isArray(args.inputPaths) ? args.inputPaths : paths;
        const pv = cleanLib.buildPlan(type, inputPaths, rep, opts);
        if (!pv.ok) return pv;
        if (pv.planId !== String(args.expectedPlanId)) {
          return { ok: false, code: 'PLAN_STALE', error: '报告或候选在预览后发生变化（计划指纹不一致），需要重新预览后再执行' };
        }
      }
      const hasOpts = opts.olderThan || opts.cutoffMs !== undefined || opts.cursor !== undefined;
      const r = await cleanLib.execute(type, paths, rep, args.dryRun !== false, hasOpts ? opts : undefined);
      ctx.progress({ phase: 'clean', type: type, done: 1 });
      return r;
    },
  },
  // 硬链接合并（逐组持久化回滚记录）；审计由父进程按返回的 victims 写。
  dedupHardlink: {
    readOnly: false,
    run: async function (args, ctx) {
      const groups = Array.isArray(args.groups) ? args.groups : [];
      let hardlinked = 0, failed = 0, refused = 0;
      const victims = [];
      const warnings = [];
      ctx.progress({ phase: 'hardlink', done: 0, total: groups.length });
      dedupLib.hardlinkGroupsPersisting(groups, function (rs) {
        for (const x of rs) {
          if (x.action === 'hardlink') {
            hardlinked++; victims.push(x.to);
            // D 整改：回滚映射写入失败（dedup.js 标在 x.warning）必须透出给调用方，
            // 旧实现只统计 hardlinked/victims，把“无法回滚”静默吞掉。
            if (x.warning) warnings.push({ path: x.to, warning: x.warning });
          }
          else if (x.action === 'refused') refused++;
          else if (x.action === 'fail') failed++;
        }
        ctx.progress({ phase: 'hardlink', done: hardlinked + failed + refused, total: groups.length });
      });
      const out = { ok: true, hardlinked: hardlinked, failed: failed, refused: refused, victims: victims };
      if (warnings.length) {
        out.warnings = warnings.slice(0, 50);
        out.mapWriteFailed = warnings.length;
      }
      return out;
    },
  },
  // 硬链接回滚；dedup-map 的移除由父进程在锁内完成（保持单一落点）。
  dedupRollback: {
    readOnly: false,
    run: async function (args, ctx) {
      const entries = Array.isArray(args.entries) ? args.entries : [];
      ctx.progress({ phase: 'rollback', done: 0, total: entries.length });
      const rr = dedupLib.rollbackHardlinks(entries);
      const okPaths = [];
      const failedList = [];
      for (const x of rr) {
        if (x.action === 'restored') okPaths.push(String(x.path).toLowerCase());
        else failedList.push(x);
      }
      ctx.progress({ phase: 'rollback', done: rr.length, total: entries.length });
      return { ok: true, restored: okPaths.length, failed: failedList.length, failedList: failedList, okPaths: okPaths, paths: rr.map(function (x) { return x.path; }) };
    },
  },
  // 整理执行（真实移动）；计划项与扫描根由父进程校验后传入。
  organizeApply: {
    readOnly: false,
    run: async function (args, ctx) {
      const items = Array.isArray(args.items) ? args.items : [];
      const roots = Array.isArray(args.roots) ? args.roots : [];
      ctx.progress({ phase: 'organize-apply', done: 0, total: items.length });
      const r = await organizeLib.apply(items, { roots: roots, dryRun: false });
      ctx.progress({ phase: 'organize-apply', done: items.length, total: items.length });
      return r;
    },
  },
  // 整理回滚（最后一批，含快捷方式还原）。expectBatch 由父进程在预览后传入，
  // 防止预览与执行之间最后一批被改写（与 MCP 的 token 绑定同义）。
  organizeRollback: {
    readOnly: false,
    run: async function (args) {
      return organizeLib.rollback({ dryRun: false, expectBatch: args.expectBatch });
    },
  },
};

function listKinds() { return Object.keys(TASKS); }
// 面向 disk_job / 后台任务的“可后台执行”清单：只读任务。
// mutating（clean/dedupHardlink/...）只能在请求内 await，不可后台、不可取消。
function listReadOnlyKinds() { return Object.keys(TASKS).filter(function (k) { return TASKS[k].readOnly; }); }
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

module.exports = { TASKS, listKinds, listReadOnlyKinds, getTask, isReadOnly, runInternal };
