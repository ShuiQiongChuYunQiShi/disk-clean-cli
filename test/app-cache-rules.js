// test/app-cache-rules.js — v0.13 应用缓存规则包
//
// 覆盖：
//   1) 每条新 JUNK_RULES 的正例（精确段名命中 + junkRootFor 根目录）；
//   2) 反例（Downloads 下 uv\cache、Chrome 程序目录、近似段名、ProgramData 下 LGHUB/NVIDIA
//      更新包——guard 保护，刻意不纳入可清理规则）；
//   3) JUNK_TEMP_LABELS 与 JUNK_RULES 的一致性（防止新增规则忘进 junk-temp 白名单）；
//   4) 隔离合成树扫描：junk-temp 建议含新 label 与根目录；负例路径不出现；
//   5) clean --older-than 对非 temp 段命名的缓存根（OptGuideOnDeviceModel）可用：
//      展开项在「白名单根目录之下」应放行（v0.13 clean.js 修复），新文件仍被排除。
'use strict';
require('./_isolate.js');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const rules = require('../lib/rules.js');
const clean = require('../lib/clean.js');
const engine = require('../lib/engine.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
function low(p) { return String(p || '').toLowerCase(); }
function segsOf(p) { return low(p).replace(/^[a-z]:[\\/]/, '').split(/[\\/]+/).filter(Boolean); }
function labelOf(p) {
  const segs = segsOf(p);
  for (const r of rules.JUNK_RULES) if (r.match(segs)) return r.label;
  return null;
}

function backdate(paths, daysAgo) {
  const list = paths.filter(function (p) { return fs.existsSync(p); });
  if (!list.length) return;
  const lines = list.map(function (p) {
    const q = String(p).replace(/'/g, "''");
    return "$i = Get-Item -LiteralPath '" + q + "' -Force; $i.CreationTime = (Get-Date).AddDays(-" + daysAgo + "); $i.LastWriteTime = (Get-Date).AddDays(-" + daysAgo + ");";
  }).join(' ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lines], { encoding: 'utf8', timeout: 120000, windowsHide: true });
  if (r.status !== 0) throw new Error('backdate failed: ' + String((r.stderr || r.stdout || '')).slice(0, 200));
}

(async function () {
  // ---------------- 1) 正例 ----------------
  const NEW_LABELS = ['Chrome 本地模型', 'DirectX 着色器缓存', 'NVIDIA 着色器缓存', 'uv 缓存', 'npm 缓存',
    'Playwright 浏览器缓存', 'pip 缓存', 'PyTorch 缓存'];
  const positives = [
    ['C:\\Users\\X\\AppData\\Local\\Google\\Chrome\\User Data\\OptGuideOnDeviceModel\\2025.8.8.1141', 'Chrome 本地模型'],
    ['C:\\Users\\X\\AppData\\Local\\D3DSCache\\abc', 'DirectX 着色器缓存'],
    ['C:\\Users\\X\\AppData\\Local\\NVIDIA\\DXCache', 'NVIDIA 着色器缓存'],
    ['C:\\Users\\X\\AppData\\LocalLow\\NVIDIA\\PerDriverVersion\\DXCache', 'NVIDIA 着色器缓存'],
    ['C:\\Users\\X\\AppData\\Local\\uv\\cache\\archive-v0\\abc', 'uv 缓存'],
    ['C:\\Users\\X\\AppData\\Local\\npm-cache\\_cacache', 'npm 缓存'],
    ['C:\\Users\\X\\AppData\\Local\\ms-playwright\\chromium-1234', 'Playwright 浏览器缓存'],
    ['C:\\Users\\X\\AppData\\Local\\pip\\Cache\\http', 'pip 缓存'],
    ['C:\\Users\\X\\.cache\\torch\\hub\\checkpoints\\a.pt', 'PyTorch 缓存'],
  ];
  for (const [p, want] of positives) {
    assert(labelOf(p) === want, '正例应命中 ' + want + '：' + p + ' → ' + labelOf(p));
  }

  // ---------------- 2) 反例 ----------------
  const negatives = [
    'C:\\Users\\X\\Downloads\\uv\\cache\\pkg',                       // 无 appdata 段：用户下载区不得误伤
    'C:\\Users\\X\\AppData\\Local\\uv\\cache-old\\x',                // 段名必须精确等于 cache
    'C:\\Users\\X\\AppData\\Local\\uv\\backup\\x',                   // 无 cache 段
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',   // Chrome 程序目录
    'C:\\Users\\X\\AppData\\Local\\npm-cache-backup\\x',             // 不是 npm-cache 精确段
    'C:\\Users\\X\\AppData\\Local\\NVIDIA\\SomeCache\\x',            // nvidia 但无 dxcache 段
    'C:\\Users\\X\\AppData\\Local\\D3DSCacheBackup\\x',              // 精确段不匹配
    'C:\\ProgramData\\LGHUB\\cache',                                 // guard 保护 ProgramData：刻意不纳入
    'C:\\ProgramData\\NVIDIA Corporation\\NVIDIA app\\UpdateFramework\\ota-artifacts',
    // v0.20：开发缓存只认标准位置；AI 模型缓存（.ollama/.cache/huggingface/.lmstudio）只读，不进垃圾规则
    'D:\\projects\\ms-playwright\\x',
    'D:\\backup\\.cache\\torch\\hub\\x',
    'C:\\Users\\X\\Downloads\\pip\\Cache\\x',
    'C:\\Users\\X\\AppData\\Local\\pip\\Cache-old\\x',
    'C:\\Users\\X\\.ollama\\models\\x',
    'C:\\Users\\X\\Downloads\\.ollama\\models\\x',
    'C:\\Users\\X\\.cache\\huggingface\\hub\\x',
    'C:\\Users\\X\\.lmstudio\\models\\x',
  ];
  for (const p of negatives) {
    assert(labelOf(p) === null, '反例不得命中任何垃圾规则：' + p + ' → ' + labelOf(p));
  }
  // 原有浏览器缓存规则仍优先：Default\Cache 仍是「浏览器缓存」，不被新规则抢走
  assert(labelOf('C:\\Users\\X\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache') === '浏览器缓存',
    'Default\\Cache 仍应归浏览器缓存');

  // junkRootFor 根目录（最浅命中前缀）
  const rootCases = [
    ['C:\\Users\\X\\AppData\\Local\\Google\\Chrome\\User Data\\OptGuideOnDeviceModel\\v1', 'optguideondevicemodel'],
    ['C:\\Users\\X\\AppData\\Local\\D3DSCache\\abc', 'd3dscache'],
    ['C:\\Users\\X\\AppData\\Local\\NVIDIA\\DXCache', 'dxcache'],
    ['C:\\Users\\X\\AppData\\Local\\uv\\cache\\archive-v0', 'cache'],
    ['C:\\Users\\X\\AppData\\Local\\npm-cache\\_cacache', 'npm-cache'],
    ['C:\\Users\\X\\AppData\\Local\\ms-playwright\\chromium-1', 'ms-playwright'],
    ['C:\\Users\\X\\AppData\\Local\\pip\\Cache\\http', 'cache'],
    ['C:\\Users\\X\\.cache\\torch\\hub\\checkpoints', 'hub'],
  ];
  for (const [p, lastSeg] of rootCases) {
    const jr = rules.junkRootFor(segsOf(p));
    assert(jr && jr.segs[jr.segs.length - 1] === lastSeg, 'junkRootFor 根目录末段应为 ' + lastSeg + '：' + p + ' → ' + JSON.stringify(jr));
  }

  // ---------------- 2b) 位置锚 + Edge（P1-4） ----------------
  {
    // 反例：同名段出现在项目/备份/普通数据目录等非标准位置，不得命中任何垃圾规则
    for (const p of [
      'D:\\projects\\d3dscache\\Data',
      'D:\\backup\\appdata\\npm-cache',
      'D:\\projects\\uv\\cache\\x',
      'E:\\data\\windows\\temp\\x',
      'D:\\work\\chrome\\optguideondevicemodel',
      'D:\\games\\nvidia\\dxcache',
      'D:\\backup\\temp\\x',
    ]) {
      assert(labelOf(p) === null, '项目/备份等非标准位置的同名段不得命中任何垃圾规则：' + p + ' → ' + labelOf(p));
    }
    // 正例：标准 Edge 缓存与系统位置
    const sysPos = [
      ['C:\\Users\\X\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache', '浏览器缓存'],
      ['C:\\Users\\X\\AppData\\Local\\Microsoft\\Edge\\User Data\\Profile 1\\Code Cache', '浏览器缓存'],
      ['C:\\Windows\\Temp\\x', 'Windows 临时'],
      ['C:\\Windows\\Prefetch\\a.pf', 'Windows 预读取'],
      ['C:\\Windows\\SoftwareDistribution\\Download\\x', 'Windows 更新缓存'],
      ['C:\\$Recycle.Bin\\S-1-5-21-1', '回收站'],
      ['C:\\Windows.old\\Windows', 'Windows.old'],
    ];
    for (const [p, want] of sysPos) {
      assert(labelOf(p) === want, '标准位置正例应命中 ' + want + '：' + p + ' → ' + labelOf(p));
    }
    // Edge 缓存根目录应与 Chrome 一致（最浅前缀到 Cache）
    const edgeRoot = rules.junkRootFor(segsOf('C:\\Users\\X\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache\\Cache_Data'));
    assert(edgeRoot && edgeRoot.label === '浏览器缓存' && edgeRoot.segs[edgeRoot.segs.length - 1] === 'cache',
      'Edge 缓存 junkRootFor 根应为 Cache：' + JSON.stringify(edgeRoot));
    // 用户临时目录锚定：只认 AppData\(Local|Roaming|LocalLow) 下紧邻的 temp 段
    assert(labelOf('C:\\Users\\X\\AppData\\Local\\Temp\\sop\\deep') === '用户临时目录', '标准用户临时目录应命中');
    assert(labelOf('C:\\Users\\X\\AppData\\Local\\foo\\temp\\x') === null, 'AppData 下但非紧邻的 temp 段不得命中用户临时目录');
  }

  // ---------------- 2c) v0.20 只读清单（READONLY_RULES；永不进清理） ----------------
  {
    for (const r of rules.READONLY_RULES) {
      assert(!rules.JUNK_RULES.some(function (x) { return x.label === r.label; }), '只读清单 label 不得同时是垃圾规则：' + r.label);
      assert(rules.JUNK_TEMP_LABELS.indexOf(r.label) < 0, '只读清单 label 不得进入 JUNK_TEMP_LABELS：' + r.label);
    }
    const roCases = [
      ['C:\\Users\\X\\.ollama\\models\\blobs\\sha256-abc', 'bin', 'Ollama 模型'],
      ['C:\\Users\\X\\.cache\\huggingface\\hub\\models--a--b', 'json', 'HuggingFace 模型缓存'],
      ['C:\\Users\\X\\.lmstudio\\models\\publisher\\m\\m.gguf', 'gguf', 'LM Studio 模型'],
      ['C:\\Users\\X\\AppData\\Local\\Packages\\CanonicalGroupLimited.Ubuntu_79rhkp1fndgsc\\LocalState', 'vhdx', 'WSL/Docker 虚拟磁盘'],
      ['C:\\Users\\X\\AppData\\Local\\Docker\\wsl\\data', 'vhdx', 'WSL/Docker 虚拟磁盘'],
      ['C:\\Users\\X\\AppData\\Local\\Docker\\wsl\\disk', 'vhdx', 'WSL/Docker 虚拟磁盘'],
      ['C:\\ProgramData\\NVIDIA Corporation\\NVIDIA App\\UpdateFramework\\ota-artifacts\\grd', 'bin', 'NVIDIA 更新缓存'],
      ['C:\\ProgramData\\LGHUB\\depots\\1.2.3', 'bin', 'Logitech G HUB 资源缓存'],
      ['C:\\ProgramData\\Package Cache\\{abc}', 'cab', '安装器包缓存'],
    ];
    for (const [p, ext, want] of roCases) {
      const ro = rules.readonlyFor(segsOf(p), ext || '');
      assert(ro && ro.label === want, '只读清单应命中 ' + want + '：' + p + ' → ' + JSON.stringify(ro));
    }
    const vhd = rules.readonlyFor(segsOf('C:\\Users\\X\\AppData\\Local\\Docker\\wsl\\data'), 'vhdx');
    assert(vhd && vhd.fileLevel === true, 'vhdx 规则应标 fileLevel（记文件本身）');
    const nv = rules.readonlyFor(segsOf('C:\\ProgramData\\NVIDIA Corporation\\NVIDIA App\\UpdateFramework\\ota-artifacts\\grd'), 'bin');
    assert(nv && nv.prefixLen === 5, 'NVIDIA ota-artifacts 根前缀应为 5 段：' + JSON.stringify(nv));
    // 反例：无 users 链 / 备份盘 / 非 vhdx 文件不得命中只读清单
    for (const p of ['D:\\work\\.ollama\\models\\x', 'D:\\backup\\.cache\\torch\\hub\\x', 'C:\\Users\\X\\Downloads\\.ollama\\models\\x',
      'C:\\Users\\X\\AppData\\Local\\Docker\\wsl\\data\\notes.txt']) {
      assert(rules.readonlyFor(segsOf(p), p.endsWith('.txt') ? 'txt' : '') === null,
        '只读清单反例不得命中：' + p + ' → ' + JSON.stringify(rules.readonlyFor(segsOf(p), p.endsWith('.txt') ? 'txt' : '')));
    }
    assert(rules.inUserHomeSub(segsOf('C:\\Users\\X\\.cache\\torch\\hub'), ['.cache', 'torch', 'hub']) === true, 'inUserHomeSub 正例');
    assert(rules.inUserHomeSub(segsOf('D:\\backup\\.cache\\torch\\hub'), ['.cache', 'torch', 'hub']) === false, 'inUserHomeSub 无 users 链 → false');
  }

  // ---------------- 3) JUNK_TEMP_LABELS 一致性 ----------------
  const ruleLabels = new Set(rules.JUNK_RULES.map(function (r) { return r.label; }));
  for (const l of rules.JUNK_TEMP_LABELS) assert(ruleLabels.has(l), 'JUNK_TEMP_LABELS 的 label 必须存在于 JUNK_RULES：' + l);
  for (const l of NEW_LABELS) assert(rules.JUNK_TEMP_LABELS.indexOf(l) >= 0, '新规则 label 必须进入 JUNK_TEMP_LABELS：' + l);

  // ---------------- 4) 合成树扫描（夹具在 tmpdir 上级，避免外层 AppData\Local\Temp 抢命中） ----------------
  // 夹具根不能含 appdata 段：_isolate 的 HOME/tmpdir 都在 AppData 下，祖先段会进入 scan 的 segs，
  // 让「Downloads\uv\cache」被外层 appdata 带成命中的 uv 缓存。优先用用户目录（tmpdir 往上三层）。
  let tmp = null;
  const cands = [
    path.join(path.dirname(path.dirname(path.dirname(os.tmpdir()))), 'dsk-appcache-scratch-' + process.pid + '-' + Date.now()),
    path.join(path.dirname(os.tmpdir()), 'dsk-appcache-scratch-' + process.pid + '-' + Date.now()),
  ];
  for (const c of cands) {
    try { fs.mkdirSync(c, { recursive: true }); tmp = c; break; } catch (e) { /* try next */ }
  }
  if (!tmp) tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-appcache-'));
  try {
    const tree = path.join(tmp, 'tree');
    const optRoot = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'OptGuideOnDeviceModel');
    const optSub = path.join(optRoot, 'v1');
    const d3dRoot = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'D3DSCache');
    const dxRoot = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'NVIDIA', 'DXCache');
    const uvRoot = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'uv', 'cache');
    const uvSub = path.join(uvRoot, 'archive-v0');
    const npmRoot = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'npm-cache');
    const npmSub = path.join(npmRoot, '_cacache');
    const dlUv = path.join(tree, 'Users', 'X', 'Downloads', 'uv', 'cache');
    // v0.20：开发缓存 + 只读清单夹具（AI 模型 / Docker vhdx）
    const pwRoot = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'ms-playwright');
    const pipRoot = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'pip', 'Cache');
    const torchRoot = path.join(tree, 'Users', 'X', '.cache', 'torch', 'hub');
    const ollamaRoot = path.join(tree, 'Users', 'X', '.ollama', 'models');
    const hfRoot = path.join(tree, 'Users', 'X', '.cache', 'huggingface', 'hub');
    const lmsRoot = path.join(tree, 'Users', 'X', '.lmstudio', 'models');
    const vhdDir = path.join(tree, 'Users', 'X', 'AppData', 'Local', 'Docker', 'wsl', 'data');
    const vhdFile = path.join(vhdDir, 'ext4.vhdx');
    for (const d of [optSub, d3dRoot, dxRoot, uvSub, npmSub, dlUv, pwRoot, pipRoot, torchRoot, ollamaRoot, hfRoot, lmsRoot, vhdDir]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(optSub, 'weights.bin'), Buffer.alloc(300, 'a'));
    fs.writeFileSync(path.join(d3dRoot, 'a.bin'), Buffer.alloc(200, 'b'));
    fs.writeFileSync(path.join(dxRoot, 'b.nvph'), Buffer.alloc(150, 'c'));
    fs.writeFileSync(path.join(uvSub, 'u.dat'), Buffer.alloc(120, 'd'));
    fs.writeFileSync(path.join(npmSub, 'n.dat'), Buffer.alloc(110, 'e'));
    fs.writeFileSync(path.join(dlUv, 'keep.dat'), Buffer.alloc(99, 'f'));
    fs.writeFileSync(path.join(pwRoot, 'pw.bin'), Buffer.alloc(130, 'p'));
    fs.writeFileSync(path.join(pipRoot, 'p.dat'), Buffer.alloc(140, 'q'));
    fs.writeFileSync(path.join(torchRoot, 't.pt'), Buffer.alloc(160, 'r'));
    fs.writeFileSync(path.join(ollamaRoot, 'm.gguf'), Buffer.alloc(500, 's'));
    fs.writeFileSync(path.join(hfRoot, 'hf.bin'), Buffer.alloc(600, 't'));
    fs.writeFileSync(path.join(lmsRoot, 'lm.gguf'), Buffer.alloc(700, 'u'));
    fs.writeFileSync(vhdFile, Buffer.alloc(800, 'v'));

    const repFile = path.join(tmp, 'rep.json');
    const r = await engine.run(['--roots', tree, '--suggest', '--report', repFile]);
    assert(r && r.exitCode === 0, 'scan 应成功，实际 ' + JSON.stringify(r && r.exitCode));
    const rep = JSON.parse(fs.readFileSync(repFile, 'utf8'));
    const jt = (rep.suggestions || []).find(function (s) { return s.type === 'junk-temp'; });
    assert(jt && Array.isArray(jt.items), 'junk-temp 建议应存在');
    const itemByLabel = {};
    for (const it of jt.items) itemByLabel[it.label] = it.bytes;
    assert(itemByLabel['Chrome 本地模型'] === 300, 'Chrome 本地模型 bytes 应为 300，实际 ' + JSON.stringify(itemByLabel));
    assert(itemByLabel['DirectX 着色器缓存'] === 200, 'DirectX 着色器缓存 bytes 应为 200');
    assert(itemByLabel['NVIDIA 着色器缓存'] === 150, 'NVIDIA 着色器缓存 bytes 应为 150');
    assert(itemByLabel['uv 缓存'] === 120, 'uv 缓存 bytes 应为 120（不得包含 Downloads 的 99）');
    assert(itemByLabel['npm 缓存'] === 110, 'npm 缓存 bytes 应为 110');
    // P1-6：junk-temp.pathItems 按根累计字节（与 clean.validate estBytes 同源）
    const pib = {};
    for (const pi of (jt.pathItems || [])) pib[low(pi.path)] = pi.bytes;
    for (const pair of [[optRoot, 300], [d3dRoot, 200], [dxRoot, 150], [uvRoot, 120], [npmRoot, 110]]) {
      assert(pib[low(pair[0])] === pair[1], 'junk-temp.pathItems 应按根累计字节 ' + pair[1] + '：' + pair[0] + ' → ' + JSON.stringify(pib));
    }
    const jtLow = (jt.paths || []).map(low);
    for (const root of [optRoot, d3dRoot, dxRoot, uvRoot, npmRoot]) {
      assert(jtLow.indexOf(low(root)) >= 0, 'junk-temp 候选应含根目录 ' + root + '，实际 ' + JSON.stringify(jt.paths));
    }
    assert(jtLow.indexOf(low(dlUv)) < 0, 'Downloads 下的 uv\\cache 不得进入 junk-temp 候选');
    assert(jtLow.indexOf(low(optSub)) < 0 && jtLow.indexOf(low(npmSub)) < 0, '不应记录采样的深层子目录');

    // ---------------- 4b) v0.20 开发缓存 + 只读清单（manual-cleanup） ----------------
    assert(itemByLabel['Playwright 浏览器缓存'] === 130 && itemByLabel['pip 缓存'] === 140 && itemByLabel['PyTorch 缓存'] === 160,
      'v0.20 开发缓存字节应正确：' + JSON.stringify(itemByLabel));
    for (const pair of [[pwRoot, 130], [pipRoot, 140], [torchRoot, 160]]) {
      assert(pib[low(pair[0])] === pair[1], 'v0.20 pathItems 应按根累计字节：' + pair[0] + ' → ' + JSON.stringify(pib));
      assert(jtLow.indexOf(low(pair[0])) >= 0, 'v0.20 junk-temp 候选应含新缓存根：' + pair[0]);
    }
    const mc = (rep.suggestions || []).find(function (s) { return s.type === 'manual-cleanup'; });
    assert(mc && Array.isArray(mc.items) && mc.items.length >= 4,
      '报告应含 manual-cleanup 只读清单：' + JSON.stringify(mc && mc.items && mc.items.map(function (x) { return x.label; })));
    const mcBy = {};
    for (const it of mc.items) mcBy[it.label] = it;
    assert(mcBy['Ollama 模型'] && mcBy['Ollama 模型'].bytes === 500 && low(mcBy['Ollama 模型'].paths[0]) === low(ollamaRoot),
      'Ollama 只读项应以 models 根聚合：' + JSON.stringify(mcBy['Ollama 模型']));
    assert(mcBy['HuggingFace 模型缓存'] && mcBy['HuggingFace 模型缓存'].bytes === 600 && low(mcBy['HuggingFace 模型缓存'].paths[0]) === low(hfRoot),
      'HF 缓存只读项 bytes=600：' + JSON.stringify(mcBy['HuggingFace 模型缓存']));
    assert(mcBy['LM Studio 模型'] && mcBy['LM Studio 模型'].bytes === 700 && low(mcBy['LM Studio 模型'].paths[0]) === low(lmsRoot),
      'LM Studio 只读项 bytes=700：' + JSON.stringify(mcBy['LM Studio 模型']));
    assert(mcBy['WSL/Docker 虚拟磁盘'] && mcBy['WSL/Docker 虚拟磁盘'].bytes === 800 && low(mcBy['WSL/Docker 虚拟磁盘'].paths[0]) === low(vhdFile),
      'vhdx 只读项应记文件本身：' + JSON.stringify(mcBy['WSL/Docker 虚拟磁盘']));
    for (const p of [ollamaRoot, hfRoot, lmsRoot, vhdFile]) {
      assert(jtLow.indexOf(low(p)) < 0, '只读清单路径不得进入 junk-temp 候选：' + p);
    }
    const badManual = clean.validate('manual-cleanup', [ollamaRoot], rep);
    assert(!badManual.ok && /未知清理类型/.test(badManual.error), 'clean 不接受 manual-cleanup 类型（只读）');
    const jtCand = clean.pathsFromReport('junk-temp', rep);
    assert(jtCand.every(function (p) { return [ollamaRoot, hfRoot, lmsRoot, vhdFile, vhdDir].indexOf(p) < 0; }),
      'pathsFromReport 不应提取只读清单路径');
    const md = fs.readFileSync(repFile.replace(/\.json$/i, '.md'), 'utf8');
    assert(md.indexOf('手动处理清单') >= 0 && md.indexOf('Ollama 模型') >= 0 && md.indexOf('ollama rm') >= 0 && md.indexOf('虚拟磁盘') >= 0,
      'Markdown 应渲染 manual-cleanup 只读清单（类别/大小/示例路径/建议）');
    assert((md.indexOf('估算大小（非实际可释放）') >= 0 && md.indexOf('不是实际可释放量') >= 0) ||
      (md.indexOf('Est. size (not actual freed)') >= 0 && md.indexOf('not actual freed space') >= 0),
      'Markdown 摘要表头/说明应为「估算大小（非实际可释放）」（或英文对应，随宿主语言，v0.39.0）');
    const htmlRep = require('../lib/reporthtml.js').render(rep, {});
    assert(htmlRep.indexOf('估算大小（非实际可释放）') >= 0 && htmlRep.indexOf('不是实际可释放量') >= 0,
      'HTML 报告摘要表头/说明应为「估算大小（非实际可释放）」（v0.39.0）');
    const es = require('../lib/report.js').executiveSummary(rep).find(function (x) { return x.type === 'manual-cleanup'; });
    assert(es && es.action === 'review', 'execSummary 中 manual-cleanup 应为 review（人工确认）');
    assert(mc.risk === 'unknown', 'manual-cleanup 是只读提示，risk 必须为 unknown 而非 low，实际 ' + mc.risk);
    assert(es && es.risk === 'unknown', 'execSummary 中 manual-cleanup 的 risk 应为 unknown，实际 ' + (es && es.risk));

    // ---------------- 5) clean --older-than：非 temp 段命名的缓存根（OptGuideOnDeviceModel） ----------------
    // 只回拨 v1 及 files/weights.bin（optRoot 保持「新」），让展开走到「直接子项」这一层，
    // 从而真正覆盖 underWhitelisted 分支（子项不在白名单精确集合里、也无 temp 段）。
    backdate([path.join(optSub, 'weights.bin'), optSub], 3);
    const jrep = {
      summary: { excludes: [], roots: [tree] },
      suggestions: [{ type: 'junk-temp', estBytes: 500, items: [{ label: 'Chrome 本地模型', bytes: 300, count: 1 }, { label: 'DirectX 着色器缓存', bytes: 200, count: 1 }], paths: [optRoot, d3dRoot] }],
      emptyDirSample: [],
    };
    const v1 = clean.validate('junk-temp', [optRoot], jrep, { olderThan: '1d' });
    assert(v1.ok && v1.paths.length === 1 && low(v1.paths[0]) === low(optSub),
      '非 temp 段缓存根的年龄展开应放行（子项在 whitelist 根之下）：' + JSON.stringify(v1));
    assert(v1.estBytes === 300, 'OptGuide 展开 estBytes 应为 300，实际 ' + v1.estBytes);
    const v2 = clean.validate('junk-temp', [d3dRoot], jrep, { olderThan: '1d' });
    assert(!v2.ok && /没有超过指定年龄/.test(v2.error), '新文件（未超龄）不应成为候选：' + JSON.stringify(v2));
    const v3 = clean.validate('junk-temp', [optRoot], jrep);
    assert(v3.ok && v3.paths.length === 1 && low(v3.paths[0]) === low(optRoot), '不带 olderThan 时保持整根候选');
  } finally {
    rmrf(tmp);
  }

  console.log('PASS app-cache-rules.js');
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
