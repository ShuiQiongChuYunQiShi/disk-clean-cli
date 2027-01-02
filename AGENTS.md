
# AGENTS.md

> 维护元数据：最后校验 2027-01-02 ｜ 维护人：仓库维护者

## 项目概述

- Windows 磁盘清理与分析工具（Node >= 18.15）：CLI + MCP server + WebView2 GUI。
- 入口：`bin/disk-clean.js`（CLI）、`bin/disk-clean-mcp.js`（MCP）、`gui/`（桌面端）、`lib/`（引擎）。
- 引擎实例化：`lib/engine-core.js` 每次 `run()` 通过 `createEngine(argv)` 创建独立实例（状态在闭包里），
  进程内可并发；`lib/serve.js` 的 `withEngineLock` 只保护“引擎调用 + 周边文件读写”的临界区。
- 安全模型：破坏性操作默认 dry-run；CLI 需 `--yes`，MCP 需 `confirm:true` + dry-run 签发的
  `confirmToken`；受保护路径/云同步/扫描根归属只在 `lib/guard.js`。
- 版本状态：**v0.12.0 已发布**（tag `v0.12.0` → `0349d54`，GitHub Release 2027-01-02，合并 v0.12.0–v0.34.0 内部迭代；
  码头审批 `AR-20270102-0001-f851` / job `J-20270102-000212-3383`；`docs/RELEASE-STATUS.json` 为 released）；npm 最新 0.7.1；
  WinGet 清单 0.9.0 待提 PR（分发暂停）。当前状态见 `docs/RELEASE-STATUS.json`，
  未发布内容见 `CHANGELOG.md` 的 `[Unreleased]`。

## 标准命令

```powershell
npm ci
npm run check            # 语法门禁（scripts/check-syntax.js）
node test/all.js         # 全量套件（权威清单）
npm run coverage:check   # 覆盖率门禁
node scripts/dev.js host-check  # 宿主敏感套件双宿主检查（Git Bash + PowerShell）
node scripts/dev.js verify
node scripts/mcp-e2e.js  # MCP 端到端（无参数时自动建隔离测试树）
```

## 平台限制

- 仅 Windows（`os: win32`）；PowerShell 负责 COM 快捷方式、SMART、任务计划。
- `engines.node >= 18.15`；CI 使用 Node 22。

## Agent 权限边界（硬性）

- **发布审批只走码头审批（wharf）**：`wharf release disk-clean --version <v>` 生成待审批 → 码头看板「审批」→「通过并执行」（只能人点，代理不得代点/代签）→ 码头 job 带 `-ApprovalFile` 调 `publish-release.ps1`。本机 `approval.js confirm` / `--session` 已停用；`publish-release.ps1` 必须带 `-ApprovalFile`（无则拒绝）。
- **不得自行执行**：`publish-release.ps1`、`git push --tags`、任何 GitHub Release 或 npm 发布。这些是外发或不可逆动作，必须停下交由人批准（码头审批由人在看板完成）。
- 不得修改 `lib/guard.js` 的安全规则、`scripts/approval.js` 或发布门禁来绕过检查。
- 本地 commit 可以（用户已授权）；push、发布、删除仍需确认。

## 文档地图

- 索引：`docs/README.md`。现行依据：`RELEASE-PLAYBOOK.md`、`CAPABILITY-MATRIX.md`、
  `COVERAGE-BASELINE.md`、`SAFETY.md`、`BRANCH-MATRIX.md`、`MAINTENANCE.md`、`DISTRIBUTION.md`、`CODE-SIGNING.md`、`WHARF-APPROVAL.md`、
  `RELEASE-STATUS.json`（发布状态机读源）、`REMEDIATION-PLAN-2027-01-02.md`（v0.38.0–v0.46.0 整改计划）。
- 快照（当时事实，不代表现状）：`DIRECTION-REVIEW-2026-12-12.md`、`RETROSPECTIVE-2026-12-21.md`、
  `RETROSPECTIVE-2026-12-21-POST-RELEASE.md`、`COMPREHENSIVE-REVIEW-2026-12-22.md`、
  `ROADMAP-REVIEW-2026-12-26.md`、`COMPREHENSIVE-REVIEW-2026-12-27.md`、`COMPREHENSIVE-REVIEW-2026-12-29.md`、
  `COMPREHENSIVE-REVIEW-2026-12-29-2.md`、`COMPREHENSIVE-REVIEW-2026-12-31.md`、`SELF-REVIEW-2027-01-02.md`、
  `COMPREHENSIVE-REVIEW-2027-01-02.md`（最新）。
- 历史归档：`OPTIMIZATION-PLAN.md`、`PROCESS-REVIEW.md`、`PRODUCT-REVIEW.md`、`GUI-PLAN.md`、
  `PLAN-v0.7.md`、`SOP-UPGRADE-PLAN.md`、`COMPETITIVE-ANALYSIS-2026-11-12.md`、
  `CASE-STUDY-2026-12-27.md`。
- 版本记录：`CHANGELOG.md`、`docs/RELEASE_NOTES-v<ver>.md`、`docs/release-guide-v<ver>.md`。

## 工作规则

- **修复按类别收口**：同一失败模式出现两次以上时，修"类"（所有子进程、所有消费者、所有可达分支），不只修当前报错的实例。
- **回归测试必须做注入验证**：把 bug 放回去，测试必须变红；只证明"这次绿了"不算数。
- **发布类改动先在受限环境预演**：至少干净 checkout 下跑测试，并在实际执行环境跑 `publish-release.ps1 <ver> -EnvCheck`。
- **删除/改名文件后做全仓引用检查**：配置类由 `test/repo-refs.js` 覆盖，文档类由 `test/docs-consistency.js` 覆盖。
- **宿主敏感测试本地双宿主验证**：改动涉及 whoami/PATH/子进程解析/临时目录形状的测试或代码时，本地跑 `node scripts/dev.js host-check`（Git Bash + PowerShell 两个宿主；`dev.js verify` 已含）。
- **候选重建只做一次**：发布准备/整改提交全部完成后在最终 HEAD 重建一次；候选哈希放发布后回填（`RELEASE-STATUS.json` 由发布脚本回写），不在发布前反复「重建→记录」。
- **flaky 出现即登记**：偶发/环境相关失败当轮登记到 `docs/MAINTENANCE.md`「已知 flaky 登记」并配确定性注入，不等再复现、不靠重跑掩盖。
- **每个内部迭代后查发布指南新鲜度**：`node scripts/dev.js doctor` 的「发布指南新鲜度」若 warn，在整改记录/计划登记，发布准备阶段重生成 release-guide。
- **提交前**：`npm run check` + `node test/all.js` 全绿。

<!-- WHARF:MEMORY:BEGIN -->
## 长期记忆（归忆）—— 由码头 `wharf memory contract` 写入，请勿删除标记

- **项目 id：`disk-clean`**。调用记忆工具时必须带这个 project；省略会写成全局记忆，之后按项目检索查不到。
- 会话开始 / 切换任务时：调用 `wharf_memory_context`（或 `wharf cap run memory --project disk-clean -- context`）取回项目记忆。
- 需要沉淀时：调用 `wharf_memory_remember`，type 取 `fact|preference|decision|gotcha|procedure`；正文写「结论 + 为什么 + 怎么用」。
- 检索经验：`wharf_memory_search`（默认项目作用域；全局检索需显式说明）。
- **不记**：凭据/token/密码、客户数据、一次性临时状态、能从代码直接读到的事实。
- 工具不可用时先跑 `wharf memory doctor`；不要改写成全局记忆绕过项目作用域。
<!-- WHARF:MEMORY:END -->
