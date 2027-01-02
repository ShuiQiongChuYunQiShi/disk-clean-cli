// test/cli-and-config.js — v0.7.0 的 CLI 命令面与配置契约回归
//
// 本套件守住 v0.7.0 修的那批"代码在骗调用方 / 同一动作不同入口不一致"的问题，
// 每一条都对应一个已确认的真实缺陷：
//
//   v7-5  config.blacklist 是死配置，却在 MCP 工具描述里被承诺 → 已删除
//   v7-6  retention.auditLines 永不生效（audit 硬编码 2000）        → 现真正生效
//   v7-3  dedup rollback 不要求 --yes（organize rollback 却要求）    → 现统一
//   v7-4  CLI clean 缺 stale-large 分支（MCP 却支持）               → 现补上
//   v7-9  CLI 没有 drives 命令；盘符容量有两份实现                   → 现单源 + 新命令
//   v7-2  每个 victim 一次 PowerShell（141ms）                      → 现 fs.linkSync（<1ms）
//   v7-7  跨盘 copy 成功但源未删 → 双份副本不被告知                  → 现显式上报
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const repo = path.join(__dirname, '..');
const cli = path.join(repo, 'bin', 'disk-clean.js');

function runCli(args, home) {
  return execFileSync('node', [cli].concat(args), {
    encoding: 'utf8', timeout: 120000, windowsHide: true,
    env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }),
  });
}

// v0.41.0：需要断言退出码时用 spawnSync（execFileSync 在非 0 时会抛异常）
function runCliCode(args, home) {
  const r = spawnSync('node', [cli].concat(args), {
    encoding: 'utf8', timeout: 120000, windowsHide: true,
    env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }),
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

(async () => {
  let n = 0;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-v07-home-'));
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-v07-tree-'));
  const prevHome = os.homedir();
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  // 运行期隔离探针（P1-14）：自带隔离实现也必须向 all.js 证明 HOME 已指向临时目录
  require('./_probe.js')(home);
  try {
    // ============ v7-5：blacklist 必须已从配置与工具描述中消失 ============
    const config = require('../lib/config.js');
    const def = config.DEFAULT_CONFIG;
    assert(!('blacklist' in def), 'v7-5 DEFAULT_CONFIG 不应再有 blacklist 字段');
    const toolsSrc = fs.readFileSync(path.join(repo, 'lib', 'mcp', 'tools.js'), 'utf8');
    assert(!/blacklist/.test(toolsSrc), 'v7-5 MCP 工具描述不应再承诺 blacklist');
    // 但保留解释性注释是允许的（防止后人以为漏删又加回去）
    const cfgSrc = fs.readFileSync(path.join(repo, 'lib', 'config.js'), 'utf8');
    assert(/blacklist[\s\S]{0,120}从未被任何引擎代码读取/.test(cfgSrc), 'v7-5 应保留"为何删除"的说明注释');
    n++;

    // ============ T4：同类问题按**类别**清查，不逐项修 ============
    // v0.7.0 只处理了 blacklist，同一批里的 junkRules / organizeRules 漏了网，
    // 而且在同一版又被 MCP 工具描述承诺了一遍。这次一次清掉，
    // 并断言"被删掉的能力不得卷土重来"——包括描述里不得再提、删除理由必须留档。
    for (const key of ['junkRules', 'organizeRules']) {
      assert(!(key in def), 'T4 DEFAULT_CONFIG 不应再有 ' + key + ' 字段');
      assert(!new RegExp(key).test(toolsSrc), 'T4 MCP 工具描述不应再提及 ' + key);
      assert(new RegExp(key + '[\\s\\S]{0,400}要么实现').test(cfgSrc),
        'T4 config.js 应保留 ' + key + ' 的删除说明（否则后人会以为漏删又加回去）');
    }
    // 报告历史在 v0.7.1 真正接线了，所以未接线名单里不应再留着它
    assert(!config.UNIMPLEMENTED.some(function (u) { return u.path === 'retention.reports'; }),
      'T4 retention.reports 已实现，不应再登记为未接线');
    n++;

    // ============ 配置写入必须有 schema：只允许已声明的标量叶子 ============
    // 旧实现是通用 JSON path setter：MCP 客户端可写入任意键并落盘，还能碰原型键。
    {
      const base = config.DEFAULT_CONFIG;
      const okSet = config.setKey(base, 'thresholds.staleMinDays', '30');
      assert(okSet.ok && okSet.value === 30 && okSet.config.thresholds.staleMinDays === 30,
        '合法叶子应被接受并转成数字，实际：' + JSON.stringify(okSet).slice(0, 200));
      assert(base.thresholds.staleMinDays === 730, 'setKey 不得修改传入对象（应返回新对象）');
      for (const key of ['nope', 'thresholds.nope', 'thresholds.staleMinDays.deep', 'exclude.0', '__proto__.polluted', 'thresholds.__proto__.x']) {
        const r = config.setKey(base, key, '1');
        assert(r.ok === false, '非法键必须被拒绝：' + key + '，实际：' + JSON.stringify(r).slice(0, 120));
      }
      assert({}.polluted === undefined, '原型不得被污染');
      const badType = config.setKey(base, 'thresholds.staleMinDays', 'abc');
      assert(badType.ok === false, '数字字段传非数字必须被拒绝');
      const neg = config.setKey(base, 'thresholds.staleMinDays', '-1');
      assert(neg.ok === false, '负数阈值必须被拒绝');
      const boolOk = config.setKey(base, 'scan.mftPrepass', 'false');
      assert(boolOk.ok && boolOk.value === false && boolOk.config.scan.mftPrepass === false,
        'scan.mftPrepass 应接受布尔字符串并落为 boolean，实际 ' + JSON.stringify(boolOk).slice(0, 160));
      const boolBad = config.setKey(base, 'scan.mftPrepass', 'maybe');
      assert(boolBad.ok === false, 'scan.mftPrepass 非 true/false 应拒绝');
      // 读取配置时也不得让原型键进入合并结果
      const merged = config.deepMerge(config.DEFAULT_CONFIG, JSON.parse('{"__proto__":{"polluted":1}}'));
      assert(merged.polluted === undefined && {}.polluted === undefined, 'deepMerge 不得合并 __proto__');
      n++;
    }

    // ============ T8：错误消息与引导（E1–E5）============
    // 这一组守的是"用户敲错了会得到什么"。此前的行为是 `未知清理类型: undefined`
    // 和一句干巴巴的"未知清理类型: junk"——既不说明问题，也不给下一步。
    {
      // runCli 用 execFileSync，非 0 退出会抛异常，这里需要拿到输出与退出码
      const runFail = (args) => {
        try { return { code: 0, out: runCli(args, home) }; }
        catch (e) {
          return { code: e.status === null ? -1 : e.status, out: String(e.stdout || '') + String(e.stderr || '') };
        }
      };

      // E1：缺类型要说明"缺什么 + 可选值 + 示例"，而不是 undefined
      const e1 = runFail(['clean']);
      assert(e1.code === 1, 'E1 clean 缺类型应退出 1，实际 ' + e1.code);
      assert(e1.out.indexOf('缺少清理类型') >= 0, 'E1 应明确说"缺少清理类型"，实际：\n' + e1.out);
      assert(e1.out.indexOf('junk-temp') >= 0 && e1.out.indexOf('示例') >= 0,
        'E1 应列出可选类型并给示例，实际：\n' + e1.out);
      assert(e1.out.indexOf('undefined') < 0, 'E1 不得再出现 undefined');

      // E2：拼错给"最接近的匹配"（前缀与编辑距离两种都要覆盖）
      const e2a = runFail(['clean', 'junk']);
      assert(/是否想用 junk-temp/.test(e2a.out), 'E2 `junk` 应建议 junk-temp（前缀匹配），实际：\n' + e2a.out);
      const e2b = runFail(['clean', 'emty-dirs']);
      assert(/是否想用 empty-dirs/.test(e2b.out), 'E2 `emty-dirs` 应建议 empty-dirs（编辑距离），实际：\n' + e2b.out);
      // 完全不沾边的输入**不该**乱猜一个
      const e2c = runFail(['clean', 'zzzzzzzz']);
      assert(e2c.out.indexOf('是否想用') < 0, 'E2 无关输入不应乱给建议，实际：\n' + e2c.out);

      // E3：命令拼错给建议
      const e3 = runFail(['scna']);
      assert(/是否想用 scan/.test(e3.out), 'E3 `scna` 应建议 scan，实际：\n' + e3.out);

      // E4：doctor 自检 + 首次引导
      const e4 = runCli(['doctor'], home);
      assert(e4.indexOf('环境自检') >= 0, 'E4 doctor 应有标题，实际：\n' + e4);
      assert(e4.indexOf('状态目录可写') >= 0, 'E4 应检查状态目录', );
      assert(e4.indexOf('管理员权限') >= 0, 'E4 应检查管理员权限（并说明哪些命令才需要）');
      assert(e4.indexOf('建议的下一步') >= 0, 'E4 收尾必须给出"下一步做什么"，实际：\n' + e4);

      // E5：report 头部要有生成时间、范围与版本
      const e5report = path.join(tree, 'e5.json');
      runCli(['scan', tree, '--report', e5report, '--lang', 'zh'], home);
      const e5 = runCli(['report', e5report], home);
      assert(/生成时间/.test(e5), 'E5 report 应显示生成时间，实际：\n' + e5);
      assert(/版本 v\d/.test(e5), 'E5 report 头部应显示版本（如 版本 v0.7.1），实际：\n' + e5);
      assert(/根目录/.test(e5), 'E5 report 应显示扫描范围');

      // 扫描进度临时文件必须被清理：TEMP 指向隔离目录，结束后不应残留 dsk-progress-*.json。
      {
        const progTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-prog-'));
        try {
          execFileSync(process.execPath, [cli, 'scan', tree, '--report', path.join(progTmp, 'r.json'), '--lang', 'zh'], {
            encoding: 'utf8', timeout: 120000, windowsHide: true,
            env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home, TEMP: progTmp, TMP: progTmp }),
          });
          const leftovers = fs.readdirSync(progTmp).filter((f) => /^dsk-progress-/.test(f));
          assert(leftovers.length === 0, '扫描后不应残留进度文件：' + leftovers.join(', '));
        } finally { fs.rmSync(progTmp, { recursive: true, force: true }); }
      }

      // --no-mft 作为布尔开关必须转发到引擎，且不能吞掉后面的扫描根（两种顺序都测）。
      {
        for (const [tag, args] of [
          ['after', ['scan', tree, '--no-mft', '--report', path.join(tree, 'nomft-after.json')]],
          ['before', ['scan', '--no-mft', tree, '--report', path.join(tree, 'nomft-before.json')]],
        ]) {
          const repPath = args[args.length - 1];
          runCli(args, home);
          const rep = JSON.parse(fs.readFileSync(repPath, 'utf8'));
          assert(/--no-mft/.test(rep.mftSkippedReason || ''),
            'scan --no-mft(' + tag + ') 应转发到引擎并体现在 mftSkippedReason，实际：' + rep.mftSkippedReason);
          assert(Array.isArray(rep.summary.roots) && rep.summary.roots.length === 1,
            'scan --no-mft(' + tag + ') 不应吞掉扫描根，实际 roots=' + JSON.stringify(rep.summary.roots));
        }
      }
    }
    n++;

    // 起因（实测）：Windows 用户级环境变量只在进程启动时快照，设好之后已经在运行的
    // 会话（及其 spawn 的子进程）读不到，于是反复出现"我明明设过了，脚本还说没设"。
    // 凭据文件就是为了消掉这个问题，所以它的解析规则必须有测试守着。
    // ============ 凭据入口：环境变量优先、文件回退、永不回显 ============
    {
      const cred = require('../scripts/credentials.js');
      const credFile = cred.credentialsFile();
      // 隔离**两个**凭据环境变量，不只是 HOME。教训：这个测试最初只删了 GH_TOKEN，
      // 于是本地一直是绿的，却在 `npm publish` 时失败——因为发布脚本会在进程内注入
      // NPM_TOKEN（~/.npmrc 需要它），npm 的子进程继承了它，"环境变量优先"这条规则
      // 就让断言读到了真实 token。也就是说：**测试必须隔离它的全部输入**——
      // 文件路径只是其中一类，环境变量也是。这个失败偏偏只在发布那一刻出现。
      const savedEnv = { GH_TOKEN: process.env.GH_TOKEN, NPM_TOKEN: process.env.NPM_TOKEN };
      delete process.env.GH_TOKEN;
      delete process.env.NPM_TOKEN;
      try {
        assert(!fs.existsSync(credFile), '隔离 HOME 下不应已有凭据文件（否则测试会污染真实凭据）');
        assert(!cred.ghToken().value, '没有凭据时应返回空值');
        assert(!cred.describe().keys.GH_TOKEN.present, 'describe 应如实报"未设置"');

        // 写入后能读回，来源标记为 file
        const saved = cred.save({ GH_TOKEN: 'gh-test-value', NPM_TOKEN: 'npm-test-value' });
        assert(saved.ok, 'save 应成功：' + saved.error);
        assert(cred.ghToken().source === 'file' && cred.ghToken().value === 'gh-test-value',
          '应从凭据文件读回写入的值');

        // 环境变量优先（CI 与临时覆盖依赖这一条）
        process.env.GH_TOKEN = 'from-env';
        assert(cred.ghToken().source === 'env' && cred.ghToken().value === 'from-env',
          '环境变量必须优先于凭据文件');
        delete process.env.GH_TOKEN;
        assert(cred.ghToken().source === 'file', '删掉环境变量后应回落到凭据文件');

        // 只更新一个键不得抹掉另一个（否则换 GH token 会把 npm 一起清空）
        cred.save({ GH_TOKEN: 'gh-test-2' });
        assert(cred.npmToken().value === 'npm-test-value', 'save 不应抹掉未传入的键');

        // describe 用于 doctor 显示状态，绝不能泄露内容
        const desc = JSON.stringify(cred.describe());
        assert(desc.indexOf('gh-test-2') < 0 && desc.indexOf('npm-test-value') < 0,
          'describe 绝不能包含凭据内容：' + desc);

        // 文件损坏时如实报错，而不是假装"没设置"——否则会让人反复设置一个已写坏的文件
        fs.writeFileSync(credFile, '{ this is not json', 'utf8');
        const broken = cred.describe();
        assert(broken.fileError, '凭据文件损坏时应报出解析错误');
        assert(!broken.keys.GH_TOKEN.present, '损坏时值应为空');

        // 空值不得被当成有效凭据写入
        fs.unlinkSync(credFile);
        assert(!cred.save({ GH_TOKEN: '   ', NPM_TOKEN: '' }).ok, '全空输入应拒绝写入');
      } finally {
        try { fs.unlinkSync(credFile); } catch (e) { /* ignore */ }
        if (savedEnv.GH_TOKEN) process.env.GH_TOKEN = savedEnv.GH_TOKEN;
        if (savedEnv.NPM_TOKEN) process.env.NPM_TOKEN = savedEnv.NPM_TOKEN;
      }
    }
    n++;

    // ============ T5：建议行必须显示 title，而不是 [type] type 这种重复 ============
    // 起因：CLI 读的是 `s.label`，而建议对象里的字段名是 `title`（Markdown 与 MCP 都用对了，
    // 只有这一处读错），于是回落到 type，输出了 `[junk-temp] junk-temp`。
    // README 里记录的 `[organize-folders] 目录整理建议` 一直是对的——错的是代码。
    {
      const repFile = path.join(tree, 'suggest.json');
      fs.writeFileSync(repFile, JSON.stringify({
        generatedAt: new Date().toISOString(),
        tool: { name: 'disk-clean', version: 'test' },
        summary: { excludes: [], roots: ['D:\\'], totalBytes: 1024, totalFiles: 1, totalDirs: 1, status: 'done' },
        category: [],
        suggestions: [
          { type: 'organize-folders', title: '目录整理建议', risk: 'low', items: [{ path: 'D:\\a', bytes: 100 }] },
          { type: 'junk-temp', title: '清理临时与缓存文件', risk: 'low', items: [{ path: 'D:\\t', bytes: 50 }] },
        ],
      }), 'utf8');
      const out = runCli(['report', repFile], home);
      assert(out.indexOf('目录整理建议') >= 0, 'T5 建议行应显示 title，实际输出：\n' + out);
      assert(out.indexOf('清理临时与缓存文件') >= 0, 'T5 每条建议都应显示 title');
      assert(!/\[organize-folders\]\s+organize-folders/.test(out),
        'T5 不应再出现 [type] type 这种无意义重复，实际输出：\n' + out);
      assert(!/\[junk-temp\]\s+junk-temp/.test(out), 'T5 同上（junk-temp）');
    }
    n++;

    // ============ v7-6：retention.auditLines 必须真正生效 ============
    const audit = require('../lib/audit.js');
    assert(typeof audit.maxAuditLines === 'function', 'v7-6 应导出 maxAuditLines 以便验证');
    // 默认配置 → 取 config 里的 5000（而非旧硬编码 2000）
    assert(audit.maxAuditLines() === 5000, 'v7-6 默认应读 config 的 5000，实际 ' + audit.maxAuditLines());
    // 写一份自定义 config → 立即生效（惰性读取，无需重启）
    fs.mkdirSync(path.join(home, '.disk-clean'), { recursive: true });
    fs.writeFileSync(path.join(home, '.disk-clean', 'config.json'),
      JSON.stringify({ retention: { auditLines: 123 } }), 'utf8');
    assert(audit.maxAuditLines() === 123, 'v7-6 改了 config 应立即生效，实际 ' + audit.maxAuditLines());
    // 非法值回落默认，不能返回 0/NaN（那会让轮转把日志清空）
    fs.writeFileSync(path.join(home, '.disk-clean', 'config.json'),
      JSON.stringify({ retention: { auditLines: 0 } }), 'utf8');
    assert(audit.maxAuditLines() === audit.DEFAULT_MAX_AUDIT_LINES, 'v7-6 非法值应回落默认值');
    fs.unlinkSync(path.join(home, '.disk-clean', 'config.json'));
    n++;

    // ============ v7-9：drives 单源 + 命令存在 ============
    const drivesLib = require('../lib/drives.js');
    const list = drivesLib.list();
    assert(Array.isArray(list) && list.length > 0, 'v7-9 drives.list() 应返回至少一个盘');
    const d0 = list[0];
    for (const k of ['drive', 'totalBytes', 'usedBytes', 'freeBytes', 'availBytes', 'totalText', 'usedText']) {
      assert(d0[k] !== undefined, 'v7-9 drives.list() 缺字段 ' + k);
    }
    assert(/^[A-Z]:$/.test(d0.drive), 'v7-9 drive 形如 "C:"，实际 ' + d0.drive);
    // GUI 前端消费的短名字段必须保留（否则盘符卡片显示 0）
    for (const k of ['total', 'used', 'free', 'avail']) {
      assert(typeof d0[k] === 'number', 'v7-9 必须保留 GUI 兼容别名 ' + k);
    }
    // 计算逻辑必须单源：tools.js / serve.js 都不应再各自 statfsSync 算容量。
    // 注意断言的是**真实调用** `fs.statfsSync(`，注释里提到该名字是允许的
    // （注释恰恰是在解释"为什么抽走"）。
    const tSrc = fs.readFileSync(path.join(repo, 'lib', 'mcp', 'tools.js'), 'utf8');
    const sSrc = fs.readFileSync(path.join(repo, 'lib', 'serve.js'), 'utf8');
    assert(!/fs\.statfsSync\(/.test(tSrc), 'v7-9 tools.js 不应再自己调 fs.statfsSync');
    assert(!/fs\.statfsSync\(/.test(sSrc), 'v7-9 serve.js 不应再自己调 fs.statfsSync');
    assert(/require\('\.\.\/drives\.js'\)/.test(tSrc), 'v7-9 tools.js 应引用 lib/drives.js');
    assert(/require\('\.\/drives\.js'\)/.test(sSrc), 'v7-9 serve.js 应引用 lib/drives.js');
    // CLI 命令真的能跑通
    const drivesOut = runCli(['drives'], home);
    assert(/盘符/.test(drivesOut) && drivesOut.includes(d0.drive), 'v7-9 `disk-clean drives` 应输出盘符表');
    n++;

    // ============ v7-4：CLI clean 支持 stale-large ============
    // 造一份含 stale-large 建议的报告
    const staleFile = path.join(tree, 'old-big.iso');
    fs.writeFileSync(staleFile, Buffer.alloc(2048, 7));
    fs.writeFileSync(path.join(home, '.disk-clean', 'report.json'), JSON.stringify({
      summary: { excludes: [], roots: [tree] },
      suggestions: [
        { type: 'stale-large', estBytes: 2048, items: [{ path: staleFile, bytes: 2048 }] },
      ],
      emptyDirSample: [],
      junk: [],
    }), 'utf8');
    const staleOut = runCli(['clean', 'stale-large', '--dry-run'], home);
    assert(!/未知清理类型/.test(staleOut), 'v7-4 stale-large 不应再被当成未知类型');
    assert(staleOut.includes(staleFile) || /陈旧/.test(staleOut), 'v7-4 应从报告提取到 stale-large 候选，实际输出：' + staleOut.slice(0, 200));
    // --help 必须列出它（否则用户不知道有这个类型）
    const helpOut = runCli(['--help'], home);
    assert(/stale-large/.test(helpOut), 'v7-4 --help 应列出 stale-large');
    n++;

    // ============ v7-3：dedup rollback 必须要求 --yes ============
    // 造一对真硬链接，并写入 dedup-map，然后无 --yes 回滚 —— 必须只预览、不执行
    const dedupLib = require('../lib/dedup.js');
    const a = path.join(tree, 'hl-a.bin'), b = path.join(tree, 'hl-b.bin');
    fs.writeFileSync(a, Buffer.alloc(4096, 9));
    fs.linkSync(a, b);
    assert(fs.statSync(a).nlink === 2, 'v7-3 前置：a 应有 2 个链接');
    dedupLib.writeDedupMap([{ victim: b, keep: a, size: 4096, at: new Date().toISOString() }]);
    const preview = runCli(['dedup', 'rollback'], home);
    assert(/dry-run|预览/.test(preview), 'v7-3 无 --yes 时应输出预览，实际：' + preview.slice(0, 160));
    assert(fs.statSync(b).nlink === 2, 'v7-3 无 --yes 时**不得**真的回滚（nlink 应仍为 2）');
    // 加 --yes 才真正执行
    const realOut = runCli(['dedup', 'rollback', '--yes'], home);
    assert(fs.statSync(b).nlink === 1, 'v7-3 加 --yes 后应真的还原为独立副本，输出：' + realOut.slice(0, 160));
    n++;

    // ============ v0.41.0：dedup / organize rollback 部分失败退出码 2 ============
    {
      const okA = path.join(tree, 'rb-ok-a.bin'), okB = path.join(tree, 'rb-ok-b.bin');
      fs.writeFileSync(okA, Buffer.alloc(2048, 5));
      fs.linkSync(okA, okB);
      const dirV = path.join(tree, 'rb-dir-victim');
      fs.mkdirSync(dirV, { recursive: true });
      fs.writeFileSync(path.join(dirV, 'inner.txt'), 'x');
      dedupLib.writeDedupMap([
        { victim: okB, keep: okA, size: 2048, at: new Date().toISOString() },
        { victim: dirV, keep: null, size: 1, at: new Date().toISOString() },
      ]);
      const rr = runCliCode(['dedup', 'rollback', '--yes'], home);
      assert(rr.code === 2, 'dedup rollback 部分失败应退出 2，实际 ' + rr.code + '：' + rr.out.slice(0, 200));
      assert(fs.statSync(okB).nlink === 1, '成功的项应已还原为独立副本');
    }
    {
      const orgHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-v07-org-'));
      try {
        const origA = path.join(tree, 'org-orig-a'), movedA = path.join(tree, 'org-moved-a');
        const origB = path.join(tree, 'org-orig-b'), movedB = path.join(tree, 'org-moved-b');
        fs.mkdirSync(movedA, { recursive: true }); fs.writeFileSync(path.join(movedA, 'a.txt'), 'a');
        const mapF = path.join(orgHome, '.disk-clean', 'organize-map.json');
        fs.mkdirSync(path.dirname(mapF), { recursive: true });
        fs.writeFileSync(mapF, JSON.stringify([{ at: new Date().toISOString(), items: [
          { src: origA, dst: movedA }, { src: origB, dst: movedB }
        ], shortcuts: [] }]), 'utf8');
        const rr = runCliCode(['organize', 'rollback', '--yes'], orgHome);
        assert(rr.code === 2, 'organize rollback 部分失败应退出 2，实际 ' + rr.code + '：' + rr.out.slice(0, 240));
        assert(fs.existsSync(origA) && !fs.existsSync(movedA), '成功项应已回滚到原路径');
      } finally {
        fs.rmSync(orgHome, { recursive: true, force: true });
      }
    }
    n++;

    // ============ v7-2：硬链接创建必须走 fs.linkSync（而非每次 spawn PowerShell） ============
    const c = path.join(tree, 'hl-c.bin'), d = path.join(tree, 'hl-d.bin');
    fs.writeFileSync(c, Buffer.alloc(8192, 3));
    fs.writeFileSync(d, Buffer.alloc(8192, 3));
    const group = { size: 8192, approx: false, files: [{ path: c }, { path: d }] };
    const res = dedupLib.hardlinkGroup(group, false);
    const done = res.find(x => x.action === 'hardlink');
    assert(done, 'v7-2 普通精确组应能合并');
    assert(done.via === 'fs.linkSync', 'v7-2 应走 fs.linkSync（不再 spawn PowerShell），实际 via=' + done.via);
    assert(fs.statSync(c).nlink === 2, 'v7-2 合并后应是同一份数据（nlink=2）');
    n++;

    // ============ v7-7：双份副本必须被识别并上报 ============
    // v0.37.0（R9）：整理移动执行从 engine-core 拆到 lib/move.js——断言跟随实现位置，
    // 并确认 engine-core 仍经 runOrganizeMove 调用它（不能两处都删掉）。
    const engSrc = fs.readFileSync(path.join(repo, 'lib', 'engine-core.js'), 'utf8');
    const moveSrc = fs.readFileSync(path.join(repo, 'lib', 'move.js'), 'utf8');
    assert(/duplicated/.test(moveSrc) && /已复制但源未删除/.test(moveSrc) && /runOrganizeMove/.test(engSrc),
      'v7-7 engine-core（经 lib/move.js）应识别并描述"已复制但源未删除"状态');
    const orgSrc = fs.readFileSync(path.join(repo, 'lib', 'organize.js'), 'utf8');
    assert(/duplicatedCount/.test(orgSrc), 'v7-7 organize 应把 duplicated 透传给上层');
    const binSrc = fs.readFileSync(cli, 'utf8');
    assert(/duplicatedCount/.test(binSrc), 'v7-7 CLI 应把双份副本提示给用户看');
    n++;

    // ============ T9/T10/T13：范围确认、进度降级、HTML 导出 ============
    {
      const runFailT10 = (args) => {
        try { return { code: 0, out: runCli(args, home) }; }
        catch (e) { return { code: e.status === null ? -1 : e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
      };

      // T10 / E6：多范围扫描必须要求确认（与 GUI 的范围弹窗对等，防误扫）
      const multi = runFailT10(['scan', tree, home]);
      assert(multi.code === 1, 'T10 多范围扫描应要求确认（退出 1），实际 ' + multi.code);
      assert(multi.out.indexOf('将扫描') >= 0, 'T10 应打印将要扫描的范围，实际：' + multi.out);
      assert(multi.out.indexOf('--yes') >= 0, 'T10 应给出确认方式（--yes），实际：' + multi.out);
      const single = runCli(['scan', tree, '--report', path.join(tree, 'single.json')], home);
      assert(single.indexOf('扫描完成') >= 0, 'T10 单范围扫描不应要求确认');

      // T13 / E16：HTML 单文件导出，且必须**转义**报告里的路径与类别名。
      // 报告数据来自被扫描的磁盘（用户可写），不转义就等于让别人浏览器执行任意脚本。
      const repFile = path.join(tree, 'html-src.json');
      fs.writeFileSync(repFile, JSON.stringify({
        generatedAt: new Date().toISOString(),
        tool: { name: 'disk-clean', version: 'test' },
        elapsedMs: 1234,
        summary: { excludes: [], roots: ['D:\\'], totalBytes: 4096, totalFiles: 2, totalDirs: 1, emptyDirs: 0, status: 'done' },
        category: [{ label: '<script>alert(1)</script>', bytes: 4096, count: 2 }],
        uncategorizedTop: [{ ext: 'xyz', bytes: 512 }],
        suggestions: [],
        topDirs: [{ path: '<img src=x onerror=alert(2)>', bytes: 4096 }],
        topFiles: [],
      }), 'utf8');
      const htmlOut = runCli(['report', repFile, '--html'], home);
      const htmlPath = repFile.replace(/\.json$/i, '') + '.html';
      assert(fs.existsSync(htmlPath), 'T13 应生成 HTML 文件，实际输出：' + htmlOut);
      const html = fs.readFileSync(htmlPath, 'utf8');
      assert(html.indexOf('<!DOCTYPE html>') === 0, 'T13 应输出完整 HTML 文档');
      assert(html.indexOf('disk-clean 报告') >= 0, 'T13 HTML 应含标题');
      assert(html.indexOf('<script>alert(1)</script>') < 0,
        'T13 HTML 未转义类别名——那是注入漏洞（数据来自被扫描的磁盘）');
      assert(html.indexOf('&lt;script&gt;') >= 0, 'T13 应输出转义后的实体');
      assert(html.indexOf('<img src=x onerror') < 0, 'T13 HTML 未转义路径');
      assert(html.indexOf('未分类占用 Top') >= 0, 'T13 HTML 应含未分类段落（T6 的缺口可见性）');
      assert(html.indexOf('http://') < 0 && html.indexOf('https://') < 0,
        'T13 HTML 必须是自包含单文件（不得引用外部资源）');
    }
    n++;

    // ============ T14：CLI 布尔/值选项解析 + 前后顺序 ============
    {
      const { parseOpts, hasYes, hasDryRun } = require('../lib/cli-args.js');
      const p1 = parseOpts(['scan', '--yes', 'C:\\', 'D:\\']);
      assert(hasYes(p1) && p1._.join('|') === 'scan|C:\\|D:\\', 'T14 --yes 不得吞掉后面的根：' + JSON.stringify(p1));
      const p2 = parseOpts(['--dry-run', 'rollback']);
      assert(hasDryRun(p2) && p2._.join('|') === 'rollback', 'T14 --dry-run 不得吞掉 rollback：' + JSON.stringify(p2));
      const p3 = parseOpts(['--restore-point', 'junk-temp']);
      assert(p3.flags['restore-point'] && p3._.join('|') === 'junk-temp', 'T14 --restore-point 不得吞掉类型');
      const p4 = parseOpts(['similar', '--json', 'D:\\Pics', '--threshold', '4']);
      assert(p4.flags.json && p4._.join('|') === 'similar|D:\\Pics' && p4.values.threshold === '4', 'T14 --json 与值选项解析：' + JSON.stringify(p4));
      const p5 = parseOpts(['clean', '-y', 'junk-temp']);
      assert(hasYes(p5) && p5._.join('|') === 'clean|junk-temp', 'T14 -y 等价 --yes');
      const p6 = parseOpts(['scan', '--no-mft', 'D:\\']);
      assert(p6.flags['no-mft'] && p6._.join('|') === 'scan|D:\\', 'T14 --no-mft 解析');
      const p7 = parseOpts(['clean', '--continue', 'junk-temp']);
      assert(p7.flags.continue === true && p7._.join('|') === 'clean|junk-temp',
        'T14 --continue 是布尔开关，不得吞掉后面的清理类型：' + JSON.stringify(p7));
      // 端到端：--dry-run 放在位置参数前仍按预览处理（旧解析会报缺少清理类型）
      const jtDir = path.join(tree, 'Temp');
      const jtPath = path.join(jtDir, 'candidate.tmp');
      fs.mkdirSync(jtDir, { recursive: true });
      fs.writeFileSync(jtPath, 'x');
      fs.writeFileSync(path.join(home, '.disk-clean', 'report.json'), JSON.stringify({
        summary: { excludes: [], roots: [tree] },
        suggestions: [{ type: 'junk-temp', estBytes: 1, items: [], paths: [jtPath] }],
        emptyDirSample: [],
      }), 'utf8');
      const jtOut = runCli(['clean', '--dry-run', 'junk-temp'], home);
      assert(jtOut.indexOf(jtPath) >= 0, 'T14 CLI junk-temp 应从 suggestion.paths 提取候选（与 MCP/GUI 同源），输出：' + jtOut.slice(0, 300));
      assert(/dry-run|预览/.test(jtOut), 'T14 --dry-run 在类型前也应生效');
    }
    n++;

    // ============ T15：recycle 命令 + 报告归档按文件名打开 ============
    {
      const recOut = runCli(['recycle', 'list'], home);
      assert(/回收站/.test(recOut), 'T15 recycle list 应可运行并输出回收站说明，实际：' + recOut.slice(0, 120));
      // 报告历史目录里的归档可只传文件名打开（help/MCP 的承诺）
      const repArchive = path.join(tree, 'arch-src.json');
      fs.writeFileSync(repArchive, JSON.stringify({
        generatedAt: new Date().toISOString(), summary: { excludes: [], roots: [tree], totalBytes: 1, totalFiles: 1, totalDirs: 0 },
        category: [], suggestions: [], topFiles: [], topDirs: [],
      }), 'utf8');
      const reportLib = require('../lib/report.js');
      const arch = reportLib.archive(JSON.parse(fs.readFileSync(repArchive, 'utf8')), { dir: path.join(home, '.disk-clean', 'reports'), keep: 5 });
      assert(arch.ok, 'T15 归档前置失败');
      const repOut = runCli(['report', path.basename(arch.file)], home);
      assert(repOut.indexOf('磁盘分析报告') >= 0, 'T15 report <文件名> 应能在报告历史目录找到归档，实际：' + repOut.slice(0, 160));
    }
    n++;

    // ============ T16：空 roots 不得覆盖旧报告；取消标记产出部分报告 ============
    {
      const engine = require('../lib/engine.js');
      const sentinel = path.join(tree, 'sentinel-report.json');
      fs.writeFileSync(sentinel, '{"keep":1}', 'utf8');
      const er = await engine.run(['--report', sentinel]);
      assert(er.exitCode === 1 && /未指定扫描根目录/.test(er.error || ''), 'T16 空 roots 必须失败，实际 ' + JSON.stringify(er).slice(0, 160));
      assert(fs.readFileSync(sentinel, 'utf8') === '{"keep":1}', 'T16 空 roots 不得覆盖已有报告');
      const ctree = path.join(tree, 'ctree');
      fs.mkdirSync(ctree, { recursive: true });
      fs.writeFileSync(path.join(ctree, 'a.txt'), 'x');
      const cancelFlag = path.join(tree, 'cancel.flag');
      fs.writeFileSync(cancelFlag, '1');
      const creport = path.join(tree, 'cancel-report.json');
      const cr = await engine.run(['--roots', ctree, '--report', creport, '--cancel-file', cancelFlag]);
      assert(cr.exitCode === 3, 'T16 取消应返回 exitCode 3，实际 ' + cr.exitCode);
      assert(cr.data && cr.data.summary && cr.data.summary.status === 'cancelled', 'T16 取消报告 status 应为 cancelled');
      assert(fs.existsSync(creport), 'T16 取消也应写出部分报告');
    }
    n++;

    // ============ T17：fix-shortcuts / schedule remove 默认 dry-run；显式盘符提示；注入 runner ============
    {
      // fix-shortcuts 默认只预览：不改 map/审计
      const pairsFile = path.join(tree, 'pairs.json');
      fs.writeFileSync(pairsFile, JSON.stringify([{ src: 'C:\\OldApp', dst: 'C:\\NewApp' }]), 'utf8');
      const mapFile = path.join(home, '.disk-clean', 'organize-map.json');
      const auditFile = path.join(home, '.disk-clean', 'audit.jsonl');
      const mapBefore = fs.existsSync(mapFile) ? fs.readFileSync(mapFile, 'utf8') : null;
      const auditBefore = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8') : null;
      const fsOut = runCli(['fix-shortcuts', pairsFile], home);
      assert(/预览|dry-run/.test(fsOut) && /--yes/.test(fsOut), 'T17 fix-shortcuts 默认应预览并提示 --yes，输出：' + fsOut.slice(0, 160));
      assert((fs.existsSync(mapFile) ? fs.readFileSync(mapFile, 'utf8') : null) === mapBefore, 'T17 fix-shortcuts 预览不得改 organize-map');
      assert((fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8') : null) === auditBefore, 'T17 fix-shortcuts 预览不得写审计');

      // schedule remove 默认只预览：不删本地配置、不调用 schtasks
      const schedDir = path.join(home, '.disk-clean', 'schedule');
      fs.mkdirSync(schedDir, { recursive: true });
      const taskF = path.join(schedDir, 'previewtask.json');
      fs.writeFileSync(taskF, JSON.stringify({ name: 'previewtask', when: 'daily', time: '03:00', roots: ['D:\\'] }), 'utf8');
      const srOut = runCli(['schedule', 'remove', 'previewtask'], home);
      assert(/预览|dry-run/.test(srOut) && /--yes/.test(srOut), 'T17 schedule remove 默认应预览并提示 --yes，输出：' + srOut.slice(0, 160));
      assert(fs.existsSync(taskF), 'T17 schedule remove 预览不得删除任务配置');

      // schedule.remove 可注入 runner：成功删除/失败保留配置
      const scheduleLib = require('../lib/schedule.js');
      const task2 = path.join(schedDir, 'injtask.json');
      fs.writeFileSync(task2, JSON.stringify({ name: 'injtask', when: 'daily', time: '03:00', roots: ['D:\\'] }), 'utf8');
      const calls = [];
      const rr = scheduleLib.remove('injtask', false, function (args) { calls.push(args); return { ok: true, out: '', err: '' }; });
      assert(rr.ok && calls.length === 1 && calls[0][0] === '/delete' && !fs.existsSync(task2),
        'T17 schedule.remove 注入 runner 成功路径异常：' + JSON.stringify({ rr: rr, calls: calls }));
      const task3 = path.join(schedDir, 'injtkeep.json');
      fs.writeFileSync(task3, JSON.stringify({ name: 'injtkeep', when: 'daily', time: '03:00', roots: ['D:\\'] }), 'utf8');
      const rrFail = scheduleLib.remove('injtkeep', false, function (args) {
        if (args[0] === '/delete') return { ok: false, out: '', err: 'denied' };
        return { ok: true, out: '', err: '' }; // /query 仍存在
      });
      assert(rrFail.ok === false && /删除计划任务失败/.test(rrFail.error || '') && fs.existsSync(task3),
        'T17 schedule.remove 删除失败且任务仍在时应保留配置并报错：' + JSON.stringify(rrFail));
      // v0.41.0：/delete 失败且 /query 也失败时，只有明确的“任务不存在”才清理配置；
      // 权限/查询失败（无法确认任务不存在）必须保留配置并报错（旧实现仅凭 /query 非 0 就删配置）。
      const task4 = path.join(schedDir, 'injtperm.json');
      fs.writeFileSync(task4, JSON.stringify({ name: 'injtperm', when: 'daily', time: '03:00', roots: ['D:\\'] }), 'utf8');
      const rrPerm = scheduleLib.remove('injtperm', false, function (args) {
        if (args[0] === '/delete') return { ok: false, out: '', err: 'ERROR: Access is denied.' };
        return { ok: false, out: '', err: 'ERROR: Access is denied.' };
      });
      assert(rrPerm.ok === false && fs.existsSync(task4) && /无法确认任务状态|保留/.test(rrPerm.error || ''),
        'v0.41.0 schedule.remove 权限/查询失败时必须保留配置并报错：' + JSON.stringify(rrPerm));
      const task5 = path.join(schedDir, 'injtmissing.json');
      fs.writeFileSync(task5, JSON.stringify({ name: 'injtmissing', when: 'daily', time: '03:00', roots: ['D:\\'] }), 'utf8');
      const rrMissing = scheduleLib.remove('injtmissing', false, function (args) {
        if (args[0] === '/delete') return { ok: false, out: '', err: 'ERROR: The system cannot find the file specified.' };
        return { ok: false, out: '', err: 'ERROR: The system cannot find the file specified.' };
      });
      assert(rrMissing.ok === true && !fs.existsSync(task5),
        'v0.41.0 schedule.remove 明确任务不存在时应清理本地配置：' + JSON.stringify(rrMissing));

      // schedule.run 必须显式传 --report（否则引擎不写报告/归档，沙箱真实验证 #10 发现）
      const taskRunF = path.join(schedDir, 'runtask.json');
      fs.writeFileSync(taskRunF, JSON.stringify({ name: 'runtask', when: 'daily', time: '03:00', roots: [tree] }), 'utf8');
      let capturedArgs = null;
      const runRes = await scheduleLib.run('runtask', async function (argv) {
        capturedArgs = argv;
        return { exitCode: 0, data: { reportFile: 'X', mdFile: 'X.md', summary: { totalBytes: 0 } } };
      });
      assert(runRes.ok && Array.isArray(capturedArgs) && capturedArgs.indexOf('--report') >= 0 &&
        capturedArgs.indexOf('--roots-json') >= 0,
        'T17 schedule.run 必须传 --report 与 --roots-json（否则不写报告/归档）：' + JSON.stringify(capturedArgs));

      // 默认盘符显式提示（mftscan D: / quota C:）不静默
      const binSrc = fs.readFileSync(cli, 'utf8');
      assert(/未指定盘符，使用默认 D:/.test(binSrc) && /未指定盘符，使用默认 C:/.test(binSrc),
        'T17 mftscan/quota 未指定盘符时应明确提示默认值');
    }
    n++;

    console.log('cli-and-config OK (' + n + ' 组断言：v7-5 blacklist 已删 / v7-6 auditLines 生效 / ' +
      'v7-9 drives 单源+命令 / v7-4 clean stale-large / v7-3 rollback 要求 --yes / ' +
      'v7-2 fs.linkSync / v7-7 双份副本上报 / ' +
      'T4 junkRules+organizeRules 已删且不得卷土重来 / T5 建议显示 title 而非 [type] type / ' +
      'T8 错误消息与引导（E1–E5）/ T9+T10+T13 范围确认+进度降级+HTML 导出 / ' +
      'T14 参数解析与候选单源 / T15 recycle+报告归档按名打开 / T16 取消标记与空 roots 保护 / ' +
      'T17 fix-shortcuts/schedule remove 默认预览+注入 runner / ' +
      '凭据入口（env 优先、文件回退、不回显）)');
  } finally {
    process.env.USERPROFILE = prevHome;
    try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { }
    try { fs.rmSync(tree, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { }
  }
})().catch(e => { console.error(e && e.message ? e.message : e); process.exit(1); });
