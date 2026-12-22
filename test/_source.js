// test/_source.js — 测试辅助：剥离 JS 注释（保留字符串内容）
//
// 用途：门禁要判断"源码里是否真的写了 X"，而不是"注释里提到了 X"。
// 例：test/all.js 的 suites 数组里注释掉一个套件，注册门禁不能把它算作已注册；
// 套件顶部注释里写 `_isolate`，隔离自检不能算作已隔离。
//
// 只去注释、不动字符串与模板字面量（字符串里的 // 不是注释）。
// 不处理正则字面量里的 `//`：本仓库的用法里正则不含 `//`，如果需要请先加自检。
'use strict';

function stripJsComments(src) {
  let out = '';
  let i = 0;
  const n = String(src).length;
  while (i < n) {
    const c = src[i], c2 = src[i + 1];
    if (c === '/' && c2 === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '/' && c2 === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      out += c;
      i++;
      while (i < n) {
        out += src[i];
        if (src[i] === '\\') { out += src[i + 1] || ''; i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

module.exports = { stripJsComments };
