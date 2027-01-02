// test/approval-gate.js — 发布审批门禁的行为验证（S4；只走码头审批）
//
// 为什么门禁必须有测试：
//   参考项目（navigator）的教训是——**只有脚本级拦截是真的，而它家真正的拦截机制
//   恰恰是"以为有、其实早已失效"**：那个 deploy-guard 插件的正则只匹配已经删掉的旧
//   脚本，对现役命令毫无作用，团队却在"有防护"的错觉里运行了很久。
//   一个门禁如果只能靠"发布前手工点一次"来确认它有效，那么它一旦被改坏，
//   没有任何东西会告诉你——直到某次真的不该发的东西被发出去。
//
// 2027-01-02 起发布审批只走码头审批（wharf）：本机 approval.js confirm/--session 已停用。
// 这里验证三件事：
//   1. 码头审批校验（validateWharfDoc）：什么该放行、什么必须被拦（纯函数，不碰文件系统）；
//   2. 本地人工审批入口（request/confirm/list/revoke）被拒并提示走码头；check 只接受 --wharf-approval；
//   3. 发布脚本 publish-release.ps1 必须强制 -ApprovalFile，且审批门禁排在任何写操作之前。
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const approval = require('../scripts/approval.js');
const approvalScript = path.join(ROOT, 'scripts', 'approval.js');

const VERSION = require('../lib/version.js').VERSION;
const NOW = Date.parse('2026-09-12T12:00:00Z');
const TTL = 30;

// 假产物：两个"文件"，内容由我们控制，哈希即内容哈希
const FILES = {
  'C:/fake/disk-clean-win-x64.exe': 'ENGINE-BYTES',
  'C:/fake/disk-clean-setup-0.7.1.exe': 'INSTALLER-BYTES',
};
const PRIMARY = [
  { name: 'disk-clean-win-x64.exe', path: 'C:/fake/disk-clean-win-x64.exe', role: 'engine', producer: 'scripts/build-sea.ps1' },
  { name: 'disk-clean-setup-0.7.1.exe', path: 'C:/fake/disk-clean-setup-0.7.1.exe', role: 'installer', producer: 'scripts/build-installer.ps1' },
];
function sha(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
const HASH = {
  'C:/fake/disk-clean-win-x64.exe': sha('ENGINE-BYTES'),
  'C:/fake/disk-clean-setup-0.7.1.exe': sha('INSTALLER-BYTES'),
};

// ---------------------------------------------------------------- 码头看板审批（唯一签发来源）
// 码头审批是 commit 级绑定（通常没有 artifacts），本项目再用 fingerprint 补字节级。
// 这些用例验证"哪种码头审批才该放行"，与 wharf 的实际文件形状一致。
const HEAD = '4454ae4aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
function wharfDoc(over) {
  return Object.assign({
    kind: 'release',
    version: VERSION,
    service: ['disk-clean'],
    confirmed: true,
    confirmedAt: NOW - 5 * 60000,
    confirmedBy: '杜泽军',
    method: 'ui-click',
    channel: 'ui',
    commit: HEAD,
  }, over || {});
}
function validateWharf(doc, over) {
  const o = Object.assign({
    version: VERSION,
    ttlMinutes: TTL,
    commit: HEAD,
    primary: PRIMARY,
    hashOf: (p) => HASH[p],
    exists: (p) => Object.prototype.hasOwnProperty.call(FILES, p),
    now: NOW,
  }, over || {});
  return approval.validateWharfDoc(doc, o);
}

const results = [];
function it(name, fn) {
  try { fn(); results.push({ name: name, ok: true }); }
  catch (e) { results.push({ name: name, ok: false, err: (e && e.message) || String(e) }); }
}

// ---------------------------------------------------------------- 码头审批：应当放行
it('码头审批：合法（commit 匹配、无 artifacts → commit 级绑定）', () => {
  const r = validateWharf(wharfDoc());
  assert(r.ok, '应当放行，实际被拦：' + r.reason + ' / ' + (r.detail || ''));
  assert(r.channel === 'wharf', '渠道应标为 wharf');
  assert(r.artifactMode === 'commit', '没有 artifacts 时是 commit 级，实际：' + r.artifactMode);
});

it('码头审批：version 的 v 前缀与 x.y.z 等价', () => {
  const r = validateWharf(wharfDoc({ version: 'v' + VERSION }));
  assert(r.ok, 'v 前缀应等价，实际被拦：' + r.reason);
});

it('码头审批：带 artifacts 且哈希一致 → 字节级绑定', () => {
  const r = validateWharf(wharfDoc({ artifacts: {
    'disk-clean-win-x64.exe': { sha256: HASH['C:/fake/disk-clean-win-x64.exe'], size: 12 },
    'disk-clean-setup-0.7.1.exe': { sha256: HASH['C:/fake/disk-clean-setup-0.7.1.exe'], size: 15 },
  } }));
  assert(r.ok, '应当放行，实际被拦：' + r.reason);
  assert(r.artifactMode === 'bytes', '应识别为字节级绑定');
});

// ---------------------------------------------------------------- 码头审批：应当拦截
it('码头审批：commit 级也要求产物存在（缺产物不得报有效）', () => {
  const r = validateWharf(wharfDoc(), { exists: () => false });
  assert(!r.ok, '产物缺失竟然放行');
  assert(r.reason === '产物缺失', '实际：' + r.reason);
});

it('码头审批：拦截未确认 / 无批准人 / 过期 / 版本不符', () => {
  assert(!validateWharf(wharfDoc({ confirmed: false })).ok, 'confirmed:false 竟然放行');
  assert(!validateWharf(wharfDoc({ confirmedBy: '' })).ok, '无批准人竟然放行');
  assert(!validateWharf(wharfDoc({ confirmedAt: NOW - 31 * 60000 })).ok, '过期竟然放行');
  assert(!validateWharf(wharfDoc({ version: '0.0.1' })).ok, '版本不符竟然放行');
});

it('码头审批：拦截 commit 不匹配（批准后源码又变了）', () => {
  const r = validateWharf(wharfDoc({ commit: 'deadbee' + '0'.repeat(33) }));
  assert(!r.ok, 'commit 不匹配竟然放行');
  assert(r.reason.indexOf('commit') >= 0, '理由应提到 commit，实际：' + r.reason);
  assert(!validateWharf(wharfDoc({ commit: '' })).ok, '没有 commit 竟然放行');
});

it('码头审批：带 artifacts 但产物被换掉 → 拦截', () => {
  const r = validateWharf(wharfDoc({ artifacts: {
    'disk-clean-win-x64.exe': { sha256: sha('SOMETHING-ELSE') },
    'disk-clean-setup-0.7.1.exe': { sha256: HASH['C:/fake/disk-clean-setup-0.7.1.exe'] },
  } }));
  assert(!r.ok, '产物哈希不一致竟然放行');
  assert(r.reason === '产物在批准后被改动', '实际：' + r.reason);
});

// ---------------------------------------------------------------- 本地人工审批入口已停用
function runApproval(args) {
  let code = 0, out = '';
  try {
    out = execFileSync(process.execPath, [approvalScript].concat(args),
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    code = e.status === null ? -1 : e.status;
    out = String(e.stdout || '') + String(e.stderr || '');
  }
  return { code: code, out: out };
}

it('本地人工审批入口已停用：request / confirm / list / revoke 均被拒并提示走码头', () => {
  const cases = [
    ['request', '--version', VERSION],
    ['confirm', '--version', VERSION, '--by', '张三'],
    ['confirm', '--version', VERSION, '--by', '张三', '--session'],
    ['list'],
    ['revoke', '--version', VERSION],
  ];
  for (const args of cases) {
    const r = runApproval(args);
    assert(r.code !== 0, 'approval.js ' + args[0] + ' 已停用，竟然 exit 0：' + r.out.trim().slice(0, 120));
    assert(r.out.indexOf('本地人工审批已停用') >= 0 && r.out.indexOf('码头') >= 0,
      'approval.js ' + args[0] + ' 应明确说明本地审批已停用并提示走码头，实际：' + r.out.trim().slice(0, 160));
  }
});

it('check 只接受码头审批文件（无 --wharf-approval 被拒）', () => {
  const r = runApproval(['check', '--version', VERSION]);
  assert(r.code !== 0, 'check 无 --wharf-approval 竟然放行');
  assert(r.out.indexOf('只接受码头审批文件') >= 0 && r.out.indexOf('--wharf-approval') >= 0,
    '应明确只接受 --wharf-approval，实际：' + r.out.trim().slice(0, 160));
});

// ---------------------------------------------------------------- 参数层
it('拒绝 --yes / --force 之类的旁路开关', () => {
  for (const flag of ['--yes', '--force', '--skip-approval']) {
    const r = runApproval(['check', '--version', VERSION, flag]);
    assert(r.code !== 0, flag + ' 竟然没有让门禁报错（存在旁路就等于没有门禁）');
    assert(r.out.indexOf('不能用于审批') >= 0, flag + ' 的报错应说明它不能代替审批，实际：' + r.out.trim().slice(0, 120));
  }
});

it('审批版本必须与 lib/version.js 一致', () => {
  const bogus = VERSION === '9.9.9' ? '8.8.8' : '9.9.9';
  const r = runApproval(['check', '--version', bogus]);
  assert(r.code !== 0, '审批版本与源码版本不一致时应当失败');
  assert(r.out.indexOf('不一致') >= 0, '应当说明版本不一致，实际：' + r.out.trim().slice(0, 120));
});

it('发布脚本：资产名必须展开 ${version} 占位符（v0.7.1 已发布缺陷）', () => {
  // v0.7.1 实际发出去的文件里带着字面量 `disk-clean-setup-${version}.exe`：
  // 清单的 name 和 path 都写了 ${version} 占位符，但脚本只展开了 path。
  // 后果有两层——远端资产查不到（报成一句莫名其妙的 "remote setup size != local"），
  // 以及**把未展开的占位符写进了已发布的 checksums.txt 与 SHA256SUMS.txt**。
  // 后者才是真问题：用户拿到的是自相矛盾的校验文件。
  // 所以这里静态禁止"直接拿 $xxxAsset.name 当远端名"，必须经 ManifestName 展开。
  const fs = require('fs');
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-release.ps1'), 'utf8');
  const offenders = (src.match(/=\s*\$\w+Asset\.name/g) || []);
  assert(offenders.length === 0,
    '发布脚本里出现了未展开的资产名赋值（' + offenders.join(', ') +
    '）——必须写成 `ManifestName $xxxAsset`，否则 ${version} 会原样写进发布产物');
  assert(/function ManifestName/.test(src), '发布脚本应提供 ManifestName 来展开资产名');
});

it('发布脚本：必须强制 -ApprovalFile（码头审批唯一路径）', () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-release.ps1'), 'utf8');
  assert(/if \(-not \$ApprovalFile\)\s*\{[\s\S]{0,600}Fail \(/.test(src),
    'publish-release.ps1 必须在未传 -ApprovalFile 时直接 Fail（发布审批只走码头）');
  assert(/Release blocked: release approval is wharf-only/.test(src),
    '缺 -ApprovalFile 的拒绝信息应明确 wharf-only（提示走 wharf release）');
  assert(/\$gateArgs\s*=\s*@\('scripts\\approval\.js',\s*'check',\s*'--version',\s*\$ver,\s*'--wharf-approval',\s*\$ApprovalFile\)/.test(src),
    "$gateArgs 必须固定为 approval.js check --version $ver --wharf-approval $ApprovalFile");
  assert(!/approval\.js confirm --version \$ver/.test(src),
    'publish-release.ps1 不得再提示本地 approval.js confirm（已停用）');
});

it('release-guide 生成器模板：审批步骤只写码头（不再生成 approval.js confirm/request 命令）', () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'dev.js'), 'utf8');
  // 只禁止"作为命令生成"的本地审批步骤（模板/帮助里的 `node scripts\approval.js confirm|request` 或
  // `approval.js confirm --version`）；"本机 approval.js confirm 已停用"这类说明文本允许出现。
  assert(!/(?:node\s+)?scripts[\\/]+approval\.js\s+(confirm|request)/.test(src) &&
    !/approval\.js (confirm|request) --version/.test(src),
    'dev.js 不得再生成/提示本地 approval.js confirm/request 命令（本地审批已停用）');
  assert(/wharf release disk-clean --version v/.test(src),
    'dev.js 的 release-guide 模板应写码头审批步骤（wharf release disk-clean --version v<ver>）');
});

it('门禁位置：approval check 必须排在任何写操作之前', () => {
  // 门禁"存在"和门禁"在正确的位置"是两件事。若有人把审批检查挪到创建 tag 之后，
  // 门禁依然会拦住本次发布，但**已经在远端留下了 tag**——不可逆的副作用先发生了。
  const fs = require('fs');
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-release.ps1'), 'utf8');
  const lines = src.split(/\r?\n/);
  const gateAt = lines.findIndex((l) => l.indexOf('approval.js') >= 0);
  assert(gateAt >= 0, 'publish-release.ps1 里没有调用 approval.js —— 发布流程没有审批门禁');
  // 门禁"被调用"与门禁"收到正确参数"也是两件事：e914ce2 把赋值粘在 Write-Output 行尾，
  // PowerShell 解析通过但 $gateArgs 永远为空，门禁每次都报"没有审批"。
  const glued = lines.filter((l) => l.indexOf('Write-Output') >= 0 && /=\s*@\(/.test(l));
  assert(glued.length === 0,
    'Write-Output 与赋值粘在同一行，赋值会被当成 Write-Output 的参数（变量永远为空）：\n      ' + glued.join('\n      '));
  const WRITE_VERBS = ["'push'", "'tag'", "'create'", "'upload'", "'edit'", "'delete'"];
  const offenders = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('RunNative') < 0) continue;
    if (!WRITE_VERBS.some((v) => lines[i].indexOf(v) >= 0)) continue;
    if (i < gateAt) offenders.push('第 ' + (i + 1) + ' 行：' + lines[i].trim());
  }
  assert(offenders.length === 0,
    '这些写操作排在审批门禁之前，未获批准的发布也会先产生副作用：\n      ' + offenders.join('\n      '));
});

// ---------------------------------------------------------------- 结果
const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log('  x ' + r.name + '\n      ' + r.err);
}
if (failed.length) throw new Error('FAIL: ' + failed.length + '/' + results.length + ' 项审批门禁断言未通过');
console.log('PASS approval-gate: ' + results.length + ' 项断言；码头审批校验（commit/版本/TTL/artifacts）、' +
  '本地人工审批入口停用、-ApprovalFile 强制与无旁路开关均已验证');
