// test/quick-scan.js — v0.22 定向快速垃圾扫描（lib/quick-roots.js + engine --quick）
//
// 覆盖：
//   1) quick-roots.enumerate：合成 Users/Windows 树，只枚举存在且匹配规则锚点的垃圾根；
//      只读 AI 模型目录、Public profile、Temp-old、普通用户目录不得入选；maxRoots/maxProfiles 截断；
//   2) engine --quick 端到端：正常 schema 报告 + quick:true + quickScope + summary.roots=垃圾根 +
//      不做 MFT 概览预扫 + junk-temp 候选只来自枚举根；
//   3) 安全边界不放宽：quick 报告中的垃圾根可走 clean.validate；模型路径/普通目录被拒绝；
//   4) 边界：多根 / 无垃圾根明确报错；CLI --quick 为布尔开关不吞根。
'use strict';
require('./_isolate.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const quick = require('../lib/quick-roots.js');
const clean = require('../lib/clean.js');
const engine = require('../lib/engine.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
function low(p) { return String(p || '').toLowerCase(); }
function w(p, bytes) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(bytes, 0x41)); return p; }

(async function () {
  // 夹具放在用户目录上级（避免外层 AppData\Local\Temp 抢先命中用户临时目录规则）
  let base = null;
  const cands = [
    path.join(path.dirname(path.dirname(path.dirname(os.tmpdir()))), 'dsk-quick-scratch-' + process.pid + '-' + Date.now()),
    path.join(path.dirname(os.tmpdir()), 'dsk-quick-scratch-' + process.pid + '-' + Date.now()),
  ];
  for (const c of cands) {
    try { fs.mkdirSync(c, { recursive: true }); base = c; break; } catch (e) { /* try next */ }
  }
  if (!base) throw new Error('cannot create scratch dir');
  try {
    const root = path.join(base, 'vol');
    const home = path.join(root, 'Users', 'Alice');
    const exp = {
      temp: path.join(home, 'AppData', 'Local', 'Temp'),
      roamingTemp: path.join(home, 'AppData', 'Roaming', 'Temp'),
      pw: path.join(home, 'AppData', 'Local', 'ms-playwright'),
      pip: path.join(home, 'AppData', 'Local', 'pip', 'Cache'),
      uv: path.join(home, 'AppData', 'Local', 'uv', 'cache'),
      npm: path.join(home, 'AppData', 'Local', 'npm-cache'),
      d3d: path.join(home, 'AppData', 'Local', 'D3DSCache'),
      dx: path.join(home, 'AppData', 'Local', 'NVIDIA', 'DXCache'),
      opt: path.join(home, 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'OptGuideOnDeviceModel'),
      chromeCache: path.join(home, 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Cache'),
      chromeCode: path.join(home, 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Code Cache'),
      edgeCache: path.join(home, 'AppData', 'Local', 'Microsoft', 'Edge', 'User Data', 'Profile 1', 'Cache'),
      wtemp: path.join(root, 'Windows', 'Temp'),
      prefetch: path.join(root, 'Windows', 'Prefetch'),
      wu: path.join(root, 'Windows', 'SoftwareDistribution', 'Download'),
    };
    w(path.join(exp.temp, 'a.tmp'), 64);
    w(path.join(exp.roamingTemp, 'r.tmp'), 32);
    w(path.join(exp.pw, 'pw.bin'), 100);
    w(path.join(exp.pip, 'p.bin'), 80);
    w(path.join(exp.uv, 'u.dat'), 50);
    w(path.join(exp.npm, 'n.dat'), 40);
    w(path.join(exp.d3d, 'd.bin'), 30);
    w(path.join(exp.dx, 'x.bin'), 20);
    w(path.join(exp.opt, 'o.bin'), 70);
    w(path.join(exp.chromeCache, 'c.bin'), 110);
    w(path.join(exp.chromeCode, 'cc.bin'), 120);
    w(path.join(exp.edgeCache, 'e.bin'), 130);
    w(path.join(exp.wtemp, 'w.tmp'), 10);
    w(path.join(exp.prefetch, 'a.pf'), 5);
    w(path.join(exp.wu, 'u.cab'), 15);
    const negTmpOld = w(path.join(home, 'AppData', 'Local', 'Temp-old', 'x.bin'), 9);
    const negModel = w(path.join(home, '.ollama', 'models', 'm.gguf'), 200);
    const negPublic = w(path.join(root, 'Users', 'Public', 'AppData', 'Local', 'Temp', 'p.tmp'), 7);
    const negDocs = w(path.join(root, 'Users', 'Bob', 'Documents', 'doc.txt'), 1);

    // ---------------- 1) quick-roots 枚举 ----------------
    const en = quick.enumerate(root);
    assert(en.ok === true && en.profiles === 2, 'enumerate 应成功且统计 2 个 profile（Alice/Bob；跳过 Public）：' + JSON.stringify({ ok: en.ok, profiles: en.profiles }));
    const got = en.roots.map(low);
    for (const k of Object.keys(exp)) {
      assert(got.indexOf(low(exp[k])) >= 0, '枚举应包含 ' + k + '：' + exp[k] + ' → ' + JSON.stringify(en.roots));
    }
    assert(got.indexOf(low(path.dirname(negTmpOld))) < 0, 'Temp-old 目录不得被枚举');
    assert(got.indexOf(low(path.join(home, '.ollama', 'models'))) < 0 && got.every(function (p) { return p.indexOf('.ollama') < 0; }),
      '只读 AI 模型目录（.ollama\\models）不得进入 quick 垃圾根');
    assert(got.indexOf(low(path.dirname(negPublic))) < 0, 'Public profile 的 Temp 应被跳过');
    assert(got.indexOf(low(path.dirname(negDocs))) < 0, '普通用户目录不得被枚举');
    assert(new Set(got).size === got.length, '枚举结果不得重复');
    assert(en.truncated === false, '未超限不应标 truncated');

    // ---------------- 2) 上限保护 ----------------
    const enCap = quick.enumerate(root, { maxRoots: 3 });
    assert(enCap.ok && enCap.roots.length === 3 && enCap.truncated === true,
      'maxRoots 应截断并标 truncated：' + JSON.stringify({ n: enCap.roots.length, tr: enCap.truncated }));
    const enProf = quick.enumerate(root, { maxProfiles: 1 });
    assert(enProf.ok && enProf.profiles === 1 && enProf.truncated === true, 'maxProfiles 应截断并标 truncated');
    const enNo = quick.enumerate(path.join(base, 'nope'));
    assert(enNo.ok === false && /不存在或不是目录/.test(enNo.error || ''), '不存在的根应报错');

    // ---------------- 3) engine --quick 端到端 ----------------
    const repFile = path.join(base, 'quick-rep.json');
    const r = await engine.run(['--roots', root, '--suggest', '--quick', '--report', repFile]);
    assert(r && r.exitCode === 0, 'engine --quick 应成功 exit=0，实际 ' + JSON.stringify(r && r.exitCode) + ' ' + JSON.stringify(r && r.error));
    const rep = JSON.parse(fs.readFileSync(repFile, 'utf8'));
    assert(rep.quick === true, '报告应标记 quick:true');
    assert(rep.quickScope && rep.quickScope.rootsFound === en.roots.length && rep.quickScope.profiles === 2 && /定向快速垃圾扫描/.test(rep.quickScope.note || ''),
      '报告应带 quickScope（rootsFound/profiles/note）：' + JSON.stringify(rep.quickScope));
    const repRoots = (rep.summary.roots || []).map(low).sort();
    assert(JSON.stringify(repRoots) === JSON.stringify(en.roots.map(low).sort()),
      'summary.roots 应等于枚举出的垃圾根：' + JSON.stringify(rep.summary.roots).slice(0, 300));
    assert(rep.mftOverview === undefined && /MFT 概览预扫/.test(rep.mftSkippedReason || ''),
      'quick 模式不做 MFT 概览预扫：' + JSON.stringify(rep.mftSkippedReason));
    const jt = (rep.suggestions || []).find(function (s) { return s.type === 'junk-temp'; });
    assert(jt && Array.isArray(jt.paths), 'quick 报告应含 junk-temp 建议');
    const jtLow = jt.paths.map(low);
    for (const k of ['temp', 'roamingTemp']) {
      // *.tmp 走 EXT_JUNK 文件级记录（既有语义）：候选是 temp 根下的 .tmp 文件，而不是根目录本身
      assert(jtLow.some(function (p) { return p === low(exp[k]) || p.indexOf(low(exp[k]) + '\\') === 0; }),
        'junk-temp 候选应覆盖 ' + k + ' 下的条目：' + JSON.stringify(jt.paths).slice(0, 400));
    }
    for (const k of ['pw', 'pip', 'uv', 'npm', 'd3d', 'dx', 'opt', 'chromeCache', 'chromeCode', 'edgeCache']) {
      assert(jtLow.indexOf(low(exp[k])) >= 0, 'junk-temp 候选应含 ' + k + '：' + JSON.stringify(jt.paths).slice(0, 400));
    }
    assert(jtLow.indexOf(low(negTmpOld)) < 0 && jtLow.indexOf(low(negModel)) < 0, '负例路径不得进入 junk-temp 候选');

    // ---------------- 4) 安全边界不放宽 ----------------
    const v = clean.validate('junk-temp', [exp.temp], rep);
    assert(v.ok === true && v.paths.length === 1 && low(v.paths[0]) === low(exp.temp), 'quick 报告中的垃圾根应能通过 clean.validate：' + JSON.stringify(v));
    const vModel = clean.validate('junk-temp', [negModel], rep);
    assert(vModel.ok === false, '只读模型路径不得通过 clean.validate（guard/白名单）');
    const vDocs = clean.validate('junk-temp', [negDocs], rep);
    assert(vDocs.ok === false && /不在扫描范围|不在临时/.test(vDocs.error || ''), '非垃圾根路径应被拒绝：' + JSON.stringify(vDocs));

    // ---------------- 5) 参数边界 ----------------
    const rMulti = await engine.run(['--roots', root + ';' + root, '--quick', '--no-mft', '--report', path.join(base, 'r2.json')]);
    assert(rMulti && rMulti.exitCode === 1 && /仅需要一个扫描根/.test(rMulti.error || ''), '--quick 多根应报错：' + JSON.stringify(rMulti));
    const emptyRoot = path.join(base, 'emptyvol');
    fs.mkdirSync(emptyRoot, { recursive: true });
    const rNone = await engine.run(['--roots', emptyRoot, '--quick', '--no-mft', '--report', path.join(base, 'r3.json')]);
    assert(rNone && rNone.exitCode === 1 && /未发现任何垃圾根/.test(rNone.error || ''), '--quick 无垃圾根应报错：' + JSON.stringify(rNone));
  } finally {
    rmrf(base);
  }

  // ---------------- 6) CLI 解析 ----------------
  {
    const { parseOpts } = require('../lib/cli-args.js');
    const p = parseOpts(['scan', '--quick', 'C:\\', '--yes']);
    assert(p.flags.quick === true && p._.join('|') === 'scan|C:\\', '--quick 是布尔开关，不得吞掉扫描根：' + JSON.stringify(p));
  }

  console.log('PASS quick-scan.js');
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
