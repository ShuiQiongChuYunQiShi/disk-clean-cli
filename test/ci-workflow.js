// test/ci-workflow.js - CI 工作流结构校验（守住"工作流文件失效"这类静默故障）
//
// 起因：把 `permissions:` 写到 step 级，GitHub Actions 只允许它出现在 workflow 级或 job 级，
// 于是整个 build.yml 变成非法文件。表现极具迷惑性——不是某个 job 失败，而是**每次 push
// 都瞬间失败**，且 run 的名字从 `build` 变成了文件路径 `.github/workflows/build.yml`，
// jobs 列表为空。就这样连续 5 次 push 全红而没人知道原因。
//
// 本仓库是零运行时依赖，测试在 `npm ci` 之前跑，所以不能用 js-yaml。
// 这里用缩进+关键字做结构化校验，专门覆盖"键用在了错误层级"这一类。
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const fs = require('fs');
const path = require('path');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

// 必需步骤块解析与防绕过（P2-9）：只看「步骤文本存在」时，给步骤加 continue-on-error: true
// 或 if: false 就能让 CI 在测试失败时仍然绿。按 `- ` 列表项把 steps 切成块，逐块检查。
function splitStepBlocks(yamlText) {
  const lines = String(yamlText || '').split(/\r?\n/);
  const blocks = [];
  let cur = null;
  for (const line of lines) {
    if (/^ {6}-\s/.test(line)) {
      if (cur) blocks.push(cur);
      cur = { text: line };
    } else if (cur) {
      if (/^ {4}\S/.test(line) && !/^ {4}steps:\s*$/.test(line)) { blocks.push(cur); cur = null; }
      else cur.text += '\n' + line;
    }
  }
  if (cur) blocks.push(cur);
  return blocks;
}
function blockBypass(blockText) {
  const hits = [];
  if (/^\s*continue-on-error:\s*(true|'true'|"true")\s*$/mi.test(blockText)) hits.push('continue-on-error: true');
  if (/^\s*if:\s*(false|'false'|"false"|\$\{\{\s*false\s*\}\})\s*$/mi.test(blockText)) hits.push('if: false');
  return hits;
}
// 允许在必需步骤块里出现的 if:（仅两条 attest 步骤的 tag/dispatch 条件）
const ALLOWED_REQUIRED_IF = /^if:\s*github\.event_name == 'workflow_dispatch' \|\| \(github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)\)\s*$/;
{
  // 自检：块切分与绕过识别本身（防止门禁恒真）
  const sample = ['jobs:', '  build:', '    steps:', '      - name: A', '        run: npm ci',
    '      - name: B', '        if: false', '        run: node x.js',
    '      - name: C', '        continue-on-error: true', '        run: y'].join('\n');
  const bs = splitStepBlocks(sample);
  assert(bs.length === 3, '自检 splitStepBlocks 应切出 3 个 step 块，实际 ' + bs.length);
  assert(blockBypass(bs[0].text).length === 0, '自检 正常步骤不应判绕过');
  assert(blockBypass(bs[1].text).indexOf('if: false') >= 0, '自检 if: false 必须识别');
  assert(blockBypass(bs[2].text).indexOf('continue-on-error: true') >= 0, '自检 continue-on-error: true 必须识别');
  assert(blockBypass('        continue-on-error: false').length === 0, '自检 continue-on-error: false 不算绕过');
}

const wfDir = path.join(__dirname, '..', '.github', 'workflows');
const files = fs.readdirSync(wfDir).filter(f => /\.ya?ml$/i.test(f));
assert(files.length > 0, '.github/workflows 下应有工作流文件');

// 各层级允许出现的键（GitHub Actions 官方 schema 的子集，只列容易写错的）
const WORKFLOW_KEYS = ['name', 'on', 'permissions', 'env', 'defaults', 'concurrency', 'jobs', 'run-name'];
const JOB_KEYS = ['name', 'runs-on', 'permissions', 'needs', 'if', 'env', 'defaults', 'concurrency',
  'outputs', 'steps', 'strategy', 'timeout-minutes', 'continue-on-error', 'container', 'services',
  'uses', 'with', 'secrets'];
const STEP_KEYS = ['name', 'id', 'if', 'uses', 'run', 'with', 'env', 'working-directory', 'shell',
  'continue-on-error', 'timeout-minutes'];

let checked = 0;
for (const f of files) {
  const file = path.join(wfDir, f);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);

  // 定位顶层块（缩进为 0 的 `key:`）
  const topKeys = [];
  let jobsIndent = -1, jobsLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z_][\w-]*):/.exec(lines[i]);
    if (m) { topKeys.push(m[1]); if (m[1] === 'jobs') { jobsIndent = 0; jobsLine = i } }
  }
  assert(topKeys.includes('name'), f + ' 缺少顶层 name');
  assert(topKeys.includes('on'), f + ' 缺少顶层 on');
  assert(topKeys.includes('jobs'), f + ' 缺少顶层 jobs');
  for (const k of topKeys) {
    assert(WORKFLOW_KEYS.indexOf(k) >= 0, f + ' 顶层出现非法键：' + k);
  }
  assert(jobsLine >= 0, f + ' 未找到 jobs');

  // 遍历 job（jobs 下缩进 2 的键）
  for (let i = jobsLine + 1; i < lines.length; i++) {
    const jobM = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(lines[i]);
    if (!jobM) continue;
    const jobName = jobM[1];
    // 收集该 job 的键（缩进 4）与 steps 位置
    let stepsLine = -1, jobEnd = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (/^ {2}[A-Za-z_][\w-]*:\s*$/.test(l)) { jobEnd = j; break }
      if (/^ {4}steps:\s*$/.test(l)) stepsLine = j;
      const km = /^ {4}([A-Za-z_][\w-]*):/.exec(l);
      if (km) assert(JOB_KEYS.indexOf(km[1]) >= 0, f + ' job ' + jobName + ' 出现非法键：' + km[1]);
    }
    if (stepsLine < 0) continue;

    // 遍历 steps 下的列表项（缩进 6 的 `- `），以及每个项的键（缩进 8）
    for (let j = stepsLine + 1; j < jobEnd; j++) {
      const itemM = /^ {6}-\s+(.*)$/.exec(lines[j]);
      const bareM = /^ {6}-\s*$/.exec(lines[j]);
      if (!itemM && !bareM) {
        // 列表项之间的注释行是合法 YAML（本文件里就有：在两步之间写说明）。
        // 它不含键、不改变结构，放行；否则一条解释性注释会被报成"缩进结构异常"。
        if (/^ {6}#/.test(lines[j])) continue;
        // steps 内出现非列表项内容，说明缩进结构异常
        if (/^ {6}\S/.test(lines[j]) && lines[j].trim()) {
          throw new Error('FAIL: ' + f + ' steps 下第 ' + (j + 1) + ' 行不是列表项：' + lines[j].trim());
        }
        continue;
      }
      const stepKeys = [];
      if (itemM && itemM[1].trim()) {
        const km = /^([A-Za-z_][\w-]*):/.exec(itemM[1].trim());
        if (km) stepKeys.push(km[1]);
      }
      // 该 step 的后续键（缩进 8）
      for (let k = j + 1; k < jobEnd; k++) {
        const l = lines[k];
        if (/^ {6}-\s/.test(l) || /^ {6}-\s*$/.test(l)) break;
        if (/^ {4}\S/.test(l) && !/^ {4}steps:/.test(l)) break;
        const km = /^ {8}([A-Za-z_][\w-]*):/.exec(l);
        if (km) stepKeys.push(km[1]);
      }
      for (const sk of stepKeys) {
        // 核心断言：permissions / runs-on / needs / strategy 等只能出现在 workflow 或 job 级。
        // 写到 step 级会让整个工作流文件失效，而不是让这一步失败。
        assert(STEP_KEYS.indexOf(sk) >= 0,
          f + ' step 出现非法键 `' + sk + '`（只能出现在 workflow/job 级；' +
          '写在这里会让整个工作流文件失效，表现为每次 push 瞬间失败且 jobs 为空）');
      }
      assert(stepKeys.length > 0, f + ' 第 ' + (j + 1) + ' 行的 step 没有任何键');
      checked++;
    }
  }

  // permissions 只能出现在缩进 0（workflow）或 4（job）
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)permissions:/.exec(lines[i]);
    if (!m) continue;
    const ind = m[1].length;
    assert(ind === 0 || ind === 4,
      f + ' 第 ' + (i + 1) + ' 行 permissions 缩进为 ' + ind + '，只允许 0（workflow 级）或 4（job 级）');
  }
}

// 版本一致性：CI 语法检查必须覆盖 lib/mcp 与新增的入口
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
assert(pkg.scripts && pkg.scripts.check, 'package.json 应有 check 脚本');
assert(pkg.scripts.test && /test\/all\.js/.test(pkg.scripts.test), 'package.json test 应指向 test/all.js');

// CHANGELOG 覆盖门禁依赖 git 历史与 tag：build.yml 的 checkout 必须是全历史（fetch-depth: 0）。
{
  const buildYml = fs.readFileSync(path.join(wfDir, 'build.yml'), 'utf8');
  // 注释掉的行不是步骤：不剥离注释时，把 `run: npm ci` 改成 `# run: npm ci`
  // 仍然能匹配正则，门禁就会假绿（注入验证时实际踩到）。
  const buildCode = buildYml.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  assert(/actions\/checkout@[0-9a-f]{40}[\s\S]{0,240}fetch-depth:\s*0/.test(buildCode),
    'build.yml 的 checkout 需要 fetch-depth: 0（否则 CHANGELOG 覆盖门禁只能 SKIP，回归会漏掉）');
  // Build provenance attestation: pinned action, job-scoped write perms, CI artifact path.
  assert(/name:\s*Attest CI-built engine provenance[\s\S]{0,600}uses:\s*actions\/attest-build-provenance@[0-9a-f]{40}/.test(buildCode),
    'build.yml 缺少 pin 到 commit SHA 的 attest-build-provenance 步骤');
  assert(/id-token:\s*write/.test(buildCode) && /attestations:\s*write/.test(buildCode),
    'build.yml 的 attestation 需要 job 级 id-token: write 与 attestations: write');
  assert(/subject-path:\s*dist\/disk-clean-win-x64\.exe/.test(buildCode),
    'attestation 的 subject-path 应为 CI 构建的 dist/disk-clean-win-x64.exe');
  assert(/name:\s*Attest CI-built installer provenance[\s\S]{0,500}uses:\s*actions\/attest-build-provenance@[0-9a-f]{40}[\s\S]{0,220}subject-path:\s*gui\/dist\/disk-clean-setup-\*\.exe/.test(buildCode),
    'build.yml 缺少针对 CI 构建安装器的 attestation 步骤（P1-7）');
  // 必需步骤：只断言结构合法不够，删掉测试/MCP E2E/覆盖率/构建步骤时 workflow 依然"合法"。
  // 这里覆盖 build.yml 的全部关键步骤：装依赖、审计、依赖白名单、语法、MCP E2E、单次
  // 测试+覆盖率、真实回收站往返、引擎+安装器构建、指纹断言、安装器引擎绑定、attestation、artifact 上传。
  for (const step of [
    [/run:\s*npm ci/, 'npm ci'],
    [/run:\s*npm audit --audit-level=high/, 'npm audit'],
    [/name:\s*Assert runtime dependencies stay on the whitelist/, 'runtime dependency whitelist'],
    [/run:\s*node scripts\/check-syntax\.js/, 'check-syntax'],
    [/run:\s*node scripts\/mcp-e2e\.js/, 'mcp-e2e.js'],
    [/name:\s*Test suite \+ coverage gate \(single run\)[\s\S]{0,900}run:\s*npm run coverage:check/, 'single test+coverage run'],
    [/name:\s*Real recycle-bin round trip \(Windows shell\)[\s\S]{0,400}DSK_TEST_REAL_DELETE:\s*'1'[\s\S]{0,120}run:\s*node test\/clean-safety\.js/, 'real recycle-bin round trip'],
    [/run:\s*powershell[^\n]*build-installer\.ps1/, 'build-installer.ps1'],
    [/run:\s*node scripts\/fingerprint\.js check/, 'fingerprint check'],
    [/name:\s*Assert installer embeds the engine[\s\S]{0,900}\.engine\.sha256/, 'installer embeds engine assertion'],
    [/name:\s*Attest CI-built engine provenance/, 'engine attestation'],
    [/name:\s*Upload artifact/, 'artifact upload'],
  ]) {
    assert(step[0].test(buildCode), 'build.yml 缺少必需步骤：' + step[1]);
    const blocks = splitStepBlocks(buildCode);
    const matched = blocks.filter(function (bl) { return step[0].test(bl.text); });
    assert(matched.length > 0, 'build.yml 必需步骤块未定位：' + step[1] + '（无法做防绕过检查）');
    for (const bl of matched) {
      const hits = blockBypass(bl.text);
      assert(hits.length === 0, 'build.yml 必需步骤 ' + step[1] + ' 含可绕过写法：' + hits.join(', '));
      const ifLines = bl.text.split(/\r?\n/).filter(function (l) { return /^\s*if:\s*/.test(l); });
      for (const il of ifLines) {
        assert(ALLOWED_REQUIRED_IF.test(il.trim()), 'build.yml 必需步骤 ' + step[1] + ' 带非白名单 if: 条件：' + il.trim());
      }
    }
  }
  // P3-3：build job 不允许再单独跑一遍 test/all.js（coverage:check 内部已经跑全量并判定失败）。
  // scoped 到 build job：v0.23 新增的 compat 矩阵 job 刻意只跑 node test/all.js（不重复覆盖率/构建）。
  function sliceJob(yamlText, name) {
    const ls = String(yamlText || '').split(/\r?\n/);
    const start = ls.findIndex(function (l) { return new RegExp('^ {2}' + name + ':\\s*$').test(l); });
    if (start < 0) return null;
    let end = ls.length;
    for (let k = start + 1; k < ls.length; k++) {
      if (/^ {2}[A-Za-z_][\w-]*:\s*$/.test(ls[k])) { end = k; break; }
    }
    return ls.slice(start, end).join('\n');
  }
  const buildJobText = sliceJob(buildCode, 'build');
  assert(buildJobText, 'build.yml 缺少 build job');
  assert(!/run:\s*node test\/all\.js/.test(buildJobText),
    'build job 不应单独跑 test/all.js（coverage:check 已运行全量测试并带阈值判定，重复运行浪费 CI 时间）');
  assert(/node-version:\s*22/.test(buildJobText), 'build job 仍应使用 Node 22（覆盖率/构建基准）');

  // v0.23（M4）→ F2：兼容矩阵 job（Node 18.15.0 / 20 / 22）——精确覆盖 engines >=18.15 下限。
  const compatText = sliceJob(buildCode, 'compat');
  assert(compatText, 'build.yml 缺少 compat 兼容矩阵 job（Node 18.15.0/20/22）');
  assert(/strategy:\s*\n(?:[ \t]+.*\n)*?[ \t]+matrix:\s*\n(?:[ \t]+.*\n)*?[ \t]+node-version:\s*\[18\.15\.0,\s*20,\s*22\]/.test(compatText),
    'compat job 的 matrix.node-version 必须为 [18.15.0, 20, 22]（精确覆盖 engines >=18.15 下限）');
  assert(/fetch-depth:\s*0/.test(compatText),
    'compat job 的 checkout 需要 fetch-depth: 0（docs-consistency 的 CHANGELOG 覆盖门禁需要 tag 与历史）');
  assert(/run:\s*node scripts\/check-syntax\.js/.test(compatText), 'compat job 应跑语法检查');
  assert(/run:\s*npm ci/.test(compatText), 'compat job 应执行 npm ci（构建指纹测试需要 devDependencies）');
  assert(/run:\s*node test\/all\.js/.test(compatText), 'compat job 应跑全量测试（node test/all.js）');
  for (const bl of splitStepBlocks(compatText)) {
    const hits = blockBypass(bl.text);
    assert(hits.length === 0, 'compat job 步骤不得含可绕过写法：' + hits.join(', '));
  }
  // 自检：sliceJob 逻辑防止恒真/恒空
  assert(sliceJob('jobs:\n  a:\n    steps:\n  b:\n    steps:\n', 'a').indexOf('steps:') >= 0 &&
    sliceJob('jobs:\n  a:\n    steps:\n  b:\n    steps:\n', 'a').indexOf('  b:') < 0, '自检 sliceJob 应按 2 空格 job 边界切片');
}

// 所有第三方 actions 必须 pin 到完整 40 位 commit SHA（tag 可被移动）
for (const f of files) {
  const src = fs.readFileSync(path.join(wfDir, f), 'utf8');
  const uses = Array.from(src.matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm)).map(function (m) { return m[1]; });
  for (const u of uses) {
    assert(/^[^@]+@[0-9a-f]{40}$/.test(u), f + ' 的 uses 必须 pin 到 40 位 commit SHA：' + u);
  }
}

console.log('PASS ci-workflow: ' + files.length + ' 个工作流文件结构合法，共校验 ' + checked + ' 个 step；层级用键无误，必需步骤与 SHA pin 完整');
