# disk-clean-cli 综合复盘、健康度审计与未来战略规划（2026-12-22）

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-22
>
> 范围：基线 `master` = `72af654`（2026-12-22）；最近 30 次提交 `b1c87c8`..`72af654`；
> 纵向对比 `RETROSPECTIVE-2026-12-21.md`、`RETROSPECTIVE-2026-12-21-POST-RELEASE.md`、
> `DIRECTION-REVIEW-2026-12-12.md` 三份历史基线。
> 方法：主代理全量取证（git diff、源码与文档逐项核对、实际运行验证）+ 四个只读子代理并行审计
> （架构与代码 / 测试与质量 / 产品与 UX / 治理与发布）+ 主代理逐条复核关键结论。
> 标注约定：**[事实]** 本轮直接实测或代码/文档可证 ｜ **[推断]** 基于事实的判断 ｜
> **[建议]** 行动意见。未验证项集中在第十一节，不当作事实使用。
> 红线：本轮未执行任何发布、审批、push、tag、npm、WinGet 外发动作；未触碰真实 `~/.disk-clean`
> 与用户文件；未修改 `lib/guard.js` 安全规则或发布门禁。本报告为新增文件，不覆盖任何历史报告。

---

## 一、执行摘要

1. **[事实] 发布后的 26 小时是项目历史上强度最高的一次迭代**：自 tag `v0.9.0`（`5af7f1a`，12-21 12:04Z）
   起，`master` 新增 **26 个提交、135 个文件、+11,844/-1,822 行**；仓库累计 181 次提交。
   当前工作区干净，`origin/master` 与本地同步。
2. **[事实] 上一轮复盘（POST-RELEASE）的 14 项技术债 T-01..T-14 中 13 项已闭环或实质闭环**，
   仅 T-13（本地残留目录/旧安装器）仍留待人工确认清理。DIRECTION-REVIEW 的 P0/P1/P2 技术建议
   （MCP 安全协议、MFT 默认化、相似图片、增量缓存、跨卷报告、问题文件、英文 CLI）全部落地，
   未完成的只剩"分发与信任"类（WinGet PR、截图、代码签名）与 SAFETY.md。
3. **[事实] 关键工程能力已从"有测试"升级为"可证明"**：本轮实测 `npm run check` 113 文件通过；
   `node test/all.js` **44/44**（42 套件 + 2 个隔离自检），含真实无头浏览器 E2E、MFT 合成 NTFS
   镜像套件、4 进程状态并发套件；`coverage:check` **78.60% ≥ 76%**；`node scripts/mcp-e2e.js` PASS
   （服务端自报 17 个工具，stdout 纯协议 22 行、0 非协议行）。
4. **[事实] 发现 1 个当前 HEAD 仍然存在的 P0 正确性缺陷（本轮审计的独立发现）**：
   MCP `disk_dedup cmd=hardlink` 的**确认执行成功路径**在 `lib/mcp/tools.js:750` 引用未声明的
   `results`（`results: results.slice(0, MAX_LIST)`），硬链接已经真实建立后抛
   `ReferenceError: results is not defined`，客户端收到 `isError` 而不是结果。该 bug 由
   `446969e`（R3 把合并搬进子进程）引入：旧代码有 `const results = dedup.hardlinkGroupsPersisting(...)`，
   重构改成了 `taskRes`，这一行漏改。`test/mcp-protocol.js` A6（:314-338）只测 dry-run、
   内容不一致拒绝、无 token 拒绝，**没有测确认成功路径**，所以 44/44 全绿也没抓到。
5. **[事实] "mutating 任务不可硬杀"的承诺在两个真实出口上被破坏**：
   `lib/serve.js:822` 的 `shutdown()` 调用的是 `taskRunner.killActiveSync()`（杀全部活动任务，
   含 mutating），而 `lib/task-runner.js:220` 专门写的 `killReadOnlySync()` 只在导出里躺着没被使用；
   GUI 关窗走 `gui/shell/Program.cs:158` 的 `EngineProc.Kill(entireProcessTree: true)`。
   与 `CHANGELOG.md:42`「serve shutdown 对只读任务立即终止、mutating 任务保留」直接矛盾。
6. **[事实] 12-22 一天内发生三次"改一处、漏相邻处"的自伤回归**：`946efc3`（发布状态重构）使
   `dev.js doctor` 的 `currentVersion` 未定义 → `ced0b21` 修复（1 行）；`446969e` 给 `similar`
   任务加进度回调时漏改 `run(args)` 签名 → `80e31c5` 修复（`ctx` ReferenceError，每 200 张图触发）；
   `446969e` 把 hardlink 执行搬进子进程后改名 `taskRes` 却把 `results.slice` 留在返回值里 →
   **至今未修**（上述 P0）。三次都是重构迁移变量名/参数表时未 grep 全部引用点。
7. **[事实] "文档与已发布资产一致"出现新变体复发**：README（中英）的「v0.9.0 更新内容」写
   **17 个 MCP 工具**并列出了 `disk_oddities`、`disk_job`，顶部语言声明写"CLI 双语"；而
   tag `v0.9.0` 实际只有 **15 个工具**、CLI 仅中文（`git show v0.9.0:README.md` 自己写着
   "not in this release"）。同一份 README 在 `:145` 又写 "For the 15-tool ... contract use the
   v0.9.0 Release exe"，与 `:21` 的 17 工具自相矛盾。
8. **[事实] 散文里的计数漂移同时复发六处**：`docs/CAPABILITY-MATRIX.md:68` 写"16 个工具"、
   `lib/mcp/tools.js:2` 注释写 16；`docs/RELEASE-PLAYBOOK.md:139,624` 与
   `skills/release-sop/SKILL.md:26,100` 写"15 个工具"；`docs/RELEASE-PLAYBOOK.md:329` 写"高级
   9 Tab"（实际 10）；`:529-530` 写覆盖率 67%（实际 76%）；`skills/gui-development/SKILL.md:28`
   写 index.html 加载 14 个 JS（实际 15）。这些文档都是 AGENTS.md 指定的"现行依据"，
   `release-sop` 的发布检查清单甚至按 15 个工具验收。
9. **[事实] 发布链存在"重发旧版本覆盖资产"的缺口**：`scripts/publish-release.ps1:256-272` 只检查
   tag 存在、不校验 tag commit == HEAD；`:288` 对已存在 Release 直接继续；`:393` 用 `--clobber`
   覆盖资产；`scripts/release-docs.js:222-224` 对已发布指南直接 PASS。当前本地 `dist` 的引擎
   自述 `0.9.0+72af654`，而 tag `v0.9.0` 是 `5af7f1a`——若在 HEAD 上拿一份新审批重跑 0.9.0，
   会把 26 个后发提交的构建覆盖到 v0.9.0 资产上，而 tag 仍指向旧 commit。
10. **[事实] 治理/发布侧另有四处缺口**：`scripts/approval.js:132-161` 存在未文档化的第三渠道
    `--session`（`docs/WHARF-APPROVAL.md` 只写"两种签发方式"）；CI 只 attest 引擎 exe，
    `publish-release.ps1:333-355` 的指纹只校验引擎、安装器只做存在性检查；
    `test/ci-workflow.js:131-138` 只断言 4 个必需步骤（npm ci/audit/白名单/build/fingerprint
    不在断言内）；`docs/RELEASE-STATUS.json` 只读不写（publish-release / bump-version 不回填）。
11. **[事实] 版本与发布节奏严重落后于开发节奏**：`package.json`/`lib/version.js`/
    `docs/RELEASE-STATUS.json` 仍为 `0.9.0`；12-22 新增的约 1.2 万行代码全部堆在
    CHANGELOG `[Unreleased]` 下，没有任何版本号 bump 或发布计划。npm 仍为 0.7.1（落后三个版本）。
12. **[事实] 采用度没有改善**：GitHub 仓库 3 star / 0 fork；open 项 2 个但**均为 Dependabot
    依赖 PR**（#6、#7），没有一条真实用户反馈（`gh api`，2026-12-22）。
    同期 czkawka 36,466 star（10 天 +401）、bleachbit 7,854（+101）、dua 6,603（-65）。
    MCP 细分赛道的新秀仍是 0–2 star（cleanmcp 0、Agentdisk 2），赛道没有头部。
13. **[推断] 项目当前的主要矛盾已经不是"能力不够"或"底座不稳"，而是"验证与发布的节奏跟不上
    开发的速度"**：一天内近半个代码库规模的新增代码，没有任何一个外部用户能拿到；文档开始
    领先于已发布资产；发布检查清单里的数字已经过期；而且高强度重构当天留下的 3 个回归中
    还有 1 个（P0）没被发现。继续以当前速度堆能力，边际收益在下降。
14. **[建议] 下一步优先级应是"先修 P0 与发布门禁缺口 → 发布一次 0.10.0 → 让文档与资产重新
    对齐 → 再走采用路径"**：先修 §6 的 P0-1 与 P1-1..P1-5，再发布 0.10.0，再按 §10 路线图推进。
    具体取舍见第九、十节。

---

## 二、项目现状与整体评估

### 2.1 初衷、用户与长期目标

- **[事实]** 项目定位（`README.md`、`ROADMAP.md:7-10`）：Windows 磁盘清理与分析工具，
  以"扫描 → 分类 → 建议 → 安全清理/整理"为主线，差异化在 Windows 深度
  （硬链接合并去重、MFT 直读、目录整理 + 快捷方式修复）与安全设计（dry-run、受保护路径、
  两阶段 token、审计、回滚）。
- **[事实]** 目标用户：Windows 个人用户（磁盘紧张、重复文件多）与 AI 客户端
  （通过 MCP 让代理安全地分析/清理磁盘）。
- **[事实]** 长期目标：可发布 GitHub/npm 的开源工具 + 标准 MCP 能力面（`ROADMAP.md:7-10`）。
- **[推断]** 真正的长期价值不在"又一个清理器"，而在"Windows 深度 + 可审计安全模型 + 三面同源"
  这一组合；这一点与 12-12 DIRECTION-REVIEW 的判断一致，且 12-22 的工作继续强化了它。

### 2.2 当前阶段与规模（实测）

| 维度 | 数值 | 证据 |
|---|---|---|
| 仓库提交数 | 181 | `git rev-list --count HEAD` |
| 上次复盘以来 | 38 提交 / 141 文件 / +13,821/−1,783 | `git diff --shortstat 452b867..HEAD` |
| 自 v0.9.0 起（26 小时） | 26 提交 / 135 文件 / +11,844/−1,822 | `git diff --shortstat v0.9.0..HEAD` |
| 引擎与脚本 | 14,915 行（lib/bin/scripts） | `find lib bin scripts -name "*.js" \| xargs wc -l` |
| GUI 前端 | 2,992 行（gui/web） | 同上 |
| 测试 | 9,555 行（test/） | 同上 |
| 文档 | 6,105 行（docs/*.md） | 同上 |
| 语法门禁 | 113 文件通过 | `npm run check` |
| 全量测试 | 44/44（42 套件 + 2 自检） | `node test/all.js` |
| 覆盖率 | 78.60%（8842/11250 行），阈值 76% | `node scripts/coverage.js --check --quiet` |
| MCP 工具 | 17（HEAD）/ 15（tag v0.9.0） | `grep -c "name: 'disk_" lib/mcp/tools.js` |
| GUI 视图 | 首页 + 10 个高级 Tab | `gui/web/index.html` |
| 运行期依赖 | 2 个纯 JS（jpeg-js、pngjs） | `package.json` |
| 分发 | GitHub v0.9.0 已发布；npm 0.7.1；WinGet 待 PR | `docs/RELEASE-STATUS.json` |

### 2.3 已经实现 / 已经验证 / 真正产生价值

| 层级 | 内容 | 判断依据 |
|---|---|---|
| 已实现 | 27+ 条能力 × CLI/MCP/GUI 三面（`docs/CAPABILITY-MATRIX.md` §1） | 矩阵双向门禁 + 本轮测试 |
| 已实现但未发布 | 12-22 的全部迭代（MFT USN 缓存、问题文件、跨卷报告、英文 CLI、MCP 进度/取消、GUI E2E 等） | 全部在 `[Unreleased]`；tag v0.9.0 不含 |
| 已验证 | 安全闸门、两阶段 token、状态并发、任务隔离、GUI 关键路径、MFT 全量 vs 增量等价 | 套件实测 44/44；注入验证记录见各版本 CHANGELOG |
| 真正产生价值（对外） | v0.9.0 下载物（15 工具、MFT 概览、相似图片） | GitHub Release 6 资产；3 star 说明使用规模很小 |
| 真正产生价值（对内） | 工程可信度：每次改动能被 44 项检查与覆盖率门禁兜住 | 本轮 26 小时 1.2 万行的改动仍保持全绿 |

### 2.4 目标漂移 / 范围膨胀 / 资源错配

- **[事实]** 不存在目标漂移：12-22 的每个版本都能映射到历史复盘或 DIRECTION-REVIEW 的待办
  （V1↔T-03、V2↔T-07、V3↔T-04/05/06/08/11/12、V4↔T-10/14、F↔P1/P2、R↔T-02/03、L↔P1-6）。
- **[推断] 存在"节奏性范围膨胀"**：一天内把方向复盘的全部技术建议做完，远超正常发布周期；
  结果是验证（测试/文档/发布）只能追着代码跑。这不是方向错误，是**排程错误**。
- **[事实]** 资源（单维护者 + AI 代理）高度集中在工程质量；分发与展示（截图、WinGet PR、
  README 首页卖点）长期低投入，与"被采用"的目标不匹配。

### 2.5 当前最大的瓶颈与不确定性

| 类型 | 内容 | 证据 |
|---|---|---|
| 瓶颈 1 | 发布节奏：1.2 万行已验证改动无法到达用户 | tag/版本号停在 0.9.0；`[Unreleased]` 积累 |
| 瓶颈 2 | 文档可信度：已发布版本的描述被未发布内容污染 | README 17 工具 vs v0.9.0 15 工具 |
| 瓶颈 3 | 采用：3 star、无外部贡献者、0 fork、0 条用户反馈（open 项均为 Dependabot PR） | `gh api` 2026-12-22 |
| 不确定性 | 12-22 大改动的真实环境表现（真实 MFT 增量、真实回收站、真实安装器） | 多数只在隔离/合成环境验证 |
| 不确定性 | 用户暂停 npm/WinGet 的持续时间与恢复条件 | 属用户决策，不在仓库内 |

### 2.6 健康度评分（主观，口径：10 = 成熟商业产品，7 = 优秀个人项目，5 = 合格，3 = 原型）

| 维度 | 评分 | 依据 | 置信度 |
|---|---|---|---|
| 安全设计 | 8.5 | guard 单源 + 归一化 + 两阶段 token + 注入验证；但 mutating 硬杀承诺被 shutdown/GUI 破坏、dedup PowerShell 回退有注入面、审批第三渠道未文档化 | 高 |
| 测试与验证 | 8.0 | 44 项全绿、真实浏览器 E2E、状态并发回归；5 项注入均变红；但存在注释可绕过的注册门禁、成功路径缺口（hardlink）、recyclebin.restore 无行为测试 | 高 |
| 代码质量 | 7.5 | 三面薄壳、单源治理、错误契约；P0 回归（`results` 未定义）、引擎单例、注释滞后 | 中高 |
| 架构 | 7.0 | 分层清晰；状态锁/任务隔离较复杂且 shutdown 语义不一致；引擎可重入未解 | 中高 |
| 发布可信度 | 5.5 | 审批/指纹/attestation 有；但可重发旧版本覆盖资产、安装器不绑定指纹/attestation、CI 必需步骤只断言 4 项、RELEASE-STATUS 无写回 | 高 |
| 产品/UX | 6.0 | 能力全、E2E 可证；历史报告与执行对象不一致、清理确认不列路径、进度恒 20%、跨卷金额高估、任务导向入口弱 | 中 |
| 文档一致性 | 5.5 | 状态块/链接/发布源门禁有效；README 17↔15 自相矛盾，散文六处数字过期 | 高 |
| 分发与采用 | 3.0 | GitHub 有发布；npm 落后、WinGet 未提、3 star、0 用户反馈 | 高 |
| 可持续性 | 7.0 | 单人 + AI 的效率很高；但知识集中在少数文档与门禁中 | 中 |

**[推断]** 内部工程维度平均约 8 分，外部（分发/采用）3 分——**这是一张"内强外弱"的健康度画像**，
也是第九节推荐"先 B 后 A"的量化依据。

---

## 三、最近 30 次提交复盘

### 3.1 区间与总览

- **[事实]** 区间：`b1c87c8`（2026-12-21）.. `72af654`（2026-12-22），30 条。
- **[事实]** 类型分布：`feat` 9、`fix` 5、`chore` 3、`docs` 13。其中 8 条是"版本完成后单独补
  CHANGELOG"的 docs 提交（`I3` 门禁驱动），4 条是版本收尾/发布文档。
- **[事实]** 提交粒度呈"按版本成组"：每个主题（V1/V2/V3/V4/F/R/L）由 1 个大的 feat/fix 提交 +
  1 个 docs(changelog) 提交组成；单条最大 `4e92652`（8 文件 +1,486 行）。
- **[事实]** 高频修改文件：`CHANGELOG.md` 12 次、`README*.md` 各 11 次、`test/all.js` 8 次、
  `lib/mcp/tools.js` 8 次、`lib/serve.js` 7 次、`bin/disk-clean.js` 7 次——三面同步与文档同步
  是主要工作面，也解释了为什么每次加能力都会带动大量"非功能"改动。

### 3.2 逐条复盘

| # | commit | 日期 | 目标 | 实际变化 | 价值 | 遗留 / 问题 |
|---|---|---|---|---|---|---|
| 1 | `b1c87c8` | 12-21 | CI 构建证明 | engine attestation + workflow 门禁断言（4 文件） | 中：供应链可信度 | attestation 只覆盖 CI 产物，本地发布产物仍靠指纹 |
| 2 | `705e11f` | 12-21 | WinGet 工具链 | 清单同步/校验工具（7 文件 +323） | 低（当前）：PR 未提、分发暂停，工具闲置 | 待人工提 PR |
| 3 | `f0ad003` | 12-21 | 发布文档收口 | 把发布后工作并入 0.9.0 文档 | 低 | — |
| 4 | `5af7f1a` | 12-21 | v0.9.0 指南刷新 | 生成基线（tag 指向此提交） | 中 | — |
| 5 | `de3deb3` | 12-21 | 已发布指南定性 | 视为历史快照 | 低 | — |
| 6 | `60a837c` | 12-21 | 发布记录 + WinGet 0.9.0 | 11 文件 | 中 | — |
| 7 | `edf34e3` | 12-21 | 发布后审计整改 | 63 文件 +2,202/−671：覆盖率统计器、guard 归一化、organize 云同步、hardlink 内容校验、空 roots、取消链路、候选单源、CLI 参数、GUI 误报 | **最高**：把安全与正确性从"声明"变成"可证明" | 修复面极宽，单提交难审；已由 6 项注入验证兜底 |
| 8 | `2812449` | 12-21 | 复盘落盘 | 报告 + `[Unreleased]` | 中 | — |
| 9 | `14397d6` | 12-22 | 状态并发 | `lib/statefile.js` + 7 类状态文件接入 + 4 进程回归套件（13 文件 +1,092） | **高**：T-02 闭环，多进程丢更新有真实回归测试 | 锁本身复杂（超时/过期/重入/heartbeat），需持续关注 |
| 10 | `8095e14` | 12-22 | serve 覆盖率与 HTTP 契约 | 进程内启动采集 + Host/405/timing-safe/body 校验（4 文件 +258） | 高：最大门禁盲区关闭 | — |
| 11 | `a25018c` | 12-22 | GUI 全量 i18n | 333 键 + 错误态/焦点/AX（18 文件 +1,021） | 高：T-07 主体 | — |
| 12 | `52ed5f4` | 12-22 | 迭代记录 | 文档 | 低 | — |
| 13 | `549c245` | 12-22 | 只读长任务隔离 | `worker-tasks`/`task-runner` + serve/MCP 接线 + `disk_job`（15 文件 +904） | 高：T-03 主体 | `similar` 任务签名缺陷自此潜伏（#24 才修） |
| 14 | `357dc61` | 12-22 | 迭代记录 | 文档 | 低 | — |
| 15 | `81fd120` | 12-22 | 真实浏览器 E2E | 零依赖 CDP + gui-e2e + a11y 修复（16 文件 +1,008） | **高**：GUI 从"静态锁"升级为"真实操作" | 依赖本机 Edge/Chrome；找不到浏览器时 fail-loud（设计选择） |
| 16 | `6b43c41` | 12-22 | 迭代记录 | 文档 | 低 | — |
| 17 | `b7c683a` | 12-22 | Windows 深度缺口 | MFT 完整路径、回收站严格解析、config 警告、CLI 预览默认、similar 上限（22 文件 +705） | **高**：T-04/05/06/08/11/12 闭环 | — |
| 18 | `3f69bd7` | 12-22 | 迭代记录 | 文档 | 低 | — |
| 19 | `946efc3` | 12-22 | 发布工具链 | sync-winget 原子+回滚、release-docs fail-closed、RELEASE-STATUS 单源、docs 状态块/链接门禁、fmtBytes 单源、MCP 分页（50 文件 +845） | **高**：T-10/14 + 文档债 | 引入 doctor `currentVersion` 崩溃（#21 修） |
| 20 | `0f49341` | 12-22 | 迭代记录 | 文档 | 低 | — |
| 21 | `ced0b21` | 12-22 | 修回归 | doctor 恢复 `currentVersion`（1 行） | 修复必需 | 回归由 #19 引入 |
| 22 | `f374052` | 12-22 | 引擎根校验/串行 | 不存在根 exit 1 不写报告；engine 层 promise 链串行（2 文件 +92） | **高**：真实环境验证发现的假成功 | 只在 walk 前 stat，网络根可能慢（可接受） |
| 23 | `711bdff` | 12-22 | 迭代记录 | 文档 | 低 | — |
| 24 | `446969e` | 12-22 | 可靠性/R3-R6 | mutating 任务隔离、MCP progress/cancel、MFT 目录聚合修正（20 文件 +617） | 高：写操作不可硬杀语义 + AI 客户端体验 | 引入 `similar` ctx ReferenceError（#29 修） |
| 25 | `301c17a` | 12-22 | 迭代记录 | 文档 | 低 | — |
| 26 | `99314b6` | 12-22 | 功能批量 | 跨卷重复、oddities、分类小修、英文 CLI（28 文件 +1,344） | 高：DIRECTION P1/P2 多项 | 手写"17 个工具/10 Tab"未同步全部文档（见 §6） |
| 27 | `1edaa86` | 12-22 | 迭代记录 | 文档 | 低 | — |
| 28 | `4e92652` | 12-22 | MFT 增量缓存 | `lib/usn.js`/`lib/mftcache.js` + 合成镜像套件（8 文件 +1,486） | **最高（差异化）**：真实 2.4M 记录实测，全量 15.1–15.3s vs 增量 10.9–11.4s | 活跃卷上"命中"极难出现（11s 内 17–47 条 USN 变更），常见路径是增量；首次多付 2.5–3s |
| 29 | `80e31c5` | 12-22 | 缓存三面暴露 | `--refresh`/`refresh:true`/GUI 复选框 + 修 ctx 缺陷（13 文件 +101） | 中高 | 缺陷修复被夹带在同提交，可读性一般 |
| 30 | `72af654` | 12-22 | 版本记录 | CHANGELOG | 低 | — |

### 3.3 主题聚合与投入产出

| 主题 | 提交 | 规模 | 投入产出判断 |
|---|---|---|---|
| 安全/正确性整改 | #7 | 63 文件 +2,202 | **最高**（直接消除真实绕过与假成功） |
| 状态与执行架构 | #9、#13、#24、#22 | 约 +2,700 | 高（为后续所有功能兜底） |
| 工程可验证性 | #10、#15、#19、#21 | 约 +2,100 | 高（把"信任"变成机器证据） |
| Windows 深度补强 | #17、#28、#29 | 约 +2,200 | 高（差异化护城河） |
| 功能广度 | #26 | 28 文件 +1,344 | 中高（补齐 DIRECTION 清单，但稀释发布焦点） |
| 发布/分发工具 | #1、#2、#19 部分 | 约 +400 | 低-中（分发暂停，工具闲置） |
| 纯文档/记录 | 13 条 | 小 | 必要但应批量（每次版本一个 CHANGELOG 提交是门禁驱动的仪式） |

### 3.4 返工与回归（事实）

| 回归 | 引入 | 暴露 | 潜伏时间 | 为什么没被当场抓到 |
|---|---|---|---|---|
| `dev.js doctor` `currentVersion` 未定义 | `946efc3`（发布状态重构） | `ced0b21`（同日，1 行） | 数小时 | doctor 不在 `test/all.js` 的自动断言里（属人工命令） |
| `similar` 任务 `ctx` ReferenceError | `446969e`（加进度回调） | `80e31c5`（同日） | 数小时 | `test/task-runner.js` 只测 `similar` 普通往返，未触发 `onProgress` 路径 |
| **MCP hardlink 确认成功路径 `results` 未定义（P0，仍在）** | `446969e`（把合并搬进子进程，变量改名 `taskRes`，漏改返回值） | 本次审计（2026-12-22） | ≥ 数小时（未修） | `test/mcp-protocol.js` A6 只测 dry-run/内容拒绝/无 token 拒绝，没有测 `confirm:true + token` 成功路径 |
| 注释与实现不符 | `446969e`（mutating 任务也进子进程） | 本轮发现 | 至今 | `lib/task-runner.js:1,17-18` 仍写"只允许只读任务…mutating 留在主进程" |

**[推断]** 三次自伤回归都不是"逻辑错误"，而是"改一处、漏一处"的相邻位置遗漏（变量改名/参数表
变化后未 grep 全部引用点）。当前门禁对"新路径是否被测试覆盖"的防线弱于"旧路径是否被破坏"——
`test/all.js` 的清单机制防住了"忘记注册"，但防不住"注册了却只测普通路径"。

### 3.5 30 次提交让项目距离目标近了多少

- **技术目标（能力 × 安全 × 可验证）**：明显更近。上一轮复盘列出的 14 项技术债关闭 13 项，
  DIRECTION-REVIEW 技术建议全部落地。
- **产品目标（有人用、可信赖）**：没有更近。26 小时的新增能力全部不可见（未发布），
  README 与已发布资产开始不一致，采用数据（3 star）无变化。
- **一句话**：**工程进度 +1 年，发布进度 +0**。

---

## 四、专项审计

> 本节结论以主代理实测与源码复核为准；四个并行审计子代理的独立发现已按主题并入，
> 冲突项以可复现证据为准。

### 4.1 架构与技术设计

**事实**

- 三面同源成立：业务逻辑在 `lib/`（30+ 模块），CLI（`bin/disk-clean.js`）、MCP
  （`lib/mcp/`）、GUI（`gui/shell` + `lib/serve.js` + `gui/web/`）都是薄壳；
  `docs/CAPABILITY-MATRIX.md` 的"入口名双向门禁"真实运行（44/44 通过）。
- 安全单源：`lib/guard.js`（受保护路径/云同步/扫描根归属）、`lib/clean.js`（清理白名单）、
  `lib/mcp/token.js`（两阶段 token）、`lib/statefile.js`（状态锁）、`lib/release-status.js`
  （发布状态）各自只有一处实现。
- 12-22 的架构增量方向正确：把"长任务"隔离到子进程（`task-runner`/`worker-tasks`）、
  把"状态写"收敛到事务层（`statefile`）、把"发布状态"收敛到机读源（`RELEASE-STATUS.json`）。
  三者都直接对应上一轮复盘的 T-02/T-03/T-10。

**问题与风险**

| 级别 | 问题 | 证据 | 事实/推断 | 建议 |
|---|---|---|---|---|
| P1 | **serve shutdown / GUI 关窗会硬杀 mutating 子进程**：`shutdown()` 调用 `killActiveSync()`（杀全部，含 clean/organizeApply/dedupHardlink），专门写的 `killReadOnlySync()` 未被使用；GUI 壳用 `Kill(entireProcessTree:true)`。与 CHANGELOG「mutating 任务保留」直接矛盾 | `lib/serve.js:822`、`lib/task-runner.js:220-232`、`gui/shell/Program.cs:158`、`CHANGELOG.md:42` | 事实 | shutdown 改用 `killReadOnlySync()`；GUI 关闭前查询 `activeMutatingCount()` 并提示/等待；补"shutdown 不杀 mutating"断言 |
| P1 | **dedup 的 PowerShell 回退有命令注入面**：路径经 `JSON.stringify` 拼进 `-Command` 双引号串，`$`/反引号未转义；恶意文件名（如 `$(...)`）在 `fs.linkSync` 失败走回退时可执行 | `lib/dedup.js:272-274` | 推断可达（仅回退路径 + 特制文件名） | 改 `-EncodedCommand` 或参数文件；统一所有 PowerShell 调用的转义策略（按类修） |
| P2 | `task-runner.js` 模块头注释仍写"只允许只读任务，mutating 留在主进程"，与 446969e 之后的事实不符 | `lib/task-runner.js:1,17-18` vs `lib/worker-tasks.js` 的 mutating 任务 | 事实 | 更新注释，避免后续维护者按旧模型理解取消语义 |
| P2 | `disk_job` 的 `kind` 提示与 `list().kinds` 用 `workerTasks.listKinds()`，把 5 个 mutating 任务也列出来（`start` 会拒绝，但契约泄漏） | `lib/worker-tasks.js:209`、`lib/mcp/tools.js:1135,1156`、`lib/task-runner.js:295` | 事实 | 增加 `listReadOnlyKinds()`；补测试断言 `kinds` 不含 mutating |
| P2 | `withLockSync` 没有心跳（只有异步 `withLock` 有 `utimesSync` 心跳）；同步持锁超过 `staleMs=30s` 会被 `breakStaleLock` 接管；`breakStaleLock` 的 rename→校验→归还窗口可能丢失新锁；异步锁同进程嵌套同文件会等到 LOCK_TIMEOUT | `lib/statefile.js:78-109,146-166,179-208` | 推断（窗口依赖并发时机） | sync 长临界区改异步持锁或加心跳；异步锁加可重入；过期接管用更严格的 generation 校验 |
| P2 | MFT 缓存：hit 路径 `cache.saved:true` 但未写回；incremental 仍做 O(n) `deriveResult`；`inflateRecords` `maxOutputLength` 4GB 过大；hit 未与 meta 交叉校验 | `lib/mftscan.js:523-530,621`、`lib/mftcache.js:186` | 事实/推断 | hit 改 `saved:false` 或补写；按 `meta.recordCount` 估算上限；hit 校验 summary 关键字段 |
| P2 | `parseRuns` 只解析 rec0 第一个 DATA 属性；`$MFT` 数据属性若经 ATTRIBUTE_LIST 跨记录，runlist 会截断且无告警 | `lib/mftscan.js:130-165` | 推断（需高度碎片化卷） | 解析 ATTRIBUTE_LIST 或检测截断时报错/回退 |
| P2 | 子进程协议生命周期：取消/超时 `proc.kill()` 失败无兜底 settle；AbortSignal listener 不移除；父进程崩溃残留 `dsk-task-*`；`TaskRegistry` 最多 20 个完整结果常驻内存无 TTL | `lib/task-runner.js:70-76,125-127,152-158,250-253,261-360` | 事实 | kill 后超时兜底 resolve；settle 时移除 listener；启动清理陈旧临时文件；job 结果设上限/TTL |
| P2 | 并发 `/api/scan` 无限制且共用全局 `reportFile()`：后完成覆盖先完成；失败/取消时 status 可能返回旧报告 | `lib/serve.js:93-100,146-163,234-250` | 事实 | 单并发扫描（拒绝或排队）；status 校验 provenance/roots |
| P2 | `/api/oddities`、`/api/schedule run`、dedup 的 hardlink dry-run（全量哈希）仍在主进程同步执行 | `lib/serve.js:565-586,631-637,484-486` | 事实 | 纳入 `runTask` 子进程；schedule run 走子进程或可取消 |
| P2 | organize：apply 释放 `organize-map` 锁后才做 `fixShortcuts`，快捷方式记录可能落到错误批次；rollback 读→移→更新不在同一锁内 | `lib/organize.js:147-161,186-265`、`lib/engine-core.js:1108-1114` | 推断（并发场景） | map 更新与快捷方式记录合并进同一锁；rollback 全程持锁 |
| P2 | engine/dedup 的 `pool` 在递归目录树中每层各开一组 worker，理论并发按深度相乘（CONCURRENCY=64） | `lib/engine-core.js:271,347,358-372`、`lib/dedup.js:126,136` | 推断（深层/宽树） | 改全局信号量/工作队列，不做递归嵌套池 |
| P2 | 性能热点：`topFiles` 每次插入全量 sort；oddities 每个文件 `checkDestructivePath`（realpathSync+向上探测）+ open；audit 每次 append stat；dry-run/confirm 每次对整份报告 sha256 | `lib/engine-core.js:305-306`、`lib/mftscan.js:413-414`、`lib/oddities.js:67-119`、`lib/audit.js:87-100`、`lib/mcp/tools.js:44-49` | 事实 | TopN 用最小堆；目录级 guard 校验一次；轮转按行数缓存；报告指纹按 mtime+size 缓存 |
| P2 | 扫描根是普通文件时 `statSync` 通过，walk 后返回 0 文件成功；`--dir` 同理；dedup 根为文件同样返回 0 组 | `lib/engine-core.js:945-951`、`lib/dedup.js:145-151` | 事实 | 校验 `statSync().isDirectory()`，文件根明确拒绝 |
| P2 | 引擎仍是模块级单例状态，靠 promise 链串行 + serve `withEngineLock` 双保险；共享阈值/visited/stats | `lib/engine-core.js` module-level、`lib/serve.js:80-85` | 事实 | 中期改为实例化上下文（或全入口子进程化） |
| P3 | 覆盖率只统计行，不统计分支（`branches.note` 明确未统计） | `coverage/coverage-summary.json` total.branches | 事实 | 对 guard/mftcache 这类分支密集型模块，可评估引入分支覆盖或定向注入矩阵 |
| P3 | 路径拼 `;` 传递：`roots.join(';')` 遇到含分号的路径会拆成多个根；CLI `--exclude` 尾反斜杠未归一导致排除失效 | `lib/engine-core.js:154-164`、`bin/disk-clean.js:150`、`lib/serve.js:112`、`lib/mcp/tools.js:137`、`lib/engine-core.js:231` | 事实 | 路径传递改 JSON/数组；exclude 归一化（去尾分隔符） |
| P3 | 纵深防御细节：`junk-temp` 逃生通道仅检查段名；`recyclebin.restore(keys)` 自身不校验 key 属于回收站；restore/health 的临时 ps1 无启动清理；`psDataFile` 用 `Math.random` 非 `wx` | `lib/clean.js:141-147`、`lib/recyclebin.js:194-239`、`lib/restore.js:31`、`lib/health.js:116`、`lib/engine-core.js:805` | 事实 | 逃生通道加白名单/二次确认；restore 内校验 key 前缀；临时文件统一 tmpdir 唯一名；用 `wx` |
| P3 | `lib/serve.js` 的方法表是手写声明，新增路由容易漏 methods；`capability-matrix` 从任意 `'/api/...'` 字符串提取路由，可能把文案里的路径算作实现 | `lib/serve.js` ROUTES、`test/capability-matrix.js:63-65,86-94` | 推断 | 已有 405 测试兜底；路由从 `ROUTES` 导出真实清单再断言 |

### 4.2 代码与工程质量

**事实**

- `npm run check` 113 文件通过；全量 44/44；覆盖率 78.60%（阈值 76%，每文件 ≥25%）。
- 代码重复治理有进展：`lib/format.js` 单源 `fmtBytes`（替换 7 份副本）；候选提取
  `clean.pathsFromReport` 单源；CLI 参数 `lib/cli-args.js` 单源。
- 错误契约一致："拒绝要带下一步"（CLI 的 `junk`→`junk-temp`、`scna`→`scan`；
  MCP 的 `fail(msg, hint)`）在本轮实测中仍然成立。

**问题与风险**

| 级别 | 问题 | 证据 | 事实/推断 | 建议 |
|---|---|---|---|---|
| **P0** | **MCP `disk_dedup cmd=hardlink` 确认成功路径引用未声明的 `results`**：硬链接已真实建立后抛 `ReferenceError: results is not defined`，客户端收到 `isError`（可能重试或误判），`rollbackHint` 也丢失。由 `446969e`（把合并搬进子进程、变量改名 `taskRes`）引入，**当前 HEAD 仍存在** | `lib/mcp/tools.js:750`（handler 646-792 内无 `results` 声明；`taskRes` 在 :735）；`git show 446969e^:lib/mcp/tools.js` 旧有 `const results = dedup.hardlinkGroupsPersisting(...)`；`test/mcp-protocol.js:314-338` 无确认成功用例 | 事实（本轮静态复核 + 产品审计子代理隔离复现） | 改为 `results: (taskRes.victims || []).slice(0, MAX_LIST)`（或按 `taskRes` 构造）；补 `confirm:true + token` 成功路径测试并做注入验证（放回旧行必红） |
| P1 | CLI 部分成功仍打印绿色 `✔` 并 exit 0：`clean` 的 `partial` 未消费；`organize apply` 有 `r.failed` 也打 `✔` 返回 0；`dedup hardlink` 有 fail/refused 仍打 `✔` 返回 0。MCP 把 partial 转为 `isError`，GUI 为红 toast——三面语义不一致 | `bin/disk-clean.js:521-523`（clean）、`:519-522`（organize）、`:658-661`（dedup）；对照 `lib/mcp/tools.js` partial 处理 | 事实 | partial 用黄色提示 + 非 0 退出码；统一三面语义；补 CLI partial 断言 |
| P2 | CLI 主入口覆盖率 57.2%（1025 行中 586 行），大量命令分支只在冒烟测试里被间接覆盖 | `coverage/coverage-summary.json`：`bin/disk-clean.js` 57.17% | 事实 | 不追求数字；对高风险分支（clean/organize/dedup 的确认与拒绝路径）补定向用例 |
| P2 | `scripts/*` 覆盖率低（mcp-e2e 28.7%、coverage 35.9%、release-docs 54.3%、approval 58.7%） | 同上 | 事实 | 这些多为子进程/人工入口，属可接受；但 approval/release-docs 是发布门禁，建议补失败路径单测 |
| P2 | 健康页/配额页进入即自动请求，配额页每次进入触发 `analyze()`；健康页 30s 缓存过期后可能触发 60s PowerShell——自动且打扰 | `gui/web/view-quota.js:81,85`、`gui/web/view-health.js:15` | 事实 | 改显式按钮 + 显示上次检查时间；或仅首次自动 |
| P3 | `lib/organize.js` 61.3%、`lib/recyclebin.js` 61.6%——两个写操作/系统交互模块低于平均 | 同上 | 事实 | 与"真实回收站/真实移动未自动覆盖"同源，见 §11 |
| P3 | 注释/文档滞后于实现（task-runner 头注释；v0.9.0 段落的 README） | 见 §4.1 / §6 | 事实 | 把"相邻位置"纳入提交前检查清单（见 §7） |

### 4.3 产品与功能

**事实**

- 能力面：27+ 条能力，三面矩阵骨架完整（入口名双向门禁通过）；GUI 首页 + 10 个高级 Tab
  （整理/健康/去重/相似图片/问题文件/配额/MFT/计划任务/配置/审计）。
- 12-22 新增功能都能在 DIRECTION-REVIEW 找到出处；没有发现"为做而做"的重复功能。
- **矩阵/契约与实现存在 4 处过时或半实现**（本轮子代理核对）：
  - 矩阵 §1「扫描进度反馈」MCP 列为 `—`、§2 称"tools/call 同步、协议无流式进度"——但
    `lib/mcp/server.js:52-62,110-121,134-151` 已实现 `notifications/progress` / `cancelled`；
    `disk_scan`（`lib/mcp/tools.js:127-170`）与 `disk_oddities`（:939-958）未接入；
  - `disk_job` 的 `kind` 提示与 `list().kinds` 把 5 个 mutating 任务也列出来（`start` 会拒绝）；
  - 主 `scan` 的 duplicates 建议（`lib/engine-core.js:529-542`）不携带 `volumes/crossVolume`，
    `gui/web/home-report.js:259` 的跨卷分支永不命中，主报告/HTML 无跨卷小节；
  - 矩阵 §2 写"16 个工具"、`lib/mcp/tools.js:2` 注释写 16，实际 17。
- **已实现但价值未发挥**（非缺陷，属产品选择）：
  - `disk_explain_usage` / `disk_safety_check` 只有 MCP 面；`disk_safety_check` 与执行闸门同源，
    却未在 GUI 清理确认卡/CLI 预览里展示"受保护/云同步"判定；
  - `disk_job`（后台只读任务）只对 MCP 暴露；`disk_oddities` 不在 scan 报告/HTML/schedule/disk_job；
  - 跨卷重复只出现在 dedup 的独立结果里；`oddities` 只读不进入清理建议闭环。

**问题与风险**

| 级别 | 问题 | 证据 | 事实/推断 | 建议 |
|---|---|---|---|---|
| P1 | 已发布能力与文档不一致（README 声称 17 工具，v0.9.0 实际 15；同文又写 15-tool） | 见 §6 P1-1 | 事实 | 发布 0.10.0 让描述成立，或把 README 改回 tag 事实 |
| P1 | GUI 历史报告与执行对象不一致：载入归档报告后界面显示该归档的清理卡，但点击清理/预览调用 `/api/clean`（`paths: []`），服务端读的是当前 `report.json`，无"历史视图"标识——用户看到的路径与执行对象可能不同 | `gui/web/home-report.js:319-342`、`lib/serve.js:303-320`、`test/gui-e2e.js` 只测"载入历史"未测随后点击清理 | 事实 | 历史模式显示横幅并禁用破坏性按钮；或 API 绑定报告指纹/路径 |
| P2 | 功能发现性弱：oddities/跨卷报告/缓存模式等在 GUI 有入口但缺少引导；主页"重复文件/整理建议"与"高级→去重/整理"两套流程并存 | `gui/web/index.html` 10 Tab；`gui/web/home-report.js`、`view-dedup.js` | 推断 | 首页按"症状入口"组织，高级页管细节；明确主次 |
| P2 | `disk_scan` 无法真正取消：`notifications/cancelled` 只 abort controller，handler 未读 signal；客户端不再收回复但扫描继续并占住串行队列；也无进度 | `lib/mcp/tools.js:127-170`、`lib/mcp/server.js:134-149,189-197` | 事实 | scan 走 worker + `onProgress` + cancel 文件（CLI/serve 已有机制） |
| P2 | `disk_clean` 路径 >100 时只展示前 100，但 token 绑定全部 N 条；`next` 仍要求"原样传回 type/paths"，模型照做会 token 不匹配（省略 paths 从报告重提取才可 match） | `lib/mcp/tools.js:492-510`（`pathsNote` vs `next`） | 事实 | confirm 时允许省略 paths 并在 `next` 里写明；或返回 planId/路径摘要 |
| P2 | 清空回收站不需要扫描报告，但 CLI/GUI/MCP 都在类型分支前强制要求存在报告（新用户必须先扫盘才能清空） | `bin/disk-clean.js:481-486`、`lib/serve.js:305-306`、`lib/mcp/tools.js:470-476`；`clean.validate('recycle-bin')` 本身不依赖报告 | 事实 | `recycle-bin` 跳过报告前置检查 |
| P2 | `--lang en` 中英混排超出 README 声明的边界：`lib/clean.js:187-190` dry-run note 全中文；`lib/organize.js` 目标目录名 `整理区/其他`（连创建的中文路径都变不了）；`lib/oddities.js:143` note 中文；`lib/report.js:47-57` "不到 1 分钟前"；`buildMarkdown` 硬编码中文表头/页脚；HTML 报告全中文且忽略 `--lang` | 上述 file:line；实测 `--lang en clean/organize/report/oddities` | 事实 | 明确取舍：要么把 lib 面向用户消息与 Markdown/HTML 模板纳入字典，要么在 README 写清具体边界；至少避免中文目录名 |
| P3 | `disk_job` 仅 MCP：GUI 长时间任务已由子进程隔离，但没有"后台任务"视图 | 能力矩阵 §2 已解释 | 事实 | 保持，除非有真实需求 |
| P3 | `disk_job` `status` 直接返回完整 `result`（可能很大且无分页）；`/api/oddities` 不接受 `maxFiles`（GUI 截断文案却提示可调大） | `lib/task-runner.js:274-291`、`lib/serve.js:569-586`、`gui/web/core.js:385` | 事实 | status 返回摘要/分页；serve 透传 `maxFiles` |

### 4.4 UI / UX 与交互

**事实（静态与自动化可证）**

- GUI 全量 i18n：333 对 key，`test/gui-i18n.js` 阻止新增硬编码中文/英文；语言切换重绘当前报告。
- 无障碍：模态框 `inert` + 焦点陷阱 + Esc；危险操作默认焦点在"取消"；回收站二次确认
  （未勾选时确认按钮禁用）；报告 Tab 支持方向键；`aria-live` 状态区；≥24px 点击目标；
  PerMonitorV2 DPI。
- 真实浏览器 E2E（`test/gui-e2e.js`）覆盖：启动加载报告、语言切换、盘符键盘操作 + 扫描确认、
  清理/回收站不可逆门禁、整理 0 勾选不执行、dedup/similar 内联错误、报告历史 + 焦点恢复、
  960×640@2x 布局、dialog AX 语义，并断言全程无未捕获/console 错误。
- CLI 实测：`--help` 中文/英文结构完整；错误建议可行动（`clean` 缺类型列出选项、`junk`→`junk-temp`）；
  `drives` 双语输出一致。

**问题与风险**

| 级别 | 问题 | 证据 | 事实/推断 | 建议 |
|---|---|---|---|---|
| P1 | GUI 清理二次确认**不列实际路径**：只显示 `j.note`/`estBytes`；预览与执行各自发 `paths: []`、服务端各自重新从当前报告提取——与 CLI dry-run 列路径、MCP 返回 `paths` 相比，GUI 最弱 | `gui/web/home-report.js:315-350`、`lib/serve.js:303-320` | 事实 | 确认弹窗列前 N 条路径 + 总数；预览与执行绑定同一计划/指纹 |
| P1 | GUI 扫描进度恒停在约 20%：`home-scan.js:185-187` 读 `p.totalBytes`，但 `engine-core.js:154-164` 的 `writeProgress()` 从不写 `totalBytes`，回落 `p.files ? 20 : 2`——与矩阵 §3 第 3 项"不编造百分比"自相矛盾 | `gui/web/home-scan.js:185-187`、`lib/engine-core.js:154-164` | 事实 | 改为不确定进度动画 + 已处理量/速率（与 CLI 一致） |
| P1 | GUI 去重"可释放"把跨卷组也计入（跨卷不能硬链接）：`save`/`saveBytes` 直接对全部组求和，API 已返回 `sameVolumeSaveBytes` 但前端未用；主报告 duplicates 建议组也不带 `crossVolume` 标记 | `gui/web/view-dedup.js:59,86`、`gui/web/home-report.js:201,240`、`lib/engine-core.js:529-542` | 事实 | 同卷/跨卷分开显示；跨卷组标注"仅报告"；主报告补跨卷小节 |
| P2 | 高级功能平铺 10 Tab，缺少任务导向的主路径（"我要腾空间" vs "我要查重"）；主页与高级页有两套流程（逐组 vs 全量） | `gui/web/index.html` 导航结构 | 推断（未做真实用户测试） | 首页做"三条主任务"入口；高级 Tab 保留给专家；明确主次 |
| P2 | 空态/细节不一致：无候选时清理卡显示"尚无报告，请先扫描"而非"无候选"；无盘符空态是空白网格；审计页只显示最近 100 条且无筛选/截断提示（CLI 20、MCP 分页）；配置页裸 JSON 无键说明；去重按钮文案带 `--yes`（CLI 术语进 GUI） | `gui/web/home-report.js:55`、`gui/web/view-dedup.js`、`gui/web/view-audit.js`、`gui/web/view-config.js` | 事实 | 修空态文案、筛选/分页、表单化配置、去 CLI 术语 |
| P2 | 不可逆操作（清空回收站）已有二次确认，但没有"输入确认词"级防护 | `gui-e2e.js` 回收站门禁 | 事实 | 评估是否对 recycle-bin 增加显式文字确认（与 CLI 的 `--yes` 对齐） |
| P3 | 部分错误仍为瞬态 toast（audit/config 已有内联错误，但 schedule/organize 的失败提示深度不一） | `a25018c` 记录 + 代码抽查 | 事实 | 统一"错误留在页面上并可重试"的模式 |
| P3 | 高 DPI/读屏只做了自动化可验证部分，未做真人可用性测试 | 本轮无真人测试 | 事实 | 发布前做一次 3 人 5 分钟的走查（记录任务完成率） |
| P3 | CLI `--help` 24 个命令平铺，无分组；`clean/organize --restore-point` 孤悬在 doctor 之后 | `bin/disk-clean.js:1052-1103` | 事实 | 按任务分组帮助；把 restore-point 归入对应命令选项说明 |

### 4.5 测试与质量保障

**事实**

- 42 个套件 + 2 个 runner 自检；清单固定（`test/all.js:11-54`），`docs-consistency` 反向断言
  "写了却没注册"；真实状态目录双层守卫（静态隔离检查 + 运行前后内容哈希）。
- 关键行为有真实回归：安全闸门（guard 归一化/云同步/硬链接内容/覆盖率算法）、
  两阶段 token（无 token/篡改/复用/跨会话/过期）、状态并发（4 进程 × 15 次自增）、
  任务隔离（超时/取消/mutating 不可取消）、MFT 全量 vs 增量逐字段相等 + 失效矩阵、
  回收站 v1/v2 严格解析、GUI 真实浏览器路径。
- CI（`.github/workflows/build.yml`）跑：语法、依赖审计、依赖白名单、全量套件、MCP E2E、
  覆盖率门禁、SEA 构建、指纹断言、attestation。门禁链完整。

**问题与风险**

| 级别 | 问题 | 证据 | 事实/推断 | 建议 |
|---|---|---|---|---|
| P1 | **套件注册门禁可被注释绕过**：`docs-consistency` 用正则从 `suites = [...]` 块提取所有 `'...'`，不区分 JS 注释——把新套件写成数组内注释，门禁认为已注册，`test/all.js` 实际不会运行它 | `test/docs-consistency.js:57-59`、`test/all.js:11-54` | 事实 | 真正加载/求值清单（或抽 `suites.json` 共用），或在提取前剥离注释并断言提取数 == 实际执行数 |
| P1 | **`recyclebin.restore` 零行为测试**：全套件只有 3 条源码正则契约（`restorable===false`、`isAbsoluteWindowsPath`、`System.Recycle.DeletedFrom`），没有任何调用 `restore()` 的成功/覆盖/只读/跨目录用例；`lib/recyclebin.js` 覆盖 61.6% | `test/recyclebin.js:112-120`、`lib/recyclebin.js:194` | 事实 | 用注入的 `$I/$R` 夹具补 `restore` 行为测试（目标已存在 `uniquePath`、只读拒绝、非法路径拒绝、审计写入） |
| P1 | "注册了但只测普通路径"——`similar` 进度缺陷与 hardlink 成功路径 P0 都是此类：`test/task-runner.js:81-97` 未触发 `onProgress`；`test/mcp-protocol.js:314-338` 未测 `confirm:true + token` 成功 | 见 §3.4 | 事实 | 为每个 worker 任务补"进度/取消"用例；为每个两阶段工具补"确认成功"用例；新回调必须有触发测试 |
| P2 | T1 隔离自检只对文件文本跑正则（注释里写 `_isolate` 即可通过）；运行时 `_home-guard` 只监控真实 `~/.disk-clean`，写到真实 `%LOCALAPPDATA%`/回收站不报警 | `test/all.js:66-81`（`OWN_ISOLATION` 正则）、`test/_home-guard.js:17-19` | 事实 | 自检改为执行期检查（`_isolate` 被 require 后写环境标记）；扩展 home-guard 覆盖 LOCALAPPDATA/APPDATA |
| P2 | **真实清理执行链路在 CI 永不执行**：`clean-safety` 真实回收站删除默认跳过，CI 未设 `DSK_TEST_REAL_DELETE`；自动跑到的只有 dry-run 与 0 项失败分支 | `test/clean-safety.js:13,157-164`、`.github/workflows/build.yml` | 事实 | CI 增加隔离卷/测试目录的真实回收站往返作业，或给 PowerShell runner 注入契约测试 |
| P2 | **覆盖率达标的隐性盲区**：`KEY_FILES` 未纳入 `lib/mcp/token.js`(97.2%)、`lib/dedup.js`(86.4%)、`lib/recyclebin.js`(61.6%)、`lib/restore.js`、`lib/audit.js`、`bin/disk-clean.js`(58.4%)，其余只受 25% 每文件底线保护 | `scripts/coverage.js:45-66`、`coverage/coverage-summary.json` | 事实 | 把上述模块纳入 KEY_FILES 并上调每文件底线 |
| P2 | 覆盖率未采集枚举有漏网：`untracked` 递归 `lib/`，但 `bin`/`scripts` 只扫顶层；未来 `scripts/<subdir>/*.js` 若完全未被 require，不在分母也不触发 `NOT_MEASURED_ALLOW` | `scripts/coverage.js:247-285` | 推断（代码路径确定） | `bin`/`scripts` 也递归枚举 |
| P2 | 死配置门禁按短键名 `\bkey\b` 全局匹配，同名标识符（如 `reports`）会让未接线配置误判为已接线 | `test/docs-consistency.js:419-431` | 事实 + 推断 | 按完整路径/属性链匹配，短键名白名单 |
| P2 | 多条安全断言仅测源码文本（B6 畸形 URL、B4/A7/B3/G7 等以源码字符串存在性为主） | `test/safety-gates.js:264-277,280-301,304-341` | 事实 | 为 B6/B4 补实际请求/返回契约测试 |
| P2 | GUI E2E 对破坏性接口全部 Fetch stub：`/api/clean`、`/api/organize`、`/api/dedup`、`/api/similar`、`/api/scan`、`/api/reports` 均由页面层 stub；验证的是前端请求形状与交互，不是真实后端路由语义 | `test/gui-e2e.js:85-147` | 事实 | 保留 stub 单测，另在隔离树用真实 GUI 流程跑 `/api/organize plan/apply`、`/api/clean` 并断言审计/回滚 |
| P2 | 真实 MFT/USN 与真实 SMART 路径未测（合成镜像 + 假 USN）；`i18n` 门禁可被 `\u` 转义/动态键绕过；GUI 壳与安装器无自动测试 | `test/mft-cache.js:1-7`、`test/gui-i18n.js:105-131`、`test/cli-i18n.js:37-41`、`test/_cdp.js:247-311` | 事实 | 管理员/定时任务跑真实只读卷冒烟；i18n 加运行时抽样；安装器静默安装作业 |
| P3 | `mcp-protocol` 在主机存在 `C:\TempZone\Temp` 时静默跳过 token 接受与一次性复用断言 | `test/mcp-protocol.js:477-488` | 事实 | 改用隔离临时根/合成路径令牌测试，移除环境条件分支 |
| P3 | 临时目录清理不彻底：本轮跑完残留 `dsk-test-home-*`、`dsk-fp-*`、`dsk-serve-audit.log`；`/tmp/dsk-gui-progress-*` 累计 **88 个**（serve 仅正常完成时删进度文件，异常/被杀不删）；`_isolate` 退出清理吞错 | `test/_isolate.js:51-53`、`lib/serve.js:89,110`（实测 88 个） | 事实 | serve 在异常/取消/退出也删 progress/cancel 文件；清理失败至少告警；测试结束做残留断言 |
| P3 | `gui-smoke` 使用固定端口段 19800–19950，并发跑套件可能撞端口假红；CI 先 `test/all.js` 再 `coverage:check` 重跑全量（实测 171.5s/次），workflow 注释仍写"~60s" | `test/gui-smoke.js:27,66-69`、`build.yml:99-118`、`coverage-summary.json` elapsedMs 171512 | 推断/事实 | 改 `port: 0`；CI 合并为一次带覆盖率的运行 |
| P3 | `scripts/coverage.js` 顶部用法注释仍写 67%（实际 76%）；`lineCoverage` 仅跳过 `//`/`*`/`/*` 开头行，数值为近似；`mcp-e2e` 28.7% 仅采集失败路径 | `scripts/coverage.js:20,167-176`、`coverage-summary.json` | 事实 | 修正注释；剥离注释/字符串后再计；成功路径纳入采集 |

**本轮的注入验证（子代理 B 实测：放回缺陷必须变红，全部还原并经 `cmp` 校验）**

| 门禁 | 注入方式 | 结果 |
|---|---|---|
| `safety-gates` G3 | `lib/guard.js` `normalizeLexical` 去掉 `/`→`\` 与 `path.resolve` | EXIT=1 `FAIL: G3 正斜杠受保护路径必须命中`；还原后绿 |
| `mcp-protocol` A6c | `lib/mcp/token.js:89` payload 指纹校验改 `if (false && ...)` | EXIT=1 `FAIL: A6c 新增记录后旧回滚 token 必须失效`；还原后绿 |
| `statefile` | `lib/statefile.js:312` `mutateJsonSync` 去掉 `withLockSync` | EXIT=1 `FAIL: 存活的锁未释放时子进程应 LOCK_TIMEOUT`；还原后绿 |
| `mft-cache` | `lib/mftcache.js:225` 卷序列号检查改 `if (false && ...)` | EXIT=1 `FAIL: 卷序列号变化必须失效`；还原后绿 |
| `docs-consistency` A | 新建未注册 `test/zz-inject-unregistered-audit.js` | EXIT=1 `FAIL: 这些测试文件没有注册进 test/all.js`；删除后绿 |

> 说明：审计期间并行子代理的注入操作曾短暂改写 `token.js` / `guard.js`（架构审计子代理观察到并标记为事件）。
> 这是本轮注入验证的预期窗口，不是外部事故；全部已还原，`git status` 干净，`cmp` 校验一致。

**测试体系统计（子代理 B 实测）**：42 套件 + 2 项 T1 自检 = 44 项；1338 处 `assert`（mcp-protocol 155、
cli-and-config 113、safety-gates 95 最多）；覆盖率 78.71%（8855/11250，47 个受测文件，4 个未采集登记）；
套件耗时 171.5s（含 GUI 真实浏览器 E2E）。

### 4.6 数据、运维与工程治理

**事实**

- 发布状态单一机读源已落地：`docs/RELEASE-STATUS.json` 记录 GitHub/npm/WinGet 渠道与资产
  sha256；`lib/release-status.js` 校验；`docs-consistency` C5b 与指南交叉核对；doctor、
  `sync-winget`、`winget-manifest` 均消费它。
- 发布门禁 fail-closed：`release-docs` 浅克隆/git 失败默认阻断；`sync-winget` 原子写 + 回滚 +
  写后自检；审批文件绑定 sha256/commit（`docs/WHARF-APPROVAL.md` 明确 commit 级 vs 字节级）。
- 日志与审计：`audit.jsonl` 轮转按 `auditLines` 缩放；`logs/sop-audit.jsonl` 记录 wharf 链；
  `.gitignore` 已包含 `logs/`。
- 依赖：运行期 2 个纯 JS；CI 断言白名单；`npm audit --audit-level=high`。

**问题与风险**

| 级别 | 问题 | 证据 | 事实/推断 | 建议 |
|---|---|---|---|---|
| P1 | **已发布版本可被重发并覆盖资产**：publish-release 只查 tag 存在、不校验 tag commit == HEAD；Release 已存在则继续；上传用 `--clobber`；已发布指南让 `release-docs` 直接 PASS | `scripts/publish-release.ps1:256-272,288,393`、`scripts/release-docs.js:222-224`、当前 `dist` build-info `0.9.0+72af654` vs tag `5af7f1a` | 事实 | 加"已发布版本拒绝重发"门禁；断言 build commit == tag commit == RELEASE-STATUS commit；去掉无条件 `--clobber` 或要求显式重发审批 |
| P1 | **审批存在未文档化的第三渠道 `--session`**（非交互环境可直接写审批文件）；`WHARF-APPROVAL` 仍写"两种签发方式" | `scripts/approval.js:132-161`、`docs/WHARF-APPROVAL.md:5,8,12-13` | 事实 | 在现行审批文档披露 `--session` 与风险；发布场景要求交互/码头来源 |
| P1 | **安装器未绑定指纹/attestation**：CI 只 attest 引擎 exe；`build-installer.ps1` 只在本地；发布只校验引擎指纹，安装器仅做 `Test-Path` | `.github/workflows/build.yml`（仅 attest `dist/disk-clean-win-x64.exe`）、`scripts/publish-release.ps1:330-355` | 事实 | CI 构建安装器并输出指纹，或发布前校验安装器内嵌引擎哈希；安装器补 attestation/签名 |
| P2 | **文档数字无门禁**：能力矩阵 16、PLAYBOOK 15/9 Tab/67%、skills 15、gui-development 14 JS、`lib/mcp/tools.js:2` 注释 16 | §6 P1-2；`docs/RELEASE-PLAYBOOK.md:529-530`、`skills/gui-development/SKILL.md:28` | 事实 | 删除散文计数或从实现生成；加门禁断言 |
| P2 | 已发布版本文档被未发布内容污染（README v0.9.0 段 + 语言声明，且同文 `:145` 自相矛盾） | §6 P1-1 | 事实 | 发布时冻结版本段；新增"版本段只引用 tag 内容"的检查 |
| P2 | 发布后未 bump 版本：26 个提交仍以 0.9.0 开发，README/RELEASE-STATUS 都把 0.9.0 当当前版本 | `git log v0.9.0..HEAD`（26）、`package.json` 0.9.0、`CHANGELOG.md` `[Unreleased]` | 事实 | 发布后立即 bump 下一开发版本；doctor 输出 HEAD 与 tag 距离 |
| P2 | `release-guide` 生成模板仍默认 `-PublishNpm` 并要求 `npm view == ver`，与"暂停 npm、码头 provider 不带 `-PublishNpm`"矛盾 | `scripts/dev.js:886,894`、`wharf.project.json` providers.release | 事实 | 模板参数化渠道，默认 GitHub-only；npm 作为显式开关 |
| P2 | 发布路径不跑完整文档/CHANGELOG 门禁：`publish-release` 只调 `release-docs`（状态+指南新鲜度），不跑 `test/docs-consistency.js`；I3 只在测试套件里 | `scripts/publish-release.ps1:198-207` | 事实 | 发布 preflight 调 `docs-consistency` 或把 `dev verify` 作为硬前置 |
| P2 | `RELEASE-STATUS.json` 写入无自动化：publish-release/bump-version/release-guide 都不回写；PLAYBOOK 发布后清单与 AGENTS 文档地图未列它；`case` 的 WinGet pending-pr 也未写进 AGENTS/skills 状态 | 实测 grep；`docs/RELEASE-PLAYBOOK.md:543-548`、`AGENTS.md:40-45` | 事实 | 发布成功后自动回填 JSON（tag/commit/sha/日期）并校验指南；补文档地图 |
| P2 | CI 必需步骤门禁只断言 4 个步骤（check-syntax/test/all/mcp-e2e/coverage）+ attestation；删掉 `npm ci`、`npm audit`、依赖白名单、Build exe、fingerprint 仍可能绿 | `test/ci-workflow.js:131-138`、`build.yml` 实际 19 步 | 事实 | 把关键步骤全部纳入断言，或 CI 直接跑 `dev verify` |
| P2 | `AGENTS.md` 最后校验 2026-12-21，未反映 12-22 的模块与门禁变化；文档地图未列 `RELEASE-STATUS.json` | `AGENTS.md:3,40-45` | 事实 | 更新维护元数据与模块地图 |
| P3 | 本地残留：`.dsk-e2e-ZWRvu3`（仍在）、`gui/dist` 约 **337MB**（26 个文件，0.3.0–0.9.0 旧安装器）、`wharf.project.json.bak-*`；`dist/SHA256SUMS.txt` 停在 12-21 而 exe 为 12-22；`logs/sop-audit.jsonl` 最后条目 2026-12-12 | 本轮 `ls`/`du`/`tail` | 事实 | 提供只删旧产物的人工确认清单；doctor 检查同版本产物哈希漂移 |
| P3 | README 命令表缺 `recycle list/restore`；Option D 的高级 Tab 清单漏 oddities；ROADMAP 正文仍写"零 npm 运行时依赖"（文首已标历史） | `README.md:183,251-270`、`ROADMAP.md:18` | 事实 | 一并同步（属 §6 P1-1 的同类修复） |
| P3 | 发布检查清单按"15 个工具"验收（skills） | `skills/release-sop/SKILL.md:100` | 事实 | 随 P1-2 一并修 |

### 4.7 业务领域专项（Windows 清理工具）

| 要求 | 现状 | 证据 | 判断 |
|---|---|---|---|
| 破坏性操作不可逆风险 | dry-run 默认 + `--yes`；回收站可恢复；硬链接全量内容校验；mutating 任务不可硬杀 | `test/safety-gates`、`test/clean-safety`、`task-runner` | 强 |
| 系统路径保护 | 16 段受保护路径 + 归一化 + canonical realpath + Junction/8.3 测试 | `lib/guard.js`、G3 | 强 |
| 云同步目录保护 | 全链路 `checkDestructivePath`（候选/plan/apply/rollback/引擎） | G4、organize-safety | 强 |
| 数据完整性 | 原子写 + 锁 + CAS + 回滚记录逐组持久化 | `statefile`、dedup/organize map | 强 |
| 可解释性 | 报告溯源（时间/范围）、审计日志、清理前后对比 | `report`/`audit` | 中上（缺"为什么这个文件是垃圾"的逐项解释） |
| 性能 | MFT ~8x；增量缓存真实 2.4M 记录 10.9–11.4s | 历史实测 + CHANGELOG L | 强 |
| 权限与降级 | 管理员缺失时 MFT/SMART/quota 明确提示；非 NTFS 回退 walk | 能力矩阵 §3 #4 | 强 |
| 卸载/更新 | 无自动更新；安装器无签名 | `docs/RELEASE-STATUS.json`、历史未验证 | 弱（分发暂停的下游） |

---

## 五、优势与值得保留的优秀实践

| 实践 | 证据 | 为什么值得保留 |
|---|---|---|
| 安全闸门单源 + 归一化 + canonical | `lib/guard.js`；G1–G4 | 安全规则只改一处，且能对抗路径变体 |
| 两阶段确认 token（一次性/过期/绑定 payload+报告+会话） | `lib/mcp/token.js`；mcp-protocol | 让"AI 执行破坏性操作"可审计、可预览 |
| 状态事务层（锁 + 原子写 + CAS） | `lib/statefile.js`；4 进程回归 | 多进程场景不丢更新 |
| 长任务子进程隔离 + mutating 不可硬杀（task-runner 内部实现） | `task-runner`/`worker-tasks`；⚠ shutdown/GUI 出口已被破坏（见 P1-4） | 事件循环不被阻塞，写操作不被半途杀死——但需先修 serve/GUI 两个出口 |
| 注册表式测试清单 + 隔离双层守卫 | `test/all.js`；T1 自检 | 防"写了测试却不跑"和"测试碰真实数据" |
| 注入验证文化 | 各版本 CHANGELOG 的"注入后必红"记录 | 证明门禁真的会红，而不是装饰 |
| 发布可信链（审批/指纹/attestation/回下载断言） | `publish-release.ps1`、`fingerprint.js`、CI | 下载物可对照源码修订 |
| 文档状态块 + 链接门禁 + 发布状态单源 | `docs/*.md` 头部、`docs-consistency` K/L、`RELEASE-STATUS.json` | 防"旧结论当现状" |
| 复盘格式（事实/推断/建议 + 未验证清单 + 来源） | 本文件与历史三份报告 | 结论可追溯、可反驳 |

---

## 六、问题、风险与综合债务清单

### 6.1 当前问题（按优先级）

| ID | 级别 | 问题 | 证据 | 影响 | 建议/验收 |
|---|---|---|---|---|---|
| P0-1 | **P0** | MCP `disk_dedup cmd=hardlink confirm:true` 成功路径引用未声明的 `results`，抛 `ReferenceError`。硬链接已真实建立但客户端收到 `isError`（可能重试/误判，`rollbackHint` 丢失）。由 `446969e` 把执行搬进子进程改名 `taskRes` 时漏改返回值引入 | `lib/mcp/tools.js:750`；`git show 446969e^:lib/mcp/tools.js` 旧有 `const results = dedup.hardlinkGroupsPersisting(...)`；`test/mcp-protocol.js:314-338` 无确认成功用例 | 破坏性操作的正确性：成功返回失败；数据未损坏、可回滚 | 改为从 `taskRes.victims` 构造返回；补 `confirm:true + token` 成功路径测试并做注入验证（放回旧行必红） |
| P1-1 | P1 | README（中英）的"当前能力"描述领先于已发布资产：「v0.9.0 更新内容」列出 17 工具 / `disk_job` / `disk_oddities`，顶部语言声明写"CLI 双语"；同文 `:145` 又写 "15-tool ... v0.9.0 Release exe"，自相矛盾；tag v0.9.0 实际 15 工具、CLI 仅中文 | `README.md:7,21,145`、`README.zh-CN.md:17,143` vs `git show v0.9.0:README.md`、`git show v0.9.0:lib/mcp/tools.js`（15） | 下载 v0.9.0 的用户得到错误能力预期 | 发布 0.10.0 后描述自然成立（首选）；短期不发布则改回 tag 事实。验收：对已发布 tag，README 的数字/语言能力与 `tools/list`/CLI 行为一致 |
| P1-2 | P1 | 散文计数无门禁且已漂移六处：能力矩阵/`tools.js` 注释写 16 工具；PLAYBOOK 写 15 工具、9 Tab、67%；release-sop 写 15 工具；gui-development 写 14 JS（实际 17 工具/10 Tab/76%/15 JS） | `docs/CAPABILITY-MATRIX.md:68`、`lib/mcp/tools.js:2`、`docs/RELEASE-PLAYBOOK.md:139,329,529-530,624`、`skills/release-sop/SKILL.md:26,100`、`skills/gui-development/SKILL.md:28` | 现行依据误导维护者与发布验收（发布清单按 15 验收） | 删除散文计数（改"全部工具/全部 Tab"）或从实现生成并加门禁断言。验收：注入错误数字必红 |
| P1-3 | P1 | 版本与发布节奏落后：1.2 万行已验证改动不可见；发布后未 bump 下一开发版本 | `package.json` 0.9.0、`[Unreleased]`、npm 0.7.1、`git log v0.9.0..HEAD` 26 条 | 用户价值为零；未发布积压越大发布风险越高 | 定版 0.10.0（或 0.9.1）并走审批发布；发布后立即 bump 下一开发版本 |
| P1-4 | P1 | serve shutdown 调 `killActiveSync()` 杀全部任务（含 mutating）；GUI 关窗 `Kill(entireProcessTree:true)`；`killReadOnlySync()` 写了没用——与「mutating 任务不可硬杀」的承诺矛盾 | `lib/serve.js:822`、`lib/task-runner.js:220-232`、`gui/shell/Program.cs:158`、`CHANGELOG.md:42` | 清理/整理/硬链接中途被 TerminateProcess 可能留下半完成状态 | shutdown 改 `killReadOnlySync()`；GUI 关闭前等待/提示在途 mutating；补断言 |
| P1-5 | P1 | **已发布版本可被重发并覆盖资产**：publish-release 只查 tag 存在、不校验 tag commit == HEAD；Release 已存在则继续；上传 `--clobber`；已发布指南让 release-docs 直接 PASS | `scripts/publish-release.ps1:256-272,288,393`、`scripts/release-docs.js:222-224`；`dist` build-info `0.9.0+72af654` vs tag `5af7f1a` | 可能把后发 26 个提交的构建覆盖到 v0.9.0 资产，而 tag 仍指旧 commit | 加"已发布版本拒绝重发"门禁；断言 build commit == tag commit == RELEASE-STATUS commit；去掉无条件 `--clobber` |
| P1-6 | P1 | 审批存在未文档化的第三渠道 `--session`（可在非交互环境写审批文件）；`WHARF-APPROVAL` 仍写"两种" | `scripts/approval.js:132-161`、`docs/WHARF-APPROVAL.md:5,8,12-13` | 审批来源可见性/证据链缺口 | 文档披露 `--session`；发布场景要求交互或码头来源；对审批文件加来源校验 |
| P1-7 | P1 | 安装器未绑定指纹/attestation：CI 只 attest 引擎；发布只校验引擎指纹，安装器仅 `Test-Path` | `.github/workflows/build.yml`、`scripts/publish-release.ps1:330-355` | 下载安装器无法证明与源码/审批的字节绑定 | CI 构建安装器并输出指纹，或发布前校验安装器内嵌引擎哈希；安装器补 attestation/签名 |
| P1-8 | P1 | CLI 部分成功仍打绿色 `✔` 且 exit 0：clean 的 `partial` 未消费；organize apply 有 failed 也返回 0；dedup hardlink 有 fail/refused 仍返回 0。MCP 转 `isError`、GUI 红 toast，三面语义不一致 | `bin/disk-clean.js:521-523`、`:519-522`、`:658-661` | 脚本/用户误以为全部成功 | partial 用黄色 + 非 0 退出码；统一三面语义；补 CLI partial 断言 |
| P1-9 | P1 | GUI 历史报告与执行对象不一致：载入归档报告后点击清理/预览，服务端读的是当前 `report.json`（`/api/clean` 不接收报告标识），无历史视图标识 | `gui/web/home-report.js:319-342`、`lib/serve.js:303-320` | 用户看到的路径与执行对象可能不同 | 历史模式禁用破坏性按钮或 API 绑定报告指纹/路径 |
| P1-10 | P1 | GUI 清理二次确认不列实际路径（只显示 note/estBytes）；预览与执行各自重新从报告提取，未绑定同一计划 | `gui/web/home-report.js:315-350` | 用户在不看路径的情况下确认删除 | 确认弹窗列前 N 条路径 + 总数；预览/执行绑定计划或指纹 |
| P1-11 | P1 | GUI 扫描进度恒约 20%：前端读 `p.totalBytes`，`writeProgress()` 从不写该字段 | `gui/web/home-scan.js:185-187`、`lib/engine-core.js:154-164` | 与"不编造百分比"原则矛盾，进度条误导 | 不确定进度动画 + 已处理量/速率（与 CLI 一致） |
| P1-12 | P1 | GUI 去重"可释放"把跨卷组也计入（跨卷不能硬链接）；主 scan 的 duplicates 建议不带 `crossVolume` | `gui/web/view-dedup.js:59,86`、`gui/web/home-report.js:201,240`、`lib/engine-core.js:529-542` | 金额高估，决策数据失真 | 同卷/跨卷分开显示；跨卷标"仅报告"；主报告补跨卷小节 |
| P1-13 | P1 | `oddities` 在 serve/MCP 主进程同步执行（最长遍历 20 万文件），无 progress/cancel/job；`/api/oddities` 不接受 `maxFiles`（GUI 截断文案却提示可调大） | `lib/serve.js:569-586`、`lib/mcp/tools.js:939-958`、`gui/web/core.js:385` | 阻塞事件循环/MCP 串行队列 | 纳入 worker allowlist + disk_job；透传 maxFiles；到上限即停止遍历 |
| P1-14 | P1 | 测试假绿风险：① `docs-consistency` 套件注册门禁可被数组内注释绕过；② `recyclebin.restore` 零行为测试；③ 破坏性工具成功路径无测试（hardlink P0 即因此漏网）；④ T1 隔离自检仅文本正则 | `test/docs-consistency.js:57-59`、`test/recyclebin.js:112-120`、`test/mcp-protocol.js:314-338`、`test/all.js:66-81` | 门禁看似存在但可被绕过；回归漏网 | 注册门禁改为求值清单；补 restore 行为测试与 hardlink 成功路径测试；隔离自检改执行期检查 |
| P1-15 | P1 | dedup PowerShell 回退把路径 `JSON.stringify` 拼进 `-Command` 双引号串，`$`/反引号未转义；`fs.linkSync` 失败走回退时特制文件名可执行命令 | `lib/dedup.js:272-274` | 命令注入面（仅回退路径 + 特制文件名） | 改 `-EncodedCommand` 或参数文件；统一 PS 调用转义策略 |
| P2-1 | P2 | 状态锁：`withLockSync` 无心跳（>30s 可被接管）；`breakStaleLock` 窗口可能丢新锁；异步锁同进程嵌套会超时 | `lib/statefile.js:78-109,146-166,179-208` | 并发边界风险 | sync 长临界区改异步/加心跳；异步锁可重入；generation 校验 |
| P2-2 | P2 | MFT 缓存：hit `saved:true` 未写回；`inflateRecords` 4GB 上限过大；hit 未与 meta 交叉校验；`parseRuns` 只解析 rec0 第一个 DATA 属性（ATTRIBUTE_LIST 可致 runlist 截断） | `lib/mftscan.js:130-165,523-530,621`、`lib/mftcache.js:186` | 缓存语义/内存/碎片化卷风险 | 修正 `saved`；按 recordCount 限长；hit 校验关键字段；处理 ATTRIBUTE_LIST 或截断告警 |
| P2-3 | P2 | 子进程协议：kill 失败无兜底 settle；AbortSignal listener 不移除；崩溃残留 `dsk-task-*`；TaskRegistry 20 个结果常驻无 TTL | `lib/task-runner.js:70-76,125-127,152-158,250-253,261-360` | 资源/生命周期 | 兜底 resolve、移除 listener、启动清理、结果上限/TTL |
| P2-4 | P2 | 并发 `/api/scan` 无限制且共用 `reportFile()`：后完成覆盖先完成；失败/取消时 status 可能返回旧报告 | `lib/serve.js:93-100,146-163,234-250` | 报告串号 | 单并发扫描；status 校验 provenance/roots |
| P2-5 | P2 | organize：apply 释放 map 锁后才 `fixShortcuts`；rollback 读→移→更新不在同一锁内 | `lib/organize.js:147-161,186-265`、`lib/engine-core.js:1108-1114` | 并发批次错位 | map 更新与快捷方式记录合并进同锁；rollback 全程持锁 |
| P2-6 | P2 | engine/dedup 的 `pool` 每层目录各开一组（理论并发按深度相乘）；性能热点（topFiles 全量 sort、oddities 每文件 realpath、audit 每次 stat、报告指纹每次 sha256） | `lib/engine-core.js:271,305-306,347,358-372`、`lib/dedup.js:126,136`、`lib/oddities.js:67-119`、`lib/audit.js:87-100`、`lib/mcp/tools.js:44-49` | 深/宽树压力与耗时 | 全局信号量；TopN 最小堆；目录级 guard 校验；指纹按 mtime+size 缓存 |
| P2-7 | P2 | 扫描根是普通文件时 `statSync` 通过后返回 0 文件成功（`--dir`/dedup 同理） | `lib/engine-core.js:945-951`、`lib/dedup.js:145-151` | 输入错误被静默当成功 | 校验 `isDirectory()`，文件根明确拒绝 |
| P2-8 | P2 | 覆盖率达标的隐性盲区：`KEY_FILES` 未含 token/dedup/recyclebin/restore/audit/bin；`untracked` 只递归 lib、bin/scripts 只扫顶层；死配置门禁按短键名全局匹配可误判；多条安全断言仅源码文本 | `scripts/coverage.js:45-66,247-285`、`test/docs-consistency.js:419-431`、`test/safety-gates.js:264-341` | 保护强度低于表面 | 补 KEY_FILES；递归枚举；按完整路径匹配；补行为断言 |
| P2-9 | P2 | 真实清理执行链路 CI 永不执行（`DSK_TEST_REAL_DELETE` 未设）；真实 MFT/SMART 仅合成或注入；GUI E2E 对破坏性 API 全 stub；GUI 壳/安装器无测试；i18n 门禁可被转义/动态键绕过 | `test/clean-safety.js:13,157-164`、`test/gui-e2e.js:85-147`、`test/gui-i18n.js:105-131`、`test/mft-cache.js:1-7` | 真实环境盲区 | CI 加真实回收站往返作业/注入 runner 契约测试；GUI 真实 API 流程；运行时 i18n 抽样 |
| P2-10 | P2 | 契约/文档：矩阵"扫描进度 MCP 为 —"过时；`disk_job` kinds 暴露 mutating；`disk_scan` 不可真正取消；`disk_clean` >100 路径 `next` 与 token 绑定矛盾；清空回收站强制要求已有报告；`disk_explain_usage`/`disk_safety_check` 未接 CLI/GUI | `lib/mcp/tools.js:127-170,470-476,492-510,939-958,1135,1156`、`docs/CAPABILITY-MATRIX.md` | 契约与体验不一致 | 逐项修并补契约测试 |
| P2-11 | P2 | 治理：CI 必需步骤只断言 4 项；`RELEASE-STATUS.json` 无自动回写；PLAYBOOK/AGENTS 未列它；release-guide 模板默认 `-PublishNpm`；发布路径不跑 docs-consistency/CHANGELOG 门禁；AGENTS 日期/地图滞后 | `test/ci-workflow.js:131-138`、`scripts/dev.js:886,894`、`scripts/publish-release.ps1:198-207`、`AGENTS.md:3,40-45` | 门禁与文档同步缺口 | 见 §7 固化项 |
| P2-12 | P2 | `--lang en` 中英混排超出 README 声明边界（clean/organize note、`整理区` 目录名、oddities note、report 相对时间、Markdown/HTML 模板） | 见 §4.3 行 | 半英文体验 | 明确边界或补全字典；避免中文目录名 |
| P2-13 | P2 | 功能发现性弱（10 Tab 平铺、主页与高级页两套流程）；配额/健康页进入即自动请求；空态/审计页/配置页细节 | `gui/web/index.html`、`view-quota.js:81,85`、`view-health.js:15` | 新用户上手慢、打扰 | 首页任务入口 + 显式按钮 + 细节打磨 |
| P2-14 | P2 | 真实环境路径未自动覆盖（真实 MFT/回收站/安装器/WebView2 壳） | §11 | 发布后才发现问题的风险 | 发布前 VM 人工清单 + 保留输出 |
| P3-1 | P3 | 本地残留：`.dsk-e2e-ZWRvu3`、`gui/dist` 337MB 旧安装器、`wharf.project.json.bak-*`、`dist/SHA256SUMS.txt` 过期、`logs/sop-audit.jsonl` 停在 12-12 | `ls`/`du` | 工作区卫生 | 人工确认后清理；doctor 提示哈希漂移 |
| P3-2 | P3 | 临时文件不清理：`/tmp/dsk-gui-progress-*` 88 个、`dsk-test-home-*`、`dsk-fp-*`、`dsk-serve-audit.log`；`_isolate` 吞错 | 实测 | 磁盘/卫生 | serve 异常/取消也删进度文件；清理失败告警；测试做残留断言 |
| P3-3 | P3 | 测试成本/端口：`gui-smoke` 固定端口段 19800–19950；CI 跑两遍全量（171.5s/次）；workflow 注释"~60s"过时 | `test/gui-smoke.js:27,66-69`、`build.yml:99-118` | 并发假红/CI 耗时 | `port: 0`；CI 单次带覆盖率运行 |
| P3-4 | P3 | 注释/数据陈旧：`coverage.js` 顶部写 67%；`task-runner.js` 头注释写"只允许只读"；`mcp-protocol` 在 `C:\TempZone\Temp` 存在时静默跳过断言；`capability-matrix` 从任意字符串提路由 | `scripts/coverage.js:20`、`lib/task-runner.js:1,17-18`、`test/mcp-protocol.js:477-488`、`test/capability-matrix.js:63-65` | 误导 | 一并修 |
| P3-5 | P3 | 覆盖率无分支维度；未建 SAFETY.md；README 命令表缺 `recycle`、Option D Tab 列表漏 oddities；ROADMAP 正文写"零依赖" | `coverage-summary.json`、`README.md:183,251-270`、`ROADMAP.md:18` | 文档完整性 | 评估；汇总 SAFETY.md；同步文档 |
| P3-6 | P3 | CLI `--help` 24 命令平铺无分组；`--restore-point` 孤悬；路径含分号被拆根；`--exclude` 尾反斜杠；`junk-temp` 逃生通道仅查段名；`recyclebin.restore` 不校验 key 前缀；临时 ps1 无启动清理；`psDataFile` 非 `wx` | §4.1/§4.4 行 | 边界与纵深防御 | 按类收口 |

### 6.2 历史复盘闭环验收

**上一轮 POST-RELEASE 技术债 T-01..T-14**

| ID | 上轮项 | 当前状态 | 证据 |
|---|---|---|---|
| T-01 | `lib/serve.js` 未采集覆盖率 | ✅ 闭环 | `8095e14` 进程内启动；COVERAGE-BASELINE 记录 serve 82.75% |
| T-02 | 状态目录无跨进程锁/CAS | ✅ 闭环 | `14397d6` + `test/statefile.js`（4 进程丢更新回归） |
| T-03 | 同步长任务阻塞事件循环 | ✅ 基本闭环 | `549c245`/`446969e`：只读 + mutating 均子进程化；进度/取消 |
| T-04 | MFT 成功路径/性能证据不足 | ✅ 大部分 | `b7c683a` 完整路径 + bench；CHANGELOG L 真实 2.4M 记录实测；⚠ 同机竞品对比仍缺 |
| T-05 | 回收站 `$I` 解析启发式 | ✅ 闭环 | `b7c683a` 严格 v1/v2 + `test/recyclebin.js` |
| T-06 | fallback 条目无法恢复 | ✅ 闭环（诚实降级） | `restorable:false` + restore 拒绝 |
| T-07 | GUI i18n/a11y/无 E2E | ✅ 闭环 | `a25018c` + `81fd120` + `test/gui-e2e.js` |
| T-08 | config 坏 JSON 静默 | ✅ 闭环 | `loadWithStatus` 三面 warning |
| T-09 | serve 路由方法/Host/token | ✅ 闭环 | `8095e14` 405+Allow、Host 403、timingSafeEqual |
| T-10 | 发布工具链边界 | ✅ 闭环 | `946efc3` 原子写/回滚/自检/fail-closed/单源 |
| T-11 | CLI 无 dry-run/默认值隐式 | ✅ 闭环 | `b7c683a` 预览默认 + 显式默认盘符 |
| T-12 | similar 无上限 | ✅ 闭环 | `b7c683a` maxFileBytes/maxPixels/格式计数 |
| T-13 | 残留目录/安装器堆积 | ⏳ 未处理 | 仍存在；doctor 只读提示（删除需人工确认） |
| T-14 | 代码重复（fmtBytes 等） | ✅ 闭环 | `lib/format.js` 单源 + H2 门禁 |

**上一轮待人工决策 R-12..R-19**

| ID | 项 | 当前状态 |
|---|---|---|
| R-12 | 版本策略（0.9.0 合并 or 0.9.1） | ✅ 已按 v0.9.0 发布（12-21）；新的未发布内容又积累 26 小时 |
| R-13 | push master | ✅ 已同步（`origin/master` = HEAD） |
| R-14 | 刷新 token 并发布 | GH 已修复并完成发布；npm 仍 401（用户暂停分发） |
| R-15 | 清理残留 | ⏳ 未做（需人工确认） |
| R-16 | GUI 相似图片 | ✅ 已做（含 oddities 扩展） |
| R-17 | serve 覆盖率 | ✅ 已做 |
| R-18 | 状态锁/CAS | ✅ 已做 |
| R-19 | WinGet PR/截图/attestation/签名 | attestation ✅；WinGet PR、截图、签名 ❌ |

**DIRECTION-REVIEW-2026-12-12 建议验收**

| 优先级 | 建议 | 状态 |
|---|---|---|
| P0-1 | MCP 安全代理协议（token/渐进/会话/job） | ✅ 全部落地（token v0.9.0、offset 分页 v0.9.0、disk_job 12-22） |
| P0-2 | MFT 默认化 | ✅ `1acea6c` |
| P0-3 | 被看见（WinGet PR/截图/attestation） | attestation ✅；WinGet PR ❌；截图 ❌ |
| P1-4 | 相似图片 | ✅（CLI/MCP/GUI） |
| P1-5 | 自动更新提示 | ✅ doctor 分渠道 |
| P1-6 | 增量扫描缓存 | ✅ MFT USN 缓存 |
| P1-7 | 跨卷重复报告 | ✅ `99314b6` |
| P2-8 | 空/坏文件、无效链接 | ✅ `oddities` |
| P2-9 | 英文 CLI | ✅ 壳层完成，lib 内部仍中文 |
| P2-10 | SAFETY.md | ❌ |

### 6.3 复发模式（本轮新增证据）

| 模式 | 历史证据 | 本轮证据 | 根因 |
|---|---|---|---|
| 文档比实现更乐观 | v0.7.1 曾宣称英文界面；v0.9.0 未发布却写"可从 Releases 获取" | README v0.9.0 段写 17 工具（同文 `:145` 又写 15）、顶部"CLI 双语"；PLAYBOOK/skills 写 15；矩阵写 16；PLAYBOOK 67%/9 Tab；gui-development 14 JS | 版本段与散文数字无门禁；发布后继续改 main 而不冻结版本段 |
| 改一处、漏相邻处（变量改名/签名变化后不 grep 全部引用） | PS1 ASCII（两次）；MATRIX §2 矛盾（两次） | doctor `currentVersion`（已修）；similar `ctx`（已修）；**hardlink `results` 未定义（P0，仍在）** | 提交前不 grep 全部调用点/引用点；重构产物只做语法级检查（JS 未定义变量不报错） |
| 破坏性操作只测"拒绝/预览"，不测"成功" | 上轮 A6 集合以拒绝类为主 | hardlink confirm 成功路径 ReferenceError 潜伏至本次审计；`recyclebin.restore` 零行为测试 | 测试偏重"安全门禁会拦"，忽略"放行后能跑通" |
| 门禁只在测试里，不在发布/文档生成里 | ASCII 规则只在 dev verify | 数字靠手写；发布清单数字过期；publish-release 不跑 docs-consistency；`release-docs` 对已发布指南直接 PASS；CI 必需步骤只断言 4 项 | 规则未放到"生成/验收"路径上 |
| 发布后状态靠手动回填 | 指南回填靠发布人 | `RELEASE-STATUS.json` 只读不写；`publish-release`/`bump-version` 不回写；发布后未 bump 下一版本 | 没有写回自动化与"已发布即冻结"的机械检查 |
| 承诺 > 实现（跨模块语义） | mutating 不可硬杀承诺 | serve `shutdown()` 用 `killActiveSync()`（杀全部）、GUI 关窗 `Kill(entireProcessTree)`；`killReadOnlySync()` 未被使用 | 新语义只在 `task-runner` 内部实现，没有在调用方（serve/GUI）落断言 |

---

## 七、历史经验与应固化事项

| 规则/教训 | 现状 | 缺口 | 建议固化方式 | 验证 |
|---|---|---|---|---|
| 已发布版本的文档段只能描述该 tag 的内容 | README v0.9.0 段写 17 工具/双语 CLI；同文 `:145` 又写 15 工具 | 无门禁 | 发布时冻结版本段；新增检查：版本段提到的工具/能力必须存在于对应 tag（可 `git show tag:lib/mcp/tools.js` 对比） | 注入 `disk_job` 到 v0.9.0 段必红 |
| 散文里不写可漂移的计数 | 15/16/17、9 Tab、67%、14 JS 六处漂移 | 计数无门禁 | 删除计数或从实现生成；必要时用 §1 矩阵的行数代替 | 注入错误数字必红 |
| 重构迁移变量名/签名后必须 grep 全部引用 | doctor/new、similar/ctx、hardlink/results 三次同日回归 | JS 未定义变量只在运行时才报 | 提交前对改动过的函数名/变量名做全仓 grep；对"改名"提交要求手工 grep 证据；可在 CI 加 ESLint `no-undef`（或轻量 acorn 作用域检查） | 补 ESLint no-undef 后 `results` 会立即报错 |
| 破坏性操作必须测"确认成功"路径，不只测拒绝 | hardlink confirm 成功即崩溃；recyclebin.restore 零行为测试 | 测试偏重拒绝类 | 为每个两阶段工具加"dry-run→token→confirm 成功"用例；为 restore 加注入夹具 | 去掉成功用例必红 |
| 跨模块语义承诺要在每个调用方落断言 | serve/GUI 硬杀 mutating 与承诺矛盾 | 语义只在 task-runner 内部 | 在 serve/GUI 调用点补"不杀 mutating"断言；shutdown 改 `killReadOnlySync()` | 注入 killActiveSync 必红 |
| 发布门禁的"重发/已发布"语义 | 可重跑 publish-release 0.9.0 覆盖资产 | 无 tag==HEAD、无已发布拒发 | 加"已发布版本拒绝重发"；断言 tag commit == HEAD == RELEASE-STATUS.commit；`release-docs` 对已发布不早退（或分离"重发"模式） | 注入 tag≠HEAD 必红 |
| 审批渠道与状态回写必须文档化/自动化 | --session 未进 WHARF-APPROVAL；RELEASE-STATUS 只读不写 | 文档 + 自动化缺口 | 文档补 `--session`；publish 成功后回填 RELEASE-STATUS/指南并自检；PLAYBOOK/AGENTS 列出 | 发布演练（干跑）校验回填 |
| 版本段/发布状态是快照，不是工作区 | README 段被继续编辑 | 无检查 | 在 PLAYBOOK 增加"发布后不再改版本段，只改 Unreleased" | 人工清单 |
| 每个"修类"都要修全部调用点 | guard 归一化曾只修一部分 | 部分 | 提交前 grep 被改 API 的所有调用点；CHECKLIST | 代码评审/清单 |
| 真实环境验证的结论必须落盘 | 12-22 真实 MFT 性能只在 CHANGELOG | 无原始输出文件 | 把真实环境实测输出存 `logs/bench-*.txt` 或在报告中引用 | 发布前核对 |
| 测试清单机制有效 | 44/44，含反向断言 | 已固化，但注册门禁可被注释绕过 | 保持；注册门禁改为求值清单而非正则 | 写未注册套件必红 |
| 注入验证有效 | 5/5 注入均变红并还原 | 部分证据在 commit message | 保持；把注入记录集中到 `docs/` 或测试注释 | 抽查 |

---

## 八、产品及现有功能优化建议

1. **[建议] 首页从"功能平铺"改为"任务入口"**：三条主路径——"盘快满了（扫描 + 清理建议）"、
   "重复文件太多（去重/相似图片）"、"想把目录整理干净（整理 + 快捷方式）"；
   高级 Tab 保留给专家。预期：新用户 3 次点击内到达第一个有价值的结果。
2. **[建议] 报告增加"可执行摘要"**：每个分类给出"可释放 X GB / 风险 低/中/高 / 建议动作"一行，
   而不只是数字与表格；清理后生成"本次释放 vs 预计"对比。
3. **[建议] 把 oddities 接进报告**：扫描报告附"问题文件"小节（空文件/坏链接数量与前 5 个），
   让只读检测有产品出口。
4. **[建议] 跨卷重复给"移盘建议"**：对跨卷组计算"移动到另一盘可省 X GB"，并提供 CLI 预览命令
   （只读，不执行）。
5. **[建议] MFT 缓存状态可视化**：GUI 的 MFT/配额页显示"缓存命中/增量/全量 + 上次检查点时间"，
   让性能能力可感知（当前只有一行文本/复选框）。
6. **[建议] 英文边界诚实化**：要么把 `lib/*` 的提示与分类名也纳入 i18n（工作量大），
   要么在 README/GUI 明确"英文覆盖 CLI 壳层与界面，引擎提示仍中文"（当前 README 已写，保持）。
7. **[建议] 不做**：TUI、跨平台、注册表清理、视频压缩、云端同步清理——与 Windows 深度定位冲突
   或风险过高。
8. **[建议] 一键"安全清理"保持克制**：只保留低风险类型，且默认不选回收站清空；当前设计已如此。
9. **[建议] 先修 GUI 的三处"看到的不等于执行的"**（P1-9/10/11/12）：历史报告视图与执行对象
   解绑、清理确认不列路径、进度恒 20%、跨卷金额高估。这比继续加新功能更能恢复用户信任。
10. **[建议] 把 `disk_safety_check` 的判定接到 GUI 清理确认卡/CLI 预览**：与执行闸门同源，
    让"为什么这个路径被保护/被过滤"直接可见；这是现成的强信任卖点。
11. **[建议] 把 `oddities` 纳入报告与 `disk_job`**：扫描报告加"问题文件"小节，进入时支持取消。
12. **[建议] 三面结果语义统一**：partial 在 CLI 也应用黄色提示 + 非 0 退出码；`disk_clean` 的
    >100 路径契约二选一（允许省略 paths 重提取，或返回 planId）；清空回收站不强制先有报告。

---

## 九、未来战略方向与路线比较

### 9.1 三条候选路线

**路线 A：继续深挖工程底座（可靠性/性能/协议）**
- 内容：引擎实例化、分支覆盖、真实环境自动化、MCP 协议演进（任务/进度/会话约束）、更多 Windows 深度。
- 价值：差异化继续拉大；风险：用户看不见，采用不变。
- 成本：中-高；前置：无。

**路线 B：转向发布与采用（发布 0.10.0 + 分发 + 展示 + 用户反馈闭环）**
- 内容：定版发布、修 README 口径、WinGet PR、截图/GIF、SAFETY.md、issue 模板、
  一次真实用户走查；npm 视用户决定恢复。
- 价值：把已有 1.2 万行能力变成用户价值；风险：分发暂停是用户决策，需确认恢复条件。
- 成本：低-中（多为人工/外部动作）；前置：用户同意恢复分发。

**路线 C：收缩为 MCP 垂直工具（放弃 GUI 广度，专注 AI 代理场景）**
- 内容：聚焦 MCP 工具面与安全协议，GUI 只保留报告查看。
- 价值：赛道早期、差异化清晰；风险：放弃 Windows 桌面用户，且赛道尚无付费验证。
- 成本：中；前置：对目标用户的重新定义。

### 9.2 对比

| 维度 | A 继续工程 | B 发布与采用 | C MCP 垂直 |
|---|---|---|---|
| 用户价值（短期） | 低 | **高** | 中 |
| 差异化（长期） | 高 | 中 | 高 |
| 成本 | 中-高 | 低-中 | 中 |
| 风险 | 采用持续为 0 | 分发暂停/外部依赖 | 放弃 GUI 沉没成本 |
| 与现有资产匹配 | 高 | **最高**（资产已就绪） | 中（GUI 投入浪费） |
| 可逆性 | 高 | 高 | 低 |

### 9.3 推荐

**[建议] 先"止血"（B0），再"发布与采用"（B）；A 只保留修复类，不做 C。**

**B0（立即，先于一切）**：修 P0-1（hardlink `results`）、P1-4（shutdown/GUI 硬杀 mutating）、
P1-5（可重发旧版本）、P1-6（`--session` 文档化）、P1-7（安装器绑定）、P1-14（成功路径测试）。
这些是"发布前必须清零"的风险项。

**B（1–2 周）**：修 README 口径与散文数字（P1-1/P1-2）、定版 0.10.0 发布（P1-3）、
修 GUI 三处"看到≠执行"（P1-9/10/11/12）。理由：

1. 工程底座已经跨过"可信"门槛（44/44、78.6%、注入验证、发布可信链），但 **P0 与发布链缺口
   让"可信"打了折扣**（一个破坏性操作成功返回失败、旧资产可被覆盖），必须先补 B0；
   B0 之后的继续工程投入（A）边际收益低于把现有能力送到用户手里。
2. B 的前置条件主要是用户决策（是否恢复 npm/WinGet），技术侧只差"定版 + 修文档口径 + 素材"。
3. C 会浪费 GUI 与 Windows 深度的投入，且 MCP 赛道尚无成熟变现/采用证据。

**重新考虑当前方向的触发条件**：
- 若恢复分发后 3 个月内 star/下载仍无增长 → 说明问题不在分发，转向 C 或重新定义用户；
- 若出现真实外部用户反馈要求特定能力 → 按反馈排 A 的优先级；
- 若 Windows 平台策略变化（如 MFT 权限收紧）→ 重新评估 MFT 护城河。

---

## 十、分阶段路线图与任务清单

### 10.1 短期（1–2 周，P0/P1）

| # | 任务 | 解决什么 | 为什么现在 | 怎么做 | 模块 | 工作量 | 风险 | 验收 |
|---|---|---|---|---|---|---|---|---|
| S0a | 修 MCP hardlink 确认成功路径 P0 | 破坏性操作成功返回 `isError` | 当前 HEAD 仍存在，下一版发布前必须清零 | `lib/mcp/tools.js:750` 改用 `taskRes.victims` 构造 `results`；补 `confirm:true+token` 成功路径用例并注入验证 | `lib/mcp/tools.js`、`test/mcp-protocol.js` | S | 低 | 放回旧行必红；成功返回 `ok:true, results:[...]` |
| S0b | shutdown/GUI 关窗不杀 mutating | 与「mutating 不可硬杀」承诺矛盾 | 清理/整理中途被硬杀可留半完成状态 | `lib/serve.js:822` 改 `killReadOnlySync()`；GUI 关窗前查询 `activeMutatingCount()` 等待/提示；补断言 | `lib/serve.js`、`lib/task-runner.js`、`gui/shell`、`test/task-runner.js` | S-M | 低 | 注入 `killActiveSync` 必红；关闭时 mutating 继续完成 |
| S0c | 发布门禁拒发已发布版本 | 旧版本资产可被 `--clobber` 覆盖 | 0.10.0 发布前必须堵住 | 断言 tag commit == HEAD == RELEASE-STATUS.commit；已发布且非显式重发审批 → 拒绝；去掉无条件 `--clobber`；`release-docs` 已发布不早退（或分模式） | `scripts/publish-release.ps1`、`scripts/release-docs.js`、`test/release-gate-args.js` | M | 中（改发布脚本需谨慎） | 注入 tag≠HEAD 必红；干跑演练通过 |
| S0d | 测试假绿收口 | 注册门禁可被注释绕过、hardlink 成功路径/restore 零行为测试 | 本次 P0 漏网即此因 | 注册门禁改求值清单或剥离注释；补 restore 行为夹具测试；补任务 onProgress/cancel 用例；加权 `no-undef` 静态检查（可先用 acorn 轻量脚本扫 `results` 类未定义变量） | `test/*`、`scripts/` | M | 低 | 各注入必红；ESLint/no-undef 能报 `results` |
| S0e | 审批/发布状态文档化与回写 | `--session` 未文档化；RELEASE-STATUS 只读不写；安装器不绑定指纹 | 发布信任链闭环 | 文档补 `--session`；publish 成功后回填 RELEASE-STATUS/指南并自检；安装器内嵌引擎哈希校验或 CI 构建+attestation；AGENTS/PLAYBOOK 列出 | `docs/WHARF-APPROVAL.md`、`scripts/publish-release.ps1`、`scripts/bump-version.js`、`.github/workflows/build.yml` | M | 中 | 发布演练校验回填；安装器校验失败拒绝发布 |
| S0f | CLI partial 语义 + GUI 四处"看到≠执行" | P1-8/9/10/11/12 | 用户信任相关且改动局部 | CLI partial 黄色+非 0；GUI 历史模式禁用破坏性按钮/绑定报告指纹；确认框列前 N 条路径；进度改不确定动画+速率；去重同卷/跨卷分开显示 | `bin/disk-clean.js`、`gui/web/*.js`、`lib/serve.js`、`lib/engine-core.js` | M | 低 | 对应用例与 E2E 断言 |
| S1 | 修正 README 版本口径 | 已发布资产与文档不一致 | 用户第一眼就会误判 | 把 v0.9.0 段改回 15 工具/无新能力（含 `:145` 自相矛盾）；顶部语言声明改回 tag 事实或发布 0.10.0 后自然成立；新增"主干未发布"段 | README×2 | S | 低 | 对照 tag 的 tools.js 数字一致 |
| S2 | 清理散文数字 + 门禁 | 15/16/17、9 Tab、67%、14 JS 漂移 | 现行依据误导发布验收 | 删除计数或从实现生成；`docs-consistency` 断言 | docs、skills、test | S-M | 低 | 注入错误数字必红 |
| S3 | 定版并发布 0.10.0（或 0.9.1） | 1.2 万行不可见 | 未发布积压越大越难发；发布后 bump 下一开发版本 | bump 版本、CHANGELOG 归档、release-guide、审批、发布（人工批准） | 全仓 | M | 中（发布本身） | Release 资产可下载，`doctor` 三渠道一致 |
| S4 | 更新 AGENTS/PLAYBOOK 的模块与检查清单 | 新会话/发布者按旧信息工作 | 12-22 结构已变 | 更新模块地图、`tools/list` 数字、Tab 数、套件数；文档地图列 `RELEASE-STATUS.json` | AGENTS、docs | S | 低 | 全仓 grep 无旧数字 |
| S5 | 补 similar 进度/取消用例 + 任务注释 | 相邻位置缺陷 | 已发生三次 | 每个 worker 任务补 onProgress/cancel 触发用例；改 `task-runner` 头注释；修 `disk_job` kinds 暴露 mutating | test、lib | S | 低 | 去掉回调即红 |

### 10.2 中期（1–2 月，P1/P2）

| # | 任务 | 解决什么 | 怎么做 | 验收 |
|---|---|---|---|---|
| M1 | 真实环境验证清单（MFT/回收站/安装器） | 只在合成环境验证 | 测试 VM 跑真实 MFT、真实回收站恢复/清空、构建+静默安装；输出存档 | 发布前清单全部有输出 |
| M2 | 首页任务化 + onboarding | 发现性弱 | 三条主任务入口 + 首次引导 | 3 人走查：3 次点击内得到结果 |
| M3 | 报告可执行摘要 + 清理前后对比 | 报告只给数字 | 分类级"可释放/风险/动作"；清理后对比 | 真实报告样例评审通过 |
| M4 | 引擎实例化或全入口子进程化 | 模块级单例/串行 | 设计评审后实施（评估成本） | 并发 run 无串行瓶颈且结果不串 |
| M5 | 分支覆盖或定向注入矩阵 | guard/mftcache 分支密集 | 评估工具成本；至少为失效矩阵补分支断言 | 关键模块分支覆盖有数据 |
| M6 | SAFETY.md | 安全叙事分散 | 汇总"为什么敢在全盘跑" + 威胁模型 + 不变量 | 文档评审通过 |

### 10.3 长期（3–12 个月，P2/P3）

| # | 任务 | 说明 |
|---|---|---|
| L1 | 分发与信任：WinGet PR、截图/GIF、代码签名 | 依赖用户恢复分发；发布后 1 个月内完成 |
| L2 | MCP 协议演进：会话内路径约束、任务持久化、进度流 | 按 AI 客户端反馈排期 |
| L3 | 性能基准库：同机 walk vs MFT vs 竞品 | 把"可能快"变成"有数据的快" |
| L4 | 分类规则持续校准 | 用真实盘报告驱动，目标"其他"<10% |
| L5 | 用户反馈闭环：issue 模板、定期回访 | 采用的前提 |

---

## 十一、验证证据、审查范围与未验证事项

### 11.1 本次实测证据

```text
npm run check                       → PASS syntax check: 113 files
node test/all.js                    → ==== SUMMARY: 44/44 passed ====
                                      evaluated: 44  blocker: 0
                                      PASS 真实状态目录未被改动（C:\Users\Administrator\.disk-clean）
node scripts/coverage.js --check --quiet
                                    → PASS coverage: 78.60% >= threshold 76% (lines)
node scripts/mcp-e2e.js             → E2E PASS；服务端 "17 tools"；stdout 22 行，非协议行 0
node bin/disk-clean.js --help       → 中/英结构完整
node bin/disk-clean.js drives       → 中/英输出一致（真实卷只读）
```

- **[事实]** 工作区干净（`git status --short` 为空）；`origin/master` 与 HEAD 同步；
  tag 最高 `v0.9.0`。
- **[事实]** 覆盖率明细：47 个受测文件；最低 `scripts/mcp-e2e.js` 28.7%、
  `scripts/coverage.js` 35.9%、`scripts/fingerprint.js` 47.6%；关键模块
  `lib/organize.js` 61.3%、`lib/recyclebin.js` 61.6%、`bin/disk-clean.js` 57.2%。
  未采集白名单 4 项（bench-scan/bump-version/check-syntax/dev，均有人工/子进程入口原因）。
- **[事实]** 子代理 B 独立复跑：`44/44`；覆盖率 `78.71%`（8855/11250，47 文件）；
  套件耗时 171.5s；**5 项注入验证全部变红并还原**（guard G3、token A6c、statefile 锁、
  mftcache 卷序列号、未注册套件；4 次 `cmp` 校验一致，1 次新增文件删除核实）。
- **[事实]** P0（hardlink `results`）由产品审计子代理在隔离 HOME + stub `runTask` 下复现
  `ReferenceError: results is not defined at handler (...tools.js:750:22)`；主代理静态复核
  `lib/mcp/tools.js:750` 无 `results` 声明并用 `git show 446969e^` 确认是 R3 重构引入。
- **[事实]** 治理审计子代理核对：docs-consistency/capability-matrix/version-consistency/
  ci-workflow/winget-manifest/approval-gate/safety-gates 均 PASS；
  `git show v0.9.0:lib/mcp/tools.js` 15 工具 vs HEAD 17；
  `dist` build-info `0.9.0+72af654` vs tag `5af7f1a`。
- **[事实]** 审计期间并行子代理做过注入验证（短暂改写 `lib/mcp/token.js`、`lib/guard.js`），
  已全部还原（`cmp`/`git status` 干净）；架构审计子代理观察到的"瞬时注入事件"即此，不是外部事故。
- **[事实]** 本轮未执行 `approval.js confirm`、`publish-release.ps1`、`git push`、
  `gh release`、`npm publish`；未触碰真实用户数据；未修改业务代码。

### 11.2 审查范围

- 提交：最近 30 次（`b1c87c8`..`72af654`）逐条；关键 diff 复核 `ced0b21`、`f374052`、
  `80e31c5`、`446969e`、`4e92652`、`946efc3`。
- 代码：`lib/` 全部模块、`bin/`、`gui/web`、`gui/shell`、`scripts/`（主代理抽查 + 四个只读
  子代理并行全量审计：架构与代码 / 测试与质量 / 产品与 UX / 治理与发布；关键结论由主代理
  逐条复核）。
- 文档：README×2、AGENTS、ROADMAP、docs/*.md（含历史快照）、skills/*/SKILL.md、CHANGELOG、
  RELEASE_NOTES、release-guide。
- 测试：`test/all.js` 清单与全部套件的有效性抽查（含 5 项注入验证）。
- 运行：上述命令；未运行真实清理/移动/硬链接/回收站操作。

### 11.3 无法验证清单

| 项 | 原因 | 验证方法 |
|---|---|---|
| 真实 MFT 增量缓存在活跃卷上的长期正确性 | 需管理员 + 真实 NTFS；本轮只读 | 管理员机跑 `mftscan` 多次并在变更后对比 `--refresh` 结果 |
| 真实回收站恢复/清空的端到端 | 避免触碰真实数据 | 测试 VM/隔离用户执行并保留输出 |
| 安装器构建、静默安装、WebView2 人工验收 | 未构建安装包 | `build-sea.ps1` → `build-installer.ps1` → 静默安装，逐 Tab 走查 |
| GUI 真人可用性（高 DPI/读屏/任务完成率） | 无真人测试 | 3 人 × 5 分钟任务走查，记录完成率与卡点 |
| 同机竞品性能对比（czkawka/dua） | 未在同一数据集跑 | 同一 SSD 同一目录跑 benchmark，保存原始输出 |
| 外部竞品的最新功能/维护状态 | 仅刷新了 star 与推送时间 | 重读各自最新 README 与 release notes |
| ~~GitHub 上 2 个 open issue 的内容~~ | 已核实：#6/#7 均为 Dependabot 依赖 PR，无用户反馈 | — |
| CI 最近一次 run 的完整日志 | 未联网跑 Actions | Actions 页面/`gh run list` 核对 |
| Windows 版本兼容性（Win10/11 具体 build） | 仅本机 | 多版本 VM 冒烟 |
| npm/WinGet 分发恢复后的实际下载量 | 分发暂停 | 恢复后观察 2–4 周 |
| MCP hardlink P0 的端到端真实文件复现 | 产品子代理在隔离 HOME + stub `runTask` 下复现了 ReferenceError；未做真实硬链接合并 | 隔离目录走两次真实 `disk_dedup hardlink confirm:true`，核对文件 inode 与返回结构 |
| 修复后的回归验证 | 本轮只审不改（任务书要求不擅自改业务代码） | 按 §10 S0a–S0f 修复后复跑 `node test/all.js` 并做注入验证 |
| 引入 `no-undef` 静态检查的成本/误报 | 未评估 | 用 acorn 扫 `lib/`/`bin/` 试点，统计告警量后再决定 |

---

## 十二、反方评审与结论可信度

> 任务书要求：形成结论前主动寻找反面证据。以下每条都给出"可能推翻该结论的条件"。

### 12.1 对本文主要结论的反方检验

| 本文结论 | 反面证据/替代解释 | 是否推翻 | 可信度与推翻条件 |
|---|---|---|---|
| "最大瓶颈是发布节奏" | 用户 2026-12-21 主动暂停 npm/WinGet 分发，说明发布可能不是当前目标；继续打磨是用户意图 | 部分不成立：**分发**暂停是用户决策，但 **GitHub Release** 未暂停，且 README 已领先于已发布资产 | 高；若用户明确"近期不发布、只打磨"，则 P1-3 降为 P2，但 P1-1/1-2（文档口径）仍成立 |
| "文档漂移是 P1" | 漂移的数字都在散文，核心能力矩阵有双向门禁；不影响运行时 | 分级需拆分：README 与已发布资产不一致是 P1（面向用户）；PLAYBOOK/skills 的计数是 P2（面向维护者） | 高；若 README 在发布时会被冻结/重写，则 P1 可降级 |
| "工程质量顶级" | 44/44 与 78.6% 只证明"被测的对"；**本轮确实发现一个仍在的 P0 与多处假绿/发布链缺口**；真实 MFT/回收站/安装器仍未自动覆盖 | 需下调评价："仍是同规模个人项目中的高水平，但不能称顶级" | 中高；若真实环境再发现 P0，继续下调 |
| "先 B0 止血、再 B 发布与采用、A 只留修复" | 若分发持续暂停，B 的大部分动作（WinGet/截图）无法执行，只剩"发布 0.10.0"可做 | 不推翻：B0（修 P0/发布门禁）与 B 的最小版本（修文档口径 + 发一次 GitHub Release）不依赖外部账号 | 中；若用户确认长期暂停全部分发，则 B 改为"文档对齐 + 内部发布演练" |
| "P0 影响有限（数据未损坏）" | 硬链接已建立、可回滚，只是响应丢失 | 可接受降级为 P0/P1 边界：但它是 MCP 破坏性操作唯一执行路径，AI 收到失败后可能误述/重试 | 高；补上成功路径测试后即可关闭 |
| "不做路线 C（MCP 垂直）" | MCP 赛道无头部，先发者可能建立标准；GUI 投入是沉没成本 | 不推翻（当前证据不足），但保留重估触发条件 | 中；若 3 个月内 MCP 客户端出现明确磁盘操作需求且我们未覆盖，重估 |
| "statefile 锁不过度" | 单用户工具加 ~300 行锁与测试，是否过度设计 | 不推翻：GUI/CLI/MCP/schedule 天然并发，4 进程回归证明丢更新真实存在 | 高 |

### 12.2 结论可信度分级

| 结论 | 证据类型 | 可信度 |
|---|---|---|
| 测试/覆盖率/门禁实测数值 | 本轮命令输出 | 高（可复现） |
| 上轮债务闭环情况 | 提交 + 文件 + 测试三重证据 | 高 |
| README 与 tag 不一致 | `git show` 直接对比 | 高 |
| hardlink `results` P0 及引入提交 | `git blame` + `git show 446969e^` + 子代理隔离复现 | 高 |
| 三次自伤回归的因果 | `git show`/`git log -S`/`git blame` 追溯 | 高 |
| "发布节奏是瓶颈" | 事实推断混合 | 中高（依赖用户目标） |
| "采用无改善" | 单点快照（3 star） | 中（需持续观察） |
| GUI 可发现性弱 | 静态结构 + 推断，无真人测试 | 低-中（未验证） |

---

## 附录 A：任务书第十节的直接回答

1. **这个项目目前到底做得怎么样？**
   整体仍是同规模个人项目里的高水平：44 项检查全绿、78.6% 行覆盖、注入验证文化、发布可信链齐备；
   但本轮发现一个**仍在的 P0**（MCP hardlink 确认成功即 `ReferenceError`）、发布链可重发旧版本、
   多处假绿门禁、README 与已发布资产不一致，最新 1.2 万行能力全部未发布。**一句话：工程 A−，
   发布可信 C，产品/采用 C。**

2. **最值得肯定和保留的是什么？**
   三件事：① 安全与状态底座（guard 单源、两阶段 token、状态锁、子进程隔离）；
   ② 可验证性（42 套件 + 真实浏览器 E2E + 注入验证 + 覆盖率门禁）；
   ③ 复盘与文档的"事实/推断/建议 + 未验证清单"纪律。这三样是复利资产。

3. **最大的问题和隐患是什么？**
   三个按顺序：① **MCP `disk_dedup cmd=hardlink` 确认成功路径的 P0**（硬链接已建成却返回 isError，
   由 12-22 的 R3 重构引入，测试只测拒绝没测成功）；② **发布链缺口**（可重发旧版本覆盖资产、
   安装器不绑定指纹/attestation、`--session` 审批未文档化）；③ 开发速度与发布/验证速度脱节
   （26 小时 +1.2 万行未发布，README 已把未发布能力写进 v0.9.0 段）。

4. **过去有哪些事情做得不好？**
   ① 重构迁移变量名/签名后不 grep 全部引用（doctor、similar ctx、hardlink results 三次同日回归，
   一次至今未修）；② 破坏性操作只测"会拦"不测"放行后能跑通"（hardlink、recyclebin.restore）；
   ③ 发布后继续改 main 的版本段、散文计数靠手写（15/16/17/9 Tab/67%/14 JS 六处漂移）；
   ④ 分发/展示长期低投入（截图、WinGet PR、签名）。

5. **有哪些我自己可能还没有意识到的问题？**
   ① MCP hardlink 成功路径的 ReferenceError 当前仍在（`lib/mcp/tools.js:750`）；
   ② serve shutdown 用 `killActiveSync()`、GUI 关窗用进程树 Kill——"mutating 不可硬杀"实际被破坏；
   ③ `publish-release.ps1` 不校验 tag commit == HEAD，已发布版本可被 `--clobber` 覆盖资产；
   ④ 门禁盲区从"没测试"转到"注册了但只测普通路径"，且套件注册门禁可被数组内注释绕过；
   ⑤ GUI 历史报告视图与执行对象不一致、清理确认不列路径、进度恒 20%、跨卷金额高估；
   ⑥ 覆盖率只算行不算分支，对 guard/mftcache 这类分支密集模块偏乐观。

6. **哪些事情早就应该完成却一直没有完成？**
   WinGet PR、README 截图/GIF、代码签名、SAFETY.md、同机竞品性能对比、真实环境验证清单；
   另外还有：破坏性工具"确认成功"路径的测试、recyclebin.restore 的行为测试、发布链的
   "已发布版本拒绝重发"门禁。前四项是"发布/信任"类，一直在被功能开发挤后。

7. **哪些工作可以停止，避免继续浪费资源？**
   在没有真实用户反馈前，停止继续扩大功能面（尤其新的小工具、更多 Tab）；停止为每个版本
   单独写一份冗长的 CHANGELOG 提交（可批量）；停止维护 WinGet 工具链直到恢复分发。
   不建议停止：安全/可靠性投入、注入验证、文档门禁。

8. **如果只能解决三个问题，你会选择哪三个？**
   ① 修 P0-1 并补"确认成功"测试，同时把 serve/GUI 硬杀 mutating 与发布门禁缺口（拒发已发布版本、
   tag==HEAD、安装器绑定）一起收口；② 发布 0.10.0（发布前修 README 口径与六处散文数字，
   发布后 bump）；③ 补真实环境验证清单并执行（防"合成环境全绿、真实环境翻车"）。

9. **如果只能继续开发一个月，你会做什么？**
   第 1 周：S0a–S0f（P0、shutdown、发布门禁、假绿收口、审批文档/回写、GUI 四处"看到≠执行"）；
   第 2 周：修 README/数字，定版并发布 0.10.0，真实环境验证（MFT/回收站/安装器）；
   第 3 周：首页任务化/onboarding + 报告可执行摘要 + 审计/配置页打磨；
   第 4 周：收反馈、修 2–3 个用户痛点，准备下一次发布。**不再新增功能。**

10. **如果继续发展一年，你希望它成为一个什么样的产品？**
    一个 Windows 用户"敢用、看得懂、可回滚"的磁盘清理与整理工具：装完就能扫、报告能给行动、
    破坏性操作永远可预览/可恢复；同时是 AI 客户端里最可信的磁盘操作接口（两阶段确认、
    可审计、可取消）。不是功能最多的，而是最不容易出事的。

11. **从明天开始，第一件最值得做的事情是什么？**
    先修 P0-1：`lib/mcp/tools.js:750` 改用 `taskRes.victims` 构造 `results`，并在
    `test/mcp-protocol.js` 补 `dry-run → token → confirm:true` 成功路径用例（放回旧行必须变红）。
    这是一行代码加一个测试，今天就能做完；紧接着做 S0b/S0c（shutdown 语义、发布门禁），
    再进入 0.10.0 的发布准备。若今天只能做一件事，就做这一件。
