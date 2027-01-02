// scripts/approval.js — 发布审批门禁（S4：唯一一处脚本级硬拦）
//
// ============================ 这个门禁到底防什么 ============================
// 必须说清楚，否则就是制造假安全感（参考项目的失效插件正是这个反面教材）。
//
// 发布审批**唯一路径**（2027-01-02 起）：码头审批（wharf）。
//   wharf release disk-clean --version <v>   （生成待审批）
//     → 码头看板「审批」→ 待审批 →「通过并执行」
//     → 码头 job 调 publish-release.ps1 <v> -ApprovalFile <wharf-approval.json>
//   - 本脚本的 check 只校验码头审批文件（--wharf-approval）：绑定 version + commit、
//     confirmed:true、TTL；若码头审批带 artifacts，逐件比对 sha256；不带时是 commit 级，
//     字节级由 scripts/fingerprint.js（产物 build-info 的 commit == HEAD）补上。
//   - 本机人工审批（approval.js confirm / --session / request / list / revoke）**已停用**：
//     这些命令只输出"已停用，请走码头审批"并退出 1；不再签发、读取或管理本地审批文件。
//   - publish-release.ps1 强制要求 -ApprovalFile（无则直接拒绝并提示走 wharf release）。
//
// 它**能**防住：无审批发布；--yes/--force 旁路；审批后产物被换（fingerprint + artifacts）；
// 过期（30 分钟 TTL）；版本错配；审批文件损坏（JSON 失败即失败）。
// 它**不能**防住：一个能在本机任意写文件的代理——这是本机方案的原理性上限；
// 真正的边界是发布凭据（GH_TOKEN / NPM_TOKEN）不出现在该代理可达的环境里。
//
// 定位写在这里、也写在 docs/RELEASE-PLAYBOOK.md 与 docs/WHARF-APPROVAL.md，三处必须一致。
// ==========================================================================
//
// 用法：
//   node scripts/approval.js check [--version <v>] [--ttl <min>] --wharf-approval <path>   门禁：退出码 0/1
//   （request / confirm / list / revoke 已停用：仅返回错误提示，请走码头审批）
'use strict';
const fs = require('fs');
const path = require('path');
const manifest = require('./manifest.js');
const fp = require('./fingerprint.js');
const versionLib = require('../lib/version.js');

// 显式拒绝的"看起来能绕过门禁"的参数：宁可报错，也不要让人以为存在旁路
const FORBIDDEN_FLAGS = ['--yes', '-y', '--force', '-f', '--skip-approval', '--no-approval', '--override'];

function argOf(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return (i >= 0 && process.argv[i + 1] !== undefined) ? process.argv[i + 1] : fallback;
}

function fail(msg, hint) {
  console.error('\u2717 ' + msg);
  if (hint) console.error('  \u2192 ' + hint);
  return 1;
}

// ---------------------------------------------------------------- 本地人工审批已停用
// 2027-01-02 起：发布审批只走码头审批（wharf）。本地 confirm/--session/request/list/revoke
// 全部停用——不签发、不读取、不管理本地审批文件。
function localApprovalDisabled(cmd, version) {
  return fail('本地人工审批已停用（' + cmd + '）：发布审批只走码头审批（wharf）',
    '走码头：wharf release disk-clean --version v' + version + '（生成待审批）→ 看板「审批」→「通过并执行」');
}

// ---------------------------------------------------------------- check
// 判定逻辑与 IO 分开，是为了能被穷举测试：`validateDoc` 不碰文件系统，
// 产物哈希、文件存在性、当前时间都由调用方注入。于是 test/approval-gate.js 可以
// 在**没有真实产物、也不碰真实审批目录**的前提下，逐条验证"什么该放行、什么该拦"。
// 门禁这种东西如果只能靠手工点一次来确认，它对将来的改动就没有约束力。
//
// 产物字节绑定：审批里封存的 sha256 必须与当前磁盘上的每一件产物一致。
// 本机审批与码头审批共用这一段（码头审批带 artifacts 时同样逐件比对）。
// 返回 null 表示一致；否则返回拒绝结构。
function checkArtifactBinding(entries, o) {
  const artifactHash = o.hashOf;
  const fileExists = o.exists;
  const declared = {};
  for (const a of o.primary) declared[a.name] = a;
  for (const name of Object.keys(entries)) {
    if (!declared[name]) {
      return { ok: false, reason: '审批里有清单外的产物', detail: name,
        hint: '清单（disk-clean.config.json）与审批内容不一致，请重新批准' };
    }
  }
  for (const a of o.primary) {
    const entry = entries[a.name];
    if (!entry) {
      return { ok: false, reason: '审批漏了产物', detail: a.name + ' 未被批准',
        hint: '在码头看板重新批准：wharf release disk-clean --version v' + o.version + ' → 看板「通过并执行」' };
    }
    if (!fileExists(a.path)) {
      return { ok: false, reason: '产物缺失', detail: a.path, hint: '先构建：' + a.producer };
    }
    const actual = artifactHash(a.path);
    if (entry.sha256 !== actual) {
      return { ok: false, reason: '产物在批准后被改动',
        detail: a.name + '\n      批准时: ' + entry.sha256 + '\n      现在  : ' + actual,
        hint: '审批封存的是字节哈希，重新构建后必须重新批准（这正是本门禁的价值所在）' };
    }
  }
  return null;
}

// ---------------------------------------------------------------- 码头看板审批
// 码头（wharf）审批文件的真实形状（读取自 ~/.config/sop/approvals，不是猜的）：
//   { kind:'release', version, service:[...], confirmed:true,
//     confirmedAt:<epoch ms>, confirmedBy:'杜泽军', method:'ui-click', channel:'ui',
//     commit:'<完整或短哈希>', artifacts?:{ name:{sha256,size,...} } }
// 注意：release 审批通常**没有** artifacts（码头发版预检时产物未必存在）；
// 因此这里的绑定强度是 commit 级，字节级由 fingerprint.js 补上。
function normalizeVersion(v) { return String(v == null ? '' : v).trim().replace(/^[vV]/, ''); }

function headCommit() {
  const r = require('child_process').spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;
  return String(r.stdout || '').trim() || null;
}

// 前缀匹配：码头可能存完整 40 位，也可能只存短哈希。
function commitMatches(approved, head) {
  const a = String(approved || '').trim().toLowerCase();
  const h = String(head || '').trim().toLowerCase();
  if (a.length < 7 || !h) return false;
  return h.indexOf(a) === 0 || a.indexOf(h) === 0;
}

function validateWharfDoc(doc, o) {
  const now = o.now;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, reason: '码头审批结构非法', detail: '顶层应为对象' };
  }
  if (doc.kind !== 'release') {
    return { ok: false, reason: '码头审批 kind 不匹配', detail: 'kind=' + JSON.stringify(doc.kind) + '，应为 "release"' };
  }
  if (normalizeVersion(doc.version) !== o.version) {
    return { ok: false, reason: '码头审批版本不匹配',
      detail: '审批 ' + JSON.stringify(doc.version) + ' != 本次 ' + JSON.stringify(o.version),
      hint: '看板批准的是具体版本；请在本版本上重新点「通过并执行」' };
  }
  if (doc.confirmed !== true) {
    return { ok: false, reason: '码头审批未确认', detail: 'confirmed=' + JSON.stringify(doc.confirmed) + '，应为 true' };
  }
  if (!doc.confirmedBy || typeof doc.confirmedBy !== 'string' || !doc.confirmedBy.trim()) {
    return { ok: false, reason: '码头审批没有记录批准人', detail: 'confirmedBy 为空' };
  }
  const at = typeof doc.confirmedAt === 'number' ? doc.confirmedAt : Date.parse(doc.confirmedAt);
  if (!isFinite(at)) {
    return { ok: false, reason: '码头审批时间非法', detail: 'confirmedAt=' + JSON.stringify(doc.confirmedAt) };
  }
  const ageMin = (now - at) / 60000;
  if (ageMin < -2) return { ok: false, reason: '码头审批时间在未来', detail: new Date(at).toISOString() };
  if (ageMin > o.ttlMinutes) {
    return { ok: false, reason: '码头审批已过期',
      detail: Math.round(ageMin) + ' 分钟前批准，超过 ' + o.ttlMinutes + ' 分钟',
      hint: '在码头看板重新审批：wharf release disk-clean --version v' + o.version + ' → 看板「通过并执行」' };
  }
  if (!doc.commit) {
    return { ok: false, reason: '码头审批没有绑定 commit', detail: '缺少 commit 字段',
      hint: '没有 commit 就无法证明批的是这份源码' };
  }
  if (!o.commit) {
    return { ok: false, reason: '无法读取当前 HEAD', detail: 'git rev-parse HEAD 失败',
      hint: '确认当前目录是 git 仓库且 git 在 PATH' };
  }
  if (!commitMatches(doc.commit, o.commit)) {
    return { ok: false, reason: '码头审批的 commit 与当前 HEAD 不一致',
      detail: '审批 ' + doc.commit + '\n      现在 ' + o.commit,
      hint: '看板批准后源码又变了；必须重新批准' };
  }
  // 码头审批若带了产物，逐件比对字节；没有时只能到 commit 级。
  let artifactMode = 'commit';
  if (doc.artifacts && typeof doc.artifacts === 'object' && !Array.isArray(doc.artifacts) &&
      Object.keys(doc.artifacts).length) {
    const bad = checkArtifactBinding(doc.artifacts, o);
    if (bad) return bad;
    artifactMode = 'bytes';
  } else {
    // commit 级审批没有封存产物哈希，但仍要求产物存在：否则门禁会对
    // "产物缺失"给出有效结论（prism finding，2026-12-08 实测）。
    for (const a of o.primary) {
      if (!o.exists(a.path)) {
        return { ok: false, reason: '产物缺失', detail: a.path, hint: '先构建：' + a.producer };
      }
    }
  }
  return { ok: true, ageMinutes: Math.round(ageMin), by: doc.confirmedBy,
    channel: 'wharf', artifactMode: artifactMode,
    artifacts: doc.artifacts ? Object.keys(doc.artifacts).length : 0 };
}

function validateWharf(version, ttlMinutes, file) {
  if (!file) return { ok: false, reason: '没有码头审批文件', detail: '--wharf-approval 为空' };
  if (!fs.existsSync(file)) {
    return { ok: false, reason: '码头审批文件不存在', detail: file,
      hint: '看板批准后由码头 job 传入（publish-release.ps1 <ver> -ApprovalFile <wharf-approval.json>）' };
  }
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) { return { ok: false, reason: '码头审批文件不可读', detail: (e && e.message) || String(e) }; }
  let doc;
  try { doc = JSON.parse(text); }
  catch (e) { return { ok: false, reason: '码头审批文件不是合法 JSON', detail: (e && e.message) || String(e) }; }
  return validateWharfDoc(doc, {
    version: version,
    ttlMinutes: ttlMinutes,
    commit: headCommit(),
    primary: manifest.primaryAssets(version),
    hashOf: fp.sha256File,
    exists: fs.existsSync,
    now: Date.now(),
  });
}

function cmdCheck(version, ttlMinutes, wharfFile) {
  if (!wharfFile) {
    return fail('发布审批只接受码头审批文件（--wharf-approval <path>）',
      '走码头：wharf release disk-clean --version v' + version + '（生成待审批）→ 看板「审批」→「通过并执行」；本机 approval.js confirm 已停用');
  }
  const r = validateWharf(version, ttlMinutes, wharfFile);
  if (r.ok) {
    console.log('\u2713 发布审批有效：v' + version + ' by ' + r.by +
      '（' + r.ageMinutes + ' 分钟前，码头看板审批）');
    console.log('  批准渠道：码头看板（wharf）');
    console.log('  绑定强度：' + (r.artifactMode === 'bytes'
      ? '字节级（审批封存了 ' + r.artifacts + ' 件产物 sha256）'
      : 'commit 级（审批绑定 commit；产物字节由 fingerprint.js 断言）'));
    return 0;
  }
  console.error('\u2717 发布被拦截：' + r.reason);
  if (r.detail) console.error('    ' + r.detail);
  if (r.hint) console.error('    \u2192 ' + r.hint);
  return 1;
}

// ---------------------------------------------------------------- main
function main() {
  const argv = process.argv.slice(2);
  for (const bad of FORBIDDEN_FLAGS) {
    if (argv.indexOf(bad) >= 0) {
      return fail('参数 ' + bad + ' 不能用于审批：审批必须由人显式完成，任何 --yes 类开关都不代替它',
        '由人走码头审批：wharf release disk-clean --version <v> → 看板「通过并执行」');
    }
  }
  const cmd = argv[0];
  const version = argOf('version', versionLib.VERSION);
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    return fail('版本号非法：' + version, '形如 0.7.1');
  }
  // 审批对象必须就是源码当前版本。否则会出现"批准了 0.7.2、却按 0.7.1 发出去"
  // 这类错配——版本号是单一事实源（lib/version.js），门禁不认第二份事实。
  if (cmd === 'check' && version !== versionLib.VERSION) {
    return fail('审批版本与源码版本不一致：' + version + ' vs lib/version.js ' + versionLib.VERSION,
      '先 bump 版本：node scripts/bump-version.js ' + versionLib.VERSION + ' ' + version + '，再批准');
  }
  const ttl = Number(argOf('ttl', manifest.approvalTtlMinutes())) || manifest.approvalTtlMinutes();
  const wharfApproval = argOf('wharf-approval', '');

  switch (cmd) {
    case 'request':
    case 'confirm':
    case 'list':
    case 'revoke':
      return localApprovalDisabled(cmd, version);
    case 'check': return cmdCheck(version, ttl, wharfApproval);
    default:
      console.log([
        'disk-clean 发布审批门禁（S4）——只走码头审批（wharf）',
        '',
        '用法: node scripts/approval.js check [--version <x.y.z>] [--ttl <min>] --wharf-approval <path>',
        '',
        '说明:',
        '  发布审批唯一路径 = 码头审批：wharf release disk-clean --version v<x.y.z>（生成待审批）',
        '  → 码头看板「审批」→ 待审批 →「通过并执行」→ 码头 job 带 -ApprovalFile 调 publish-release.ps1。',
        '  request / confirm / list / revoke（本地人工审批）已停用；check 只接受 --wharf-approval。',
        '  没有 --yes / --force / --skip-approval：这些参数会被直接拒绝。',
        '  能力边界见本文件头部注释与 docs/RELEASE-PLAYBOOK.md。',
      ].join('\n'));
      return cmd ? 1 : 0;
  }
}

module.exports = { validateWharf, validateWharfDoc, commitMatches };
if (require.main === module) process.exit(main());
