// test/cli-i18n.js — CLI 英文输出静态门禁（F-B）
//
// 守住三件事：
//   1) bin/disk-clean.js 里每个 L('...') 都在 lib/i18n.js 的 CLI_EN 有英文条目
//      （缺翻译会静默回落中文，用户看到半中半英）；
//   2) CLI_EN 没有重复键、没有未被引用的死条目、没有空值；
//   3) bin/disk-clean.js 注释与 L() 之外不得再有中文字面量（防止新文案绕过 i18n）；
//      例外只允许已登记的数据契约字面量（引擎 action 标签）。
// 另外端到端跑 `--lang en --help` / 默认 `--help` / drives，断言两种语言都成立。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
const ROOT = path.join(__dirname, '..');
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
// 数据契约（不是界面文案）：引擎返回的 action 值，不允许被翻译。
const ALLOWED_DATA_CJK = ['hardlink(预览)'];

function unescapeJs(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\') { const nx = raw[++i]; out += nx === 'n' ? '\n' : nx === 'r' ? '\r' : nx === 't' ? '\t' : nx; }
    else out += ch;
  }
  return out;
}

const binSrc = fs.readFileSync(path.join(ROOT, 'bin', 'disk-clean.js'), 'utf8');

// 1) L() 引用的 key
const used = new Set();
{
  const re = /\bL\('((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(binSrc))) used.add(unescapeJs(m[1]));
}

// 2) 解析 CLI_EN 并校验
const i18nSrc = fs.readFileSync(path.join(ROOT, 'lib', 'i18n.js'), 'utf8');
const start = i18nSrc.indexOf('const CLI_EN = {');
const end = i18nSrc.indexOf('// __CLI_EN_END__');
assert(start >= 0 && end > start, 'lib/i18n.js 中找不到 CLI_EN 块或结束标记');
const en = new Map();
const dup = [];
{
  const block = i18nSrc.slice(start, end);
  const re = /'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'\s*,/g;
  let m;
  while ((m = re.exec(block))) {
    const k = unescapeJs(m[1]), v = unescapeJs(m[2]);
    if (en.has(k)) dup.push(k);
    en.set(k, v);
  }
}
assert(dup.length === 0, 'CLI_EN 有重复键：' + dup.join(', '));
for (const [k, v] of en) assert(String(v).trim().length > 0, 'CLI_EN 存在空翻译：' + JSON.stringify(k));
const missing = Array.from(used).filter((k) => !en.has(k)).sort();
assert(missing.length === 0,
  '这些 L() 文案没有英文条目（--lang en 时会回落中文）：\n  ' + missing.map((k) => JSON.stringify(k)).join('\n  '));
const unused = Array.from(en.keys()).filter((k) => !used.has(k)).sort();
assert(unused.length === 0, 'CLI_EN 有未被引用的死条目：' + unused.map((k) => JSON.stringify(k)).join(', '));

// 3) 注释与 L() 之外不得再有中文
// 逐字符扫描字符串字面量：含中文且不是紧跟在 L( 之后（或已登记的数据契约）即失败。
// 不用“先删 L(...) 再扫描”的正则做法：变量对象里可以嵌套 L(...)，正则会被括号套叠骗过。
{
  const src = binSrc;
  const n = src.length;
  const lineStarts = [0];
  for (let i = 0; i < n; i++) if (src[i] === '\n') lineStarts.push(i + 1);
  const lineOf = function (pos) {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  const bad = [];
  let i = 0;
  while (i < n) {
    const ch = src[i], nx = src[i + 1];
    if (ch === '/' && nx === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (ch === '/' && nx === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch; const start = i; i++;
      while (i < n) { if (src[i] === '\\') { i += 2; continue; } if (src[i] === q) { i++; break; } i++; }
      const lit = src.slice(start + 1, i - 1);
      if (CJK.test(lit)) {
        const isL = /\bL\(\s*$/.test(src.slice(0, start));
        const allowed = ALLOWED_DATA_CJK.indexOf(lit) >= 0;
        if (!isL && !allowed) bad.push(lineOf(start) + ': ' + lit.slice(0, 100));
      }
      continue;
    }
    i++;
  }
  assert(bad.length === 0, 'bin/disk-clean.js 仍有未走 L() 的中文字面量：\n  ' + bad.slice(0, 10).join('\n  '));
}

// 4) 端到端：默认中文、--lang en 英文（help 与一个真实命令）
{
  const cli = path.join(ROOT, 'bin', 'disk-clean.js');
  const run = (args) => execFileSync(process.execPath, [cli].concat(args), {
    encoding: 'utf8', timeout: 60000, windowsHide: true, env: Object.assign({}, process.env),
  });
  const zhHelp = run(['--help']);
  const enHelp = run(['--lang', 'en', '--help']);
  assert(zhHelp.indexOf('用法:') >= 0 && zhHelp.indexOf('命令:') >= 0, '默认 help 应为中文');
  assert(enHelp.indexOf('Usage:') >= 0 && enHelp.indexOf('Commands:') >= 0, '--lang en help 应为英文');
  assert(!CJK.test(enHelp), '--lang en help 仍有中文：\n' + enHelp.split(/\r?\n/).filter((l) => CJK.test(l)).slice(0, 5).join('\n'));
  // R8（v0.27.0）：帮助必须列退出码语义、--quick 单根约束与无报告清空回收站说明（中英）
  assert(zhHelp.indexOf('退出码:') >= 0 && zhHelp.indexOf('0  成功') >= 0 && zhHelp.indexOf('2  部分完成或结果未知') >= 0 && zhHelp.indexOf('3  扫描被取消') >= 0,
    '中文 help 应列退出码 0/1/2/3 语义');
  assert(enHelp.indexOf('Exit codes:') >= 0 && enHelp.indexOf('3  scan cancelled') >= 0, '英文 help 应列退出码');
  assert(zhHelp.indexOf('仅单根') >= 0 && enHelp.indexOf('single root only') >= 0, 'help 应写明 --quick 仅单根');
  assert(zhHelp.indexOf('无报告也可清空回收站') >= 0 && enHelp.indexOf('works without a report') >= 0, 'help 应写明无报告可清空回收站');
  // M5（v0.32.0）：schedule 不是只读能力——帮助必须写明 add/remove 会注册/删除 Windows 计划任务（仅扫描+报告）
  assert(zhHelp.indexOf('add/remove 会注册/删除 Windows 计划任务') >= 0 && enHelp.indexOf('registers/removes a Windows scheduled task') >= 0,
    'M5 help 应写明 schedule add/remove 会注册/删除 Windows 计划任务');
  assert(zhHelp.indexOf('仅扫描+报告, 不做清理') >= 0 && enHelp.indexOf('scan+report only') >= 0,
    'M5 help 应写明 schedule 仅扫描+报告、不做清理');
  const enDrives = run(['--lang', 'en', 'drives']);
  assert(/Local drive capacity/.test(enDrives) && /Drive/.test(enDrives), '--lang en drives 应为英文表头');
  const zhDrives = run(['drives']);
  assert(/本地盘容量/.test(zhDrives), '默认 drives 仍应为中文（不改变既有行为）');
}

// 5) P2-12：--lang en 的边界必须在 README 中英里明确写出（不是"全英文"的假承诺）
{
  const enReadme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const zhReadme = fs.readFileSync(path.join(ROOT, 'README.zh-CN.md'), 'utf8');
  for (const term of ['lib/*', '整理区', 'Chinese', '--lang en']) {
    assert(enReadme.indexOf(term) >= 0, 'README.md 缺少 --lang en 边界说明关键词：' + term);
  }
  for (const term of ['lib/*', '整理区', '中文', '--lang en']) {
    assert(zhReadme.indexOf(term) >= 0, 'README.zh-CN.md 缺少 --lang en 边界说明关键词：' + term);
  }
}

console.log('PASS cli-i18n.js（L() 引用 ' + used.size + ' 条全部有英文、无重复/死条目/空值；bin 无未包装中文；help/drives 中英实测；--lang en 边界已写入中英 README）');
