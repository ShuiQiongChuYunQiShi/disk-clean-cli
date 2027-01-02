// test/docs-consistency.js — 文档一致性守门（S7）
//
// 要解决的问题：文档漂移在本仓库已经反复发作，而且每一次都是**同一类**问题：
//   - README 展示的建议输出与实现不匹配（`[organize-folders] 目录整理建议` vs 实际 `[junk-temp] junk-temp`）
//   - README 说 11 个套件，实际已经 12 个（新增 cli-and-config 后没回头改）
//   - README 说"16 个受保护段"，却只列了 15 个（把 program files 两项压成了一项）
//   - README 的 `scripts\build.ps1` 根本不存在（真名 build-sea.ps1）
//   - MCP 工具描述承诺了三个从未被读取的配置项（retention.reports / junkRules / organizeRules）
//   - 一个测试文件写好了却忘了注册进 test/all.js —— 于是它在本地和 CI **都永远不跑**
//
// 共同点：**全都是"约定"而不是"脚本级拦截"**。参考项目（navigator）的教训是，
// 它家的 doc-sync 也只是一张映射表加人工自查，结果主链早已不受保护而没人知道。
// 本仓库有 12 套件测试基础设施，所以可以把这类约定升级成真正的门禁——这比参考项目更进一步。
//
// 断言的都是**机器可判定的事实**，不做文章风格检查：
//   A. 套件注册完整性（写了测试却没注册 = 永不运行）
//   B. README 里声明的套件数 == 实际套件数
//   C. MCP 工具数量与工具名单 == lib/mcp/tools.js 的真实注册结果
//   D. 受保护路径段数量与枚举 == lib/guard.js 的名单
//   E. README 命令表里的每个命令都真实存在
//   F. 文档里引用的 scripts/* 路径都真实存在
//   G. 死配置闸门：配置项要么接线、要么登记为未实现、且不得被当已有能力承诺
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }

const README = read('README.md');
const README_ZH = read('README.zh-CN.md');

// 只扫这些"面向人/面向 AI 的说明文档"；历史上漂移都发生在这几处
const DOC_FILES = [
  'README.md',
  'README.zh-CN.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'docs/README.md',
  'docs/RELEASE-PLAYBOOK.md',
  'docs/COMPETITIVE-ANALYSIS-2026-11-12.md',
  'docs/WHARF-APPROVAL.md',
  'skills/release-sop/SKILL.md',
  'skills/gui-development/SKILL.md',
];

// ---------------------------------------------------------------- A. 套件注册完整性
const testDir = path.join(ROOT, 'test');
// `_` 开头的是测试辅助模块（_isolate / _home-guard），不是套件，不参与注册清单。
// v0.23：递归枚举（旧实现只看 test/ 顶层，嵌套子目录里的 .js 会被静默漏掉）。
function listTestFiles(dir, rel) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? rel + '/' + ent.name : ent.name;
    if (ent.isDirectory()) {
      out.push.apply(out, listTestFiles(path.join(dir, ent.name), relPath));
    } else if (ent.isFile() && ent.name.endsWith('.js') && ent.name !== 'all.js' && ent.name.charAt(0) !== '_') {
      out.push(relPath);
    }
  }
  return out.sort();
}
{
  // 自检：递归枚举 + 排除 `_` 辅助模块（防止递归实现恒只读顶层）
  const osTmp = require('os');
  const tmpT = fs.mkdtempSync(path.join(osTmp.tmpdir(), 'dsk-docs-rec-'));
  try {
    fs.mkdirSync(path.join(tmpT, 'nested', 'deeper'), { recursive: true });
    fs.writeFileSync(path.join(tmpT, 'a.js'), '');
    fs.writeFileSync(path.join(tmpT, 'nested', 'b.js'), '');
    fs.writeFileSync(path.join(tmpT, 'nested', 'deeper', 'c.js'), '');
    fs.writeFileSync(path.join(tmpT, 'nested', '_helper.js'), '');
    const got = listTestFiles(tmpT, '');
    assert(JSON.stringify(got) === JSON.stringify(['a.js', 'nested/b.js', 'nested/deeper/c.js']),
      'listTestFiles 应递归枚举并排除 _ 辅助模块：' + JSON.stringify(got));
  } finally {
    try { fs.rmSync(tmpT, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}
const testFiles = listTestFiles(testDir, '');
// P1-14：清单来自 _suites.js 的**求值**结果（all.js 用的同一个数组），不再从源码文本
// 正则提取——数组内注释掉一个套件、或用拼接字符串，都不能让门禁误以为它已注册。
const registered = require('./_suites.js');
assert(Array.isArray(registered) && registered.length > 0, 'test/_suites.js 必须导出非空数组');
const dupSuites = registered.filter((x, i) => registered.indexOf(x) !== i);
assert(dupSuites.length === 0, 'test/_suites.js 存在重复条目：' + dupSuites.join(', '));

const unregistered = testFiles.filter((f) => registered.indexOf(f) < 0);
const missing = registered.filter((f) => testFiles.indexOf(f) < 0);
assert(unregistered.length === 0,
  '这些测试文件没有注册进 test/_suites.js（all.js 的求值清单），因此本地与 CI 都不会运行它们：' + unregistered.join(', '));
assert(missing.length === 0,
  'test/_suites.js 注册了不存在的测试文件：' + missing.join(', '));
assert(registered.length === testFiles.length,
  '套件数量不一致：磁盘 ' + testFiles.length + ' 个，注册 ' + registered.length + ' 个');

// ---------------------------------------------------------------- B. 套件数量声明
function numbersFor(text, re, label) {
  return Array.from(text.matchAll(re)).map((m) => ({ n: Number(m[1]), raw: m[0], label: label }));
}
const suiteClaims = []
  .concat(numbersFor(README, /(\d+)\s+suites/g, 'README.md'))
  .concat(numbersFor(README_ZH, /(\d+)\s*个套件/g, 'README.zh-CN.md'));
for (const c of suiteClaims) {
  assert(c.n === registered.length,
    c.label + ' 声称『' + c.raw + '』，实际套件数为 ' + registered.length +
    '。改法二选一：① 这是当前状态的陈述 → 把数字改成实际的 ' + registered.length +
    '；② 这是历史叙述（"当时有 N 个套件"）→ 用中文/英文数词写（"当时十五个套件"、"the fifteen suites"），' +
    '避免与当前值混淆。不要为此放宽本断言。');
}

// ---------------------------------------------------------------- C. MCP 工具数量与名单
const toolsLib = require('../lib/mcp/tools.js');
const toolNames = toolsLib.tools().map((t) => t.name);
assert(toolNames.length > 0, 'lib/mcp/tools.js 没有注册任何工具');
// 版本段（## What's new in vX / ## vX 更新内容）描述的是历史，不能参与"当前值"检查：
// v0.9.0 段的 15 是当时事实，不是现在的 17。版本段由下面的 C9 单独核对。
function withoutReleaseSections(text) {
  const out = [];
  let inSec = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) inSec = /^## (?:What's new in v|v\d+\.\d+\.\d+ 更新内容)/.test(line);
    if (!inSec) out.push(line);
  }
  return out.join('\n');
}
const README_CURRENT = withoutReleaseSections(README);
const README_ZH_CURRENT = withoutReleaseSections(README_ZH);
// 工具描述也要在 G 段做"未实现承诺"检查，这里先留着完整列表
const mcpToolDescs = toolsLib.tools();

// 英文数词也要拦：历史段曾写 "fourteen MCP tools"，只匹配数字的正则看不见它。
const NUM_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
};
function countClaims(text, re, label) {
  return Array.from(text.matchAll(re)).map(function (m) {
    const raw = m[1];
    const n = /^\d+$/.test(raw) ? Number(raw) : NUM_WORDS[String(raw).toLowerCase()];
    return n === undefined ? null : { n: n, raw: m[0], label: label };
  }).filter(Boolean);
}
const toolClaims = []
  .concat(countClaims(README_CURRENT, /(\d+)\s+MCP tools/g, 'README.md'))
  .concat(countClaims(README_CURRENT, /([A-Za-z]+)\s+MCP tools/g, 'README.md'))
  .concat(countClaims(README_CURRENT, /(\d+)\s+disk tools/g, 'README.md'))
  // 覆盖 "(stdio, 14 tools)"、"(14 tools, ...)" 这类不带 "MCP/disk" 的写法
  .concat(countClaims(README_CURRENT, /(\d+)\s+tools\b/g, 'README.md'))
  .concat(countClaims(README_ZH_CURRENT, /(\d+)\s*个 MCP 工具/g, 'README.zh-CN.md'))
  .concat(countClaims(README_ZH_CURRENT, /(\d+)\s*个磁盘工具/g, 'README.zh-CN.md'))
  .concat(countClaims(README_ZH_CURRENT, /(\d+)\s*个工具/g, 'README.zh-CN.md'));
for (const c of toolClaims) {
  assert(c.n === toolNames.length,
    c.label + ' 声称『' + c.raw + '』，实际注册 ' + toolNames.length + ' 个工具');
}

// ---------------------------------------------------------------- C2. 依赖声明
// 运行期依赖从 0 变 2（v0.9.0）后，README 仍长时间写着 zero dependencies。
const pkg = require('../package.json');
const runtimeDeps = Object.keys(pkg.dependencies || {});
for (const pair of [['README.md', README], ['README.zh-CN.md', README_ZH]]) {
  const label = pair[0], text = pair[1];
  if (runtimeDeps.length) {
    const zeroRe = /zero[- ](?:runtime )?dependenc(?:y|ies)|零(?:运行时)?依赖/gi;
    const zero = text.match(zeroRe);
    assert(!zero,
      label + ' 仍声称『' + (zero && zero[0]) + '』，但 package.json 有运行期依赖：' +
      runtimeDeps.join(', ') + '（改成“仅白名单内的纯 JS 依赖”并列出它们）');
  }
  for (const d of runtimeDeps) {
    assert(text.indexOf(d) >= 0, label + ' 没有声明运行期依赖 "' + d + '"（依赖变化必须同步文档）');
  }
}

// ---------------------------------------------------------------- C3. 现行文档的旧表述
// 这些文件描述的是当前状态（不是历史快照），所以旧名称/已删除的路径必须清零。
const FORBIDDEN_CLAIMS = [
  { re: /gui\/web\/app\.js/, files: ['skills/gui-development/SKILL.md', 'docs/RELEASE-PLAYBOOK.md'],
    why: 'gui/web/app.js 已在 4454ae4 拆分删除' },
  { re: /windowClear/, files: ['skills/gui-development/SKILL.md'], why: '项目名是 disk-clean' },
  { re: /requireAdministrator|UAC 提权/, files: ['docs/RELEASE-PLAYBOOK.md'],
    why: 'GUI 自 T11 起 manifest 是 asInvoker（按需提权），PLAYBOOK 仍写恒定提权' },
];
for (const rule of FORBIDDEN_CLAIMS) {
  for (const rel of rule.files) {
    assert(!rule.re.test(read(rel)), rel + ' 仍引用旧表述（' + rule.why + '）');
  }
}

// ---------------------------------------------------------------- C4. README 的发布状态与方向指针
// 教训 1：README 曾写「（npm 0.7.1）需要 v0.9.0 能力请用 Releases 的 exe」，但最新 Release
// 是 v0.8.1、v0.9.0 连 tag 都没有——读者照着点开只会拿到旧版。
// 教训 2：README 曾指向 ROADMAP「§18 后继章节」，而 ROADMAP 文首已声明它是历史文件、
// 后续方向看 DIRECTION-REVIEW，且 ROADMAP 最高只记录到 Phase 18（没有“后继章节”）。
const VERSION_NOW = require('../lib/version.js').VERSION;
const guideRel = 'docs/release-guide-v' + VERSION_NOW + '.md';
if (exists(guideRel)) {
  const guideHead = read(guideRel).split(/\r?\n/).slice(0, 25).join('\n');
  if (/待发布/.test(guideHead)) {
    const escVer = VERSION_NOW.replace(/\./g, '\\.');
    const releaseClaimRe = new RegExp(
      'to get\\s+v?' + escVer + '\\s+capabilities|' +
      '(?:需要|获取)\\s*v?' + escVer + '\\s*能力[^\\n]{0,80}Releases|' +
      'Releases[^\\n]{0,80}v?' + escVer + '\\s*能力', 'i');
    for (const pair of [['README.md', README], ['README.zh-CN.md', README_ZH]]) {
      const label = pair[0], text = pair[1];
      assert(/(?:尚未|未)发布|not[^.\n]{0,30}(?:tagged|released)/i.test(text),
        label + ' 未说明当前版本 v' + VERSION_NOW + ' 尚未发布；发布指南头部写着“待发布”，' +
        'README 不能暗示它已经可下载');
      assert(!releaseClaimRe.test(text),
        label + ' 声称可从 Releases 获取 v' + VERSION_NOW + ' 的能力，但发布指南仍标记“待发布”（' +
        guideRel + '）');
    }
  }
}
// ---------------------------------------------------------------- C5. 发布后状态
// 教训：v0.9.0 发布后 CHANGELOG / 发布说明 / 指南正文仍残留"尚未打 tag / 待发布"，
// 而 C4 只在"待发布"时生效，发布后整套状态门禁失守。这里补发布后分支。
if (exists(guideRel)) {
  const guideHead = read(guideRel).split(/\r?\n/).slice(0, 25).join('\n');
  if (/已发布/.test(guideHead) && !/待发布/.test(guideHead)) {
    const escVer = VERSION_NOW.replace(/\./g, '\\.');
    const notesRel = 'docs/RELEASE_NOTES-v' + VERSION_NOW + '.md';
    const stale = new RegExp('(?:v?' + escVer + '|本版|当前版本)\\s*尚未(?:打\\s*tag|发布)|v?' + escVer + '\\s*待发布');
    for (const rel of ['CHANGELOG.md', notesRel, guideRel].filter(exists)) {
      assert(!stale.test(read(rel)), rel + ' 在 v' + VERSION_NOW + ' 已发布后仍声称未发布/待发布');
    }
    assert(new RegExp('## \\[' + escVer + '\\]').test(read('CHANGELOG.md')),
      'CHANGELOG 缺少当前版本 [' + VERSION_NOW + '] 节');
    for (const rel of ['README.md', 'README.zh-CN.md', 'AGENTS.md', 'docs/README.md', 'skills/release-sop/SKILL.md']) {
      if (!exists(rel)) continue;
      assert(new RegExp('v?' + escVer).test(read(rel)), rel + ' 未提到当前已发布版本 v' + VERSION_NOW);
    }
  }
}
// ---------------------------------------------------------------- C5b. 发布状态单一机读源
// docs/RELEASE-STATUS.json 是发布状态的主源；指南头部/README/AGENTS 等文本必须与它一致，
// 不能出现"JSON 说已发布、指南还写待发布"或哈希/commit 各写一套。
{
  const releaseStatus = require('../lib/release-status.js');
  let st = null;
  try { st = releaseStatus.load(); }
  catch (e) { assert(false, '无法读取 docs/RELEASE-STATUS.json：' + (e && e.message ? e.message : String(e))); }
  const vr = releaseStatus.validate(st);
  assert(vr.ok, 'RELEASE-STATUS.json 校验失败：' + vr.problems.join('；'));
  if (exists(guideRel)) {
    const guideHead = read(guideRel).split(/\r?\n/).slice(0, 25).join('\n');
    const released = /已发布/.test(guideHead) && !/待发布/.test(guideHead);
    const pending = /待发布/.test(guideHead);
    const gh = st.channels.github;
    if (released) {
      assert(gh.status === 'released' && gh.version === VERSION_NOW,
        '指南已发布但 RELEASE-STATUS.json 不是 released/当前版本：' + JSON.stringify({ status: gh.status, version: gh.version }));
      assert(guideHead.indexOf(gh.tag) >= 0 && guideHead.indexOf(gh.commit) >= 0,
        '指南头部缺少 RELEASE-STATUS.json 的 tag/commit（' + gh.tag + ' / ' + gh.commit + '）');
      assert(guideHead.indexOf(gh.assets.installer.sha256) >= 0 && guideHead.indexOf(gh.assets.engine.sha256) >= 0,
        '指南头部安装器/引擎 sha256 与 RELEASE-STATUS.json 不一致');
    } else if (pending) {
      assert(gh.status === 'pending' && gh.version === VERSION_NOW,
        '指南仍标待发布，但 RELEASE-STATUS.json 未更新为 pending/当前版本：' + JSON.stringify({ status: gh.status, version: gh.version }));
    }
  }
}

// ---------------------------------------------------------------- C9. v<tag> 段落只能描述该 tag
// README 的「What's new in v<ver>」是已发布版本的历史段：主干新增的工具/能力不能写进去，
// 否则下载该 Release 的用户会得到错误的能力预期（2026-12-22 实际发生：17 工具写进了 v0.9.0 段）。
{
  let gh = null;
  try { gh = require('../lib/release-status.js').load().channels.github; } catch (e) { gh = null; }
  if (gh && gh.status === 'released') {
    const ver = gh.version;
    const r = spawnSync('git', ['show', gh.tag + ':lib/mcp/tools.js'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
    if (r.status !== 0) {
      assert(process.env.DSK_ALLOW_SHALLOW_GIT === '1',
        'C9 版本段核对无法运行（git show ' + gh.tag + ' 失败）——默认 fail-closed；仅本地调试可显式设置 DSK_ALLOW_SHALLOW_GIT=1');
    } else {
      const tagTools = new Set(Array.from(r.stdout.matchAll(/name:\s*'(disk_[a-z_]+)'/g)).map((m) => m[1]));
      const vEsc = ver.replace(/\./g, '\\.');
      const sections = [
        ['README.md', README, new RegExp("^## What's new in v" + vEsc + '\\s*$', 'm')],
        ['README.zh-CN.md', README_ZH, new RegExp('^## v' + vEsc + ' 更新内容\\s*$', 'm')],
      ];
      for (const pair of sections) {
        const label = pair[0], text = pair[1], heading = pair[2];
        const m = heading.exec(text);
        assert(m, 'C9 ' + label + ' 找不到 v' + ver + ' 的版本段标题');
        const next = text.indexOf('\n## ', m.index + m[0].length);
        const sec = text.slice(m.index, next < 0 ? text.length : next);
        const mentioned = Array.from(new Set(Array.from(sec.matchAll(/`(disk_[a-z_]+)`/g)).map((x) => x[1])));
        const extra = mentioned.filter((t) => !tagTools.has(t));
        assert(extra.length === 0,
          'C9 ' + label + ' 的 v' + ver + ' 段提到了该 tag 不存在的工具：' + extra.join(', ') +
          '（把主干新增能力写进已发布版本段会让下载者误解；请移到主干说明或等下次发布）');
        const countM = /(\d+)\s*(?:MCP tools|个 MCP 工具)/.exec(sec);
        if (countM) {
          assert(Number(countM[1]) === tagTools.size,
            'C9 ' + label + ' 的 v' + ver + ' 段声称 ' + countM[1] + ' 个工具，tag 实际 ' + tagTools.size + ' 个');
        }
      }
    }
  }
}

// ---------------------------------------------------------------- C7. GUI Tab / JS 计数
// 高级页与脚本数写在技能文档里，新增一个视图忘记同步就会让文档少一页。
{
  const html = read('gui/web/index.html');
  const views = Array.from(new Set(Array.from(html.matchAll(/data-view="([^"]+)"/g)).map((m) => m[1]))).filter((v) => v !== 'home');
  const scripts = Array.from(html.matchAll(/<script\s+src="([^"]+)"/g)).map((m) => m[1]);
  const guiSkill = read('skills/gui-development/SKILL.md');
  const jsM = /(\d+)\s*个 JS/.exec(guiSkill);
  if (jsM) {
    assert(Number(jsM[1]) === scripts.length,
      'C7 skills/gui-development 声称 ' + jsM[1] + ' 个 JS，index.html 实际加载 ' + scripts.length + ' 个');
  }
  const tabLine = guiSkill.split(/\r?\n/).find((l) => /view-\*\.js/.test(l)) || '';
  const missingViews = views.filter((v) => tabLine.indexOf(v) < 0);
  assert(missingViews.length === 0,
    'C7 skills/gui-development 的高级页列表漏了：' + missingViews.join(', '));
}

for (const pair of [['README.md', README], ['README.zh-CN.md', README_ZH]]) {
  const label = pair[0], text = pair[1];
  assert(text.indexOf('DIRECTION-REVIEW-2026-12-12.md') >= 0,
    label + ' 未指向 docs/DIRECTION-REVIEW-2026-12-12.md；ROADMAP.md 文首已声明它是历史文件，' +
    '后续方向不看它');
  assert(!/§18\s*(?:后继|successor)/.test(text),
    label + ' 仍指向 ROADMAP 的 §18 后继章节（该节不存在，ROADMAP 已归档为历史）');
}

// README 里列举的工具名必须与真实注册名一一对应（列错/漏列/多列都失败）
// 注意 `[a-z_]+` 而非 `[a-z]+`：工具名现在有多段下划线（disk_explain_usage / disk_safety_check），
// 旧正则会把它截成 disk_explain，于是"漏列"断言误报——门禁的正则本身也要跟着命名规则演进。
const listedTools = Array.from(README.matchAll(/`(disk_[a-z_]+)`/g)).map((m) => m[1]);
const listedUnique = Array.from(new Set(listedTools)).sort();
if (listedUnique.length) {
  const missingTools = toolNames.filter((n) => listedUnique.indexOf(n) < 0).sort();
  const extraTools = listedUnique.filter((n) => toolNames.indexOf(n) < 0);
  assert(missingTools.length === 0, 'README 的工具清单漏了：' + missingTools.join(', '));
  assert(extraTools.length === 0, 'README 列出了未注册的工具：' + extraTools.join(', '));
}

// ---------------------------------------------------------------- D. 受保护路径段
const guard = require('../lib/guard.js');
const segs = guard.PROTECTED_SEGMENTS;
assert(Array.isArray(segs) && segs.length > 0, 'lib/guard.js 没有 PROTECTED_SEGMENTS');

const segClaims = []
  .concat(numbersFor(README, /(\d+)\s+protected segments/g, 'README.md'))
  .concat(numbersFor(README_ZH, /(\d+)\s*个受保护段/g, 'README.zh-CN.md'));
for (const c of segClaims) {
  assert(c.n === segs.length,
    c.label + ' 声称『' + c.raw + '』，lib/guard.js 实际有 ' + segs.length + ' 段');
}
// 每一段都必须在 README 里被逐条列出。只写数量不写内容，读者无法核对；
// 这条曾经真的漏过：声称 16 段却只列了 15 项（program files 两项被压成一项）。
const undocumented = segs.filter((s) => README.indexOf('`' + s + '`') < 0);
assert(undocumented.length === 0,
  'README.md 的受保护路径清单没有逐条列出：' + undocumented.join(', ') +
  '（不要用 `\\program files*\\` 这类压缩写法，数量与枚举必须能对上）');

// ---------------------------------------------------------------- E. README 命令表
const cliSrc = read('bin/disk-clean.js');
const switchBlock = /switch \(cmd\) \{([\s\S]*?)\n    \}/.exec(cliSrc);
assert(switchBlock, 'bin/disk-clean.js 里找不到命令 switch');
const cases = Array.from(switchBlock[1].matchAll(/case '([^']+)'/g)).map((m) => m[1]);
assert(cases.length > 0, '命令 switch 里没有解析出任何 case');

const cmdRows = Array.from(README.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)).map((m) => m[1]);
const documentedCmds = [];
for (const cell of cmdRows) {
  const first = cell.trim().split(/\s+/)[0];
  if (!first || first.charAt(0) === '-') continue;   // `--restore-point` / `--lang` 是选项不是命令
  if (documentedCmds.indexOf(first) < 0) documentedCmds.push(first);
}
assert(documentedCmds.length >= 10, 'README 命令表解析出的命令太少（' + documentedCmds.length + ' 个），解析可能有误');
const unknownCmds = documentedCmds.filter((c) => cases.indexOf(c) < 0);
assert(unknownCmds.length === 0,
  'README 命令表里这些命令在 bin/disk-clean.js 中不存在：' + unknownCmds.join(', '));

// ---------------------------------------------------------------- E2. 中英文 README 命令表对齐
// 教训（2027-01-02 综合复盘）：英文命令表有 `drives`，中文命令表漏了同一行。
const zhCmdRows = Array.from(README_ZH.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)).map((m) => m[1]);
const zhDocumentedCmds = [];
for (const cell of zhCmdRows) {
  const first = cell.trim().split(/\s+/)[0];
  if (!first || first.charAt(0) === '-') continue;   // `--restore-point` / `--lang` 是选项不是命令
  if (zhDocumentedCmds.indexOf(first) < 0) zhDocumentedCmds.push(first);
}
{
  const missingZh = documentedCmds.filter((c) => zhDocumentedCmds.indexOf(c) < 0);
  const missingEn = zhDocumentedCmds.filter((c) => documentedCmds.indexOf(c) < 0);
  assert(missingZh.length === 0, 'README.zh-CN.md 命令表缺少（英文 README 有）：' + missingZh.join(', '));
  assert(missingEn.length === 0, 'README.md 命令表缺少（中文 README 有）：' + missingEn.join(', '));
}

// ---------------------------------------------------------------- E3. 版本段唯一性与已发布事实
// 教训（2027-01-02 综合复盘）：README 曾有两个 v0.12.0 段，第一段仍写「尚未发布 / not released yet」。
{
  let gh = null;
  try { gh = require('../lib/release-status.js').load().channels.github; } catch (e) { gh = null; }
  if (gh && gh.status === 'released' && gh.version) {
    const vEsc = String(gh.version).replace(/\./g, '\\.');
    for (const pair of [
      ['README.md', README, new RegExp("^## What's new in v" + vEsc + '\\s*$', 'gm')],
      ['README.zh-CN.md', README_ZH, new RegExp('^## v' + vEsc + ' 更新内容\\s*$', 'gm')],
    ]) {
      const label = pair[0], text = pair[1], heading = pair[2];
      const count = (text.match(heading) || []).length;
      assert(count === 1, label + ' 应恰好有 1 个 v' + gh.version + ' 版本段，实际 ' + count +
        ' 个（重复段会让读者看到互相矛盾的状态）');
      assert(!/not released yet|尚未发布|尚未打\s*tag/i.test(text),
        label + ' 在 v' + gh.version + ' 已发布后仍出现「尚未发布 / not released yet」');
    }
  }
}

// ---------------------------------------------------------------- E4. 竞品表无一手依据的断言
// 教训（2027-01-02 综合复盘）：README 竞品表曾把 WizTree 的 quota/SMART 标为 ✅，仓库内无一手依据。
{
  for (const pair of [['README.md', README], ['README.zh-CN.md', README_ZH]]) {
    const label = pair[0], text = pair[1];
    const lines = text.split(/\r?\n/);
    const head = lines.findIndex((l) => /^\|\s*(?:Feature|功能)\s*\|[^\n]*WizTree/.test(l));
    assert(head >= 0, label + ' 找不到含 WizTree 的竞品对比表');
    for (let i = head + 2; i < lines.length && /^\|/.test(lines[i]); i++) {
      const cells = lines[i].split('|').map((s) => s.trim());
      if (!/quota|配额|SMART/i.test(cells[1] || '')) continue;
      assert(cells[3] !== '✅', label + ' 竞品表把 WizTree 的「' + cells[1] +
        '」标为 ✅，但仓库内无一手依据（改为 — 并加注）');
    }
  }
}

// ---------------------------------------------------------------- F. 文档引用的脚本路径
const scriptRefs = new Set();
for (const doc of DOC_FILES) {
  if (!exists(doc)) continue;
  const text = read(doc);
  for (const m of text.matchAll(/scripts[\\/][A-Za-z0-9._-]+\.(?:ps1|js)/g)) {
    scriptRefs.add(m[0].replace(/\\/g, '/'));
  }
}
for (const ref of Array.from(scriptRefs).sort()) {
  assert(exists(ref), '文档引用了不存在的脚本 ' + ref +
    '（改脚本名后必须同步文档；这条曾经真的漂移过：README 写的是 scripts/build.ps1）');
}

// ---------------------------------------------------------------- G. 死配置闸门
// 配置项只有两种合法状态：**接线**（能被 lib/bin 读到）或**登记为未实现**。
// 第三种状态——"存在但没人发现"——正是 v0.7.0 的 `blacklist` 事件，
// 而当时逐项修的做法导致 retention.reports / junkRules / organizeRules 三项漏网，
// 还在同一版的 MCP 工具描述里又承诺了一遍。所以这里按**类别**守，不按个例守。
const cfgLib = require('../lib/config.js');
const DEFAULTS = cfgLib.DEFAULT_CONFIG;
const UNIMPLEMENTED = cfgLib.UNIMPLEMENTED || [];

function leafPaths(obj, prefix) {
  const out = [];
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    const p = prefix ? prefix + '.' + k : k;
    // 空对象也是叶子：`organizeRules: {}` 是一个配置项本身，不是"中间节点"。
    // 第一版把它当中间节点递归下去，得到空结果，于是它**从未进入检查集合**——
    // 一个漏掉整棵子树的漏洞，表现却是"登记过期"这种看起来无关的报错。
    const isBranch = v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;
    if (isBranch) out.push.apply(out, leafPaths(v, p));
    else out.push(p);
  }
  return out;
}

// 实现侧源码：lib 与 bin 的全部 .js（排除 config.js 自身，否则自己声明自己算"活着"）
//
// 关键一步：先剥掉注释与字符串字面量，再做匹配。
// 这一步不是洁癖，是必须的——第一版实现直接在原文上搜键名，
// 结果**把说明文字里的键名当成了"代码在读取"**：`lib/mcp/tools.js` 的工具描述里
// 写着"还存在 retention.reports / junkRules / organizeRules 但尚未读取"，
// 于是这三个未实现的键被判定为"已经接线"，门禁反而报告"登记过期"。
// 说到底：文档里提到一个键 ≠ 代码里读了这个键。要区分就必须只看代码。
//
// 第二版又踩了一个坑：正则字面量。`lib/engine-core.js` 里有 `/["']/` 这类正则，
// 里面带引号，简单的字符串扫描会把引号当成字符串起点，**一路吞掉几百行代码**，
// 于是所有配置键都被判成"死"。所以下面必须识别正则字面量，并配一个自检。
function regexAllowedAt(out) {
  let j = out.length - 1;
  while (j >= 0 && /\s/.test(out[j])) j--;
  if (j < 0) return true;
  if ('(,=:[!&|?{};+-*%<>~^'.indexOf(out[j]) >= 0) return true;
  const m = /([A-Za-z_$][\w$]*)$/.exec(out.slice(0, j + 1));
  return !!(m && /^(return|typeof|case|in|of|instanceof|new|delete|void|do|else|yield|await)$/.test(m[1]));
}

function stripNonCode(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; out += ' '; continue; }
    if (c === '/' && c2 === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; out += ' '; continue; }
    if (c === '/' && regexAllowedAt(out)) {
      i++;
      let inClass = false;
      while (i < n) {
        const d = src[i];
        if (d === '\\') { i += 2; continue; }
        if (d === '\n') break;
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) { i++; break; }
        i++;
      }
      out += ' ';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      out += '""';
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// 剥离器自检。它一旦坏掉（比如又被正则里的引号带跑），表现是"所有配置键都变成死的"，
// 看起来门禁在工作，其实只是在报垃圾。所以先证明它按预期工作，再拿它下结论。
{
  const sample = stripNonCode([
    "const re = /['\"]/g;                        // 正则里有引号",
    "const a = cfg.exclude;                      // 属性访问必须留下",
    "// cfg.junkRules 只出现在注释里",
    "const b = 'cfg.thresholds';                 // 字符串必须被剥掉",
  ].join('\n'));
  assert(/\.exclude\b/.test(sample), '剥离器自检失败：属性访问被误删，后续所有键都会被误判为死');
  assert(!/junkRules/.test(sample), '剥离器自检失败：注释没有被去掉');
  assert(!/thresholds/.test(sample), '剥离器自检失败：字符串字面量没有被去掉');
  assert(/const a = cfg\.exclude/.test(sample), '剥离器自检失败：正则字面量吃掉了后面的代码（engine-core.js 的真实故障）');
}

function implSources() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const q = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(q); }
      else if (e.name.endsWith('.js') && path.basename(q) !== 'config.js') {
        out.push(stripNonCode(fs.readFileSync(q, 'utf8')));
      }
    }
  };
  walk(path.join(ROOT, 'lib'));
  walk(path.join(ROOT, 'bin'));
  return out;
}
const implText = implSources().join('\n');
assert(/\.looseMinBytes\b/.test(implText),
  '剥离后连 engine-core.js 的 thresholds 读取点都找不到，说明剥离器吃掉了代码（见上面的自检）');

const declaredPaths = UNIMPLEMENTED.map((u) => u.path);
const leaves = leafPaths(DEFAULTS, '');
const dead = [];
for (const leaf of leaves) {
  const parts = leaf.split('.');
  const key = parts[parts.length - 1];
  const parent = parts.length > 1 ? parts[parts.length - 2] : null;
  // 在**剥离了注释与字符串**的代码里搜读取点。三种真实读取形式都算：
  //   cfg.thresholds.looseMinBytes        （属性访问：优先按完整父链匹配）
  //   const { looseMinBytes } = cfg.x    （解构）
  //   某个别名对象上的 .looseMinBytes    （属性访问的短形式）
  // 旧实现用裸词 \bkey\b：任何同名标识符（例如别的模块里的 `reports` 变量）
  // 都会让未接线的配置项被误判为"已接线"。现在至少要求它是属性名或解构键。
  const chainRe = parent ? new RegExp('\\b' + parent + '\\s*\\.\\s*' + key + '\\b') : null;
  const propRe = new RegExp('\\.' + key + '\\b');
  const destructureRe = new RegExp('\\{[^}]*\\b' + key + '\\b[^}]*\\}\\s*=');
  const wired = (chainRe && chainRe.test(implText)) || propRe.test(implText) || destructureRe.test(implText);
  if (!wired) dead.push(leaf);
}

const undeclared = dead.filter((d) => declaredPaths.indexOf(d) < 0);
assert(undeclared.length === 0,
  '这些配置项在 DEFAULT_CONFIG 里声明了，但 lib/bin 里没有任何读取点，也没有登记进 lib/config.js 的 UNIMPLEMENTED：' +
  undeclared.join(', ') + '（要么接线，要么删掉，要么显式登记为未实现）');

const stale = declaredPaths.filter((p) => dead.indexOf(p) < 0);
assert(stale.length === 0,
  '这些配置项登记为"未实现"，但代码里其实已经在读了，登记已过期：' + stale.join(', ') +
  '（过期的登记会让门禁变成永久借口）');

for (const u of UNIMPLEMENTED) {
  assert(leaves.indexOf(u.path) >= 0,
    'UNIMPLEMENTED 登记的 ' + u.path + ' 在 DEFAULT_CONFIG 里并不存在');
  assert(u.reason && u.reason.trim().length > 0, 'UNIMPLEMENTED 的 ' + u.path + ' 必须写明原因');
}

// 按「要么实现、要么从描述里删掉」处理掉的配置字段，不得在**面向用户的文档**里卷土重来。
// blacklist 在 v0.7.0 删除，junkRules / organizeRules 在 v0.7.1 删除（T4）——
// 它们都曾被当成已有能力承诺过，所以这里不看是否带否定词，一律禁止出现。
// （config.js 的注释允许提及，那是"为什么删"的留档，由 cli-and-config 的断言守着。）
const REMOVED_CONFIG_KEYS = ['blacklist', 'junkRules', 'organizeRules'];
for (const key of REMOVED_CONFIG_KEYS) {
  for (const pair of [['README.md', README], ['README.zh-CN.md', README_ZH]]) {
    assert(pair[1].indexOf(key) < 0,
      pair[0] + ' 提到了已删除的配置字段 "' + key + '"——被删掉的能力不该再出现在文档里。' +
      'README 说明的是"工具能做什么"，因此不列出已删除的能力；变更记录请写进 CHANGELOG.md 或 docs/RELEASE_NOTES-v<ver>.md。');
  }
  for (const t of mcpToolDescs) {
    assert(String(t.description || '').indexOf(key) < 0,
      'MCP 工具 ' + t.name + ' 的描述提到了已删除的配置字段 "' + key + '"');
  }
}

// 登记为未实现的配置项，不得被当成已有能力对外承诺。
//
// 判据按"披露位置"分化，因为两类文本的读者与误报风险不同：
//   - MCP 工具描述：**AI 直接读它做决策**，所以用短键名检查，且必须在同一段描述里
//     显式说明未实现。这里是防线重点——v0.7.0 的假承诺就写在这里。
//   - README：用**完整路径**（如 `retention.reports`）检查。因为短键名可能是常见英文词
//     （`reports` 在 README 里就当动词用过："a 0-item clean no longer reports success"），
//     按短名检查会把正常英文句子判成违规。
const DENIAL = /未实现|尚未|不支持|不会有任何效果|UNIMPLEMENTED/;

function assertNotPromisedByPath(where, text) {
  const lines = text.split(/\r?\n/);
  for (const u of UNIMPLEMENTED) {
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].indexOf(u.path) < 0) continue;
      assert(DENIAL.test(lines[i]),
        where + ' 第 ' + (i + 1) + ' 行提到了未接线的配置项 "' + u.path + '"，却没有说明它未实现：' +
        lines[i].trim().slice(0, 120) + '（这正是 v0.7.0 把死配置当已实现承诺的复现路径）');
    }
  }
}
assertNotPromisedByPath('README.md', README);
assertNotPromisedByPath('README.zh-CN.md', README_ZH);

// MCP 工具描述逐条检查（AI 的决策输入，防线重点）
for (const t of mcpToolDescs) {
  const desc = String(t.description || '');
  for (const u of UNIMPLEMENTED) {
    const key = u.path.split('.').pop();
    if (desc.indexOf(key) < 0) continue;
    assert(DENIAL.test(desc),
      'MCP 工具 ' + t.name + ' 的描述提到了未接线的配置项 "' + key + '" 却没有说明它未实现。' +
      'AI 会把它读成已有能力（v0.7.0 正是这样承诺了三个死配置）。描述片段：' + desc.slice(0, 160));
  }
}

// ---------------------------------------------------------------- H. 活跃文档的真死链
// 棱镜 finding b3cea688485b 报「611 个路径引用里 118 个指向不存在的文件」。实测复查后
// 结论不同：那 118 里绝大多数是两类**误报**，不是缺陷：
//   1) 正文叙述里提到的裸文件名（`guard.js`、`checksums.txt`、`report.json`）——
//      它们在说"某个模块/产物叫什么"，不是可点击路径。README 的全部 13 处都是这类。
//   2) 已明确标注为"历史计划归档"的文档（docs/OPTIMIZATION-PLAN.md 开篇就写明
//      plugin/、plugins/dsk-helper.js 等已随 v0.5.0 删除）。历史快照引用当时的路径是
//      正确的，要求它随代码一起改反而是错的。
//
// 所以本项只查**活跃文档里的多段路径引用**（含 '/' 的代码式路径），并显式跳过
// 归档文档。裸文件名一律不算 —— 不这样做的话，docs 门禁会变成"发文越多、红灯越多"，
// 最终没人看它，等于没有门禁。
const ARCHIVED_DOCS = [
  'docs/OPTIMIZATION-PLAN.md',   // 文件内已标注「历史计划归档，不是当前待办」
  'CHANGELOG.md',                // 逐版本历史记录，引用当时存在的文件是正确写法
];
const REF_RE = /`([A-Za-z0-9_.\-]+(?:\/[A-Za-z0-9_.\-]+)+\.[A-Za-z0-9]+)`/g;
// 明确的示例占位符：文档在讲"npm 会怎么规范化路径"时用 `./x.js` 作演示，
// 它不是仓库里的文件，也不该被要求存在。
const PLACEHOLDER_REFS = /^(?:\.\/)?x\.[a-z]+$/;
// 构建产物与本地工作目录：不入库，CI 的干净 checkout 里必然不存在。
// 文档引用它们是正常写法（"发布页在 dist/checksums.txt"），要求它们存在会让
// 同一份文档在开发机和 CI 得到相反结论。coverage/ 自 2026-12-10 起也不再入库
// （由 `npm run coverage` 生成），所以和 dist/ 一样豁免。
const BUILD_OUTPUT_REFS = /^(?:dist|coverage|gui\/(?:stage|dist|publish|shell\/(?:bin|obj)))\//;
const deadRefs = [];
for (const rel of DOC_FILES) {
  if (ARCHIVED_DOCS.indexOf(rel) >= 0) continue;
  const src = read(rel);
  let m;
  while ((m = REF_RE.exec(src)) !== null) {
    const ref = m[1];
    if (PLACEHOLDER_REFS.test(ref)) continue;
    if (BUILD_OUTPUT_REFS.test(ref)) continue;
    if (exists(ref)) continue;
    if (exists('docs/' + ref)) continue;
    if (exists(path.posix.join(path.posix.dirname(rel), ref))) continue;
    deadRefs.push(rel + ':' + src.slice(0, m.index).split('\n').length + ' ' + ref);
  }
}
assert(deadRefs.length === 0,
  '活跃文档里有 ' + deadRefs.length + ' 处路径引用指向不存在的文件（归档文档已排除）：\n  ' +
  deadRefs.join('\n  ') +
  '\n修法二选一：① 文件确实存在 → 修正路径；② 文件已删除 → 把反引号去掉或标注（已删除）。' +
  '若整篇已是历史快照，请在该文档开头显式标注「历史归档」并加进本测试的 ARCHIVED_DOCS。');

// ---------------------------------------------------------------- I. 发布文档门禁（候选，来自复盘 §7）
const releaseDocs = require('../scripts/release-docs.js');
// I1/I2. 纯函数单测：CHANGELOG 覆盖与 release-guide 新鲜度的判定规则
{
  const cl = '## [Unreleased]\n- fixed (abc1234)\n## [0.9.0] - 2026-12-12\n- feat y (def5678)\n';
  const c1 = releaseDocs.findMissingChangelogCommits({
    changelogText: cl, version: '0.9.0', tagged: false,
    commits: [{ hash: 'abc1234', subject: 'fix: a', body: '' }, { hash: 'def5678', subject: 'feat: b', body: '' }],
  });
  assert(c1.ok && c1.checked === 2, 'I1 未发布版本应允许 [Unreleased] 或 [0.9.0] 节里的 hash');
  const c2 = releaseDocs.findMissingChangelogCommits({
    changelogText: cl, version: '0.9.0', tagged: true,
    commits: [{ hash: 'def5678', subject: 'feat: b', body: '' }],
  });
  assert(!c2.ok && c2.missing.length === 1 && c2.missing[0].hash === 'def5678',
    'I1 已发布版本只认 [Unreleased]');
  const c3 = releaseDocs.findMissingChangelogCommits({
    changelogText: '## [Unreleased]\n', version: '0.9.0', tagged: false,
    commits: [
      { hash: '1111111', subject: 'fix: a', body: '' },
      { hash: '2222222', subject: 'docs: x', body: '' },
      { hash: '3333333', subject: 'feat: b', body: 'Changelog: none\n' },
      { hash: '4444444', subject: 'fix(scope): c', body: 'why\nChangelog: none' },
    ],
  });
  assert(!c3.ok && c3.missing.length === 1 && c3.missing[0].hash === '1111111' && c3.checked === 1,
    'I1 docs 提交应忽略、Changelog:none 应豁免，实际 ' + JSON.stringify(c3));

  const gtxt = '# 发版指南 v0.9.0\n- 区间：`v0.8.1..HEAD`（previous tag），共 35 个提交\n- 生成基线：`127cdd7`\n';
  const g = releaseDocs.parseGuide(gtxt);
  assert(g && g.from === 'v0.8.1' && g.count === 35 && g.baseline === '127cdd7', 'I2 parseGuide 解析失败');
  const fresh = releaseDocs.guideFreshness({
    guideText: gtxt, shallow: false, countRange: () => 35,
    commitsAfterBaseline: () => [{ hash: 'a', subject: 'docs', guideOnly: true }],
  });
  assert(fresh.ok && !fresh.warn, 'I2 仅指南自身提交应视为新鲜');
  const stale = releaseDocs.guideFreshness({
    guideText: gtxt, shallow: false, countRange: () => 35,
    commitsAfterBaseline: () => [{ hash: 'a', subject: 'feat: x', guideOnly: false }],
  });
  assert(!stale.ok && stale.warn, 'I2 基线后存在非指南提交应告警');
  const tampered = releaseDocs.guideFreshness({
    guideText: gtxt, shallow: false, countRange: () => 34, commitsAfterBaseline: () => [],
  });
  assert(!tampered.ok && tampered.warn, 'I2 指南计数与实际不符应告警');
  const shallowStrict = releaseDocs.guideFreshness({ guideText: gtxt, shallow: true, strict: true });
  assert(!shallowStrict.ok && shallowStrict.error === 'SHALLOW' && !shallowStrict.skipped,
    'I2 严格模式浅克隆必须 fail-closed（不能静默跳过），实际 ' + JSON.stringify(shallowStrict));
  const shallowRes = releaseDocs.guideFreshness({ guideText: gtxt, shallow: true, strict: false });
  assert(shallowRes.skipped, 'I2 显式 strict:false 才允许浅克隆 skip');
  const gitFail = releaseDocs.guideFreshness({ guideText: gtxt, gitError: 'boom', strict: true });
  assert(!gitFail.ok && gitFail.error === 'GIT_FAILED', 'I2 git 探测失败必须失败（GIT_FAILED）');
  const countFail = releaseDocs.guideFreshness({ guideText: gtxt, countRange: () => null, commitsAfterBaseline: () => [], strict: true });
  assert(!countFail.ok && countFail.error === 'GIT_COUNT_FAILED', 'I2 无法统计区间提交数必须失败（GIT_COUNT_FAILED）');
  const logFail = releaseDocs.guideFreshness({ guideText: gtxt, countRange: () => 35, commitsAfterBaseline: () => null, strict: true });
  assert(!logFail.ok && logFail.error === 'GIT_LOG_FAILED', 'I2 无法读取基线后提交必须失败（GIT_LOG_FAILED）');

  // RELEASE-STATUS.json 纯函数校验：篡改版本/哈希必须被发现
  const rsLib = require('../lib/release-status.js');
  const stBase = rsLib.load();
  assert(rsLib.validate(stBase).ok, 'RELEASE-STATUS.json 当前文件应合法');
  const stBadVer = JSON.parse(JSON.stringify(stBase)); stBadVer.currentVersion = '9.9.9';
  assert(!rsLib.validate(stBadVer).ok, 'RELEASE-STATUS currentVersion 不匹配 VERSION 必须被拒绝');
  // 资产 SHA 校验只对 released 状态生效：构造一份 released 形状再篡改，
  // 这样发布准备期（pending）也能验证该校验存在。
  const stBadSha = JSON.parse(JSON.stringify(stBase));
  stBadSha.channels.github = Object.assign({}, stBadSha.channels.github, {
    status: 'released', version: stBadSha.currentVersion, tag: 'v' + stBadSha.currentVersion,
    commit: 'a'.repeat(40), releasedAt: '2026-12-23',
    url: 'https://github.com/x/y/releases/tag/v' + stBadSha.currentVersion,
    assets: {
      engine: { name: 'engine.exe', sha256: 'b'.repeat(64) },
      installer: { name: 'setup-' + stBadSha.currentVersion + '.exe', sha256: 'c'.repeat(64) },
    },
  });
  assert(rsLib.validate(stBadSha).ok, '构造的 released 样本本身应合法（否则下面的篡改断言无意义）');
  stBadSha.channels.github.assets.installer.sha256 = 'zz';
  assert(!rsLib.validate(stBadSha).ok, 'RELEASE-STATUS 资产 SHA 非 64 位 hex 必须被拒绝');
  const stBadRelease = JSON.parse(JSON.stringify(stBase)); stBadRelease.channels.github.status = 'released'; delete stBadRelease.channels.github.commit;
  assert(!rsLib.validate(stBadRelease).ok, 'RELEASE-STATUS released 缺 commit 必须被拒绝');
  // guidePending 跟随当前状态，不硬编码：pending 时为 true，released 时为 false。
  assert(rsLib.guidePending() === (stBase.channels.github.status !== 'released'),
    'guidePending 应与 RELEASE-STATUS 当前状态一致');
  assert(rsLib.guidePending('0.0.1') === null, '非当前版本 guidePending 应返回 null');
}

// I3. 真实仓库的 CHANGELOG 覆盖门禁（需要 git 全历史；默认 fail-closed，
// 只有显式 DSK_ALLOW_SHALLOW_GIT=1 才允许本地降级为 SKIP）
{
  const git = function (args) { return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 30000 }); };
  const allowShallow = process.env.DSK_ALLOW_SHALLOW_GIT === '1';
  const sh = git(['rev-parse', '--is-shallow-repository']);
  if (sh.status !== 0 || sh.stdout.trim() === 'true') {
    const why = sh.status !== 0 ? 'git 不可用' : '浅克隆';
    assert(allowShallow, 'CHANGELOG 覆盖门禁无法运行（' + why + '）——默认 fail-closed；CI 需要 checkout fetch-depth: 0；仅本地调试可显式设置 DSK_ALLOW_SHALLOW_GIT=1');
    console.log('SKIP CHANGELOG 覆盖门禁（显式 DSK_ALLOW_SHALLOW_GIT=1：' + why + '）');
  } else {
    const tagP = git(['tag', '-l', 'v' + VERSION_NOW]);
    const tagged = tagP.status === 0 && tagP.stdout.trim() === 'v' + VERSION_NOW;
    let base = 'v' + VERSION_NOW;
    if (!tagged) {
      const intro = git(['log', '--format=%h', '--reverse', '-S', '## [' + VERSION_NOW + ']', '--', 'CHANGELOG.md']);
      if (intro.status !== 0) assert(false, 'CHANGELOG 覆盖门禁：git log 失败（' + (intro.stderr || '').slice(0, 120) + '）');
      const line = (intro.stdout || '').trim().split(/\r?\n/).filter(Boolean)[0];
      if (line) base = line;
    }
    const logP = git(['log', '--format=%h%x09%s%x1e%b%x1d', base + '..HEAD']);
    assert(logP.status === 0, 'CHANGELOG 覆盖门禁：git log ' + base + '..HEAD 失败（' + (logP.stderr || '').slice(0, 120) + '）');
    const commits = [];
    for (const chunk of (logP.stdout || '').split('\x1d')) {
      const t = chunk.replace(/^\r?\n/, '');
      if (!t.trim()) continue;
      const parts = t.split('\x1e');
      const first = parts[0] || '';
      const tab = first.indexOf('\t');
      commits.push({
        hash: tab >= 0 ? first.slice(0, tab) : first.trim(),
        subject: tab >= 0 ? first.slice(tab + 1).trim() : '',
        body: parts[1] || '',
      });
    }
    const res = releaseDocs.findMissingChangelogCommits({
      changelogText: read('CHANGELOG.md'), commits: commits, version: VERSION_NOW, tagged: tagged,
    });
    assert(res.ok,
      'CHANGELOG 未覆盖 ' + res.missing.length + ' 个 feat/fix 提交（范围基线 ' + base + '）：\n  ' +
      res.missing.map(function (c) { return c.hash + ' ' + c.subject; }).join('\n  ') +
      '\n把短 hash 写入 ' + (tagged ? '[Unreleased]' : '[Unreleased] 或 [' + VERSION_NOW + ']') +
      '（或在该提交正文写 Changelog: none 豁免）。');
  }
}

// ---------------------------------------------------------------- J. docs 索引登记完整性
// 新增文档不登记进 docs/README.md，读者与下一个会话就找不到它（门禁覆盖不到"没被引用"）。
// 版本快照（RELEASE_NOTES/release-guide）也必须列出，避免"知道有版本但找不到说明"。
{
  const docsDir = path.join(ROOT, 'docs');
  const idx = read('docs/README.md');
  const files = fs.readdirSync(docsDir).filter(function (f) { return f.endsWith('.md') && f !== 'README.md'; });
  for (const f of files) {
    assert(idx.indexOf(f) >= 0, 'docs/' + f + ' 未登记进 docs/README.md（文档地图必须覆盖全部现行/历史/版本快照文档）');
  }
}

// ---------------------------------------------------------------- J2. AGENTS 文档地图与 docs/README 一致（v0.17）
// docs/README 的「快照」「历史 / 归档」表是文档分类的单源；AGENTS.md 的文档地图必须列出
// 其中的全部 .md（示例文档 demo-*.md 除外），否则新会话按 AGENTS 找不到最新复盘/案例。
{
  const idx = read('docs/README.md');
  const agents = read('AGENTS.md');
  const section = function (title) {
    const m = new RegExp('## ' + title + '[\\s\\S]*?(?=\\n## |$)').exec(idx);
    return m ? m[0] : '';
  };
  const tables = section('快照') + '\n' + section('历史 / 归档');
  const names = [];
  const re = /\]\(([A-Za-z0-9._-]+\.md)\)/g;
  let mm;
  while ((mm = re.exec(tables))) {
    if (names.indexOf(mm[1]) < 0) names.push(mm[1]);
  }
  assert(names.length >= 5, 'docs/README 快照/归档表解析失败（仅 ' + names.length + ' 个文档）');
  const mustList = names.filter(function (f) { return f !== 'demo-report.md'; });
  for (const f of mustList) {
    assert(agents.indexOf(f) >= 0, 'AGENTS.md 文档地图缺少 docs/README 已登记的文档：' + f);
  }
}

// ---------------------------------------------------------------- K. 文档状态块规范
// 每份 docs/*.md 顶部必须有统一的「文档状态：现行|版本快照|历史归档|示例」块，
// 读者与门禁才能区分"现行依据"与"当时事实"。
{
  const docsDir = path.join(ROOT, 'docs');
  const files = fs.readdirSync(docsDir).filter(function (f) { return f.endsWith('.md'); });
  for (const f of files) {
    const head = read('docs/' + f).split(/\r?\n/).slice(0, 15).join('\n');
    assert(/文档状态[：:]\s*(现行|版本快照|历史归档|示例)/.test(head),
      'docs/' + f + ' 顶部缺少规范状态块（例：> 文档状态：现行 ｜ 最后校验 2026-12-22）');
  }
}

// ---------------------------------------------------------------- L. Markdown 相对链接/图片死链
// 只检查仓库内 Markdown 的本地相对链接（跳过代码块/行内代码/外链/纯锚点）。
{
  const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'logs', '.zcode', 'stage']);
  const mdFiles = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(ROOT, full).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        if (rel === 'gui/dist' || rel === 'gui/stage') continue;
        walk(full);
      } else if (ent.name.endsWith('.md')) {
        mdFiles.push(rel);
      }
    }
  })(ROOT);
  const dead = [];
  for (const rel of mdFiles) {
    const abs = path.join(ROOT, rel);
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      if (/^\s*(?:```|~~~)/.test(rawLine)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const line = rawLine.replace(/`[^`]*`/g, '');
      const re = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
      let m;
      while ((m = re.exec(line))) {
        let target = m[1].trim().replace(/^<|>$/g, '');
        if (!target || target.charAt(0) === '#' || /^(?:https?:|mailto:|tel:|data:)/i.test(target)) continue;
        target = target.split('#')[0];
        if (!target) continue;
        try { target = decodeURIComponent(target); } catch (e) { /* keep raw */ }
        const dest = target.charAt(0) === '/' ? path.join(ROOT, target.slice(1)) : path.resolve(path.dirname(abs), target);
        if (!fs.existsSync(dest)) dead.push(rel + ':' + (i + 1) + ' → ' + m[1]);
      }
    }
  }
  assert(dead.length === 0, 'Markdown 相对链接/图片指向不存在的路径：\n  ' + dead.slice(0, 20).join('\n  '));
}

// ---------------------------------------------------------------- M. 仓库卫生（logs/ 忽略）
{
  assert(/^logs\/$/m.test(read('.gitignore')), '.gitignore 应显式忽略 logs/（不能只依赖 .git/info/exclude）');
}

// ---------------------------------------------------------------- N. 安全叙事与分支矩阵（R1 / M5+M6）
// SAFETY.md 是安全叙事的单源；BRANCH-MATRIX.md 是行覆盖率之外的分支验证矩阵。
// 这里只守可机械判定的事实：必需章节/关键概念存在、关键模块行齐全、矩阵引用的测试文件真实存在。
{
  const safety = read('docs/SAFETY.md');
  const branch = read('docs/BRANCH-MATRIX.md');
  for (const heading of ['## 威胁模型', '## 安全不变量', '## 为什么敢全盘扫描', '## 边界与不担保']) {
    assert(safety.indexOf(heading) >= 0, 'docs/SAFETY.md 缺少必需章节：' + heading);
  }
  assert(/guard\.js/.test(safety) && /dry-run/.test(safety) && /confirmToken/.test(safety),
    'docs/SAFETY.md 必须写明 guard 单源、默认 dry-run 与 MCP confirmToken');
  for (const mod of ['lib/guard.js', 'lib/mftcache.js', 'lib/clean.js', 'lib/recyclebin.js', 'lib/organize.js',
    'lib/dedup.js', 'lib/serve.js', 'lib/task-runner.js', 'lib/statefile.js', 'lib/oddities.js']) {
    assert(branch.indexOf(mod) >= 0, 'docs/BRANCH-MATRIX.md 缺少关键模块行：' + mod);
  }
  const refs = new Set();
  for (const m of branch.matchAll(/`(test\/[a-z0-9_-]+\.js)`/g)) refs.add(m[1]);
  assert(refs.size >= 8, 'docs/BRANCH-MATRIX.md 应引用至少 8 个真实测试文件，实际 ' + refs.size);
  for (const r of refs) {
    assert(fs.existsSync(path.join(ROOT, r)), 'docs/BRANCH-MATRIX.md 引用的测试文件不存在：' + r);
  }
  const idx = read('docs/README.md');
  assert(idx.indexOf('SAFETY.md') >= 0 && idx.indexOf('BRANCH-MATRIX.md') >= 0,
    'docs/README.md 必须登记 SAFETY.md 与 BRANCH-MATRIX.md');
  // M5（v0.32.0）：能力矩阵的只读/建议/系统变更口径——只读建议不能缺席，schedule 不能冒充只读
  const cap = read('docs/CAPABILITY-MATRIX.md');
  assert(cap.indexOf('unused-programs') >= 0 && /只读建议/.test(cap),
    'CAPABILITY-MATRIX 必须登记 unused-programs 只读建议行（M5）');
  assert(cap.indexOf('定时扫描（仅扫描+报告，不清理；注册/删除 Windows 计划任务）') >= 0,
    'CAPABILITY-MATRIX schedule 行必须写明仅扫描+报告与计划任务注册（M5）');
  assert(cap.indexOf('只读/建议/系统变更口径（M5') >= 0,
    'CAPABILITY-MATRIX 必须写明 M5 只读/建议/系统变更口径');
}

// ---------------------------------------------------------------- O. 用户反馈闭环（R7 / L5）
// issue 模板/反馈入口/维护清单是"用户能报告、维护者会回访"的最小闭环：
// 三个模板必须存在且引导安全漏洞走私下渠道；config.yml 关闭空白 issue 并提供专用私下入口；
// README/CONTRIBUTING/docs 必须指到同一套入口，避免各说各话。
// v0.23：改为按 Markdown 章节切片的结构化断言（只有条目出现在正确章节才算通过；旧子串
// 检查允许把内容挪到无关章节/文件末尾仍判绿）。
function mdSection(text, headingPrefix) {
  const lines = String(text || '').split(/\r?\n/);
  const level = (/^#+/.exec(headingPrefix) || [''])[0].length;
  let start = -1;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (lines[i].trim().indexOf(headingPrefix) === 0) { start = i; break; }
  }
  if (start < 0) return null;
  let end = lines.length;
  inFence = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^(#+)\s+/.exec(lines[i]);
    if (m && m[1].length <= level) { end = i; break; }
  }
  return lines.slice(start, end).join('\r\n');
}
{
  const tplDir = path.join(ROOT, '.github', 'ISSUE_TEMPLATE');
  for (const f of ['bug_report.md', 'feature_request.md', 'question.md']) {
    const abs = path.join(tplDir, f);
    assert(fs.existsSync(abs), '缺少 issue 模板：.github/ISSUE_TEMPLATE/' + f);
    const t = fs.readFileSync(abs, 'utf8');
    assert(/^---\r?\n[\s\S]*?name:[\s\S]*?\r?\n---\r?\n/.test(t), 'issue 模板缺少完整 frontmatter（name/about/… 由 --- 包围）：' + f);
    assert(/^---\r?\n([\s\S]*?)\r?\n---/.exec(t)[1].indexOf('about:') >= 0, 'issue 模板 frontmatter 缺少 about 字段：' + f);
    assert(t.indexOf('SECURITY.md') >= 0, 'issue 模板必须引导安全漏洞到 SECURITY.md（不得公开报告）：' + f);
  }
  const cfgPath = path.join(tplDir, 'config.yml');
  assert(fs.existsSync(cfgPath), '缺少 .github/ISSUE_TEMPLATE/config.yml');
  const cfg = fs.readFileSync(cfgPath, 'utf8');
  assert(/^blank_issues_enabled:\s*false\s*$/m.test(cfg), 'config.yml 应显式关闭空白 issue（blank_issues_enabled: false）');
  assert(/url:\s*\S*security\/advisories\/new/.test(cfg) && cfg.indexOf('SECURITY.md') >= 0,
    'config.yml 必须提供安全漏洞私下报告 URL（security/advisories/new）并指向 SECURITY.md');

  const maint = read('docs/MAINTENANCE.md');
  const maintCycle = mdSection(maint, '## 周期与检查项');
  const maintFeedback = mdSection(maint, '## 反馈处理口径');
  assert(maintCycle, 'docs/MAINTENANCE.md 缺少必需章节：## 周期与检查项');
  assert(/^\|\s*频率\s*\|/m.test(maintCycle), '「周期与检查项」应为带表头的 Markdown 表格');
  for (const needle of ['node test/all.js', 'node scripts/analyze-report.js', 'gh run list']) {
    assert(maintCycle.indexOf(needle) >= 0, '「周期与检查项」表格应覆盖周期检查命令：' + needle);
  }
  assert(maintFeedback, 'docs/MAINTENANCE.md 缺少必需章节：## 反馈处理口径');
  assert(maintFeedback.indexOf('../SECURITY.md') >= 0, '「反馈处理口径」应把安全问题指向 ../SECURITY.md 私下渠道');
  assert(read('docs/README.md').indexOf('MAINTENANCE.md') >= 0, 'docs/README.md 必须登记 MAINTENANCE.md');

  assert(README.indexOf('## Support & feedback') >= 0 && README.indexOf('issues/new/choose') >= 0 &&
    README.indexOf('SECURITY.md') >= 0, 'README.md 必须有 Support & feedback 段并指向 issue 模板与 SECURITY.md');
  assert(README_ZH.indexOf('## 支持与反馈') >= 0 && README_ZH.indexOf('issues/new/choose') >= 0 &&
    README_ZH.indexOf('SECURITY.md') >= 0, 'README.zh-CN.md 必须有 支持与反馈 段并指向 issue 模板与 SECURITY.md');
  const contrib = read('CONTRIBUTING.md');
  assert(contrib.indexOf('## Feedback and issues') >= 0 && contrib.indexOf('issues/new/choose') >= 0 &&
    contrib.indexOf('SECURITY.md') >= 0 && contrib.indexOf('docs/MAINTENANCE.md') >= 0,
    'CONTRIBUTING.md 必须包含反馈入口、私下安全渠道与维护清单链接');
}

// ---------------------------------------------------------------- P. 分发恢复准备（R8 / L1）
// 分发恢复文档必须写清人工闸门与实际可执行的预览/校验命令；代码签名只评估不采购；
// WinGet 提交包和 README 必须指向同一套流程，避免恢复时靠记忆操作。
// v0.23：按章节结构化（命令必须出现在对应渠道的清单里，不能只在全文某处出现）。
{
  const dist = read('docs/DISTRIBUTION.md');
  const prep = mdSection(dist, '## 恢复前统一准备');
  const npmSec = mdSection(dist, '## npm 恢复清单');
  const wgSec = mdSection(dist, '## WinGet 恢复清单');
  const signRef = mdSection(dist, '## 代码签名');
  const stopSec = mdSection(dist, '## 停止条件');
  assert(prep, 'docs/DISTRIBUTION.md 缺少必需章节：## 恢复前统一准备');
  assert(prep.indexOf('RELEASE-STATUS.json') >= 0 && prep.indexOf('node test/all.js') >= 0 &&
    prep.indexOf('不得绕过发布门禁') >= 0 && prep.indexOf('由人执行') >= 0,
    '「恢复前统一准备」应包含 RELEASE-STATUS.json 校验、全量测试、不得绕过门禁与人工执行口径');
  assert(npmSec, 'docs/DISTRIBUTION.md 缺少必需章节：## npm 恢复清单');
  assert(npmSec.indexOf('npm publish --dry-run') >= 0 && npmSec.indexOf('npm whoami') >= 0 &&
    npmSec.indexOf('RELEASE-STATUS.json') >= 0 && npmSec.indexOf('人工执行发布') >= 0,
    '「npm 恢复清单」应包含 npm publish --dry-run / npm whoami / 人工执行 / RELEASE-STATUS.json 回填');
  assert(wgSec, 'docs/DISTRIBUTION.md 缺少必需章节：## WinGet 恢复清单');
  for (const needle of ['--dry-run', 'sync-winget.js --check', 'winget validate', 'PR-CHECKLIST.md', '人工确认']) {
    assert(wgSec.indexOf(needle) >= 0, '「WinGet 恢复清单」应覆盖要点：' + needle);
  }
  assert(signRef && signRef.indexOf('CODE-SIGNING.md') >= 0 && signRef.indexOf('未采购') >= 0,
    '「代码签名」章节应指向 CODE-SIGNING.md 并说明未采购现状');
  assert(stopSec && stopSec.indexOf('立即停止') >= 0 && stopSec.indexOf('winget validate') >= 0 && stopSec.indexOf('SECURITY.md') >= 0,
    '「停止条件」应包含立即停止、winget validate 失败与 SECURITY.md 冲突');

  const sign = read('docs/CODE-SIGNING.md');
  const optSec = mdSection(sign, '## 方案对比');
  const flowSec = mdSection(sign, '## 接入流程');
  const noSec = mdSection(sign, '## 不做什么');
  assert(optSec, 'docs/CODE-SIGNING.md 缺少必需章节：## 方案对比');
  const optRows = optSec.split(/\r?\n/).filter(function (l) { return /^\|\s*\*\*[A-C]\./.test(l); });
  assert(optRows.length === 3 && optRows[0].indexOf('Azure Trusted Signing') >= 0 &&
    optRows[1].indexOf('OV') >= 0 && optRows[2].indexOf('EV') >= 0,
    '「方案对比」表应有 A/B/C 三行（Azure Trusted Signing / OV / EV）：' + JSON.stringify(optRows.map(function (x) { return x.slice(0, 24); })));
  assert(optSec.indexOf('以官方') >= 0 && optSec.indexOf('未询价') >= 0,
    '「方案对比」应注明价格以官方为准且未询价未采购');
  assert(flowSec, 'docs/CODE-SIGNING.md 缺少必需章节：## 接入流程');
  for (const needle of ['signtool sign', 'RFC 3161', 'signtool verify', 'fail-closed']) {
    assert(flowSec.indexOf(needle) >= 0, '「接入流程」应覆盖签名/验签/失败闭锁要点：' + needle);
  }
  assert(noSec, 'docs/CODE-SIGNING.md 缺少必需章节：## 不做什么');
  for (const needle of ['伪造签名', '私钥', 'guard.js', '人工批准']) {
    assert(noSec.indexOf(needle) >= 0, '「不做什么」应覆盖边界：' + needle);
  }

  const wr = read('installer/winget/README.md');
  const wrCheck = mdSection(wr, '## 提交前必须核对');
  const wrLocal = mdSection(wr, '## 本地校验');
  assert(wr.indexOf('PR-CHECKLIST.md') >= 0 && wr.indexOf('DISTRIBUTION.md') >= 0,
    'installer/winget/README.md 必须引用 PR-CHECKLIST.md 与 DISTRIBUTION.md');
  assert(wrCheck && wrCheck.indexOf('InstallerSha256') >= 0 && wrCheck.indexOf('--dry-run') >= 0 && wrCheck.indexOf('winget validate') >= 0,
    '「提交前必须核对」应覆盖 InstallerSha256 / --dry-run / winget validate');
  assert(wrLocal && wrLocal.indexOf('sync-winget.js --check') >= 0 && wrLocal.indexOf('winget validate') >= 0,
    '「本地校验」应给出 sync-winget.js --check 与 winget validate 命令');

  const pr = read('installer/winget/PR-CHECKLIST.md');
  const prPre = mdSection(pr, '## 提交前核对');
  const prInfo = mdSection(pr, '## PR 信息模板');
  const prAfter = mdSection(pr, '## 提交后');
  assert(prPre && prPre.indexOf('--dry-run') >= 0 && prPre.indexOf('--check') >= 0 && prPre.indexOf('winget validate') >= 0,
    'PR-CHECKLIST「提交前核对」应包含 --dry-run / --check / winget validate');
  assert(prInfo && prInfo.indexOf('InstallerSha256') >= 0, 'PR-CHECKLIST「PR 信息模板」应包含 InstallerSha256 校验说明');
  assert(prAfter && prAfter.indexOf('不自动') >= 0 && prAfter.indexOf('人工') >= 0,
    'PR-CHECKLIST「提交后」应写明不自动合并/人工完成');

  const idx = read('docs/README.md');
  assert(idx.indexOf('DISTRIBUTION.md') >= 0 && idx.indexOf('CODE-SIGNING.md') >= 0,
    'docs/README.md 必须登记 DISTRIBUTION.md 与 CODE-SIGNING.md');
  assert(read('AGENTS.md').indexOf('DISTRIBUTION.md') >= 0 && read('AGENTS.md').indexOf('CODE-SIGNING.md') >= 0,
    'AGENTS.md 的现行依据应包含 DISTRIBUTION.md 与 CODE-SIGNING.md');
}

// ---------------------------------------------------------------- 结果
console.log('PASS docs-consistency: ' + registered.length + ' 个套件全部注册；' +
  toolNames.length + ' 个 MCP 工具、' + segs.length + ' 个受保护段、' +
  documentedCmds.length + ' 个文档命令、' + scriptRefs.size + ' 个脚本引用与实现一致；' +
  leaves.length + ' 个配置项中 ' + dead.length + ' 个已登记为未实现（无静默死配置）；' +
  '状态块/相对链接门禁通过');
