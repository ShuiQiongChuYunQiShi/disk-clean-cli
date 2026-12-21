'use strict';
// scripts/release-docs.js — 发布文档一致性检查的纯函数（不直接调 git，便于单元测试）
//
// 两道候选门禁从复盘 §7 来：
//   1) CHANGELOG 覆盖：当前版本未发布（无 tag）时，引入当前版本标题的提交之后的
//      feat/fix 提交，其短 hash 必须出现在待发布文本中（[Unreleased] 或当前版本节）；
//      已发布（有 tag）时只看 v<ver>..HEAD 且只认 [Unreleased]。提交正文可写
//      "Changelog: none" 显式豁免（例如纯内部重构且确实无需记录）。
//   2) release-guide 新鲜度：指南记录的“生成基线”到 HEAD 之间若有非指南自身的提交，
//      说明指南已过期；基线区间计数也必须与指南声称的“共 N 个提交”一致。

const PENDING_RE = /^(feat|fix)(\(|!|:)/;
const EXEMPT_RE = /(?:^|\r?\n)\s*Changelog:\s*none\s*(?:$|\r?\n)/i;

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// 解析 CHANGELOG.md 的 `## [版本]` 小节（保留原始标题与正文）。
// 返回 [{ version, date, heading, body }]（按文件出现顺序）。
function parseChangelog(text) {
  const src = String(text || '');
  const re = /^## \[([^\]]+)\](?:[ \t]*-[ \t]*([^\n]*))?[ \t]*$/gm;
  const hits = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    hits.push({ version: m[1].trim(), date: m[2] ? m[2].trim() : null, heading: m[0], index: m.index });
  }
  const out = [];
  for (let i = 0; i < hits.length; i++) {
    const end = i + 1 < hits.length ? hits[i + 1].index : src.length;
    out.push({
      version: hits[i].version,
      date: hits[i].date,
      heading: hits[i].heading,
      body: src.slice(hits[i].index, end),
    });
  }
  return out;
}

function sectionText(changelogText, names) {
  const want = new Set((names || []).map(function (n) { return String(n).toLowerCase(); }));
  return parseChangelog(changelogText)
    .filter(function (s) { return want.has(s.version.toLowerCase()); })
    .map(function (s) { return s.body; })
    .join('\n');
}

// commits: [{ hash, subject, body }]（短 hash 即可）。
// 返回 { ok, checked, missing: [{hash, subject}], sections }。
function findMissingChangelogCommits(opts) {
  const o = opts || {};
  const version = String(o.version || '');
  const tagged = !!o.tagged;
  const names = tagged ? ['Unreleased'] : ['Unreleased', version];
  const text = sectionText(o.changelogText, names);
  const hasUnreleased = parseChangelog(o.changelogText).some(function (s) { return s.version === 'Unreleased'; });
  const candidates = (o.commits || []).filter(function (c) {
    if (!c || !PENDING_RE.test(String(c.subject || ''))) return false;
    if (EXEMPT_RE.test(String(c.body || ''))) return false;
    return true;
  });
  const missing = [];
  for (const c of candidates) {
    const h = String(c.hash || '').toLowerCase();
    if (!h) { missing.push(c); continue; }
    const re = new RegExp('(^|[^0-9a-f])' + escapeRe(h) + '([^0-9a-f]|$)', 'i');
    if (!re.test(text)) missing.push(c);
  }
  return {
    ok: missing.length === 0,
    checked: candidates.length,
    missing: missing.map(function (c) { return { hash: c.hash, subject: c.subject }; }),
    sections: names,
    hasUnreleased: hasUnreleased,
  };
}

// 解析 release-guide 的“区间 / 提交数 / 生成基线 / 生成时间”行。
function parseGuide(text) {
  const src = String(text || '');
  const m = /-\s*区间[：:]\s*`([^`]+)`[^\n]*?共\s*(\d+)\s*个提交/.exec(src);
  if (!m) return null;
  const parts = m[1].split('..');
  const bm = /-\s*生成基线[：:]\s*`([0-9a-f]{4,40})`/i.exec(src);
  const tm = /生成时间[：:]\s*([^\r\n]+)/.exec(src);
  return {
    from: parts[0],
    to: parts[1] || 'HEAD',
    count: Number(m[2]),
    baseline: bm ? bm[1] : null,
    generatedAt: tm ? tm[1].trim() : null,
  };
}

// guideFreshness 的依赖由调用方注入（真实 git 操作或测试桩）：
//   opts.guideText, opts.currentHead, opts.shallow
//   opts.countRange(from, to) -> number|null
//   opts.commitsAfterBaseline(baseline) -> [{ hash, subject, guideOnly }]
// 返回 { ok, warn, skipped, message, hint }。
function guideFreshness(opts) {
  const o = opts || {};
  if (o.shallow) {
    return { ok: true, warn: false, skipped: true,
      message: 'git 浅克隆，跳过 release-guide 新鲜度检查（CI 需 fetch-depth: 0）' };
  }
  const g = parseGuide(o.guideText);
  if (!g) {
    return { ok: false, warn: true,
      message: '无法解析 release-guide（缺少“区间 / 共 N 个提交”行）',
      hint: '重新运行 node scripts/dev.js release-guide --force' };
  }
  const countRange = typeof o.countRange === 'function' ? o.countRange : function () { return null; };
  if (g.baseline) {
    const actual = countRange(g.from, g.baseline);
    if (actual !== null && actual !== g.count) {
      return { ok: false, warn: true,
        message: 'release-guide 计数不符：写着 ' + g.count + ' 个提交，但 ' + g.from + '..' + g.baseline +
          ' 实际 ' + actual + ' 个',
        hint: '重新运行 node scripts/dev.js release-guide --force 并补回状态头' };
    }
    const after = (typeof o.commitsAfterBaseline === 'function' ? o.commitsAfterBaseline(g.baseline) : []) || [];
    const pending = after.filter(function (c) { return !c.guideOnly; });
    if (pending.length) {
      const sample = pending.slice(0, 3).map(function (c) { return c.hash + ' ' + c.subject; }).join('；');
      return { ok: false, warn: true,
        message: 'release-guide 已过期：基线 ' + g.baseline + ' 之后还有 ' + pending.length +
          ' 个非指南提交（' + sample + (pending.length > 3 ? ' …' : '') + '）',
        hint: '重新运行 node scripts/dev.js release-guide --force 并补回状态头' };
    }
    return { ok: true, warn: false,
      message: 'release-guide 新鲜（基线 ' + g.baseline + '，共 ' + g.count + ' 个提交）' };
  }
  // 旧指南没有“生成基线”：只能做提交数粗略比对（精确判断需要重新生成）。
  if (o.currentHead) {
    const actual = countRange(g.from, o.currentHead);
    if (actual !== null && actual !== g.count) {
      return { ok: false, warn: true,
        message: 'release-guide 无生成基线且计数已变（写着 ' + g.count + '，' + g.from + '..HEAD 实际 ' + actual + '）',
        hint: '重新运行 node scripts/dev.js release-guide --force（新指南会记录生成基线）' };
    }
  }
  return { ok: true, warn: false,
    message: 'release-guide 已覆盖 ' + g.from + '..HEAD（' + g.count + ' 个提交）' };
}

module.exports = { parseChangelog, sectionText, findMissingChangelogCommits, parseGuide, guideFreshness };
