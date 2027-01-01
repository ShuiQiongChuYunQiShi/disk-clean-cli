# 2026-12-31 复盘整改实施记录（v0.24–v0.31 / R1–R9）

> 文档状态：现行 ｜ 最后校验 2027-01-02
>
> 依据：[COMPREHENSIVE-REVIEW-2026-12-31.md](COMPREHENSIVE-REVIEW-2026-12-31.md) 的 R1–R12 与路线图；
> 基线 `40ec815`。本记录只登记**本轮实际实施的代码修复、行为测试与注入证据**；
> 不发布、不 push、不打 tag、不操作真实用户数据/真实回收站/系统配置。
> 版本号沿用内部迭代先例（v0.24.0–v0.31.0，合并入 v0.12.0 pending 候选，不改 `lib/version.js`/package 版本）。

## 1. 结论（先行）

| 编号 | 主题 | 状态 | 内部迭代 | 提交（fix + 记录） |
|---|---|---|---|---|
| R1 | HTTP 写通道预览绑定（`/api/clean`、`/api/organize apply/rollback`、`/api/dedup rollback`） | 已实现 + 行为测试 + 3 组注入 | v0.24.0 | `0ab7245` + `93db535` |
| R2 | 收据语义 4 点（无逐项行不假成功 / 确认量只计可确认项 / SID 失败重试 / 恢复归属只认成功项） | 已实现 + 4 组注入 | v0.25.0 | `0ae4547` + `35a5a83` |
| R4 | GUI 快扫开关（`/api/scan` 透传 `--quick`，多根 400）+ 无报告清理中心 | 已实现 + 行为测试 + 4 组注入 | v0.26.0 | `6035aa0` + `5175107` |
| R5 + R8 | 文案诚实化（README/首页/风险列 i18n/日程视图）+ `--help` 退出码/约束 | 已实现 + 2 组注入 | v0.27.0 | `f76c5bb` + `ed7fed4` |
| R6 | 测试加固（engine-edge 显式 SKIP、D-b 等待行为化、quickScope 正负例、remediation-f 真实 worker、capability-matrix 剥注释） | 已实现 + 5 组注入 + 1 探针 | v0.28.0 | `60b2ec1` + `9bfc2d2` |
| R3 | 验证补证：长写等待循环行为测试（`waitForMutatingDrain`）+ 100 万级合成基准 | 已实现/已跑 + 1 组注入 | v0.29.0 | `de96dfe` + `e6d28b5` |
| R7 | UNC 根前缀保留（`splitSegs`/`rootPathOf`/`guard.canonKey`）+ `escapedWhitelist` 写入审计 | 已实现 + 4 组注入 | v0.30.0 | `0456422` + `92f1b98` |
| R9 | 架构收敛：`lib/ps.js` 统一 PowerShell 执行、`clean.resultReceipt` 收据单源、`guard.normKey` 路径键单源 | 已实现 + 3 组注入 | v0.31.0 | `f5786b4` + `705b8d7` |
| R10 | 分发/签名/采用数据 | 未动（外部约束，待人工） | — | — |
| R12 | 沙箱后 C 盘可用 15.86→14.32 GB 未解释 | 仅记录（未排查） | — | — |

**未验证（需真人/外部）**：真实交互式关窗长写 >60s（C# 壳）；GUI 高 DPI / 200% 缩放 / 读屏（#9）；
新候选的主机/Sandbox 真机复验；tag/Release/npm/WinGet/签名（均待人工批准）。
**已完成（2027-01-02）**：push `40ec815..7f55e94` → `origin/master`（CI build/codeql/zizmor 全绿）；候选制品重建（`7f55e94`，见 §5）。

## 2. 逐版变更摘要

### v0.24.0 · R1 HTTP 写通道预览绑定（`0ab7245`）
- `lib/serve.js` 新增一次性预览登记表（`issuePreview`/`consumePreview`，TTL 10min、上限 200、`DSK_PREVIEW_TTL_MS` 可注入）。
  - `/api/clean`：预览签发 `planId`（`pv-…`）并登记 type/origPaths/olderThan/cursor/cutoffMs/planId；执行必须回传该 `planId`，
    按登记参数重算 `clean.validate` 并比对计划指纹（变化即 400），并保留“执行必须原样回传预览候选 paths”；`recycle-bin` 同样预览→执行；响应含 `planDigest`。
  - `/api/organize`：apply/rollback 预览签发 `planId`（apply 绑定 items+roots，rollback 绑定 batch 摘要）；执行只认服务端登记内容（篡改 items 400），rollback 透传 `expectBatch`。
  - `/api/dedup`：`rollback:true` 默认只预览（返回 `wouldRestore` + `planId`，不改文件）；执行需 `dryRun:false` + `planId`，记录自预览后变化 400。
  - GUI：`view-dedup.js` 回滚、`view-organize.js` apply/rollback 改为“先预览 → 确认 → 带 planId 执行”。
- 测试：`test/serve-integration.js` 7p（直发/伪造/复用/过期/候选变化/organize apply 预览→执行与篡改/dedup 预览）；`test/remediation-a/c/f.js` HTTP 执行改带 planId；`test/gui-e2e.js` 断言回收站/junk/批量/续跑/回滚执行都回传 planId。
- 注入（3 组，均红→恢复绿）：跳过 clean planId 绑定 → “R1 直发 clean 必须 400：200…”；organize apply 接受任意 items → “R1 直发 organize apply 必须 400：200…”；dedup rollback 忽略 dryRun → “dedup rollback 默认应只预览并签发 planId：400…”。

### v0.25.0 · R2 收据语义四点（`0ae4547`）
- `lib/clean.js`：删除 `okCount` 强标前 N 项回退（无逐项行只按 `existsSync` 判定，不能证明即 failed）；`recycledConfirmedBytes` 在 `recoveryUnverified` 时只计有 `recoveryKey` 的 moved 项，未确认部分单列 `recycledUnverifiedBytes`（结果与审计同步）。
- `lib/recyclebin.js`：`currentUserSid` 失败不置 `_currentSidResolved`（下次重试）；whoami 改用 `%SystemRoot%\System32\whoami.exe` 绝对路径优先（修复 Git Bash 等 PATH 先命中 Unix whoami 导致恒失败）。
- `lib/recycle-index.js`：`cleanedPathSet/cleanedKeySet` 对含 `items` 的审计只取 `status==='moved'`（清空回收站按 `removed`），排除 `result==='error'` 与 `*:\$RECYCLE.BIN` 通配符；无 items 的旧审计回退 paths（仍排除通配符）。
- 测试：`remediation-c.js` 三组（无逐项行假成功、unverified 确认量分列、恢复归属集合）；`remediation-f.js` SID 失败后重试（子进程模拟 SystemRoot 缺失再恢复）。
- 注入（4 组，均红→恢复绿）：okCount 回退 / 确认量计入全部 moved / cleanedPathSet 纳入失败项 / SID 失败缓存 null。

### v0.26.0 · R4 GUI 快扫 + 无报告清理中心（`6035aa0`）
- `lib/serve.js`：`spawnScanJob` 接受 `body.quick===true` 追加 `--quick`；多根 + quick 返回 400。
- GUI：`index.html` 增 `#quickToggle`；`home-scan.js` 多选盘拦截（`home.quickSingleRoot`）、确认弹窗提示不覆盖全盘、请求体带 `quick:true`；`renderNoReport()`（隐藏报告 tab、只显示清理中心）；`boot.js` 在 `/api/report` 404 时调用；`home-report.js` `renderCleanCenter(null)` 安全渲染，回收站按钮 `disabled = hist`（无报告可用，仍先预览后确认），一键全清无报告时禁用；`findSugg` 空安全。
- i18n：`home.quick`/`home.quickNote`/`home.quickSingleRoot`/`rep.noReportCleanHint` 中英。
- 测试：`serve-integration.js` 7q（多根 400、单根 quick 走真实 worker 得 quick 专属错误证明 `--quick` 透传）；`gui-e2e.js` 3b（多盘拦截/单盘确认/quick:true）与 9b（无报告启动：隐藏 tab、说明、回收站可用、junk-temp 禁用）。
- 注入（4 组）：不透传 `--quick` / 去掉多根 400 / GUI 不发 `quick` / 无报告回收站仍禁用。

### v0.27.0 · R5 + R8 文案诚实化 + 帮助/退出码（`f76c5bb`）
- `index.html` 副标题去掉「微信/QQ 等缓存」；风险列 `risk.*` 中英；日程视图频率/星期/状态本地化。
- README 中英：`~8x faster` → 「单机实测约 8×，非逐机保证」；`Markdown report (EN/ZH)` → 「中文模板；快扫范围段中英双语」；截图说明改为 `docs/images/`；GUI 双语声明去「fully/完整」；退出码改为实际语义（0 成功 / 1 错误 / 2 部分完成或结果未知 / 3 扫描取消）。
- `bin/disk-clean.js --help`：新增退出码段、`--quick` 仅单根、无报告也可清空回收站说明；`lib/i18n.js` 同步英文条目；mftscan 说明改「单机实测约 8x 提速」。
- 测试：`gui-e2e.js` 风险列 zh/en 标签断言；`cli-i18n.js` 中英 help 断言（退出码/仅单根/无报告回收站）。
- 注入（2 组）：风险列恢复原样输出 `x.risk`；帮助去掉 `--quick` 仅单根说明。

### v0.28.0 · R6 测试加固（`60b2ec1`）
- `test/engine-edge.js`：链接/长路径创建失败改显式 `SKIP-RECORD`；symlink 与 junction 同时不可用则失败（`DSK_ALLOW_SKIP_LINKS=1` 可显式降级）。
- `lib/serve.js`：抽出并导出 `mutatingWaitStep(left, elapsed, warned, grace)`；`remediation-d.js` 增行为断言（count=0 才 done、-1 未知不得当已归零、超 60s 首次告警一次、超时永不 done）。
- `test/remediation-e.js`：删除对 `home-report.js` 的源码字符串断言；`test/gui-e2e.js` 增负例（无 quickScope 的历史报告不显示 `#quickScopeNotice`）。
- `test/remediation-f.js`：MCP/HTTP 的 `recoveryUnverified` 用例不再 mock `taskRunner.runTask`，改为 `NODE_OPTIONS=--require _fake-system-preload.js` 走真实 worker 子进程 + 系统动作替身（断言夹具被模拟移走、`cleanPaths` 有记录）。
- `test/capability-matrix.js`：提取 CLI `case '...'` 前先 `stripJsComments` 剥注释 + 自检（注释里的 case 不得计入）。
- 注入（5 组 + ghost 探针）：不剥注释+ghost case / -1 当已归零 / 无条件渲染 notice / worker 丢 recoveryUnverified / 强制链接失败；探针：修复后仅 ghost 注释仍绿。

### v0.29.0 · R3 验证补证（`de96dfe`）
- `lib/serve.js`：在 `mutatingWaitStep` 之上抽出 `waitForMutatingDrain`（可注入 getCount/now/grace/poll），shutdown 改用它；`remediation-d.js` 增行为断言（序列 -1→2→0：持续等待、只告警一次、最终 done；`-1` 未知永不当作已归零；超时永不 done）。
- **100 万级合成基准**（隔离临时 HOME、自清理，约 16 分钟）：`--files 1000000 --dirs 10000 --dup-groups 20` → 生成 486,073 ms；walk 311,239 ms（1,000,000 文件 / 10,001 目录 / 487,895,960 字节 / exit 0 / 峰值 RSS 169.9 MB）；dedup 123,979 ms（950,000 文件 / 225,920 组，合成内容周期性重复）；oddities 30,000 ms 触达默认 30s 预算（149,368 文件 / `truncated=true`）；MFT skipped。详见 `docs/BENCHMARKS.md` §2.5、`docs/REAL-ENVIRONMENT-CHECKLIST.md`。
- 注入（1 组）：`mutatingWaitStep` 把 `-1` 当已归零 → D-b 行为断言红。

### v0.30.0 · R7 UNC 根 + escapedWhitelist 审计（`0456422`）
- `lib/engine-core.js`：新增 `uncPrefix()`；`splitSegs` 先剥 `\\server\share` 再分段；`rootPathOf` 对 UNC 偏移 2 段并补回 `\\` 前缀；纯函数提升到模块级并导出 `_paths`。
- `lib/guard.js`：`canonKey` 对 UNC 走词法 `path.resolve`（不做可能阻塞/触网的 realpath）。
- `lib/clean.js`：普通清理审计条目写入 `escapedWhitelist`（临时段逃生路径清单）。
- 测试：`engine-edge.js` R7（splitSegs/rootPathOf/canonKey/safety.checkPath UNC 根内外/clean 计划往返，lstat 桩避免触网）；`remediation-c.js` R7（escapedWhitelist 计划与审计）。
- 注入（4 组）：splitSegs 不剥前缀 / rootPathOf 丢前缀 / canonKey UNC 不归一 / 审计不写 escapedWhitelist。

### v0.31.0 · R9 架构收敛（`f5786b4`）
- 新增 `lib/ps.js`：`runScript`（spawnSync，`{ok,status,out,err}`，默认 `-NoProfile -NonInteractive -EncodedCommand` + UTF-8 前缀 + 超时/maxBuffer 归一）、`execScriptSync`（execFileSync，返回 stdout）、`runFile`（`-File`，兼容 out/err 与 stdout/stderr）。
  - 迁移：`clean.runPS`、`engine-core.runPS`、`programs.runPS`（**补 UTF-8 前缀**）、`i18n.detect`、`recyclebin` Shell fallback、`dedup` 硬链接 PS 回退、`health` 默认 runner、`usn` 默认 PS runner、`restore` 默认 runner/status；移除 `clean.js` 的 `utf16leB64`。
  - 超时错误归一：spawnSync 超时保留 `ETIMEDOUT` 并附 stderr。
- `clean.resultReceipt(r, planIdFallback)`：`serve.apiClean` 与 `tools.disk_clean` 的 `resultFields` 改用它。
- `guard.normKey(p)`：`safety.normKey`、`clean.keyOfPath`、`engine-core.keyOf` 统一委托。
- 测试：`remediation-f.js` F3 改 `lib/ps.js` 行为断言（UTF-8 前缀生效 / `utf8:false` 对照 / 超时返回错误）+ 接线断言；`remediation-c.js` R9（resultReceipt 归一与 planId 回退、guard.normKey 含盘根、三处委托静态断言）。
- 注入（3 组）：ps.js 去 UTF-8 前缀 → clean.runPS 输出 gb2312；resultReceipt 丢 logicalRemovedBytes → HTTP 成功断言红；guard.normKey 不去尾斜杠 → 盘根断言红。

## 3. 最终验证（本机 HEAD）

| 命令 | 结果 |
|---|---|
| `npm run check`（`node scripts/check-syntax.js`） | PASS（144 文件） |
| `node test/all.js` | **59/59 passed**（56 套件 + 3 T1 自检） |
| `npm run coverage:check` | PASS：**85.48% 行 / 86.95% 函数**（1126/1295）；每文件 ≥25%；关键模块达标 |
| `node test/docs-consistency.js` | PASS（56 套件登记 / 17 MCP 工具 / 16 受保护段 / 18 命令 / 11 配置项 0 死配置） |
| `node test/repo-refs.js` | PASS |
| `node test/capability-matrix.js` | PASS（31 条能力双向核对；0 处已知不一致） |

注入验证合计：**26 组旧行为/弱点注入均变红、恢复后绿**（V1 3 + V2 4 + V3 4 + V4 2 + V5 5 + V6 1 + V7 4 + V8 3），另 V5 ghost 探针 1 项。

## 4. 未证事项与剩余风险

- **需真人/外部**：真实交互式关窗长写 >60s（C# 壳 `MainForm.cs`/`Program.cs` 仍为静态断言 + 手工验证）；GUI 高 DPI/200%/读屏（#9）。
- **未做**：R10 分发/签名/采用数据（外部约束）；R12 沙箱后 C 盘 1.5GB 变化（仅记录）；`1M` 基准为单次合成树运行，不代表真实卷；`dedup` 225,920 组是合成内容周期性重复所致，不是产品缺陷。
- **候选制品已重建（2027-01-02，`7f55e94`）**：见 §5；push 已执行（`40ec815..7f55e94` → `origin/master`，CI 全绿）；
  未 tag/发布/审批（AGENTS.md 硬边界）。
- 本轮全部为本地提交（`40ec815..HEAD` 共 17 个提交：1 复盘快照 + 8 组 fix+记录），工作树保持 clean（除忽略产物）。

## 5. 候选重建记录（2027-01-02，`7f55e94`）

- **前置**：`git push origin master` → `40ec815..f21d8c3  master -> master`（18 提交）。工作树中仅有本地 `.agents/`（ZCode 技能目录，未跟踪）；
  通过 `.git/info/exclude` 本地忽略使构建树 `dirty=false`（未改动仓库文件、未删除该目录）。
- **首次重建（`f21d8c3`）**：`powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1`（make-icon → dotnet publish → build-sea → stage → ISCC → checksums），EXIT=0；
  引擎 SHA-256 `d782a82b…`、安装器 `6e8c142e…`，`fingerprint.js check` 与 `mcp-e2e --exe` 均 PASS。
- **CI 环境依赖修复**：首次推送后的远端 `build`/`compat` 失败于 `test/remediation-f.js` 的 R2 `currentUserSid` 重试用例——旧写法把 `SystemRoot` 指向假目录，
  依赖 PATH 里 `whoami` 是 Unix 版（Git Bash）；CI 的 PowerShell 下 `whoami` 是 Windows 版仍成功。改为在 require 前替换 `child_process.spawnSync`
  （第一次模拟失败、第二次恢复），测试与宿主无关；Git Bash/PowerShell 两宿主均绿，注入旧缓存行为变红（`a=null,b=null,calls=1`）→ 恢复绿。
  提交 `7f55e94`（test + docs）推送后 CI build/codeql/zizmor 全绿。
- **最终重建（`7f55e94`，当前候选）**：`build-installer.ps1` EXIT=0。
  - 引擎 `dist/disk-clean-win-x64.exe`（86,892,544 字节）SHA-256 `9a685e7a57a2deb24b910df748214dac81072233441ff5b43b4aa8b5c4b0a55c`；
    `build-info` = `{"version":"0.12.0","commit":"7f55e94","dirty":false,"builtAt":"2027-01-01T18:02:47Z","fingerprint":"0.12.0+7f55e94","form":"sea"}`；
    `--version` = `disk-clean v0.12.0 (build 7f55e94)`。
  - 安装器 `gui/dist/disk-clean-setup-0.12.0.exe`（26.0 MB）SHA-256 `471acaa5f7b7740b34481d2ea532fe21df267b4a05c005ea1c0ae516cfec0fbb`；
    `.engine.sha256` == 引擎 SHA-256（内嵌引擎一致）。
  - **验证**：`node scripts/fingerprint.js check --require-clean-worktree` PASS（7/7 项，commit == HEAD、dirty=false、工作树干净）；
    `node scripts/mcp-e2e.js --exe dist/disk-clean-win-x64.exe` PASS（22 行响应 / 非协议行 0）；构建后 `git status --porcelain` 为空。
- **未做**：新候选的主机/Sandbox 真机复验（安装器静默安装、真实回收往返等证据仍来自旧候选 `4ac2620`；产品代码差异为 v0.24–v0.31）；
  长写关窗 >60s、GUI 高 DPI/读屏仍待真人。`docs/REAL-ENVIRONMENT-CHECKLIST.md` 已同步新候选哈希。
- **说明**：记录本次候选哈希的 docs 提交会让 HEAD 前进一格（历史候选 `4ac2620` 同样如此）；发布前按 `RELEASE-PLAYBOOK.md` 在当前 HEAD 重建并再跑
  `fingerprint.js check --require-clean-worktree` 即可。
