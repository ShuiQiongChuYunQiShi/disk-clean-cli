// lib/config.js — 规则配置文件（~/.disk-clean/config.json）
// 支持：exclude 白名单 / 黑名单 / 阈值 / 保留策略 / 自定义垃圾规则 / 整理映射
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const statefile = require('./statefile.js');

const DEFAULT_CONFIG = {
  // 注：此处曾有 `version: 1` 字段，但没有任何代码读取它。它不只是死字段，还是
  // 一个**同名混淆源**——与应用版本号（lib/version.js 的 VERSION）同名，容易让人
  // 以为改它能改版本号。按本仓库原则（要么实现、要么删掉）删除；用户已有配置文件
  // 里残留的 version 字段会被 deepMerge 原样保留，不影响读取。
  // 永不清理/移动的路径（前缀匹配，大小写不敏感）
  exclude: [],
  // 注：曾有 `blacklist`（"强制清理候选"）字段，但它从未被任何引擎代码读取——
  // 只在 MCP 工具描述里被当成已有功能对外承诺，属于对调用方（尤其是 AI）的假承诺。
  // 已于 v0.7.0 移除（本仓库一贯原则：要么实现，要么从描述里删掉）。
  // 阈值
  thresholds: {
    looseMinBytes: 100 * 1024 * 1024,   // 散落目录最小字节（默认 100MB）
    looseMinDays: 30,                    // 散落目录修改距今天数
    staleMinBytes: 500 * 1024 * 1024,   // 陈旧大文件最小字节
    staleMinDays: 730,                   // 陈旧阈值天数
    dupMinBytes: 1 * 1024 * 1024,       // 重复文件最小字节
    oldMinBytes: 50 * 1024 * 1024,      // 老旧文件最小字节（v0.12）
    oldMinDays: 365,                     // 老旧文件阈值天数（v0.12）
  },
  // 保留策略
  retention: {
    auditLines: 5000,   // 审计日志最大行数（超限截断）
    reports: 30,        // 报告历史的保留份数（v0.7.1 起真的生效，见 lib/report.js 的 archive）
  },
  // 扫描选项
  scan: {
    mftPrepass: true,   // 单盘符根扫描默认先做 MFT 概览（需管理员+NTFS；失败自动降级到纯 walk）
  },
  // 注：曾有 `junkRules`（自定义垃圾规则）与 `organizeRules`（自定义整理映射）两个字段。
  // 它们与 v0.7.0 移除的 `blacklist` 是同一类问题：从未被任何引擎代码读取，
  // 却在 MCP 工具描述里被当成已有功能对外承诺（v0.7.0 那次只逐项处理了 blacklist，
  // 这两个漏网，于是同一版又承诺了一遍）。
  // 现按本仓库原则（要么实现、要么从描述里删掉）删除。要做"用户自定义规则"，
  // 得先把匹配语义、与内置规则的优先级冲突想清楚，属于产品批次（见 PRODUCT-REVIEW 的 T6）。
};

function configPath() {
  return path.join(os.homedir(), '.disk-clean', 'config.json');
}

function deepMerge(base, extra) {
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  if (!extra || typeof extra !== 'object') return out;
  for (const k of Object.keys(extra)) {
    // 原型键绝不能参与合并：out['__proto__'] = v 会改写原型而不是数据。
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const v = extra[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

// setKey(cfg, key, rawValue) -> { ok, config, key, value } | { ok:false, error }
// 只允许改 DEFAULT_CONFIG 已声明的标量叶子：schema 之外、数组/对象、原型键一律拒绝。
// 旧实现是通用 JSON path setter，MCP 客户端可以写入任意键并落盘。
const FORBIDDEN_KEY_SEGS = ['__proto__', 'constructor', 'prototype'];
function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
function setKey(cfg, key, rawValue) {
  const parts = String(key || '').split('.').filter(Boolean);
  if (!parts.length) return { ok: false, error: '缺少配置键' };
  for (const p of parts) {
    if (FORBIDDEN_KEY_SEGS.indexOf(p) >= 0) return { ok: false, error: '不允许的配置键段：' + p };
  }
  let def = DEFAULT_CONFIG;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!def || typeof def !== 'object' || !hasOwn(def, parts[i])) return { ok: false, error: '未知配置项：' + key };
    def = def[parts[i]];
  }
  const last = parts[parts.length - 1];
  if (!def || typeof def !== 'object' || !hasOwn(def, last)) return { ok: false, error: '未知配置项：' + key };
  const defVal = def[last];
  let value = rawValue;
  if (typeof defVal === 'number') {
    const n = Number(rawValue);
    if (rawValue === '' || rawValue === null || rawValue === undefined || !Number.isFinite(n)) return { ok: false, error: '需要有限数字：' + key };
    if (n < 0) return { ok: false, error: '不能为负数：' + key };
    value = n;
  } else if (typeof defVal === 'boolean') {
    if (rawValue === 'true' || rawValue === true) value = true;
    else if (rawValue === 'false' || rawValue === false) value = false;
    else return { ok: false, error: '需要 true/false：' + key };
  } else if (typeof defVal === 'string') {
    value = String(rawValue);
  } else {
    return { ok: false, error: '不支持修改该类型配置：' + key + '（' + typeof defVal + '）' };
  }
  const out = JSON.parse(JSON.stringify(cfg || {}));
  let dst = out;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!dst[parts[i]] || typeof dst[parts[i]] !== 'object') dst[parts[i]] = {};
    dst = dst[parts[i]];
  }
  dst[last] = value;
  return { ok: true, config: out, key: key, value: value };
}

// 读配置并返回解析状态：load() 为兼容保留（坏 JSON 回落默认），需要向用户暴露
// 损坏/不可读警告的入口（CLI config show、serve GET /api/config、MCP disk_config get）
// 应使用 loadWithStatus()。
function loadWithStatus(p) {
  const file = p || configPath();
  let exists = false, parseError = false, errMsg = null, raw = null;
  try {
    let text = fs.readFileSync(file, 'utf8');
    exists = true;
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    try { raw = JSON.parse(text); }
    catch (e) { parseError = true; errMsg = e && e.message ? e.message : String(e); raw = null; }
  } catch (e) {
    if (!e || e.code !== 'ENOENT') {
      exists = true; parseError = true; errMsg = e && e.message ? e.message : String(e);
    }
    raw = null;
  }
  const config = deepMerge(DEFAULT_CONFIG, raw || {});
  const warning = parseError ? ('配置文件无法解析，已使用默认值：' + file + '（' + (errMsg || 'JSON 错误') + '）') : null;
  return { config: config, exists: exists, parseError: parseError, error: errMsg, warning: warning, file: file };
}

function load(p) {
  return loadWithStatus(p).config;
}

function save(cfg, p) {
  const file = p || configPath();
  // 原子写（临时文件 + fsync + rename）+ 文件锁：并发/崩溃时不会留下半截 JSON，
  // 否则下一次 load 会静默回落默认值并把用户配置整体覆盖。
  try {
    const w = statefile.withLockSync(file, function () {
      return statefile.atomicWriteJson(file, cfg);
    });
    return w.ok ? { ok: true, file: file } : { ok: false, error: w.error };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

// 锁内完成 load → setKey → save：并发进程各改不同键时不会互相覆盖；
// 现有文件不是合法 JSON 时 mutateJsonSync 直接返回 CORRUPT 而不写盘，避免把用户配置重置为默认。
function updateKey(file, key, rawValue) {
  const target = file || configPath();
  const r = statefile.mutateJsonSync(target, function (current, meta) {
    if (meta.exists && meta.parseError) {
      return { skip: true, result: { ok: false, error: '配置文件 JSON 损坏，拒绝覆盖：' + target } };
    }
    const cfg = deepMerge(DEFAULT_CONFIG, current || {});
    const s = setKey(cfg, key, rawValue);
    if (!s.ok) return { skip: true, result: s };
    return { value: s.config, result: s };
  });
  if (!r.ok) return { ok: false, error: r.error || '写入配置失败', code: r.code };
  const s = r.result || {};
  if (!s.ok) return s;
  return { ok: true, config: r.value, key: s.key, value: s.value, file: target };
}

// 显式重置：允许覆盖损坏文件（用户/调用方已明确要求恢复默认）。
function reset(file) {
  const target = file || configPath();
  try {
    const w = statefile.withLockSync(target, function () {
      return statefile.atomicWriteJson(target, DEFAULT_CONFIG);
    });
    return w.ok ? { ok: true, file: target, config: DEFAULT_CONFIG } : { ok: false, error: w.error };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

// 把 config 里的路径列表规范成小写前缀数组（匹配用）
function normPrefixes(list) {
  return (list || []).map(function(s) { return String(s || '').toLowerCase().replace(/[\\/]+$/, '') }).filter(Boolean);
}

// ---------------------------------------------------------------------------
// 未接线的配置项（必须显式登记，不能"默默存在"）
//
// 背景：v0.7.0 已经因为这一类问题挨过一次——`blacklist` 从未被任何引擎代码读取，
// 却在 MCP 工具描述里被当成已有功能对外承诺。当时按"要么实现、要么从描述里删掉"
// 处理掉了 `blacklist`，但**同一批里剩下的两项漏掉了**，并且在 v0.7.0 的工具描述里
// 又承诺了一遍。也就是说：修的时候是逐项修的，不是按类别修的，所以同类问题活了下来。
//
// 现在改为机制约束：`test/docs-consistency.js` 会断言
//   1) DEFAULT_CONFIG 里的每个叶子键，要么能在 lib/bin 里找到读取点（活的），
//      要么必须出现在下面的 UNIMPLEMENTED 名单里；
//   2) 名单里的键不得被当成已有能力承诺（README / MCP 工具描述）；
//   3) 已经接线了的键不许留在名单里（防止登记变成永久借口）；
//   4) 历史遗留字段（blacklist / junkRules / organizeRules）不得卷土重来。
//
// **空名单是当前的真实结论，不是占位**：v0.7.1 把最后一个未接线项
// （`retention.reports`，报告历史）真正实现了，所以现在没有待登记项。
// 这份名单和它的断言要一直留着——它承载的是"配置项只有接线或登记两种状态"这条约束。
const UNIMPLEMENTED = [];

module.exports = { DEFAULT_CONFIG, UNIMPLEMENTED, configPath, load, loadWithStatus, save, updateKey, reset, deepMerge, normPrefixes, setKey };
