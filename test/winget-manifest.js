// test/winget-manifest.js — WinGet 三份清单的内部一致性 + 同步脚本行为
//
// 为什么需要：
//   - 三份 manifest 的 PackageVersion / URL / SHA / ReleaseDate 靠人复制，任何一处漂移
//     在 `winget validate` 之前都不会被发现；
//   - v0.9.0 Release 尚未创建时，SHA256 只有发布后才能确定，不能预填假值；发布后由
//     scripts/sync-winget.js 一条命令回填。
// 本套件守住：当前清单内部自洽；同步脚本能正确改写三份文件；篡改版本/URL/SHA 必被发现。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'sync-winget.js');
const SYNC = require('../scripts/sync-winget.js');
const releaseStatus = require('../lib/release-status.js');
const VERSION = require('../lib/version.js').VERSION;
const LIVE_DIR = path.join(ROOT, 'installer', 'winget');

// 发布状态主源：docs/RELEASE-STATUS.json；读取失败/版本不符时才回退旧指南头部。
function guidePending() {
  const fromStatus = releaseStatus.guidePending(VERSION);
  if (fromStatus !== null) return fromStatus;
  try {
    const p = path.join(ROOT, 'docs', 'release-guide-v' + VERSION + '.md');
    const head = fs.readFileSync(p, 'utf8').split(/\r?\n/).slice(0, 25).join('\n');
    return /待发布/.test(head) && !/已发布/.test(head);
  } catch (e) { return false; }
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const f of Object.values(SYNC.FILES)) fs.copyFileSync(path.join(src, f), path.join(dst, f));
}

// 1. 当前仓库清单：内部一致；未发布期间允许落后于 VERSION，但不能冒充已发布
{
  const pending = guidePending();
  const r = SYNC.check({ dir: LIVE_DIR, allowPending: true });
  assert(r.ok, '当前 WinGet 清单内部不一致：' + r.problems.join('; '));
  assert(r.id === 'ShuiQiongChuYunQiShi.disk-clean', 'PackageIdentifier 异常：' + r.id);
  const strict = SYNC.check({ dir: LIVE_DIR, allowPending: false });
  if (r.version !== VERSION) {
    // 清单落后：WinGet 未同步时 --allow-pending 应标记 pendingSkip；
    // 严格模式必须失败并说明版本落后（若 pendingSkip 为 false，说明 WinGet 已 published，
    // 这时应该真的去同步清单，而不是放宽测试）。
    assert(r.pendingSkip === true,
      'WinGet 清单落后但 --allow-pending 未标记 pendingSkip（winget 已 published？请运行 sync-winget）');
    assert(!strict.ok && /PackageVersion|清单版本/.test(strict.problems.join('; ')),
      '清单落后时严格检查应提示版本不一致（清单=' + r.version + ' 当前=' + VERSION + '）');
  } else {
    assert(strict.ok, '版本一致时严格检查应通过：' + strict.problems.join('; '));
  }
}

// 1a. RELEASE-STATUS.json 是发布状态主源：校验合法且 WinGet 渠道版本与清单一致
{
  const st = releaseStatus.load();
  const vr = releaseStatus.validate(st);
  assert(vr.ok, 'RELEASE-STATUS.json 校验失败：' + vr.problems.join('; '));
  const live = SYNC.check({ dir: LIVE_DIR, allowPending: true });
  assert(live.version === st.channels.winget.version,
    'WinGet 清单版本 ' + live.version + ' 与 RELEASE-STATUS.winget.version ' + st.channels.winget.version + ' 不一致');
  // 只有 WinGet 清单已跟上 GitHub 版本时才逐字节比对；分发暂停期间清单故意落后
  // （RELEASE-STATUS.winget.status = pending-pr），此时比对会误报“不一致”。
  if (st.channels.github.status === 'released' && st.channels.winget.version === st.channels.github.version) {
    const a = st.channels.github.assets.installer;
    assert(live.sha256.toLowerCase() === String(a.sha256).toLowerCase() && live.url.indexOf(a.name) >= 0,
      'RELEASE-STATUS.github 资产哈希/名称与 WinGet 清单不一致');
  } else if (st.channels.github.status === 'released') {
    assert(st.channels.winget.status !== 'published',
      'WinGet 清单落后于 GitHub 版本时不得标为 published（应为 pending-pr/pending）');
  }
}

// 1b. 指南已发布且 WinGet 已同步到当前版本时：清单 SHA/URL 必须与发布指南头部记录一致
//     （分发暂停期间清单故意落后，此时不能拿新版本的资产去比对旧清单）
{
  const guidePath = path.join(ROOT, 'docs', 'release-guide-v' + VERSION + '.md');
  let wingetVersion = null;
  try { wingetVersion = releaseStatus.load().channels.winget.version; } catch (e) { wingetVersion = null; }
  if (fs.existsSync(guidePath) && !guidePending() && wingetVersion === VERSION) {
    const head = fs.readFileSync(guidePath, 'utf8').split(/\r?\n/).slice(0, 25).join('\n');
    const m = /安装器 sha256 `([0-9a-fA-F]{64})`/.exec(head);
    assert(m, '已发布指南头部缺少安装器 sha256 记录');
    const live = SYNC.check({ dir: LIVE_DIR, allowPending: false });
    assert(live.ok, '已发布后清单严格检查应通过：' + live.problems.join('; '));
    assert(live.sha256.toLowerCase() === m[1].toLowerCase(),
      '清单 InstallerSha256 与发布指南不一致：清单=' + live.sha256 + ' 指南=' + m[1]);
    assert(live.url.indexOf('/v' + VERSION + '/') >= 0, '清单 InstallerUrl 应指向 v' + VERSION + '：' + live.url);
  }
}

// 2. 同步脚本：临时目录里把三份清单同步到当前 VERSION，并校验 URL/SHA/日期
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-winget-'));
try {
  copyDir(LIVE_DIR, tmp);
  const sha = '0123456789ABCDEF'.repeat(4);
  const r = SYNC.syncManifests({ dir: tmp, version: VERSION, sha256: sha.toLowerCase(), date: '2026-12-21' });
  assert(r.ok, 'syncManifests 应成功：' + r.problems.join('; '));
  const checked = SYNC.check({ dir: tmp, allowPending: false });
  assert(checked.ok, '同步后严格检查应通过：' + checked.problems.join('; '));
  assert(checked.version === VERSION, '同步后版本应为 ' + VERSION);
  assert(checked.sha256 === sha, 'SHA 应统一大写保存，实际 ' + checked.sha256);
  assert(checked.url === SYNC.expectedUrl(VERSION), 'URL 应指向 v' + VERSION + ' 资产：' + checked.url);
  const instText = fs.readFileSync(path.join(tmp, SYNC.FILES.installer), 'utf8');
  assert(/ReleaseDate:\s*2026-12-21/.test(instText), 'ReleaseDate 应写入清单');
  assert(instText.indexOf('取自') >= 0, '同步不应删除说明注释');

  // CLI 路径（--check / --version --sha-file）
  const cliCheck = spawnSync(process.execPath, [SCRIPT, '--check', '--dir', tmp], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  assert(cliCheck.status === 0, 'CLI --check 同步后应 exit 0，实际 ' + cliCheck.status + ' ' + cliCheck.stderr);
  const shaFile = path.join(tmp, 'setup.sha256');
  fs.writeFileSync(shaFile, 'deadbeef'.repeat(8) + '  disk-clean-setup.exe\n', 'utf8');
  const cliSync = spawnSync(process.execPath, [SCRIPT, '--version', VERSION, '--sha-file', shaFile, '--date', '2026-12-22', '--dir', tmp], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
  });
  assert(cliSync.status === 0, 'CLI --sha-file 同步应 exit 0，实际 ' + cliSync.status + ' ' + cliSync.stderr);
  const after = SYNC.check({ dir: tmp, allowPending: false });
  assert(after.ok && after.sha256 === 'DEADBEEF'.repeat(8) && after.date === '2026-12-22',
    'CLI --sha-file 后清单应更新：' + JSON.stringify({ ok: after.ok, sha: after.sha256, date: after.date, problems: after.problems }));

  // 2b. --dry-run：完整校验但不写盘（R8 分发恢复前的预览）
  {
    const tDry = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-winget-dry-'));
    try {
      copyDir(LIVE_DIR, tDry);
      const before = {};
      for (const f of Object.values(SYNC.FILES)) before[f] = fs.readFileSync(path.join(tDry, f), 'utf8');
      const drySha = 'ab'.repeat(32);
      const dry = SYNC.syncManifests({ dir: tDry, version: VERSION, sha256: drySha, date: '2026-12-26', dryRun: true });
      assert(dry.ok && dry.dryRun === true && dry.version === VERSION && dry.sha256 === drySha.toUpperCase(),
        'dry-run 应返回校验结果并标 dryRun：' + JSON.stringify(dry));
      assert(dry.url === SYNC.expectedUrl(VERSION), 'dry-run 应给出预期 InstallerUrl');
      for (const f of Object.values(SYNC.FILES)) {
        assert(fs.readFileSync(path.join(tDry, f), 'utf8') === before[f], 'dry-run 不得改动清单文件：' + f);
      }
      const cliDry = spawnSync(process.execPath, [SCRIPT, '--version', VERSION, '--sha256', drySha, '--date', '2026-12-26', '--dry-run', '--dir', tDry], {
        cwd: ROOT, encoding: 'utf8', windowsHide: true,
      });
      assert(cliDry.status === 0 && /dry-run/.test(cliDry.stdout) && /未写入/.test(cliDry.stdout),
        'CLI --dry-run 应成功并说明未写入：' + cliDry.status + ' ' + cliDry.stdout + cliDry.stderr);
      for (const f of Object.values(SYNC.FILES)) {
        assert(fs.readFileSync(path.join(tDry, f), 'utf8') === before[f], 'CLI dry-run 不得改动清单文件：' + f);
      }
      const dryBad = SYNC.syncManifests({ dir: tDry, version: VERSION, sha256: 'nothex', date: '2026-12-26', dryRun: true });
      assert(!dryBad.ok && dryBad.problems.length > 0, 'dry-run 也必须校验非法 SHA');
      assert(SYNC.check({ dir: tDry, allowPending: true }).ok, 'dry-run 后清单仍应内部一致（未被改写）');
    } finally { try { fs.rmSync(tDry, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
  }

  // 3. 负例/篡改：任何一项漂移必须被 check 发现
  const original = fs.readFileSync(path.join(tmp, SYNC.FILES.version), 'utf8');
  fs.writeFileSync(path.join(tmp, SYNC.FILES.version), original.replace(/^PackageVersion:.*$/m, 'PackageVersion: 1.2.3'), 'utf8');
  const mismatch = SYNC.check({ dir: tmp, allowPending: true });
  assert(!mismatch.ok && /不一致/.test(mismatch.problems.join('; ')), '三份清单版本不一致必须失败');
  fs.writeFileSync(path.join(tmp, SYNC.FILES.version), original, 'utf8');

  const instFile = path.join(tmp, SYNC.FILES.installer);
  const instOriginal = fs.readFileSync(instFile, 'utf8');
  fs.writeFileSync(instFile, instOriginal.replace(/InstallerUrl:.*/, 'InstallerUrl: https://example.invalid/x.exe'), 'utf8');
  const badUrl = SYNC.check({ dir: tmp, allowPending: true });
  assert(!badUrl.ok && /InstallerUrl/.test(badUrl.problems.join('; ')), '错误 URL 必须失败');
  fs.writeFileSync(instFile, instOriginal.replace(/InstallerSha256:.*/, 'InstallerSha256: nothex'), 'utf8');
  const badSha = SYNC.check({ dir: tmp, allowPending: true });
  assert(!badSha.ok && /InstallerSha256/.test(badSha.problems.join('; ')), '非十六进制 SHA 必须失败');
  fs.writeFileSync(instFile, instOriginal.replace(/ReleaseDate:.*/, 'ReleaseDate: 2026-02-30'), 'utf8');
  const badDate = SYNC.check({ dir: tmp, allowPending: true });
  assert(!badDate.ok && /ReleaseDate/.test(badDate.problems.join('; ')), '非法日期必须失败');
  fs.writeFileSync(instFile, instOriginal, 'utf8');

  // sync 输入校验
  const badSync = SYNC.syncManifests({ dir: tmp, version: 'bad', sha256: 'zz', date: '2026/12/21' });
  assert(!badSync.ok && badSync.problems.length === 3, '非法同步参数必须在写盘前被拒绝');

  // 4. 原子写失败回滚：第三个文件写失败时，前两个被改动的文件必须恢复原内容
  {
    const statefile = require('../lib/statefile.js');
    const t2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-winget-rb-'));
    try {
      copyDir(LIVE_DIR, t2);
      const instPath = path.join(t2, SYNC.FILES.installer);
      const before = fs.readFileSync(instPath, 'utf8');
      let calls = 0;
      const newSha = 'deadbeef'.repeat(8);
      const rFail = SYNC.syncManifests({
        dir: t2, version: VERSION, sha256: newSha, date: '2026-12-22',
        atomicWrite: function (target, data) {
          calls++;
          if (calls === 3) return { ok: false, error: 'injected write failure' };
          return statefile.atomicWriteFileSync(target, data);
        },
      });
      assert(!rFail.ok && /写入清单失败/.test(rFail.problems.join('; ')) && calls === 3,
        '第 3 个文件写失败应返回失败：' + JSON.stringify(rFail));
      assert(fs.readFileSync(instPath, 'utf8') === before, '写入失败后已写的 installer 清单必须回滚为原内容');
      assert(SYNC.check({ dir: t2, allowPending: true }).ok, '回滚后三份清单应恢复内部一致');
    } finally { try { fs.rmSync(t2, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
  }

  // 5. 写后自检：注入了错误内容（版本被改成 9.9.9）必须被发现并回滚
  {
    const statefile = require('../lib/statefile.js');
    const t3 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-winget-post-'));
    try {
      copyDir(LIVE_DIR, t3);
      const versionPath = path.join(t3, SYNC.FILES.version);
      const before = fs.readFileSync(versionPath, 'utf8');
      let first = true;
      const rBad = SYNC.syncManifests({
        dir: t3, version: VERSION, sha256: 'cafebabe'.repeat(8), date: '2026-12-22',
        atomicWrite: function (target, data) {
          if (first) {
            first = false;
            return statefile.atomicWriteFileSync(target, String(data).replace(/^PackageVersion:.*$/m, 'PackageVersion: 9.9.9'));
          }
          return statefile.atomicWriteFileSync(target, data);
        },
      });
      assert(!rBad.ok && /写后自检失败|写后内容不一致/.test(rBad.problems.join('; ')),
        '写后自检应发现错误内容：' + JSON.stringify(rBad));
      assert(fs.readFileSync(versionPath, 'utf8') === before, '写后自检失败后必须回滚 version 清单');
      assert(SYNC.check({ dir: t3, allowPending: true }).ok, '写后自检回滚后三份清单应恢复一致');
    } finally { try { fs.rmSync(t3, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

console.log('PASS winget-manifest.js（三份清单一致性、同步脚本、负例篡改检测）');
