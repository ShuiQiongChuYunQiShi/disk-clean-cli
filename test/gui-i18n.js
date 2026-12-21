// test/gui-i18n.js — GUI 全量 i18n 静态门禁（T-07）
//
// 守住三件事：
//   1) core.js 的 zh/en 字典 key 集合完全一致且值非空；
//   2) 所有 t()/tr()/DC.t() 与 index.html 的 data-i18n* 引用的 key 都存在；
//   3) gui/web/*.js（I18N 字典与注释之外）与 index.html（带 data-i18n 的 fallback 之外）
//      不得再有中文硬编码——防止新功能/新文案再次绕过 i18n。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
const WEB = path.join(__dirname, '..', 'gui', 'web');
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

// 去掉注释但保留字符串/正则内容（状态机：字符串与正则里的 // 不当注释）。
function stripComments(src) {
  const chars = src.split('');
  const n = src.length;
  function blank(a, b) {
    for (let k = a; k < b; k++) if (chars[k] !== '\n' && chars[k] !== '\r') chars[k] = ' ';
  }
  let prevSig = '';
  for (let i = 0; i < n; i++) {
    const ch = src[i], nx = src[i + 1];
    if (ch === '/' && nx === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      blank(i, j); i = j - 1; continue;
    }
    if (ch === '/' && nx === '*') {
      let j = i + 2;
      while (j < n && !(src[j] === '*' && src[j + 1] === '/')) j++;
      j = Math.min(n, j + 2);
      blank(i, j); i = j - 1; continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch; let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) { j++; break; }
        j++;
      }
      i = j - 1; prevSig = q; continue;
    }
    if (ch === '/' && (prevSig === '' || '=(,:![{;?&|+-*%^~<>'.indexOf(prevSig) >= 0)) {
      // 正则字面量（字符类内的 / 不算结束）
      let j = i + 1, inClass = false;
      while (j < n) {
        const c = src[j];
        if (c === '\\') { j += 2; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) { j++; break; }
        else if (c === '\n') break;
        j++;
      }
      while (j < n && /[a-z]/i.test(src[j])) j++;
      i = j - 1; prevSig = '/'; continue;
    }
    if (ch.trim()) prevSig = ch;
  }
  return chars.join('');
}

function cjkLineNumbers(src) {
  const out = [];
  src.split(/\r?\n/).forEach(function (line, i) {
    if (CJK_RE.test(line)) out.push((i + 1) + ': ' + line.trim().slice(0, 120));
  });
  return out;
}

function readAllJs() {
  return fs.readdirSync(WEB).filter(function (f) { return f.endsWith('.js'); }).sort().map(function (f) {
    return { name: f, src: fs.readFileSync(path.join(WEB, f), 'utf8') };
  });
}

// 1) 提取并校验字典
const coreFile = path.join(WEB, 'core.js');
const coreSrc = fs.readFileSync(coreFile, 'utf8').replace(/\r\n/g, '\n');
const dictStart = coreSrc.indexOf('var I18N = {');
const dictEnd = coreSrc.indexOf('\n  };\n  function t(', dictStart);
assert(dictStart >= 0 && dictEnd > dictStart, 'core.js 中找不到 I18N 字典块');
const dictExpr = coreSrc.slice(dictStart + 'var I18N = '.length, dictEnd) + '\n}';
let I18N;
try { I18N = vm.runInNewContext('(' + dictExpr + ')', {}); }
catch (e) { throw new Error('FAIL: I18N 字典不是合法 JS 对象：' + e.message); }
assert(I18N && I18N.zh && I18N.en, 'I18N 必须包含 zh 与 en 两套字典');
const zhKeys = Object.keys(I18N.zh).sort();
const enKeys = Object.keys(I18N.en).sort();
assert(JSON.stringify(zhKeys) === JSON.stringify(enKeys),
  'zh/en 字典 key 集合不一致：仅 zh=[' + zhKeys.filter(function (k) { return !(k in I18N.en); }).join(',') +
  '] 仅 en=[' + enKeys.filter(function (k) { return !(k in I18N.zh); }).join(',') + ']');
for (const k of zhKeys) {
  assert(typeof I18N.zh[k] === 'string' && I18N.zh[k].trim().length > 0, 'zh.' + k + ' 必须是非空字符串');
  assert(typeof I18N.en[k] === 'string' && I18N.en[k].trim().length > 0, 'en.' + k + ' 必须是非空字符串');
}

// 2) 收集并校验所有引用 key
const jsFiles = readAllJs();
const usedKeys = new Set();
for (const f of jsFiles) {
  const clean = stripComments(f.src);
  let m;
  const re = /\b(?:t|tr)\s*\(\s*'([^']+)'/g;
  while ((m = re.exec(clean))) usedKeys.add(m[1]);
}
const htmlPath = path.join(WEB, 'index.html');
const htmlRaw = fs.readFileSync(htmlPath, 'utf8');
const html = htmlRaw.replace(/<!--[\s\S]*?-->/g, function (s) { return s.replace(/[^\r\n]/g, ' '); });
let hm;
const htmlKeyRe = /data-i18n(?:-[a-z-]+)?="([^"]+)"/g;
while ((hm = htmlKeyRe.exec(html))) usedKeys.add(hm[1]);
const missingKeys = Array.from(usedKeys).filter(function (k) { return !(k in I18N.zh) || !(k in I18N.en); }).sort();
assert(missingKeys.length === 0, '引用了字典中不存在的 i18n key：' + missingKeys.join(', '));

// 3) JS 硬编码中文扫描（core.js 排除 I18N 字典块；注释已剥离）
const bareCore = coreSrc.slice(0, dictStart) + coreSrc.slice(dictStart, dictEnd + 4).replace(/[^\r\n]/g, ' ') + coreSrc.slice(dictEnd + 4);
const hardcoded = [];
for (const f of jsFiles) {
  const clean = stripComments(f.name === 'core.js' ? bareCore : f.src);
  const lines = cjkLineNumbers(clean);
  if (lines.length) hardcoded.push(f.name + ' →\n    ' + lines.slice(0, 8).join('\n    '));
}
assert(hardcoded.length === 0,
  'gui/web/*.js 仍有中文硬编码（请迁移到 core.js I18N 并用 t()/tr() 引用）：\n  ' + hardcoded.join('\n  '));

// 3b) index.html 硬编码中文扫描：带 data-i18n 的 fallback 文本与 data-i18n-* 属性允许；
//     其它可见中文文本、中文 title/placeholder/aria-label 必须迁移。
{
  const htmlErrs = [];
  let lastOpen = '';
  const tokRe = /<[^>]*>|[^<]+/g;
  let tm;
  while ((tm = tokRe.exec(html))) {
    const tok = tm[0];
    if (tok.charAt(0) === '<') {
      if (/^<\//.test(tok)) continue;
      lastOpen = tok;
      const attrs = {};
      let am;
      const attrRe = /([a-zA-Z0-9-]+)="([^"]*)"/g;
      while ((am = attrRe.exec(tok))) attrs[am[1]] = am[2];
      if (CJK_RE.test(attrs.title || '') && !attrs['data-i18n-title']) htmlErrs.push('title="' + attrs.title + '" 缺少 data-i18n-title');
      if (CJK_RE.test(attrs.placeholder || '') && !attrs['data-i18n-ph']) htmlErrs.push('placeholder="' + attrs.placeholder + '" 缺少 data-i18n-ph');
      if (CJK_RE.test(attrs['aria-label'] || '') && !attrs['data-i18n-aria-label']) htmlErrs.push('aria-label="' + attrs['aria-label'] + '" 缺少 data-i18n-aria-label');
    } else if (CJK_RE.test(tok)) {
      if (!/data-i18n=/.test(lastOpen)) htmlErrs.push('可见中文文本 ' + JSON.stringify(tok.trim().slice(0, 60)) + ' 不在 data-i18n 元素内');
    }
  }
  assert(htmlErrs.length === 0, 'index.html 仍有未接入 i18n 的中文：' + htmlErrs.join('；'));
}

// 4) UIKit 健康卡定向断言：不得回退到英文硬编码标签
{
  const ui = stripComments(fs.readFileSync(path.join(WEB, 'ui-kit.js'), 'utf8'));
  assert(!/No disk data|Status: |used \/|\(no letter\)|Read corr |Write corr |Trend \(last /.test(ui),
    'ui-kit.js 健康卡/横幅不应包含硬编码英文标签（必须走 t()/tr()）');
}

console.log('PASS gui-i18n.js（zh/en 键一致 ' + zhKeys.length + ' 对；' + usedKeys.size + ' 个引用 key 均存在；JS/HTML 无残留硬编码中文；UIKit 健康卡无硬编码英文）');
