// test/safety-gates.js - 评审 A1–A5 的回归测试（单一闸门 / 硬链接安全 / 目标遍历）
//
// 本套件的存在理由：2026-09-11 的第三方锐评指出，10 个既有套件里
// **没有任何用例覆盖硬链接合并的安全边界**——而那是当时唯一能造成
// 不可逆内容损坏的入口。每一条断言都对应一条已确认的真实缺陷：
//
//   A1  approx（>32MB 仅 head+tail 抽样）重复组被直接硬链接合并 → 静默内容破坏
//   A2  hardlinkGroup 全程不过 guard；扫描根自身不受保护 → 系统文件可被改成硬链接
//   A3  保护名单除 guard.js 外还有 4 份副本（各 7 段，缺 9 段）→ 同一路径不同入口结论相反
//   A4  整理目标只做前缀正则，`C:\整理区\..\boot\x` 可穿越进受保护目录
//   A5  organize 自写带边界 bug 的前缀匹配 → C:\Users 命中 C:\UsersOther
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const path = require('path');
const fs = require('fs');
const os = require('os');
const guard = require('../lib/guard.js');
const dedup = require('../lib/dedup.js');
const audit = require('../lib/audit.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

(async () => {
  let n = 0;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-gates-'));
  try {
    // ============ A3：保护名单必须只有 guard.js 一处真相 ============
    // 断言 guard 覆盖了曾被副本漏掉的 9 段
    const MUST_HAVE = ['\\windows.old\\', '\\$windows.~bt\\', '\\$windows.~ws\\', '\\recovery\\',
      '\\perflogs\\', '\\msocache\\', '\\config.msi\\', '\\boot\\', '\\efi\\'];
    for (const seg of MUST_HAVE) {
      assert(guard.PROTECTED_SEGMENTS.indexOf(seg) >= 0, 'guard 应含受保护段 ' + seg);
    }
    n++;
    for (const p of ['c:\\windows.old\\x', 'c:\\boot\\x', 'c:\\efi\\x', 'c:\\recovery\\x',
      'c:\\perflogs\\x', 'c:\\msocache\\x', 'c:\\config.msi\\x', 'c:\\$windows.~bt\\x']) {
      assert(guard.isProtectedPath(p), 'guard 应拒绝 ' + p);
      // 修复前 organize 自己的 7 段副本会放行这些路径
      assert(!guard.checkDestructivePath(p).ok, 'checkDestructivePath 应拒绝 ' + p);
    }
    n++;
    // 尾部匹配语义（guard 有、旧副本没有）——同一路径不得因入口不同而结论相反
    assert(guard.isProtectedPath('c:\\users\\me\\windows'), '尾部无分隔符的 ..\\windows 也应受保护');
    assert(guard.isProtectedPath('c:\\windows'), 'C:\\Windows 本身应受保护');
    n++;

    // ============ A5：扫描根归属的段边界 ============
    assert(guard.inRoots('c:\\users\\a', ['C:\\Users']), 'C:\\Users\\a 属于 C:\\Users');
    assert(guard.inRoots('c:\\users', ['C:\\Users']), '根自身属于根');
    assert(!guard.inRoots('c:\\usersother\\a', ['C:\\Users']), 'C:\\UsersOther\\a 不属于 C:\\Users（旧前缀匹配会误判）');
    assert(!guard.inRoots('c:\\usersx', ['C:\\Users']), 'C:\\UsersX 不属于 C:\\Users');
    n++;

    // ============ G3：路径归一化（分隔符 / .. / 盘符根 / junction）============
    // 旧 guard 只做反斜杠字符串匹配：C:/Windows/... 与 C:\Temp\..\Users\... 都能绕过。
    assert(guard.isProtectedPath('C:/Windows/System32/x'), 'G3 正斜杠受保护路径必须命中');
    assert(!guard.checkDestructivePath('C:/Windows/System32/x', { roots: ['C:\\'] }).ok,
      'G3 正斜杠 + 盘根扫描范围不得放行受保护路径');
    assert(!guard.checkDestructivePath('C:\\Temp\\..\\Users\\me\\x', { roots: ['C:\\Temp'] }).ok,
      'G3 .. 穿越出扫描根必须拒绝');
    assert(!guard.hasTempSegment('C:\\Temp\\..\\Users\\me\\x'), 'G3 归一化后不再含 temp 段');
    assert(!guard.inRoots('C:\\Temp\\..\\Users', ['C:\\Temp']), 'G3 归一化后 inRoots 应拒绝穿越');
    assert(guard.inRoots('D:\\x', ['D:']), 'G3 裸盘符根 D: 应等价于 D:\\（不是 cwd 相对）');
    assert(guard.inRoots('D:\\x', ['D:\\']), 'G3 D:\\ 根应等价');
    assert(guard.protectedHits('C:/Windows/System32').indexOf('windows') >= 0, 'G3 protectedHits 命中 windows');
    {
      // junction（根内链接指向根外）必须被 canonical 检查拒绝
      const root = path.join(tmp, 'root');
      const outside = path.join(tmp, 'outside');
      fs.mkdirSync(root, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
      const link = path.join(root, 'link');
      let made = false;
      try { fs.symlinkSync(outside, link, 'junction'); made = true; } catch (e) { /* 无权限/不支持 */ }
      assert(made, 'G3 测试环境应能创建 junction（Windows 目录联接）');
      assert(!guard.checkDestructivePath(path.join(link, 'secret.txt'), { roots: [root] }).ok,
        'G3 根内 junction 指向根外时不得通过扫描根归属校验');
    }
    n++;

    // ============ G4：organize 不得绕过云同步闸门 ============
    {
      const organizeLib = require('../lib/organize.js');
      const r = await organizeLib.apply(
        [{ src: 'C:/Users/T/OneDrive/Documents/x', dst: 'C:/整理区/其他/x' }],
        { roots: ['C:\\'], dryRun: true });
      assert(r.ok === false && /OneDrive 云同步/.test(r.error || ''), 'G4 organize.apply 必须拒绝 OneDrive 源：' + JSON.stringify(r).slice(0, 200));
    }
    n++;

    // ============ G5：coverage 统计算法（V8 range 嵌套 + UTF-16 偏移） ============
    {
      const cov = require('../scripts/coverage.js');
      const spans = cov.executedRanges([
        { ranges: [{ startOffset: 0, endOffset: 100, count: 1 }] },
        { ranges: [{ startOffset: 10, endOffset: 40, count: 0 }] },
        { ranges: [{ startOffset: 15, endOffset: 20, count: 1 }] },
      ]);
      assert(JSON.stringify(spans) === JSON.stringify([[0, 10], [15, 20], [40, 100]]),
        'G5 模块包装 range count=1 不得覆盖内层 count=0；实际 ' + JSON.stringify(spans));
      const src = 'const a = "中文中文";\r\nconst b = 1;\r\nconst c = 2;\r\n';
      const offB = src.indexOf('const b');
      const lc = cov.lineCoverage(src, [[offB, offB + 7]]);
      assert(lc.total === 3 && lc.hit === 1, 'G5 行偏移应按 UTF-16 字符 + CRLF 计算，实际 ' + JSON.stringify(lc));
      // G5b：覆盖率门禁失败时必须带回失败块（否则 CI 日志只剩一句“测试未全部通过”）
      const sampleOut = [
        'PASS a.js',
        'FAIL broken.js',
        'Error: FAIL: boom detail',
        '    at Object.<anonymous> (test/broken.js:1:1)',
        'PASS b.js',
        'FAIL T1 运行期隔离探针：x.js',
        '==== SUMMARY: 5/7 passed ====',
        'evaluated: 7  blocker: 2',
      ].join('\n');
      const ft = cov.failureTail(sampleOut, 20);
      assert(ft.indexOf('FAIL broken.js') >= 0 && ft.indexOf('boom detail') >= 0 &&
        ft.indexOf('FAIL T1 运行期隔离探针') >= 0 && ft.indexOf('evaluated: 7') >= 0,
        'failureTail 应保留失败块与汇总行：' + ft);
      assert(ft.indexOf('PASS a.js') < 0 && ft.indexOf('PASS b.js') < 0,
        'failureTail 不应把无关 PASS 行带进来：' + ft);
      const capped = cov.failureTail('FAIL x\n' + Array.from({ length: 30 }, function (_, i) { return 'line ' + i; }).join('\n'), 5);
      assert(capped.split('\n').length <= 6 && /截断/.test(capped), 'failureTail 应按 maxLines 截断并标注');
      const fallback = cov.failureTail('random\nnoise\nlines', 2);
      assert(fallback === 'noise\nlines', '没有失败块时应回退到最后 N 行：' + fallback);
    }
    n++;

    // ============ G6：配额聚合去重与边界 ============
    {
      const quota = require('../lib/quota.js');
      const dirs = [
        { path: 'C:\\Users', bytes: 900, files: 9 },
        { path: 'C:\\Users\\Alice', bytes: 300, files: 3 },
        { path: 'C:\\Users\\Alice\\Documents', bytes: 200, files: 2 },
        { path: 'C:\\Users\\Alice\\Downloads', bytes: 100, files: 1 },
        { path: 'C:\\Users\\Bob', bytes: 100, files: 1 },
        { path: 'C:\\UsersOther', bytes: 500, files: 5 },
        { path: 'C:\\Windows', bytes: 999, files: 9 },
      ];
      const agg = quota.aggregate(dirs, 'C:', 1500);
      assert(agg.users.length === 2, 'G6 只应识别 Users 顶层用户目录，实际 ' + JSON.stringify(agg.users.map(u => u.name)));
      const alice = agg.users.find(u => u.name === 'Alice');
      assert(alice && alice.bytes === 300, 'G6 用户占用取顶层目录合计（不重复加子目录），实际 ' + JSON.stringify(alice));
      assert(alice.subdirs.length === 2 && alice.subdirs.find(s => s.name === 'Documents').bytes === 200,
        'G6 子目录按精确路径查表，实际 ' + JSON.stringify(alice.subdirs));
      assert(agg.systemBytes === 1100, 'G6 系统/其他 = 总量 - 用户（不重复计 C:\\Users 聚合），实际 ' + agg.systemBytes);
    }
    n++;

    // ============ A4：整理目标路径不得穿越 ============
    const bad = [
      'C:\\整理区\\..\\boot\\x',
      'C:\\整理区\\..\\Windows\\System32\\x',
      'C:\\整理区\\.\\媒体\\x',
      'C:\\整理区',
      'C:\\整理区\\',              // 无分类子目录
      'D:\\Temp\\x',
      'C:\\Windows\\整理区\\x'    // 「整理区」不在盘根
    ];
    for (const p of bad) {
      const r = guard.checkOrganizeDest(p);
      assert(!r.ok, 'A4 应拒绝整理目标 ' + p + '（实际放行）');
    }
    n++;
    const good = ['C:\\整理区\\媒体\\a.mp4', 'D:\\整理区\\图片\\b.jpg'];
    for (const p of good) {
      const r = guard.checkOrganizeDest(p);
      assert(r.ok, 'A4 应接受合法整理目标 ' + p + '：' + (r.error || ''));
    }
    n++;

    // ============ A1：approx 组必须拒绝硬链接 ============
    // 造两个"大小相同、头尾相同、中间不同"的文件；直接用组对象驱动（不依赖 >32MB 真文件）
    const p1 = path.join(tmp, 'a.img');
    const p2 = path.join(tmp, 'b.img');
    const headTail = Buffer.alloc(64 * 1024, 0x41);
    fs.writeFileSync(p1, Buffer.concat([headTail, Buffer.alloc(65536, 0x01), headTail]));
    fs.writeFileSync(p2, Buffer.concat([headTail, Buffer.alloc(65536, 0x02), headTail]));
    const approxGroup = { size: fs.statSync(p1).size, approx: true, files: [{ path: p1 }, { path: p2 }] };

    const dry = dedup.hardlinkGroup(approxGroup, true);
    assert(dry.length === 1 && dry[0].action === 'refused', 'A1 dry-run 也必须报 refused，实际 ' + JSON.stringify(dry));
    n++;

    const real = dedup.hardlinkGroup(approxGroup, false); // dryRun=false：修复前这里会真的合并
    assert(real.length === 1 && real[0].action === 'refused', 'A1 执行态必须拒绝 approx 组，实际 ' + JSON.stringify(real));
    assert(/approx=true|不可逆/.test(real[0].error || ''), 'A1 拒绝原因应可行动，实际：' + real[0].error);
    // 关键：两个文件必须都还在且仍是独立文件（内容未被合并）
    assert(fs.existsSync(p1) && fs.existsSync(p2), 'A1 被拒绝后两个文件都应保留');
    assert(fs.readFileSync(p1, 'utf8').length === fs.readFileSync(p2, 'utf8').length, 'A1 两文件应保持独立');
    assert(fs.readFileSync(p1)[65536 + 1] !== fs.readFileSync(p2)[65536 + 1], 'A1 两文件中间内容仍不同（未被合并）');
    n++;

    // 精确组（approx:false）仍应可正常预览——但必须是内容一致的文件
    const p3 = path.join(tmp, 'c.img');
    const p4 = path.join(tmp, 'd.img');
    fs.writeFileSync(p3, Buffer.from('abcd', 'utf8'));
    fs.writeFileSync(p4, Buffer.from('abcd', 'utf8'));
    const exactGroup = { size: 4, approx: false, files: [{ path: p3 }, { path: p4 }] };
    const ex = dedup.hardlinkGroup(exactGroup, true);
    assert(ex.length === 1 && ex[0].action === 'hardlink(预览)', 'A1 精确组仍应可预览，实际 ' + JSON.stringify(ex));
    n++;

    // G1：内容不同但 approx:false（调用方自造 groups）必须被拒绝——服务端全量校验
    const mismatchGroup = { size: fs.statSync(p1).size, approx: false, files: [{ path: p1 }, { path: p2 }] };
    const mmDry = dedup.hardlinkGroup(mismatchGroup, true);
    assert(mmDry.length === 1 && mmDry[0].action === 'refused', 'G1 内容不一致的 exact 组必须拒绝，实际 ' + JSON.stringify(mmDry));
    assert(/内容不一致/.test(mmDry[0].error || ''), 'G1 拒绝原因应说明内容不一致：' + (mmDry[0].error || ''));
    const mmReal = dedup.hardlinkGroup(mismatchGroup, false);
    assert(mmReal.length === 1 && mmReal[0].action === 'refused', 'G1 执行态也必须拒绝内容不一致组');
    assert(fs.statSync(p1).nlink === 1 && fs.statSync(p2).nlink === 1, 'G1 被拒绝后两文件仍应是独立文件');
    assert(fs.readFileSync(p1)[65536 + 1] !== fs.readFileSync(p2)[65536 + 1], 'G1 两文件内容仍不同');
    n++;

    // G2：大小不一致的非近似组也必须拒绝
    const sizeGroup = { size: 4, approx: false, files: [{ path: p3 }, { path: p1 }] };
    const szRes = dedup.hardlinkGroup(sizeGroup, true);
    assert(szRes.length === 1 && szRes[0].action === 'refused' && /大小不一致/.test(szRes[0].error || ''),
      'G2 大小不一致组必须拒绝，实际 ' + JSON.stringify(szRes));
    n++;

    // ---- A1 端到端可达性证明：真实 >32MB 文件对确实会被扫描判为 approx ----
    // 这是 A1 的要害：只有当 approx 分类**真的会发生**，上面的拒绝才有意义。
    // 造两个 33MB 文件：头 64KB 相同、尾 64KB 相同、中间不同（ISO/视频容器头的常见形态）。
    const big1 = path.join(tmp, 'big1.iso');
    const big2 = path.join(tmp, 'big2.iso');
    const H = 64 * 1024, MID = 33 * 1024 * 1024;
    const h = Buffer.alloc(H, 0x5A);
    const t = Buffer.alloc(H, 0xA5);
    fs.writeFileSync(big1, Buffer.concat([h, Buffer.alloc(MID, 0x11), t]));
    fs.writeFileSync(big2, Buffer.concat([h, Buffer.alloc(MID, 0x22), t]));
    const bigScan = await dedup.scan([tmp], { minBytes: 32 * 1024 * 1024 });
    const bigGroup = (bigScan.groups || []).find(g =>
      g.files.some(f => /big1\.iso$/.test(f.path)) && g.files.some(f => /big2\.iso$/.test(f.path)));
    assert(bigGroup, 'A1 两个 33MB 文件应被判为同一重复组（证明 approx 分类可达）');
    assert(bigGroup.approx === true, 'A1 >32MB 且仅头尾相同 → 必须标 approx=true（这是缺陷成立的前提）');
    n++;
    // 该组经闸门必须被拒绝，且两个文件内容保持不变
    const before1 = fs.readFileSync(big1).length;
    const bigRes = dedup.hardlinkGroup(bigGroup, false);
    assert(bigRes.every(x => x.action === 'refused'), 'A1 端到端：真实 approx 组必须全部被拒绝，实际 ' + JSON.stringify(bigRes.map(x => x.action)));
    assert(fs.existsSync(big1) && fs.existsSync(big2), 'A1 端到端：两文件必须都还在');
    assert(fs.readFileSync(big1).length === before1, 'A1 端到端：文件内容未被改写');
    n++; n++; n++;

    // ============ A2：hardlinkGroup 必须过 guard ============
    const sysGroup = { size: 10, approx: false, files: [{ path: 'C:\\Windows\\System32\\kernel32.dll' }, { path: 'C:\\Users\\T\\copy.dll' }] };
    const sg = dedup.hardlinkGroup(sysGroup, false);
    assert(sg.length === 1 && sg[0].action === 'refused', 'A2 受保护路径必须被拒绝，实际 ' + JSON.stringify(sg));
    assert(/受保护/.test(sg[0].error || ''), 'A2 拒绝原因应指出受保护路径：' + sg[0].error);
    n++;
    const cloudGroup = { size: 10, approx: false, files: [{ path: 'C:\\Users\\T\\OneDrive\\x.bin' }, { path: 'C:\\Users\\T\\y.bin' }] };
    const cg = dedup.hardlinkGroup(cloudGroup, false);
    assert(cg.length === 1 && cg[0].action === 'refused', 'A2 OneDrive 云同步段必须被拒绝');
    n++;

    // 已存在文件也必须被拒绝（避免误伤真实文件：这些路径不存在，但 check 在前，不触盘）
    const okGroup = { size: 10, approx: false, files: [{ path: path.join(tmp, 'Users', 'ok1.bin') }, { path: path.join(tmp, 'Users', 'ok2.bin') }] };
    fs.mkdirSync(path.join(tmp, 'Users'), { recursive: true });
    fs.writeFileSync(okGroup.files[0].path, Buffer.alloc(10));
    fs.writeFileSync(okGroup.files[1].path, Buffer.alloc(10));
    const og = dedup.hardlinkGroup(okGroup, false);
    assert(og.length === 1 && og[0].action === 'hardlink', 'A2 普通用户路径应允许合并（真实功能未被破坏），实际 ' + JSON.stringify(og));
    n++;

    // ============ A2：扫描根自身必须校验（否则 roots 直达系统目录会开始哈希） ============
    const sc = await dedup.scan(['C:\\Windows\\System32\\drivers'], { minBytes: 1 });
    assert(sc.ok === false || (sc.groups || []).length === 0, 'A2 受保护扫描根不应产出任何重复组');
    assert(Array.isArray(sc.skippedRoots) && sc.skippedRoots.length === 1, 'A2 受保护扫描根应被记录为 skippedRoots，实际 ' + JSON.stringify(sc.skippedRoots));
    n++;
    // 正常根仍可工作（不被误伤）
    const sc2 = await dedup.scan([tmp], { minBytes: 1 });
    assert(sc2.ok === true, 'A2 普通扫描根应正常工作');
    n++;

    // ============ A6：dedup-map 读写必须单源且兼容旧格式 ============
    assert(typeof dedup.readDedupMap === 'function' && typeof dedup.appendDedupEntries === 'function',
      'A6 dedup-map 读写应暴露在 lib/dedup.js（单源）');
    const m = dedup.readDedupMap();
    assert(Array.isArray(m.entries), 'A6 readDedupMap 应返回 {entries:[]}');
    n++;

    // ============ A7：canonKey 必须单源在 guard.js ============
    // 修复前 tools.js 有一份、serve.js 完全没有（用 toLowerCase 直接比），
    // 导致 GUI 恢复列表匹配不到 8.3 短名清理项。
    assert(typeof guard.canonKey === 'function', 'A7 canonKey 应在 lib/guard.js（单源）');
    assert(guard.canonKey('C:\\Users\\X\\') === guard.canonKey('c:/users/x'), 'A7 尾分隔符/大小写应归一');
    assert(guard.canonKey(path.join(tmp, 'sub', '..', 'sub')) === guard.canonKey(path.join(tmp, 'sub')), 'A7 "." / ".." 应归一');
    // serve.js 与 tools.js 必须用同一实现（不得再有第二份）
    const toolsMod = require('../lib/mcp/tools.js');
    assert(toolsMod.canonKey === guard.canonKey, 'A7 tools.js 的 canonKey 必须是 guard 的同一函数引用');
    {
      const serveSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'serve.js'), 'utf8');
      const idxSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'recycle-index.js'), 'utf8');
      // D-c：匹配逻辑收敛到 lib/recycle-index.js（内部用 guard.canonKey）；serve 必须委托它，
      // 且不得自己写裸 toLowerCase 匹配。任一侧退回旧实现，这里都会红。
      assert((/guard\.canonKey\(/.test(serveSrc) && /guard\.canonKey\(/.test(idxSrc)) ||
        (/recycleIndex\.matchToolCleaned\(/.test(serveSrc) && /guard\.canonKey\(/.test(idxSrc)),
        'A7 serve.js 回收站匹配必须经 guard.canonKey（直接使用或经 recycle-index.matchToolCleaned）');
      assert(!/toolPaths\.add\(String\(p\)\.toLowerCase\(\)\)/.test(serveSrc), 'A7 serve.js 不应残留裸 toLowerCase 匹配');
    }
    n++;

    // ============ B6：畸形 URL 转义不得打崩请求处理 ============
    // 行为断言在 serve-integration（HTTP GET /%zz → 400，不崩进程）；这里只保留
    // 前提验证：Node 的 decodeURIComponent 确实会抛 URIError（证明 serve 必须兜底）。
    {
      let threw = false;
      try { decodeURIComponent('/%zz'); } catch (e) { threw = true; }
      assert(threw, 'B6 前提：decodeURIComponent("/%zz") 确实会抛 URIError');
    }
    n++;

    // ============ v0.41.0：pathIdentity 流式哈希（不整文件 readFileSync） ============
    {
      const safety = require('../lib/safety.js');
      const crypto = require('crypto');
      const fp = path.join(tmp, 'digest-stream.bin');
      const content = Buffer.from('digest-streaming-payload-'.repeat(200), 'utf8');
      fs.writeFileSync(fp, content);
      const expected = crypto.createHash('sha256').update(content).digest('hex');
      const origRead = fs.readFileSync;
      fs.readFileSync = function (p) {
        if (String(p) === fp) {
          const e = new Error('ERR_FS_FILE_TOO_LARGE'); e.code = 'ERR_FS_FILE_TOO_LARGE'; throw e;
        }
        return origRead.apply(fs, arguments);
      };
      let id;
      try {
        id = safety.pathIdentity(fp, { digest: true });
      } finally {
        fs.readFileSync = origRead;
      }
      assert(id && id.ok === true && id.digest === expected,
        'pathIdentity 必须流式哈希（不得 readFileSync 整个文件）：' + JSON.stringify(id));
      const id2 = safety.pathIdentity(fp, { digest: true });
      assert(id2.ok === true && id2.digest === expected, '流式哈希结果应与 sha256 一致');
    }
    n++;

    // ============ B4：部分成功必须显式标记 partial（P2-8 行为断言） ============
    {
      const clean = require('../lib/clean.js');
      const dir = path.join(tmp, 'partial'); fs.mkdirSync(dir, { recursive: true });
      const f1 = path.join(dir, 'a.bin'), f2 = path.join(dir, 'b.bin');
      fs.writeFileSync(f1, Buffer.alloc(1234, 1));
      fs.writeFileSync(f2, Buffer.alloc(5678, 2));
      const rep = {
        summary: { excludes: [], roots: [tmp] }, emptyDirSample: [], junk: [],
        suggestions: [{ type: 'stale-large', estBytes: 6912, items: [{ path: f1, bytes: 1234 }, { path: f2, bytes: 5678 }] }],
      };
      // 注入执行器：从脚本解析路径清单临时文件，只"移走"第一项并回报 OK 1（1/2 成功）
      const fakeRunPS = function (script) {
        const m = /ReadAllText\('([^']+)'/.exec(script);
        if (!m) throw new Error('fake runPS 无法解析路径清单：' + String(script).slice(0, 120));
        const list = JSON.parse(fs.readFileSync(m[1], 'utf8'));
        try { fs.unlinkSync(list[0]); } catch (e) { /* ignore */ }
        return { ok: true, out: 'OK 1\n', err: '' };
      };
      const r = await clean.execute('stale-large', [f1, f2], rep, false, { runPS: fakeRunPS });
      assert(r.ok === true && r.partial === true && r.executed === 1 && r.total === 2,
        'B4 1/2 成功必须返回 partial:true：' + JSON.stringify({ ok: r.ok, partial: r.partial, executed: r.executed, total: r.total }));
      assert(r.freedBytes === 1234, 'B4 freedBytes 只应累计确实移走的项（1234），实际 ' + r.freedBytes);

      // MCP 层行为：worker 返回 partial 结果时必须以 ok:false + partial:true 透出
      // （server 再把 ok:false 映射为 isError；该映射由 mcp-protocol 的错误用例覆盖）。
      const toolsMod = require('../lib/mcp/tools.js');
      const tr = require('../lib/task-runner.js');
      const auditLib = require('../lib/audit.js');
      const origRunTask = tr.runTask;
      const prevReport = auditLib.readJson(auditLib.reportFile());
      const cleanTool = toolsMod.tools().find(function (t) { return t.name === 'disk_clean'; });
      try {
        auditLib.writeJson(auditLib.reportFile(), rep);
        tr.runTask = async function (name) {
          if (name !== 'clean') throw new Error('unexpected task ' + name);
          return { ok: false, partial: true, executed: 1, total: 2, error: '仅 1/2 成功' };
        };
        // R2：破坏性工具要求路径来自本会话账本（scan/report/plan 返回过）；这里显式登记
        // f1/f2 模拟本会话已见过这两个候选（与磁盘上的真实来源解耦）。
        const session = { id: 'b4', tokens: new Map() };
        require('../lib/mcp/ledger.js').add(session, [f1, f2]);
        const out = await cleanTool.handler({ type: 'stale-large', paths: [f1, f2], confirm: false }, { session: session });
        assert(out && out.ok === false && out.partial === true && out.executed === 1 && out.total === 2,
          'B4 MCP 层必须把 partial 结果以 ok:false + partial:true 返回：' + JSON.stringify(out).slice(0, 200));
      } finally {
        tr.runTask = origRunTask;
        if (prevReport) auditLib.writeJson(auditLib.reportFile(), prevReport);
        else { try { fs.unlinkSync(auditLib.reportFile()); } catch (e) { /* ignore */ } }
      }
    }
    n++;

    // ============ B3：回滚/审计写盘必须是完整 JSON 且无临时残留（行为断言） ============
    {
      const auditLib = require('../lib/audit.js');
      const t2 = path.join(tmp, 'atomic2.json');
      assert(auditLib.writeJson(t2, { ok: true }) === true, 'B3 audit.writeJson 应成功');
      assert(JSON.parse(fs.readFileSync(t2, 'utf8')).ok === true, 'B3 audit.writeJson 应写出完整 JSON');
      assert(!fs.readdirSync(tmp).some(function (f) { return f.indexOf('atomic2.json.tmp-') === 0; }),
        'B3 原子写不应残留临时文件');
      // 覆盖已有文件：内容被整体替换为合法 JSON（不是追加/半截）
      assert(auditLib.writeJson(t2, { ok: true, replaced: 1 }) === true, 'B3 覆盖写应成功');
      const parsed = JSON.parse(fs.readFileSync(t2, 'utf8'));
      assert(parsed.ok === true && parsed.replaced === 1, 'B3 覆盖写后应得到完整新内容：' + JSON.stringify(parsed));
    }
    n++;

    // ============ G7：配置写入原子（行为：有效 JSON + 无临时残留） ============
    {
      const cfg = require('../lib/config.js');
      const cfgFile = path.join(tmp, 'config-atomic.json');
      const r = cfg.save({ thresholds: { staleMinDays: 10 } }, cfgFile);
      assert(r.ok === true && JSON.parse(fs.readFileSync(cfgFile, 'utf8')).thresholds.staleMinDays === 10, 'G7 config.save 应写出有效 JSON');
      assert(!fs.readdirSync(tmp).some(function (f) { return f.indexOf('config-atomic.json.tmp-') === 0; }), 'G7 不应残留临时文件');
    }
    n++;

    // ============ H1：健康分级稳定码（GUI 不再靠中文等级比较） ============
    {
      const health = require('../lib/health.js');
      assert(health.grade({ Health: 'OK', Wear: 0 }).code === 'healthy', 'H2 健康分级应返回 code=healthy');
      assert(health.grade({ Health: 'Warning', Wear: 0 }).code === 'warning', 'H2 健康分级应返回 code=warning');
      assert(health.grade({ Health: 'OK', Wear: 85 }).code === 'warning', 'H2 寿命 85% 应返回 code=warning');
      assert(health.grade({ Health: 'OK', Wear: 95 }).code === 'danger', 'H2 寿命 95% 应返回 code=danger');
      assert(health.grade({ Health: 'OK', Wear: 0, Temp: 60 }).code === 'notice', 'H2 温度超阈值应返回 code=notice');
    }
    n++;

    // ============ H2：fmtBytes 单源（lib/format.js）与行为契约 ============
    {
      const fmt = require('../lib/format.js');
      assert(fmt.fmtBytes(0) === '0 B' && fmt.fmtBytes(-5) === '0 B' && fmt.fmtBytes(512) === '512 B',
        'H2 fmtBytes 0/负数/字节格式化异常：' + [fmt.fmtBytes(0), fmt.fmtBytes(-5), fmt.fmtBytes(512)].join('|'));
      assert(fmt.fmtBytes(1024) === '1.0 KB' && fmt.fmtBytes(1536) === '1.5 KB' && fmt.fmtBytes(100 * 1024) === '100 KB',
        'H2 fmtBytes KB 舍入异常：' + [fmt.fmtBytes(1024), fmt.fmtBytes(1536), fmt.fmtBytes(100 * 1024)].join('|'));
      assert(fmt.fmtBytes(1024 * 1024) === '1.0 MB' && fmt.fmtBytes(1024 ** 4) === '1.0 TB',
        'H2 fmtBytes MB/TB 异常：' + [fmt.fmtBytes(1024 * 1024), fmt.fmtBytes(1024 ** 4)].join('|'));
      for (const rel of ['lib/organize.js', 'lib/reporthtml.js', 'lib/drives.js', 'lib/mcp/tools.js', 'lib/clean.js', 'bin/disk-clean.js', 'scripts/bench-scan.js']) {
        const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
        assert(/require\(['"][^'"]*format\.js['"]\)/.test(src), 'H2 ' + rel + ' 应引用 lib/format.js');
        assert(!/function fmtBytes/.test(src), 'H2 ' + rel + ' 不应再保留本地 fmtBytes 副本');
      }
    }
    n++;

    // ============ H3：health.check 可注入执行器（成功解析 / 不读旧结果 / 临时文件清理） ============
    {
      const health = require('../lib/health.js');
      const osM = require('os'), pathM = require('path'), fsM = require('fs');
      const hf = health.healthFile();
      fsM.mkdirSync(pathM.dirname(hf), { recursive: true });
      fsM.writeFileSync(hf, JSON.stringify([{ Name: 'StaleDisk', Health: 'OK' }]), 'utf8');
      const failRes = health.check({ runner: function () { return { status: 1, stdout: '', stderr: '' }; } });
      assert(failRes.ok === false && !/StaleDisk/.test(JSON.stringify(failRes)),
        'H3 检查失败不得读取旧 health.json：' + JSON.stringify(failRes).slice(0, 160));
      const okRes = health.check({
        runner: function (ps, out) {
          fsM.writeFileSync(out, JSON.stringify([{ Name: 'TestDisk', Media: 'SSD', Health: 'OK', Size: 1000, Temp: 40, Wear: 1, Volumes: [] }]));
          return { status: 0 };
        },
      });
      assert(okRes.ok === true && okRes.disks.length === 1 && okRes.disks[0].name === 'TestDisk' && okRes.disks[0].gradeCode === 'healthy',
        'H3 成功应解析磁盘 JSON 并带稳定 gradeCode：' + JSON.stringify(okRes).slice(0, 200));
      // 启动清理：超过 1 小时的 health-run-* 残留应被删除，未过期的不动
      const hdir = pathM.dirname(hf);
      const staleFile = pathM.join(hdir, 'health-run-stale-test.ps1');
      fsM.writeFileSync(staleFile, 'x');
      const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
      fsM.utimesSync(staleFile, oldTime, oldTime);
      const freshFile = pathM.join(hdir, 'health-run-fresh-test.ps1');
      fsM.writeFileSync(freshFile, 'x');
      const sweepRes = health.check({
        runner: function (ps, out) {
          fsM.writeFileSync(out, JSON.stringify([{ Name: 'SweepDisk', Media: 'SSD', Health: 'OK', Size: 1, Temp: 40, Wear: 1, Volumes: [] }]));
          return { status: 0 };
        },
      });
      assert(sweepRes.ok === true, 'H3 sweep check 应成功：' + JSON.stringify(sweepRes).slice(0, 160));
      assert(!fsM.existsSync(staleFile), 'H3 启动清理应删除超过 1 小时的 health-run-* 残留');
      assert(fsM.existsSync(freshFile), 'H3 启动清理不得删除 1 小时内的并发文件');
      try { fsM.unlinkSync(freshFile); } catch (e) { /* ignore */ }
      const leftover = fsM.readdirSync(pathM.dirname(hf)).filter(function (f) { return /^health-run-/.test(f); });
      assert(leftover.length === 0, 'H3 检查后不应残留 health-run-* 临时文件：' + leftover.join(','));
      const emptyRes = health.check({ runner: function (ps, out) { fsM.writeFileSync(out, '[]'); return { status: 0 }; } });
      assert(emptyRes.ok === false && /未发现物理磁盘/.test(emptyRes.error), 'H3 空数组应返回未发现物理磁盘');
    }
    n++;

    console.log('safety-gates OK (' + n + ' 组断言：A1 approx 拒绝 / G1 内容校验 / G2 大小校验 / A2 硬链接闸门+根校验 / A3 闸门单源 / A4 目标穿越 / A5 根归属边界 / G3 路径归一化 / G4 organize 云同步 / G5 覆盖率算法 / G6 配额聚合 / A6 map 单源 / A7 canonKey 单源 / B3 原子写 / B4 partial / B6 URL 兜底 / G7 配置原子写 / H1 健康分级码 / H2 fmtBytes 单源 / H3 health 执行器注入)');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  }
})().catch(e => { console.error(e && e.message ? e.message : e); process.exit(1); });
