// test/ps1-ascii.js — every .ps1 in the repo must stay pure ASCII (iron rule 28)
//
// Why: PowerShell 5.1 reads a BOM-less UTF-8 script as ANSI/GBK. Any non-ASCII
// character (including a Chinese comment) can break quote pairing and make the
// script fail to parse. On 2026-12-16 two commits (f83bb42 then 22bb374/452b867)
// added Chinese text to build-sea.ps1 and build-installer.ps1 and had to fix it
// the same day. The check existed only inside `node scripts/dev.js verify`, which
// is neither part of `node test/all.js` nor CI, so the required pre-commit gate
// (`npm run check` + `node test/all.js`) could not catch it.
//
// Scope: every *.ps1 under the repository, excluding node_modules and .git.
'use strict';
require('./_isolate.js');   // T1: state-dir isolation (required of every suite)
const fs = require('fs');
const path = require('path');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const files = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.ps1')) files.push(p);
  }
}
walk(ROOT);

assert(files.length > 0, '仓库里没有找到任何 .ps1 文件——扫描逻辑可能坏了，不能空转通过');

const bad = [];
for (const f of files) {
  const buf = fs.readFileSync(f);
  let count = 0;
  for (const b of buf) if (b > 127) count++;
  if (count > 0) bad.push(path.relative(ROOT, f).split(path.sep).join('/') + ' (' + count + ' 个非 ASCII 字节)');
}
assert(bad.length === 0,
  '.ps1 必须全 ASCII（PS 5.1 会按 ANSI/GBK 读取，非 ASCII 会导致解析失败）：' + bad.join(', ') +
  '。中文说明写到 docs/，脚本里用英文。');

console.log('PASS ps1-ascii.js（' + files.length + ' 个 .ps1 全 ASCII）');
