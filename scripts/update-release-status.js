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

function fail(msg) { console.error('FAIL update-release-status: ' + msg); process.exitCode = 1; }

function main() {
  const a = parseArgs(process.argv.slice(2));
  const need = ['version', 'commit', 'released-at', 'engine-name', 'engine-sha', 'installer-name', 'installer-sha'];
  const missing = need.filter(function (k) { return typeof a[k] !== 'string' || !a[k]; });
  if (missing.length) { fail('缺少参数：' + missing.join(', ')); return; }
  const version = String(a['version']).replace(/^v/, '');
  let raw;
  try { raw = fs.readFileSync(STATUS_FILE, 'utf8').replace(/^\uFEFF/, ''); }
  catch (e) { fail('无法读取 ' + path.relative(ROOT, STATUS_FILE) + '：' + e.message); return; }
  let st;
  try { st = JSON.parse(raw); } catch (e) { fail('RELEASE-STATUS.json 不是合法 JSON：' + e.message); return; }

  st.currentVersion = version;
  st.updatedAt = String(a['released-at']);
  st.channels = st.channels || {};
  const gh = st.channels.github || {};
  gh.version = version;
  gh.status = 'released';
  gh.tag = 'v' + version;
  gh.commit = String(a['commit']).toLowerCase();
  gh.releasedAt = String(a['released-at']);
  // 仓库名沿用现有 URL 里的 owner/repo，避免在脚本里再硬编码一份。
  const repoFromUrl = gh.url ? /github\.com\/([^/]+\/[^/]+)\/releases/.exec(gh.url) : null;
  gh.url = 'https://github.com/' + (repoFromUrl ? repoFromUrl[1] : 'ShuiQiongChuYunQiShi/disk-clean-cli') + '/releases/tag/v' + version;
  gh.assets = gh.assets || {};
  gh.assets.engine = { name: String(a['engine-name']), sha256: String(a['engine-sha']).toLowerCase() };
  gh.assets.installer = { name: String(a['installer-name']), sha256: String(a['installer-sha']).toLowerCase() };
  st.channels.github = gh;

  // 写之前先用同一套校验（与读取方共用 lib/release-status.js），避免写出一个别人读不了的文件。
  const rs = require('../lib/release-status.js');
  const vr = rs.validate(st);
  if (!vr.ok) { fail('更新后的状态未通过校验：' + vr.problems.join('; ')); return; }

  const tmp = STATUS_FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, STATUS_FILE);
  console.log('release status updated: v' + version + ' commit=' + gh.commit);
}

main();
