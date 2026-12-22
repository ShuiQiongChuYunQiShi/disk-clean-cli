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
//   opts.guideText, opts.currentHead, opts.shallow, opts.gitError, opts.strict
//   opts.countRange(from, to) -> number|null
//   opts.commitsAfterBaseline(baseline) -> [{ hash, subject, guideOnly }]|null
// 默认 strict：浅克隆 / git 失败 / 计数拿不到 / 指南缺失或不可解析一律 ok:false（fail-closed）。
// 只有显式 strict:false（本地调试/DSK_ALLOW_SHALLOW_GIT=1）才把浅克隆降级为 skipped。
function guideFreshness(opts) {
  const o = opts || {};
  const strict = o.strict !== false;
  if (o.gitError) {
    return { ok: false, warn: !strict, error: 'GIT_FAILED',
      message: 'git 探测失败，无法检查 release-guide 新鲜度：' + o.gitError,
      hint: '确认仓库有完整 git 历史并重跑；本地确需跳过时显式设置 DSK_ALLOW_SHALLOW_GIT=1' };
  }
  if (o.shallow) {
    if (!strict) {
      return { ok: true, warn: false, skipped: true,
        message: 'git 浅克隆，跳过 release-guide 新鲜度检查（CI 需 fetch-depth: 0）' };
    }
    return { ok: false, warn: false, error: 'SHALLOW',
      message: 'git 浅克隆，无法检查 release-guide 新鲜度（fail-closed）',
      hint: 'CI/发布环境需 fetch-depth: 0；本地确需跳过时显式设置 DSK_ALLOW_SHALLOW_GIT=1' };
  }
  const g = parseGuide(o.guideText);
  if (!g) {
    return { ok: false, warn: !strict, error: 'PARSE',
      message: '无法解析 release-guide（缺少“区间 / 共 N 个提交”行）',
      hint: '重新运行 node scripts/dev.js release-guide --force' };
  }
  const countRange = typeof o.countRange === 'function' ? o.countRange : function () { return null; };
  const countFailed = function (what) {
    return { ok: false, warn: false, error: 'GIT_COUNT_FAILED',
      message: '无法统计 ' + what + ' 的提交数（git 命令失败或输出不可解析）',
      hint: '确认仓库有完整 git 历史（浅克隆需 fetch-depth: 0）' };
  };
  if (g.baseline) {
    const actual = countRange(g.from, g.baseline);
    if (actual === null) {
      if (strict) return countFailed(g.from + '..' + g.baseline);
    } else if (actual !== g.count) {
      return { ok: false, warn: true, error: 'COUNT_MISMATCH',
        message: 'release-guide 计数不符：写着 ' + g.count + ' 个提交，但 ' + g.from + '..' + g.baseline +
          ' 实际 ' + actual + ' 个',
        hint: '重新运行 node scripts/dev.js release-guide --force 并补回状态头' };
    }
    const rawAfter = typeof o.commitsAfterBaseline === 'function' ? o.commitsAfterBaseline(g.baseline) : [];
    if (rawAfter === null || rawAfter === undefined) {
      if (strict) {
        return { ok: false, warn: false, error: 'GIT_LOG_FAILED',
          message: '无法读取基线 ' + g.baseline + ' 之后的提交（git log 失败）',
          hint: '确认仓库有完整 git 历史（浅克隆需 fetch-depth: 0）' };
      }
    }
    const after = rawAfter || [];
    const pending = after.filter(function (c) { return !c.guideOnly; });
    if (pending.length) {
      const sample = pending.slice(0, 3).map(function (c) { return c.hash + ' ' + c.subject; }).join('；');
      return { ok: false, warn: true, error: 'STALE',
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
    if (actual === null) {
      if (strict) return countFailed(g.from + '..HEAD');
    } else if (actual !== g.count) {
      return { ok: false, warn: true, error: 'COUNT_MISMATCH',
        message: 'release-guide 无生成基线且计数已变（写着 ' + g.count + '，' + g.from + '..HEAD 实际 ' + actual + '）',
        hint: '重新运行 node scripts/dev.js release-guide --force（新指南会记录生成基线）' };
    }
  } else if (strict) {
    return { ok: false, warn: false, error: 'GIT_HEAD_FAILED', message: '无法读取当前 HEAD（git rev-parse 失败）',
      hint: '确认 git 可用且仓库完整' };
  }
  return { ok: true, warn: false,
    message: 'release-guide 已覆盖 ' + g.from + '..HEAD（' + g.count + ' 个提交）' };
}

// 发布门禁 CLI：node scripts/release-docs.js --check-guide <version>
function main(argv) {
  const args = argv || [];
  const gi = args.indexOf('--check-guide');
  if (gi < 0 || !args[gi + 1]) {
    console.error('Usage: node scripts/release-docs.js --check-guide <x.y.z>');
    return 2;
  }
  const fs = require('fs');
  const path = require('path');
  const { spawnSync } = require('child_process');
  const root = path.join(__dirname, '..');
  const version = String(args[gi + 1]).replace(/^v/, '');
  // --for-publish：发布脚本调用时使用。已发布指南不能再作为"新发布"通过。
  // --rerelease：显式重发同一版本资产的模式，允许已发布指南继续。
  const forPublish = args.indexOf('--for-publish') >= 0;
  const rerelease = args.indexOf('--rerelease') >= 0;
  const problems = [];
  let guideText = '';
  let rel = '';
  try {
    rel = path.join('docs', 'release-guide-v' + version + '.md');
    guideText = fs.readFileSync(path.join(root, rel), 'utf8');
  } catch (e) {
    console.log('FAIL release-docs: 缺少发布指南 ' + rel);
    return 1;
  }
  const headText = guideText.split(/\r?\n/).slice(0, 25).join('\n');
  const released = /已发布/.test(headText) && !/待发布/.test(headText);
  const pending = /待发布/.test(headText);
  try {
    const rs = require('../lib/release-status.js');
    const st = rs.load();
    const vr = rs.validate(st, { currentVersion: version });
    if (!vr.ok) problems.push('RELEASE-STATUS.json 校验失败：' + vr.problems.join('; '));
    else if (st.currentVersion === version) {
      const gh = st.channels.github;
      if (released && gh.status !== 'released') problems.push('指南标记已发布，但 RELEASE-STATUS.github.status=' + gh.status);
      if (pending && gh.status !== 'pending') problems.push('指南标记待发布，但 RELEASE-STATUS.github.status=' + gh.status);
      if (released && gh.status === 'released' && headText.indexOf(gh.commit) < 0) problems.push('指南头部缺少发布 commit ' + gh.commit);
    }
  } catch (e) {
    problems.push('无法读取/校验 docs/RELEASE-STATUS.json：' + (e && e.message ? e.message : String(e)));
  }
  if (problems.length) {
    console.log('FAIL release-docs: ' + problems.join('; '));
    return 1;
  }
  if (released) {
    if (forPublish && !rerelease) {
      console.log('FAIL release-docs: v' + version + ' 指南已标记发布——已发布版本不能再次作为新发布通过；' +
        '如确需替换同版本资产，请显式使用 --rerelease 并带新的审批');
      return 1;
    }
    console.log('PASS release-docs: v' + version + ' 指南已标记发布（历史快照），发布状态与指南一致' +
      (rerelease ? '（重发模式）' : ''));
    return 0;
  }
  const git = function (a) { return spawnSync('git', a, { cwd: root, encoding: 'utf8', timeout: 30000 }); };
  const shallowR = git(['rev-parse', '--is-shallow-repository']);
  let gitError = null;
  const shallow = shallowR.status === 0 && shallowR.stdout.trim() === 'true';
  if (shallowR.status !== 0) gitError = (shallowR.stderr || 'git rev-parse failed').trim().slice(0, 200);
  let currentHead = null;
  if (!gitError) {
    const hr = git(['rev-parse', '--short', 'HEAD']);
    if (hr.status !== 0) gitError = (hr.stderr || 'git rev-parse HEAD failed').trim().slice(0, 200);
    else currentHead = hr.stdout.trim();
  }
  const guidePath = rel.replace(/\\/g, '/');
  const countRange = function (from, to) {
    const r = git(['rev-list', '--count', from + '..' + to]);
    if (r.status !== 0) return null;
    const n = parseInt(r.stdout.trim(), 10);
    return Number.isFinite(n) ? n : null;
  };
  const commitsAfterBaseline = function (base) {
    const r = git(['log', '--format=@@%h%x09%s', '--name-only', base + '..HEAD']);
    if (r.status !== 0) return null;
    const out = [];
    for (const chunk of (r.stdout || '').split('@@').slice(1)) {
      const lines = chunk.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
      if (!lines.length) continue;
      const first = lines[0];
      const tab = first.indexOf('\t');
      const hash = tab >= 0 ? first.slice(0, tab) : first;
      const subject = tab >= 0 ? first.slice(tab + 1) : '';
      const files = lines.slice(1).map(function (f) { return f.replace(/\\/g, '/'); });
      const guideOnly = files.length > 0 && files.every(function (f) { return f === guidePath; });
      out.push({ hash: hash, subject: subject, files: files, guideOnly: guideOnly });
    }
    return out;
  };
  const allowShallow = process.env.DSK_ALLOW_SHALLOW_GIT === '1';
  const res = guideFreshness({
    guideText: guideText, currentHead: currentHead, shallow: shallow, gitError: gitError,
    countRange: countRange, commitsAfterBaseline: commitsAfterBaseline,
    strict: !allowShallow,
  });
  if (res.ok) {
    console.log('PASS release-docs: ' + res.message);
    return 0;
  }
  console.log('FAIL release-docs: ' + res.message + (res.hint ? '（' + res.hint + '）' : ''));
  return 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { parseChangelog, sectionText, findMissingChangelogCommits, parseGuide, guideFreshness, main };
