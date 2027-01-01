// test/capability-matrix.js — 能力矩阵守门（T7）
//
// 要防的是什么：
//   同一个能力，在 CLI / MCP / GUI 三个面上的可用性经常不一样。本仓库历史上反复出现
//   "某能力只有 CLI 有、MCP 忘了加"、"加了工具但文档没写"、"文档说支持但实现里没有"。
//   而**没有任何机制在它发生时发出声音**——只能靠人记得三处同步。
//
// docs/CAPABILITY-MATRIX.md 就是那份"声明"，本套件做双向校验：
//   ① 矩阵里写的入口必须**真实存在**（防"文档承诺了不存在的入口"）；
//   ② 实现里的入口必须**都出现在矩阵里**（防"加了能力忘了登记"）。
//   两边任何一边漏了都会失败。
//
// 解析约定（见矩阵文档开头）：**入口名用反引号标出，参数说明不用反引号**。
// 所以"反引号里的内容"就是入口名，可以机械提取——不需要在测试里维护第二份清单
// （那样测的就不是文档与实现是否一致，而是"两份清单是否一致"）。
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（本套件只读源码，但保持一致）
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const DOC = path.join(ROOT, 'docs', 'CAPABILITY-MATRIX.md');
const doc = fs.readFileSync(DOC, 'utf8');

// ---------------------------------------------------------------- 解析矩阵
const start = doc.indexOf('## 1. 矩阵');
const end = doc.indexOf('## 2.');
assert(start >= 0 && end > start, 'CAPABILITY-MATRIX.md 里找不到「## 1. 矩阵」段落');
const section = doc.slice(start, end);

const ticks = (cell) => Array.from(cell.matchAll(/`([^`]+)`/g)).map((m) => m[1]);
const rows = [];
for (const line of section.split('\n')) {
  if (!/^\|/.test(line)) continue;
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  if (cells.length < 4) continue;
  if (cells[0] === '能力') continue;                                   // 表头
  if (/^-+$/.test(cells[1].replace(/[-\s]/g, ''))) continue;           // 分隔行
  rows.push({
    name: cells[0], cli: ticks(cells[1]), mcp: ticks(cells[2]), gui: ticks(cells[3]),
    raw: { cli: cells[1], mcp: cells[2], gui: cells[3] },
  });
}
assert(rows.length >= 15, '矩阵解析出的能力行太少（' + rows.length + '），解析可能有误');

const declared = { cli: new Set(), mcp: new Set(), gui: new Set() };
for (const r of rows) {
  for (const k of ['cli', 'mcp', 'gui']) for (const v of r[k]) declared[k].add(v);
}

// ---------------------------------------------------------------- 取实现的入口
// CLI：switch 里的 case（含 help/version 之类的入口，稍后按白名单排除）
// R6（v0.28.0）：提取前先剥注释——旧实现直接对源码正则，注释/块注释里写 `case 'x'`
// 会被当成已实现的入口（绕过"实现 ⊇ 声明"的检查）。
const stripJsComments = require('./_source.js').stripJsComments;
const cliSrc = stripJsComments(fs.readFileSync(path.join(ROOT, 'bin', 'disk-clean.js'), 'utf8'));
const cliCases = new Set();
for (const m of cliSrc.matchAll(/\n\s*case '([^']+)'/g)) cliCases.add(m[1]);
// 自检：注释里的 case 不得被计入
{
  const sample = "// case 'ghost-line';\n/*\n case 'ghost-block'\n*/\ncase 'real': break;";
  const got = new Set();
  for (const m of stripJsComments(sample).matchAll(/\n\s*case '([^']+)'/g)) got.add(m[1]);
  assert(got.has('real') && !got.has('ghost-line') && !got.has('ghost-block'),
    'capability-matrix 的 case 提取必须剥注释（注释里的 case 不能冒充入口）：' + JSON.stringify(Array.from(got)));
}

// MCP：注册的工具名
const mcpTools = new Set(require('../lib/mcp/tools.js').tools().map((t) => t.name));

// GUI：lib/serve.js 导出的真实 ROUTES 清单（P3-4：旧实现从源码文本匹配任意
// '/api/...' 字符串，文案/注释里出现路径也会被当成已实现端点）。
const guiEndpoints = new Set(require('../lib/serve.js').ROUTES.map(function (r) { return r.path; }));

// ---------------------------------------------------------------- ① 声明 ⊇ 实现？
// 矩阵里的入口必须真实存在——防"文档承诺了不存在的入口"
const missing = { cli: [], mcp: [], gui: [] };
for (const v of declared.cli) if (!cliCases.has(v) && cliCases.size && !/^--/.test(v)) missing.cli.push(v);
for (const v of declared.mcp) if (!mcpTools.has(v)) missing.mcp.push(v);
for (const v of declared.gui) if (!guiEndpoints.has(v)) missing.gui.push(v);
assert(missing.cli.length === 0, '矩阵声明的 CLI 入口在 bin/disk-clean.js 里不存在：' + missing.cli.join(', '));
assert(missing.mcp.length === 0, '矩阵声明的 MCP 工具未注册：' + missing.mcp.join(', '));
assert(missing.gui.length === 0, '矩阵声明的 GUI 端点在 lib/serve.js 里不存在：' + missing.gui.join(', '));

// ---------------------------------------------------------------- ② 实现 ⊇ 声明？
// 实现里的入口必须都在矩阵里——防"加了能力忘了登记"。
// 白名单只放**入口本身**而不是能力的东西：--version/--help 这类别名，以及 help。
const CLI_ALIASES = new Set(['help', 'version', '-v', '--version', '-h', '--help']);
const undocumentedCli = Array.from(cliCases).filter((c) => !declared.cli.has(c) && !CLI_ALIASES.has(c));
assert(undocumentedCli.length === 0,
  '这些 CLI 命令没写进能力矩阵：' + undocumentedCli.join(', ') +
  '（新增能力后请在 docs/CAPABILITY-MATRIX.md 的 §1 表格补一行）');

const undocumentedMcp = Array.from(mcpTools).filter((t) => !declared.mcp.has(t));
assert(undocumentedMcp.length === 0,
  '这些 MCP 工具没写进能力矩阵：' + undocumentedMcp.join(', '));

// GUI 的辅助端点（进度查询与取消）归入"扫描"能力那一行的同一格，因此这里都能找到；
// 若将来新增端点却忘了登记，这一条会失败。
const undocumentedGui = Array.from(guiEndpoints).filter((e) => !declared.gui.has(e));
assert(undocumentedGui.length === 0,
  '这些 GUI 端点没写进能力矩阵：' + undocumentedGui.join(', '));

// ---------------------------------------------------------------- ③ 已登记的不一致不得悄悄消失
// §3 记录了四处"欠债不是设计"的差异。修好一处就该把它从这里删掉，
// 但**不能**在没修的情况下删——那等于把问题从文档里抹掉。
const debt = doc.slice(doc.indexOf('## 3.'), doc.indexOf('## 4.'));
// 当前没有未修复的欠债（相似图片 GUI 已补齐并移入"已修复"记录）。留空数组不是"检查被关掉了"：
// 下面的循环仍然会校验每一项（将来新增欠债时在这里登记即可），而且额外断言 §3 必须
// **保留已修复记录**——修好一项就从欠债表移走，但不能连"它曾经存在"一起删掉，否则同一个不对称会被重新引入。
const DEBT_PATTERNS = [];
for (const d of DEBT_PATTERNS) {
  assert(d.match.test(debt),
    '§3 里登记的「' + d.key + '」不见了。若确实已修复，请把该行移入"已修复"小节；' +
    '若还没修，请不要把它从文档里抹掉——那正是"大家以为三处一致"的来源。');
}
assert(/已修复/.test(debt),
  '§3 必须保留"已修复"记录：欠债修好后从待办表移走是对的，但连它曾经存在也删掉，' +
  '同一个能力不对称就会在下次重构时被重新引入。');
{
  // 文档里的「当前未修复：N 项」必须与 DEBT_PATTERNS 长度一致，避免数字停留在旧值
  const m = /当前未修复[：:]\s*(\d+)\s*项/.exec(debt);
  assert(m, '§3 缺少「当前未修复：N 项」声明');
  assert(Number(m[1]) === DEBT_PATTERNS.length,
    '§3 写着当前未修复 ' + m[1] + ' 项，但 DEBT_PATTERNS 有 ' + DEBT_PATTERNS.length + ' 项——两者必须一致');
}

// ---------------------------------------------------------------- ③b. §2 散文不得与 §1 矛盾
// 旧文里 §2 写着「GUI 没有报告历史」，而 §1 那一行的 GUI 列早已是 `/api/reports`、
// §3 也把它记为"已修"。§3 的守门管不到 §2 的说明文字。这里机械核对：
// §2 里每一条「GUI 没有 X」，矩阵中含 X 的能力行 GUI 列必须真的是空的。
const sec2Start = doc.indexOf('## 2.');
const sec3Start = doc.indexOf('## 3.');
const sec2 = doc.slice(sec2Start, sec3Start);
for (const line of sec2.split('\n')) {
  if (!/^\|/.test(line)) continue;
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  if (cells.length < 2) continue;
  const m = /GUI\s*没有\s*([^（|]+)/.exec(cells[0]);
  if (!m) continue;
  const what = m[1].replace(/`/g, '').trim();
  if (!what) continue;
  const contradicted = rows.find((r) => r.name.indexOf(what) >= 0 && r.gui.length > 0);
  assert(!contradicted,
    '§2 写着「GUI 没有' + what + '」，但 §1 的「' + (contradicted && contradicted.name) +
    '」行已声明 GUI 入口：' + (contradicted ? contradicted.gui.join(', ') : '') +
    '（文档自相矛盾，改一边必须同步另一边）');
}

// ---------------------------------------------------------------- ③c. 每个空单元格都要有解释
// 矩阵开头约定：`—` 要么是 §2 的有理由差异，要么是 §3 的待补能力。
// 旧文档的「相似图片 GUI —」两处都没写，读者无法区分"设计"还是"遗漏"。
// 现在强制：任何一列为 — 的能力行，其名称（去掉括号说明）必须出现在 §2 或 §3 里。
const sec23 = doc.slice(sec2Start, doc.indexOf('## 4.'));
for (const r of rows) {
  const emptyFaces = ['cli', 'mcp', 'gui'].filter((k) => r.raw[k] === '—' || r.raw[k] === '');
  if (!emptyFaces.length) continue;
  const base = r.name.replace(/（[^）]*）/g, '').trim();
  assert(sec23.indexOf(base) >= 0,
    '§1 的「' + r.name + '」在 ' + emptyFaces.join('/') + ' 列是空的（—），但 §2/§3 没有解释原因。' +
    '有理由的差异写进 §2，待补的能力登记进 §3——不要让读者猜。');
}

// ---------------------------------------------------------------- ④ 反向一致性：修好了就要登记
// 只做一条可机器判定的：报告历史在 CLI 与 MCP 都已可用，那么 §3 第 1 项
// 必须**只**说 GUI 缺——如果哪天 GUI 也补上了，这一条会提醒去更新文档。
assert(declared.cli.has('report') && declared.mcp.has('disk_report'),
  '报告能力应当同时在 CLI 与 MCP 上可用');

// ---------------------------------------------------------------- ⑤ T11：按需提权的两个必要条件
// 把 GUI 从恒定提权改成按需提权，必须同时满足两件事，否则只是把"每次弹 UAC"换成
// "那几个功能晦涩地失败"：
//   ① manifest 是 asInvoker（不再要求恒定管理员）；
//   ② 真正需要管理员的三个端点明确说出"需要管理员 + 怎么解决"。
{
  const manifest = fs.readFileSync(path.join(ROOT, 'gui', 'shell', 'app.manifest'), 'utf8');
  const serveSrc = fs.readFileSync(path.join(ROOT, 'lib', 'serve.js'), 'utf8');
  assert(/level="asInvoker"/.test(manifest), 'T11：GUI 应以 asInvoker 启动（按需提权）');
  assert(!/level="requireAdministrator"/.test(manifest), 'T11：不应再要求恒定管理员权限');
  assert(/ADMIN_HINT/.test(serveSrc), 'serve 层应定义"需要管理员"的明确提示');
  for (const ep of ['/api/health-check', '/api/mftscan', '/api/quota']) {
    const re = new RegExp(ep.replace(/\//g, '\\/') + '[\\s\\S]{0,240}isAdmin\\(\\)');
    assert(re.test(serveSrc), 'T11：' + ep + ' 缺少管理员权限检查（需权限时应给提示而不是晦涩失败）');
  }
}
// ---------------------------------------------------------------- ⑥ 行为性断言（最小集）
// 入口名对得上不代表对能力的描述对。CAPABILITY-MATRIX 曾写「CLI 没有扫描范围确认」，
// 而 bin/disk-clean.js 实际要求多根扫描加 --yes；上面的入口双向核对看不到这种散文矛盾。
// 这里只锁最容易再次说反的一条，不建通用框架。
{
  const scanRow = rows.find((r) => /扫描范围确认/.test(r.name));
  assert(scanRow, '能力矩阵里找不到「扫描范围确认」行');
  const cliConfirmsMultiRoot = /roots\.length\s*>\s*1\s*&&\s*!(?:\(o\.flags\.yes[^)]*\)|hasYes\(o\))/.test(cliSrc);
  // 先断言“代码里确实有这条规则”：否则重构换了写法后，下面的矩阵断言会恒真空转。
  assert(cliConfirmsMultiRoot,
    'bin/disk-clean.js 里找不到“多根扫描要求 --yes”的条件——代码写法变了，请同步更新本断言的正则，不能让它空转通过');
  assert(scanRow.cli.length > 0,
    'bin/disk-clean.js 对多根扫描要求 --yes，但能力矩阵「扫描范围确认」的 CLI 列仍是空的（—）');
}
console.log('PASS capability-matrix: ' + rows.length + ' 条能力 × 三面双向核对通过（' +
  cliCases.size + ' 个 CLI 命令 / ' + mcpTools.size + ' 个 MCP 工具 / ' + guiEndpoints.size +
  ' 个 GUI 端点均已登记）；' + DEBT_PATTERNS.length + ' 处已知不一致仍在册');
