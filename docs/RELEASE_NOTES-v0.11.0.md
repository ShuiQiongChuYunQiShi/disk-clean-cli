# disk-clean v0.11.0 发布说明

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-26

> 发布日期：2026-12-26 ｜ 上一版本：v0.10.0（2026-12-23）
> 渠道：GitHub Release（npm 与 WinGet 分发仍暂停，见文末）

## 一句话

v0.11.0 把 v0.10.0 之后的 V9–V14 迭代交付：报告有了单源可执行摘要与“预计 vs 实际释放”、
oddities 闭环到扫描/报告/GUI、去重提供跨卷移盘预览、覆盖率新增函数指标与真实环境清单，
并把引擎从模块级单例重构为每次 run 独立实例（进程内并发真正并行）。

## 报告与清理结果

- **可执行摘要单源**：`lib/report.js` 的 `executiveSummary(rep)` / `actionForType()` 给每类给出
  标题、风险、可释放字节与建议动作；CLI 智能建议、Markdown、HTML 与 GUI 概览都只展示它。
- **预计 vs 实际释放**：`clean.execute` 执行后只累加确实已移走的项，返回实测 `freedBytes`；
  审计与 GUI 清理结果都显示实测值（不再是预计值）。

## 问题文件（oddities）闭环

- `scan --oddities`（MCP `oddities:true`、GUI 复选框、`schedule add --oddities`）在写盘前做一次
  有上限的只读体检，摘要写入报告 JSON 并随 Markdown 与归档保存；默认关闭。
- GUI 问题文件页优先展示最近报告的 `oddities` 摘要。

## 去重与跨卷

- **跨卷移盘预览（只读）**：`dedup.crossVolumePlan(groups)` 把每个跨卷组的副本集中到文件最多的盘
  （移动次数最少），按目标盘汇总可合并组数/字节与需移动的副本数；CLI、GUI 与 serve 均展示。

## 质量与真实环境

- **函数覆盖率指标**：`scripts/coverage.js` 计算跨进程函数覆盖率（披露指标，行覆盖阈值不变）。
- **真实环境清单**：`docs/REAL-ENVIRONMENT-CHECKLIST.md`（MFT 增量 vs `--refresh`、回收站往返、
  硬链接合并/回滚、SMART、配额等已在本机实测并记录）。

## 引擎

- **引擎实例化**：`lib/engine-core.js` 的模块级可变状态收进 `createEngine(argv)` 闭包，每次 `run()`
  一个独立实例；删除 `runSerialized`/`runChain`，进程内并发真正并行。`main`/`analyzeLooseDirs`
  不再导出；`engine-edge` 并发回归扩为 3 棵树断言不串号。
- `lib/serve.js` 的 `withEngineLock` 保留（保护“引擎调用 + 周边文件读写”的临界区）。

## 展示

- README（中英）头部加入真实 GUI 渲染的截图（`docs/images/`，演示数据，可由
  `scripts/capture-demo.js` 重新生成）。

## 升级与兼容

- 数据目录 `~/.disk-clean/` 向后兼容；报告 JSON 新增 `oddities` 可选字段（旧报告仍可读取）。
- MCP 工具集与 v0.10.0 相同（无新增/移除工具）；破坏性工具仍需 `confirm:true` + dry-run 签发的
  `confirmToken`。
- 无新增运行期依赖（仍只有 `jpeg-js`、`pngjs`）。

## 已知限制

- npm 渠道仍为 0.7.1、WinGet 清单为 0.9.0（待提 PR）：分发暂停期间请从 GitHub Releases 获取。
- 真实 MFT/USN、真实回收站、安装器静默安装等管理员路径在自动套件中使用合成镜像与注入执行器；
  本机真实环境清单见 `docs/REAL-ENVIRONMENT-CHECKLIST.md`（部分写操作仍需管理员/VM 补齐）。
- HTML 报告与 `lib/*` 内部提示仍为中文；`--lang en` 覆盖 CLI 壳层。
