# docs 索引

> 文档状态：现行 ｜ 最后校验 2026-12-31

> 维护元数据：最后校验 2026-12-31 ｜ 维护人：仓库维护者
> 本文件只做地图：每份文档标注**状态**（现行 / 历史 / 版本快照 / 计划），避免把旧结论当现状。

## 现行（当前依据）

| 文档 | 内容 | 维护方式 |
|---|---|---|
| [RELEASE-PLAYBOOK.md](RELEASE-PLAYBOOK.md) | 制作与发布 SOP（构建、门禁、发布、编码铁律） | 发布流程变更时更新 |
| [CAPABILITY-MATRIX.md](CAPABILITY-MATRIX.md) | 能力 × 入口矩阵（CLI/MCP/GUI） | `test/capability-matrix.js` 双向守门 |
| [COVERAGE-BASELINE.md](COVERAGE-BASELINE.md) | 覆盖率阈值、校准记录与证据缺口 | 阈值变更必须附原始输出 |
| [WHARF-APPROVAL.md](WHARF-APPROVAL.md) | 发布审批唯一路径（码头审批）与命令风险分级；本地人工审批已停用 | `test/wharf-doc-consistency.js` + `test/approval-gate.js` 守门 |
| [RELEASE-STATUS.json](RELEASE-STATUS.json) | 发布状态单一机读源（GitHub/npm/WinGet 当前状态与资产哈希） | `lib/release-status.js` 校验；`docs-consistency` C5b 与指南交叉核对 |
| [SAFETY.md](SAFETY.md) | 安全模型、威胁模型、安全不变量、为什么敢全盘扫描与边界/不担保项 | `docs-consistency` N 校验必需章节与关键概念 |
| [BRANCH-MATRIX.md](BRANCH-MATRIX.md) | 关键模块分支矩阵（决策分支 → 触发测试 → 注入验证记录） | `docs-consistency` N 校验关键模块与测试路径存在 |
| [BENCHMARKS.md](BENCHMARKS.md) | 性能基准库：合成数据集/真实盘/MFT 对照方法与参考数据（不是 CI 计时门禁；竞品需人工批准） | `test/bench-scan.js` 守计数一致性；结果追加留档 |
| [MAINTENANCE.md](MAINTENANCE.md) | 维护清单：周期检查（渠道状态、CI、依赖、issue 回访、规则缺口、基准、安全叙事）与反馈处理口径 | 每次周期检查后追加维护记录；`docs-consistency` 守门 |
| [DISTRIBUTION.md](DISTRIBUTION.md) | 分发渠道状态与恢复清单（GitHub/npm/WinGet/签名的人工闸门、预览、校验、回填与停止条件） | 分发状态变化时更新；权威状态见 `RELEASE-STATUS.json` |
| [CODE-SIGNING.md](CODE-SIGNING.md) | 代码签名方案对比（Azure Trusted Signing / OV / EV / 不签名）、成本量级、接入与验证流程 | 采购或接入签名后更新；未采购前只做评估 |
| [REAL-ENVIRONMENT-CHECKLIST.md](REAL-ENVIRONMENT-CHECKLIST.md) | 真实 Windows 环境验证清单（本机已实测项 + 待管理员/VM 项） | 每次发布前执行并保留证据 |
| [REMEDIATION-2026-12-29.md](REMEDIATION-2026-12-29.md) | 2026-12-29 复盘整改实施记录（A/B/C/F1 修复、行为测试、注入验证与未证事项） | 整改实施完成后更新；对应复盘 §5–8 |
| [REMEDIATION-2026-12-31.md](REMEDIATION-2026-12-31.md) | 2026-12-31 复盘整改实施记录（v0.24–v0.31 / R1–R9：预览绑定、收据语义、GUI 快扫、文案、测试加固、1M 基准、UNC、架构收敛） | 整改实施完成后更新；对应 2026-12-31 复盘 R1–R12 |
| [REMEDIATION-2027-01-02.md](REMEDIATION-2027-01-02.md) | 2027-01-02 实施记录（v0.32–v0.34 M5/statefile/R11；v0.35–v0.37 MCP 基准/流程改进/R9 拆分；发布与真机只读/R12） | 整改实施完成后更新；对应 2026-12-31 复盘与 2027-01-02 复盘/计划 |
| [REMEDIATION-PLAN-2027-01-02.md](REMEDIATION-PLAN-2027-01-02.md) | 2027-01-02 综合复盘整改计划（v0.38.0–v0.46.0：门面/reclaim 回灌/R1 补齐/边界 bug/假绿/阻塞互斥/单源/前端/竞品借鉴），供新会话按序执行 | 每版完成后更新执行状态表；对应综合复盘 |
| [../SECURITY.md](../SECURITY.md) | 安全漏洞的私下报告渠道与披露政策 | 渠道变化时更新 |

## 快照（当时事实，不代表现状）

> 下面的复盘/方向文档是**时间点快照**；其中“未发布/未做/旧工具数”等结论可能已被后续版本改变。
> 需要现状时以现行文档、CHANGELOG 与最新复盘为准。

| 文档 | 当时内容 | 说明 |
|---|---|---|
| [DIRECTION-REVIEW-2026-12-12.md](DIRECTION-REVIEW-2026-12-12.md) | 方向复盘（截至 v0.8.1）：竞品、MCP 协议差距、下一步排序 | MCP token / 相似图片 / MFT 默认化等已在 v0.9.0 落地 |
| [RETROSPECTIVE-2026-12-21.md](RETROSPECTIVE-2026-12-21.md) | 2026-12-21 综合复盘与整改（30 提交、五维、债与固化缺口） | 其中 v0.9.0 未发布等状态已被同日发布取代 |
| [RETROSPECTIVE-2026-12-21-POST-RELEASE.md](RETROSPECTIVE-2026-12-21-POST-RELEASE.md) | v0.9.0 发布后全面复盘：架构/代码/功能 UI、固化与债务、整改与方向建议 | 快照 |
| [COMPREHENSIVE-REVIEW-2026-12-22.md](COMPREHENSIVE-REVIEW-2026-12-22.md) | 2026-12-22 综合复盘、健康度审计与战略规划（30 提交、六维审计、历史闭环验收、路线图） | 快照；P0 hardlink/发布链缺口等已在 v0.10.0 与 D1–D6 处理 |
| [ROADMAP-REVIEW-2026-12-26.md](ROADMAP-REVIEW-2026-12-26.md) | 2026-12-26 路线图后段复盘：M1–M6 / L1–L5 现状盘点与 R1–R8 版本化计划 | 快照；D1–D6 完成后的现状基准；R1–R8 验收见 12-27 综合复盘 |
| [COMPREHENSIVE-REVIEW-2026-12-27.md](COMPREHENSIVE-REVIEW-2026-12-27.md) | 2026-12-27 综合复盘、健康度审计与未来战略规划（30 提交、六维审计、历史闭环验收、P1 缺陷与路线图） | 快照；基线 `337bfc2`（v0.12–v0.15 未发布） |
| [COMPREHENSIVE-REVIEW-2026-12-29.md](COMPREHENSIVE-REVIEW-2026-12-29.md) | 2026-12-29 综合复盘、候选版验证与四周计划（只读保护、预览授权、清理收据） | 快照；基线 `98832ed`（v0.12.0 本地候选） |
| [COMPREHENSIVE-REVIEW-2026-12-29-2.md](COMPREHENSIVE-REVIEW-2026-12-29-2.md) | 2026-12-29 第二次综合复盘（保留子树、确认后变化、计量反例与同提交 CI 复核） | 快照；基线 `98832ed`，含四周取舍与交付判断 |
| [COMPREHENSIVE-REVIEW-2026-12-31.md](COMPREHENSIVE-REVIEW-2026-12-31.md) | 2026-12-31 综合复盘：A–G 承诺验收（A/B/C/D/E/F 落地、G 未做）、30 提交复盘、残留 R1–R12、路线与验证证据 | 快照；基线 `40ec815`（v0.12.0 本地候选，pending） |
| [SELF-REVIEW-2027-01-02.md](SELF-REVIEW-2027-01-02.md) | 2027-01-02 自我复盘：v0.24–v0.34 闭环验收、33 组注入、发布准备度（guide 过期 / notes 缺口 / NPM_TOKEN）与流程自评 | 快照；基线 `40ec815`→`2277322`（候选 `454008b`，v0.12.0 发布前） |
| [COMPREHENSIVE-REVIEW-2027-01-02.md](COMPREHENSIVE-REVIEW-2027-01-02.md) | 2027-01-02 综合复盘（多角色 + 竞品 Top5 + 交叉验证）：架构/开发/前端/产品/测试五维评审、码头只读扫描、优劣势与改进路线 | 最新快照；基线 `0796c9b`（v0.12.0 已发布；v0.35–v0.37 未发布） |

## 历史 / 归档（记录当时，不代表现状）

| 文档 | 当时内容 | 为什么保留 |
|---|---|---|
| [OPTIMIZATION-PLAN.md](OPTIMIZATION-PLAN.md) | v0.4–v0.5 优化计划 | 文首已标注历史归档；引用的路径多已删除 |
| [PROCESS-REVIEW.md](PROCESS-REVIEW.md) | v0.1.0–v0.3.1 制作/发布复盘与错误清单 | 可复用教训；§7 为 GUI 历史错误表 |
| [PRODUCT-REVIEW.md](PRODUCT-REVIEW.md) | 2026-09-12 产品评估 | 部分结论已被后续版本解决 |
| [GUI-PLAN.md](GUI-PLAN.md) | GUI 设计与验收点 | 设计来源；部分实现已变（如 `asInvoker`） |
| [PLAN-v0.7.md](PLAN-v0.7.md) | v0.7 迭代计划 | 已完成 |
| [SOP-UPGRADE-PLAN.md](SOP-UPGRADE-PLAN.md) | 流程约束升级记录 | 历史 |
| [COMPETITIVE-ANALYSIS-2026-11-12.md](COMPETITIVE-ANALYSIS-2026-11-12.md) | 2026-11-12 竞品分析 | 数据快照；最新见 DIRECTION-REVIEW |
| [CASE-STUDY-2026-12-27.md](CASE-STUDY-2026-12-27.md) | 2026-12-27 真实 C 盘清理复盘（97.1%→82.1%，约 +75 GB；暴露 4 个产品缺口） | 案例素材；缺口已映射到 v0.12.0–v0.15.0 |
| [demo-report.md](demo-report.md) / [demo-scan.txt](demo-scan.txt) | 示例输出 | 展示用 |

## 版本快照（按版本，不可回改）

- 根目录 [CHANGELOG.md](../CHANGELOG.md)：按版本倒序的变更记录。
- `RELEASE_NOTES-v<ver>.md`：每个版本面向用户的说明（v0.2.0 起）。
- `release-guide-v<ver>.md`：每次发布的执行指南（v0.7.1 起），顶部状态由发布人回填。
- 发布状态主源：[RELEASE-STATUS.json](RELEASE-STATUS.json)（GitHub/npm/WinGet 渠道状态与资产哈希；改发布状态先改它，再同步指南/README）。

现有版本快照：

- Release Notes：[v0.2.0](RELEASE_NOTES-v0.2.0.md)、[v0.5.0](RELEASE_NOTES-v0.5.0.md)、[v0.6.0](RELEASE_NOTES-v0.6.0.md)、[v0.7.0](RELEASE_NOTES-v0.7.0.md)、[v0.7.1](RELEASE_NOTES-v0.7.1.md)、[v0.7.2](RELEASE_NOTES-v0.7.2.md)、[v0.8.0](RELEASE_NOTES-v0.8.0.md)、[v0.8.1](RELEASE_NOTES-v0.8.1.md)、[v0.9.0](RELEASE_NOTES-v0.9.0.md)、[v0.10.0](RELEASE_NOTES-v0.10.0.md)、[v0.11.0](RELEASE_NOTES-v0.11.0.md)、[v0.12.0](RELEASE_NOTES-v0.12.0.md)（已发布）
- 发布指南：[v0.7.1](release-guide-v0.7.1.md)、[v0.7.2](release-guide-v0.7.2.md)、[v0.8.0](release-guide-v0.8.0.md)、[v0.8.1](release-guide-v0.8.1.md)、[v0.9.0](release-guide-v0.9.0.md)、[v0.10.0](release-guide-v0.10.0.md)、[v0.11.0](release-guide-v0.11.0.md)、[v0.12.0](release-guide-v0.12.0.md)（已发布）

> v0.8.0 未单独发布（内容并入 v0.8.1）；v0.11.0 已于 2026-12-26 发布 GitHub Release（tag `v0.11.0`）；**v0.12.0 已于 2027-01-02 发布 GitHub Release**（tag `v0.12.0` → `0349d54`；码头审批 `AR-20270102-0001-f851`）；npm 渠道仍为 0.7.1；WinGet 0.9.0 待提 PR（分发暂停）。
