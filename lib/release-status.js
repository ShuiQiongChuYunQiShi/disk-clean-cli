// lib/release-status.js — 发布状态单一机读源（docs/RELEASE-STATUS.json）加载与校验
//
// 背景：发布状态（GitHub/Release、npm、WinGet、当前是否待发布）此前散落在指南头部、
// README、CHANGELOG、发布说明、skills 等多处自由文本里，改一处漏一处。这里把
// docs/RELEASE-STATUS.json 作为机器可读事实源，文档/门禁/脚本用同一份数据交叉核对。
'use strict';
const fs = require('fs');
const path = require('path');
const VERSION = require('./version.js').VERSION;

const DEFAULT_PATH = path.join(__dirname, '..', 'docs', 'RELEASE-STATUS.json');
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const HEX40_RE = /^[0-9a-f]{40}$/i;
const SHA64_RE = /^[0-9a-f]{64}$/i;

function load(file) {
  const p = file || DEFAULT_PATH;
  const raw = fs.readFileSync(p, 'utf8');
  const text = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  return JSON.parse(text);
}

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function validate(st, opts) {
  const o = opts || {};
  const current = o.currentVersion || VERSION;
  const problems = [];
  if (!st || typeof st !== 'object') return { ok: false, problems: ['RELEASE-STATUS 不是对象'] };
  if (st.schemaVersion !== 1) problems.push('schemaVersion 必须为 1');
  if (st.currentVersion !== current) problems.push('currentVersion ' + st.currentVersion + ' 与 VERSION ' + current + ' 不一致');
  if (!validDate(st.updatedAt)) problems.push('updatedAt 必须是 YYYY-MM-DD：' + st.updatedAt);
  const ch = st.channels || {};
  const gh = ch.github || {};
  if (!SEMVER_RE.test(String(gh.version || ''))) problems.push('channels.github.version 非法：' + gh.version);
  if (['released', 'pending'].indexOf(gh.status) < 0) problems.push('channels.github.status 只能是 released|pending');
  if (gh.status === 'released') {
    if (gh.version !== st.currentVersion) problems.push('GitHub 已发布版本 ' + gh.version + ' 应等于 currentVersion ' + st.currentVersion);
    if (gh.tag !== 'v' + gh.version) problems.push('GitHub tag 应为 v' + gh.version + '：' + gh.tag);
    if (!HEX40_RE.test(String(gh.commit || ''))) problems.push('GitHub commit 必须是 40 位十六进制');
    if (!validDate(gh.releasedAt)) problems.push('GitHub releasedAt 非法：' + gh.releasedAt);
    if (String(gh.url || '').indexOf('/releases/tag/' + gh.tag) < 0) problems.push('GitHub url 应指向 /releases/tag/' + gh.tag);
    const assets = gh.assets || {};
    for (const role of ['engine', 'installer']) {
      const a = assets[role] || {};
      if (!a.name || String(a.name).indexOf('${version}') >= 0) {
        problems.push('GitHub ' + role + ' 资产名缺失或仍是占位符：' + a.name);
      }
      if (role === 'installer' && String(a.name || '').indexOf(gh.version) < 0) {
        problems.push('GitHub installer 资产名应包含版本 ' + gh.version + '：' + a.name);
      }
      if (!SHA64_RE.test(String(a.sha256 || ''))) problems.push('GitHub ' + role + ' sha256 必须是 64 位十六进制');
    }
  } else if (gh.version !== st.currentVersion) {
    problems.push('GitHub pending 版本 ' + gh.version + ' 应等于 currentVersion ' + st.currentVersion);
  }
  const npm = ch.npm || {};
  if (!SEMVER_RE.test(String(npm.version || ''))) problems.push('channels.npm.version 非法：' + npm.version);
  if (['published', 'lagging', 'pending'].indexOf(npm.status) < 0) problems.push('channels.npm.status 只能是 published|lagging|pending');
  if (npm.status === 'published' && npm.version !== st.currentVersion) problems.push('npm 标为 published 时版本应等于 currentVersion');
  if (npm.status === 'lagging' && npm.version === st.currentVersion) problems.push('npm 版本等于 currentVersion 时不应标为 lagging');
  const wg = ch.winget || {};
  if (!SEMVER_RE.test(String(wg.version || ''))) problems.push('channels.winget.version 非法：' + wg.version);
  if (['published', 'pending-pr', 'pending', 'synced'].indexOf(wg.status) < 0) problems.push('channels.winget.status 只能是 published|pending-pr|pending|synced');
  if (wg.status === 'published' && wg.version !== st.currentVersion) problems.push('winget 标为 published 时版本应等于 currentVersion');
  return { ok: problems.length === 0, problems: problems };
}

// 当前版本是否处于待发布（无有效 GitHub 发布）。读取失败返回 null（调用方可回退文档头部）。
function guidePending(version, file) {
  try {
    const st = load(file);
    const v = version || VERSION;
    if (st && st.currentVersion === v && st.channels && st.channels.github) return st.channels.github.status !== 'released';
    return null;
  } catch (e) { return null; }
}

function summary(st) {
  const ch = (st && st.channels) || {};
  const gh = ch.github || {}, npm = ch.npm || {}, wg = ch.winget || {};
  return 'GitHub v' + gh.version + ' (' + gh.status + ')；npm ' + npm.version + ' (' + npm.status + ')；WinGet ' + wg.version + ' (' + wg.status + ')';
}

module.exports = { DEFAULT_PATH, load, validate, guidePending, summary, validDate };
