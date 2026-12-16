// test/wharf-doc-consistency.js - the risk table in WHARF-APPROVAL must match the manifest
//
// Why: wharf.project.json classified `dedup` as destructive (1b4d678) while the doc
// kept saying write. That is the same class as the CAPABILITY-MATRIX drift, but in a
// file no gate covered. Prose that mirrors config is a copy, and copies drift.
'use strict';
require('./_isolate.js');   // T1: state-dir isolation (must precede any lib require)
const fs = require('fs');
const path = require('path');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const DOC = fs.readFileSync(path.join(ROOT, 'docs', 'WHARF-APPROVAL.md'), 'utf8');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'wharf.project.json'), 'utf8'));

// ---- manifest side: normalize argv to the doc's short names ----
function shortName(argv) {
  assert(Array.isArray(argv) && argv.length >= 2, 'manifest 命令 argv 过短：' + JSON.stringify(argv));
  if (argv[0] === 'bin/disk-clean.js') return argv.slice(1).join(' ');
  if (argv[0] === 'scripts/approval.js') return 'approval.js ' + argv.slice(1).join(' ');
  throw new Error('manifest 里有未知入口：' + argv[0]);
}
const fromManifest = new Map();
for (const c of MANIFEST.commands || []) {
  const name = shortName(c.argv);
  assert(!fromManifest.has(name), 'manifest 里重复登记：' + name);
  fromManifest.set(name, c.risk);
}

// ---- doc side: parse the strict list under "风险分级（commands）" ----
// Format contract: every entry is a backticked command; `a x|y` expands to `a x`, `a y`.
const section = (DOC.split('## 风险分级（commands）')[1] || '').split(/\r?\n## /)[0];
assert(section.trim(), '文档里找不到「风险分级（commands）」段');
const fromDoc = new Map();
function add(risk, text) {
  for (const m of text.matchAll(/`([^`]+)`/g)) {
    const tok = m[1];
    let names;
    if (tok.indexOf('|') >= 0) {
      const cut = tok.lastIndexOf(' ');
      const prefix = cut >= 0 ? tok.slice(0, cut + 1) : '';
      names = tok.slice(cut + 1).split('|').map((x) => prefix + x);
    } else {
      names = [tok];
    }
    for (const n of names) {
      assert(!fromDoc.has(n), '文档里重复声明：' + n);
      fromDoc.set(n, risk);
    }
  }
}
let current = null;
for (const line of section.split(/\r?\n/)) {
  const m = /^- `(read|write|destructive)`：(.*)$/.exec(line);
  if (m) { current = m[1]; add(current, m[2]); continue; }
  if (/^- /.test(line)) { current = null; continue; }
  if (current && /^\s+\S/.test(line)) add(current, line);   // continuation line
}

// ---- both directions, plus the risk value itself ----
const missing = [...fromManifest.keys()].filter((n) => !fromDoc.has(n));
const extra = [...fromDoc.keys()].filter((n) => !fromManifest.has(n));
assert(missing.length === 0, '文档风险表漏了 manifest 中的命令：' + missing.join(', '));
assert(extra.length === 0, '文档风险表列了 manifest 中不存在的命令：' + extra.join(', '));
const wrong = [...fromManifest.entries()]
  .filter(([n, r]) => fromDoc.get(n) !== r)
  .map(([n, r]) => n + '：manifest=' + r + '，文档=' + fromDoc.get(n));
assert(wrong.length === 0, '风险分类不一致：\n  ' + wrong.join('\n  '));

// ---- CLI 命令面：每个子命令必须显式分类 ----
// 只校验 manifest↔文档还不够：新增 CLI 命令时两者都可能没写，
// 于是它静默落到 wharf 的默认 write（或被误当成只读）。
const cliSrc = fs.readFileSync(path.join(ROOT, 'bin', 'disk-clean.js'), 'utf8');
const cmdsBlock = /const COMMANDS = \[([\s\S]*?)\]/.exec(cliSrc);
assert(cmdsBlock, '找不到 bin/disk-clean.js 的 COMMANDS 数组');
const cliCmds = Array.from(cmdsBlock[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
// 纯输出命令不读写任何状态，不需要审批登记。
const NO_STATE_COMMANDS = ['version', 'help'];
const manifestCli = new Set();
for (const c of MANIFEST.commands || []) if (c.argv[0] === 'bin/disk-clean.js') manifestCli.add(c.argv[1]);
const unclassified = cliCmds.filter((c) => !manifestCli.has(c) && NO_STATE_COMMANDS.indexOf(c) < 0);
assert(unclassified.length === 0,
  '这些 CLI 子命令没有在 wharf.project.json 登记风险：' + unclassified.join(', ') +
  '（新增命令必须显式分类；纯输出命令加入 NO_STATE_COMMANDS 并说明理由）');

console.log('PASS wharf-doc-consistency: ' + fromManifest.size + ' 条命令的风险分级与 wharf.project.json 一致；' +
  cliCmds.length + ' 个 CLI 子命令均已分类');
