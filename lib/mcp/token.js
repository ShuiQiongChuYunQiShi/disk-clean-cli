'use strict';
// lib/mcp/token.js - one-shot confirmation tokens for destructive MCP tools.
//
// Why: `confirm:true` alone proves intent, not that the caller saw what will be
// done. A token issued by a dry-run binds the exact operation (tool, action,
// normalized paths, report fingerprint) to this MCP session, expires quickly,
// and can be used once. Tampering with any bound field invalidates it.
//
// The token is session state, not a secret shared across processes: it lives in
// the Map owned by createServer() (lib/mcp/server.js) and never touches disk.

const crypto = require('crypto');

const DEFAULT_TTL_MS = 10 * 60 * 1000;
// 单会话未消费 token 的上限：长驻 server 反复 dry-run 而不 confirm 时，Map 只增不减。
const MAX_TOKENS_PER_SESSION = 100;

// 主动清理过期 token：consume 只会清理被查询到的那一个。
function pruneExpired(session, now) {
  if (!session || !(session.tokens instanceof Map)) return 0;
  now = now || Date.now();
  let removed = 0;
  for (const entry of session.tokens) {
    if (now > entry[1].expiresAt) { session.tokens.delete(entry[0]); removed++; }
  }
  return removed;
}

// Windows paths are case-insensitive and accept both separators; normalize so a
// caller that retypes the same path still matches the token.
function normalizePaths(paths) {
  return (Array.isArray(paths) ? paths : [])
    .map(function (p) { return String(p || '').replace(/\//g, '\\').replace(/[\\/]+$/, '').toLowerCase(); })
    .filter(Boolean)
    .sort();
}

// Key order must not matter: a client that re-serializes a plan object may
// reorder keys, and a token should fail on changed values, not on formatting.
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = stable(v[k]);
    return out;
  }
  return v;
}

function payloadFingerprint(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(stable(payload))).digest('hex');
}

function issue(session, spec) {
  if (!session || !(session.tokens instanceof Map)) throw new Error('token.issue requires a session');
  pruneExpired(session);
  if (session.tokens.size >= MAX_TOKENS_PER_SESSION) {
    // Map 保持插入顺序：淘汰最旧的一条，而不是让 Map 无限增长。
    session.tokens.delete(session.tokens.keys().next().value);
  }
  const token = crypto.randomBytes(24).toString('hex');
  session.tokens.set(token, {
    tool: spec.tool,
    action: spec.action,
    payload: payloadFingerprint(spec.payload),
    data: spec.data || null,
    report: spec.report || null,
    expiresAt: Date.now() + (spec.ttlMs || DEFAULT_TTL_MS),
  });
  return token;
}

// 只校验 token 存在 / 未过期 / tool+action / 报告指纹，不校验 payload、不消费。
// v0.19：confirm 流程先用它取回 dry-run 绑定的计划数据（cutoffMs / cursor），
// 再算计划、做会话账本校验，最后才 consume——这样账本拒绝不会白耗一次性 token，
// 且 confirm 的年龄展开与 dry-run 使用同一个 cutoff（不会因 Date.now() 漂移）。
function peek(session, token, spec) {
  const rec = session && session.tokens instanceof Map ? session.tokens.get(token) : null;
  if (!rec) {
    return { ok: false, reason: 'confirmToken 无效或已被使用',
      hint: '先以 confirm 省略（dry-run）调用一次，拿到新的 confirmToken 再执行' };
  }
  if (Date.now() > rec.expiresAt) {
    session.tokens.delete(token);
    return { ok: false, reason: 'confirmToken 已过期', hint: '重新 dry-run 获取新 token' };
  }
  if (rec.tool !== spec.tool || rec.action !== spec.action) {
    return { ok: false, reason: 'confirmToken 不属于本次操作', hint: '重新 dry-run' };
  }
  if ((rec.report || null) !== (spec.report || null)) {
    return { ok: false, reason: '扫描报告在 dry-run 之后发生了变化', hint: '重新 disk_scan 并 dry-run' };
  }
  return { ok: true, record: rec };
}

// Returns { ok:true, record } and consumes the token, or { ok:false, reason, hint }.
// A failed check does not consume it (the caller can correct a typo and retry),
// but a successful check does: the same token can never authorize two executions.
function consume(session, token, spec) {
  const rec = session && session.tokens instanceof Map ? session.tokens.get(token) : null;
  if (!rec) {
    return { ok: false, reason: 'confirmToken 无效或已被使用',
      hint: '先以 confirm 省略（dry-run）调用一次，拿到新的 confirmToken 再执行' };
  }
  if (Date.now() > rec.expiresAt) {
    session.tokens.delete(token);
    return { ok: false, reason: 'confirmToken 已过期', hint: '重新 dry-run 获取新 token' };
  }
  if (rec.tool !== spec.tool || rec.action !== spec.action) {
    return { ok: false, reason: 'confirmToken 不属于本次操作', hint: '重新 dry-run' };
  }
  if (rec.payload !== payloadFingerprint(spec.payload)) {
    return { ok: false, reason: 'confirmToken 与本次参数不匹配（type/paths 在 dry-run 之后被改动）',
      hint: '用 dry-run 展示的内容原样执行' };
  }
  if ((rec.report || null) !== (spec.report || null)) {
    return { ok: false, reason: '扫描报告在 dry-run 之后发生了变化', hint: '重新 disk_scan 并 dry-run' };
  }
  session.tokens.delete(token);
  return { ok: true, record: rec };
}

module.exports = { issue, peek, consume, pruneExpired, normalizePaths, payloadFingerprint, stable, DEFAULT_TTL_MS, MAX_TOKENS_PER_SESSION };
