# disk-clean-cli 综合复盘、健康度审计与未来战略规划（2026-12-27）

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-27
>
> 范围：基线 `master` = `337bfc2`（2026-12-27，package 0.11.0；v0.11.0 已发布，未发布内容
> v0.12.0–v0.15.0 共 9 个本地提交待 push/发版）；最近 30 次提交 = `2b5653a`..`337bfc2`；
> 纵向对比 [COMPREHENSIVE-REVIEW-2026-12-22.md](COMPREHENSIVE-REVIEW-2026-12-22.md) 与
> [ROADMAP-REVIEW-2026-12-26.md](ROADMAP-REVIEW-2026-12-26.md) 两份上一轮基线。
> 方法：主代理逐条核查 git diff、源码、文档与 CHANGELOG，并并行派发 5 个只读子代理独立审计
> （架构与代码 / 测试与门禁 / 产品与 UX / 历史问题闭环 / 外部行业调研）；主代理对关键结论做了
> 源码级交叉复核（明确标注「已核实」的条目）。未改任何业务代码、安全规则、发布门禁与用户文件。
> 标注约定：**[事实]** 本轮直接实测或源码/文档可证 ｜ **[推断]** 基于事实的判断 ｜
> **[建议]** 行动意见。未验证项集中在第十一节，不当作事实使用。
> 红线：本轮未执行 push、tag、发布、审批、npm/WinGet 外发、真实磁盘删除；
> 本文件为新增快照，不覆盖任何历史报告。

---

## 一、执行摘要与核心结论

1. **[事实] 工程底座继续变强，且近两天的产出全部来自真实使用场景**：最近 30 次提交
   （`2b5653a`..`337bfc2`，2026-12-26 13:xx – 12-27 19:19）共 **65 个文件、+4,564/−182 行**；
   完成 R1–R8 八个路线图版本（安全叙事、MCP 会话账本、任务持久化、GUI 任务化、基准库、规则校准、
   反馈闭环、分发准备）+ 2 个 CI 修复 + 真实 C 盘案例与 v0.12–v0.15 四个能力版本。
   工作区干净；`origin/master` 停在 `7c78318`，**v0.12–v0.15 的 9 个提交尚未 push、未定版**。
2. **[事实] 门禁全绿且可复现**（子代理实测，主代理复核）：`npm run check` PASS 132 文件（7.8s）；
   `node test/all.js` **52/52**（49 套件 + 3 项 T1 自检，136s）；`npm run coverage:check`
   **82.83%** 行（11,497/13,880）/ **84.41%** 函数（942/1,116），阈值 76%（146s）。
   对比 2026-12-22：44/44、78.60%、113 文件；对比 2026-12-26：47/47、80.66%。
3. **[事实] 上一轮问题闭环良好**：`COMPREHENSIVE-REVIEW-2026-12-22` §6.1 的 **36 条**
   （P0 1 / P1 15 / P2 14 / P3 6）中 **28 条已解决或基本解决、8 条部分完成/有残留**，
   未发现「已解决」后又复发为原样的条目；`ROADMAP-REVIEW-2026-12-26` 的 **R1–R8 全部有真实
   交付物并通过验收**（R5 竞品对比按约束未做、R6 目标 `<10%` 未用真实报告实测、R8 为准备态）。
4. **[事实] 但本轮在 v0.12–v0.15 的「新代码 + 接线层」发现 5 条 P1 级缺陷**（已逐条源码复核）：
   - **MFT 缓存命中在引擎主路径必失败**：引擎传 `C:\`，`meta.drive` 存 `C:`，`crossCheckHit`
     比较不等 → 无变更时也回退全量重读（约 25s），且 `topDirs` 拼出 `C:\\Users` 双反斜杠；
   - **GUI「可执行摘要」从未显示**：`/api/scan/status` 不返回、`boot.js`/`reloadReport` 丢弃
     `/api/report` 的 `execSummary`（V10 CHANGELOG 声称 GUI 展示，实际无任何路径可达）；
   - **无报告时清空回收站在 MCP/GUI 失败**：`worker-tasks.js` 的 `clean` 任务先要求报告存在，
     与 `clean.validate`/MCP/serve 允许 `recycle-bin` 无报告的契约冲突（仅 CLI 正常）；
   - **垃圾规则无位置锚 + Edge 漏判**：任意 `D:\projects\d3dscache`、`...\backup\appdata\npm-cache`
     等目录都会进入 junk-temp 候选/白名单；标准 `Microsoft\Edge\...\Cache` 反而不命中；
   - **真实大 C 盘「全盘 scan 30+ 分钟跑不完」仍未解决**：v0.15 修了 MFT 正确性、walk 约 −10%，
     但 MFT 结果仍不能用于 clean，全量 walk 仍是清理前置。
5. **[事实] 多处「承诺/文档 vs 实现」漂移**：V10 声称 GUI 展示可执行摘要但未接线；
   `CHANGELOG.md` v0.12 把 `rules.DEFAULTS` 字段写成 `oldMinDays/oldMinBytes`（实际 `OLD_MS/OLD_MIN`）；
   `AGENTS.md` 文档地图漏登记 `CASE-STUDY-2026-12-27.md` 且门禁只守 `docs/README.md`；
   README「最新复盘」链接仍指 12-21；`../ROADMAP.md` 仍写「零依赖」；`docs/demo-report.md` 是
   2026-08-16 的归档；`disk_audit` note 仍说 `freedBytes` 为估算（实际已是实测）；`disk_explain_usage`
   的 stale 列表不含 `old-files`。
6. **[推断] 整体判断：内强外弱，且「工程冲刺 → 呈现/发布滞后」的模式再次出现。**
   内部工程维度约 8 分、外部采用仍约 3 分（GitHub 3★、分发暂停、9 个提交未 push、待发布版本号只在
   CHANGELOG `[Unreleased]`）。与 12-22 比，内部质量稳中有升（测试/门禁/安全叙事/真实案例反哺），
   但 12-26/12-27 的超高强度（一天 8 个版本 + 次日 4 个版本）让验证、呈现、发布继续追赶代码，
   并留下了上面几条可被「纯函数单测/未覆盖分支」漏掉的接线级缺陷。
7. **[建议] 先「收口修复 + 呈现收口」，再定版发布，不收缩为纯 MCP 工具。**
   短期把 5 条 P1 与文档/门禁小修清零（本地、可逆、可注入验证）；随后把新能力在 GUI/MCP/CLI
   真正露出（24h 年龄、unused-programs、ageBuckets、warnings、示例/README），再把 v0.12–v0.15
   合并定版并请用户批准 push/发布；中期做「清理计划（plan）+ 500 项续跑 + MFT 快速可清理报告」
   与规则锚定；长期继续做 Windows 深度 + MCP 安全代理差异化，不做跨平台与基础一键清理。

---

## 二、项目现状与整体评估

### 2.1 初衷、用户与长期目标

- **[事实]** 定位（`../README.md` / `../ROADMAP.md`）：Windows 磁盘扫描、分类、智能建议、安全清理、
  目录整理（含快捷方式修复）的 CLI + MCP server + WebView2 GUI；口号级卖点是
  「快捷方式自动修复 + 可回滚 / 审计日志 / Markdown 报告 / MCP 接入 AI」。
- **[事实]** 目标用户：Windows 管理员/高级用户/开发者/运维，以及通过 MCP 调用工具的 AI 客户端。
- **[推断]** 长期目标（从 2026-12 的迭代看）：成为「Windows 上可信、可解释、可逆的磁盘清理与
  分析工具」——不是与 WizTree 比扫描速度、也不是和微软 PC Manager 比一键清理，而是用
  **安全协议（服务端确认/审计/回收站/回滚）+ Windows 深度（MFT、整理、硬链接、配额、健康、计划任务）
  + AI 可用（MCP）** 三者组合做差异化。

### 2.2 当前阶段与规模（实测）

| 维度 | 2026-12-27 实测 | 2026-12-22 基线 | 变化 |
|---|---|---|---|
| HEAD / 分支 | `337bfc2` / master（工作区干净） | `72af654` | +15 天内的全部迭代 |
| 最近 30 提交区间 | `2b5653a`..`337bfc2`，65 文件 +4,564/−182 | `b1c87c8`..`72af654`，+13,821/−1,783 | 量级下降，主题更聚焦 |
| 引擎与脚本（lib+bin+scripts） | 19,014 行（lib 12,557 + bin 1,288 + scripts 5,169） | 14,915 行 | +27% |
| GUI 前端（gui/web） | 3,300 行 | 2,992 行 | +10% |
| 测试（test/） | 12,491 行 | 9,555 行 | +31% |
| 文档（docs/*.md） | 8,150 行 | 6,105 行 | +33% |
| 语法门禁 | PASS 132 文件 | PASS 113 文件 | +19 文件 |
| 全量测试 | **52/52**（49 套件 + 3 项自检） | 44/44（42 + 2） | +8 项 |
| 覆盖率 | **82.83%** 行 / 84.41% 函数（阈值 76%） | 78.60% 行 | +4.2pp |
| MCP 工具 | 17 个 `disk_*` | 17 个 | 持平 |
| GUI 视图 | 首页 + 10 个高级 Tab | 首页 + 10 Tab | 持平 |
| 运行期依赖 | 2 个纯 JS（jpeg-js、pngjs） | 同 | 持平 |
| 发布状态 | GitHub v0.11.0（`78ecd9b`）；npm 0.7.1；WinGet 0.9.0 pending-pr | v0.9.0；npm 0.7.1 | GitHub 从 0.9→0.11 |
| 未发布积压 | `[Unreleased]` 含 R1–R8 + CI 修复 + v0.12–v0.15（9 个未 push 提交） | 26 提交积压 | 积压再次增加 |

### 2.3 已经实现 / 已经验证 / 真正产生价值

| 层级 | 内容 | 判断依据 |
|---|---|---|
| 已实现 | 27+ 能力 × CLI/MCP/GUI 三面（[CAPABILITY-MATRIX.md](CAPABILITY-MATRIX.md)）；17 个 MCP 工具；年龄清理/新缓存规则/程序使用证据/MFT fixup | 矩阵双向门禁；本轮代码与测试证据 |
| 已经验证 | 安全闸门、两阶段 token、会话路径账本、任务持久化与重启恢复、状态锁并发、GUI 真实浏览器 E2E、MFT 全量/增量等价、注入验证记录（44 处） | 本轮三道门禁实测；子代理抽查断言真实存在；CHANGELOG 注入记录 |
| 实际可用 | CLI 全链路；MCP 17 工具；GUI 主要路径（扫描→报告→清理→整理→去重→历史→审计→配置）；真实 C 盘清理成功案例 | 2026-12-27 真实 C 盘 97.1%→82.1%（+75 GB）；GUI E2E 通过 |
| 真正产生价值（**已发布资产**） | **v0.11.0 安装器/引擎**（不含 R1–R8 与 v0.12–v0.15）；GitHub Release 已有 0.11.0 资产 | `RELEASE-STATUS.json`、tag 列表 |
| 真正产生价值（**尚未到达用户**） | R1–R8 工程/协议/GUI 改进 + v0.12 年龄清理 + v0.13 规则包 + v0.14 程序证据 + v0.15 MFT 修复（9 个未 push 提交） | `git log origin/master..HEAD`；`CHANGELOG.md` `[Unreleased]` |
| 已实现但**未充分露出** | `executiveSummary`（GUI 从未显示）、`ageBuckets`（GUI 仍画旧年桶）、`unused-programs`（无 GUI/i18n）、MFT/配额 warnings（GUI 丢弃）、`disk_explain_usage` stale 不含 `old-files` | 本轮产品审计（已核实 execSummary 链路） |

### 2.4 目标漂移 / 范围膨胀 / 资源错配

- **[事实] 无目标漂移**：最近 30 个提交可逐一映射到两条线——R1–R8 来自 `ROADMAP-REVIEW-2026-12-26`
  的 M/L 待办；v0.12–v0.15 来自 `CASE-STUDY-2026-12-27` 暴露的 4 个缺口。
- **[推断] 「节奏性范围膨胀」复发（12-22 已有同类诊断）**：12-26 一天内完成 R1–R8（21 个提交，
  13:00–18:55），12-27 数小时内完成真实清理复盘 + v0.12–v0.15（9 个提交，16:23–19:19）。
  结果是验证与呈现只能追着代码跑：本轮 5 条 P1 均出现在「新代码的接线/边界」而非算法核心，
  正是快节奏的典型代价。
- **[事实] 资源高度偏向内部工程**：最近 30 提交中 14 个是 `docs(changelog)` 配对提交、
  5 个实质文档、8 个 feat、3 个 fix；没有 README 新版本说明、示例刷新、截图更新、发布动作。
- **[推断] 分发暂停是用户决策（AGENTS.md），但「本地能做的呈现/文档/定版准备」不应因此停滞**；
  `v0.12–v0.15` 至今只是 CHANGELOG 里的未发布标题。

### 2.5 当前最大的瓶颈与不确定性

| 类型 | 内容 | 证据 |
|---|---|---|
| 瓶颈 1 | **新代码的接线与边界验证**：执行路径未做端到端断言（GUI execSummary、worker recycle-bin、MFT drive 格式、规则位置锚） | 本轮 5 条 P1（4.1–4.5 节）|
| 瓶颈 2 | **全盘扫描性能**：真实 520 万文件 C 盘 `scan` 30+ 分钟；MFT 只加速首屏、不参与 clean | `CASE-STUDY-2026-12-27.md` §三.1、`CHANGELOG.md` v0.15 口径说明 |
| 瓶颈 3 | **发布节奏与采用**：9 提交未 push、v0.12–0.15 未定版；npm 0.7.1、WinGet 0.9.0、GitHub 3★ | `RELEASE-STATUS.json`、外部调研 star 快照 |
| 不确定性 1 | CI 新增的安装器构建/attest + `DSK_TEST_REAL_DELETE=1` 真实 runner 未实跑；Node 18.15 最低版本从未实测 | `../.github/workflows/build.yml`；`test/ci-workflow.js` |
| 不确定性 2 | GUI 高 DPI/读屏 #9 仍需真人验收；WebView2 壳/安装器无自动化 | `REAL-ENVIRONMENT-CHECKLIST.md` |
| 不确定性 3 | 用户暂停分发的持续时间与恢复条件（外部决策） | `AGENTS.md` 发布边界 |

### 2.6 健康度评分（主观口径同 12-22：10=成熟商业产品，7=优秀个人项目，5=合格，3=原型）

| 维度 | 12-22 | 12-27 | 依据（本轮） | 置信度 |
|---|---|---|---|---|
| 安全设计 | 8.5 | **8.5** | 账本/审计/回滚/confirmToken 强化；但新规则无位置锚（F5）与无报告回收站契约裂缝（F2）扣分 | 高 |
| 测试与验证 | 8.0 | **8.3** | 52/52、82.83%、注入验证 44 处、行为化安全断言；但接线/端到端断言仍有盲区（execSummary、worker、drive 形态），`ci-workflow` 可被 `continue-on-error` 绕过，Node 18 未测 | 高 |
| 代码质量 | 7.5 | **7.3** | 单源化与防御性细节好；F1/F3/F6/F7 等接线/度量/边界问题，`staleFiles` 无界收集，巨型文件 | 中高 |
| 架构 | 7.0 | **6.8** | 三面薄壳原则正确；但 `engine-core` 1526 / `tools` 1337 / `serve` 1030 行，clean 流程在四处重复编排（F2 根因），`olderThan` 展开重复执行 | 中高 |
| 发布可信度 | 5.5 | **7.0** | 拒重发、tag==HEAD、安装器绑定/attest、审批门禁更完整；但 9 提交未 push、v0.12–v0.15 未定版、真实 runner 未验证 | 高 |
| 产品 / UX | 6.0 | **6.5** | 首页任务卡/引导/确认列路径/历史只读/跨卷分开；但 GUI execSummary 消失、新信号不露出、年龄选项缺 24h、500 项无续跑、全盘 scan 痛点未解 | 中高 |
| 文档一致性 | 5.5 | **7.0** | SAFETY/BRANCH-MATRIX/BENCHMARKS/CAPABILITY 等门禁化；仍有个别字段名/登记/链接/示例陈旧 | 高 |
| 分发与采用 | 3.0 | **3.0** | GitHub 3★、分发暂停、WinGet PR/npm 未动、9 提交未 push | 高 |
| 可持续性 | 7.0 | **6.8** | 单人 + AI 效率极高、学习沉淀（R1/R6/R7）；但冲刺节奏导致质量维护压力与返工 | 中 |

**[推断]** 内部工程维度平均约 7.7，外部仍约 3.0——「内强外弱」没有改善，且「内强」里出现了
需要立刻收口的接线级回归。

---

## 三、最近 30 次提交复盘

### 3.1 区间与总览

- **[事实]** 区间：`2b5653a`（2026-12-26 13:0x）.. `337bfc2`（2026-12-27 19:19），30 条。
  合计 65 文件、+4,564/−182 行（`git diff --shortstat 2b5653a^..HEAD`）。
- 结构：8 个 `feat`、3 个 `fix`、5 个实质 `docs`（roadmap / safety / feedback / distribution / case-study）、
  14 个 `docs(changelog)` 配对提交。所有 feat/fix 提交都带短 hash 写进 `CHANGELOG.md` `[Unreleased]`。
- 时间密度：12-26 13:0x–16:08 完成 R1–R8（16 个提交）；18:23–18:55 两个 CI 修复（2 个提交）；
  12-27 16:23–19:19 完成案例 + v0.12–v0.15（9 个提交）。

### 3.2 逐条复盘（按提交顺序，越新越下）

| # | 提交 | 主题 | 实际变化与价值 | 评价 / 问题 |
|---|---|---|---|---|
| 1 | `2b5653a` | docs(roadmap) | 新增 `ROADMAP-REVIEW-2026-12-26.md`（+109 行）：M1–M6 / L1–L5 盘点 + R1–R8 计划 | 计划落到文档并被执行，是后续 8 版的验收基线 |
| 2 | `3f559d0` | R1 安全叙事 | `SAFETY.md`（威胁模型/8 条不变量/不担保项）+ `BRANCH-MATRIX.md` + 门禁 N | 高价值信任资产；抽查矩阵引用的测试断言真实存在 |
| 3 | `ff7883a` | changelog R1 | 记录 R1 | 配对提交 |
| 4 | `6ca29ca` | R2 MCP 协议 | 新增 `lib/mcp/ledger.js`（会话路径账本）；工具级 progress；clean/organize/dedup 路径来源校验；`test/mcp-protocol.js` +64 | 差异化安全能力；细节点：confirm 时 `token.consume` 先于 ledger 校验（F9） |
| 5 | `10e84ef` | changelog R2 | 记录 R2 | 配对 |
| 6 | `5463ed7` | R3 任务持久化 | 新增 `lib/mcp/job-store.js`（99 行）；`TaskRegistry` 落盘/重启恢复/TTL 清理/中断标记；`test/task-runner.js` +81 | 让 `disk_job` 跨重启可查；边界处理稳妥（损坏条目跳过、不伪造结果） |
| 7 | `a8d87e3` | changelog R3 | 记录 R3 | 配对 |
| 8 | `2263ae4` | R4 GUI 任务化 | 首页三张任务卡 + onboarding（localStorage）+ 审计刷新/配置细节；`gui-e2e.js` +27 | 发现性提升；但 V10 遗留的 execSummary 未接线在此背景下更显眼 |
| 9 | `2786d9c` | changelog R4 | 记录 R4 | 配对 |
| 10 | `62c1748` | R5 基准库 | `bench-scan.js` `--dataset`（确定性合成树）/`--out`/`--with-*`；`BENCHMARKS.md`；`test/bench-scan.js` | 方法建立，可复现；竞品对比按约束未做，单机数字有限 |
| 11 | `91c7b43` | changelog R5 | 记录 R5 | 配对 |
| 12 | `c8f09f6` | R6 规则校准 | `scripts/analyze-report.js`（349 行：`其他`占比/未分类 Top/`--check`）；`lib/rules.js` +123 个语义明确扩展名；`test/rules-calibration.js` | 数据驱动校准可复用；但「其他 <10%」未用真实报告实测，规则广度 ≠ 案例大头（30 GB 在 AppData 缓存而非未分类扩展名） |
| 13 | `de8b327` | changelog R6 | 记录 R6 | 配对 |
| 14 | `876397b` | R7 反馈闭环 | issue 模板（bug/feature/question + config.yml）+ `MAINTENANCE.md` + README 支持段 + 门禁 O | 轻量、完整；无外发风险 |
| 15 | `056d8bf` | changelog R7 | 记录 R7 | 配对 |
| 16 | `f73f26d` | R8 分发准备 | `DISTRIBUTION.md` / `CODE-SIGNING.md` / `PR-CHECKLIST.md`；`sync-winget.js --dry-run` 不写盘 + 校验；门禁 P | 不越权（不提交 PR/不发布）；分发恢复前清单可用 |
| 17 | `70da06b` | changelog R8 | 记录 R8 | 配对 |
| 18 | `08135ea` | fix(ci) | `scripts/coverage.js` 失败时 `failureTail` 抽取 FAIL 块（≤120 行）；`test/safety-gates.js` G5b +21 | 修复真实 CI 失败「黑屏」；由一次 CI 失败驱动 |
| 19 | `e587d15` | changelog CI | 记录 CI 修复 | 配对 |
| 20 | `59bdb9a` | fix(ci) | `test/repo-refs.js` `BUILD_OUTPUT` 正则改 `(?:\/|$)` + 自检 4+4 条 | 修复「本地绿 / 干净 checkout 红」；暴露本地门禁未模拟干净 checkout |
| 21 | `7c78318` | changelog CI | 记录 CI 修复 | 配对；`origin/master` 停在此 |
| 22 | `95fe224` | 案例固化 | 新增 `CASE-STUDY-2026-12-27.md`（+82 行）：97.1%→82.1%、+75 GB、4 个产品缺口 → v0.12–v0.15 | 真实素材反哺产品，是本轮最有价值的文档；小节里对缺口 1 的证据口径标注清楚 |
| 23 | `70fd88c` | **v0.12 年龄清理** | `lib/age.js`；`old-files` 建议 + `ageBuckets`；`junkRootFor` 根目录候选；`--older-than` 子树年龄展开（全旧才收）；MCP `olderThanMs` token + `ledger.registerPaths`；CLI/GUI 接入；`test/age-clean.js` +232 | **最高价值能力**（直接回应「日期变化」需求，语义保守）；遗留：GUI 无 24h、目录型清理 `freedBytes` 0、v0.13 才补 `underWhitelisted`（相邻漏改） |
| 24 | `ab19a07` | changelog v0.12 | 记录 v0.12（含 7 项注入验证） | 配对；其中 `rules.DEFAULTS` 字段名有误（见 §6.1） |
| 25 | `221823a` | **v0.13 应用缓存规则** | 5 条 `JUNK_RULES`（Chrome 本地模型 / D3DSCache / NVIDIA DXCache / uv / npm）+ `JUNK_TEMP_LABELS` 单源；`clean.js` `underWhitelisted` 放行；`test/app-cache-rules.js` +167 | 把案例 ~30 GB 规则化（AppData 部分；ProgramData 因 guard 不纳入）；**新发现**：规则仅段名匹配无位置锚 + Edge 漏判（F5） |
| 26 | `f8e76da` | changelog v0.13 | 记录 v0.13 | 配对 |
| 27 | `09f02ad` | **v0.14 程序使用证据** | `lib/programs.js`（377 行）：注册表卸载项 + Prefetch + UserAssist 回退；`unused-programs` 只读建议（cap 50、60s 缓存、无数据≠未使用）；`test/programs-usage.js` +194 | 差异化只读分析、语义诚实；**未露出**：GUI 无详情/i18n，Markdown 把 `userassist` 标「无记录」 |
| 28 | `03b9009` | changelog v0.14 | 记录 v0.14 | 配对 |
| 29 | `3ccbf49` | **v0.15 MFT fixup + walk** | `applyFixup`（USN 还原）、64 位 VCN、ATTRIBUTE_LIST 扩展 extent 合并、读取记录号/短读校验、`FORMAT_VERSION=2`、walk 去每目录 `realpath`（WinSxS −10%）、`test/mft-cache.js` §11 +174、BENCHMARKS §2.3 | **重大正确性修复**（根因定位准确：record 0 runlist 长度字节被 USN 覆盖）；**新发现**：drive 格式不一致使缓存命中在引擎主路径必败（F1）、`zeroReads`/ATTRIBUTE_LIST 上限/512 簇等边界（F6） |
| 30 | `337bfc2` | changelog v0.15 | 记录 v0.15（含只读 C: 实测 25.3s / 2,467,218 文件 / 292 GB） | 配对；口径差（292 GB vs 卷已用 410 GB）如实说明，不夸大 |

### 3.3 主题聚合与投入产出

| 主题 | 提交数 | 规模 | 价值判断 |
|---|---|---|---|
| 安全叙事/协议/任务/反馈/分发（R1–R3、R7、R8） | 5 实质 | SAFETY/BRANCH-MATRIX/ledger/job-store/模板文档 | **高**：R1/R2/R3 提供外部可验证的信任与协议差异；R7/R8 轻量但完整 |
| GUI 任务化与数据展示（R4 + v0.12 GUI 接线） | 2 | 首页卡/引导/审计/配置；年龄下拉与卡片 | **中高**：发现性改善；但摘要链路断（P1） |
| 数据/性能/规则校准（R5、R6、v0.13） | 3 | bench-scan/analyze-report/123 扩展名/5 条缓存规则 | **中**：工具与方法留住了；但真实报告未实测、规则锚定有缺口 |
| 按年龄清理（v0.12） | 1 | 669 行新增、23 文件、232 行新测试 | **最高**：核心产品能力，保守语义 + 全链路 token/ledger |
| 程序使用证据（v0.14） | 1 | 377 行模块 + 194 行测试 | **高**：只读、诚实；但界面未露出 |
| MFT 正确性 + walk 性能（v0.15） | 1 | mftscan 287 行改动 + 174 行测试 | **高**：修正真实 C 盘严重口径错误；缓存/边界有回归 |
| CI 修复（2 个） | 2 | failureTail + repo-refs 豁免 | **中**：修的是门禁可用性本身，源于本地环境与 CI 差异 |

### 3.4 高频修改区域、返工与回归（事实）

- 热点文件（30 提交区间）：`lib/programs.js`（+377）、`scripts/analyze-report.js`（+349）、
  `lib/mftscan.js`（+231/−56）、`test/rules-calibration.js`（+266）、`lib/clean.js`（+148/−10）、
  `lib/mcp/tools.js`（+123/−17）、`lib/mcp/ledger.js`（+132）、`CHANGELOG.md`（+144）。
- **返工/回归证据**：
  1. v0.12 的 `--older-than` 展开白名单只认精确白名单或 temp 段 → v0.13 用 `underWhitelisted` 修补
     （相邻漏改：非 temp 段缓存根在 v0.12 会被误拒）；
  2. v0.15 修 MFT 正确性后，缓存命中因 drive 形态（`C:\` vs `C:`）再次失效（**本轮发现**）；
  3. v0.10 V10 声称 GUI 暴露 `execSummary`，但 `boot.js`/`reloadReport`/`scan/status` 从未把它传给
     渲染函数（**本轮发现**，跨两个版本未暴露）；
  4. 两个 CI 修复（`08135ea`、`59bdb9a`）都发生在 R1–R8 完成之后，说明本地门禁无法完全模拟
     GitHub 干净 checkout 与失败输出；
  5. 本轮 5 条 P1 中有 4 条在**已有绿色测试**的代码里（单测覆盖了纯函数/正例，但没覆盖接线）；
  6. 上一轮已点名的「范围膨胀」模式再次出现（见 §6.3）。

### 3.5 30 次提交让项目距离目标近了多少

- **[事实] 能力层**：从「案例暴露 4 个缺口」到「4 个缺口都有对应版本」（年龄/规则/程序证据/MFT），
  并补齐了上一轮路线图 R1–R8 的几乎全部可本地完成项。
- **[事实] 可信度层**：SAFETY + BRANCH-MATRIX + 账本 + 任务持久化 + 分析脚本 + 反馈模板，使
  「安全」「可审计」「可维护」从口头承诺变成仓库内可验证资产。
- **[推断] 距离最终目标（被真实用户使用的可信工具）**：工程与安全距离显著缩短；**用户可见距离
  几乎没变**——没有 push、没有发布、README/示例/截图未更新、GUI 关键摘要未显示。也就是说
  **约 70% 的近期产出仍停在本地未交付**（9 提交未 push + v0.12–v0.15 未发版）。

**做对了什么**：真实案例反哺（CASE-STUDY→v0.12–v0.15 是教科书式闭环）；「无数据 ≠ 未使用」
「mtime+birthtime 双旧」「整棵子树旧才收」等保守语义；把安全叙事与分支矩阵写进受门禁保护的文档；
把注入验证变成 CHANGELOG 固定项。

**做错了什么**：交付速度超过验证/呈现速度；新规则只测了正例和「Downloads 反例」而没测「项目目录
同名段」；V10 GUI 摘要只测纯函数、没测浏览器/接口到 DOM 的链路；修 MFT 缓存时改了 `driveKey` 但没
统一 `drive` 传参，也没有 `scan('D:\\')` 形态测试；更新文档时留了字段名/登记/链接的小漂移。

**遗漏了什么**：真实 C 盘「全盘 scan 30+ 分钟」没有真正解决（只修正确性）；未发布版本定版；
Node 18.15 的 CI 验证；`ci-workflow.js` 对 `continue-on-error`/`if: false` 的防绕过；
`coverage KEY_FILES` 对新安全模块的登记；`unused-programs`/`ageBuckets` 的 GUI/MCP 露出。

---

## 四、全方位专项审计

> 本节综合主代理复核 + 五个只读子代理（架构代码 / 测试门禁 / 产品 UX / 历史闭环 / 外部调研）。
> 「已核实」表示主代理回读源码/代码行确认；「静态发现」表示子代理源码审计结论（未做注入复验）。

### 4.1 架构与技术设计

- **[事实] 好的部分**：三面薄壳（业务只在 `lib/`）；安全规则单源（`lib/guard.js`）；能力矩阵双向
  门禁（`test/capability-matrix.js` 读取 `tools()` 与 `serve.ROUTES`）；状态目录隔离（`_isolate.js`
  + `_probe.js` + `_home-guard.js` 三层）；引擎实例化（`createEngine(argv)` 闭包）与全局 IO 信号量；
  MFT 快照带版本/校验和/失效矩阵；依赖克制（运行期仅 `jpeg-js`/`pngjs`）。
- **[事实] 结构性问题**：
  - **编排层重复**：clean 的「是否要报告 / 路径提取 / validate / 执行」在 CLI（`bin/disk-clean.js`）、
    MCP（`lib/mcp/tools.js`）、serve（`lib/serve.js`）、worker（`lib/worker-tasks.js`）各自编排一遍；
    F2（无报告回收站在 worker 层失败）就是重复编排导致前置条件漂移的直接例子。
  - **单体模块偏大**：`lib/engine-core.js` 1526 行（walk/建议/Markdown/COM/整理/多模式）、
    `lib/mcp/tools.js` 1337 行（schema + 实现）、`lib/serve.js` 1030 行；
    `docs-consistency.js` 938 行、17 组门禁。
  - **执行时序**：`olderThan` 展开在 CLI 重复 2 次（validate + execute→validate）、MCP 最多 4 次
    （dry-run validate + worker validate + confirm validate + worker validate），且同步遍历无取消。
- **[事实·静态发现] MFT 路径未共享 drive 规范化（P1，已核实）**：
  `lib/drives.js:normalizeRoot` 把裸盘符补成 `C:\`；`lib/engine-core.js:1114` 把 `roots[0]`（`C:\`）
  传给 `mft.scan`；`lib/mftscan.js:615` 的 `deriveResult` 原样返回 `drive: 'C:\'`，而
  `makeMeta` 存 `drive: driveKey`（`'C:'`，见 `lib/mftscan.js:665`）；`lib/mftcache.js:210` 的
  `crossCheckHit` 按字符串比较 → 必然「结果盘符与 meta 不一致」→ 回退全量。同时 `topDirs` 用
  `drive + '\\' + d`（`lib/mftscan.js:599` 附近）在 `C:\` 时拼出 `C:\\Users`。测试
  `test/mft-cache.js:168` 只用 `'D:'`，未覆盖 `'D:\\'`。CLI 若传 `C:` 则正常，说明是
  「引擎主路径」专属缺陷。
- **[事实·静态发现] 协议时序（P2，已核实）**：`lib/mcp/tools.js:552-583` 先 `token.consume` 再查
  ledger；ledger 拒绝时一次性 token 已消耗；`olderThan` 的 cutoff 每次 `Date.now()` 重算，确认时
  需重新展开且必须与 dry-run 结果逐路径一致，边界文件（刚跨过阈值/新增）会导致「重放」失败。
- **[推断]** 架构上不缺设计，缺的是「共享 plan 对象」：若 validate 的展开结果（含 cutoff）作为
  计划对象传给执行层并绑定 token，F2/F3/F9/F4 会同时缓解。

### 4.2 代码与工程质量

- **[事实] 优点**：防御性细节全面（`guard` 归一化 + `canonKey`、`statefile` 原子写 + 锁代际、
  USN 64 位用字符串、压缩炸弹限长、`-EncodedCommand`/JSON 文件传参、Host/Bearer/路径穿越校验）；
  注释保留事故编号与设计理由；异常降级诚实（`no-evidence`、`runlistTruncated`、`saved:false`）。
- **[事实·已核实] 清理度量不一致（P2）**：`lib/clean.js:374-376` 的 `sizeBefore` 只对 `st.isFile()`
  记大小；v0.12 起 `junk-temp` 候选是**根目录**（目录），所以目录型清理 `freedBytes` 恒为 0
  （GUI 预计 vs 实际失真、审计记 0）。`estBytes` 与可清理集也不完全一致：`junk-temp` 每 label
  采样 60 个根/总 300 路径（`engine-core.js:352-362,611-616`），`stale-large` items 仅前 50 但
  `estBytes` 为全部超龄大文件之和；`JUNK_TEMP_LABELS` 含受 guard 保护的 Windows 标签，边缘情况下
  会抬高估算。
- **[事实·已核实] 新规则无位置锚 + Edge 漏判（P1/P2）**：`lib/rules.js:145-161` 的 `match` 只检查
  段数组是否含关键词（`segs.indexOf('d3dscache')` 等），不检查位置。因此 `D:\projects\d3dscache`
  命中「DirectX 着色器缓存」，`...\backup\appdata\npm-cache` 命中「npm 缓存」，经由
  `junkRootFor`（`lib/rules.js:172`）→ `junkPaths`（`engine-core.js:352-362`）→ `junk-temp`
  建议 `paths` → `clean.validate` 白名单（`lib/clean.js:214-216,260-268`）可被一键清理（移入回收站，
  可恢复）。同时标准 Edge 缓存路径段为 `microsoft` + `edge`，规则只认 `msedge`/`microsoft edge`，
  导致 `Microsoft\Edge\User Data\Default\Cache` 不命中。
- **[事实·已核实] 无报告清空回收站契约裂缝（P1）**：`lib/worker-tasks.js:157-161` 在 clean 任务
  开头 `if (!rep) return { ok:false, error:'未找到扫描报告（请先运行 scan）' }`，位于类型判断之前；
  而 `lib/clean.js:166-178`、`lib/mcp/tools.js:538-545`、`lib/serve.js:445-446` 都明确允许
  `recycle-bin` 无报告。MCP 与 GUI 的「无报告清空回收站」因此必失败，只有 CLI 直连 `clean.execute`
  正常。`test/mcp-protocol.js` 的相关用例在有报告时运行，掩盖了该分支。
- **[事实·静态发现] MFT 边界问题（P2，未实测/需补测）**：`readAllRecords` 统计了 `zeroReads` 但只
  回传 `shortReads/readErrors`；ATTRIBUTE_LIST 条目 256 上限 / 合并 64 个 extras 超限直接停而不置
  `truncated`；`clusterSize < 1024` 时 `recsPerCluster` 为 0 会错位；`parseRunsInfo` 对 `len` 过小
  的属性读 `readBigUInt64LE(off+48)` 可能抛 `RangeError`（无 try/catch）；`applyFixup` 越界 USA
  返回 true。建议全部改为显式边界检查 + 告警并补注入。
- **[事实·静态发现] 性能热点（P2）**：`lib/engine-core.js:394` 的 `staleFiles.push` 对全部
  `mtime > STALE_MS && sz>0` 文件无条件收集（直到 `buildSuggestions` 才按 `STALE_LARGE_MIN` 过滤），
  旧盘上可能是百万级对象数组；`lib/mftscan.js:519-598` 的 `nameCache` 为每个文件保存完整路径并
  逐文件上溯集合；MCP `disk_scan` 在 server 进程同步执行 MFT/USN + `suggestUnusedPrograms`
  两次同步 PowerShell（`lib/mcp/tools.js:156-199`、`lib/engine-core.js:1108-1115,1391`、
  `lib/programs.js:75-86`）。
- **[事实·静态发现] 其他**：`lib/clean.js` 年龄分支的 `escapedWhitelist` 未写入审计；UNC 根
  `rootPathOf`（`engine-core.js:84-94`）会丢 `\\server\share` 前缀；`lib/rules.js:2` 仍提到已不存在的
  `scripts/sync-rules.ps1`；`lib/quota.js:65` 有未消费的 `allDirs`；`lib/clean.js:15` 的 `BS` 未使用；
  中英文案在 `lib/i18n.js`/`gui/web/core.js`/`engine-core.js` 三处维护。
- **[事实·已核实] 其他小缺陷**：`lib/engine-core.js:916` 的 Markdown 程序表把 `evidence !== 'prefetch'`
  一律渲染为「无记录」，UserAssist 命中时会同时显示上次运行日期（自相矛盾），且 `prefetch-unavailable`
  与 `no-evidence` 不分；`lib/engine-core.js:688` 的 `uninstall-orphans` 永远无条件 push（estBytes null、
  无 items、无任何检测逻辑），却在每次扫描的可执行摘要里占一行。

### 4.3 产品与功能

- **[事实·已核实] P1：GUI 可执行摘要从未显示**。链路证据：`/api/report` 返回
  `execSummary: reportLib.executiveSummary(rep)`（`lib/serve.js:412-413`），但 `gui/web/boot.js:15`
  调用 `renderReport(j.report, j.provenance)` 丢弃该字段；`gui/web/home-scan.js:354-359` 的
  `reloadReport` 同理；扫描完成时 `home-scan.js:236` 传 `{ execSummary: j.execSummary }`，但
  `/api/scan/status` 的返回（`lib/serve.js:371-384`）根本没有 `execSummary` 字段；历史报告响应
  （`apiReports?file=`）也不带。`home-scan.js:321-338` 只在 `opts.execSummary` 非空时渲染。
  因此 **GUI 三条路径（启动加载 / 扫描完成 / 历史查看）均不会显示 `#execSummaryCard`**；
  `CHANGELOG.md` V10 声称「GUI 概览都只展示它」，README 也写 CLI/Markdown/HTML/GUI 均渲染。
  GUI 摘要表也没有「风险」列（V10 说每类含风险）。`test/exec-summary.js` 只测纯函数，无 GUI 断言。
- **[事实·已核实] 真实大 C 盘「全盘 scan 跑不完」未解决**：见 `CASE-STUDY-2026-12-27.md` §三.1；
  v0.15 的只读实测让 `mftscan C:` 变正确且 25.3s，但 MFT 结果只用于概览，clean 仍依赖全量 walk
  （`lib/mcp/tools.js`、`README.md` 的说明）。这是案例中 4 个缺口里唯一没有产品级闭环的。
- **[事实] 按年龄清理生态不完整**：单次上限 500 项（`MAX_CLEAN_PATHS`）无续跑/游标——案例中
  Temp 有 301,908 个顶层目录；GUI 年龄下拉只有 全部/7d/30d/1y（`gui/web/home-report.js:36-45`），
  没有案例实际使用的 24h；只有 junk-temp 有年龄筛选，`stale-large`/`old-files` 没有。
- **[事实] 新信号露出不全**：`unused-programs` 无 GUI 详情/i18n（`gui/web` 无引用）；`ageBuckets`
  只进 JSON/Markdown，GUI 仍画旧 `timeBuckets` 年份；MFT `warnings`/`runlistTruncated` 与配额
  warnings 在 GUI 的 MFT/配额页不渲染（`lib/serve.js:548-550,766-768`、`gui/web/view-mft.js`、
  `view-quota.js`）；MCP `disk_explain_usage` 的 stale 只含 `stale-large`/`created-old`
  （`lib/mcp/tools.js:390-400`，**已核实**），不含 `old-files`；`disk_report` 枚举/默认未提
  `ageBuckets`。
- **[事实] 产品级缺失**（高价值候选，供 §八）：
  1. 卷级「清理前后收据」（目标卷可用空间前后值 + 实测释放 + 可选复扫）——案例每次靠手工 `drives`；
  2. 快速可清理扫描 / 断点续扫——直击大 C 盘；
  3. 统一「清理篮子/计划」：跨建议勾选、去重重叠（`stale-large` 与 `old-files` 会重叠）、单次预览；
  4. 规则外/受保护大项的只读人工清单（ProgramData 的 LGHUB/NVIDIA 更新包约 11 GB 不可见）；
  5. 报告差异/趋势对比（历史归档已具备）。
- **[事实] 文档/示例滞后**：README「What's new」仍停在 v0.11.0；`docs/demo-report.md` 顶部标
  「最后校验 2026-12-22」且生成时间 2026-08-16（无摘要/年龄分桶）；`docs/demo-scan.txt` 是旧输出
  且 UTF-16LE；`README` 的「latest retrospective」链接指向 `RETROSPECTIVE-2026-12-21-POST-RELEASE.md`。

### 4.4 UI / UX 与交互

- **[事实·已核实] 一键全清不列路径**：低风险「一键全清」预览只给 note/字节，执行时传 `paths: []`
  由服务端从当前报告重提（`gui/web/home-report.js:161-198`）——与单类型清理「确认弹窗列 previewPaths
  前 15 条并回传同一份」不一致。硬链接合并确认也不列任何文件路径（`gui/web/view-dedup.js:104-107`），
  违背 onboarding 的「执行前列出实际路径」承诺。
- **[事实] 确认弹窗路径绑定已改善**：单类型清理确认弹窗列前 15 条 +「更多 n 项」
  （`home-report.js:345-375`），执行回传同一 `previewPaths`；历史报告只读禁用破坏性按钮。
- **[事实] GUI 其他**：计划任务页直出英文 `daily/MON` 与原始 status、无 `--oddities`（
  `view-schedule.js:85-87`）；配置页只有原始 JSON + 手输键路径，未列新阈值说明（`view-config.js`）；
  可访问性（modal `inert`/焦点陷阱/Esc/恢复、Tab 方向键、live region、高 DPI/AX）有 e2e 守卫。
- **[推断]** GUI 的主要问题不是「看起来怎样」，而是「信息/状态没有服务端单源下发」：
  execSummary、ageBuckets、MFT warnings、unused-programs 都是「服务端有、前端没消费或不一致」。

### 4.5 测试与质量保障

- **[事实] 实测三道门禁全绿**（子代理执行，主代理在编辑文档后复跑全量）：
  `npm run check` PASS 132 files（7.8s）；`node test/all.js` 52/52（136s）；
  `npm run coverage:check` PASS 82.83% / 函数 84.41%（146s，`elapsedMs` 145205，与历史摘要一致）。
  49 套件全部经 `_isolate.js` 隔离；T1 运行期探针与真实 `~/.disk-clean` 内容哈希前后一致。
- **[事实] 测试体系优点**：`test/_suites.js` 作为单一求值事实源（runner 与 docs-consistency 共用
  require）；`test/_probe.js` 运行期隔离探针；`test/exec-summary.js`/`age-clean`/`app-cache-rules`/
  `programs-usage`/`mft-cache §11` 用真实夹具/结构；`v0.12–v0.15` 测试改动全是新增（仅删一行日志），
  未见削弱旧断言；`BRANCH-MATRIX` 抽查 3 组声称的断言真实存在；CHANGELOG 有 44 处具体注入验证记录。
- **[事实·静态发现] 门禁自身防绕过缺口（P2）**：`test/ci-workflow.js:124-157` 只用正则检查必需步骤
  文本存在，未禁止 `continue-on-error: true` / `if: false` / 挪到非阻断步骤；手写缩进解析也不校验
  YAML 合法性。给 `coverage:check`/`mcp-e2e`/`check-syntax` 加 `continue-on-error: true` 可让 CI
  假绿而本地测试仍绿。
- **[事实·静态发现] 测试有效性/覆盖盲区**：
  - `gui-smoke.js:192-244` 约 30 条静态锁直接读源码原文（含注释），注释里写 `rbConfirm`/`Escape`/
    `confirmModal` 即可满足；部分主路径有 `gui-e2e.js` 行为兜底，但不应再扩散文本锁；
  - `docs-consistency.js` 的 O/P 门禁为子串存在性检查，可被否定句满足；D/E 只查英文 README；
    `testFiles` 只扫顶层（`test/docs-consistency.js:54`）；
  - v0.12–v0.15 新安全模块未进 `KEY_FILES`（`scripts/coverage.js:49-72`）：`age/programs/ledger/
    job-store` 只受 25% 每文件底线保护（当前实测 97–99%，但回归下降不会被拦住）；
  - 函数覆盖率仅打印（84.41%）未入闸；
  - 发布/运维脚本覆盖偏低：`scripts/mcp-e2e.js` 28.7%、`scripts/coverage.js` 36.3%、
    `fingerprint.js` 47.6%、`release-docs.js` 52.6%；
  - `gui-e2e.js` 依赖本机 Edge/Chrome headless（fail-closed，但 CI 无重试/flake 风险未验证）；
  - `COVERAGE-BASELINE.md` 称原始汇总见 `coverage/coverage-summary.json`，但 `coverage/` 被
    gitignore 且不入库，历史行只能靠 CI artifact 佐证。
- **[事实] 本轮漏测的 4 个具体例子**（都通过了 52/52 全绿）：GUI execSummary（纯函数测了，链路没测）、
  worker recycle-bin 无报告（用例在有报告时跑）、`scan('D:\\')`（用例只用 `'D:'`）、规则项目目录
  反例（反例只测了 `Downloads\uv\cache` 类）。

### 4.6 数据、运维与工程治理

- **[事实] 依赖与供应链**：运行期 2 个纯 JS 依赖（jpeg-js、pngjs），dev 2 个（esbuild、postject），
  lockfile v3 共 32 包；CI `npm audit --audit-level=high` + 运行时依赖白名单断言；Actions 全 SHA pin，
  `permissions` 最小化，CI 不发布。
- **[事实] 发布门禁**：`scripts/publish-release.ps1` 拒重发、tag commit == HEAD、干净树、指纹/安装器
  `.engine.sha256` fail-closed；`scripts/release-docs.js` 已发布+发布模式拒绝；`approval.js` 有 20+ 拒绝
  分支测试；`RELEASE-STATUS.json` 单源且 `update-release-status.js` 有套件。本轮未 push/未发布。
- **[事实] 运维/维护**：`docs/MAINTENANCE.md` 的周期命令（`dev.js doctor`、`analyze-report.js`、
  `bench-scan --dataset`、`gh run list`）真实可执行；`docs/DISTRIBUTION.md` / `docs/CODE-SIGNING.md /
  `installer/winget/PR-CHECKLIST.md` 为分发恢复准备好，但未外发（符合用户暂停分发）。
- **[事实·静态发现] 治理缺口（P2/P3）**：Node 18.15 下限从未在 CI 实测（`package.json:44-46` vs
  `build.yml:53` 仅 Node 22）；`build.yml` 中真实回收站步骤（`DSK_TEST_REAL_DELETE=1`）与安装器
  构建/attest 未在真实 GitHub runner 验证；`docs-consistency` 不校验 AGENTS 文档地图；`ROADMAP.md`
  仍写「零依赖」与 package.json 冲突；`docs/ROADMAP-REVIEW-2026-12-26.md`（快照）引用了不存在的
  `docs/ROADMAP.md`（根目录才有 `ROADMAP.md`）。
- **[事实] 治理亮点**：`scripts/coverage.js` 修正 V8 嵌套 range/UTF-16 偏移虚高，`NOT_MEASURED_ALLOW`
  fail-closed + 登记过期检查，失败输出 `failureTail`；`repo-refs.js` 自检 4+4 路径；`ps1-ascii.js`、
  `winget-manifest.js`、`docs-consistency.js`（A–P 17 组门禁）形成可执行维护网。

### 4.7 业务领域专项（Windows 清理工具）

- **[事实] 领域要求（本轮外部调研 + 项目证据）**：
  - **Windows 清理的“大小/年龄 ≠ 可删”**：2026 年外部案例显示 Phone Link 是虚拟文件系统（删后不释放
    且破坏集成）、Copilot 在设置里近 5 GB 是共享 Edge 组件重复计数（实际 ~646 MB）、WSL `sparseVhd`
    运行 5 周产生 1,071,101 个 NTFS extents 并拒绝写入（Event 161）——按大小/年龄清理必须先做
    「占用真相」分类与虚拟/共享/稀疏识别，不能只按大小；
  - **本地 AI 模型与开发缓存是 2026 年新大头**：Ollama `~/.ollama/models`、HF `~/.cache/huggingface/hub`、
    LM Studio 各自一份；知乎案例统计 AI 终端残留 22.4 GB / 36 万文件；MakeUseOf/WindowsForum 案例
    约 30 GB AI 模型 + 19 GB GPU 缓存——与本项目案例（Chrome 本地模型 4 GB、D3DSCache 3 GB、
    NVIDIA DXCache 2.6 GB、uv 9.4 GB、npm 2.3 GB）方向一致；
  - **官方工具边界**：Storage Sense 默认仅低磁盘空间运行、回收站默认按时间删、Downloads 默认不碰
    （按最后打开时间、命中即永久删除不询问）；微软 PC Manager 免费且含大文件/重复/Storage Sense 入口；
    Ignite 2026-11-17 宣布 Copilot「Local PC diagnostics」只读系统诊断（尚未发布）。这决定了第三方
    工具的生存空间是「深度 + 可审计/可逆 + AI 可调用」，不是「一键基础清理」；
  - **MCP 生态安全现状**：2026-07-28 MCP 规范把人工确认交给 host（协议不强制交互模型、annotations
    默认不可信）；arXiv:2611.02527 对 1,000 个官方 registry 仓库的测量：约 90% 破坏性工具（95% CI
    82–95）无服务端确认、60.7% 工具-客户端配对默认无强制人工审批、4/5 低价模型在 479/960 次运行中
    执行了注入删除。macOS 头部 MCP 清理工具 burrow 1,897★、poo 818★；Windows 侧 10+ 个 0–3★ 的
    MCP 清理包（cleanmcp、diskscope、Agentdisk、keepspace、dismocle、Clyan、agenticdisk 等），
    普遍采用「只读默认 → 计划 → 审批 → 回收站 → 审计」但均无 >3★ 头部。
- **[推断] 对本项目的领域含义**：
  1. **安全协议是真实差异化**：服务端强制 confirmToken + 会话路径账本 + guard + 回收站 + 审计 +
     mutating 不可硬杀，在「服务端自证安全」维度比多数新秀完整；应写进对外叙事与 MCP 输出，并关注
     2026-07-28 规范的 server-minted handles / MRTR 对齐；
  2. **规则包要跟上 2026 痛点**：Ollama/HF/LM Studio 模型缓存、Playwright/PyTorch 缓存、Windows 11
     26H2 的 AI 组件、WSL/Docker vhdx（应报告**压缩建议**而非删除；禁止手删运行中模型文件）；
  3. **「占用真相」比「可清理」更稀缺**：虚拟 FS/共享组件重复计数/稀疏 extents 是当前工具普遍
     误报的来源——只读 explain 报告天然契合 MCP；
  4. **风险提示**：Storage Sense 的 Downloads 按「最后打开」永久删除是公认风险；WSL 自动回收
     机制自身有故障模式——本项目坚持「按年龄只清白名单临时/缓存根 + 回收站 + 显式确认」是正确选择，
     不应为“省事”加无人值守自动删除。
- **[事实] 本项目在领域内的位置**（2026-12-27 外部快照）：GitHub 3★、2026-12-26 仍有推送；按方向
  判断是「工程与安全协议最完整的 Windows MCP 清理工具」之一，但可见度/分发最弱。

## 五、项目优势与值得保留的优秀实践

1. **安全模型与单一事实源**：默认 dry-run；CLI `--yes`；MCP `confirm:true` + 一次性 `confirmToken`
   （绑定 tool/action/payload/报告指纹/会话，10 分钟过期）；会话路径账本（R2）；`lib/guard.js`
   单源受保护段/云同步/扫描根归属；回收站可恢复；审计与回滚映射；mutating 子进程不可硬杀。
   `SAFETY.md` 把威胁模型、8 条不变量与**不担保项**写清楚，且由 docs-consistency 门禁 N 保护。
2. **测试隔离与注入验证文化**：`test/_isolate.js` + `test/_probe.js` 运行期探针 + `test/_home-guard.js`
   真实状态目录内容哈希前后比对；49 套件全部隔离；`test/_suites.js` 单一求值清单；
   CHANGELOG 记录了 44 处「放回缺陷 → 断言变红 → 还原」的注入验证（本轮抽查真实存在）。
3. **三面薄壳 + 能力矩阵双向守门**：业务逻辑集中在 `lib/`，CLI/MCP/GUI 只是薄壳；
   `test/capability-matrix.js` 从 `tools()`、`bin/disk-clean.js`、`serve.ROUTES` 双向核对
   `docs/CAPABILITY-MATRIX.md`，新增能力忘登记会红。
4. **诚实的不确定性**：`no-evidence` ≠ 未使用；MFT 概览只作首屏、不参与清理决策；`runlistTruncated`
   与压缩炸弹限长；`saved:false` 不谎报缓存；0 项成功 `ok:false`、`partial:true` 显式、MCP 层转
   `isError`；失败/取消不回落旧报告；不清空用户数据。
5. **真实案例反哺产品**：`CASE-STUDY-2026-12-27.md` 把一次真实 C 盘清理的 4 个缺口映射为
   v0.12–v0.15 四个版本，是本轮最有效的需求来源；`BENCHMARKS.md` / `MAINTENANCE.md` /
   `DISTRIBUTION.md` / `CODE-SIGNING.md` / `PR-CHECKLIST.md` 把性能、维护、分发、签名都落到了文档。
6. **发布与审批治理**：`RELEASE-STATUS.json` 机读单源；`publish-release.ps1` 拒重发、tag==HEAD、
   指纹/安装器 fail-closed；发布准备与外发分离（R8 只做 dry-run/清单，不越权）；Actions 全 SHA pin。
7. **防御性工程细节**：PowerShell 一律 `-EncodedCommand` 或 JSON 数据文件 + `-File`；路径穿越用
   `path.basename` + 父目录比对双闸；`statefile` 原子写/锁代际/心跳；`guard.canonKey` 防 8.3 短名/
   `..` 归一；USN 64 位用字符串；离线/未知原因回退全量并如实标注。
8. **规则与文案的可执行维护**：`docs-consistency.js` A–P 17 组门禁（登记/状态块/链接/计数/矩阵/
   安全叙事/反馈/分发）、`repo-refs.js` 自检、`ps1-ascii.js`、`winget-manifest.js`——文档漂移能
   在提交前被拦住（尽管仍有 4 处漏网，见 §6.1）。

---

## 六、问题、风险与综合债务清单

### 6.1 当前问题（按优先级）

> 说明：**本轮未发现 P0 级安全绕过或不可逆误删路径**。以下 P1 是「必须尽快修」的正确性/安全/
> 核心体验问题，P2 是重要改进，P3 是整理项。「已核实」= 主代理回读源码/行号；「静态」= 子代理
> 源码审计发现（未做注入复验）。

| ID | 级别 | 问题 | 证据 | 影响 | 建议 / 验收 |
|---|---|---|---|---|---|
| P1-1 | **P1** | MFT 缓存命中在引擎主路径必失败；`topDirs` 双反斜杠 | 已核实：`lib/drives.js:38`（`C:\`）、`lib/engine-core.js:1114`、`lib/mftscan.js:615`（`drive: drive`）vs `:665`（`meta.drive=driveKey='C:'`）、`lib/mftcache.js:210`；`test/mft-cache.js:168` 只用 `'D:'` | 引擎 MFT 预扫无变更也回退全量（C: 约 25s）+ 路径显示 `C:\\Users` | 全链路统一 `driveKey`；`topDirs` 用统一盘符；补 `scan('D:\\')` 缓存命中测试；注入：去掉归一 → 新断言红 |
| P1-2 | **P1** | GUI 可执行摘要从未显示 | 已核实：`lib/serve.js:371-384`（scan/status 无 `execSummary`）、`:412-413`（report 有）、`gui/web/boot.js:15` 与 `gui/web/home-scan.js:354-359` 丢弃、`home-scan.js:236` 读 `j.execSummary`（undefined）、`:321-338` 只渲染 `opts.execSummary`；V10 CHANGELOG 声称 GUI 展示；`test/exec-summary.js` 仅纯函数 | README/CHANGELOG 承诺的功能在 GUI 不可见；用户看不到「可释放/动作」摘要；GUI 也缺风险列 | 三处响应统一带 `execSummary` 并在所有 renderReport 调用透传；补风险列；`gui-e2e` 断言 `#execSummaryCard` 与行数；注入：删字段 → e2e 红 |
| P1-3 | **P1** | 无报告时 MCP/GUI 清空回收站在 worker 层失败 | 已核实：`lib/worker-tasks.js:157-161` 先要求 `rep`；`lib/clean.js:166-178`、`lib/mcp/tools.js:538-545`、`lib/serve.js:445-446` 允许 `recycle-bin` 无报告；`test/mcp-protocol.js` 用例在有报告时跑 | 新用户不扫描直接清空回收站：CLI 正常、MCP/GUI 报「先运行 scan」，三面契约不一致 | worker 对 `recycle-bin` 跳过报告要求；补无报告 MCP/HTTP/worker 契约用例；注入：恢复直接判错 → 红 |
| P1-4 | **P1** | 垃圾规则无位置锚 + Edge 标准缓存漏判 | 已核实：`lib/rules.js:145-161`（仅段名 `indexOf`）、`:172` `junkRootFor`；`lib/engine-core.js:352-362`（junkPaths 根目录）；`lib/clean.js:214-216,260-268`（whitelist 直接放行）；测试反例只覆盖 `Downloads\uv\cache` | `D:\projects\d3dscache`、`...\backup\appdata\npm-cache` 等目录进入 junk-temp 候选与白名单，可被一键清理（回收站可恢复）；`Microsoft\Edge\...\Cache` 反而不命中 | 规则锚定标准位置（如 `users\<name>\appdata\local` / 系统标准根）；Edge 用 `microsoft+edge`（或 `user data`+`cache`）；补项目目录/Edge 正反例；注入：去掉锚定 → 反例红 |
| P1-5 | **P1** | 真实大 C 盘「全盘 scan 30+ 分钟」仍未解决 | 事实：`CASE-STUDY-2026-12-27.md` §三.1；`lib/mcp/tools.js` MFT 只做概览不参与 clean；`CHANGELOG.md` v0.15 只改正确性与 walk −10% | 案例 4 缺口里唯一没有产品级闭环的；真实用户全盘扫描仍可能不可用 | M2：MFT 驱动「快速可清理报告」（白名单根走同一 guard/回收站/token）或 walk 断点续扫；验收：合成大目录基准 + 只读 C: |
| P1-6 | **P1** | 清理度量不一致：目录型清理 `freedBytes` 恒 0；`estBytes` 与可清理集不一致 | 已核实：`lib/clean.js:374-376` 只对 `st.isFile()` 记大小；v0.12 起 junk-temp 候选为根目录（`engine-core.js:352-362`）；`stale-large`/`old-files` items 仅 50 条但 estBytes 为全部；junk-temp paths 300/每 label 60 | GUI「预计 vs 实际」与审计 `freedBytes` 对 junk-temp 失真；预览数字高于可清理路径 | 目录大小递归汇总或明确按文件统计；estBytes 由可清理 paths 计算或标注差异；注入：目录夹具 freedBytes 断言 |
| P2-1 | P2 | `--older-than` 展开重复同步遍历、无取消 | 已核实：`lib/clean.js` validate 内 `expandJunkByAge/subtreeOldEnough` 同步 `readdirSync/lstatSync`；`execute` 再 validate；`lib/mcp/tools.js` dry-run+worker 各再 validate；`lib/worker-tasks.js:163` | 大 Temp 阻塞事件循环（MCP server/worker），同一工作重复 2–4 次 | 共享展开计划（含 cutoff 快照）传给执行层；worker 增加取消；补重复展开次数断言 |
| P2-2 | P2 | `olderThan` 确认时序与 cutoff 漂移 | 已核实：`lib/mcp/tools.js:552-583` 先 `token.consume` 后 `ledger.missing`；cutoff 用 `Date.now()` 重算；token payload 绑定重建路径 | ledger 拒绝白耗一次性 token；阈值边界文件导致「重放失败」需重新 dry-run | 先 ledger 后 consume（或失败不删 token）；token 绑定 dry-run 计划（paths+cutoff）而非重算路径；补漂移测试 |
| P2-3 | P2 | MFT 边界健壮性（静态） | `lib/mftscan.js`：`zeroReads` 统计未进 `attachReadWarnings`；ATTRIBUTE_LIST 256/64 上限不置 `truncated`；`clusterSize<1024` 槽位错位；属性 `len` 不足可抛 `RangeError`；`applyFixup` 越界返回 true | 损坏/异常卷可能静默偏小、抛错或错位解析（合成夹具未覆盖） | 全面边界校验 + 异常捕获 + 明确告警；补夹具与注入 |
| P2-4 | P2 | `staleFiles` 无界收集；MFT `nameCache` 全路径缓存 + 逐文件上溯 | `lib/engine-core.js:394`；`lib/mftscan.js:519-598` | 旧文件百万级时内存放大 | 收集时按 `STALE_LARGE_MIN` 过滤/TopN；目录路径缓存 + 反向聚合 |
| P2-5 | P2 | MCP `disk_scan` 同步跑 MFT/USN + `suggestUnusedPrograms` 两次同步 PowerShell | `lib/mcp/tools.js:156-199`；`lib/engine-core.js:1108-1115,1391`；`lib/programs.js:75-86` | server 事件循环阻塞（C: MFT 约 25s）、取消/进度延迟；每次扫描约 1–2s PowerShell | scan 入子进程或异步化 MFT/USN；程序证据异步/按需/可关闭 |
| P2-6 | P2 | 按年龄清理 500 项上限无续跑；GUI 年龄选项缺 24h 且仅 junk-temp | `lib/clean.js` `MAX_CLEAN_PATHS=500`；`gui/web/home-report.js:36-45`；`CASE-STUDY-2026-12-27.md:28,33` | 案例 301,908 个顶层目录需数百次手工执行；GUI 无法复现 24h 场景 | 续跑/游标（`--continue`/until-done）；GUI 加 24h/1d 与三类统一年龄筛选；显示剩余数 |
| P2-7 | P2 | 新信号露出不全 | `gui/web` 无 `unused-programs` 引用；GUI 仍画旧 `timeBuckets`；`lib/serve.js:548-550,766-768` 与 `gui/web/view-mft.js`/`view-quota.js` 丢 warnings；`lib/mcp/tools.js:390-400` stale 只认 `stale-large`/`created-old`；`disk_report` 枚举无 `ageBuckets` | 用户/AI 看不到新能力与重要告警；MCP 决策信息缺 `old-files` | 统一派生字段由服务端下发；CLI/GUI/MCP 三面补齐；README/CAPABILITY-MATRIX 同步 |
| P2-8 | P2 | 文案/占位建议缺陷 | 已核实：`lib/engine-core.js:916`（userassist 显示「无记录」且同表有上次运行日期；`prefetch-unavailable` 与 `no-evidence` 合并）；`:688` `uninstall-orphans` 永远占位（无检测、无 items）；`lib/mcp/tools.js:1141` audit note 仍称 `freedBytes` 为估算 | 报告自相矛盾；每次扫描摘要多一行空建议；MCP 描述误导 | 四值分渲染并补断言；移除或实现 `uninstall-orphans`；audit note 改实测口径 |
| P2-9 | P2 | 门禁自身防绕过：`ci-workflow` 只看文本存在 | 静态：`test/ci-workflow.js:124-157`；`build.yml` 当前无此问题 | 给必需步骤加 `continue-on-error: true`/`if: false` 可假绿；手写缩进解析不校验 YAML | 断言必需步骤块不含 `continue-on-error`/`if: false`（或仅白名单）；最小 YAML 校验；注入必红 |
| P2-10 | P2 | Node 18.15 最低版本从未在 CI 实测 | `package.json:44-46` vs `.github/workflows/build.yml:53`（仅 22） | 低版本兼容回归无法发现 | CI 增加 18.15/18.x 矩阵；或把 engines 下限改成有 CI 验证的版本 |
| P2-11 | P2 | 新安全模块未进 `KEY_FILES`；函数覆盖率仅信息项 | `scripts/coverage.js:49-72`（`age/programs/ledger/job-store` 不在）；实测新模块 97–99% 但无阈值锁 | 回归掉到 25% 仍绿灯；关键模块保护弱于表面 | 加入 `KEY_FILES`；函数覆盖率设阈值（如 80%）；`COVERAGE-BASELINE.md` 记录 |
| P2-12 | P2 | 「一键全清」与硬链接确认不列实际路径 | `gui/web/home-report.js:161-198`（执行传 `paths:[]` 重提）；`gui/web/view-dedup.js:104-107`；onboarding 承诺「执行前列出实际路径」 | 与单类型清理「预览=执行同一计划」不一致，用户无法核对 | 复用单类型确认弹窗（列 previewPaths）；预览失败即中止；补 gui-e2e |
| P2-13 | P2 | 文档/登记/示例漂移 | 已核实：`CHANGELOG.md` v0.12 把 `rules.DEFAULTS` 字段写成 `oldMinDays/oldMinBytes`（实际 `lib/rules.js:14-15` 的 `OLD_MS/OLD_MIN`）；`docs/README.md:50` 已登记 CASE-STUDY 但 `AGENTS.md` 文档地图未列（`test/docs-consistency.js:760-767` 只守 docs/README）；README「latest retrospective」仍指 12-21；`ROADMAP.md:32,173` 写「零依赖」；`docs/ROADMAP-REVIEW-2026-12-26.md` 引用不存在的 `docs/ROADMAP.md`；`docs/demo-report.md` 2026-08-16 归档 / `demo-scan.txt` UTF-16LE 旧输出；README What's new 仍 v0.11.0 | 读者/维护者被误导；示例不代表当前能力 | 逐项修 + 门禁补强（AGENTS 地图校验、demo 生成脚本化）；见 S2/S3 |
| P2-14 | P2 | 发布积压：v0.12–v0.15 只在 `[Unreleased]`、9 提交未 push、无 tag | `git log origin/master..HEAD`（9 条）；`RELEASE-STATUS.json` 0.11.0；package 0.11.0 | 改进未到达用户；版本号与 CHANGELOG 标题不对应 | S4：合并定版（建议 v0.12.0 或按序 v0.12–0.15）、bump、README/RELEASE_NOTES；**push/发布须用户批准** |
| P3-1 | P3 | 巨型模块/编排重复/死引用 | `engine-core` 1526、`tools` 1337、`serve` 1030 行；`lib/rules.js:2` 指已删 `scripts/sync-rules.ps1`；`lib/quota.js:65` 未用 `allDirs`；`lib/clean.js:15` 未用 `BS`；i18n 三处维护 | 维护成本、F2 类漂移根因 | 抽共享 clean/scan 编排与报告渲染；删死引用；i18n 单源（中期，先修 P1） |
| P3-2 | P3 | 其他边界/审计细节 | 年龄分支 `escapedWhitelist` 未入审计；UNC 根 `rootPathOf` 丢 `\\server\share` 前缀（`lib/engine-core.js:84-94`、`lib/clean.js:260-272`） | 审计不完整；UNC 扫描根路径构造错误 | 统一记录 escape 审计；修复 UNC 根并补夹具 |
| P3-3 | P3 | 测试锁/文档门禁可被文本满足；覆盖盲区 | `gui-smoke.js:192-244` 原文正则；`docs-consistency.js` O/P 子串；`:54` `testFiles` 非递归；`scripts/mcp-e2e.js` 28.7%/`coverage.js` 36.3%/`fingerprint.js` 47.6%/`release-docs.js` 52.6%；`coverage/` gitignore 导致历史汇总不可回溯 | 假绿/证据链断 | 去文本锁改行为断言；O/P 结构化；递归枚举；给发布脚本设阈值；历史摘要入 `docs/` |
| P3-4 | P3 | GUI/CLI 体验细节 | `view-schedule.js:85-87` 英文 `daily/MON` 与原始 status、无 `--oddities`；`view-config.js` 原始 JSON；CLI 无命令级 `--help`、`scan/schedule` 帮助未列 `--oddities`；partial 退出码 README 未写（`bin/disk-clean.js:1115-1118,1216`） | 新用户困惑、脚本难以判断 | 本地化/表单化；命令级帮助；README 退出码补 partial |
| P3-5 | P3 | 未验证项仍在 | #9 高 DPI/读屏（`REAL-ENVIRONMENT-CHECKLIST.md:43`）；D6 安装器/真实回收站 CI 步骤未在真实 runner 跑；GUI E2E 浏览器依赖/flake；真实 MFT/SMART 仅合成/注入 | 发布后才发现问题的风险 | M5/长期清单；记录 CI artifact |

### 6.2 历史复盘闭环验收（纵向对比）

**上一轮 `COMPREHENSIVE-REVIEW-2026-12-22` §6.1（36 条 = P0 1 / P1 15 / P2 14 / P3 6）**：

- 已解决或基本解决（28 条）：P0-1（hardlink `results` ReferenceError → 成功路径测试）；P1-1/1-2
  （README 口径/散文计数 → 当前 17 工具与套件数一致且有能力矩阵门禁）；P1-4（shutdown/GUI 不杀
  mutating）；P1-5（拒重发/tag==HEAD）；P1-7（安装器绑定/attest）；P1-8（partial 非 0/黄色）；
  P1-9/1-10/1-11/1-12（历史只读、确认列路径/绑定、进度不确定态、跨卷分开）；P1-13（oddities 子
  进程）；P1-14（`_suites.js` 求值清单 + 探针 + 成功路径测试）；P1-15（PS JSON+`-File`）；P2-1..7、
  P2-10（基本解决）、P2-12（边界文档化）、P2-13（首页任务化/引导）；P3-1、P3-2（基本解决）、
  P3-3、P3-4（文档/注释）。
- 部分完成/仍有残留（8 条）：P1-3（发布节奏再次落后：9 提交未 push + v0.12–0.15 未定版）；
  P1-6（`--session` 文档已补，审批来源校验未验证）；P2-8（KEY_FILES 已补旧模块但未含 v0.12–0.15
  新模块；untracked 递归/完整路径门禁未确认）；P2-9（真实回收站步骤已加 CI 但真实 runner 未跑；
  真实 MFT/SMART 仍人工）；P2-11（`update-release-status` 已有；`ci-workflow` 断言范围、发布路径
  跑 docs-consistency 等未逐项确认）；P2-14（#9 高 DPI/读屏仍未做）；P3-5（SAFETY.md 已建、recycle
  命令已有，但 `ROADMAP.md` 零依赖仍冲突）；P3-6（CLI `--help` 分组、`--restore-point` 孤立、
  junk-temp 逃生通道仅查段名等部分未修）。
- **未发现「已解决后又复发为原样」**；但 P1-3（发布节奏）与 §6.3 的「文档比实现乐观」属于复发模式。

**`ROADMAP-REVIEW-2026-12-26` 的 R1–R8 验收**：

| 版本 | 交付物 | 验收 |
|---|---|---|
| R1（`3f559d0`） | SAFETY.md / BRANCH-MATRIX.md / 门禁 N | 通过（矩阵引用测试真实存在） |
| R2（`6ca29ca`） | `lib/mcp/ledger.js` + 工具进度 + clean/organize/dedup 校验 | 通过（A6/A9d/A11/A14b/A15b；细节点 P2-2） |
| R3（`5463ed7`） | `lib/mcp/job-store.js` + TaskRegistry 持久化/TTL/中断 | 通过（`test/task-runner.js` §14） |
| R4（`2263ae4`） | 首页任务卡 + onboarding + 审计/配置细节 | 通过（gui-e2e 断言）；execSummary 断链属旧账（P1-2） |
| R5（`62c1748`） | bench-scan `--dataset`/`--out`/`--with-*` + BENCHMARKS | 通过（竞品对比按约束未做） |
| R6（`c8f09f6`） | analyze-report.js + 123 扩展名 + rules-calibration | 通过（「其他 <10%」未用真实报告实测） |
| R7（`876397b`） | issue 模板 + MAINTENANCE + README 支持段 + 门禁 O | 通过 |
| R8（`f73f26d`） | DISTRIBUTION / CODE-SIGNING / PR-CHECKLIST / sync-winget --dry-run | 通过（准备态；无外发，符合约束） |

**M1–M6 / L1–L5 现状**：M1 基本完成（#9 高 DPI/读屏未做）；M2 完成（R4）；M3 完成（V10，但 GUI
断链见 P1-2）；M4 完成（引擎实例化）；M5 完成（R1 定向矩阵）；M6 完成（R1 SAFETY.md）；L1 部分且
受阻（准备文档/dry-run 完成；WinGet PR/npm/签名待用户决定）；L2 完成（R2+R3）；L3 完成（R5，竞品
未做属设计）；L4 完成（R6，真实报告未验证）；L5 完成（R7）。

### 6.3 复发模式（本轮新增证据）

| 模式 | 历史上出现过 | 本轮证据 | 根因 |
|---|---|---|---|
| **文档/承诺比实现乐观** | v0.9.0 未发布却写可下载；散文计数 15/16/17 | V10 声称 GUI 展示 execSummary 但三条路径均未接线（P1-2）；`CHANGELOG.md` v0.12 字段名写错；`AGENTS.md` 漏登记 CASE-STUDY；README 最新复盘链接旧；`ROADMAP.md` 零依赖；`docs/demo-report.md` 8 月归档 | 没有「声称 → 断言」的映射；文档门禁只查存在不查接线/精确字段 |
| **改一处漏相邻处（契约/格式）** | doctor `newCurrentVersion`、similar `ctx`、hardlink `results` | v0.12→v0.13 `underWhitelisted` 修补；v0.15 `driveKey` 改了 meta 但 `deriveResult`/`topDirs` 仍用原始 `drive`；worker `clean` 未同步 `recycle-bin` 无报告契约 | 没有端到端契约测试（入口 × 类型 × 前置条件）；测试只覆盖主要形态 |
| **只测纯函数/正例，不测接线** | hardlink 确认成功路径无测试；recyclebin.restore 无行为测试 | `test/exec-summary.js` 只测 `executiveSummary()`；`test/mcp-protocol.js` 的 recycle 用例在有报告时跑；`test/mft-cache.js` 只用 `'D:'`；`app-cache-rules` 反例无项目目录 | 用例设计按「函数覆盖」而非「用户任务/故障模式」 |
| **门禁存在 ≠ 生效** | CI 必需步骤只断言 4 项；发布路径不跑 docs-consistency；release-docs 已发布早退 | `ci-workflow.js` 只查步骤文本存在，不防 `continue-on-error`/`if: false`；`docs-consistency` 不校验 AGENTS 文档地图；`KEY_FILES` 未含新模块 | 门禁自己缺少「防绕过」断言与注入验证 |
| **节奏性范围膨胀** | 12-22 一天 26 提交 / 1.2 万行，验证追赶 | 12-26 一天 R1–R8（16 提交）；12-27 数小时 v0.12–v0.15（9 提交）；P1 全在接线层 | 单维护者 + AI 的高速产出 vs 验证/呈现/发布跟不上 |
| **估算/度量口径不一致** | P1-12 跨卷金额高估；V10 从「预计」改「实测」 | 目录型清理 `freedBytes` 恒 0；`estBytes` ≠ 可清理路径集；`unused-programs` 无数据项也进候选（按设计 `no-evidence` 是候选，note 已说明） | 建议 source 与 clean 路径集不是同一对象 |

### 6.4 综合债务清单（按类别）

| 类别 | 债务 | 优先级 | 验收/解决方式 |
|---|---|---|---|
| 技术债 | MFT drive 格式、`zeroReads`/ATTRIBUTE_LIST 上限/512 簇/`RangeError`、`olderThan` token 时序与 cutoff 漂移、规则无位置锚 + Edge 漏判、`staleFiles`/`nameCache` 性能、MCP scan 同步阻塞 | P1–P2 | §6.1 P1-1/P1-4/P2-1..P2-5；补夹具+注入+只读 C: 复测 |
| 架构债 | clean/scan 编排四处重复；`engine-core`/`tools`/`serve` 巨型；i18n 三处；缺可复用的 `plan` 对象 | P2–P3 | 抽取共享编排（先解决 F2/F3/F9 的契约源）；不即刻大拆 |
| 代码债 | `sizeBefore` 目录 0、`estBytes` 口径、`uninstall-orphans` 占位、userassist 文案、死引用/死参数、UNC 根、escape 审计 | P1–P3 | §6.1 P1-6/P2-8/P3-1/P3-2 |
| 测试债 | 接线/端到端断言缺（4 例）、`ci-workflow` 防绕过、`gui-smoke` 文本锁、`docs-consistency` O/P 子串、`KEY_FILES` 新模块、函数覆盖入闸、`testFiles` 非递归、coverage 证据不入库 | P2–P3 | S1–S2 与 M4；每项注入验证 |
| 文档债 | CHANGELOG 字段名、AGENTS 地图、README 最新复盘、ROADMAP 零依赖、快照引用 `docs/ROADMAP.md`、demo 归档/UTF-16LE、README「What's new」旧、CHANGELOG v0.12–0.15 标题 vs package 版本 | P2 | S2/S3；门禁补齐 |
| 产品债 | 全盘 scan 性能、500 项无续跑、年龄 UI 缺 24h/三类、新信号露出不全、清理收据/趋势缺失、规则外大项只读清单缺失 | P1–P2 | M1–M3 与 §八 |
| 体验债 | 计划任务英文/原始 status、配置页原始 JSON、CLI 命令级帮助/partial 退出码文档、一键全清/硬链接不列路径 | P2–P3 | §八 建议 + S3 |
| 数据债 | 案例规则外 ~11 GB（ProgramData LGHUB/NVIDIA 因 guard 不可见）；MFT 292 GB vs 卷已用 410 GB 口径差；R6 `其他<10%` 未实测；MFT 增量真实卷验证只在 C: 一次 | P2–P3 | 只读人工清单；口径说明文档化；真实脱敏报告实测；更多只读测量 |
| 流程债 | 节奏性范围膨胀；定版/发布滞后（9 提交未 push + 4 个未发布版本号）；真实 runner/Node 18.15/#9 真人验收未做；分发暂停下的准备待用户决策 | P1–P3 | S4 定版准备（需用户批外发）；M4/M5；每 2–4 版停下定版或明确合并 |

---

## 七、历史经验与应固化事项

| 规则/教训 | 现状 | 缺口 | 建议固化方式 | 验证 |
|---|---|---|---|---|
| 任何「声称的功能」必须有一条端到端断言 | GUI execSummary 声称已做但未接线（P1-2） | 没有「CHANGELOG/README → 断言」映射 | 新能力条目必须附「断言点」（测试文件/用例）；gui-e2e 覆盖渲染链路 | 去掉 execSummary 传递 → gui-e2e 红 |
| 规则必须带位置锚，正反例覆盖真实目录形态 | v0.13 只测 Downloads 反例（P1-4） | 反例维度不足 | 规则单源增加位置约束；`test/app-cache-rules.js` 增加 projects/backup/home 反例 | 去掉锚定 → 反例红 |
| 缓存/身份 key 必须由调用方共享同一规范化函数 | F1 drive `C:\` vs `C:` | `deriveResult`/`topDirs` 各自拼字符串 | `scan/deriveResult/topDirs/crossCheckHit` 全部走 `driveKeyOf`；测试覆盖 `D:` 与 `D:\` | 去掉归一 → 缓存命中断言红 |
| 入口/执行层的预处理条件必须由一份契约定义 | worker 要求报告 vs validate 允许无报告（P1-3） | 时代码在四处各写一遍前置条件 | 抽 `cleanPlan()`/契约矩阵测试（type × entry × report 有/无） | worker 恢复报错 → 契约测试红 |
| 门禁必须防绕过（存在 ≠ 生效） | `ci-workflow` 只看文本（P2-9） | 无 `continue-on-error`/`if: false` 断言 | 补断言 + 注入；至少校验必需步骤所在 job | 注入 `continue-on-error: true` → 红 |
| 新模块必须进入覆盖率关键清单 | 新 4 模块只在 25% 底线（P2-11） | `KEY_FILES` 靠手工 | coverage.js 检查未登记的新 lib 模块或加「新增模块须登记」提示 | 移除登记 → 红/告警 |
| 清理后「实测释放」必须覆盖目录路径 | 目录型 junk-temp freedBytes 恒 0（P1-6） | 只按 `isFile()` 记大小 | 递归统计目录或按树大小；确保 estBytes/paths/freedBytes 同源 | 目录夹具 freedBytes>0 |
| 文档地图双处（docs/README + AGENTS）一致 | AGENTS 漏 CASE-STUDY（P2-13） | 门禁不查 AGENTS 列表 | docs-consistency 校验 AGENTS 文档地图包含所有快照/归档 | 删除登记 → 红 |
| 发布节奏：每 2–4 个版本必须停下定版或明确合并 | 9 提交未 push + 4 个未发版本号（P2-14） | 无流程强制 | 写入 `MAINTENANCE.md`/发布清单；CHANGELOG 标题与 package 版本在定版时统一 | 发布前 `version-consistency` + `dev.js doctor` |
| 估算口径单一：`estBytes` 与可清理集合一致 | P1-6；R6「其他」占比未实测 | 无同源约束 | 由 `validate` 结果反算预览大小或标注差异；实测报告校准 | 注入：改路径集 → estBytes 断言红 |
| 测试锁尽量用行为断言而非源码正则 | `gui-smoke` 文本锁；docs-consistency O/P 子串 | 历史遗留 | 逐步迁移关键锁到 gui-e2e/行为测试 | 注释污染 → 仍应红（行为） |
| 真实环境（VM/沙箱/管理员）证据要留档 | CASE-STUDY/BENCHMARKS 已有；CI 真实步骤未跑 | 真实 runner/高 DPI | 每次发布前执行 `REAL-ENVIRONMENT-CHECKLIST.md` 并存输出 | 发布前检查项 |

---

## 八、产品及现有功能优化建议

1. **[P1] 修 GUI 可执行摘要链路并补风险列**：`/api/scan/status` 与 `boot/reloadReport` 透传
   `execSummary`，摘要表加「风险」列，`gui-e2e` 断言 `#execSummaryCard` 行数/内容。预期：V10 承诺
   真正落地，用户一眼看到「可释放/动作」。
2. **[P2] 年龄清理体验补齐**：GUI 年龄下拉加 `24h`（案例实际值）与 `1d`，`stale-large`/`old-files`
   也提供年龄筛选；500 项上限加「续跑/游标」并在 GUI 显示已处理/剩余。预期：案例场景可在 GUI
   复现与分批完成。
3. **[P2] 清理收据（新，低成本）**：每次执行前后读目标卷可用空间（复用 `lib/drives.js`），审计记录
   `volumeFreeBefore/After` + `freedBytes`（实测），GUI/CLI 展示「本次释放 X，卷可用 A→B」，可选
   「复扫校验」。预期：信任感与可验证性显著提升（案例里每次手工 `drives` 复核）。
4. **[P1/P2] 统一「清理计划/篮子」**：跨建议多选、自动去重重叠候选（`stale-large` 与 `old-files`、
   junk 根与文件）、一次预览/确认执行、清理后提示重扫；同时缓解 estBytes/paths 不一致与快照失效。
   与中期 M1 `plan` 对象同源实现。
5. **[P2] 规则外/受保护大项的只读人工清单**：仅报告不清理——ProgramData 的 LGHUB/NVIDIA 更新包、
   规则外大目录前缀聚合（复用 `analyze-report.js` 思路）、WSL/Docker vhdx 压缩建议（禁止删 vhdx，
   文档化）。案例中约 11 GB 目前完全不可见。
6. **[P2] 新信号露出**：`unused-programs` 卡片/详情 + i18n；`ageBuckets` 图表（替换/补充旧年份图）；
   MFT/配额 `warnings`/`runlistTruncated` 在 GUI 展示，并与卷已用量并列显示口径说明；
   `disk_explain_usage` stale 加 `old-files`；`disk_report` 枚举/默认包含 `ageBuckets`。
7. **[P2] 确认弹窗一致性**：`一键全清` 与硬链接合并复用单类型确认弹窗（列出实际路径/组前 N 条 +
   总数），预览失败即中止；保持「预览=执行同一计划」。
8. **[P2] 报告趋势/差异**：基于历史归档对比两次扫描（Top 变化、类别增减、释放归因）；用户不再手工
   比 485→410 GB。
9. **[P2/P3] 文档与示例刷新**：README 中英 What's new 升级到新版本；`docs/demo-report.md` 用当前构建
   从合成树重新生成（UTF-8），`demo-scan.txt` 同步；README 最新复盘链接改到本报告；`ROADMAP.md`
   零依赖修正；CHANGELOG 字段名修正；`AGENTS.md` 登记 CASE-STUDY；`disk_audit` note、userassist
   文案、`uninstall-orphans` 占位清理。
10. **[P3] 小体验**：计划任务页本地化 when/day/status + `--oddities`；配置页常用阈值表单（含
    oldMinDays/oldMinBytes/mftPrepass）；CLI 命令级 `--help`、`--oddities` 进 scan/schedule 帮助、
    README 退出码补 partial（2/1 语义）。

---

## 九、未来战略方向与路线比较

### 9.1 外部环境要点（2026-12，外部调研代理 + 子代理来源）

- **MCP 成为清理工具的新接口标配**：macOS 头部 `burrow`（1,897★）与 `poo`（818★）均带 MCP；
  Windows 侧至少 10 个 0–3★ 的 MCP 清理包（cleanmcp、diskscope、Agentdisk、keepspace、dismocle、
  Clyan、agenticdisk、spacesentinel 等，2026-11/12 密集出现）；尚无 Windows 头部。
- **安全是稀缺资产**：MCP 2026-07-28 规范把人工确认交给 host（协议不强制交互模型，annotations
  默认不可信）；arXiv:2611.02527 对 1,000 个官方 MCP registry 仓库的测量显示约 90% 破坏性工具
  （95% CI 82–95）无服务端确认、60.7% 工具-客户端配对默认无强制人工审批、4/5 低价模型在 479/960
  次运行中执行了注入删除。keepspace 明确写「token 只绑定计划，不证明用户看过」。
- **微软正面入场但只做基础/只读**：PC Manager 免费（清理/大文件/重复/Storage Sense 入口）；
  Ignite 2026-11-17 宣布 Copilot「Local PC diagnostics」只读系统诊断（截至 12 月下旬尚未发布）；
  Storage Sense 默认仅低磁盘空间运行、Downloads 默认不碰、按最后打开时间命中即永久删除不询问。
- **痛点已转向 AppData 缓存、本地 AI 模型、WSL/Docker vhdx 与开发残留**：Ollama `~/.ollama/models`、
  HF `~/.cache/huggingface/hub`、LM Studio 各自一份；知乎统计 AI 终端残留 22.4 GB；MakeUseOf 案例
  约 30 GB 本地 AI 模型 + 19 GB GPU 缓存；同时出现虚拟 FS 误删、共享组件重复计数、WSL sparseVhd
  稀疏 extents 爆炸等「大小/年龄 ≠ 可删」的反例。
- **传统工具**：WizTree 4.34（2026-11-17）、WinDirStat 2.9.3（2026-10-11）、czkawka 36.7k★、
  BleachBit 7.9k★ 等仍活跃；它们普遍无「服务端确认 + 可逆 + 审计 + MCP」的组合。
- 来源限制：部分 PyPI/npm 页被 CF 拦截（仅搜索摘要）；arXiv 为预印本；star 数为 2026-12-27 现场
  GitHub API 快照（见 §13 来源清单）。

### 9.2 候选路线

**路线 A：工程深挖（正确性/性能/协议/规则）**
- 内容：修 §6.1 的 P1/P2（MFT drive、worker 契约、规则锚定、度量、plan/续跑、MFT 边界、性能）；
  补门禁防绕过与覆盖阈值；继续 MCP 安全协议对齐。
- 价值：消除当前实际风险，保持「可信」；风险：用户仍看不见（外部采用不变）；成本：中。

**路线 B：展示与采用收口（把已有能力送到用户手里）**
- 内容：修 GUI 呈现（execSummary、24h、信号露出、确认弹窗）、刷新 README/示例/截图、合并定版
  v0.12–v0.15（建议 v0.12.0）、push/发布（需用户批准）、分发准备（WinGet PR/npm/签名，由用户决定）。
- 价值：把 9 提交 + 4 个版本的能力变成用户价值；风险：分发暂停是用户决策；成本：低–中（多为本地
  文档/界面修复 + 审批动作）。

**路线 C：收缩为 MCP 垂直安全代理（弱化 GUI/广度）**
- 内容：聚焦 MCP 协议与安全（server-minted handle/MRTR、审计导出、explain 类工具），GUI 仅报告查看。
- 价值：赛道早期、差异化清晰；风险：浪费 Windows 深度与 GUI 投入，赛道尚无付费验证；成本：中。

### 9.3 路线对比

| 维度 | A 工程深挖 | B 展示与采用收口 | C MCP 垂直 |
|---|---|---|---|
| 用户价值（短期） | 低（除 P1 修复） | **高** | 中 |
| 差异化（长期） | 高 | 中 | 高 |
| 成本 | 中 | 低–中 | 中 |
| 风险 | 采用持续为 0 | 分发暂停/外部依赖 | 放弃 GUI 与 Windows 广度 |
| 与现有资产匹配 | 高 | **最高**（能力已就绪，只差露出/发布） | 中（GUI 投入浪费） |
| 可逆性 | 高 | 高 | 低 |

### 9.4 推荐与触发条件

**[建议] 先做「A 的修复子集 + B 的本地部分」，再定版并请用户批准发布；不做 C 的收缩。**

1. **A 修复子集（本地、1–2 周）**：修 §6.1 的 6 条 P1 与关键 P2（MFT drive、worker recycle-bin、
   GUI execSummary、规则锚定/Edge、目录 freedBytes、门禁补强、文档小漂移）。理由：这些是 v0.12–v0.15
   新代码里的回归/缺口，是「刚做的功夫」的保值，成本低、可注入验证。
2. **B 本地部分（同步/紧随）**：GUI 24h/三类年龄、unused-programs/ageBuckets/warnings 露出、确认
   弹窗列路径、refresh README/示例、合并定版 v0.12–v0.15（建议 v0.12.0，或按序 v0.12–v0.15 发四次
   —— 推荐合并，减少发布次数与风险）。**push/发布/tag/审批必须由用户明确批准，不自行执行。**
3. **中期 A（plan/续跑/MFT 快速可清理报告/规则扩展/性能/测试治理）**：直接回应案例「全盘 scan 跑
   不完」和 500 项上限——这是剩余最大的产品缺口，但涉及安全边界与新口径，需在 S1 的契约测试
   与「清理收据」之后做，避免再次「快开发、漏接线」。
4. **长期**：继续做 Windows 深度 + MCP 安全代理双差异化（9.5 与 §十）；不做 C 的收缩。
5. **重新考虑当前方向的触发条件**：
   - 若恢复分发后 3 个月 star/下载/issue 仍无增长 → 问题不在分发，重评 C 或重新定义用户；
   - 若微软 Copilot 「Local PC diagnostics」正式发布并带执行能力 → 强化「可逆执行/审计/服务端
     确认」与 Windows 深度，避开纯只读诊断与一键清理；
   - 若出现真实外部用户反馈（issue/邮件）→ 按反馈重排 A 的优先级；
   - 若 Windows 平台策略收紧（MFT 权限/回收站 API）→ 重新评估 MFT 护城河与能力依赖。

### 9.5 如果从零开始，会如何重新设计

- **统一 `plan` 模型**：扫描/建议产出 `PlanItem { path, type, source, bytes, cutoff, guardsPassed }`；
  validate 产出的不可变计划（含展开结果）同时用于预览、token 绑定与执行——一次展开，多处复用，
  消除 F2/F3/F9/F4 类重复编排与契约漂移。
- **规则 DSL 带位置约束**：`{ label, anchor: 'users\\*\\appdata\\local', segs:['uv','cache'], minDepth }`
  而不是「段名子串数组」；规则即数据，正反例矩阵自动生成。
- **共享路径/身份规范化层**：drive key、roots 归属、case 折叠、UNC 全部一个函数，MFT/walk/clean
  共用；状态与缓存 key 不再手拼。
- **端到端契约测试优先**：每个用户任务（入口 × 类型 × 前置条件）一条行为测试，纯函数测试退居
  单元层；GUI 用真实浏览器 E2E 覆盖渲染链路；门禁自身有防绕过注入。
- **派生层服务端单源**：execSummary、ageBuckets、可释放量、warnings、口径说明统一由 `lib/report.js`
  派生，CLI/MCP/GUI 只展示；新增字段自动进入三面契约。
- **把「可解释 + 可逆」做成一等公民**：清理收据（前后可用量/复扫）、差异报告、规则外只读清单、
  程序使用证据从一开始就是报告核心；**不把「清理能力广度」当目标**。

---

## 十、分阶段路线图与可执行任务清单

> 优先级：P0 = 严重缺陷/正确性/安全性及核心风险（本轮无已确认 P0）；
> P1 = 阻碍核心目标的关键问题与高价值改进；P2 = 功能完善/体验/工程效率；P3 = 长期储备/可选。
> 每项给出「解决什么/为什么现在/怎么做与模块/工作量·风险/验收」。

### 10.1 短期（1–2 周，P0/P1）——建议作为下一个开发版本 v0.16「收口修复」

| # | 任务（P） | 解决什么 / 为什么现在 | 怎么做（模块） | 工作量·风险 | 验收 / 验证 |
|---|---|---|---|---|---|
| S1 | **收口修复包**（P1） | F1 MFT 缓存失效 + topDirs；F2 无报告回收站；F3 目录 freedBytes 0；F5 规则误伤 + Edge 漏判；GUI execSummary 断链 + 风险列 | ① `mftscan.js` 统一 `driveKeyOf`（deriveResult/topDirs/makeMeta）+ `test/mft-cache.js` 覆盖 `D:`/`D:\`；② `worker-tasks.js` 对 `recycle-bin` 跳过报告；③ `clean.js` 递归统计目录大小或明确文件/目录分别计；④ `rules.js` 加位置锚 + `microsoft+edge`，`test/app-cache-rules.js` 加 projects/backup/Edge 反例；⑤ `serve.js` status 带 execSummary、`boot.js`/`reloadReport` 透传、`home-scan.js` 加风险列、`gui-e2e.js` 断言 `#execSummaryCard` | M（2–3 天）；风险：规则锚定可能影响现有测试/用户路径，需保留旧行为兼容并在 CHANGELOG 说明 | 5 项各自测试 + 注入验证（改回缺陷→红→还原 `cmp`）；`npm run check` + `node test/all.js` 全绿；只读 `mftscan C:` 复核缓存命中/路径 |
| S2 | **门禁与文档小修**（P1/P2） | `ci-workflow` 可被 `continue-on-error`/`if:false` 绕过；`KEY_FILES` 缺新模块；`AGENTS.md` 漏登记；CHANGELOG 字段名/ROADMAP 零依赖/README 最新复盘/快照 `docs/ROADMAP.md` 引用 | `test/ci-workflow.js` 断言必需步骤块不含绕过写法（+注入）；`scripts/coverage.js` `KEY_FILES` 加 `age/programs/ledger/job-store`（可加函数阈值）；`test/docs-consistency.js` 校验 AGENTS 文档地图（含 CASE-STUDY）；修 CHANGELOG 字段名、`ROADMAP.md` 零依赖、README 链接、ROADMAP-REVIEW 引用 | S（半天–1 天）；风险：门禁变严可能需同步门禁自身测试 | 每项注入必红；`npm run check` + `test/all.js` 全绿；`docs-consistency` PASS |
| S3 | **呈现与文案收口**（P1/P2） | GUI 年龄无 24h/仅 junk-temp；`unused-programs`/`ageBuckets`/MFT/配额 warnings 不露出；一键全清/硬链接确认不列路径；userassist 文案、`uninstall-orphans` 占位、`disk_audit` note、`disk_explain_usage` stale 缺 `old-files`；demo 报告 8 月归档 | `gui/web/home-report.js`（24h/1d + 三类年龄选项）；`home-scan.js`（unused-programs 卡片、ageBuckets 图、warnings）；`view-dedup.js`/`home-report.js` 确认弹窗列路径；`engine-core.js:916` 四值渲染；`tools.js:390-400` stale 加 `old-files`、`:1141` audit note；移除/实现 `uninstall-orphans`；用合成树重新生成 `docs/demo-report.md`/`demo-scan.txt` | M（2 天）；风险：GUI 改动需保持 a11y/i18n/历史只读语义 | `gui-e2e`/`gui-i18n`/`cli-i18n`/`programs-usage` 新断言；注入；演示报告用当前构建生成且不在测试里依赖旧样例 |
| S4 | **定版与发布准备**（P2，本地部分；外发需用户批准） | v0.12–v0.15 只在 `[Unreleased]`、9 提交未 push、无 tag；发布节奏债（P1-3 遗留） | 决定版本策略：建议**合并为 v0.12.0**（CHANGELOG 保留 4 个小节并归入 `[0.12.0] - 2026-12-27`，写 Release Notes），或按序拆 4 版；`scripts/bump-version.js`；README What's new/截图；`dev.js doctor`；`RELEASE-PLAYBOOK` 检查；**停下等用户批 push/tag/发布** | S–M（本地 1 天）；风险：版本号/CHANGELOG 标题一致性门禁（`version-consistency`/`docs-consistency` C9）、发布外部动作 | `npm run check` + `test/all.js` + `coverage:check` + `dev.js verify` 绿；`RELEASE-STATUS.json` 一致；用户批准后按 PLAYBOOK 执行 |

### 10.2 中期（2–8 周，P1/P2）

| # | 任务（P） | 解决什么 / 为什么现在 | 怎么做（模块） | 工作量·风险 | 验收 |
|---|---|---|---|---|---|
| M1 | **清理计划（plan）+ 500 项续跑**（P1/P2） | `--older-than` 展开重复 2–4 次并同步阻塞；500 上限无续跑；estBytes/freedBytes/paths 口径不一 | `lib/clean.js` 产出 `plan {type, paths, cutoffMs, estBytes, expanded, truncated}`；MCP token 绑定 plan；worker 复用；`--continue`/游标/GUI 显示剩余；CLI/MCP/GUI 入口统一 | M–L（1–2 周）；风险：token/账本/历史契约需同步测试与文档 | 展开只执行一次（计数断言）；CLI/MCP/GUI 三面清理 + 注入（忽略 cursor/改 plan → 红）；500+ 夹具续跑 |
| M2 | **大 C 盘可用性**（P1） | 案例核心痛点「全盘 scan 30+ 分钟」未解 | ① MFT 驱动「快速可清理报告」：只对白名单垃圾根（Temp/缓存）走 MFT 记录 → guard → 回收站/confirmToken，明确标注「快速模式」与完整 walk 的差异；② 或 walk 断点续扫/进度持久化；③ 按 profile 优化 `staleFiles`/`nameCache`/程序证据异步 | L（2–3 周）；风险：新增执行路径必须复用 guard/账本/token 且口径诚实，不做「MFT 直接删」 | 合成大目录基准 + 只读 C: 实测（记录 BENCHMARKS）；安全测试 + 注入；报告/文档口径说明 |
| M3 | **规则包与估算/隐私边界**（P2） | 2026 新痛点（Ollama/HF/LM Studio/Playwright/PyTorch/Dev-Cache/WSL/vhdx）未覆盖；规则锚定后仍有扩展空间 | `lib/rules.js` 规则 DSL/锚定 + 扩展（先只读报告，确认后才进可清理 label）；WSL/Docker vhdx 仅「压缩建议」永不删除；`estBytes` 与可清理 paths 同源；规则文档与正反例矩阵 | M（1 周）；风险：误伤（宁缺勿误）；规则变更需跑 `rules-integrity`/`category-coverage`/`app-cache-rules` | 正反例覆盖 ≥2×；真实脱敏报告 `analyze-report` 校准（目标「其他」<10% 实测）；注入 |
| M4 | **测试与治理加固**（P2） | `ci-workflow` 绕过、Node 18.15 未测、`gui-smoke` 文本锁、覆盖盲区、`gui-e2e` flake 未知 | CI 矩阵 Node 18/20/22；`gui-smoke` 关键锁迁行为；`docs-consistency` O/P 结构化；`testFiles` 递归；发布脚本阈值；`COVERAGE-BASELINE` 证据入 `docs/`；`MAINTENANCE.md` 执行记录 | M（1 周）；风险：CI 时间/成本 | CI 全绿（含 18.x）；注入必红；coverage 数字与基线一致 |
| M5 | **真实环境与反馈闭环**（P2/P3） | #9 高 DPI/读屏、真实 runner、真实 MFT/SMART/安装器未验；反馈入口刚建 | 真人执行 `REAL-ENVIRONMENT-CHECKLIST.md` 并留证据；观察 D6 CI 安装器/真实回收站步骤在 GitHub runner 的结果；处理 issue 模板反馈 | S–M；风险：需真人/外部 | 清单每项有输出/截图；CI run 记录；issue 响应记录 |

### 10.3 长期（3–12 个月，P2/P3）

| # | 任务（P） | 说明 |
|---|---|---|
| L1 | 分发与信任（P2，需用户批准） | 恢复分发时：WinGet 清单升级/PR（`installer/winget/PR-CHECKLIST.md`）、npm 发布（`DISTRIBUTION.md`）、代码签名（按 `CODE-SIGNING.md` 评估采购，须用户决定）、截图/GIF 更新；不自动执行任何外发动作 |
| L2 | MCP 协议 2026 对齐（P3） | 关注 2026-07-28 规范的 server-minted handles/MRTR；完善工具 annotations/描述；审计可导出；`disk_explain_usage`/`disk_safety_check` 等决策工具保持只读与可解释；保持服务端强制确认 + 账本 + 回滚 |
| L3 | 清理收据与趋势（P3） | 卷级前后收据、复扫校验、报告差异/趋势（§八 #3/#8）；与审计/历史归档打通 |
| L4 | 领域数据与只读清单（P3） | 真实脱敏报告驱动规则校准（`analyze-report.js`）；Windows 11 26H2 AI 组件、WSL/Docker vhdx、虚拟 FS/共享组件只读「占用真相」报告；可选 Windows Sandbox 自动化真实链路 |
| L5 | 方向复评（P3） | 恢复分发 3 个月后若 star/下载/issue 无增长 → 重评路线 C 或重新定义用户；若微软 Copilot 本地诊断正式发布并带执行能力 → 强化可逆执行/审计差异化 |

### 10.4 停止 / 暂缓清单（避免浪费资源）

- **暂缓再开 v0.16+ 新功能版本**，直到 S1–S4 完成（P1 修复 + 门禁 + 呈现 + 定版准备）。
- **不跨平台 macOS**（burrow/poo 已占头部，Windows 深度才是护城河）。
- **不竞争「一键基础清理/系统体检/隐私擦除/注册表清理/视频压缩」**（微软 PC Manager/Storage Sense
  免费覆盖，且范围膨胀）。
- **不做无人值守的按年龄自动删除**（Storage Sense Downloads 事故模式 + WSL 自动回收故障；只做
  预览 + 批准 + 回收站）。
- **不下载/运行竞品二进制**（延续 R5 约束；竞品对比需用户批准）。
- **不再以「堆 MCP 工具数/追 czkawka 工具广度」为目标**；不继续扩大文本锁/纯函数测试替代端到端；
  不继续让巨型模块与三处 i18n 扩散；不做大重构（先抽共享编排与 plan）。

---

## 十一、验证证据、审查范围与未验证事项

### 11.1 本次实测与复核证据

```text
子代理实测（2026-12-27，本机 Node v22.21.1 / npm 10.9.4 / Git Bash，隔离 HOME）：
  npm run check                 → PASS syntax check: 132 files（7.8s）
  node test/all.js              → ==== SUMMARY: 52/52 passed ====（49 套件 + 3 项 T1 自检；136s；evaluated: 52 blocker: 0）
                                  真实状态目录 ~/.disk-clean 内容哈希前后一致；gui-e2e 真实浏览器通过
  npm run coverage:check        → PASS 82.83% >= 76% (lines)（11497/13880）；函数 84.41%（942/1116）；146s
                                  56 文件受测，4 notMeasured；数字与运行前 coverage-summary 一致
  测后 git status --short       → 空（工作区干净）
```

> 主代理复跑（写完本报告并登记 docs/README.md 后，2026-12-27）：`node test/docs-consistency.js`
> → PASS（49 个套件全部注册、17 个 MCP 工具、16 个受保护段、18 个文档命令、17 个脚本引用与实现
> 一致、状态块/相对链接门禁通过）；`npm run check` → PASS syntax check: 132 files；
> `node test/all.js` → `==== SUMMARY: 52/52 passed ====`（`evaluated: 52  blocker: 0`）。

- **[事实]** 最近 30 提交 `2b5653a..337bfc2`：65 文件 +4,564/−182；8 feat / 3 fix / 5 实质 docs /
  14 changelog；`origin/master` = `7c78318`，HEAD = `337bfc2`，未 push 9 提交
  （`95fe224`、`70fd88c`、`ab19a07`、`221823a`、`f8e76da`、`09f02ad`、`03b9009`、`3ccbf49`、`337bfc2`）。
- **[事实]** 源码级交叉复核（主代理回读）：P1-1（mftscan/mftcache/drives/engine-core/test）、
  P1-2（serve/home-scan/boot/report/exec-summary）、P1-3（worker-tasks/clean/tools/serve）、
  P1-4（rules/engine-core/clean/测试反例）、P1-6（clean sizeBefore）、userassist 渲染（engine-core:916）、
  `uninstall-orphans`（engine-core:688）、`disk_explain_usage` stale（tools.js:390-400）、`disk_audit`
  note（tools.js:1141）、`rules.DEFAULTS` 字段（rules.js:14-15 vs config.js:26-27）、
  `AGENTS.md` 文档地图、`ROADMAP.md` 零依赖、`demo-report.md` 头部。
- **[事实]** 历史闭环对账：`COMPREHENSIVE-REVIEW-2026-12-22` §6.1 共 36 条（P0 1 / P1 15 / P2 14 /
  P3 6）→ 28 条已解决/基本解决、8 条部分/残留、未发现原样复发；R1–R8 全部有真实交付物。
- **[事实]** 外部调研（子代理，2026-12-27 访问）：MCP 2026-07-28 规范、arXiv:2611.02527、
  Storage Sense 文档、Ignite 2026-11-17 博客、GitHub API 星标快照、多个竞品/论文/媒体来源
  （完整列表见外部调研报告，主要来源 URL 摘要：modelcontextprotocol.io/specification/2026-07-28、
  arxiv.org/abs/2611.02527、support.microsoft.com Storage Sense、blogs.windows.com 2026-11-17、
  github.com 各仓库）。
- **[事实]** 文档与代码一致性抽查 8 处（子代理）：套件数 49+3、发布状态、工具数 17、
  CAPABILITY-MATRIX 双向门禁、BENCHMARKS 数字、SAFETY 计数一致；1 处字段名误写（CHANGELOG v0.12
  rules.DEFAULTS）、1 处登记漏检（AGENTS 未列 CASE-STUDY）、1 处版本口径提示（CHANGELOG v0.12–v0.15
  标题是未发布规划号）。

### 11.2 审查范围与方法

- 主代理：基础勘察（30 提交、docs 清单、代码规模、历史基线）、30 提交 diff 抽查（R2/R3/R4/v0.12/
  v0.13/v0.14/v0.15/CI 修复/R5/R8）、关键 P1 源码复核、历史基线阅读、报告撰写与索引登记。
- 并行子代理（只读）：架构与代码质量（lib/bin/gui/scripts；F1–F11）；测试与质量保障（门禁实测、
  测试体系、覆盖率、CI、治理；F1–F9）；产品与 UX（README/CAPABILITY/CASE-STUDY/GUI/CLI/MCP 隔离
  HOME 走查；14 项）；历史闭环对账（§6.1 36 条、R1–R8、8 处文档一致性）；外部行业调研（MCP/
  Windows 存储/AI 缓存/竞品，20 组来源）。
- 约束：只读；未修改业务代码、安全规则、发布门禁；未做真实盘扫描/删除/回收站/安装器；未 push/
  发布/审批；本报告为新增文件，未覆盖历史报告。

### 11.3 未验证与局限

- 未做注入验证复验（只读约束；只核对 CHANGELOG 声称的断言与实现真实存在、测试 diff 为新增）；
  本轮报告 P1/P2 的注入验证需在 S1/S2 实施时补做。
- 未运行真实 C 盘扫描/清理、真实回收站、管理员 MFT 读取、SMART、安装器、WebView2 真机窗口；
  MFT 边界（F6）与性能（F7/F8）为静态审查/推断，未实测注入或真实卷（4Kn/512 簇未验证）。
- 未在 GitHub 真实 runner 验证 D6 新增的安装器构建/attest 与 `DSK_TEST_REAL_DELETE=1`；
  Node 18.15 兼容性未实测；GUI 高 DPI/读屏 #9 未真人验收；`gui-e2e` 在 CI 浏览器环境的稳定性未验证。
- 外部调研部分来源为二手/搜索摘要（PyPI/npm 页被 CF 拦截）、arXiv 为预印本、star 数为单日快照；
  未查 GitHub issue/PR/CI 最近 run；未下载/运行竞品二进制。
- 未验证 `R6「其他占比 <10%」` 的真实报告数据（无真实脱敏报告提供）。

---

## 十二、反方评审与结论可信度

### 12.1 对主要结论的反方检验

| 结论 | 反方质疑 | 回应 / 残余不确定性 |
|---|---|---|
| 「内强外弱」未改善 | 分发暂停是用户决策，3★ 不代表质量 | 批评的不是 star 本身，而是项目可控的「呈现/文档/定版滞后」（README/示例/GUI 摘要、9 提交未 push）；分发决策尊重用户 |
| P1-1/P1-3/P1-6 定为 P1 是否夸大 | 缓存失效只影响性能、结果仍正确；无报告清理是边缘路径；freedBytes=0 只影响显示 | 它们是**正确性/承诺/数据真实性**层面的用户可见缺陷，且都在已发布功能的延续路径上；修复成本低、收益确定。保留 P1 但接受降级为 P2 的讨论空间；修复优先不变 |
| P1-4 规则误伤是否耸人听闻 | 需目录名恰为 `d3dscache`/`npm-cache` 且用户点一键清理 | 确实需要巧合；且移入回收站可恢复，故**不列 P0**。但规则原意是「宁缺勿误」，无位置锚 + 标准 Edge 漏判说明规则测试维度不足，必须修 |
| GUI execSummary 结论是否误读 | 可能某处我没找全 | 三条链路（boot / scan status / reloadReport）与渲染条件（`opts.execSummary`）均已核对；仍建议 S1 用真实浏览器断言确认 |
| 外部调研能否支撑战略判断 | 二手来源、预印本、竞品数字可能偏差 | 外部调研只作方向参考与风险提示，不作唯一依据；本地证据（案例、代码、测试）是主依据 |
| 为什么不重构巨型文件 | 1526/1337/1030 行确实是债 | 本轮不建议大重构（风险/产出比低）；只建议抽取共享 clean/scan 编排（直接解决 F2/F3/F9）并与 plan 模型一起做 |
| R6 判为「收益有限」是否偏颇 | 建了可复用脚本 + 123 条规则 | 工具与流程有价值；「有限」指未用真实报告验证目标且不触及案例 30 GB 大头。保留为可复用资产，不作为核心优先 |
| 为什么合并 v0.12–v0.15 发布 | 已有 4 个 CHANGELOG 标题可能想分开发 | 合并可减少发布风险与版本管理成本；若用户偏好分开发，按序 0.12→0.15 也可，但需同步改标题/package/发布清单（S4 决策点） |

### 12.2 结论可信度分级

| 结论 | 可信度 | 依据 / 局限 |
|---|---|---|
| 三道门禁结果、套件数、覆盖率、规模数字 | **高** | 子代理实测输出；主代理提交前复跑核对（见文末注） |
| 历史闭环 36 条/28 解决/8 部分、R1–R8 验收 | **高**（静态） | 文档+代码/文件核对；未重跑全部测试与注入 |
| P1-1/P1-2/P1-3/P1-4/P1-6（源码级缺陷） | **高** | 主代理回读源码/行号；P1-2 未实跑浏览器但三条链路完整 |
| 架构/性能/边界静态发现（F4/F6/F7/F8/F9/F10/F11） | **中** | 源码审计 + 少量纯函数验证；未实测/未注入 |
| 外部环境/竞品/论文结论 | **中–低** | 官方 spec/博客与 GitHub API 高；二手/摘要/预印本需打折 |
| 「内强外弱」与路线推荐 | **中** | 基于事实的判断；依赖用户对分发/发布决策与后续采用 |
| 未验证项清单（CI runner、Node18、#9、真实环境） | **高**（即「未验证」本身确定） | 仓库内无执行证据 |

---

## 附录 A：最后请直接告诉我（11 问直接回答）

1. **这个项目目前到底做得怎么样？**
   工程质量很好：测试 52/52、覆盖率 82.83%、安全叙事与注入验证文化扎实，真实 C 盘案例也能立刻
   变成 v0.12–v0.15 四个版本。但这两天的新代码里出了 5 个接线/边界级 P1（MFT 缓存命中失效、
   GUI 摘要不显示、无报告清空回收站在 MCP/GUI 失败、规则可能误伤项目目录、全盘 scan 仍跑不完），
   而且 9 个提交没 push、4 个版本没定版。一句话：**内强外弱，刚跑得快但没收口。**

2. **最值得肯定和保留的是什么？**
   安全模型（默认 dry-run、一次性 confirmToken、会话路径账本、guard 单源、回收站、审计、回滚）、
   测试隔离与「把缺陷放回去必须变红」的注入验证文化、三面薄壳 + 能力矩阵双向门禁、诚实的不确定性
   表达（无数据 ≠ 未使用、MFT 只做概览、失败不粉饰）、以及「真实案例 → 产品版本」的闭环。

3. **最大的问题和隐患是什么？**
   ① 刚做的 v0.12–v0.15 有 5 个用户能碰到的 P1 缺陷（见上），且现有 52/52 测试全绿没抓到；
   ② 「文档/CHANGELOG 比实现乐观」的毛病复发（GUI 摘要声称做了没接线、字段名写错、漏登记）；
   ③ 真实大 C 盘全盘 scan 30+ 分钟的痛点还没解决；④ 所有改进停在本地，用户拿不到。

4. **过去有哪些事情做得不好？**
   12-26 一天做完 R1–R8、12-27 几小时做完 v0.12–v0.15——冲刺速度超过验证与呈现速度；新规则只测
   了少量反例就宣布「宁缺勿误」；GUI 摘要只写了纯函数测试，没测接口到页面的链路；修缓存改了
   `driveKey` 却没对齐传参；文档更新留下字段名/登记/链接几处小错；`ROADMAP.md` 零依赖这种旧话
   一直没改。

5. **有哪些我自己可能还没有意识到的问题？**
   - GUI 的「可执行摘要」从 V10 起就没显示过（三条路径都断了）；
   - 没有扫描报告时，MCP/GUI 清空回收站会失败（CLI 正常）——三面契约不一致；
   - 引擎的 MFT 缓存命中因为 `C:\` vs `C:` 永远失败，等于白缓存；
   - `D:\projects\d3dscache`、`...\appdata\npm-cache` 这类目录会被当成垃圾候选；
   - 清理目录型 junk-temp 时 `freedBytes` 会是 0；`uninstall-orphans` 永远是一条空建议；
   - 报告里 userassist 命中的程序被写成「无记录」；`disk_explain_usage` 不认 `old-files`；
   - `ci-workflow` 测试本身可以被 `continue-on-error` 绕过；Node 18.15 从没在 CI 跑过；
   - 9 个提交未 push、README 最新复盘链接还在 12-21、demo 报告还是 8 月的。

6. **哪些事情早就应该完成却一直没有完成？**
   高 DPI/读屏 #9 真人验收；WinGet PR / 代码签名 / 截图（在分发暂停下可以只做本地准备，但一直没
   推进到可发状态）；用真实报告实测「其他 <10%」；Node 18.15 CI 验证；真实 GitHub runner 验证；
   全盘扫描性能；README/示例/截图刷新；v0.12–v0.15 定版。上一轮路线图里「B 发布与采用」的
   外部部分一直停在用户决策前，但本地呈现部分本该先做。

7. **哪些工作可以停止，避免继续浪费资源？**
   停止在新功能上加版本（直到 P1 修完 + 呈现收口 + 定版）；停止用纯函数测试/文本锁替代端到端
   断言；停止在巨型模块和三处 i18n 上继续堆；不做 macOS 跨平台、不做一键基础清理/系统体检/注册表
   清理/隐私擦除、不做无人值守按年龄自动删除、不下载竞品二进制、不追 czkawka 的工具广度。

8. **如果只能解决三个问题，你会选择哪三个？**
   ① 修掉 v0.12–v0.15 的 5 个 P1（MFT drive、worker recycle-bin、GUI execSummary、目录 freedBytes、
   规则锚定/Edge）；② 把新能力真正露出来（GUI 24h 年龄 + unused-programs + ageBuckets + warnings，
   刷新 README/示例）；③ 定版 v0.12–v0.15（建议合并 v0.12.0）并走审批 push/发布——把价值送到用户。

9. **如果只能继续开发一个月，你会做什么？**
   第 1 周：S1 收口修复（5 个 P1 + 回归测试 + 注入验证）+ S2 门禁/文档小修。
   第 2 周：S3 呈现与文案收口（GUI 年龄 24h、新信号露出、确认弹窗列路径、demo/README 刷新）。
   第 3 周：S4 定版准备（合并 v0.12.0、bump、Release Notes、doctor/verify）+ 启动 M1（plan/500 项
   续跑）的最小版。
   第 4 周：M1 完成 + M2 的 MFT 快速可清理报告设计/只读原型；月底停下请求用户批准 push/发布。

10. **如果继续发展一年，你希望它成为一个什么样的产品？**
    Windows 上「最可信、可解释、可逆、AI 可调用」的磁盘清理与分析工具：服务端强制确认 + 审计 +
    回收站 + 回滚的 MCP 安全代理标杆，加上按年龄/使用证据的保守智能清理、MFT 深度分析和清理收据；
    小而精、外部能验证其安全性，而不是又一个功能堆叠的一键清理器。

11. **从明天开始，第一件最值得做的事情是什么？**
    先修两条「安全性/正确性」最明确、改动最小的：**统一 MFT 的 drive 规范化（P1-1）** 和
    **worker 允许无报告清空回收站（P1-3）**，各自补回归测试并做注入验证；紧接着修 **GUI
    execSummary 接线（P1-2）** 与 **规则位置锚 + Edge（P1-4）**、**目录 freedBytes（P1-6）**。
    把 v0.12–v0.15 的收口做完，再开新功能。

---

*本报告为 2026-12-27 新增快照，不覆盖任何历史复盘；所有实测数字与源码行号以当时 HEAD `337bfc2`
为准。下一轮复盘请以 [`docs/README.md` 的文档地图](README.md) 中最新快照为基线。*

