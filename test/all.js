// test/all.js - run every named suite and report summary
'use strict';
const fs = require('fs');
const { execFileSync } = require('child_process');
const path = require('path');
const homeGuard = require('./_home-guard.js');

// 固定清单（不做“文件存在就跳过”的隐式降级：评审指出静默 SKIP 会让 CI 假绿）。
// P1-14：清单来自 _suites.js 的求值数组（docs-consistency 也比对它），不再用正则
// 从源码文本提取——数组内注释/拼接都不能伪造"已注册"。
const suites = require('./_suites.js');
if (!Array.isArray(suites) || suites.some(function (x) { return typeof x !== 'string' || !x; })) {
  console.error('FAIL test/_suites.js 必须导出非空字符串数组');
  process.exit(1);
}

let failed = 0;
const results = [];
// 三个 T1 自检（静态 + 运行期探针 + 真实状态目录哈希）也计入总数，避免分母脱节
const TOTAL = suites.length + 3;

// ---- T1 前置自检 A：每个套件都必须隔离状态目录 ----
// 曾经 15 个套件里有 12 个直接读写**用户真实的** ~/.disk-clean/：报告被覆盖成测试树的结果、
// 审计日志被污染（审计是"工具到底动过什么"的证据）、测试文件被真的丢进用户回收站。
// 修完之后必须防止**将来新增的套件**又忘记隔离，所以这条检查放在 runner 里：漏一个就整体失败。
// 接受两种写法：require('./_isolate.js')（推荐），或套件自己设置 USERPROFILE/HOME（历史实现）。
// 先剥掉注释再匹配：旧实现直接在原文上跑正则，于是"注释里写一句 _isolate"就能通过自检。
const OWN_ISOLATION = /require\(['"]\.\/_isolate\.js['"]\)|process\.env\.USERPROFILE\s*=|TMP_HOME/;
{
  const files = fs.readdirSync(__dirname).filter(function (f) {
    return f.endsWith('.js') && f !== 'all.js' && f.charAt(0) !== '_';
  });
  const stripJsComments = require('./_source.js').stripJsComments;
  const unprotected = files.filter(function (f) {
    return !OWN_ISOLATION.test(stripJsComments(fs.readFileSync(path.join(__dirname, f), 'utf8')));
  });
  if (unprotected.length) {
    failed++;
    console.log('FAIL 状态目录隔离自检：这些套件没有隔离 ~/.disk-clean' +
      '（在顶部加一行 require(\'./_isolate.js\')）：' + unprotected.join(', '));
  } else {
    console.log('PASS 状态目录隔离自检（' + files.length + ' 个套件全部隔离）');
  }
}

// ---- T1 前置自检 B：记录真实 ~/.disk-clean 的指纹 ----
// 这是第二层防线。静态检查管"有没有写隔离代码"，这里管"结果上到底有没有被碰过"——
// 例如某个库在加载时就把文件写到真实 HOME，或者某套件绕过了 os.homedir() 自己拼路径。
const guardBefore = homeGuard.snapshot();

// ---- T1 运行期隔离探针（P1-14）----
// 上面的静态正则只是快速预检；真正的保证来自运行期：_isolate.js / 自带隔离的套件在
// 设置临时 HOME 后向 DSK_T1_PROBE 指向的文件追加一条 {suite, home} 记录（test/_probe.js）。
// 子进程退出后核对：该套件确有记录，且记录的 home 不是真实 HOME。
const os = require('os');
const PROBE = path.join(os.tmpdir(), 'dsk-t1-probe-' + process.pid + '-' + Date.now() + '.jsonl');
try { fs.writeFileSync(PROBE, ''); } catch (e) { /* 写不了下面会报缺记录 */ }
function normPath(p) { return path.resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase(); }
const realHomeNorm = normPath(os.homedir());
function probeRecords(suiteName) {
  let lines = [];
  try { lines = fs.readFileSync(PROBE, 'utf8').split('\n').filter(Boolean); } catch (e) { lines = []; }
  const recs = [];
  for (const l of lines) {
    try { const r = JSON.parse(l); if (r && r.suite === suiteName) recs.push(r); } catch (e) { /* ignore */ }
  }
  return recs;
}
const probeBad = [];

for (const s of suites) {
  try {
    // process.execPath 而不是裸 'node'：wharf job 等受限 PATH 下没有 node 也能跑。
    const out = execFileSync(process.execPath, [path.join(__dirname, s)], {
      encoding: 'utf8', timeout: 300000, windowsHide: true,
      env: Object.assign({}, process.env, { DSK_T1_PROBE: PROBE }),
    });
    results.push({ name: s, ok: true, out: out.trim() });
    console.log('PASS ' + s);
  } catch (e) {
    failed++;
    const msg = (e.stdout || '') + (e.stderr || '') + (e.message || '');
    results.push({ name: s, ok: false, out: msg });
    console.log('FAIL ' + s + '\n' + msg);
  }
  const recs = probeRecords(s);
  const stateDirNorm = normPath(homeGuard.stateDir());
  const isolatedOk = recs.some(function (r) {
    const h = normPath(r.home);
    if (!h || h === realHomeNorm) return false;
    // 隔离 HOME 不能就是真实状态目录、也不能包含真实状态目录（祖先）或在其中。
    if (h === stateDirNorm) return false;
    if (stateDirNorm.indexOf(h + path.sep) === 0) return false;
    if (h.indexOf(stateDirNorm + path.sep) === 0) return false;
    // 允许位于真实 HOME 下的独立临时目录：wharf test 把 TMP/TEMP 重定向到
    // ~/.wharf/projects/<id>/tmp（在真实 HOME 下），本地 Windows 的 os.tmpdir() 同样在
    // 真实 HOME 下（旧判据只在 8.3 短名 ADMINI~1 与长名 Administrator 不等时碰巧通过）。
    return true;
  });
  if (!isolatedOk) probeBad.push(s);
}
if (probeBad.length) {
  failed++;
  console.log('FAIL T1 运行期隔离探针：这些套件没有记录隔离 HOME（或记录的是真实 HOME）：' + probeBad.join(', ') +
    '。修法：在套件顶部 require(\'./_isolate.js\')；自带隔离的套件在设置临时 HOME 后调用 require(\'./_probe.js\')(home)。');
} else {
  console.log('PASS T1 运行期隔离探针（' + suites.length + ' 个套件均在临时 HOME 下运行）');
}
try { fs.unlinkSync(PROBE); } catch (e) { /* ignore */ }
// ---- T1 后置自检：真实状态目录必须与跑测试之前一模一样 ----
{
  const d = homeGuard.diff(guardBefore, homeGuard.snapshot());
  if (d.clean) {
    console.log('PASS 真实状态目录未被改动（' + homeGuard.stateDir() + '）');
  } else {
    failed++;
    const all = d.added.concat(d.changed, d.removed);
    const cls = homeGuard.classify(all);
    console.log('FAIL 测试运行期间，用户真实的状态目录发生了变化 ' + homeGuard.stateDir());
    if (d.added.length) console.log('  新增：' + d.added.join(', '));
    if (d.changed.length) console.log('  被改：' + d.changed.join(', '));
    if (d.removed.length) console.log('  被删：' + d.removed.join(', '));
    // 只给判断依据，不代替人下结论。旧写法直接断言"这说明有套件绕过了隔离"，
    // 而那次失败只出现一次、之后反复运行都不复现，变化的却是 health*.json。
    // 报告一个无法证明的结论比不报告更糟：它把排查引向错误方向。
    if (cls.externalLike.length) {
      console.log('  ⚠ 这些更像是"本工具被真的使用了"产生的，而不是测试：' + cls.externalLike.join(', '));
      console.log('     （GUI 启动、健康检查、定时任务、人工发布都会写它们；测试通常不碰）');
    }
    if (cls.testLike.length) {
      console.log('  ⚠ 这些是引擎在测试过程中会写的文件：' + cls.testLike.join(', ') +
        ' —— 若重跑仍出现，基本可确认是某个套件漏了隔离');
    }
    console.log('  排查顺序：① 单独重跑 node test/all.js 看是否复现；');
    console.log('           ② 不复现 → 确认期间是否有外部程序在使用本工具（GUI / 定时任务）；');
    console.log('           ③ 复现 → 按上面的文件名定位到具体套件。');
    console.log('  无论哪种原因都不要放宽这条断言：它是"测试绝不碰用户数据"的最后一道守卫。');
  }
}

console.log('\n==== SUMMARY: ' + (TOTAL - failed) + '/' + TOTAL + ' passed ====');
// 机器可读汇总行（v0.7.3）：wharf 验证链要能证明"跑了多少、过了多少"，
// 而不是只看退出码 0。本项目的 runner 是自研的，framework 用 gate：
//   evaluated N —— 实际评估的套件数（分母）
//   blocker   N —— 失败数（>0 时 wharf 判 E_TEST_FAILURES）
// 人类可读的 SUMMARY 行保留在上面，两者不冲突。
console.log('evaluated: ' + TOTAL + '  blocker: ' + failed);
if (failed > 0) process.exit(1);
