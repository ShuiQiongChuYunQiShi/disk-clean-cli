'use strict';
// lib/quick-roots.js — 定向快速垃圾扫描的垃圾根枚举（v0.22）
//
// 只读：按 lib/rules.js 的位置锚，从给定卷根/目录根枚举「现存」垃圾根目录，不遍历全盘。
// 返回的根列表交给 engine 的现有 walk 产出正常 schema 报告（quick:true）；clean 仍走既有
// 白名单 + guard + token + 回收站，不因 quick 放宽任何安全校验。
//
// 明确不做 MFT 驱动清理：MFT 只按扩展名粗分类、无目录语境、覆盖约 98%+，不能作为清理
// 白名单来源（SAFETY「MFT 不参与清理决策」不变量保持不变；见 CHANGELOG/BENCHMARKS）。

const fs = require('fs');
const path = require('path');

const MAX_PROFILES = 50;
const MAX_ROOTS = 200;
const PROFILE_SKIP = new Set(['public', 'default', 'default user', 'all users', 'defaultuser0', 'system', 'desktop.ini']);

// 每个用户 profile 下按规则锚点存在的固定垃圾根（相对 profile 根）
const PROFILE_SUBPATHS = [
  ['AppData', 'Local', 'Temp'],
  ['AppData', 'Roaming', 'Temp'],
  ['AppData', 'LocalLow', 'Temp'],
  ['AppData', 'Local', 'ms-playwright'],
  ['AppData', 'Local', 'pip', 'Cache'],
  ['AppData', 'Local', 'uv', 'cache'],
  ['AppData', 'Local', 'npm-cache'],
  ['AppData', 'Local', 'D3DSCache'],
  ['AppData', 'Local', 'NVIDIA', 'DXCache'],
  ['AppData', 'LocalLow', 'NVIDIA', 'PerDriverVersion', 'DXCache'],
  ['AppData', 'Local', 'Google', 'Chrome', 'User Data', 'OptGuideOnDeviceModel'],
];

// 浏览器 profile 缓存：<User Data>\<profile>\{Cache, Code Cache, GPUCache}
const BROWSER_USER_DATA = [
  ['AppData', 'Local', 'Google', 'Chrome', 'User Data'],
  ['AppData', 'Local', 'Microsoft', 'Edge', 'User Data'],
  ['AppData', 'Local', 'Chromium', 'User Data'],
];
const BROWSER_CACHE_DIRS = ['Cache', 'Code Cache', 'GPUCache'];
const MAX_BROWSER_PROFILES = 50;

// 卷根下的系统级缓存（$Recycle.Bin 不在其中：回收站有独立的 recycle-bin 类型与不可逆流程）
const WINDOWS_SUBPATHS = [
  ['Windows', 'Temp'],
  ['Windows', 'Prefetch'],
  ['Windows', 'SoftwareDistribution', 'Download'],
];

function isDir(p) {
  try { return fs.lstatSync(p).isDirectory(); } catch (e) { return false; }
}

function listDirs(dir, limit) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return { names: [], truncated: false }; }
  const out = [];
  let truncated = false;
  for (const en of ents) {
    if (!en.isDirectory() || en.isSymbolicLink()) continue;
    if (out.length >= limit) { truncated = true; break; }
    out.push(en.name);
  }
  return { names: out, truncated: truncated };
}

function joinSub(root, sub) {
  return path.join.apply(path, [root].concat(sub));
}

// rootDir：卷根（C:\）或任意目录（仅测试/高级用法；结构按 <root>\Users\* 与 <root>\Windows\*）。
// 返回 { ok, roots, profiles, truncated, note } 或 { ok:false, error }。
function enumerate(rootDir, opts) {
  const o = opts || {};
  const root = path.resolve(String(rootDir || ''));
  if (!isDir(root)) return { ok: false, error: '扫描根不存在或不是目录：' + root };
  const maxProfiles = Number.isFinite(Number(o.maxProfiles)) && Number(o.maxProfiles) > 0 ? Math.floor(Number(o.maxProfiles)) : MAX_PROFILES;
  const maxRoots = Number.isFinite(Number(o.maxRoots)) && Number(o.maxRoots) > 0 ? Math.floor(Number(o.maxRoots)) : MAX_ROOTS;
  const seen = new Set();
  const roots = [];
  let truncated = false;
  let browserProfilesTruncated = 0;
  function add(p) {
    const key = p.toLowerCase();
    if (seen.has(key)) return;
    if (roots.length >= maxRoots) { truncated = true; return; }
    seen.add(key);
    roots.push(p);
  }
  // 1) Windows 系统级垃圾根
  for (const sub of WINDOWS_SUBPATHS) {
    const p = joinSub(root, sub);
    if (isDir(p)) add(p);
  }
  // 2) 每用户 profile
  const usersDir = path.join(root, 'Users');
  const profRes = listDirs(usersDir, maxProfiles + 1);
  const profiles = profRes.names;
  if (profiles.length > maxProfiles) { profiles.length = maxProfiles; truncated = true; }
  let counted = 0;
  for (const name of profiles) {
    if (PROFILE_SKIP.has(String(name).toLowerCase())) continue;
    const home = path.join(usersDir, name);
    if (!isDir(home)) continue;
    counted++;
    for (const sub of PROFILE_SUBPATHS) {
      const p = joinSub(home, sub);
      if (isDir(p)) add(p);
    }
    for (const base of BROWSER_USER_DATA) {
      const ud = joinSub(home, base);
      if (!isDir(ud)) continue;
      const pr = listDirs(ud, MAX_BROWSER_PROFILES);
      if (pr.truncated) { browserProfilesTruncated++; truncated = true; }
      for (const pname of pr.names) {
        const pdir = path.join(ud, pname);
        for (const cname of BROWSER_CACHE_DIRS) {
          const p = path.join(pdir, cname);
          if (isDir(p)) add(p);
        }
      }
    }
  }
  let note = '定向快速垃圾扫描：只遍历按规则锚点枚举的现存垃圾根（Temp/开发缓存/浏览器 profile 缓存/Windows Temp·Prefetch·Update 缓存），不扫全盘其余文件；clean 仍走白名单/guard/token/回收站。';
  if (browserProfilesTruncated > 0) {
    note += ' ⚠ 有 ' + browserProfilesTruncated + ' 个浏览器 User Data 的 profile 数超过 ' + MAX_BROWSER_PROFILES + ' 上限，列表可能不完整。';
  }
  return {
    ok: true, roots: roots, profiles: counted, truncated: truncated,
    browserProfilesTruncated: browserProfilesTruncated,
    note: note,
  };
}

module.exports = {
  MAX_PROFILES, MAX_ROOTS, MAX_BROWSER_PROFILES, PROFILE_SUBPATHS, BROWSER_USER_DATA, BROWSER_CACHE_DIRS, WINDOWS_SUBPATHS,
  enumerate,
};
