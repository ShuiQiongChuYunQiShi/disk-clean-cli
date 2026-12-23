// test/update-release-status.js - 发布状态回写脚本（V4 发布链）
//
// 这个脚本在 publish-release.ps1 成功后被调用，负责更新 docs/RELEASE-STATUS.json
// （doctor / sync-winget / winget-manifest / release-docs / docs-consistency 的单一数据源）。
// 它必须：只改 GitHub 渠道、写前校验、失败不写文件。这里在临时副本上验证，不动真实状态。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseArgs, updateStatus } = require('../scripts/update-release-status.js');
const VERSION = require('../lib/version.js').VERSION;

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-urs-'));
try {
  const file = path.join(tmp, 'RELEASE-STATUS.json');
  const base = {
    schemaVersion: 1, currentVersion: VERSION, updatedAt: '2026-12-23',
    channels: {
      github: { version: VERSION, status: 'pending' },
      npm: { version: '0.7.1', status: 'lagging' },
      winget: { version: '0.9.0', status: 'pending-pr' },
    },
  };
  fs.writeFileSync(file, JSON.stringify(base, null, 2) + '\n', 'utf8');

  // 1. 正例：更新 GitHub 渠道与资产，不改 npm/WinGet
  const good = {
    file: file, version: VERSION, commit: 'a'.repeat(40), releasedAt: '2026-12-23',
    engineName: 'disk-clean-win-x64.exe', engineSha: 'b'.repeat(64),
    installerName: 'disk-clean-setup-' + VERSION + '.exe', installerSha: 'c'.repeat(64),
  };
  const r = updateStatus(good);
  assert(r.ok && r.version === VERSION && r.commit === 'a'.repeat(40), '正例应成功：' + JSON.stringify(r));
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(st.currentVersion === VERSION && st.channels.github.status === 'released' &&
    st.channels.github.tag === 'v' + VERSION && st.channels.github.commit === 'a'.repeat(40) &&
    st.channels.github.assets.installer.sha256 === 'c'.repeat(64),
    'GitHub 渠道应被正确更新：' + JSON.stringify(st.channels.github).slice(0, 300));
  assert(st.channels.npm.status === 'lagging' && st.channels.npm.version === '0.7.1' &&
    st.channels.winget.status === 'pending-pr', 'npm/WinGet 渠道不得被改写');

  // 2. 负例：版本与 VERSION 不符 → 拒绝且文件不变
  const before = fs.readFileSync(file, 'utf8');
  const bad = updateStatus(Object.assign({}, good, { version: '0.0.1', installerName: 'disk-clean-setup-0.0.1.exe' }));
  assert(!bad.ok && /未通过校验/.test(bad.error || ''), '错误版本必须被拒绝：' + JSON.stringify(bad));
  assert(fs.readFileSync(file, 'utf8') === before, '拒绝时不得写文件');

  // 3. 负例：缺参数 / 坏 JSON 都明确失败
  assert(!updateStatus({ file: file, version: VERSION }).ok, '缺参数应失败');
  const badFile = path.join(tmp, 'bad.json');
  fs.writeFileSync(badFile, '{not json', 'utf8');
  assert(!updateStatus(Object.assign({}, good, { file: badFile })).ok, '坏 JSON 应失败');

  // 4. parseArgs
  const a = parseArgs(['--version', '1.2.3', '--commit', 'abc', '--flag']);
  assert(a.version === '1.2.3' && a.commit === 'abc' && a.flag === true, 'parseArgs 应解析值选项与布尔开关：' + JSON.stringify(a));

  console.log('PASS update-release-status.js（4 组断言：正例只改 GitHub、错误版本拒绝不写、缺参/坏 JSON 失败、参数解析）');
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
