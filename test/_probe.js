// test/_probe.js — 运行期隔离探针（P1-14）
//
// 每个套件在把 HOME/USERPROFILE 指向临时目录之后调用 record(home)，把「哪个套件 +
// 隔离目录」追加到 all.js 通过 DSK_T1_PROBE 传入的探针文件。all.js 在每个子进程
// 退出后核对：确实有该套件的记录，且记录的 home 不是你真实的 HOME。
// 旧自检只对源码跑正则（注释里写一句 require('./_isolate.js') 就能绕过），
// 运行期探针证明的是"隔离代码真的执行了并指向了临时目录"。
'use strict';
const fs = require('fs');
const path = require('path');

function record(home) {
  const file = process.env.DSK_T1_PROBE;
  if (!file) return;
  try {
    fs.appendFileSync(file, JSON.stringify({
      suite: path.basename(process.argv[1] || ''),
      home: String(home || ''),
    }) + '\n', 'utf8');
  } catch (e) { /* 写失败由 all.js 缺记录断言报出 */ }
}

module.exports = record;
