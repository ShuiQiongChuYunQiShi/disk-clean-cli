// scripts/approval.js — 发布审批门禁（S4：唯一一处脚本级硬拦）
//
// ============================ 这个门禁到底防什么 ============================
// 必须说清楚，否则就是制造假安全感（参考项目的失效插件正是这个反面教材）。
//
// 它**能**防住：
//   - 顺手发布 / 默认发布：没有审批文件，publish-release.ps1 直接 exit 1。
//   - 橡皮图章：没有 --yes、没有 --force、没有 --skip-approval 这类开关。
//   - 审批之后产物被换掉：审批把**每个产物的 sha256** 一并封存，重新构建后哈希变了，
//     门禁就拒绝——"人看过的那份"和"要发出去的那份"必须是同一份字节。
//   - 陈旧审批：默认 30 分钟时效，过期即失效（并打印实际过了多久）。
//   - 版本错配：只接受与本次发布版本**完全相同**的字符串。
//     不接受 all / manual / 通配（参考项目正是把 "manual" 写进审批，导致复用永远不匹配）。
//   - 审批文件损坏：JSON 解析失败即失败，绝不"读不出来就当没限制"。
//
// 它**不能**防住：
//   - 一个能在本机任意写文件的代理：它可以写这份审批文件，也可以直接改这个脚本。
//     任何"本机文件 + 本机程序"的门禁都拦不住它——这是本机方案的原理性上限。
//     要真正的边界，只能让发布凭据（GH_TOKEN / NPM_TOKEN）不出现在该代理可达的环境里。
//
// 所以本门禁的定位是：**把发布从"默认动作"变成"一个刻意、留痕、与具体字节绑定的动作"**。
// 定位写在这里、也写在 docs/RELEASE-PLAYBOOK.md，两处必须一致。
//
// 两种签发来源（v0.8.1 起）：
//   1. 本机命令行：node scripts/approval.js confirm --version <v> --by "<名字>"
//      → 审批文件封存每个产物的 sha256（字节级绑定）。
//   2. 码头看板：wharf 的审批记录（--wharf-approval <path>）
//      → 人点了"通过并执行"，码头审批绑定 version + commit；
//        disk-clean 再校验 commit == HEAD、版本一致、confirmed:true、TTL，
//        并在码头审批带 artifacts 时逐件比对 sha256。
//        **强度差异必须说清**：码头审批是 commit 级绑定，不是字节级；字节级由
//        scripts/fingerprint.js（产物 build-info 的 commit == HEAD）补上。
//        码头管"人点没点"，本脚本管"批的是不是这份字节"。
// ==========================================================================
//
// 用法：
//   node scripts/approval.js request [--version <v>]              打印待批准内容 + 批准命令
//   node scripts/approval.js confirm [--version <v>] [--by <who>] 人：交互确认并落盘
//   node scripts/approval.js check   [--version <v>] [--ttl <min>] [--wharf-approval <path>] 门禁：退出码 0/1
//   node scripts/approval.js list                                 列出审批文件与是否仍有效
//   node scripts/approval.js revoke  --version <v>                撤销
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const manifest = require('./manifest.js');
const fp = require('./fingerprint.js');
const versionLib = require('../lib/version.js');

// 审批文件目录。DSK_APPROVAL_DIR 只用于测试隔离——让测试可以验证门禁行为
// 而不往真实的 ~/.disk-clean/approvals 里写垃圾（仓库已经因为"测试写真实主目录"
// 挨过一次批评，见 docs/PRODUCT-REVIEW.md 的 T1）。
const APPROVAL_DIR = process.env.DSK_APPROVAL_DIR ||
  path.join(os.homedir(), '.disk-clean', 'approvals');

// 显式拒绝的"看起来能绕过门禁"的参数：宁可报错，也不要让人以为存在旁路
const FORBIDDEN_FLAGS = ['--yes', '-y', '--force', '-f', '--skip-approval', '--no-approval', '--override'];

function argOf(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return (i >= 0 && process.argv[i + 1] !== undefined) ? process.argv[i + 1] : fallback;
}
const hasFlag = (name) => process.argv.indexOf('--' + name) >= 0;

function fail(msg, hint) {
  console.error('\u2717 ' + msg);
  if (hint) console.error('  \u2192 ' + hint);
  return 1;
}

function approvalFile(version) {
  return path.join(APPROVAL_DIR, 'release-' + version + '.json');
}

// 待批准内容：把"要发的到底是哪几个字节"算清楚
function buildPayload(version) {
  const primary = manifest.primaryAssets(version);
  const artifacts = {};
  const missing = [];
  for (const a of primary) {
    if (!fs.existsSync(a.path)) { missing.push(a); continue; }
    const st = fs.statSync(a.path);
    artifacts[a.name] = { sha256: fp.sha256File(a.path), size: st.size, role: a.role };
  }
  return { version: version, artifacts: artifacts, missing: missing, primary: primary };
}

function nowIso() { return new Date().toISOString(); }

// ---------------------------------------------------------------- request
function cmdRequest(version) {
  const p = buildPayload(version);
  if (p.missing.length) {
    return fail('产物缺失，没有可批准的内容：' + p.missing.map((a) => a.name).join(', '),
      '先构建：' + p.missing.map((a) => a.producer).join(' , '));
  }
  const payload = {
    kind: 'release',
    version: version,
    artifacts: p.artifacts,
    confirmedBy: '<填写批准人>',
    confirmedAt: '<批准时间，ISO8601>',
    note: '',
  };
  console.log('待批准的发布内容（批准 = 认可下面这些**具体字节**被发布）：');
  console.log(JSON.stringify(payload, null, 2));
  console.log('');
  console.log('批准方式（需要人来做，脚本不代劳）：');
  console.log('  node scripts/approval.js confirm --version ' + version + ' --by "你的名字"');
  console.log('');
  console.log('审批有效期 ' + manifest.approvalTtlMinutes() + ' 分钟；产物在批准后再被改动，门禁会拒绝。');
  return 0;
}

// ---------------------------------------------------------------- confirm
// 交互确认：要求人手动输入版本号。不用 --yes，也不接受管道喂进来的空内容当确认。
function cmdConfirm(version) {
  const p = buildPayload(version);
  if (p.missing.length) {
    return fail('产物缺失，不能批准：' + p.missing.map((a) => a.name).join(', '),
      '先构建：' + p.missing.map((a) => a.producer).join(' , '));
  }
  const by = argOf('by', '');
  console.log('即将批准 v' + version + ' 的以下产物：');
  for (const name of Object.keys(p.artifacts)) {
    const a = p.artifacts[name];
    console.log('  ' + name + '  sha256=' + a.sha256.slice(0, 16) + '...  size=' + a.size);
  }
  if (!by) {
    return fail('缺少 --by <批准人>', '例如：--by "张三"；审批文件要记录是谁批准的');
  }
  const channel = hasFlag('session') ? 'session' : 'interactive';
  if (channel === 'interactive') {
    // 必须由人键入完整版本号；这一输入无法被"顺手回车"糊弄过去
    process.stdout.write('请输入版本号 ' + version + ' 以确认（其他任何输入都会取消）: ');
    let typed = '';
    try {
      const buf = Buffer.alloc(256);
      const n = fs.readSync(0, buf, 0, buf.length, null);
      typed = buf.subarray(0, n).toString('utf8').replace(/[\r\n]+$/, '').trim();
    } catch (e) {
      typed = '';
    }
    if (typed !== version) {
      return fail('确认输入不匹配（收到 "' + typed + '"），已取消，未写入审批文件', '重新运行 confirm 并完整输入版本号');
    }
  } else {
    // 会话确认（--session）：批准人是在**会话里**明确表示同意的（例如"批准发布 v0.7.1"），
    // 而不是在本机键盘上键入版本号。这件事本机无法验证，所以不假装它是交互确认——
    // 而是把 channel 如实写进审批文件，并让每次 check 都显示出来。
    //
    // 这不是"旁路开关"：审批仍然必须存在、必须绑定产物哈希、必须由人给出同意。
    // 它只是让"同意从哪来"这件事可见。发起方（含 AI）唯一不能做的是
    // **在没有得到人明确同意时**使用它——那条约束不在这个文件里，在人这一侧。
    console.log('（渠道：会话确认 —— 不在本机交互输入；发起方须已获得人的明确同意）');
  }

  const payload = {
    kind: 'release',
    version: version,
    artifacts: p.artifacts,
    confirmedBy: by,
    confirmedAt: nowIso(),
    // 渠道如实记录：'interactive' = 本机键入版本号；'session' = 会话中明确同意。
    // 两者都有效，但必须分得清——把会话同意标成交互确认，就是伪造证据。
    channel: channel,
    note: argOf('note', ''),
  };
  fs.mkdirSync(APPROVAL_DIR, { recursive: true });
  const file = approvalFile(version);
  fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log('\u2713 已批准：' + file);
  console.log('  有效期 ' + manifest.approvalTtlMinutes() + ' 分钟（可在 disk-clean.config.json 调整）');
  return 0;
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
        hint: '重新批准：node scripts/approval.js confirm --version ' + o.version + ' --by "<名字>"' };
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

// 返回 { ok, reason, detail, hint } —— 所有分支都必须给出显式结论，
// 绝不允许"读不出来就放行"（参考项目曾因 catch 后未置失败位而假绿）。
function validateDoc(doc, o) {
  const now = o.now;                  // ms

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, reason: '审批文件结构非法', detail: '顶层应为对象' };
  }
  if (doc.kind !== 'release') {
    return { ok: false, reason: 'kind 不匹配', detail: 'kind=' + JSON.stringify(doc.kind) + '，应为 "release"' };
  }
  // 精确匹配，不接受 all / manual / 通配。参考项目的教训：它的交互式批准把
  // 版本写成 "manual"，导致这份审批永远不可能与真实版本匹配——门禁形同虚设。
  if (doc.version !== o.version) {
    return { ok: false, reason: '审批版本不匹配',
      detail: '审批 ' + JSON.stringify(doc.version) + ' != 本次 ' + JSON.stringify(o.version),
      hint: '审批绑定的是精确版本号，不支持通配/all/manual；请为本版本重新批准' };
  }
  if (!doc.confirmedBy || typeof doc.confirmedBy !== 'string' || !doc.confirmedBy.trim()) {
    return { ok: false, reason: '审批文件没有记录批准人', detail: 'confirmedBy 为空' };
  }
  const at = Date.parse(doc.confirmedAt);
  if (!isFinite(at)) {
    return { ok: false, reason: '批准时间非法', detail: 'confirmedAt=' + JSON.stringify(doc.confirmedAt) };
  }
  const ageMin = (now - at) / 60000;
  if (ageMin < -2) {
    return { ok: false, reason: '批准时间在未来', detail: 'confirmedAt=' + doc.confirmedAt };
  }
  if (ageMin > o.ttlMinutes) {
    return { ok: false, reason: '审批已过期',
      detail: Math.round(ageMin) + ' 分钟前批准，超过 ' + o.ttlMinutes + ' 分钟',
      hint: '重新批准：node scripts/approval.js confirm --version ' + o.version + ' --by "<名字>"' };
  }
  if (!doc.artifacts || typeof doc.artifacts !== 'object' || Array.isArray(doc.artifacts) ||
      Object.keys(doc.artifacts).length === 0) {
    return { ok: false, reason: '审批没有绑定任何产物', detail: 'artifacts 为空' };
  }

  // 逐件核对：批准的是"这些字节"，不是"这个版本号"
  const badBinding = checkArtifactBinding(doc.artifacts, o);
  if (badBinding) return badBinding;
  return { ok: true, ageMinutes: Math.round(ageMin), by: doc.confirmedBy,
    // 旧审批文件（本字段引入之前）按交互确认对待——那时只有那一条路径。
    // 只认 'session' 这一个特殊值，其它任何值都归一化为 interactive：
    // 乱填一个渠道名不该换来更"可信"的标记。
    channel: doc.channel === 'session' ? 'session' : 'interactive',
    artifacts: Object.keys(doc.artifacts).length };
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
      hint: '在看板重新审批，或改用命令行：node scripts/approval.js confirm --version ' + o.version + ' --by "<名字>"' };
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
      hint: '看板批准后由码头传入；命令行发布请用 approval.js confirm' };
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

// IO 包装：读文件、解析、注入真实哈希
function validate(version, ttlMinutes) {
  const file = approvalFile(version);
  if (!fs.existsSync(file)) {
    return { ok: false, reason: '没有审批文件',
      detail: file + ' 不存在',
      hint: '由人批准：node scripts/approval.js confirm --version ' + version + ' --by "<名字>"' };
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, reason: '审批文件不可读', detail: (e && e.message) || String(e) };
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    // 绝不 catch 后静默放行：解析失败就是失败
    return { ok: false, reason: '审批文件不是合法 JSON', detail: (e && e.message) || String(e),
      hint: '删掉它重新批准：' + file };
  }
  return validateDoc(doc, {
    version: version,
    ttlMinutes: ttlMinutes,
    primary: manifest.primaryAssets(version),
    hashOf: fp.sha256File,
    exists: fs.existsSync,
    now: Date.now(),
  });
}

function cmdCheck(version, ttlMinutes, wharfFile) {
  const r = wharfFile ? validateWharf(version, ttlMinutes, wharfFile) : validate(version, ttlMinutes);
  if (r.ok) {
    if (r.channel === 'wharf') {
      console.log('\u2713 发布审批有效：v' + version + ' by ' + r.by +
        '（' + r.ageMinutes + ' 分钟前，码头看板审批）');
      console.log('  批准渠道：码头看板（wharf）');
      console.log('  绑定强度：' + (r.artifactMode === 'bytes'
        ? '字节级（审批封存了 ' + r.artifacts + ' 件产物 sha256）'
        : 'commit 级（审批绑定 commit；产物字节由 fingerprint.js 断言）'));
    } else {
      console.log('\u2713 发布审批有效：v' + version + ' by ' + r.by +
        '（' + r.ageMinutes + ' 分钟前，' + r.artifacts + ' 件产物哈希一致）');
      // 渠道总是显示出来：让"这次是谁、以什么方式同意的"在每次发布时都看得见，
      // 而不是藏在审批文件里没人读。
      console.log('  批准渠道：' + (r.channel === 'session'
        ? '会话确认（非本机交互）'
        : '本机交互确认（键盘键入版本号）'));
    }
    return 0;
  }
  console.error('\u2717 发布被拦截：' + r.reason);
  if (r.detail) console.error('    ' + r.detail);
  if (r.hint) console.error('    \u2192 ' + r.hint);
  return 1;
}

// ---------------------------------------------------------------- list / revoke
function cmdList() {
  if (!fs.existsSync(APPROVAL_DIR)) {
    console.log('（还没有任何审批记录：' + APPROVAL_DIR + '）');
    return 0;
  }
  const files = fs.readdirSync(APPROVAL_DIR).filter((f) => /^release-.*\.json$/.test(f)).sort();
  if (!files.length) { console.log('（审批目录为空）'); return 0; }
  const ttl = manifest.approvalTtlMinutes();
  let live = 0;
  for (const f of files) {
    const version = f.replace(/^release-/, '').replace(/\.json$/, '');
    const r = validate(version, ttl);
    if (r.ok) live++;
    console.log('  ' + (r.ok ? '\u2713' : '\u2717') + ' v' + version.padEnd(10) +
      (r.ok ? '有效（' + r.ageMinutes + ' 分钟前 by ' + r.by + '）' : r.reason));
  }
  console.log('  共 ' + files.length + ' 份，有效 ' + live + ' 份，TTL ' + ttl + ' 分钟');
  return 0;
}

function cmdRevoke(version) {
  const file = approvalFile(version);
  if (!fs.existsSync(file)) return fail('没有可撤销的审批：' + file);
  fs.unlinkSync(file);
  console.log('\u2713 已撤销审批：' + file);
  return 0;
}

// ---------------------------------------------------------------- main
function main() {
  const argv = process.argv.slice(2);
  for (const bad of FORBIDDEN_FLAGS) {
    if (argv.indexOf(bad) >= 0) {
      return fail('参数 ' + bad + ' 不能用于审批：审批必须由人显式完成，任何 --yes 类开关都不代替它',
        '由人执行：node scripts/approval.js confirm --version <v> --by "<名字>"');
    }
  }
  const cmd = argv[0];
  const version = argOf('version', versionLib.VERSION);
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    return fail('版本号非法：' + version, '形如 0.7.1');
  }
  // 审批对象必须就是源码当前版本。否则会出现"批准了 0.7.2、却按 0.7.1 发出去"
  // 这类错配——版本号是单一事实源（lib/version.js），门禁不认第二份事实。
  if ((cmd === 'check' || cmd === 'confirm') && version !== versionLib.VERSION) {
    return fail('审批版本与源码版本不一致：' + version + ' vs lib/version.js ' + versionLib.VERSION,
      '先 bump 版本：node scripts/bump-version.js ' + versionLib.VERSION + ' ' + version + '，再批准');
  }
  const ttl = Number(argOf('ttl', manifest.approvalTtlMinutes())) || manifest.approvalTtlMinutes();
  const wharfApproval = argOf('wharf-approval', '');

  switch (cmd) {
    case 'request': return cmdRequest(version);
    case 'confirm': return cmdConfirm(version);
    case 'check': return cmdCheck(version, ttl, wharfApproval);
    case 'list': return cmdList();
    case 'revoke': return cmdRevoke(version);
    default:
      console.log([
        'disk-clean 发布审批门禁（S4）',
        '',
        '用法: node scripts/approval.js <command> [--version <x.y.z>]',
        '',
        '命令:',
        '  request   打印待批准内容（含每个产物的 sha256）与批准命令',
        '  confirm   写入审批文件。默认要求人键入版本号（交互确认）；',
        '            加 --session 表示"批准人已在会话中明确同意"（渠道如实记录，二者可分）',
        '  check    门禁：审批有效则退出 0，否则退出 1（publish-release.ps1 调用它）',
        '            --wharf-approval <path> 改用码头看板审批（绑定 version + commit）',
        '  list      列出全部审批记录与是否仍有效',
        '  revoke    删除某版本的审批记录',
        '',
        '审批绑定"版本号 + 每个产物的 sha256"，默认 30 分钟有效。',
        '没有 --yes / --force / --skip-approval：这些参数会被直接拒绝。',
        '能力边界见本文件头部注释与 docs/RELEASE-PLAYBOOK.md。',
      ].join('\n'));
      return cmd ? 1 : 0;
  }
}

module.exports = { validate, validateDoc, validateWharf, validateWharfDoc, commitMatches,
  buildPayload, approvalFile, APPROVAL_DIR };
if (require.main === module) process.exit(main());
