// test/clean-safety.js - 清理安全闸门测试（lib/clean.js validate/execute + lib/guard.js）
//
// 真实删除（真的往回收站丢文件）默认跳过，需显式 DSK_TEST_REAL_DELETE=1 才执行——
// 评审指出旧版会在任何 `npm test` 里真删用户文件，测试不应有破坏性副作用。
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const path = require('path');
const fs = require('fs');
const os = require('os');
const clean = require('../lib/clean.js');
const guard = require('../lib/guard.js');

const REAL_DELETE = process.env.DSK_TEST_REAL_DELETE === '1';

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function report() {
  return {
    summary: { excludes: [], roots: ['C:\\'] },
    suggestions: [
      { type: 'junk-temp', estBytes: 1000, items: [{ label: '用户临时目录', bytes: 1000, count: 1 }], paths: ['C:\\Users\\Test\\AppData\\Local\\Temp'] },
      { type: 'stale-large', estBytes: 500 * 1024 * 1024, items: [{ path: 'C:\\Users\\Test\\old.mkv', bytes: 500 * 1024 * 1024 }] },
      { type: 'duplicates', estBytes: 2048, groups: [{ size: 1024, keep: 'C:\\Users\\Test\\keep.txt', removable: ['C:\\Users\\Test\\dup.txt'], scope: 'user' }] }
    ],
    emptyDirSample: ['C:\\Users\\Test\\empty-dir'],
    junk: [{ label: '回收站', bytes: 4096 }]
  };
}

async function main() {
  const rep = report();

  // 1. 系统目录硬拒绝（guard.js 统一措辞）
  const r1 = clean.validate('duplicates', ['C:\\Windows\\System32\\evil.dll'], rep);
  assert(!r1.ok && /受保护的系统路径/.test(r1.error), 'system dir rejected, got ' + JSON.stringify(r1));

  // 1b. 评审 P1-3 新增的受保护段也必须拒绝
  for (const p of ['C:\\Windows.old\\x', 'C:\\$Windows.~BT\\x', 'C:\\Recovery\\x', 'C:\\PerfLogs\\x', 'C:\\Config.Msi\\x', 'D:\\EFI\\x']) {
    const rr = clean.validate('duplicates', [p], rep);
    assert(!rr.ok && /受保护的系统路径/.test(rr.error), 'protected segment rejected: ' + p);
  }

  // 2. 白名单外的重复文件拒绝
  const r2 = clean.validate('duplicates', ['C:\\not-in-list.txt'], rep);
  assert(!r2.ok && /不在重复文件建议清单/.test(r2.error), 'non-whitelisted dup rejected');

  // 3. 白名单内的重复文件接受
  const r3 = clean.validate('duplicates', ['C:\\Users\\Test\\dup.txt'], rep);
  assert(r3.ok && r3.paths.length === 1 && r3.estBytes === 1024, 'whitelisted dup accepted');

  // 4. 空目录白名单
  const r4 = clean.validate('empty-dirs', ['C:\\Users\\Test\\empty-dir'], rep);
  assert(r4.ok, 'whitelisted empty-dir accepted');
  const r5 = clean.validate('empty-dirs', ['C:\\not-empty'], rep);
  assert(!r5.ok && /不在空文件夹清单/.test(r5.error), 'non-whitelisted empty-dir rejected');

  // 5. 陈旧大文件白名单
  const r6 = clean.validate('stale-large', ['C:\\Users\\Test\\old.mkv'], rep);
  assert(r6.ok && r6.estBytes === 500 * 1024 * 1024, 'stale-large accepted');
  const r7 = clean.validate('stale-large', ['C:\\other.mkv'], rep);
  assert(!r7.ok, 'non-whitelisted stale rejected');

  // 6. 回收站：无须白名单，但必须给出真实条目数与不可恢复标注（评审 P1-1）
  const r8 = clean.validate('recycle-bin', [], rep);
  assert(r8.ok && r8.irreversible === true, 'recycle-bin accepted and flagged irreversible');
  assert('itemCount' in r8 && typeof r8.note === 'string' && /不可恢复/.test(r8.note), 'recycle-bin reports real scale');

  // 7. 路径数量上限：单批仍 ≤500（超过时由 buildPlan 分批 + nextCursor），超量非法路径仍按白名单拒绝
  const many = [];
  for (let i = 0; i < 501; i++) many.push('C:\\p' + i + '.txt');
  const r9 = clean.validate('duplicates', many, rep);
  assert(!r9.ok && /不在重复文件建议清单/.test(r9.error), '>500 非法路径仍拒绝（白名单校验）：' + JSON.stringify(r9));

  // 8. 无报告 -> 全部拒绝
  const r10 = clean.validate('duplicates', ['x'], null);
  assert(!r10.ok && /未找到扫描报告/.test(r10.error), 'no report rejected');

  // 9. OneDrive 云同步路径一律拒绝（避免删除同步影响云端 / 哈希触发云端下载）
  const r11 = clean.validate('empty-dirs', ['C:\\Users\\Test\\OneDrive\\empty-dir'], rep);
  assert(!r11.ok && /OneDrive 云同步/.test(r11.error), 'OneDrive path rejected');

  // 10. 出扫描范围拒绝（分隔符边界：C:\Users\ 不覆盖 C:\UsersX\）
  const r12 = guard.checkDestructivePath('C:\\UsersX\\a.txt', { roots: ['C:\\Users\\'] });
  assert(!r12.ok && /不在扫描范围内/.test(r12.error), 'separator-boundary root check');
  const r13 = guard.checkDestructivePath('C:\\Users\\a.txt', { roots: ['C:\\Users\\'] });
  assert(r13.ok, 'path inside root accepted');

  // 11. 临时目录逃生通道：不在建议清单但确为 temp 段 -> 接受并记入审计字段
  const r14 = clean.validate('junk-temp', ['C:\\Users\\Test\\AppData\\Local\\Temp\\x'], rep);
  assert(r14.ok && Array.isArray(r14.escapedWhitelist) && r14.escapedWhitelist.length === 1, 'temp-segment escape hatch accepted + recorded');

  // 12. 段精确匹配回归（评审 P1-2：`temporary-report` 不是临时目录）
  const r15 = clean.validate('junk-temp', ['C:\\Users\\Test\\temporary-report'], rep);
  assert(!r15.ok, 'substring "temporary-report" must NOT count as temp dir');
  assert(guard.hasTempSegment('c:\\x\\TEMP\\y') === true, 'hasTempSegment 大小写不敏感');
  assert(guard.hasTempSegment('c:\\x\\temporary-report') === false, 'hasTempSegment 段精确');

  // 14. 近似重复组（approx）不得成为删除候选（>32MB 仅 head+tail 抽样，未全量校验）
  {
    const approxRep = {
      summary: { excludes: [], roots: ['C:\\'] },
      suggestions: [{ type: 'duplicates', estBytes: 100, groups: [
        { size: 100, keep: 'C:\\Users\\Test\\big1.iso', removable: ['C:\\Users\\Test\\big2.iso'], approx: true, scope: 'user' },
      ] }],
    };
    const ra = clean.validate('duplicates', ['C:\\Users\\Test\\big2.iso'], approxRep);
    assert(!ra.ok && /近似重复/.test(ra.error), 'approx duplicate group must be rejected: ' + JSON.stringify(ra));
  }

  // 15. 候选提取单源：受保护 / OneDrive / 扫描根外一律过滤
  {
    const repMix = {
      summary: { excludes: [], roots: ['C:\\'] },
      suggestions: [{ type: 'junk-temp', estBytes: 3, items: [], paths: [
        'C:\\Windows\\Temp',
        'C:\\Users\\Test\\AppData\\Local\\Temp',
        'C:\\Users\\Test\\OneDrive\\Temp',
      ] }],
      emptyDirSample: ['C:\\Users\\Test\\empty-dir', 'C:\\Users\\Test\\OneDrive\\empty-dir'],
    };
    const got = clean.pathsFromReport('junk-temp', repMix);
    assert(got.length === 1 && got[0] === 'C:\\Users\\Test\\AppData\\Local\\Temp', 'junk-temp 候选应只保留合法临时目录，实际 ' + JSON.stringify(got));
    const empties = clean.pathsFromReport('empty-dirs', repMix);
    assert(empties.length === 1 && empties[0] === 'C:\\Users\\Test\\empty-dir', 'empty-dirs 候选应过滤 OneDrive，实际 ' + JSON.stringify(empties));
  }

  // 16. 正斜杠 / .. 穿越不得绕过 guard；回收站脚本不内联路径
  {
    const rFwd = clean.validate('junk-temp', ['C:/Windows/Temp/x'], rep);
    assert(!rFwd.ok && /受保护的系统路径/.test(rFwd.error), 'forward-slash protected path must be rejected: ' + JSON.stringify(rFwd));
    const travRep = { summary: { excludes: [], roots: ['C:\\Temp'] }, suggestions: [], emptyDirSample: [] };
    const rTrav = clean.validate('junk-temp', ['C:\\Temp\\..\\Users\\Test\\AppData\\Local\\Temp\\x'], travRep);
    assert(!rTrav.ok && /不在扫描范围/.test(rTrav.error), '.. escape out of roots must be rejected: ' + JSON.stringify(rTrav));
    const script = clean.buildRecycleScript('C:\\tmp\\dsk-paths.json');
    assert(/ReadAllText/.test(script) && script.length < 3000, 'recycle script should read paths from a file (not inline them)');
    assert(script.indexOf('C:\\Windows\\System32') < 0, 'recycle script must not contain inline user paths');
  }

  // 13. dry-run 绝不落盘/删除
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-clean-'));
  try {
    const docs = path.join(tmp, 'Users', 'T', 'Documents');
    fs.mkdirSync(docs, { recursive: true });
    fs.mkdirSync(path.join(docs, 'emptydir'));
    const rep2 = { summary: { excludes: [], roots: [tmp] }, suggestions: [], emptyDirSample: [path.join(docs, 'emptydir')], junk: [] };
    const v = clean.validate('empty-dirs', [path.join(docs, 'emptydir')], rep2);
    assert(v.ok, 'temp empty-dir validated');
    const ex = await clean.execute('empty-dirs', v.paths, rep2, true);
    assert(ex.dryRun === true, 'dry-run flag returned');
    assert(fs.existsSync(path.join(docs, 'emptydir')), 'dry-run did NOT delete');

    // 13c. P1-6：目录型 junk-temp 的度量同源（estBytes 按 pathItems、freedBytes 递归统计目录）
    {
      const metricRoot = path.join(tmp, 'metric-junk');
      fs.mkdirSync(path.join(metricRoot, 'sub'), { recursive: true });
      fs.writeFileSync(path.join(metricRoot, 'a.bin'), Buffer.alloc(100, 1));
      fs.writeFileSync(path.join(metricRoot, 'sub', 'b.bin'), Buffer.alloc(250, 2));
      const m = clean.measurePathBytes(metricRoot);
      assert(m.complete === true && m.bytes === 350, 'measurePathBytes 应递归统计目录大小：' + JSON.stringify(m));
      const metricRep = {
        summary: { excludes: [], roots: [tmp] },
        suggestions: [{
          type: 'junk-temp', estBytes: 9999, items: [{ label: '用户临时目录', bytes: 9999, count: 9 }],
          paths: [metricRoot], pathItems: [{ path: metricRoot, bytes: 350 }],
        }],
        emptyDirSample: [],
      };
      const mv = clean.validate('junk-temp', [metricRoot], metricRep);
      assert(mv.ok && mv.estBytes === 350, 'junk-temp estBytes 应按传入 paths 的 pathItems 同源计算（不取全量 items）：' + JSON.stringify({ est: mv.estBytes, ok: mv.ok }));
      const legacy = clean.validate('junk-temp', [metricRoot], {
        summary: { excludes: [], roots: [tmp] },
        suggestions: [{ type: 'junk-temp', estBytes: 9999, items: [{ label: '用户临时目录', bytes: 9999, count: 9 }], paths: [metricRoot] }],
        emptyDirSample: [],
      });
      assert(legacy.ok && legacy.estBytes === 9999, '无 pathItems 的旧报告应回退 items 之和（兼容）');
      const injectedRunPS = function (script) {
        const mm = /ReadAllText\('([^']+)'/.exec(script);
        const list = JSON.parse(fs.readFileSync(mm[1].replace(/''/g, "'"), 'utf8'));
        for (const p of list) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
        return { ok: true, out: 'OK ' + list.length, err: '' };
      };
      const me = await clean.execute('junk-temp', [metricRoot], metricRep, false, { runPS: injectedRunPS });
      assert(me.ok === true && me.freedBytes === 350 && me.freedBytesPartial === undefined,
        '目录型 junk-temp 执行的 freedBytes 应为目录实测字节（P1-6）：' + JSON.stringify(me));
      assert(!fs.existsSync(metricRoot), '注入 runPS 已模拟移走目录');
    }

    // 13b. 真实执行：0 项成功必须报 ok:false（评审 P0-4）——用不存在的路径安全触发
    const ghost = path.join(docs, 'ghost-dir');
    const rep3 = { summary: { excludes: [], roots: [tmp] }, suggestions: [], emptyDirSample: [ghost], junk: [] };
    const ex3 = await clean.execute('empty-dirs', [ghost], rep3, false);
    assert(ex3.ok === false && /没有文件被移入回收站/.test(ex3.error), '0 executed must NOT report ok:true');

    if (REAL_DELETE) {
      const ex2 = await clean.execute('empty-dirs', v.paths, rep2, false);
      assert(ex2.ok && ex2.executed === 1, 'real execute removed dir, got ' + JSON.stringify(ex2));
      assert(!fs.existsSync(path.join(docs, 'emptydir')), 'dir gone after real clean');
      console.log('clean-safety OK (含真实回收站删除)');
    } else {
      console.log('clean-safety OK (安全闸门 + dry-run + 0 项不误报；真实删除已跳过，设 DSK_TEST_REAL_DELETE=1 启用)');
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  }
}

main().catch(function (e) { console.error(e && e.stack ? e.stack : String(e)); process.exit(1) });
