# 2027-01-02 续推整改实施记录（v0.32–v0.34 / M5、statefile EPERM、R11）

> 文档状态：现行 ｜ 最后校验 2027-01-02
>
> 依据：[COMPREHENSIVE-REVIEW-2026-12-31.md](COMPREHENSIVE-REVIEW-2026-12-31.md) 的 M5（名义与只读能力分级）、R11（已知取舍注释），
> 以及推送后 CI 暴露的 `test/statefile.js` 并发子进程瞬时 `EPERM`；基线 `b72b8e0`。
> 本记录只登记本轮实际实施的代码/测试/文档与注入证据；不 push、不 tag、不发布、不审批；不操作真实用户数据。
> 版本号沿用内部迭代先例（v0.32.0–v0.34.0，合并入 v0.12.0 pending 候选，不改 `lib/version.js`/package 版本）。

## 1. 结论（先行）

| 编号 | 主题 | 状态 | 内部迭代 | 提交（fix + 记录） |
|---|---|---|---|---|
| M5 | 名义与只读能力分级（`unused-programs` risk=unknown、`schedule` 系统变更提示、MCP 描述/注解、矩阵/README） | 已实现 + 4 组注入 | v0.32.0 | `5230198` + `713a406` |
| — | statefile 锁/原子写瞬时 EPERM 加固 + 测试可诊断性 | 已实现 + 3 组注入 | v0.33.0 | `b205349` + `6c3a829` |
| R11 | 备份树保守否决 / 只读目录空目录窄缝注释 | 已注释（不改行为） | v0.34.0 | 见 §2 v0.34.0 |
| R12 | 沙箱后 C 盘可用 15.86→14.32 GB 未解释 | 未做（需真机） | — | — |

**未验证（需真人/外部）**：R12 真机 `drives`/`dir` 对照；真机只读 `duplicates`/`stale-large`/`old-files` 建议与 `oddities` 性能；
GUI 高 DPI / 200% 缩放 / 读屏（#9）；真实交互式关窗长写 >60s；新候选的主机/Sandbox 真机复验；发布审批/tag/Release/npm/WinGet（均待人工）。

## 2. 逐版变更摘要

### v0.32.0 · M5 名义与只读能力分级（`5230198`）
- `lib/programs.js`：`unused-programs` 只读建议 `risk: 'low'` → `'unknown'`，note 写明「使用情况未知（仅提示，不代表低风险）」；`action:'review'` 不变。
- GUI：`gui/web/view-schedule.js` 新增常驻提示 `#schedNotice`（`sched.notice`：仅扫描+报告、不清理；新增/删除会注册/删除 Windows 计划任务）；`gui/web/core.js` 增 zh/en 键。
- CLI：`bin/disk-clean.js` 的 `schedule` 帮助补「add/remove 会注册/删除 Windows 计划任务」；`lib/i18n.js` 同步英文。
- MCP：`disk_scan` 描述改为「不修改用户文件（会写报告与本地缓存）」并列出只读建议（久未使用的程序、手动处理清单）；`test/mcp-protocol.js` 显式断言 `disk_similar_images`/`disk_oddities` 的 `readOnlyHint:true && destructiveHint:false`。
- 文档：`docs/CAPABILITY-MATRIX.md` 新增 `unused-programs` 只读建议行、schedule 行补「仅扫描+报告，不清理；注册/删除 Windows 计划任务」、新增 M5 只读/建议/系统变更口径段；`README.md`/`README.zh-CN.md` 同步。
- 测试：`test/programs-usage.js`（risk=unknown + execSummary）、`test/gui-e2e.js`（摘要风险列含「未知/unknown」、计划任务页提示可见）、`test/cli-i18n.js`（中英 schedule 帮助）、`test/docs-consistency.js`（矩阵 M5 口径）、`test/mcp-protocol.js`。
- 注入验证（4 组，均红→恢复绿）：① risk 改回 `low` → programs-usage；② 去掉 GUI 计划任务提示 → gui-e2e；③ 帮助去掉计划任务说明 → cli-i18n；④ `disk_scan` 描述改回「不修改任何文件」→ mcp-protocol。

### v0.33.0 · statefile 锁瞬时 EPERM 加固（`b205349`）
- 根因：`tryAcquire` 只把 `EEXIST` 当锁竞争；Windows delete-pending / 共享冲突 / 扫描占用下 `openSync(lockFile,'wx')` 返回的瞬时 `EPERM/EACCES/EBUSY` 直接抛出 → `mutateJsonSync` 返回 `code:'EPERM'`（CI `compat (20)` 并发自增子进程偶发失败）。
- `lib/statefile.js`：
  - `tryAcquire`：瞬时 `EPERM/EACCES/EBUSY` 视为锁竞争返回 `null`，由 `acquireSync` 按 `retryMs` 重试到 `timeoutMs`（持续错误最终 `LOCK_TIMEOUT`）；open 成功但写入阶段瞬时失败时清理自造锁文件。
  - 新增 `isTransientFsError` / `retryTransientSync`：`releaseLock` 的 `unlink`、`atomicWriteFileSync` 临时文件 `open/write/close` 与失败清理 `unlink`、`runMutation` DELETE `unlink`、`appendLineLocked` `appendFileSync` 做有限次短退避重试（`ENOENT` 幂等保持）。
  - `atomicWriteFileSync` 失败返回保留 `code`。
- 测试：`test/statefile.js` 新增 4b 确定性注入（`open(.lock,'wx')`/`unlink(.lock)`/`rename` 第一次 EPERM → 成功；持续 EPERM → `LOCK_TIMEOUT`；原子写失败保留 `EACCES`）；`runWorker` 真正使用 `opts.timeoutMs` 并监听 `error`；`test/_statefile-worker.js` 失败输出 `{code,error}`；`rmQuiet` 带 `maxRetries/retryDelay`。
- 注入验证（3 组，均红→恢复绿）：① 瞬时 EPERM 改回 `throw`；② `releaseLock` 去重试；③ 原子写失败丢 `code`。

### v0.34.0 · R11 已知取舍注释
- `lib/rules.js`：`isBackupTreePath` 注释写明备份树保守否决的取舍（整段目录名匹配、宁漏不误伤）；`readonlyInfoForPath` 注释写明只读清单根目录本身若为空会进入 `empty-dirs` 样本的窄缝（`isFile === false` 只查祖先、不查目录自身；空目录无数据，属不扩大只读否决的保守取舍）。**不改任何行为**。
- 文档：本文件 + `docs/README.md` 现行表登记 + `CHANGELOG.md` v0.34.0 节。

## 3. 最终验证（本机）

| 命令 | 结果 |
|---|---|
| `npm run check` | PASS（144 文件） |
| `node test/all.js` | **59/59 passed**（56 套件 + 3 T1 自检） |
| `npm run coverage:check` | PASS：**85.47% 行 / 87.01% 函数**（1132/1301）；每文件 ≥25%；关键模块达标 |
| `node test/docs-consistency.js` | PASS（56 套件 / 17 MCP 工具 / 16 受保护段 / 18 命令 / 11 配置项 0 死配置） |
| `node test/repo-refs.js` | PASS |
| `node test/capability-matrix.js` | PASS（32 条能力双向核对；0 处已知不一致） |

注入验证合计：**7 组旧行为注入均变红、恢复后绿**（v0.32.0 4 组 + v0.33.0 3 组）。

## 4. 未证事项与剩余风险

- **需真人/外部**：R12 真机 `drives`/`dir` 对照；真机只读 `duplicates`/`stale-large`/`old-files` 与 `oddities` 性能；GUI 高 DPI/200%/读屏；长写关窗 >60s；新候选的 Sandbox/主机复验。
- **未做**：R10 分发/签名/采用数据（外部约束）；发布审批/tag/Release/npm/WinGet（人工）。
- **推送状态**：本轮全部为本地提交（`b72b8e0..HEAD`）；未 push（AGENTS.md：push 需确认）。
- **候选制品**：见 §5（收尾重建记录）。

## 5. 候选重建记录（2027-01-02，`454008b`，最终候选）

- **前置**：v0.32–v0.34 提交并推送后（`b72b8e0..454008b`）HEAD `454008b`（工作树干净；`.agents/` 经 `.git/info/exclude` 本地忽略，未改动/未删除）。
  `294e52e` 曾先重建一版（引擎 `5b0d44ff…`、安装器 `6cc7be24…`）；记录提交让 HEAD 前进后，在 `454008b` 重建为最终候选。
- **构建**：`powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1`（make-icon → dotnet publish → build-sea → stage → ISCC → checksums），EXIT=0。
- **引擎**：`dist/disk-clean-win-x64.exe`（86,894,592 字节）SHA-256 `bfeed64c764b93b1e4bb8fc507b5c12bc3928e2f45916ca7273d6d127cc0f38c`；
  `build-info` = `{"version":"0.12.0","commit":"454008b","dirty":false,"builtAt":"2027-01-02T04:10:07Z","fingerprint":"0.12.0+454008b","form":"sea"}`；
  `--version` = `disk-clean v0.12.0 (build 454008b)`。
- **安装器**：`gui/dist/disk-clean-setup-0.12.0.exe`（26.0 MB）SHA-256 `6c1ebc65e98cc52e4f9b30b2302008a488b8b51d3a94ccbbc423cc2ecddb8502`；
  `.engine.sha256` == 引擎 SHA-256（内嵌引擎一致）。
- **验证**：`node scripts/fingerprint.js check --require-clean-worktree` PASS（7/7 项）；`node scripts/mcp-e2e.js --exe dist/disk-clean-win-x64.exe` PASS（22 行响应 / 非协议行 0）；构建后 `git status --porcelain` 为空。
- **未做**：新候选的主机/Sandbox 真机复验；长写关窗 >60s、GUI 高 DPI/读屏仍待真人。记录本次哈希的 docs 提交会让 HEAD 前进一格，发布前按 `RELEASE-PLAYBOOK.md` 在当前 HEAD 重建即可。

## 6. 发布记录（2027-01-02，v0.12.0）

- **发布前准备**：RELEASE_NOTES 补 v0.24–v0.34；CHANGELOG 合并 `[0.12.0]`（v0.12.0–v0.34.0 + 候选重建 + 发布验证链修复）；release-guide 重生成（基线 `3cd8901`，125 提交）+ 状态头 + verify 结果；修复 `dev.js verify` exe E2E 测试树位置（`2be87a6`）；修复 wharf test 下两处 TMP 环境依赖（`3cd8901`：`engine-smoke` 显式 AppData 子目录、`all.js` T1 探针不依赖真实 HOME 路径形状）。
- **最终候选（`0349d54`）**：引擎 SHA-256 `6dcc32b69db750872a21a146d5e9d8d20fe557ac44841ca175408dfbbae2158e`（`build-info` `0.12.0+0349d54`，dirty=false）、安装器 `2b61f8b410e360285414140bd208b378c4c088784a3bf3c847b4246c903aafc7`；`fingerprint.js check --require-clean-worktree` PASS；`mcp-e2e --exe` PASS；`dev.js verify` 9/9；CI `0349d54` build+compat 18.15/20/22 全绿。
- **码头流程**：`wharf version abandon 0.9.0`（历史活动版本 test pending 无法补证据）→ `wharf version start disk-clean --version v0.12.0` → `wharf test disk-clean`（证据 `EV-20270102-002`，绑定 `0349d54`）→ `wharf release disk-clean --version v0.12.0` 生成待审批 `AR-20270102-0001-f851` → 看板「通过并执行」→ job `J-20270102-000212-3383` succeeded（149s）。
- **发布结果**：GitHub Release v0.12.0（非 draft，2027-01-02T07:00:48Z），tag `v0.12.0` → `0349d54`，6 资产齐全；`RELEASE-STATUS.json` 回写 github released（engine `6dcc32b6…` / installer `2b61f8b4…`）；tag 的 CI run 全绿；未发 npm（仍 0.7.1）/WinGet（0.9.0 pending-pr）。
- **Sandbox 复验**：最终候选 18 项 PASS（见 `docs/REAL-ENVIRONMENT-CHECKLIST.md`）。
- **待办**：固化「只走码头审批」（移除本地 approval 人工闸门路径）；B 阶段代码侧后续（MCP 固定对话基准、流程改进、真机只读/R12）。

## 7. 发布审批只走码头审批（2027-01-02 固化）

- **背景**：v0.10.0 / v0.11.0 曾漂移为本地 `approval.js confirm --session`；release-guide 模板与 PLAYBOOK 并列两种路径，导致默认落回本地人工闸门。
- **改动**：`scripts/approval.js` 停用本地 `request/confirm/list/revoke`（输出已停用并退出 1）、`check` 只接受 `--wharf-approval`；`scripts/publish-release.ps1` 强制 `-ApprovalFile`（未带直接 Fail，提示 `wharf release`）；`wharf.project.json` 移除本地审批命令条目；`scripts/dev.js` release-guide 模板/帮助改码头；`docs/WHARF-APPROVAL.md` 重写、`docs/RELEASE-PLAYBOOK.md`/`AGENTS.md`/`skills/release-sop/SKILL.md`/`docs/README.md` 同步。
- **测试**：`test/approval-gate.js`（15 项）+ `test/release-gate-args.js`（含无 `-ApprovalFile` 行为断言）；注入 4 组均红→恢复绿；全量 59/59、coverage 达标。
- **记录**：提交 `refactor(release): make wharf approval the only release approval path`（见 git log）；CHANGELOG `[Unreleased]` 节。

## 8. B 阶段代码侧（2027-01-02）：v0.35.0 MCP 固定对话基准 + disk_explain_usage 口径收口

- **背景**：`docs/SELF-REVIEW-2027-01-02.md` §6 P1「MCP 固定对话基准（10–20 组占用解释 → 可释放量）」；探索发现 `disk_explain_usage` 描述承诺「每类可释放量/风险/动作」但实现 `categories` 只有占用字段，`junkTotal` 是垃圾匹配总量而非安全可清理量，且「可释放量」有 4–5 个不同口径。
- **产品**：`lib/mcp/tools.js` `disk_explain_usage` 新增 `reclaim` 分层（`clean`/`irreversible`/`organize`/`review`；单源 `lib/report.js` `executiveSummary()`/`actionForType()`）、`reclaim.note`、`junkTotalNote`；`catDirHint` 补 `'游戏资产'`；工具描述与实现对齐；原有字段保留。
- **基准**：`scripts/mcp-dialog-bench.js`（18 组固定对话，合成树 + 隔离 HOME + 只读，不执行 confirm）+ `test/mcp-dialog-bench.js` 套件（注册 57 套件）。`docs/BENCHMARKS.md` §1.4/§2.6、`docs/CAPABILITY-MATRIX.md` 口径段、`docs/COVERAGE-BASELINE.md` 校准行、README 质量数字同步。
- **验证**：`npm run check` PASS（146 文件）；`node test/all.js` **60/60**（57 套件 + 3 T1）；`npm run coverage:check` PASS **86.76% 行 / 88.12% 函数**（1224/1389）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。
- **注入验证（5 组，均红→恢复绿）**：review 计入 cleanTotal / junkTotal 当 cleanTotal（g02）/ dry-run estBytes 口径改错 / reclaim.note 口径缺失 / catDirHint 去掉 `'游戏资产'` 键（静态锁）。
- **备注**：全量首跑 `task-runner.js`「TTL 持久化任务应完成」偶发失败一次（单独重跑与全量重跑通过）——按 v0.36.0 flaky 登记规则记录（见 `docs/MAINTENANCE.md` 已知 flaky 登记）。
- **提交**：`feat(mcp): add fixed dialog benchmark and reclaim buckets to disk_explain_usage`（`bf44f67`）+ 本记录提交。

## 9. B 阶段代码侧（2027-01-02）：v0.36.0 流程改进

- **双宿主检查**：`scripts/host-check.js`（7 个宿主敏感套件 × direct + PowerShell 两宿主；约 60s；`--json/--suites/--timeout`；找不到 powershell.exe 显式失败）；`scripts/dev.js` 新增 `host-check` 子命令 + `verify` 第 2b 步；`test/host-check.js` 套件（58 套件）。实测 7/7 套件双宿主通过。
- **flaky 登记**：`docs/MAINTENANCE.md`「## 已知 flaky 登记」+ 规则（3 条初始记录：statefile EPERM v0.33.0、remediation-f SID `7f55e94`、task-runner TTL 偶发观察）。
- **发布指南同步**：`docs/MAINTENANCE.md` 周期表「每个内部迭代后 doctor 看发布指南新鲜度」+ `AGENTS.md`。
- **候选重建规则**：`docs/RELEASE-PLAYBOOK.md` §4.6（只重建一次；哈希放发布后回填；HEAD 前进必须重建；v0.12.0 前 4 次循环教训）+ §4.5/§4.4 + `MAINTENANCE`/`AGENTS` 同步。
- **验证**：`npm run check` PASS；`node test/all.js` **61/61**（58 套件 + 3 T1）；`npm run coverage:check` PASS **86.78% 行 / 88.21% 函数**（1234/1399）；`node scripts/dev.js host-check` 7/7 双宿主通过；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。
- **注入验证（2 组，均红→恢复绿）**：host-check 跳过 PowerShell 宿主（假绿）/ flaky 登记节缺失。
- **提交**：`feat(process): add dual-host check, flaky registry and release process rules`（`c3b3166`）+ 本记录提交。

## 10. B 阶段代码侧（2027-01-02）：v0.37.0 R9 剩余大函数拆分 + CHANGELOG 门禁评估

- **拆分**：`lib/clean.js` `execute()` 回收站执行段（~106 行）→ 同文件 `executeRecycleBin(type, v, fresh, runner, o)`；`lib/engine-core.js` `--organize` 分支（~106 行）→ 新 `lib/move.js`（`existsP`/`ensureParent`/`movePath`/`runOrganizeMove`；guard 单源与 writeFileAtomic 注入不变）。纯重构，无行为变化。
- **测试跟随**：`test/cli-and-config.js` v7-7 静态锁改为检查 `lib/move.js` 文本 + `engine-core.js` 仍调用 `runOrganizeMove`；相关套件全绿。
- **CHANGELOG 门禁评估（结论：保持现状，不改门禁）**：
  - 机制：`scripts/release-docs.js` `findMissingChangelogCommits` 对 `base..HEAD` 的 feat/fix 提交，要求短 hash 出现在 `[Unreleased]`（或未发布版本的 `[version]`）节文本；提交正文 `Changelog: none` 可豁免。
  - 结论：保持。理由：① hash 绑定可追溯到具体提交；② `Changelog: none` 已覆盖纯内部重构；③ 改门禁为描述匹配/git notes 更脆弱；④ 两次提交成本可控（记录提交可与整改记录合并）。
- **验证**：`npm run check` PASS（149 文件）；`node test/all.js` **61/61**；`npm run coverage:check` PASS **86.79% 行 / 88.23% 函数**（1237/1402）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。
- **提交**：`refactor(engine): split recycle-bin execute and organize move out of big functions`（`80400a8`）+ 本记录提交。

## 11. B 阶段（2027-01-02）：真机只读验证 + R12 结论（笔记本主机）

- **执行**：SSH 端口 22 / 用户 SQCYQS（Session 0）；22 可达，2222 端口 banner 超时；候选 exe `C:\dsk-sbx-20270102\disk-clean-win-x64.exe`（SHA-256 `6dcc32b6…`、`0.12.0+0349d54` dirty=false）。**全部只读**（不清理/不移动/不删除；脚本经 `-EncodedCommand` 传入，不在主机落脚本）；产品自身报告写 `~/.disk-clean/readonly-20270102.json`（+ .md）。
- **drives**：C: 186/200 GB，可用 13.9 GB（93%）。
- **R12（有解释）**：`C:\ProgramData\Microsoft\Windows\Containers` 17.2 GB（94,988 文件）——`Layers` 14.6 GB（12-26 创建）、`ContainerStorages` 2.2 GB（4 个 GUID：12-26 ×2、12-28、01-02）、`Snapshots` 375.6 MB；12-30 沙箱前后 1.5 GB 变化与 Windows Sandbox/Containers 存储增长及系统缓存一致，非产品清理造成。其他：Installer 3.0 GB、WinSxS 12.3 GB、`C:\dsk-sbx-20270102` 274 MB、Temp 17.4 MB。
- **mftscan C:**：25.9s，153 GB / 966,338 文件 / 315,988 目录 / 1,285,785 记录（exit 0）。
- **oddities**：`C:\Users --max-ms 3000 --json` → exit 0、timedOut/truncated=true、3.0s / 5,712 文件（12-30：4.1s / 392）。
- **全盘只读 scan**：`scan C: --no-mft --report ~/.disk-clean/readonly-20270102.json` → exit 0，964.5s，179 GB / 981,230 文件；duplicates 50 组 247.6 MB、stale-large 1 项 513 MB、old-files 28 项 4.7 GB、junk-temp 1.1 GB、empty-dirs 100 项、organize-folders 12 项 20.0 GB、created-old 50 项 8.8 GB、manual-cleanup 1 项 58.8 MB、recycle-bin 1 项 516 B、unused-programs 50 项。未执行任何 clean/dedup/organize。
- **残留（未删除，待用户决定）**：笔记本 `C:\Users\SQCYQS\.disk-clean\readonly-20270102.json`、`readonly-20270102.md`（及 `reports/` 新增归档、`cache/` 可能新增）；既有 `C:\dsk-sbx-20270102` 与任务 `dsk-sbx-20270102`。本机 `logs/laptop-20270102/`（gitignored）。
- **文档**：`docs/REAL-ENVIRONMENT-CHECKLIST.md` 新增节（完整数字与结论）。
- **CI 观察**：v0.36 记录提交 `74a2b65` 的 `compat (18.15.0)` 出现 `remediation-d.js` 超时一次（all.js 300s 上限 `spawnSync ETIMEDOUT`；套件已打印 PASS 但子进程未退出；同提交重跑与下一提交 `689a12c` 通过，compat 18.15 耗时约 9.7s）——已登记到 `docs/MAINTENANCE.md`「已知 flaky 登记」（观察，未复现）。

## 12. 综合复盘整改（2027-01-02）：v0.38.0 门面修正（P0 文档一致性）

- **背景**：综合复盘（`docs/COMPREHENSIVE-REVIEW-2027-01-02.md`）P0：README 中英各有两个 v0.12.0 段（旧段仍写「尚未发布 / not released yet」）、质量数字把未发布 v0.35–v0.37 写进已发布段、中文命令表缺 `drives`、竞品表 WizTree quota/SMART 标 ✅ 无仓库内依据。
- **改动**：`README.md`/`README.zh-CN.md` 合并为唯一 v0.12.0 段（已发布快照 59/59、85.47%/87.01%、33 组注入），新增「未发布（工作树）/ Unreleased (working tree)」段列 v0.35.0–v0.37.0（当前 61/61、58 套件 + 3 T1、86.79%/88.23%、42 组注入）；中文命令表补 `drives`；竞品表 WizTree 两行改 `—` 并加注；`CHANGELOG.md` `[0.12.0]` 节「尚未发布、尚未打 tag」改为已发布事实。
- **门禁**：`test/docs-consistency.js` 新增 E2（中英命令表命令集合对齐）、E3（已发布版本段唯一 + README 不再出现尚未发布措辞）、E4（WizTree quota/SMART 不得标 ✅）。
- **注入验证（3 组，均红→恢复绿）**：① 恢复重复 v0.12.0 段 + not released yet；② 删中文 `drives` 行；③ WizTree quota 改回 `✅`。
- **验证**：`npm run check` PASS（149 文件）；`node test/all.js` 61/61；`npm run coverage:check` PASS 86.78% 行 / 88.23% 函数（1237/1402）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。
- **提交**：`docs(readme): merge duplicate v0.12.0 sections and align release facts`（`341ca59`）+ 本记录提交。

## 13. 综合复盘整改（2027-01-02）：v0.39.0 reclaim 分层回灌（P1 口径一致性）

- **背景**：综合复盘 P1「可释放量口径只修到 MCP」：GUI 摘要表头写「可释放 / Reclaimable」但值取建议级 `estBytes`（混入 organize/recycle/manual-cleanup）；`manual-cleanup` risk 仍为 `low`；分层逻辑只写在 MCP 工具内。
- **改动**：`lib/report.js` 新增 `reclaimBuckets(rep)` 单源（复用 `executiveSummary()`/`actionForType()`）；`disk_explain_usage` `reclaimOf` 改调它并保持输出兼容；`manual-cleanup` risk `low`→`unknown`；GUI/CLI/Markdown/HTML 摘要表头与说明统一为「估算大小（非实际可释放）」并加注。
- **测试**：`test/exec-summary.js`（reclaimBuckets 分层）、`test/mcp-dialog-bench.js`（单源静态锁）、`test/app-cache-rules.js`（manual-cleanup risk + Markdown/HTML 表头）、`test/gui-e2e.js`（中英表头与加注）。
- **注入验证（4 组，均红→恢复绿）**：① review 计入 cleanTotal；② GUI 表头改回「可释放」；③ manual-cleanup risk 回 low；④ Markdown 表头改回「可释放」。
- **验证**：`npm run check` PASS（149 文件）；`node test/all.js` 61/61；`npm run coverage:check` PASS 86.89% 行 / 88.33% 函数（1241/1405）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。
- **提交**：`fix(report): single-source reclaim buckets and label estimates honestly`（`177c955`）+ 本记录提交。

## 14. 综合复盘整改（2027-01-02）：v0.40.0 HTTP 写通道预览绑定补齐（P1，R1 补齐）

- **背景**：综合复盘 P1：`/api/dedup` 硬链接执行与 `/api/recycle/restore` 在 `dryRun:false` 时不要求 `planId`（clean/organize/dedup rollback 已有），与 R1 不变量不一致；GUI 直接发 `dryRun:false`；旧测试把该行为锁成契约。
- **改动**：`lib/serve.js` `/api/dedup` hardlink dry-run 签发 `planId`（kind `dedup-hardlink`，登记 roots/minBytes/组路径签名 `groupSigs`），执行必须带 `planId` 并按登记签名匹配当前扫描组（忽略 body.groups）；`/api/recycle/restore` dry-run 校验 key 后签发 `planId`（kind `recycle-restore`，登记 keys），执行必须带 `planId` 并按登记 keys 执行。GUI `view-dedup.js`（批量硬链接）与 `home-report.js`（逐组硬链接、回收站恢复）改为预览 → 确认 → 带 `planId` 执行。
- **测试**：`test/serve-integration.js` 7g/7m/7p（直发/伪造/复用/过期/按登记执行）；`test/remediation-d.js`（HTTP hardlink 与 restore 两段式）；`test/gui-smoke.js` 静态锁；`test/gui-e2e.js`（dedup 硬链接与回收站恢复两段式断言）。
- **CI 修正**：v0.39.0 的 `test/app-cache-rules.js` Markdown 表头断言假设中文宿主，在 CI 英文宿主（`i18n.detect()→en`）变红；改为接受中/英文并本地以 `DSH_LANG=en` 验证通过。
- **注入验证（2 组，均红→恢复绿）**：① 跳过 dedup hardlink planId 绑定；② 跳过 recycle restore planId 绑定。
- **验证**：`npm run check` PASS（149 文件）；`node test/all.js` 61/61；`npm run coverage:check` PASS 86.96% 行 / 88.40% 函数（1242/1405）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS；`DSH_LANG=en node test/app-cache-rules.js` PASS。
- **提交**：`fix(serve): bind dedup hardlink and recycle restore to preview planId`（`1b0f071`）+ 本记录提交。

## 15. 综合复盘整改（2027-01-02）：v0.41.0 边界 bug 修复（P1 开发维度）

- **背景**：综合复盘 P1 开发维度：recyclebin `$I` 大小写不一致可把元数据当文件恢复；dedup 回滚复制失败留半成品；MCP 排队取消仍执行；organize/dedup 先 consume 后账本；`disk_clean` partial 提前返回；`disk_safety_check` 未覆盖 readonly/excludes/roots；CLI 回滚部分失败退出 0；`schedule.remove` 仅凭 `/query` 非 0 删配置；0 字节条目被误拒；锁自校验失败残留；`pathIdentity` 整文件读内存。
- **改动**：`lib/recyclebin.js` `/^\$i/i` 统一；`lib/dedup.js` catch 先删半成品再还原；`lib/mcp/server.js` 队列轮到时跳过 cancelled；`lib/mcp/tools.js` peek→ledger→consume（organize/dedup）、partial 结构化、`disk_safety_check` 用 `safety.checkPath` + 可选 roots/excludes；`bin/disk-clean.js` 回滚部分失败退出 2；`lib/schedule.js` `looksLikeTaskMissing` 区分不存在与权限/查询失败；`lib/clean.js` hasOwnProperty；`lib/statefile.js` 自校验清理自有锁；`lib/safety.js` 流式 sha256。
- **测试**：`recyclebin.js` 6e、`remediation-d.js`、`mcp-protocol.js` A9e/A9f/A11b/A15、`cli-and-config.js`（退出码与 schedule）、`age-clean.js`、`statefile.js` 4c、`safety-gates.js`。
- **注入验证（13 组，均红→恢复绿）**：`$i` 大小写 / 回滚半成品 / 队列取消 / 账本顺序×2 / partial 提前返回 / safety_check 闸门 / CLI 退出码×2 / schedule 权限 / 0 字节 / 锁自校验 / pathIdentity 流式。
- **验证**：`npm run check` PASS（149 文件）；`node test/all.js` 61/61；`npm run coverage:check` PASS 87.30% 行 / 88.55% 函数（1245/1406）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。首次 coverage 运行 gui-e2e 9b 导航超时一次，重跑与全量通过（登记 `docs/MAINTENANCE.md` 观察）。
- **未含**：`apiDedup` dryRun 主进程同步哈希按计划并入 v0.43.0。
- **提交**：`fix(boundary): harden recycle restore, rollback, MCP cancel/ledger, gates and CLI exits`（`5a92607`）+ 本记录提交。
