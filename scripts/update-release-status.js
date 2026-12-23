// scripts/update-release-status.js - 发布成功后回写 docs/RELEASE-STATUS.json
//
// 背景：RELEASE-STATUS.json 是发布状态的单一机读源（doctor / sync-winget /
// winget-manifest / release-docs / docs-consistency 都读它），但此前没有任何脚本
// 写它：发布完成后只能靠人手工改，忘改就会让"单一源"变成"单一错误源"。
//
// 用法（publish-release.ps1 在资产上传与校验成功后调用）：
//   node scripts/update-release-status.js --version 0.10.0 --commit <sha>
//     --released-at 2026-12-23 --engine-name disk-clean-win-x64.exe --engine-sha <sha>
//     --installer-name disk-clean-setup-0.10.0.exe --installer-sha <sha>
//
// 只改 GitHub 渠道与 currentVersion/updatedAt；npm/WinGet 的现状保持不变
// （分发暂停时它们不该被脚本擅自改写）。
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const STATUS_FILE = path.join(ROOT, 'docs', 'RELEASE-STATUS.json');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.slice(0, 2) !== '--') continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.slice(0, 2) === '--') { out[key] = true; continue; }
    out[key] = next;
    i++;
  }
  return out;
}

// 纯函数式入口（可测试）：只改 GitHub 渠道，写前用读取方同一套校验。
function updateStatus(opts) {
  const o = opts || {};
  const file = o.file || STATUS_FILE;
  const need = ['version', 'commit', 'releasedAt', 'engineName', 'engineSha', 'installerName', 'installerSha'];
  const missing = need.filter(function (k) { return typeof o[k] !== 'string' || !o[k]; });
  if (missing.length) return { ok: false, error: '缺少参数：' + missing.join(', ') };
  const version = String(o.version).replace(/^v/, '');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
  catch (e) { return { ok: false, error: '无法读取 ' + file + '：' + e.message }; }
  let st;
  try { st = JSON.parse(raw); } catch (e) { return { ok: false, error: 'RELEASE-STATUS.json 不是合法 JSON：' + e.message }; }

  st.currentVersion = version;
  st.updatedAt = String(o.releasedAt);
  st.channels = st.channels || {};
  const gh = st.channels.github || {};
  // 仓库名沿用现有 URL 里的 owner/repo，避免在脚本里再硬编码一份。
  const repoFromUrl = gh.url ? /github\.com\/([^/]+\/[^/]+)\/releases/.exec(gh.url) : null;
  gh.version = version;
  gh.status = 'released';
  gh.tag = 'v' + version;
  gh.commit = String(o.commit).toLowerCase();
  gh.releasedAt = String(o.releasedAt);
  gh.url = 'https://github.com/' + (repoFromUrl ? repoFromUrl[1] : 'ShuiQiongChuYunQiShi/disk-clean-cli') + '/releases/tag/v' + version;
  gh.assets = gh.assets || {};
  gh.assets.engine = { name: String(o.engineName), sha256: String(o.engineSha).toLowerCase() };
  gh.assets.installer = { name: String(o.installerName), sha256: String(o.installerSha).toLowerCase() };
  st.channels.github = gh;

  const rs = require('../lib/release-status.js');
  const vr = rs.validate(st);
  if (!vr.ok) return { ok: false, error: '更新后的状态未通过校验：' + vr.problems.join('; ') };

  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
  return { ok: true, version: version, commit: gh.commit };
}

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  const r = updateStatus({
    file: STATUS_FILE, version: a.version, commit: a.commit, releasedAt: a['released-at'],
    engineName: a['engine-name'], engineSha: a['engine-sha'],
    installerName: a['installer-name'], installerSha: a['installer-sha'],
  });
  if (!r.ok) { console.error('FAIL update-release-status: ' + r.error); process.exitCode = 1; }
  else console.log('release status updated: v' + r.version + ' commit=' + r.commit);
}

module.exports = { parseArgs, updateStatus };
