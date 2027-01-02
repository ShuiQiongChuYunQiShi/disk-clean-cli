# 覆盖率基线

> 文档状态：现行 ｜ 最后校验 2026-12-28

> 阈值不只是一个数字：它必须能追溯到具体运行。本文记录全局阈值、每文件底线与关键模块阈值的依据。

## 当前阈值（2026-12-22 版本 L 后重校准；v0.23 增补关键模块/脚本阈值，实测已升至 83%+）

| 门禁 | 阈值 | 位置 |
|---|---|---|
| 全局行覆盖率 | 76% | `scripts/coverage.js` 的 `MIN_LINES_PCT` |
| 每文件底线 | 25% | `MIN_FILE_PCT`（`--min-file` 可覆盖，用于注入验证） |
| 关键模块 | `lib/organize.js` 55 / `lib/clean.js` 80 / `lib/guard.js` 90 / `lib/engine-core.js` 70 / `lib/serve.js` 75 / `lib/statefile.js` 70 / `lib/task-runner.js` 70 / `lib/mftcache.js` 90 / `lib/mftscan.js` 85 / `lib/usn.js` 80 / `lib/mcp/token.js` 90 / `lib/dedup.js` 80 / `lib/recyclebin.js` 55 / `lib/restore.js` 80 / `lib/audit.js` 90 / `lib/age.js` 85 / `lib/programs.js` 85 / `lib/mcp/ledger.js` 85 / `lib/mcp/job-store.js` 85 / `lib/quick-roots.js` 85 / `bin/disk-clean.js` 50 / `scripts/approval.js` 55 / `scripts/fingerprint.js` 40 / `scripts/release-docs.js` 45 / `scripts/mcp-e2e.js` 25 | `KEY_FILES` |

> 原始覆盖率汇总（`coverage-summary.json`，v0.23 起随文档留档以便回溯）：[coverage-baseline-2026-12-28.json](coverage-baseline-2026-12-28.json)。`coverage/` 在 `.gitignore` 中，历史运行不再只靠口头记录。

## 统计器修正（2026-12-21）

旧统计器（2026-12-10 起）有两个缺陷，导致此前的 81% / 83.70% / 84.41% **系统性虚高、不可作为覆盖率证据**：

1. **V8 range 并集错误**：直接把所有 `count>0` 的 range 并集，忽略了嵌套语义。模块包装函数的
   `count=1` 覆盖整份脚本，于是只要文件被 `require` 就几乎全文件算覆盖；未调用函数/分支的
   `count=0` range 从不生效。
2. **偏移单位错误**：按 `Buffer.byteLength(..., 'utf8')` 与固定 `+1` 换行计算行起点；V8 的
   `startOffset/endOffset` 是 UTF-16 字符单位，且仓库是 CRLF，含中文的行号全程错位。

修正：按最内层 V8 range 的 count 判定执行（同跨度取较小 count，保守）；行起点按 UTF-16
字符与真实换行计算。新增 `test/safety-gates.js` G5 对算法做单测（含中文 + CRLF 样例）。

## 分支覆盖率评估（P3-5，2026-12-26）

`coverage/coverage-summary.json` 的 `total.branches` 仍是 0 并带 note「V8 range 无法直接映射到分支」。
本轮评估结论如下（保留为事实依据，避免以后重复踩坑）：

| 方案 | 评估 | 结论 |
|---|---|---|
| 从 V8 `functions[].ranges` 近似"块覆盖" | V8 只给出带 count 的嵌套偏移范围，不标注 if/else/三元/短路分支，也没有分支总数；把嵌套 range 数当"分支覆盖率"会得到一个口径不稳定的数字（小重构就大幅波动），无法作为可靠门禁 | 不采用为门禁指标（避免"看起来严谨的假指标"） |
| 引入 c8 / nyc（Istanbul 分支统计） | 会给唯一需要构建工具的 devDependency 白名单再加依赖；且子进程 `NODE_V8_COVERAGE` 合并仍需自研映射 | 暂不引入，保持依赖克制 |
| 定向分支矩阵 + 注入验证 | 对安全关键模块（guard/mftcache/serve 并发/clean/recyclebin）列"分支 → 触发测试 → 注入点"，逐条核对；已有注入验证文化证明的正是关键分支会被测试打红 | **采用**：由 R1 的 `docs/SAFETY.md` 维护矩阵；D1–D6 每版的注入验证记录作为矩阵的第一批证据 |

> 结论：不把不稳定的近似分支数字塞进门禁；用"关键分支有名字、有测试、可注入"的定向矩阵替代，
> 行覆盖/函数覆盖/每文件与关键模块阈值继续作为自动门禁。

## 校准记录

| 日期 | 运行 | 结果 | 证据 |
|---|---|---|---|
| 2026-12-10 | `node scripts/coverage.js`（旧统计器，连跑 3 次） | 三次均为 83.70%（4944/5907 行，notMeasured=6，28 套件）→ 阈值 81 | **已作废**：基于有缺陷的统计器；原始输出亦未保存 |
| 2026-12-11 | wharf `coverage` 链 / `npm run coverage:check` | PASS 83.70% ≥ 81% | **已作废**（同上） |
| 2026-12-21 | 修正统计器后 `node scripts/coverage.js --check --quiet` | `FAIL coverage: 69.09% < threshold 81% (lines)`；6 个文件低于旧阈值 | 本机 34 套件全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-21 重校准 | 同上，阈值调为 67% / 每文件 25% / 关键模块见上 | `PASS coverage: 69.09% >= threshold 67%`（5309/7684 行） | 见本文件顶部阈值与 `scripts/coverage.js` |
| 2026-12-22 | `test/serve-integration.js` / `test/serve-routes-golden.js` 改为**进程内启动** serve（`server.close()` 正常退出），`NOT_MEASURED_ALLOW` 移除 `lib/serve.js`，新增 `statefile`/`gui-i18n` 套件 | `PASS coverage: 73.84% >= threshold 71% (lines)`（6460/8749 行；40 个受测文件；`lib/serve.js` 82.75%，`lib/statefile.js` 78.96%） | 本机 36 项检查全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 版本 R | mutating 任务隔离、MCP 进度/取消、回收站/还原点/健康/MFT 聚合测试后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 76.70% >= threshold 74% (lines)`（7616/9929 行；40 个受测文件；`lib/restore.js` 85.0%、`lib/health.js` 85.0%、`lib/task-runner.js` 86.9%） | 本机 40 项检查全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 功能版本 | 跨卷重复报告、问题文件、分类小修、CLI 英文输出后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 77.45% >= threshold 75% (lines)`（8122/10487 行；41 套件 / 43 项检查；`lib/i18n.js` 98.56%、`lib/oddities.js` 93.55%、`bin/disk-clean.js` 57.44%） | 本机全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 版本 L | MFT 增量缓存（`lib/usn.js`、`lib/mftcache.js`、`mftscan` 重构、合成 NTFS 镜像套件）后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 78.41% >= threshold 76% (lines)`；每文件 ≥25%，关键模块达标（`lib/mftcache.js` 99.57%、`lib/mftscan.js` 93.22%、`lib/usn.js` 88.78%） | 本机 42 套件 / 44 项检查全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 版本 V3 | 关键模块纳入 `token`/`dedup`/`recyclebin`/`restore`/`audit`/`bin/disk-clean` 后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 78.95% >= threshold 76% (lines); every measured file >= 25% (key modules >= their own threshold)` | 本机全量通过；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 版本 V13 | 新增**函数覆盖率**指标（V8 `functions[].ranges[0].count > 0`，按函数去重；不改变行覆盖阈值）后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 78.80% >= threshold 76% (lines); functions 80.04% (762/952); every measured file >= 25% (key modules >= their own threshold)` | 本机全量通过；`coverage/coverage-summary.json` 的 `total.functions` / `functions` 为原始汇总 |
| 2026-12-26 D3 | 服务与任务生命周期（扫描单飞/报告归属、oddities worker、task-runner 兜底与 TTL、临时文件清理）后 `npm run coverage:check` | `PASS coverage: 80.28% >= threshold 76% (lines); functions 82.02% (794/968); every measured file >= 25% (key modules >= their own threshold)` | 本机 46 套件全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 D4 | MFT 缓存正确性（限长/交叉校验/ATTRIBUTE_LIST 告警）后 `npm run coverage:check` | `PASS coverage: 80.32% >= threshold 76% (lines); functions 82.00% (797/972); every measured file >= 25% (key modules >= their own threshold)` | 本机 46 套件全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 D5 | 性能与资源纪律（全局信号量/工作队列、TopN 堆、目录级 guard、轮转与指纹缓存；新增 `lib/topn.js` `lib/limiter.js`）后 `npm run coverage:check` | `PASS coverage: 80.60% >= threshold 76% (lines); functions 82.34% (825/1002); every measured file >= 25% (key modules >= their own threshold)` | 本机 46 套件全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 D6 | 门禁/契约/文档收口（套件求值清单 + T1 运行期探针、行为化安全断言、CI 单次覆盖率/真实回收站/安装器构建 attest、GUI 真实 dry-run 与运行时 i18n）后 `npm run coverage:check` | `PASS coverage: 80.66% >= threshold 76% (lines); functions 82.44% (826/1002); every measured file >= 25% (key modules >= their own threshold)`（`evaluated: 47` = 44 套件 + 3 项 T1/状态目录自检） | 本机 47/47 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 R2 | 会话路径账本（`lib/mcp/ledger.js`）与工具级进度流后 `npm run coverage:check` | `PASS coverage: 81.16% >= threshold 76% (lines); functions 83.15% (844/1015); every measured file >= 25% (key modules >= their own threshold)` | 本机 47/47 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 R3 | `disk_job` 任务持久化/重启恢复/中断标记/TTL 清理（`lib/mcp/job-store.js`、`TaskRegistry`）后 `npm run coverage:check` | `PASS coverage: 81.35% >= threshold 76% (lines); functions 83.41% (860/1031); every measured file >= 25% (key modules >= their own threshold)` | 本机 47/47 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 R4 | GUI 任务化首页 + 首次引导 + 审计/配置细节（`gui/web/*`，无 Node 行覆盖变化）后 `npm run coverage:check` | `PASS coverage: 81.38% >= threshold 76% (lines); functions 83.41% (860/1031); every measured file >= 25% (key modules >= their own threshold)` | 本机 47/47 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 R5 | 性能基准库（`scripts/bench-scan.js --dataset` + `test/bench-scan.js` 新套件；`bench-scan.js` 纳入覆盖率测量，`test/_suites.js` 45 套件）后 `npm run coverage:check` | `PASS coverage: 81.36% >= threshold 76% (lines); functions 83.14% (868/1044); every measured file >= 25% (key modules >= their own threshold)`（`evaluated: 48` = 45 套件 + 3 项 T1/状态目录自检） | 本机 48/48 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 R6 | 分类规则校准（`lib/rules.js` 补 123 项规则 + `scripts/analyze-report.js` + `test/rules-calibration.js` 新套件，`test/_suites.js` 46 套件）后 `npm run coverage:check` | `PASS coverage: 81.77% >= threshold 76% (lines); functions 83.27% (881/1058); every measured file >= 25% (key modules >= their own threshold)`（`evaluated: 49` = 46 套件 + 3 项 T1/状态目录自检） | 本机 49/49 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-26 R8 | 分发与信任准备（`scripts/sync-winget.js --dry-run` + `test/winget-manifest.js` 2b 组 + 分发/签名文档 + 门禁 P）后 `npm run coverage:check` | `PASS coverage: 81.79% >= threshold 76% (lines); functions 83.27% (881/1058); every measured file >= 25% (key modules >= their own threshold)`（`evaluated: 49` = 46 套件 + 3 项 T1/状态目录自检） | 本机 49/49 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-27 v0.12–v0.15 | 年龄清理 / 应用缓存规则 / 程序使用证据 / MFT fixup 各版（各版 CHANGELOG 记录） | 依次 82.11% / 82.14% / 82.65% / 82.83%（函数 83.53%→84.41%）；`evaluated: 50–52`（47–49 套件 + 3 项自检） | 见各版 CHANGELOG；`coverage/coverage-summary.json` 为当时原始汇总 |
| 2026-12-27 v0.16–v0.17 | 5 条 P1 收口修复（v0.16）后 `npm run coverage:check`；v0.17 把 `age/programs/ledger/job-store` 纳入 `KEY_FILES`（阈值 85） | `PASS coverage: 82.94% >= threshold 76% (lines); functions 84.53% (951/1125); every measured file >= 25% (key modules >= their own threshold)` | 本机 52/52 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-28 v0.18–v0.22 | 呈现与文案、清理计划/续跑/token 时序、规则包/只读清单、MFT 边界/性能、`--quick` 定向扫描（各版 CHANGELOG 记录） | 依次 82.94% / 83.06% / 83.14% / 83.25% / 83.41%（函数 84.46%→85.08%）；`evaluated: 53`（50 套件 + 3 项自检） | 见各版 CHANGELOG；原始汇总留档 `docs/coverage-baseline-2026-12-28.json` |
| 2026-12-28 v0.23 | 治理加固（CI 兼容矩阵 Node 18/20/22、docs-consistency O/P 结构化 + testFiles 递归、gui-smoke 关键锁迁 e2e、发布脚本阈值、证据入 docs）后 `npm run coverage:check` | `PASS coverage: 83.42% >= threshold 76% (lines); functions 85.08% (992/1166); every measured file >= 25% (key modules >= their own threshold)`（`evaluated: 53` = 50 套件 + 3 项） | 本机 53/53 全绿；原始汇总 `docs/coverage-baseline-2026-12-28.json` |
| 2027-01-02 v0.37.0 | R9 剩余大函数拆分（`lib/clean.js` `executeRecycleBin`；`lib/engine-core.js` `--organize` 分支 → 新 `lib/move.js`；纯重构无行为变化；`test/cli-and-config.js` v7-7 静态锁跟随实现位置）后 `npm run coverage:check` | `PASS coverage: 86.79% >= threshold 76% (lines); functions 88.23% (1237/1402); every measured file >= 25% (key modules >= their own threshold)`（`evaluated: 61` = 58 套件 + 3 项 T1） | 本机 61/61 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2027-01-02 v0.36.0 | 流程改进（`scripts/host-check.js` 双宿主检查 + `test/host-check.js` 新套件，套件 58；flaky 登记/发布指南同步/候选重建规则文档化）后 `npm run coverage:check` | `PASS coverage: 86.78% >= threshold 76% (lines); functions 88.21% (1234/1399); every measured file >= 25% (key modules >= their own threshold)`（`evaluated: 61` = 58 套件 + 3 项 T1） | 本机 61/61 全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2027-01-02 v0.35.0 | MCP 固定对话基准（`scripts/mcp-dialog-bench.js` + `test/mcp-dialog-bench.js` 新套件，套件 57）+ `disk_explain_usage` reclaim 分层/口径收口后 `npm run coverage:check` | `PASS coverage: 86.76% >= threshold 76% (lines); functions 88.12% (1224/1389); every measured file >= 25% (key modules >= their own threshold)`（`evaluated: 60` = 57 套件 + 3 项 T1） | 本机 60/60 全绿；`coverage/coverage-summary.json` 为原始汇总 |

> 76% = `floor(78.41) - 2`（沿用"实测最小值向下取整再留 2pp 缓冲"的规则）。旧 81%/67%/71%/74%/75% 不再使用。
> 关键模块阈值为实测值向下取整再留缓冲：serve 82.24→75，statefile 78.96→70，task-runner 86.93→70，mftcache 99.57→90，mftscan 93.22→85，usn 88.78→80；v0.17 新增 age 97.3→85、programs 99.7→85、ledger 97.1→85、job-store 98.8→85；`lib/health.js` 85.0% 已高于每文件 25% 底线（真实 SMART 路径仍需管理员环境，已用可注入执行器覆盖解析/失败/清理分支）。
> 每次运行数值有几个分支的抖动（并发/环境分支）；阈值按最近一次实测校准并留 2pp 缓冲。

## 规则

- 任何阈值变更必须同时在本表追加一行，并附**原始输出**（命令 + 关键行），不能只写结论。
- 全局 76% 对单个未测分支不敏感（2.4pp 余量）；每文件底线与关键模块阈值才是兜住“一个模块整体没测”的那层。
- 注入验证（阈值真的会红）：`npm run coverage:check -- --min-file 99` 必须失败并列出每文件。
- 覆盖率只统计 `lib/`、`bin/`、`scripts/`；`node:internal/*` 与 `node_modules` 不计入分母。

## 未采集文件门禁（2026-12-16）

“未采集”不记 0 分，但也不能从门禁里消失（否则关键模块可能长期绿灯却完全没有数据）：

- `KEY_FILES` 中的模块如果没有采集到数据 → `--check` 失败。
- 其他文件必须在 `scripts/coverage.js` 的 `NOT_MEASURED_ALLOW` 登记原因，否则失败。
- 登记项一旦被实际采集到 → 按“登记过期”失败，避免白名单变成永久借口。

当前登记（4 项）：以子进程运行或人工入口的 `scripts/*`（`bump-version`、`check-syntax`、`dev`、`capture-demo`）。
`scripts/bench-scan.js` 于 R5 由 `test/bench-scan.js`（`--dataset` 合成数据集）以子进程运行进入采集，已按“登记过期”规则从白名单移除（实测行覆盖 82.0%）。
`lib/serve.js` 已于 2026-12-22 通过进程内 HTTP 套件进入采集（82.75%）并从白名单移除——
旧根因是测试用 `proc.kill()` 硬杀长驻 serve 子进程，Windows 下 V8 来不及 flush 覆盖率；
改为 `require('../lib/serve.js').start()` + `server.close()` 后同一进程自然退出即可采集。
`scripts/mcp-e2e.js` 因 `test/e2e-cleanup.js` 以子进程运行失败路径而进入采集，已按"登记过期"
规则从白名单移除（2026-12-21）；`scripts/coverage.js` 因 `test/safety-gates.js` 直接 require
做算法单测进入采集，同样已移除（2026-12-21）。

## 未解决

- 旧统计器下 2026-12-10 三次校准运行的原始输出已不可恢复，且数值作废；已用修正后的 69.09%（12-21）与 73.84%（12-22）重校准。
- GUI 前端 JS（`gui/web/*.js`）仍不在 Node 运行时覆盖率统计范围（V8 只跑 Node 进程）；其正确性由 `test/gui-smoke.js`（资源/API/关键元素/静态锁）、`test/gui-i18n.js`（双语键一致、硬编码中文门禁与运行时抽样）与 `test/gui-e2e.js`（真实 Edge/Chrome headless、真实 serve API、高 DPI/AX/键盘/模态框）守门。
- 真实 SMART 路径仍需管理员环境；`lib/health.js` 的解析/失败/清理分支已用可注入执行器覆盖（关键模块阈值外的文件只需 ≥25% 底线）。
