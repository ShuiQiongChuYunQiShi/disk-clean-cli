'use strict';
// scripts/sync-winget.js — keep the three WinGet manifests in sync after a Release exists.
//
// Why: InstallerUrl / InstallerSha256 only have true values AFTER the Release asset exists
// (the local installer hash changes with the commit and build time). Pre-filling a guessed
// hash would publish an invalid manifest. This script turns the post-release update into
// one command and validates the manifests either way:
//   node scripts/sync-winget.js --version 0.9.0 --sha256 <hex> --date 2026-12-21
//   node scripts/sync-winget.js --version 0.9.0 --sha-file gui/dist/disk-clean-setup-0.9.0.exe.sha256 --date 2026-12-21
//   node scripts/sync-winget.js --check [--allow-pending] [--dir installer/winget]

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FILES = {
  version: 'ShuiQiongChuYunQiShi.disk-clean.yaml',
  installer: 'ShuiQiongChuYunQiShi.disk-clean.installer.yaml',
  locale: 'ShuiQiongChuYunQiShi.disk-clean.locale.en-US.yaml',
};
const INSTALLER_ASSET = 'disk-clean-setup-${version}.exe';

function defaultDir() { return path.join(ROOT, 'installer', 'winget'); }

function loadProjectConfig() {
  const p = path.join(ROOT, 'disk-clean.config.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function expectedUrl(version) {
  const cfg = loadProjectConfig();
  const name = INSTALLER_ASSET.replace(/\$\{version\}/g, version);
  return 'https://github.com/' + cfg.repo + '/releases/download/v' + version + '/' + name;
}

function parseField(text, field) {
  const m = new RegExp('^([ \\t]*)' + field + ':\\s*(.*)$', 'm').exec(String(text || ''));
  return m ? m[2].trim() : null;
}

function readManifests(dir) {
  const out = {};
  const problems = [];
  for (const role of Object.keys(FILES)) {
    const p = path.join(dir, FILES[role]);
    try { out[role] = fs.readFileSync(p, 'utf8'); }
    catch (e) { problems.push('缺少清单文件 ' + path.relative(ROOT, p)); }
  }
  return { texts: out, problems };
}

function guideIsPending(version) {
  try {
    const p = path.join(ROOT, 'docs', 'release-guide-v' + version + '.md');
    const head = fs.readFileSync(p, 'utf8').split(/\r?\n/).slice(0, 25).join('\n');
    return /待发布/.test(head);
  } catch (e) { return false; }
}

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function check(opts) {
  const o = opts || {};
  const dir = o.dir || defaultDir();
  const current = require('../lib/version.js').VERSION;
  const { texts, problems } = readManifests(dir);
  if (problems.length) return { ok: false, problems, version: null, current };

  const ids = Object.keys(texts).map(function (k) { return parseField(texts[k], 'PackageIdentifier'); });
  const versions = Object.keys(texts).map(function (k) { return parseField(texts[k], 'PackageVersion'); });
  const id = ids[0];
  const ver = versions[0];
  if (!id || ids.some(function (x) { return x !== id; })) problems.push('三份清单的 PackageIdentifier 不一致：' + ids.join(' / '));
  if (!ver || versions.some(function (x) { return x !== ver; })) problems.push('三份清单的 PackageVersion 不一致：' + versions.join(' / '));
  if (!ver || !/^\d+\.\d+\.\d+$/.test(ver)) problems.push('PackageVersion 不是 x.y.z：' + ver);

  const url = parseField(texts.installer, 'InstallerUrl');
  const sha = parseField(texts.installer, 'InstallerSha256');
  const date = parseField(texts.installer, 'ReleaseDate');
  if (ver && url !== expectedUrl(ver)) {
    problems.push('InstallerUrl 与版本/资产名不匹配：' + url + '（期望 ' + expectedUrl(ver) + '）');
  }
  if (!sha || !/^[0-9a-fA-F]{64}$/.test(sha)) problems.push('InstallerSha256 必须是 64 位十六进制');
  if (!validDate(date)) problems.push('ReleaseDate 必须是 YYYY-MM-DD：' + date);

  let pendingSkip = false;
  if (ver && ver !== current) {
    if (o.allowPending && guideIsPending(current)) pendingSkip = true;
    else problems.push('清单版本 ' + ver + ' 与当前 VERSION ' + current +
      ' 不一致（发布后运行 sync-winget.js；发布前可用 --allow-pending 仅做内部一致性检查）');
  }
  return { ok: problems.length === 0, problems: problems, id: id, version: ver, current: current,
    url: url, sha256: sha, date: date, pendingSkip: pendingSkip };
}

function syncManifests(opts) {
  const o = opts || {};
  const dir = o.dir || defaultDir();
  const version = String(o.version || '');
  const sha256 = String(o.sha256 || '');
  const date = String(o.date || '');
  const problems = [];
  if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push('--version 必须是 x.y.z');
  if (!/^[0-9a-fA-F]{64}$/.test(sha256)) problems.push('--sha256 必须是 64 位十六进制');
  if (!validDate(date)) problems.push('--date 必须是 YYYY-MM-DD 的真实日期');
  if (problems.length) return { ok: false, problems: problems };
  const { texts, problems: readProblems } = readManifests(dir);
  if (readProblems.length) return { ok: false, problems: readProblems };
  const url = expectedUrl(version);
  const setField = function (text, field, value) {
    const re = new RegExp('^([ \\t]*)' + field + ':\\s*.*$', 'm');
    if (!re.test(text)) throw new Error('清单缺少字段 ' + field);
    return text.replace(re, function (_, indent) { return indent + field + ': ' + value; });
  };
  let vText = setField(texts.version, 'PackageVersion', version);
  let iText = texts.installer;
  iText = setField(iText, 'PackageVersion', version);
  iText = setField(iText, 'ReleaseDate', date);
  iText = setField(iText, 'InstallerUrl', url);
  iText = setField(iText, 'InstallerSha256', sha256.toUpperCase());
  let lText = setField(texts.locale, 'PackageVersion', version);
  try {
    fs.writeFileSync(path.join(dir, FILES.version), vText, 'utf8');
    fs.writeFileSync(path.join(dir, FILES.installer), iText, 'utf8');
    fs.writeFileSync(path.join(dir, FILES.locale), lText, 'utf8');
  } catch (e) {
    return { ok: false, problems: ['写入清单失败：' + (e && e.message ? e.message : String(e))] };
  }
  return { ok: true, problems: [], version: version, url: url, sha256: sha256.toUpperCase(), date: date, files: Object.values(FILES) };
}

function readShaFile(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const m = /[0-9a-fA-F]{64}/.exec(raw);
    return m ? m[0] : null;
  } catch (e) { return null; }
}

function argOf(argv, name) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : null;
}

function usage() {
  console.error('Usage:');
  console.error('  node scripts/sync-winget.js --check [--allow-pending] [--dir installer/winget]');
  console.error('  node scripts/sync-winget.js --version <x.y.z> --sha256 <hex>|--sha-file <path> --date <YYYY-MM-DD> [--dir installer/winget]');
}

function main(argv) {
  const dir = argOf(argv, 'dir') || defaultDir();
  if (argv.indexOf('--check') >= 0) {
    const r = check({ dir: dir, allowPending: argv.indexOf('--allow-pending') >= 0 });
    if (!r.ok) {
      console.error('FAIL winget manifests: ' + r.problems.join('; '));
      return 1;
    }
    console.log('PASS winget manifests: v' + r.version + '（内部一致' +
      (r.pendingSkip ? '；发布指南标记待发布，允许清单落后于 v' + r.current : '；匹配当前 v' + r.current) + '）');
    return 0;
  }
  const version = argOf(argv, 'version');
  const date = argOf(argv, 'date');
  let sha256 = argOf(argv, 'sha256');
  const shaFile = argOf(argv, 'sha-file');
  if (!version || !date || (!sha256 && !shaFile)) { usage(); return 2; }
  if (!sha256 && shaFile) {
    sha256 = readShaFile(shaFile);
    if (!sha256) { console.error('FAIL: 无法从 ' + shaFile + ' 读取 SHA-256'); return 1; }
  }
  const r = syncManifests({ dir: dir, version: version, sha256: sha256, date: date });
  if (!r.ok) { console.error('FAIL winget sync: ' + r.problems.join('; ')); return 1; }
  console.log('OK: WinGet manifests synced to v' + r.version + '（' + r.files.length + ' 个文件）');
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { check, syncManifests, expectedUrl, parseField, validDate, readManifests, FILES, main };
