// test/mcp-protocol.js - MCP 协议一致性 + 工具安全闸门测试
//
// 覆盖两层：
//   A. 进程内协议层：initialize / ping / tools/list / tools/call、错误码、
//      注解透传、破坏性工具默认 dry-run、安全负例（受保护路径 / 云同步 / 出扫描范围 / 白名单外）。
//   B. 真实入口子进程：bin/disk-clean-mcp.js —— 验证 stdout 只输出合法 JSON-RPC
//      （一旦有 stray 输出就会破坏协议流，这是 MCP server 最容易踩的坑）。
//
// 隔离：把 USERPROFILE/HOME 指向临时目录，所有状态（~/.disk-clean）都落在沙箱里，
// 绝不触碰真实报告与审计日志。
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { PassThrough } = require('stream');
const { spawn } = require('child_process');
const { PNG } = require('pngjs');

// ---- 隔离 HOME（必须在 require lib/* 之前设置）----
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mcp-test-'));
process.env.USERPROFILE = TMP_HOME;
process.env.HOME = TMP_HOME;
// 运行期隔离探针（P1-14）：自带隔离实现也必须向 all.js 证明 HOME 已指向临时目录
require('./_probe.js')(TMP_HOME);

const audit = require('../lib/audit.js');
const { createServer, ERR } = require('../lib/mcp/server.js');
const { tools, SERVER_INFO, canonKey } = require('../lib/mcp/tools.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }) } catch (e) { /* ignore */ } }
// A9b 成功路径用的合成路径：加入报告白名单但保证不存在（父目录含 Temp 段，满足
// junk-temp 校验）。旧实现用 `if (!fs.existsSync('C:\\TempZone\\Temp'))` 包住整段
// 成功令牌断言——该目录存在时静默跳过，等于没有回归（P3-4）。
const ABSENT_TEMP = 'C:\\TempZone\\Temp\\__dsk_absent_' + process.pid + '_' + Date.now() + '.tmp';

// ---- 路径归一化（回收站匹配的基础）----
// 审计日志记录的是调用方给的原样路径，回收站 $I 记录的是系统写入的规范路径，
// 两者拼写经常不同。下面这组用例覆盖真实失配来源；短名用例在支持 8.3 短名的卷上
// 会真正构造出第二种拼写，不支持时自动降级为其它用例（不影响结论）。
function testCanonKey() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-canon-'));
  try {
    fs.mkdirSync(path.join(root, 'sub'), { recursive: true });

    // 构造一个真实存在的 8.3 短名拼写
    function shortForm(longPath) {
      const parts = longPath.split('\\');
      for (let i = parts.length - 1; i >= 1; i--) {
        if (parts[i].length <= 6) continue;
        for (let n = 1; n <= 9; n++) {
          const cand = parts.slice(0, i).concat(parts[i].slice(0, 6).toUpperCase() + '~' + n, parts.slice(i + 1)).join('\\');
          if (cand.toLowerCase() !== longPath.toLowerCase() && fs.existsSync(cand)) return cand;
        }
      }
      return null;
    }

    const a = canonKey(path.join(root, 'sub'));
    assert(a === canonKey(root.toUpperCase() + '\\SUB'), '大小写归一');
    assert(a === canonKey(path.join(root, 'sub') + '\\'), '尾部分隔符归一');
    assert(a === canonKey(path.join(root, '.', 'sub')), '".\\" 归一');
    assert(a === canonKey(path.join(root, 'sub', '..', 'sub')), '".." 归一');

    // 已不存在（被清理掉）的路径同样要能归一 —— 这是回归重点：
    // 上一版只对父目录 realpath，而清理后父目录已不存在，导致两边各留各的拼写而失配。
    const goneA = canonKey(path.join(root, 'gone-sub', 'Temp'));
    const goneB = canonKey(path.join(root, 'GONE-SUB', 'temp') + '\\');
    assert(goneA === goneB, '不存在的路径也要归一一致（清理后的真实情形）');

    const short = shortForm(root);
    if (short) {
      assert(canonKey(path.join(short, 'sub')) === a, '8.3 短名与长名归一一致（存在时）');
      assert(canonKey(path.join(short, 'gone-sub', 'Temp')) === goneA, '8.3 短名与长名归一一致（不存在时）');
      return 'short-name cases run';
    }
    return 'short names unavailable on this volume';
  } finally {
    rmrf(root);
  }
}

// 与 test/clean-safety.js 同构的合成报告
function synthReport() {
  return {
    summary: { excludes: [], roots: ['C:\\TempZone\\'], totalFiles: 3, totalDirs: 2, totalBytes: 4096 },
    suggestions: [
      { type: 'junk-temp', estBytes: 1000, items: [{ label: '用户临时目录', bytes: 1000, count: 1 }], paths: ['C:\\TempZone\\Temp', ABSENT_TEMP] },
      { type: 'stale-large', estBytes: 500 * 1024 * 1024, items: [{ path: 'C:\\TempZone\\old.mkv', bytes: 500 * 1024 * 1024 }] },
      { type: 'duplicates', estBytes: 2048, groups: [{ size: 1024, keep: 'C:\\TempZone\\keep.txt', removable: ['C:\\TempZone\\dup.txt'], scope: 'user' }] }
    ],
    emptyDirSample: ['C:\\TempZone\\empty-dir'],
    junk: [{ label: '回收站', bytes: 4096 }],
    organizeCandidates: [],
  };
}

// ---------- 进程内协议夹具 ----------
function makeHarness(opts) {
  const input = new PassThrough();
  const output = new PassThrough();
  const pending = new Map();
  const rawLines = [];
  let buf = '';
  output.on('data', function (d) {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      rawLines.push(line);
      let msg = null;
      try { msg = JSON.parse(line) } catch (e) { msg = null }
      if (msg && msg.id !== undefined && msg.id !== null && pending.has(msg.id)) {
        const r = pending.get(msg.id);
        pending.delete(msg.id);
        r(msg);
      }
    }
  });
  const server = createServer({
    tools: (opts && opts.tools) || tools(),
    serverInfo: { name: SERVER_INFO.name, version: SERVER_INFO.version },
    input: input,
    output: output,
    log: function () {},
  });
  let nextId = 1;
  function rpcWithId(id, method, params) {
    return new Promise(function (resolve, reject) {
      const t = setTimeout(function () { reject(new Error('timeout: ' + method)) }, 30000);
      pending.set(id, function (m) { clearTimeout(t); resolve(m) });
      server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: id, method: method, params: params }));
    });
  }
  function rpc(method, params) { return rpcWithId(nextId++, method, params); }
  function raw(text) { server.handleLine(text) }
  function settle() { return new Promise(function (r) { setTimeout(r, 50) }) }
  return { server: server, rpc: rpc, rpcWithId: rpcWithId, raw: raw, settle: settle, rawLines: rawLines };
}

// 取 tools/call 的文本载荷（JSON.stringify(value,null,2)）
function payload(res) {
  assert(res && res.result && Array.isArray(res.result.content), 'result.content 数组存在');
  const text = res.result.content[0].text;
  try { return JSON.parse(text) } catch (e) { return { _raw: text } }
}
function toolError(res) {
  assert(res && res.result && res.result.isError === true, 'isError 应为 true，实际：' + JSON.stringify(res));
  return payload(res);
}
function toolOk(res) {
  assert(res && res.result && !res.result.isError, '不应是错误，实际：' + JSON.stringify(res).slice(0, 400));
  return payload(res);
}

async function main() {
  // ================= A. 进程内协议层 =================
  const h = makeHarness();

  // A-1. 路径归一化（回收站匹配的前提，不需要真实删除）
  const canonNote = testCanonKey();
  console.log('   路径归一化用例: ' + canonNote);

  // A0. 无报告时：依赖报告的工具必须明确报错并给出下一步
  const noReport = toolError(await h.rpc('tools/call', { name: 'disk_report', arguments: {} }));
  assert(/尚无扫描报告/.test(noReport.error) && /disk_scan/.test(noReport.error), 'A0 disk_report 无报告时给出提示');
  const noReportClean = toolError(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp' } }));
  assert(/尚无扫描报告/.test(noReportClean.error), 'A0 disk_clean 无报告时拒绝');
  // P1-3：清空回收站不依赖报告（无报告也必须可用；dry-run 只读回收站规模，不执行清空）
  const noReportRb = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'recycle-bin' } }));
  assert(noReportRb.ok === true && noReportRb.dryRun === true && noReportRb.irreversible === true && typeof noReportRb.confirmToken === 'string',
    'A0 无报告清空回收站 dry-run 应成功并签发 token（P1-3）');

  // A1. initialize 握手
  const init = await h.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert(init.result && init.result.protocolVersion === '2024-11-05', 'A1 protocolVersion');
  assert(init.result.serverInfo && init.result.serverInfo.name === 'disk-clean', 'A1 serverInfo.name');
  assert(init.result.capabilities && init.result.capabilities.tools, 'A1 tools capability');

  // A2. ping
  const ping = await h.rpc('ping', {});
  assert(ping.result && typeof ping.result === 'object', 'A2 ping 返回空对象');

  // A3. tools/list 结构与注解
  const list = (await h.rpc('tools/list', {})).result.tools;
  assert(Array.isArray(list) && list.length >= 12, 'A3 工具数 >=12，实际 ' + list.length);
  const names = list.map(function (t) { return t.name });
  assert(new Set(names).size === names.length, 'A3 工具名唯一');
  for (const t of list) {
    assert(typeof t.name === 'string' && t.name.indexOf('disk_') === 0, 'A3 命名前缀：' + t.name);
    assert(typeof t.description === 'string' && t.description.length > 40, 'A3 描述足够详细：' + t.name);
    assert(t.inputSchema && t.inputSchema.type === 'object', 'A3 inputSchema 是 object：' + t.name);
    assert(Array.isArray(t.inputSchema.required), 'A3 required 数组：' + t.name);
    for (const r of t.inputSchema.required) {
      assert(t.inputSchema.properties && t.inputSchema.properties[r], 'A3 required 字段有定义：' + t.name + '.' + r);
    }
    assert(t.annotations && typeof t.annotations.destructiveHint === 'boolean', 'A3 注解透传：' + t.name);
  }
  const byName = {};
  for (const t of list) byName[t.name] = t;
  assert(byName.disk_scan.annotations.readOnlyHint === true, 'A3 disk_scan 只读');
  assert(byName.disk_scan.inputSchema.properties.mft &&
    byName.disk_scan.inputSchema.properties.mft.type === 'boolean',
    'A3 disk_scan 应有可选 mft 布尔参数');
  // 版本 L：MFT 增量缓存的 refresh 开关必须在三个入口都可选（默认 false = 用缓存）
  for (const toolName of ['disk_scan', 'disk_mftscan', 'disk_quota']) {
    const prop = byName[toolName] && byName[toolName].inputSchema.properties.refresh;
    assert(prop && prop.type === 'boolean', 'A3 ' + toolName + ' 应有可选 refresh 布尔参数');
  }
  assert(/决策/.test(byName.disk_scan.description) && /MFT/.test(byName.disk_scan.description),
    'A3 disk_scan 描述应说明 MFT 概览不作清理决策');
  // M5（v0.32.0）：扫描会写报告/缓存（不改用户文件），且报告含只读建议；不能宣称“不修改任何文件”
  assert(byName.disk_scan.description.indexOf('不修改用户文件') >= 0 && byName.disk_scan.description.indexOf('久未使用的程序') >= 0,
    'M5 disk_scan 描述应说明不修改用户文件（会写报告与本地缓存）并列出只读建议');
  assert(byName.disk_clean.annotations.destructiveHint === true, 'A3 disk_clean 破坏性');
  assert(byName.disk_organize.annotations.destructiveHint === true, 'A3 disk_organize 破坏性');
  assert(byName.disk_dedup.annotations.destructiveHint === true, 'A3 disk_dedup 破坏性');
  assert(byName.disk_health.annotations.readOnlyHint === true, 'A3 disk_health 只读');
  // 决策级只读工具（v0.7.3）：必须严格只读——它们的定位是"帮 AI 判断"，
  // 一旦变成可写就失去"可以随便调"的前提，AI 会不敢用。
  assert(byName.disk_explain_usage, 'A3 存在 disk_explain_usage');
  assert(byName.disk_explain_usage.annotations.readOnlyHint === true, 'A3 disk_explain_usage 只读');
  assert(byName.disk_explain_usage.annotations.destructiveHint === false, 'A3 disk_explain_usage 非破坏');
  assert(byName.disk_explain_usage.annotations.idempotentHint === true, 'A3 disk_explain_usage 幂等');
  assert(byName.disk_safety_check, 'A3 存在 disk_safety_check');
  assert(byName.disk_safety_check.annotations.readOnlyHint === true, 'A3 disk_safety_check 只读');
  assert(byName.disk_safety_check.annotations.destructiveHint === false, 'A3 disk_safety_check 非破坏');
  // M5（v0.32.0）：只读检测工具必须显式锁定 readOnlyHint/非破坏（此前只靠 tools.js 字面量）
  assert(byName.disk_similar_images && byName.disk_similar_images.annotations.readOnlyHint === true && byName.disk_similar_images.annotations.destructiveHint === false,
    'M5 disk_similar_images 必须只读/非破坏');
  assert(byName.disk_oddities && byName.disk_oddities.annotations.readOnlyHint === true && byName.disk_oddities.annotations.destructiveHint === false,
    'M5 disk_oddities 必须只读/非破坏');
  assert(byName.disk_job, 'A3 存在 disk_job（T-03 后台只读任务）');
  assert(byName.disk_job.annotations.readOnlyHint === true && byName.disk_job.annotations.destructiveHint === false,
    'A3 disk_job 必须只读/非破坏');
  assert(byName.disk_job.inputSchema.properties.kind &&
    ['similar', 'mftscan', 'quota', 'healthCheck', 'dedupScan', 'oddities'].every(function (k) {
      return byName.disk_job.inputSchema.properties.kind.enum.indexOf(k) >= 0;
    }), 'A3 disk_job.kind 必须只允许只读任务类型');
  assert(/oddities/.test(byName.disk_job.description) && /oddities/.test(byName.disk_job.inputSchema.properties.args.description || ''),
    'A3/P2-10 disk_job 描述与 args 说明必须列出 oddities（契约与 enum 一致）');
  assert(byName.disk_similar_images.inputSchema.properties.maxFileBytes &&
    byName.disk_similar_images.inputSchema.properties.maxPixels,
    'A3 disk_similar_images 应暴露 maxFileBytes/maxPixels 上限参数');

  // A4. 错误码
  const unknown = await h.rpc('tools/call', { name: 'nope_tool', arguments: {} });
  assert(unknown.error && unknown.error.code === ERR.INVALID_PARAMS, 'A4 未知工具 -> -32602');
  const unknownMethod = await h.rpc('does/not/exist', {});
  assert(unknownMethod.error && unknownMethod.error.code === ERR.METHOD_NOT_FOUND, 'A4 未知方法 -> -32601');
  const noName = await h.rpc('tools/call', { arguments: {} });
  assert(noName.error && noName.error.code === ERR.INVALID_PARAMS, 'A4 缺 name -> -32602');
  h.raw('{ not json');
  await h.settle();
  const parseErr = JSON.parse(h.rawLines[h.rawLines.length - 1]);
  assert(parseErr.error && parseErr.error.code === ERR.PARSE, 'A4 坏 JSON -> -32700');
  h.raw(JSON.stringify({ id: 999, method: 'ping' }));
  await h.settle();
  const invalidReq = JSON.parse(h.rawLines[h.rawLines.length - 1]);
  assert(invalidReq.error && invalidReq.error.code === ERR.INVALID_REQUEST, 'A4 缺 jsonrpc -> -32600');

  // A3c. disk_scan 省略 roots 必须回退到本地盘（旧实现传空 roots，扫 0 个根还返回 ok）
  {
    const eng = require('../lib/engine.js');
    const origRun = eng.run;
    let captured = null;
    eng.run = async function (argv) {
      captured = argv;
      return { exitCode: 0, data: { ok: true, summary: { excludes: [], roots: ['C:\\'] }, suggestions: [], elapsedMs: 1 } };
    };
    try {
      const r = toolOk(await h.rpc('tools/call', { name: 'disk_scan', arguments: { mft: false, suggest: false } }));
      assert(r.ok === true && Array.isArray(captured), 'A3c disk_scan 应调用 engine.run');
      const idx = captured.indexOf('--roots-json');
      assert(idx >= 0 && captured[idx + 1] && captured[idx + 1].length > 0,
        'A3c disk_scan 省略 roots 必须回退本地盘并传 --roots-json，实际 argv=' + JSON.stringify(captured));
      const defRoots = JSON.parse(captured[idx + 1]);
      assert(Array.isArray(defRoots) && defRoots.length > 0 && defRoots.every(function (x) { return /^[A-Za-z]:\\/.test(x); }),
        'A3c 默认根应是规范化盘符根：' + captured[idx + 1]);
    } finally {
      eng.run = origRun;
    }
  }

  // A3b. disk_scan mft:false 应转发 --no-mft，且 mftOverview 不混入 summary/决策字段
  {
    const scanTree = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mcp-scan-'));
    try {
      fs.writeFileSync(path.join(scanTree, 'a.txt'), 'x');
      const scanRes = toolOk(await h.rpc('tools/call', {
        name: 'disk_scan', arguments: { roots: [scanTree], suggest: false, mft: false },
      }));
      assert(scanRes.ok === true, 'A3b disk_scan 应成功');
      assert(/--no-mft/.test(scanRes.mftSkippedReason || ''),
        'A3b mft:false 应透传 --no-mft，实际：' + scanRes.mftSkippedReason);
      assert(scanRes.mftOverview === null, 'A3b mft:false 不应有 mftOverview');
      assert(!/mftOverview/.test(JSON.stringify(scanRes.summary || {})), 'A3b summary 不应包含 mftOverview');
    } finally {
      try { fs.rmSync(scanTree, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
  }

  // 写入合成报告：A0 之后再写，之后的工具都基于它
  audit.writeJson(audit.reportFile(), synthReport());

  // A5. 只读工具（不需要报告）
  const drives = toolOk(await h.rpc('tools/call', { name: 'disk_drives', arguments: {} }));
  assert(drives.ok && Array.isArray(drives.drives), 'A5 disk_drives 返回盘符数组');
  if (drives.drives.length) {
    const d0 = drives.drives[0];
    assert(typeof d0.totalBytes === 'number' && d0.totalBytes > 0, 'A5 容量为真实数值（非目录块数）');
    assert(d0.totalBytes >= d0.freeBytes, 'A5 total >= free');
    assert(typeof d0.usedText === 'string' && /[BKMG T]B/.test(d0.usedText.replace(' ', '')), 'A5 人类可读容量');
  }
  const cfg = toolOk(await h.rpc('tools/call', { name: 'disk_config', arguments: { cmd: 'get' } }));
  assert(cfg.ok && cfg.config && cfg.config.thresholds && cfg.config.thresholds.dupMinBytes === 1048576, 'A5 disk_config get 默认值');
  {
    // T-08：损坏配置时 get 返回默认值 + warning；reset 可恢复
    const cfgLib = require('../lib/config.js');
    const cfgFile = cfgLib.configPath();
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    fs.writeFileSync(cfgFile, '{ "thresholds": { broken', 'utf8');
    const cfgWarn = toolOk(await h.rpc('tools/call', { name: 'disk_config', arguments: { cmd: 'get' } }));
    assert(cfgWarn.ok && cfgWarn.warning && /无法解析/.test(cfgWarn.warning) && cfgWarn.config && cfgWarn.config.thresholds,
      'A5 损坏配置 disk_config get 应返回默认值 + warning：' + JSON.stringify(cfgWarn).slice(0, 200));
    const cfgReset = toolOk(await h.rpc('tools/call', { name: 'disk_config', arguments: { cmd: 'reset' } }));
    assert(cfgReset.ok && cfgReset.reset === true, 'A5 disk_config reset 应恢复损坏配置');
  }
  const badDrive = toolError(await h.rpc('tools/call', { name: 'disk_quota', arguments: { drive: 'nonsense' } }));
  assert(/无效盘符/.test(badDrive.error), 'A5 无效盘符被拒绝');
  const auditRes = toolOk(await h.rpc('tools/call', { name: 'disk_audit', arguments: {} }));
  assert(auditRes.ok && Array.isArray(auditRes.entries), 'A5 disk_audit 返回数组');

  // A6. 未确认的破坏性工具必须 dry-run；hardlink 组必须经服务端真实文件内容校验
  const dedupNoRoots = toolError(await h.rpc('tools/call', { name: 'disk_dedup', arguments: { cmd: 'scan', roots: ['Z:\\nonexistent-root'] } }));
  assert(/不可访问/.test(dedupNoRoots.error), 'A6 dedup 根不可访问时拒绝（不静默返回 0 组）');
  {
    const hlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mcp-hl-'));
    try {
      const data = Buffer.alloc(10, 0x5a);
      const ha = path.join(hlDir, 'a.bin'), hb = path.join(hlDir, 'b.bin'), hc = path.join(hlDir, 'c.bin');
      fs.writeFileSync(ha, data); fs.writeFileSync(hb, data); fs.writeFileSync(hc, Buffer.alloc(10, 0x6b));
      const validGroup = { size: 10, files: [{ path: ha, size: 10 }, { path: hb, size: 10 }] };
      const diffGroup = { size: 10, files: [{ path: ha, size: 10 }, { path: hc, size: 10 }] };
      // R2：先走本会话 disk_dedup cmd=scan，把 ha/hb 登记进会话路径账本；
      // 后续 hardlink 只接受本会话 scan 返回过的路径。
      const hlScan = toolOk(await h.rpc('tools/call', {
        name: 'disk_dedup', arguments: { cmd: 'scan', roots: [hlDir], minBytes: 1 },
      }));
      assert(hlScan.ok === true && Array.isArray(hlScan.groups) && hlScan.groups.length === 1,
        'A6 hlDir scan 应发现 1 组重复：' + JSON.stringify(hlScan).slice(0, 200));
      // R2：scan 之后新建的同内容文件不在会话账本里 → hardlink dry-run 必须被拒绝
      const hd = path.join(hlDir, 'd.bin');
      fs.writeFileSync(hd, data);
      const unseenDry = toolError(await h.rpc('tools/call', {
        name: 'disk_dedup', arguments: { cmd: 'hardlink', groups: [{ size: 10, files: [{ path: ha, size: 10 }, { path: hd, size: 10 }] }] },
      }));
      assert(/本会话/.test(unseenDry.error || ''), 'A6 未在本会话 scan 出现的硬链接路径应被账本拒绝：' + JSON.stringify(unseenDry).slice(0, 160));
      const hlinkDry = toolOk(await h.rpc('tools/call', {
        name: 'disk_dedup', arguments: { cmd: 'hardlink', groups: [validGroup] },
      }));
      assert(hlinkDry.dryRun === true && hlinkDry.groups === 1, 'A6 hardlink 未确认 -> dry-run');
      assert(typeof hlinkDry.confirmToken === 'string', 'A6 hardlink dry-run 签发 confirmToken');
      // G8：调用方自造的两个内容不同文件（approx:false）必须被拒绝，不签发 token
      const hlinkBad = toolError(await h.rpc('tools/call', {
        name: 'disk_dedup', arguments: { cmd: 'hardlink', groups: [diffGroup] },
      }));
      assert(/内容不一致/.test(hlinkBad.error), 'G8 内容不同的 hardlink 组必须被拒绝（实际：' + hlinkBad.error + '）');
      const hlinkNoToken = toolError(await h.rpc('tools/call', {
        name: 'disk_dedup', arguments: { cmd: 'hardlink', groups: [validGroup], confirm: true },
      }));
      assert(/confirmToken/.test(hlinkNoToken.error), 'A6 hardlink confirm:true 无 token 被拒绝（实际：' + hlinkNoToken.error + '）');
      // 回归 P0（2026-12-22）：确认执行的成功路径曾引用未声明的 `results` 抛 ReferenceError，
      // 硬链接已建立但客户端收到 isError。此处必须真实走完 dry-run → confirm:true + token。
      const hlinkExec = toolOk(await h.rpc('tools/call', {
        name: 'disk_dedup', arguments: { cmd: 'hardlink', groups: [validGroup], confirm: true, confirmToken: hlinkDry.confirmToken },
      }));
      assert(hlinkExec.ok === true && hlinkExec.merged >= 1,
        'A6 hardlink confirm 成功路径应返回 ok:true 与 merged，实际：' + JSON.stringify(hlinkExec).slice(0, 300));
      assert(Array.isArray(hlinkExec.results),
        'A6 hardlink confirm 成功路径必须返回 results 数组（旧 P0：results 未定义）');
      assert(typeof hlinkExec.rollbackHint === 'string' && hlinkExec.rollbackHint.length > 0,
        'A6 hardlink 成功应给出 rollbackHint');
      // 成功合并会留下 dedup-map 记录；这里立刻回滚，既覆盖 rollback 的成功路径，
      // 也保证后面"没有可回滚记录"的负例仍然成立（测试之间不能互相污染）。
      const rbDry2 = toolOk(await h.rpc('tools/call', { name: 'disk_dedup', arguments: { cmd: 'rollback' } }));
      assert(typeof rbDry2.confirmToken === 'string', 'A6 rollback dry-run 应签发 confirmToken');
      const rbExec = toolOk(await h.rpc('tools/call', {
        name: 'disk_dedup', arguments: { cmd: 'rollback', confirm: true, confirmToken: rbDry2.confirmToken },
      }));
      assert(rbExec.ok === true && rbExec.restored >= 1,
        'A6 rollback confirm 成功路径应还原硬链接：' + JSON.stringify(rbExec).slice(0, 300));
    } finally { rmrf(hlDir); }
  }
  const rbDry = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'recycle-bin' } }));
  assert(rbDry.dryRun === true && rbDry.irreversible === true, 'A6 recycle-bin 未确认 -> dry-run 且标注不可恢复');
  assert(typeof rbDry.note === 'string' && /不可恢复/.test(rbDry.note), 'A6 recycle-bin 明示不可恢复');
  assert(typeof rbDry.confirmToken === 'string' && rbDry.confirmToken.length > 20, 'A6 dry-run 签发 confirmToken');

  // A6b. 硬链接回滚记录逐组持久化：中途中断时，已完成组必须已有记录
  {
    const dedupLib = require('../lib/dedup.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-dedup-persist-'));
    const mapBefore = dedupLib.readDedupMap().entries;
    try {
      const data = Buffer.alloc(2048, 0x11);
      const files = ['a.bin', 'b.bin', 'c.bin', 'd.bin'].map(function (n) {
        const p = path.join(dir, n); fs.writeFileSync(p, data); return p;
      });
      const groups = [
        { size: data.length, files: [{ path: files[0] }, { path: files[1] }] },
        { size: data.length, files: [{ path: files[2] }, { path: files[3] }] },
      ];
      let done = 0, err = null;
      try {
        dedupLib.hardlinkGroupsPersisting(groups, function () {
          done++;
          if (done === 1) throw new Error('simulated crash');
        });
      } catch (e) { err = e; }
      assert(err && /simulated crash/.test(err.message), '应模拟出中断（实际：' + (err && err.message) + '）');
      const mapAfter = dedupLib.readDedupMap().entries;
      assert(mapAfter.length === mapBefore.length + 1,
        '第一组成功后必须立即持久化回滚记录（before=' + mapBefore.length + ' after=' + mapAfter.length + '）');
      const added = mapAfter.slice(mapBefore.length);
      assert(added[0].keep && added[0].size === data.length,
        '回滚记录必须含真实 keep/size，实际：' + JSON.stringify(added[0]));
      dedupLib.rollbackHardlinks(added);      // 还原硬链接为独立副本
      dedupLib.writeDedupMap(mapBefore);      // 恢复原 map
    } finally {
      rmrf(dir);
    }
  }

  // A6c. 回滚期间新增的 hardlink 记录不得被旧 token 的旧 entries 覆盖丢失
  {
    const dedupLib = require('../lib/dedup.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-dedup-merge-'));
    const mapBefore = dedupLib.readDedupMap().entries;
    try {
      const data = Buffer.alloc(512, 0x22);
      const x = path.join(dir, 'x.bin'), y = path.join(dir, 'y.bin');
      fs.writeFileSync(x, data); fs.linkSync(x, y);
      dedupLib.appendDedupEntries([{ victim: y, keep: x, size: data.length, at: new Date().toISOString() }]);
      const dryRb = toolOk(await h.rpc('tools/call', { name: 'disk_dedup', arguments: { cmd: 'rollback' } }));
      assert(typeof dryRb.confirmToken === 'string', 'A6c rollback dry-run 应返回 confirmToken');
      // 预览之后又新增一条回滚记录（模拟并发的新 hardlink）：旧 token 绑定的 entries 已变，
      // 必须拒绝执行（回滚对象漂移），且不得丢失任何记录。
      const newV = path.join(dir, 'new.bin');
      dedupLib.appendDedupEntries([{ victim: newV, keep: x, size: data.length, at: new Date().toISOString() }]);
      const rrRaw = await h.rpc('tools/call', { name: 'disk_dedup', arguments: { cmd: 'rollback', confirm: true, confirmToken: dryRb.confirmToken } });
      const rrBody = JSON.parse(rrRaw.result.content[0].text);
      assert(rrRaw.result.isError === true && /不匹配|无效/.test(rrBody.error || ''), 'A6c 新增记录后旧回滚 token 必须失效，实际 ' + JSON.stringify(rrBody).slice(0, 160));
      const after = dedupLib.readDedupMap().entries;
      assert(after.some(e => e.victim === newV), 'A6c 不得覆盖预览后新增的回滚记录');
      assert(after.some(e => e.victim === y), 'A6c token 失效时原回滚记录应保持');
    } finally {
      dedupLib.writeDedupMap(mapBefore);
      rmrf(dir);
    }
  }

  // A7. 报告类工具
  const rep0 = toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: {} }));
  assert(rep0.ok && rep0.summary && rep0.summary.totalBytes === 4096, 'A7 disk_report 读取合成报告');
  const repSum = toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: { section: 'summary' } }));
  assert(repSum.section === 'summary' && repSum.value.roots[0] === 'C:\\TempZone\\', 'A7 section 过滤');
  const repBad = toolError(await h.rpc('tools/call', { name: 'disk_report', arguments: { section: 'nonexistent' } }));
  assert(/无此字段/.test(repBad.error), 'A7 未知 section 报错');
  const repProto = toolError(await h.rpc('tools/call', { name: 'disk_report', arguments: { section: '__proto__' } }));
  assert(/无此字段/.test(repProto.error), 'A7 原型键 section 不得命中继承属性：' + repProto.error);
  // A7b. 渐进式返回：section + offset 分页必须与完整列表一致
  const suggAll = toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: { section: 'suggestions', limit: 100 } }));
  const sugg1 = toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: { section: 'suggestions', limit: 1, offset: 0 } }));
  assert(sugg1.value.length === 1 && sugg1.total === suggAll.value.length, 'A7b 分页返回 total');
  assert(sugg1.nextOffset === 1, 'A7b nextOffset 指向下一页');
  const sugg2 = toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: { section: 'suggestions', limit: 1, offset: sugg1.nextOffset } }));
  assert(JSON.stringify(sugg2.value[0]) === JSON.stringify(suggAll.value[1]), 'A7b offset 续读与完整列表一致');

  // A8. 安全负例：受保护路径 / 云同步 / 出扫描范围 / 白名单外
  // 用默认 dry-run 调用：这些路径在 dry-run 阶段就会被 guard/白名单拒绝，拿不到 token。
  const cases = [
    ['C:\\Windows\\System32\\kernel32.dll', /受保护的系统路径/, '受保护系统路径'],
    ['C:\\TempZone\\OneDrive\\temp', /OneDrive 云同步/, 'OneDrive 云同步'],
    ['D:\\Elsewhere\\Temp', /不在扫描范围内/, '出扫描范围'],
    ['C:\\TempZone\\not-in-whitelist', /不在建议清单|不在临时/, '白名单外'],
  ];
  for (const c of cases) {
    const r = toolError(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', paths: [c[0]] } }));
    assert(c[1].test(r.error), 'A8 ' + c[2] + ' 被拒绝（实际：' + r.error + '）');
  }
  // confirm:true 单独不再足够：没有 dry-run 签发的 token 一律拒绝。
  const noToken = toolError(await h.rpc('tools/call', {
    name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp'], confirm: true },
  }));
  assert(/confirmToken/.test(noToken.error), 'A8 confirm:true 无 token 被拒绝（实际：' + noToken.error + '）');

  // A8c. 自动提取必须过滤受保护路径（真实报告里 junk-temp.paths 会含 C:\Windows\Temp）
  {
    const saved = audit.readJson(audit.reportFile());
    try {
      audit.writeJson(audit.reportFile(), {
        summary: { excludes: [], roots: ['C:\\'], totalFiles: 0, totalDirs: 0, totalBytes: 0 },
        suggestions: [{ type: 'junk-temp', estBytes: 10, items: [], paths: ['C:\\Windows\\Temp', 'C:\\Users\\Test\\AppData\\Local\\Temp'] }],
        emptyDirSample: [],
      });
      // R2：会话路径账本——先在本会话 disk_report 读到这份报告，其候选才进入账本。
      toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: {} }));
      const r = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp' } }));
      assert(r.dryRun === true && r.pathCount === 1, 'A8c 自动提取应过滤受保护路径，实际 ' + JSON.stringify(r.paths));
      assert((r.paths || []).indexOf('C:\\Windows\\Temp') < 0, 'A8c 受保护路径不得进入候选');
      assert((r.paths || []).indexOf('C:\\Users\\Test\\AppData\\Local\\Temp') >= 0, 'A8c 合法临时路径应保留');
    } finally {
      audit.writeJson(audit.reportFile(), saved);
    }
  }

  // A9. 白名单内 + 未确认 -> dry-run，且绝不产生审计记录
  const before = audit.readAudit().length;
  const dry = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp'] } }));
  assert(dry.dryRun === true && dry.pathCount === 1, 'A9 白名单内未确认 -> dry-run');
  assert(typeof dry.confirmToken === 'string', 'A9 dry-run 返回 confirmToken');
  assert(audit.readAudit().length === before, 'A9 dry-run 不写审计日志');

  // A9b. 两阶段 token：参数篡改 / 一次性 / 跨会话 / 过期
  {
    const tokenLib = require('../lib/mcp/token.js');
    const tampered = toolError(await h.rpc('tools/call', {
      name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Other'], confirm: true, confirmToken: dry.confirmToken },
    }));
    assert(/不匹配/.test(tampered.error), 'A9b 篡改 paths 后 token 失效（实际：' + tampered.error + '）');

    // 正确 token 必须被接受：用保证不存在的白名单路径，执行器返回“0 项成功”的
    // 业务失败，但错误绝不能是令牌无效——这证明两阶段门禁放行了正确 token。
    const dryAbsent = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', paths: [ABSENT_TEMP] } }));
    assert(dryAbsent.dryRun === true && typeof dryAbsent.confirmToken === 'string', 'A9b 不存在路径 dry-run 也应签发 token');
    const exec1 = toolError(await h.rpc('tools/call', {
      name: 'disk_clean', arguments: { type: 'junk-temp', paths: [ABSENT_TEMP], confirm: true, confirmToken: dryAbsent.confirmToken },
    }));
    assert(/没有文件被移入回收站/.test(exec1.error || ''),
      'A9b 正确 token 应通过校验并进入执行器（0 项成功的业务失败）：' + JSON.stringify(exec1).slice(0, 200));
    assert(!/confirmToken|无效或已被使用/.test(exec1.error || ''),
      'A9b 正确 token 不得被令牌门禁拒绝：' + JSON.stringify(exec1).slice(0, 200));
    const reused = toolError(await h.rpc('tools/call', {
      name: 'disk_clean', arguments: { type: 'junk-temp', paths: [ABSENT_TEMP], confirm: true, confirmToken: dryAbsent.confirmToken },
    }));
    assert(/无效或已被使用/.test(reused.error), 'A9b token 一次性（实际：' + reused.error + '）');

    const dry3 = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp'] } }));
    const h2 = makeHarness();
    const cross = toolError(await h2.rpc('tools/call', {
      name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp'], confirm: true, confirmToken: dry3.confirmToken },
    }));
    assert(/无效或已被使用/.test(cross.error), 'A9b token 不能跨会话（实际：' + cross.error + '）');

    const sess = { id: 'unit', tokens: new Map() };
    const expired = tokenLib.issue(sess, { tool: 't', action: 'a', payload: { p: 1 }, ttlMs: -1 });
    const expRes = tokenLib.consume(sess, expired, { tool: 't', action: 'a', payload: { p: 1 } });
    assert(!expRes.ok && /过期/.test(expRes.reason), 'A9b 过期 token 被拒绝');

    // A9c. token Map 不会无限增长：签发时清理过期项，超过上限淘汰最旧
    const capSess = { id: 'cap', tokens: new Map() };
    tokenLib.issue(capSess, { tool: 't', action: 'a', payload: {}, ttlMs: -1 });
    tokenLib.issue(capSess, { tool: 't', action: 'a', payload: {} });
    assert(capSess.tokens.size === 1, 'A9c 签发时应清理过期 token，实际 size=' + capSess.tokens.size);
    for (let i = 0; i < tokenLib.MAX_TOKENS_PER_SESSION + 5; i++) {
      tokenLib.issue(capSess, { tool: 't', action: 'a', payload: { i } });
    }
    assert(capSess.tokens.size === tokenLib.MAX_TOKENS_PER_SESSION,
      'A9c token Map 不得超过上限，实际 ' + capSess.tokens.size);
  }

  // A9e. olderThan（v0.12）：dry-run 年龄展开 + token 绑定 olderThan + 账本校验
  {
    const saved = audit.readJson(audit.reportFile());
    const base = path.join(path.dirname(os.tmpdir()), 'dsk-mcp-age-' + process.pid + '-' + Date.now());
    const tempRoot = path.join(base, 'Temp');
    const extraRoot = path.join(base, 'other', 'Temp');
    fs.mkdirSync(tempRoot, { recursive: true });
    fs.mkdirSync(extraRoot, { recursive: true });
    const oldA = path.join(tempRoot, 'oldA.dat');
    const oldB = path.join(tempRoot, 'oldB.dat');
    const newF = path.join(tempRoot, 'new.dat');
    const extraOld = path.join(extraRoot, 'extra.dat');
    fs.writeFileSync(oldA, Buffer.alloc(100, 'a'));
    fs.writeFileSync(oldB, Buffer.alloc(100, 'b'));
    fs.writeFileSync(newF, Buffer.alloc(100, 'c'));
    fs.writeFileSync(extraOld, Buffer.alloc(50, 'e'));
    const ps = [oldA, oldB, extraOld].map(function (p) {
      const q = p.replace(/'/g, "''");
      return "$i=Get-Item -LiteralPath '" + q + "' -Force; $i.CreationTime=(Get-Date).AddDays(-3); $i.LastWriteTime=(Get-Date).AddDays(-3);";
    }).join(' ');
    require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 120000, windowsHide: true });
    try {
      audit.writeJson(audit.reportFile(), {
        summary: { excludes: [], roots: [base], totalFiles: 4, totalDirs: 2, totalBytes: 350 },
        suggestions: [{ type: 'junk-temp', estBytes: 200, items: [{ label: '用户临时目录', bytes: 200, count: 2 }], paths: [tempRoot] }],
        emptyDirSample: [],
      });
      toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: {} }));
      const dryAge = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', olderThan: '1d' } }));
      assert(dryAge.dryRun === true && dryAge.olderThan === '1d', 'A9e olderThan dry-run 应回显');
      assert(dryAge.pathCount === 2, 'A9e 应只展开出 2 个超龄项，实际 ' + JSON.stringify(dryAge.paths));
      assert((dryAge.paths || []).some(function (p) { return /oldA\.dat$/i.test(p); }) &&
        !(dryAge.paths || []).some(function (p) { return /new\.dat$/i.test(p); }), 'A9e 展开应含旧文件、不含新文件');
      assert(typeof dryAge.confirmToken === 'string', 'A9e dry-run 应签发 token');
      // 展开出的具体路径必须登记进本会话账本（confirm 才能通过 ledger 校验）
      const ledgerLib = require('../lib/mcp/ledger.js');
      assert(ledgerLib.has(h.server.session, oldA) && ledgerLib.has(h.server.session, oldB), 'A9e 展开路径应登记进会话账本');

      const tamperedAge = toolError(await h.rpc('tools/call', {
        name: 'disk_clean', arguments: { type: 'junk-temp', paths: dryAge.paths, olderThan: '2d', confirm: true, confirmToken: dryAge.confirmToken },
      }));
      assert(/不匹配/.test(tamperedAge.error || ''), 'A9e 篡改 olderThan 后 token 失效（实际：' + tamperedAge.error + '）');

      const unseen = toolError(await h.rpc('tools/call', {
        name: 'disk_clean', arguments: { type: 'junk-temp', paths: [extraOld], olderThan: '1d' },
      }));
      assert(/路径不在本会话已见/.test(unseen.error || ''), 'A9e 未登记的输入候选应被账本拒绝（实际：' + JSON.stringify(unseen).slice(0, 160) + '）');

      // 正确 token 必须被接受：先删掉夹具旧文件，让执行器以"没有超过指定年龄的候选"失败，
      // 但错误绝不能是令牌无效（与 A9b 的 absent 路径手法一致，不真的往回收站丢文件）。
      fs.unlinkSync(oldA); fs.unlinkSync(oldB);
      const execAge = toolError(await h.rpc('tools/call', {
        name: 'disk_clean', arguments: { type: 'junk-temp', paths: dryAge.paths, olderThan: '1d', confirm: true, confirmToken: dryAge.confirmToken },
      }));
      assert(/没有超过指定年龄/.test(execAge.error || ''), 'A9e 正确 token 应通过校验并进入验证（实际：' + JSON.stringify(execAge).slice(0, 200) + '）');
      assert(!/confirmToken|无效或已被使用|不匹配/.test(execAge.error || ''), 'A9e 正确 token 不得被令牌门禁拒绝');
    } finally {
      audit.writeJson(audit.reportFile(), saved);
      rmrf(base);
    }
  }

  // A9f. v0.19 续跑游标：cursor 过滤 + 进 token payload + token 绑定 cutoffMs
  {
    const saved = audit.readJson(audit.reportFile());
    const base = path.join(path.dirname(os.tmpdir()), 'dsk-mcp-cursor-' + process.pid + '-' + Date.now());
    const tempRoot = path.join(base, 'Temp');
    fs.mkdirSync(tempRoot, { recursive: true });
    const files = [];
    for (let i = 1; i <= 5; i++) {
      const fp = path.join(tempRoot, 'c' + i + '.dat');
      fs.writeFileSync(fp, Buffer.alloc(10 * i, 'x'));
      files.push(fp);
    }
    const ps = files.map(function (p) {
      const q = p.replace(/'/g, "''");
      return "$i=Get-Item -LiteralPath '" + q + "' -Force; $i.CreationTime=(Get-Date).AddDays(-3); $i.LastWriteTime=(Get-Date).AddDays(-3);";
    }).join(' ');
    require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 120000, windowsHide: true });
    const cleanLib = require('../lib/clean.js');
    try {
      const crep = {
        summary: { excludes: [], roots: [base], totalFiles: 5, totalDirs: 1, totalBytes: 150 },
        suggestions: [{ type: 'junk-temp', estBytes: 150, items: [{ label: '用户临时目录', bytes: 150, count: 5 }], paths: [tempRoot] }],
        emptyDirSample: [],
      };
      audit.writeJson(audit.reportFile(), crep);
      toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: {} }));
      // 用 buildPlan 算前 2 项的游标（等价于上一批的 nextCursor）
      const p1 = cleanLib.buildPlan('junk-temp', [tempRoot], crep, { olderThan: '1d', limit: 2 });
      assert(p1.ok && p1.paths.length === 2 && typeof p1.nextCursor === 'string', 'A9f 基准计划应有 2 项 + nextCursor');
      const cur = p1.nextCursor;
      const dry2 = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', olderThan: '1d', cursor: cur } }));
      assert(dry2.dryRun === true && dry2.cursor === cur && dry2.pathCount === 3 && dry2.remaining === 0 && dry2.truncated === false,
        'A9f cursor dry-run 应只返回游标之后的 3 项：' + JSON.stringify({ n: dry2.pathCount, r: dry2.remaining, c: dry2.cursor, tr: dry2.truncated }));
      assert(dry2.paths.every(function (p) { return p.toLowerCase() > p1.paths[1].toLowerCase(); }), 'A9f cursor 之后应为排序在后的文件');
      // token 记录必须绑定 cutoffMs 与 cursor（confirm 用同一个 cutoff 复算，避免 Date.now() 漂移）
      const rec = h.server.session.tokens.get(dry2.confirmToken);
      assert(rec && rec.data && typeof rec.data.cutoffMs === 'number' && rec.data.cursor === cur,
        'A9f token 应绑定 cutoffMs 与 cursor：' + JSON.stringify(rec && rec.data));
      // token payload 绑定 cursor：用同一解码键的非规范编码（大小写不同）伪造 cursor → 必须不匹配。
      // 若 cursor 不进 payload，该请求会通过 consume 进入执行器（错误将是「没有超过指定年龄」而非「不匹配」）。
      const keyRaw = Buffer.from(cur.slice(3), 'base64').toString('utf8');
      const altCur = 'k1:' + Buffer.from(keyRaw.toUpperCase(), 'utf8').toString('base64');
      assert(altCur !== cur, 'A9f 非规范编码应不同于原 cursor');
      // 先删掉本批文件：这样即使注入「cursor 不进 payload」让 consume 放行，也只会走到
      // 「没有超过指定年龄」的业务失败，不会真的把夹具移入回收站。
      for (const p of dry2.paths) fs.unlinkSync(p);
      const altTry = toolError(await h.rpc('tools/call', {
        name: 'disk_clean', arguments: { type: 'junk-temp', paths: dry2.paths, olderThan: '1d', cursor: altCur, confirm: true, confirmToken: dry2.confirmToken },
      }));
      assert(/不匹配/.test(altTry.error || ''), 'A9f 篡改 cursor 编码后 token 应不匹配（cursor 进 payload）：' + JSON.stringify(altTry).slice(0, 200));
      // 正确 cursor + token 必须通过门禁并进入验证（0 候选业务失败），而非令牌错误
      const exec2 = toolError(await h.rpc('tools/call', {
        name: 'disk_clean', arguments: { type: 'junk-temp', paths: dry2.paths, olderThan: '1d', cursor: cur, confirm: true, confirmToken: dry2.confirmToken },
      }));
      assert(/没有超过指定年龄/.test(exec2.error || ''), 'A9f 正确 cursor + token 应通过门禁进入验证：' + JSON.stringify(exec2).slice(0, 200));
      assert(!/confirmToken|无效或已被使用|不匹配/.test(exec2.error || ''), 'A9f 正确 cursor 不得被令牌门禁拒绝');
      // 游标之后已无候选（剩余 2 项都在游标之前）→ 明确报错，不静默返回旧批次
      const stale = toolError(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', olderThan: '1d', cursor: cur } }));
      assert(/cursor 之后/.test(stale.error || ''), 'A9f 游标之后无候选应明确报错：' + JSON.stringify(stale).slice(0, 200));
    } finally {
      audit.writeJson(audit.reportFile(), saved);
      rmrf(base);
    }
  }

  // A9g. v0.19 账本校验先于 token.consume：账本拒绝不消耗一次性 token；peek 不消费
  {
    const saved = audit.readJson(audit.reportFile());
    try {
      audit.writeJson(audit.reportFile(), synthReport());
      toolOk(await h.rpc('tools/call', { name: 'disk_report', arguments: {} }));
      const dryL = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp'] } }));
      const tokenLib = require('../lib/mcp/token.js');
      // 用未登记的路径（含 temp 段 → 白名单逃生通道放行，但不在会话账本）触发账本拒绝
      const rejected = toolError(await h.rpc('tools/call', {
        name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp\\unseen-sub'], confirm: true, confirmToken: dryL.confirmToken },
      }));
      assert(/路径不在本会话已见/.test(rejected.error || ''), 'A9g 未登记路径应被账本拒绝：' + JSON.stringify(rejected).slice(0, 160));
      // token 必须仍有效（未被消费）：原样重试应通过令牌门禁，进入执行器（路径不存在 → 0 项业务失败）
      const retry = toolError(await h.rpc('tools/call', {
        name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp'], confirm: true, confirmToken: dryL.confirmToken },
      }));
      assert(/没有文件被移入回收站/.test(retry.error || ''), 'A9g 账本拒绝后 token 应仍可用（未被消耗）：' + JSON.stringify(retry).slice(0, 200));
      assert(!/confirmToken|无效或已被使用/.test(retry.error || ''), 'A9g 重试不得报 token 无效/已使用');
      // peek 校验基础项但不消费；consume 才删除
      const sess = { id: 'unit-peek', tokens: new Map() };
      const tk = tokenLib.issue(sess, { tool: 'disk_clean', action: 'clean', payload: { type: 'x' } });
      const pk = tokenLib.peek(sess, tk, { tool: 'disk_clean', action: 'clean' });
      assert(pk.ok === true && sess.tokens.has(tk), 'A9g peek 不应消费 token');
      const cs = tokenLib.consume(sess, tk, { tool: 'disk_clean', action: 'clean', payload: { type: 'x' } });
      assert(cs.ok === true && !sess.tokens.has(tk), 'A9g consume 后才删除 token');
      // planOptsForClean：confirm 复算计划优先用 token 绑定的 cutoffMs（不被 now 覆盖）
      const { planOptsForClean } = require('../lib/mcp/tools.js');
      const po = planOptsForClean({ olderThan: '1d', cursor: 'k1:abc' }, { data: { cutoffMs: 123456 } });
      assert(po.olderThan === '1d' && po.cursor === 'k1:abc' && po.cutoffMs === 123456, 'A9g planOptsForClean 应带 token cutoffMs：' + JSON.stringify(po));
      const po2 = planOptsForClean({ olderThan: '1d' }, { data: { cutoffMs: null } });
      assert(po2.olderThan === '1d' && po2.cutoffMs === undefined, 'A9g 无 cutoffMs 的 token 不应注入假阈值');
      // 漂移模拟：token 绑定旧 cutoff 时，即使 now 晚很多，展开仍按旧阈值（新文件不被纳入）
      const cleanLib = require('../lib/clean.js');
      const driftBase = path.join(path.dirname(os.tmpdir()), 'dsk-mcp-drift-' + process.pid + '-' + Date.now());
      const driftRoot = path.join(driftBase, 'Temp');
      fs.mkdirSync(driftRoot, { recursive: true });
      try {
        const f1 = path.join(driftRoot, 'edge.dat');
        fs.writeFileSync(f1, 'x');
        const ps1 = "$i=Get-Item -LiteralPath '" + f1.replace(/'/g, "''") + "' -Force; $i.CreationTime=(Get-Date).AddDays(-2); $i.LastWriteTime=(Get-Date).AddDays(-2);";
        require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps1], { timeout: 120000, windowsHide: true });
        const stF = fs.statSync(f1);
        const cutoffOld = stF.mtimeMs + 1; // 仅比 f1 的 mtime 晚 1ms：f1 算旧、别的都算新
        const drep = { summary: { excludes: [], roots: [driftBase] }, suggestions: [{ type: 'junk-temp', estBytes: 1, items: [], paths: [driftRoot] }], emptyDirSample: [] };
        const fixed = cleanLib.buildPlan('junk-temp', [driftRoot], drep, { olderThan: '1d', cutoffMs: cutoffOld, now: stF.mtimeMs + 1000 * 24 * 3600 * 1000 });
        assert(fixed.ok === true && fixed.paths.length === 1 && fixed.cutoffMs === cutoffOld,
          'A9g 绑定 cutoffMs 时 now 再晚也只展开阈值内的旧文件：' + JSON.stringify({ n: fixed.paths && fixed.paths.length, c: fixed.cutoffMs }));
        const fresh = cleanLib.buildPlan('junk-temp', [driftRoot], drep, { olderThan: '1d', now: stF.mtimeMs + 1000 * 24 * 3600 * 1000 });
        assert(fresh.ok === false || fresh.paths.length === 1, 'A9g 对照：无 cutoffMs 时按 now 重新计算');
      } finally { rmrf(driftBase); }
    } finally { audit.writeJson(audit.reportFile(), saved); }
  }

  // A9h. v0.22 定向快速垃圾扫描（disk_scan quick:true）
  {
    const saved = audit.readJson(audit.reportFile());
    const base = path.join(path.dirname(path.dirname(path.dirname(os.tmpdir()))), 'dsk-mcp-quick-' + process.pid + '-' + Date.now());
    const tempDir = path.join(base, 'Users', 'QuickUser', 'AppData', 'Local', 'Temp');
    const tempFile = path.join(tempDir, 'q.tmp');
    fs.mkdirSync(tempDir, { recursive: true });
    fs.writeFileSync(tempFile, 'x'.repeat(64));
    try {
      const qr = toolOk(await h.rpc('tools/call', { name: 'disk_scan', arguments: { roots: [base], quick: true, suggest: true, mft: false } }));
      assert(qr.ok === true && qr.quick === true && qr.quickScope && qr.quickScope.rootsFound === 1 && qr.quickScope.profiles === 1,
        'A9h quick:true 应返回 quick:true 与 quickScope：' + JSON.stringify({ ok: qr.ok, quick: qr.quick, scope: qr.quickScope, err: qr.error }).slice(0, 240));
      assert(Array.isArray(qr.summary.roots) && qr.summary.roots.length === 1 && qr.summary.roots[0].toLowerCase() === tempDir.toLowerCase(),
        'A9h quick 报告 summary.roots 应为枚举出的垃圾根：' + JSON.stringify(qr.summary && qr.summary.roots));
      const qidx = (qr.suggestionIndex || []).find(function (s) { return s.type === 'junk-temp'; });
      assert(qidx && qidx.estBytes >= 64, 'A9h quick 报告应含 junk-temp 建议：' + JSON.stringify(qr.suggestionIndex));
      const qd = toolOk(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp' } }));
      assert(qd.dryRun === true && qd.pathCount === 1 && qd.paths[0].toLowerCase() === tempFile.toLowerCase(),
        'A9h quick 报告可直接进入 disk_clean dry-run（白名单/guard 仍生效）：' + JSON.stringify(qd).slice(0, 200));
      const badQuick = toolError(await h.rpc('tools/call', { name: 'disk_scan', arguments: { roots: [base, base], quick: true, suggest: true, mft: false } }));
      assert(/quick|仅需要一个扫描根/.test(badQuick.error || ''), 'A9h quick 多根应被拒绝：' + JSON.stringify(badQuick).slice(0, 160));
    } finally {
      audit.writeJson(audit.reportFile(), saved);
      rmrf(base);
    }
  }

  // A10. 类型缺少候选时明确报错（不静默跳过）
  const emptyCand = toolError(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'empty-dirs', paths: ['C:\\TempZone\\nope'] } }));
  assert(/不在空文件夹清单/.test(emptyCand.error), 'A10 empty-dirs 白名单外拒绝');

  // A11. organize plan（合成报告无散落目录 -> 空计划但 ok）
  const orgPlan = toolOk(await h.rpc('tools/call', { name: 'disk_organize', arguments: { cmd: 'plan' } }));
  assert(orgPlan.ok === true, 'A11 organize plan 可执行');
  assert(typeof orgPlan.confirmToken === 'string', 'A11 plan 返回 confirmToken');
  const orgNoToken = toolError(await h.rpc('tools/call', {
    name: 'disk_organize', arguments: { cmd: 'apply', items: [{ src: 'C:\\TempZone\\x', dst: 'C:\\整理区\\其他\\x' }], confirm: true },
  }));
  assert(/confirmToken/.test(orgNoToken.error), 'A11 apply confirm:true 无 token 被拒绝（实际：' + orgNoToken.error + '）');
  const orgUnseen = toolError(await h.rpc('tools/call', {
    name: 'disk_organize', arguments: { cmd: 'apply', items: [{ src: 'C:\\TempZone\\x', dst: 'C:\\整理区\\其他\\x' }] },
  }));
  assert(/本会话/.test(orgUnseen.error || ''), 'A11 未在本会话 plan 出现的整理项 dry-run 应被账本拒绝：' + JSON.stringify(orgUnseen).slice(0, 160));
  const dedupRb = toolError(await h.rpc('tools/call', { name: 'disk_dedup', arguments: { cmd: 'rollback' } }));
  assert(/没有可回滚/.test(dedupRb.error), 'A11 dedup rollback 无记录明确报错');
  const orgBad = toolError(await h.rpc('tools/call', { name: 'disk_organize', arguments: { cmd: 'apply', items: [] } }));
  assert(/缺少 items/.test(orgBad.error), 'A11 apply 缺 items 拒绝');
  const orgUnknown = toolError(await h.rpc('tools/call', { name: 'disk_organize', arguments: { cmd: 'nuke' } }));
  assert(/未知命令/.test(orgUnknown.error), 'A11 未知 cmd 拒绝');

  // A11b. disk_safety_check（v0.7.3 决策级只读工具）
  // 关键断言：它必须与 lib/guard.js 的判定**完全一致**——它存在的意义就是
  // "删之前先问闸门会不会拦"，如果这里的结果和实际执行时不一致，比没有这个工具更危险。
  const safety = toolOk(await h.rpc('tools/call', {
    name: 'disk_safety_check',
    arguments: { paths: ['C:\\Windows\\System32', 'C:\\Users\\x\\AppData\\Local\\Temp', 'C:\\Users\\x\\Desktop'], roots: ['C:\\Users\\x', 'C:\\Windows'], excludes: [] },
  }));
  assert(safety.ok === true && safety.checked === 3, 'A11b safety_check 检查 3 条');
  assert(safety.allSafe === false, 'A11b 含受保护路径时 allSafe 应为 false');
  const sr = safety.results;
  assert(sr[0].protected === true && sr[0].verdict === 'blocked', 'A11b Windows 路径判定 blocked');
  assert(/windows/.test(sr[0].reason || ''), 'A11b 给出命中段名而非空原因');
  assert(sr[1].tempLike === true && sr[1].verdict === 'temp-reseedable', 'A11b Temp 判定可重建');
  assert(sr[2].safe === true && sr[2].verdict === 'allowed', 'A11b 普通用户目录判定 allowed');
  // 与 guard 直连对照：工具结论必须与闸门一致
  const guardLib = require('../lib/guard.js');
  assert(sr[0].protected === guardLib.isProtectedPath('c:\\windows\\system32'),
    'A11b 判定必须与 lib/guard.js 一致（这是本工具的全部价值）');
  const safetyEmpty = toolError(await h.rpc('tools/call', { name: 'disk_safety_check', arguments: { paths: [] } }));
  assert(/paths/.test(safetyEmpty.error), 'A11b 空 paths 明确报错');

  // v0.41.0：disk_safety_check 补齐只读保留对象 / 扫描排除项 / 扫描范围外 / 备份树
  //（与 clean/organize/dedup 实际闸门一致；旧实现只判受保护/云同步）
  {
    const g = toolOk(await h.rpc('tools/call', {
      name: 'disk_safety_check',
      arguments: {
        paths: [
          'C:\\Users\\x\\.ollama\\models\\m.gguf',
          'C:\\Users\\x\\Keep\\a.txt',
          'D:\\outside\\b.txt',
          'C:\\Users\\x\\backup\\Users\\y\\AppData\\Local\\Temp',
        ],
        roots: ['C:\\Users\\x', 'D:\\'],
        excludes: ['C:\\Users\\x\\Keep'],
      },
    }));
    assert(g.ok === true && g.checked === 4 && g.allSafe === false, 'v0.41.0 safety_check 闸门检查 4 条');
    const gr = g.results;
    assert(gr[0].safe === false && gr[0].readonly === true && gr[0].gate === 'readonly' && gr[0].verdict === 'blocked-gate' && /只读保留/.test(gr[0].reason || ''),
      '只读保留对象（Ollama 模型）应被拒绝：' + JSON.stringify(gr[0]));
    assert(gr[1].safe === false && gr[1].excluded === true && gr[1].gate === 'excluded',
      '扫描排除项应被拒绝：' + JSON.stringify(gr[1]));
    assert(gr[2].safe === true, 'D:\\outside 在 roots 内且无其它规则命中应放行：' + JSON.stringify(gr[2]));
    assert(gr[3].safe === false && gr[3].backup === true && gr[3].gate === 'backup',
      '备份树路径应被拒绝：' + JSON.stringify(gr[3]));
    const g2 = toolOk(await h.rpc('tools/call', {
      name: 'disk_safety_check',
      arguments: { paths: ['D:\\outside\\b.txt'], roots: ['C:\\Users\\x'], excludes: [] },
    }));
    assert(g2.results[0].safe === false && g2.results[0].outsideRoots === true && g2.results[0].gate === 'outside-roots',
      '扫描范围外应被拒绝：' + JSON.stringify(g2.results[0]));
    // 未传 roots/excludes 时回退最近报告的 summary.roots / summary.excludes
    const savedRep = audit.readJson(audit.reportFile());
    try {
      audit.writeJson(audit.reportFile(), { summary: { excludes: ['C:\\ZoneQ\\keep'], roots: ['C:\\ZoneQ'] }, suggestions: [] });
      const g3 = toolOk(await h.rpc('tools/call', {
        name: 'disk_safety_check',
        arguments: { paths: ['C:\\ZoneQ\\ok.txt', 'C:\\ZoneQ\\keep\\x.txt', 'C:\\Other\\y.txt'] },
      }));
      assert(g3.gates && g3.gates.rootsFrom === 'report' && g3.gates.roots === 1 && g3.gates.excludes === 1,
        '未传 roots/excludes 时应回退最近报告的 summary：' + JSON.stringify(g3.gates));
      assert(g3.results[0].safe === true && g3.results[1].excluded === true && g3.results[2].outsideRoots === true,
        '报告 roots/excludes 应参与判定：' + JSON.stringify(g3.results));
    } finally {
      if (savedRep) audit.writeJson(audit.reportFile(), savedRep);
      else { try { require('fs').unlinkSync(audit.reportFile()); } catch (e) { /* ignore */ } }
    }
  }

  // A11c. disk_explain_usage 依赖报告：无报告时必须给"下一步"而不是空结果
  const explainNoRep = await h.rpc('tools/call', { name: 'disk_explain_usage', arguments: {} });
  assert(explainNoRep.result, 'A11c explain_usage 有响应');
  const exText = JSON.stringify(explainNoRep.result);
  assert(explainNoRep.result.isError === true || /disk_scan/.test(exText),
    'A11c 无报告时应报错并指引先 disk_scan，实际：' + exText.slice(0, 200));
  // v0.18：explain_usage 的 stale 包含 old-files（此前只认 stale-large / created-old）
  {
    const savedRep = audit.readJson(audit.reportFile());
    try {
      audit.writeJson(audit.reportFile(), {
        summary: { excludes: [], roots: ['C:\\TempZone'], totalBytes: 4096 },
        suggestions: [{ type: 'old-files', title: '清理老旧文件（用户区）', risk: 'medium', estBytes: 2048, items: [{ path: 'C:\\TempZone\\old.bin', bytes: 2048 }] }],
        category: [], junk: [],
      });
      const exOld = toolOk(await h.rpc('tools/call', { name: 'disk_explain_usage', arguments: { section: 'stale' } }));
      assert(exOld.ok === true && Array.isArray(exOld.stale) && exOld.stale.some(function (s) { return s.type === 'old-files'; }),
        'A11c explain_usage stale 应包含 old-files（v0.18）：' + JSON.stringify(exOld).slice(0, 200));
    } finally {
      if (savedRep) audit.writeJson(audit.reportFile(), savedRep);
      else { try { require('fs').unlinkSync(audit.reportFile()); } catch (e) { /* ignore */ } }
    }
  }

  // A9d. R2：会话内路径约束——破坏性工具只接受本会话 scan/report/plan 返回过的路径
  {
    const hL = makeHarness();
    const blocked = toolError(await hL.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp'] } }));
    assert(/本会话/.test(blocked.error || ''), 'A9d 新会话未经 scan/report 的路径必须被账本拒绝：' + JSON.stringify(blocked).slice(0, 200));
    // 本会话 disk_report 读取报告后，报告候选进入账本 → 同一路径 dry-run 通过
    toolOk(await hL.rpc('tools/call', { name: 'disk_report', arguments: { section: 'suggestions' } }));
    const allowed = toolOk(await hL.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'junk-temp', paths: ['C:\\TempZone\\Temp'] } }));
    assert(allowed.ok === true && allowed.dryRun === true, 'A9d 本会话 disk_report 后候选路径应被允许：' + JSON.stringify(allowed).slice(0, 200));
    // 自造路径（不在报告候选）仍按白名单拒绝（保持既有 guard/白名单错误）
    const selfMade = toolError(await hL.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'empty-dirs', paths: ['C:\\TempZone\\made-up'] } }));
    assert(/不在空文件夹清单/.test(selfMade.error || ''), 'A9d 自造路径仍按白名单拒绝：' + JSON.stringify(selfMade).slice(0, 160));
  }

  // A9e. v0.41.0：账本校验先于 token.consume（账本拒绝不消耗一次性 token）
  {
    const toolsMod = require('../lib/mcp/tools.js');
    const ledger = require('../lib/mcp/ledger.js');
    const orgTool = toolsMod.tools().find(function (t) { return t.name === 'disk_organize'; });
    const dedupTool = toolsMod.tools().find(function (t) { return t.name === 'disk_dedup'; });
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-ledger-order-'));
    const savedRep = audit.readJson(audit.reportFile());
    try {
      // organize apply：dry-run 拿 token → 把 token 复制到空账本会话 → confirm 被账本拒绝且 token 仍在
      const src = path.join(base, 'loose'); fs.mkdirSync(src);
      fs.writeFileSync(path.join(src, 'a.txt'), 'x');
      const dst = 'C:\\整理区\\其他\\loose-order-test';
      const items = [{ src: src, dst: dst, bytes: 1, cat: '其他', kind: 'dir' }];
      audit.writeJson(audit.reportFile(), { summary: { excludes: [], roots: [base] }, suggestions: [{ type: 'organize-folders', items: items }] });
      const s1 = { id: 'lo-1', tokens: new Map(), seenPaths: new Map() };
      ledger.add(s1, [src, dst]);
      const pv = await orgTool.handler({ cmd: 'apply', items: items }, { session: s1 });
      assert(pv.ok === true && pv.dryRun === true && pv.confirmToken, 'organize apply dry-run 应签发 token：' + JSON.stringify(pv).slice(0, 200));
      const rec = s1.tokens.get(pv.confirmToken);
      const s2 = { id: 'lo-2', tokens: new Map([[pv.confirmToken, rec]]), seenPaths: new Map() };
      const bad = await orgTool.handler({ cmd: 'apply', items: items, confirm: true, confirmToken: pv.confirmToken }, { session: s2 });
      assert(bad.ok === false && /本会话/.test(bad.error || ''), '空账本会话 confirm 应被账本拒绝：' + JSON.stringify(bad).slice(0, 200));
      assert(s2.tokens.has(pv.confirmToken) === true, '账本拒绝不得消耗 organize token（旧实现先 consume）');
      // dedup hardlink：同样先账本后 consume
      const f1 = path.join(base, 'dup1.bin'), f2 = path.join(base, 'dup2.bin');
      fs.writeFileSync(f1, Buffer.alloc(64, 7)); fs.writeFileSync(f2, Buffer.alloc(64, 7));
      const groups = [{ size: 64, files: [{ path: f1, size: 64 }, { path: f2, size: 64 }] }];
      const sd1 = { id: 'lo-d1', tokens: new Map(), seenPaths: new Map() };
      ledger.add(sd1, [f1, f2]);
      const dpv = await dedupTool.handler({ cmd: 'hardlink', groups: groups }, { session: sd1 });
      assert(dpv.ok === true && dpv.dryRun === true && dpv.confirmToken, 'dedup hardlink dry-run 应签发 token：' + JSON.stringify(dpv).slice(0, 200));
      const drec = sd1.tokens.get(dpv.confirmToken);
      const sd2 = { id: 'lo-d2', tokens: new Map([[dpv.confirmToken, drec]]), seenPaths: new Map() };
      const dbad = await dedupTool.handler({ cmd: 'hardlink', groups: groups, confirm: true, confirmToken: dpv.confirmToken }, { session: sd2 });
      assert(dbad.ok === false && /本会话/.test(dbad.error || ''), '空账本会话 dedup hardlink confirm 应被账本拒绝：' + JSON.stringify(dbad).slice(0, 200));
      assert(sd2.tokens.has(dpv.confirmToken) === true, '账本拒绝不得消耗 dedup hardlink token（旧实现先 consume）');
    } finally {
      if (savedRep) audit.writeJson(audit.reportFile(), savedRep);
      else { try { fs.unlinkSync(audit.reportFile()); } catch (e) { /* ignore */ } }
      fs.rmSync(base, { recursive: true, force: true });
    }
  }

  // A9f. v0.41.0：disk_clean 部分失败（ok:false + partial:true）必须走结构化结果（error/rollbackHint/收据字段）
  {
    const toolsMod = require('../lib/mcp/tools.js');
    const ledger = require('../lib/mcp/ledger.js');
    const taskRunner = require('../lib/task-runner.js');
    const cleanTool = toolsMod.tools().find(function (t) { return t.name === 'disk_clean'; });
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-partial-mcp-'));
    const savedRep = audit.readJson(audit.reportFile());
    const origRun = taskRunner.runTask;
    try {
      fs.writeFileSync(path.join(base, 'pa.tmp'), 'aa');
      fs.writeFileSync(path.join(base, 'pb.tmp'), 'bb');
      audit.writeJson(audit.reportFile(), {
        summary: { excludes: [], roots: [base] },
        suggestions: [{ type: 'junk-temp', estBytes: 4, items: [], paths: [base], pathItems: [{ path: base, bytes: 4 }] }],
        emptyDirSample: [],
      });
      taskRunner.runTask = async function (name, args) {
        if (args && args.dryRun) return { ok: true, dryRun: true, paths: args.paths, estBytes: 4, itemCount: 1 };
        return { ok: false, partial: true, type: 'junk-temp', executed: 1, total: 2, freedBytes: 2,
          failedPaths: [path.join(base, 'pb.tmp')], retryPaths: [path.join(base, 'pb.tmp')],
          error: 'worker boom', note: '1/2 成功' };
      };
      const session = { id: 'lo-partial', tokens: new Map(), seenPaths: new Map() };
      ledger.add(session, [base]);
      const pv = await cleanTool.handler({ type: 'junk-temp', paths: [base] }, { session: session });
      assert(pv.ok === true && pv.dryRun === true && pv.confirmToken, 'disk_clean dry-run 应签发 token：' + JSON.stringify(pv).slice(0, 200));
      const ex = await cleanTool.handler({ type: 'junk-temp', paths: [base], confirm: true, confirmToken: pv.confirmToken }, { session: session });
      assert(ex.ok === false && ex.partial === true, '部分失败应返回 ok:false + partial:true：' + JSON.stringify(ex).slice(0, 240));
      assert(/^部分完成：/.test(ex.error || '') && /failedPaths/.test(ex.error || ''),
        '部分失败必须走结构化错误消息（旧实现直接 return r）：' + ex.error);
      assert(typeof ex.rollbackHint === 'string' && ex.type === 'junk-temp' && Array.isArray(ex.failedPaths) && ex.failedPaths.length === 1,
        '部分失败结果应带 rollbackHint/type/resultFields：' + JSON.stringify(ex).slice(0, 300));
    } finally {
      taskRunner.runTask = origRun;
      if (savedRep) audit.writeJson(audit.reportFile(), savedRep);
      else { try { fs.unlinkSync(audit.reportFile()); } catch (e) { /* ignore */ } }
      fs.rmSync(base, { recursive: true, force: true });
    }
  }

  // A12. 非法枚举值
  const badType = toolError(await h.rpc('tools/call', { name: 'disk_clean', arguments: { type: 'everything' } }));
  assert(/未知清理类型/.test(badType.error), 'A12 非法清理类型拒绝');

  // A13. T-03：disk_job 后台只读任务 + 既有只读长工具经子进程执行
  {
    const jdir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mcp-job-'));
    try {
      const png = new PNG({ width: 16, height: 16 });
      png.data.fill(0x80);
      const buf = PNG.sync.write(png);
      fs.writeFileSync(path.join(jdir, 'a.png'), buf);
      fs.writeFileSync(path.join(jdir, 'b.png'), buf);
      const job = toolOk(await h.rpc('tools/call', {
        name: 'disk_job', arguments: { cmd: 'start', kind: 'similar', args: { roots: [jdir], threshold: 5, minBytes: 0 } },
      }));
      assert(job.ok === true && job.jobId && job.kind === 'similar' && job.state === 'running',
        'A13 disk_job start 应返回 jobId/running：' + JSON.stringify(job));
      let st = null;
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        st = toolOk(await h.rpc('tools/call', { name: 'disk_job', arguments: { cmd: 'status', jobId: job.jobId } }));
        if (st.done) break;
        await new Promise(function (r) { setTimeout(r, 60); });
      }
      assert(st && st.done === true && st.state === 'done' && st.result && st.result.ok === true,
        'A13 disk_job 任务应完成并返回结果：' + JSON.stringify(st && { state: st.state, error: st.error }));
      // R3：任务记录持久化到状态目录 jobs/<jobId>.json（重启可查询）
      const jobRecFile = path.join(audit.jobsDir(), job.jobId + '.json');
      assert(fs.existsSync(jobRecFile), 'A13 disk_job 完成任务应持久化到 jobs/<jobId>.json：' + jobRecFile);
      const jobRec = JSON.parse(fs.readFileSync(jobRecFile, 'utf8'));
      assert(jobRec.jobId === job.jobId && jobRec.state === 'done' && jobRec.result && jobRec.result.ok === true,
        'A13 持久化记录应包含结果与状态');
      assert(st.result.groupCount === 1, 'A13 后台 similar 结果应发现 1 组，实际 ' + JSON.stringify(st.result && st.result.groupCount));
      const cancelDone = toolError(await h.rpc('tools/call', { name: 'disk_job', arguments: { cmd: 'cancel', jobId: job.jobId } }));
      assert(/已结束/.test(cancelDone.error || ''), 'A13 已结束任务取消应报已结束：' + JSON.stringify(cancelDone));
      const list = toolOk(await h.rpc('tools/call', { name: 'disk_job', arguments: { cmd: 'list' } }));
      assert(Array.isArray(list.jobs) && list.jobs.some(function (j) { return j.jobId === job.jobId; }) &&
        Array.isArray(list.kinds) && list.kinds.indexOf('similar') >= 0, 'A13 disk_job list 应包含任务与 kinds');
      // kinds 只列可后台执行的只读任务：mutating（clean/organize/hardlink…）不得出现
      assert(list.kinds.indexOf('clean') < 0 && list.kinds.indexOf('dedupHardlink') < 0 &&
        list.kinds.indexOf('organizeApply') < 0,
        'A13 disk_job kinds 不得暴露 mutating 任务：' + JSON.stringify(list.kinds));
      const badKind = toolError(await h.rpc('tools/call', { name: 'disk_job', arguments: { cmd: 'start', kind: 'clean' } }));
      assert(/未知或不允许|只读任务才允许后台执行/.test(badKind.error || ''), 'A13 disk_job 不得接受 mutating 任务：' + JSON.stringify(badKind));
      const badCmd = toolError(await h.rpc('tools/call', { name: 'disk_job', arguments: { cmd: 'nuke' } }));
      assert(/未知命令/.test(badCmd.error || ''), 'A13 disk_job 未知 cmd 应拒绝');
      // 既有只读长工具也走子进程，但响应字段保持旧形状
      const sim = toolOk(await h.rpc('tools/call', {
        name: 'disk_similar_images', arguments: { roots: [jdir], threshold: 5, minBytes: 0, limit: 5 },
      }));
      assert(sim.ok === true && sim.groupCount === 1 && sim.groups.length === 1 && /只读检查/.test(sim.note || ''),
        'A13 disk_similar_images 子进程结果应保持旧形状：' + JSON.stringify(sim).slice(0, 200));
    } finally {
      rmrf(jdir);
    }
  }

  // A14. T-14：MCP 分页（audit / recycle / similar）与字段兼容
  {
    // audit：倒序分页，nextOffset 走完所有页且不重不漏
    const tag = 'pagetest';
    for (let i = 0; i < 5; i++) audit.appendAudit({ ts: new Date().toISOString(), type: tag, action: 'p', id: 'pg-' + i, paths: [] });
    const a0 = toolOk(await h.rpc('tools/call', { name: 'disk_audit', arguments: { type: tag, limit: 2, offset: 0 } }));
    assert(a0.total === 5 && a0.returned === 2 && a0.offset === 0 && a0.limit === 2 && a0.nextOffset === 2 &&
      a0.entries.map(function (e) { return e.id; }).join(',') === 'pg-4,pg-3',
      'A14 disk_audit 第 1 页异常：' + JSON.stringify({ total: a0.total, ids: (a0.entries || []).map(function (e) { return e.id; }), next: a0.nextOffset }));
    const a1 = toolOk(await h.rpc('tools/call', { name: 'disk_audit', arguments: { type: tag, limit: 2, offset: a0.nextOffset } }));
    const a2 = toolOk(await h.rpc('tools/call', { name: 'disk_audit', arguments: { type: tag, limit: 2, offset: a1.nextOffset } }));
    const ids = a0.entries.concat(a1.entries, a2.entries).map(function (e) { return e.id; });
    assert(ids.join(',') === 'pg-4,pg-3,pg-2,pg-1,pg-0' && a2.nextOffset === null,
      'A14 disk_audit 翻页应不重不漏且末页 nextOffset=null：' + JSON.stringify(ids) + ' next=' + a2.nextOffset);

    // recycle list：用 monkeypatch 提供 5 条匹配项，验证分页与 restorable/reason 字段
    const recyclebin = require('../lib/recyclebin.js');
    const origList = recyclebin.list;
    try {
      const fakeItems = [];
      for (let i = 0; i < 5; i++) {
        const p = 'C:\\TempZone\\rp' + i;
        audit.appendAudit({ ts: new Date().toISOString(), type: 'clean', action: 'p', paths: [p] });
        fakeItems.push({ key: 'k' + i, originalPath: p, size: 10 + i, deletedAt: null, restorable: i !== 4, ...(i === 4 ? { reason: '只读展示' } : {}) });
      }
      recyclebin.list = function () { return fakeItems; };
      const r0 = toolOk(await h.rpc('tools/call', { name: 'disk_recycle', arguments: { cmd: 'list', limit: 2, offset: 0 } }));
      assert(r0.ok && r0.toolMatched === 5 && r0.totalMatched === 5 && r0.returned === 2 && r0.nextOffset === 2 &&
        r0.items.map(function (x) { return x.key; }).join(',') === 'k0,k1' && r0.items[0].restorable === true,
        'A14 disk_recycle 第 1 页异常：' + JSON.stringify(r0).slice(0, 240));
      const r1 = toolOk(await h.rpc('tools/call', { name: 'disk_recycle', arguments: { cmd: 'list', limit: 2, offset: 2 } }));
      const r2 = toolOk(await h.rpc('tools/call', { name: 'disk_recycle', arguments: { cmd: 'list', limit: 2, offset: 4 } }));
      assert(r2.returned === 1 && r2.items[0].key === 'k4' && r2.items[0].restorable === false && /只读/.test(r2.items[0].reason || '') && r2.nextOffset === null,
        'A14 disk_recycle 末页应保留 restorable:false/reason 与 nextOffset=null：' + JSON.stringify(r2).slice(0, 200));
      // R2：跨会话 restore 必须被会话账本拒绝；本会话 list 返回过的 key 允许 restore dry-run
      const h3 = makeHarness();
      const crossRb = toolError(await h3.rpc('tools/call', { name: 'disk_recycle', arguments: { cmd: 'restore', keys: ['k0'] } }));
      assert(/本会话/.test(crossRb.error || ''), 'A14b 跨会话恢复 key 应被会话账本拒绝：' + JSON.stringify(crossRb).slice(0, 160));
      const sameRb = toolOk(await h.rpc('tools/call', { name: 'disk_recycle', arguments: { cmd: 'restore', keys: ['k0'] } }));
      assert(sameRb.ok === true && sameRb.dryRun === true && sameRb.wouldRestore === 1,
        'A14b 本会话 list 返回过的 key 应允许 restore dry-run：' + JSON.stringify(sameRb).slice(0, 160));
    } finally {
      recyclebin.list = origList;
    }

    // similar：构造 3 种图案各 2 份 → 至少 2 组；limit=1 翻页覆盖全部组
    const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mcp-page-'));
    try {
      const makePattern = function (kind) {
        const w = 32, h = 32, png = new PNG({ width: w, height: h });
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          let on;
          if (kind === 0) on = ((Math.floor(x / 4) + Math.floor(y / 4)) % 2) === 0;
          else if (kind === 1) on = !((Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0);
          else on = x < 16;
          const v = on ? 240 : 15, i = (y * w + x) * 4;
          png.data[i] = v; png.data[i + 1] = v; png.data[i + 2] = v; png.data[i + 3] = 255;
        }
        return PNG.sync.write(png);
      };
      for (let k = 0; k < 3; k++) {
        const buf = makePattern(k);
        fs.writeFileSync(path.join(sdir, 'k' + k + 'a.png'), buf);
        fs.writeFileSync(path.join(sdir, 'k' + k + 'b.png'), buf);
      }
      const all = toolOk(await h.rpc('tools/call', { name: 'disk_similar_images', arguments: { roots: [sdir], minBytes: 0, limit: 100 } }));
      assert(all.groupCount >= 2, 'A14 similar 夹具应形成至少 2 组，实际 ' + all.groupCount);
      const seen = [];
      let off = 0, pages = 0;
      while (off !== null && pages < 10) {
        const page = toolOk(await h.rpc('tools/call', { name: 'disk_similar_images', arguments: { roots: [sdir], minBytes: 0, limit: 1, offset: off } }));
        assert(page.offset === off && page.groups.length <= 1, 'A14 similar 分页 offset/limit 异常：' + JSON.stringify({ off: page.offset, n: page.groups.length }));
        seen.push.apply(seen, page.groups.map(function (g) { return g.files.map(function (f) { return f.path; }).sort().join('|'); }));
        off = page.nextOffset;
        pages++;
      }
      assert(pages === all.groupCount && new Set(seen).size === all.groupCount,
        'A14 similar 翻页应覆盖全部组且不重复：pages=' + pages + ' groups=' + all.groupCount + ' unique=' + new Set(seen).size);
    } finally {
      rmrf(sdir);
    }
  }

  // A15. R4：progress 通知（仅在有 progressToken 时）与 notifications/cancelled
  {
    const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    let cancelledSeen = false;
    let queuedRuns = 0;
    const stubTools = [
      {
        name: 'disk_stub_progress',
        description: 'stub tool for MCP progress protocol testing (not a product tool)',
        inputSchema: { type: 'object', properties: {}, required: [] },
        annotations: { destructiveHint: false },
        handler: async function (args, ctx) {
          for (let i = 1; i <= 3; i++) {
            if (ctx.progress) ctx.progress(i, 3, 'step ' + i);
            // 进度通知按 token 节流（100ms），步间隔大于节流窗口才能观察到每一步
            await sleep(120);
          }
          return { ok: true, hadProgress: !!ctx.progress };
        },
      },
      {
        name: 'disk_stub_slow',
        description: 'stub cancellable tool for MCP cancellation testing (not a product tool)',
        inputSchema: { type: 'object', properties: {}, required: [] },
        annotations: { destructiveHint: false },
        handler: async function (args, ctx) {
          return await new Promise(function (resolve) {
            const timer = setTimeout(function () { resolve({ ok: true, finished: true }); }, 5000);
            if (ctx.signal) {
              ctx.signal.addEventListener('abort', function () {
                cancelledSeen = true;
                clearTimeout(timer);
                resolve({ ok: false, cancelled: true });
              });
            }
          });
        },
      },
      {
        name: 'disk_stub_queued',
        description: 'stub tool that records whether it ran (not a product tool)',
        inputSchema: { type: 'object', properties: {}, required: [] },
        annotations: { destructiveHint: true },
        handler: async function () {
          queuedRuns++;
          return { ok: true, ran: true };
        },
      },
    ];
    const h2 = makeHarness({ tools: stubTools });
    const progressMsgs = function () {
      return h2.rawLines.map(function (l) { try { return JSON.parse(l); } catch (e) { return null; } })
        .filter(function (m) { return m && m.method === 'notifications/progress'; });
    };
    const r1 = await h2.rpc('tools/call', { name: 'disk_stub_progress', arguments: {}, _meta: { progressToken: 'tok-1' } });
    assert(r1.result && !r1.result.isError, 'A15 带 token 的调用应成功');
    const p1 = progressMsgs();
    assert(p1.length >= 1 && p1.every(function (m) { return m.params.progressToken === 'tok-1'; }) &&
      p1.some(function (m) { return m.params.progress === 3 && m.params.total === 3; }),
      'A15 有 progressToken 时应发送 notifications/progress：' + JSON.stringify(p1));
    const before = progressMsgs().length;
    const r2 = await h2.rpc('tools/call', { name: 'disk_stub_progress', arguments: {} });
    assert(r2.result && !r2.result.isError, 'A15 无 token 调用应成功');
    await sleep(120);
    assert(progressMsgs().length === before, 'A15 没有 progressToken 时不得发送进度通知');
    const r2j = JSON.parse(r2.result.content[0].text);
    assert(r2j.hadProgress === false, 'A15 无 token 时 handler 不应拿到 progress 函数');

    // 取消：requestId 对应的调用中止，且按规范不再回复；队列仍可继续
    h2.rpcWithId(50, 'tools/call', { name: 'disk_stub_slow', arguments: {} }).catch(function () { /* 被取消时不回复 */ });
    await sleep(150);
    h2.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 50 } }));
    await sleep(300);
    assert(cancelledSeen === true, 'A15 notifications/cancelled 应通过 AbortSignal 中止 handler');
    const replied50 = h2.rawLines.some(function (l) { try { return JSON.parse(l).id === 50; } catch (e) { return false; } });
    assert(replied50 === false, 'A15 被取消的请求不应再发送响应');
    const ping2 = await h2.rpc('ping', {});
    assert(ping2.result && typeof ping2.result === 'object', 'A15 取消后队列应继续可用');

    // v0.41.0：排队期间被取消的调用，轮到时必须跳过（不得真实执行），且不回复
    {
      const beforeQ = queuedRuns;
      h2.rpcWithId(51, 'tools/call', { name: 'disk_stub_slow', arguments: {} }).catch(function () { /* 被取消时不回复 */ });
      await sleep(80);
      h2.rpcWithId(52, 'tools/call', { name: 'disk_stub_queued', arguments: {} }).catch(function () { /* 被取消时不回复 */ });
      await sleep(80);
      h2.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 52 } }));
      await sleep(40);
      h2.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 51 } }));
      await sleep(300);
      assert(queuedRuns === beforeQ, '排队期间被取消的调用轮到时不得执行（v0.41.0）：queuedRuns=' + queuedRuns);
      const replied52 = h2.rawLines.some(function (l) { try { return JSON.parse(l).id === 52; } catch (e) { return false; } });
      assert(replied52 === false, '被取消的排队请求不应发送响应');
      const ping3 = await h2.rpc('ping', {});
      assert(ping3.result && typeof ping3.result === 'object', '取消排队请求后队列应继续可用');
    }
  }

  // A15b. R2：真实长工具的进度流（带 progressToken 时至少收到起始进度通知；无 token 不发）
  {
    const odir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-mcp-prog-'));
    try {
      fs.writeFileSync(path.join(odir, 'empty.txt'), '');
      const before = h.rawLines.length;
      const rOd = toolOk(await h.rpc('tools/call', {
        name: 'disk_oddities', arguments: { roots: [odir] },
        _meta: { progressToken: 'pt-real-odd' },
      }));
      assert(rOd.ok === true && rOd.counts && rOd.counts.emptyFiles >= 1, 'A15b disk_oddities 应成功：' + JSON.stringify(rOd).slice(0, 160));
      const pOd = h.rawLines.slice(before).map(function (l) { try { return JSON.parse(l); } catch (e) { return null; } })
        .filter(function (m) { return m && m.method === 'notifications/progress' && m.params && m.params.progressToken === 'pt-real-odd'; });
      assert(pOd.length >= 1 && pOd.some(function (m) { return /oddities/.test(String(m.params.message || '')); }),
        'A15b disk_oddities 带 progressToken 应发出工具级进度通知：' + JSON.stringify(pOd));
      const before2 = h.rawLines.length;
      toolOk(await h.rpc('tools/call', { name: 'disk_oddities', arguments: { roots: [odir] } }));
      const pNone = h.rawLines.slice(before2).map(function (l) { try { return JSON.parse(l); } catch (e) { return null; } })
        .filter(function (m) { return m && m.method === 'notifications/progress'; });
      assert(pNone.length === 0, 'A15b 无 progressToken 不应发进度通知：' + JSON.stringify(pNone));
    } finally { rmrf(odir); }
  }

  // ================= B. 真实入口子进程 =================
  const entry = path.join(__dirname, '..', 'bin', 'disk-clean-mcp.js');
  const child = spawn(process.execPath, [entry], {
    env: Object.assign({}, process.env, { USERPROFILE: TMP_HOME, HOME: TMP_HOME }),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '', errOut = '';
  child.stdout.on('data', function (d) { out += d.toString('utf8') });
  child.stderr.on('data', function (d) { errOut += d.toString('utf8') });
  function send(obj) { child.stdin.write(JSON.stringify(obj) + '\n') }
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'disk_drives', arguments: {} } });
  child.stdin.end();
  const exitCode = await new Promise(function (resolve) {
    const t = setTimeout(function () { try { child.kill() } catch (e) {} resolve('timeout') }, 60000);
    child.on('close', function (code) { clearTimeout(t); resolve(code) });
  });

  assert(exitCode === 0, 'B stdin 关闭后应正常退出（实际 ' + exitCode + '）');
  assert(/ready:/.test(errOut), 'B 启动信息走 stderr');
  const lines = out.split('\n').filter(function (l) { return l.trim() });
  assert(lines.length === 3, 'B stdout 只应有 3 条协议响应，实际 ' + lines.length + '：' + out.slice(0, 300));
  const msgs = lines.map(function (l) {
    let m = null;
    try { m = JSON.parse(l) } catch (e) { throw new Error('B stdout 出现非 JSON 行（会破坏协议流）：' + l) }
    assert(m && m.jsonrpc === '2.0', 'B 每行都是 JSON-RPC 2.0');
    return m;
  });
  const byId = {};
  for (const m of msgs) byId[m.id] = m;
  assert(byId[1] && byId[1].result && byId[1].result.serverInfo.name === 'disk-clean', 'B 子进程 initialize');
  assert(byId[2] && byId[2].result.tools.length >= 12, 'B 子进程 tools/list');
  assert(byId[3] && byId[3].result && !byId[3].result.isError, 'B 子进程 tools/call disk_drives');

  // B2. stdin 关闭后必须等已入队的异步 tools/call 跑完并写出响应
  // 旧实现 close 时直接 process.exit(0)：一个慢工具会被半途杀掉、响应丢失。
  {
    const serverEntry = path.join(__dirname, '..', 'lib', 'mcp', 'server.js');
    const script = "const {createServer}=require(" + JSON.stringify(serverEntry) + ");" +
      "const s=createServer({tools:[{name:'slow',description:'slow',inputSchema:{type:'object',properties:{}}," +
      "handler:async function(){await new Promise(function(r){setTimeout(r,150)});return {ok:true,slow:true};}}]});s.start();";
    const slow = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let slowOut = '';
    slow.stdout.on('data', function (d) { slowOut += d.toString('utf8'); });
    slow.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'slow', arguments: {} } }) + '\n');
    slow.stdin.end();
    const slowCode = await new Promise(function (resolve) {
      const t = setTimeout(function () { try { slow.kill() } catch (e) {} resolve('timeout') }, 15000);
      slow.on('close', function (code) { clearTimeout(t); resolve(code) });
    });
    assert(slowCode === 0, 'B2 stdin 关闭后应等队列完成再以 0 退出，实际 ' + slowCode);
    assert(/slow[\s\S]{0,20}true/.test(slowOut), 'B2 已入队的慢 tools/call 必须在退出前写出响应，实际输出：' + slowOut.slice(0, 200));
  }

  // A13. 工具执行路径不得读 stdin，也不得 process.exit（静态检查）
  //
  // 这条来自参考项目的一个真实缺陷：它的 MCP 部署工具在没有 approvalFile 时会去读
  // stdin 等确认，读不到就 process.exit(1)——而 MCP server 的 stdin **就是协议通道**，
  // 于是"调用一个工具"直接把整个 server 杀掉，客户端再也发不出请求。
  //
  // 本仓库现在没有这个问题（工具的输入全部来自请求参数），但这是个一旦引入就极难自查的
  // 故障，所以固化成断言：工具实现里不允许出现 stdin 读取或进程退出。
  // 允许 process.exit 的位置只有 server 自身在 stdin 关闭（客户端断开）时的退出。
  {
    const fs = require('fs');
    const path = require('path');
    const toolsSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'mcp', 'tools.js'), 'utf8');
    assert(!/process\.exit/.test(toolsSrc),
      'lib/mcp/tools.js 里出现 process.exit —— 工具执行路径退出会直接杀掉 MCP server');
    assert(!/readline|readSync\s*\(\s*0|process\.stdin/.test(toolsSrc),
      'lib/mcp/tools.js 里出现 stdin 读取 —— MCP 的 stdin 是协议通道，读它会让协议流错乱');
    const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'mcp', 'server.js'), 'utf8');
    const exits = (serverSrc.match(/process\.exit/g) || []).length;
    assert(exits === 1 && /rl\.on\('close'/.test(serverSrc),
      'lib/mcp/server.js 里唯一的 process.exit 必须只用于 stdin 关闭后的正常退出，实际出现 ' + exits + ' 处');
  }

  console.log('PASS mcp-protocol: ' + list.length + ' tools, 协议/注解/错误码/安全负例/路径归一化/子进程 stdout 纯净性/工具不得退出服务器 均通过');
}

main().then(function () {
  rmrf(TMP_HOME);
  process.exit(0);
}).catch(function (e) {
  rmrf(TMP_HOME);
  console.error(e && e.stack ? e.stack : String(e));
  process.exit(1);
});
