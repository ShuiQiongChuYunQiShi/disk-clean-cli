# disk-clean v0.4 优化计划（按阶段开发）

> 文档状态：历史归档（不代表现状） ｜ 最后校验 2026-12-22

> **⚠ 本文件是历史计划归档，不是当前待办。** 三段内容（v0.4.0 / v0.4.1 / v0.5.0）全部已执行完毕，
> 仓库当前版本为 **v0.5.0**（2026-09-11 发布）。阅读时注意：
> - v0.4.0 与 v0.4.1 两段的**任务对象已随 v0.5.0 删除**（`plugin/`、`plugins/dsk-helper.js`、
>   `scripts/sync-rules.ps1`、`test/rules-parity.js`、`docs/SYNC-CHECKLIST.md`、`docs/RULES-DIFF.md`
>   均不存在）。这两段的"阶段一~七"任务**不可照做**，只作历史记录。
> - 当前权威 SOP 见 `docs/RELEASE-PLAYBOOK.md`；当前演进状态见 `ROADMAP.md` 与 `CHANGELOG.md`。
> - 各段标题下的"待执行/等确认后开工"等状态头是**撰写当时的**状态，已被后续发布取代。

> 状态：**已完成（历史归档）** ｜ 版本目标：v0.4.0（已发布 2026-08-21） ｜ 制定日期：2026-08-21
> 原则：**先架构止血 → 再功能增强 → 再工程固化 → 最后回归发布**。每阶段独立可交付、可验收、可回滚。
> 关联文档：`docs/RELEASE-PLAYBOOK.md`（制作/发布 SOP）、`docs/PROCESS-REVIEW.md`（1–27 + G1–G53 缺陷/决策清单）、`docs/GUI-PLAN.md`（GUI 设计）。
> 本计划文件是权威路线图；技能（SKILL.md）只做索引指针，不复制本文件内容。

---

## 0. 现状基线（为什么需要这份计划）

| 维度 | 现状 | 问题 |
|---|---|---|
| 代码架构 | 同一套引擎逻辑存在两份：`lib/engine.js`（桌面 CLI/SEA）+ `plugins/dsk-helper.js`（DSH 插件） | **双份改**：规则表、阈值、垃圾判定、查重逻辑各自维护，漏一处就"插件有/桌面没有"；本轮 fallback 查重、junk 路径、健康增强已在两边各改一遍 |
| UI 信息架构 | 主页报告区 4 Tab（v0.3.2 新增）与左侧高级 8 Tab 功能重叠、渲染逻辑各自独立 | 两套导航割裂：用户扫描后在主页看结果，要跳左侧高级页找整理/去重/健康；重复的 DOM 构建函数两处维护 |
| 健康页 | 单次快照（温度/寿命/错误数） | 无趋势：磁盘故障最有价值的信息是"随时间变化"，当前看不到 |
| 重复文件 | 扫描期查重（快但可能空）+ 高级·去重（深度全盘）两个入口 | 用户困惑"主页说没有、去重页却有"；桌面版主页 Tab 只有跳转链接，未内嵌深度查重 |
| 安全 | 删除=移入回收站+审批+审计；serve.js 已有 restorePoint 钩子 | 还原点钩子未接 UI；无"回收站定向恢复"入口 |
| 发布链路 | bump/push/release 均为手工步骤 | G46（PS 编码毁文件）、G47（checkout 抹掉好改动）、代理坑（127.0.0.1:7890 挂了 push 就废）都是手工操作踩出来的 |
| 文档/技能 | 桌面版与插件文档各写各的，SYNC 靠习惯 | 文档漂移开始出现（RELEASE-PLAYBOOK §3.5 未跟上 rep-tabs）；缺少"每轮改动→更新点"的强制清单 |

---

## 阶段一：代码架构 —— 规则单源（止血，最高优先）

**目标**：终结"双份改"。让规则表/阈值/分类映射成为**单一来源**，`lib/engine.js` 与 `plugins/dsk-helper.js` 都引用它。
**策略**：选方向 B（只抽规则表，不合并整个引擎）。理由：合并整个引擎风险大（SEA 打包、插件 require 路径、行为回归），抽规则表改动面最小、收益立即兑现。

### 任务清单

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 1.1 | **盘点差异**：diff 两份引擎，列出所有规则表/阈值/函数清单（EXT_CAT、JUNK_RULES、USER_ZONE_SEGS、APP_ZONE_SEGS、AUTO_SKIP、PROG_NAME_HINTS、PROG_EXT、PROG_DIR_HINTS、ORG_CAT_MAP、DIR_CAT_RULES、DUP_* 阈值、STALE_MS、LOOSE_MIN/LOOSE_MS、MAX_DEPTH、TEMP_SEG 等） | `lib/engine.js` vs `plugins/dsk-helper.js` | 输出一份"差异对照表"落盘 `docs/RULES-DIFF.md`，标出哪些一致、哪些漂移 |
| 1.2 | **创建 `lib/rules.js`**：export 上述全部规则表与阈值常量（只读对象，`Object.freeze` 顶层） | 新建 `lib/rules.js` | `node -e "require('./lib/rules.js')"` 无报错；与两份引擎当前值逐项一致 |
| 1.3 | **桌面引擎改为引用**：`lib/engine.js` 顶部 `const R = require('./rules.js')`，删除本地重复定义 | `lib/engine.js` | `node --check` 过；`node bin/disk-clean.js scan <test> --suggest --json` 与改造前输出逐字段一致 |
| 1.4 | **插件引擎引用**：`plugins/dsk-helper.js` 引用规则。**路径决策**（关键）：插件是独立 node 子进程，可用相对 require；但插件会被复制到三处（product/install/repo），rules.js 也要随三处同步。**推荐做法**：插件目录放一份 `plugins/dsk-rules.js`（由同步脚本从 `lib/rules.js` 生成/复制），dsk-helper.js `require('./dsk-rules.js')` | `plugins/dsk-helper.js`、新建 `plugins/dsk-rules.js` | 插件扫描输出与桌面版对同一测试树完全一致 |
| 1.5 | **同步脚本固化**：`scripts/sync-rules.ps1`（或并入既有同步流程）：`lib/rules.js` → `plugins/dsk-rules.js` 复制 + MD5 校验 + 三处同步（product/install/repo） | 新建 `scripts/sync-rules.ps1` | 改一条规则 → 跑脚本 → 两边 + 三处全部更新，MD5 一致 |
| 1.6 | **行为回归**：同一测试树（含重复/垃圾/散落目录）分别用桌面引擎与插件引擎扫描，diff JSON | 测试脚本/手动 | `summary/category/junk/suggestions` 完全一致（时间戳除外） |

**工作量**：M（1-2 天） ｜ **风险**：低-中（require 路径、SEA 打包内 `lib/rules.js` 会被 esbuild 正常 bundle）｜ **依赖**：无
**里程碑**：改一条规则只改一处 + 双端回归一致。

---

## 阶段二：UI 架构 —— 导航统一 + 渲染复用（中等优先）

**目标**：消灭"主页报告 Tab 与高级 8 Tab"两套重复 UI 的维护面，明确各自定位。
**定位决策**（建议，执行前与用户确认一次）：
- **主页报告 Tab = 行动面板**：只读概览 + 一键动作（清理/查重入口/整理入口），默认呈现"现在该做什么"
- **高级 Tab = 深度分析**：组织/去重/配额/MFT/健康/计划/配置/审计的完整工具

### 任务清单

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 2.1 | **渲染函数复用盘点**：grep 找出 `gui/web/app.js` 中主页报告渲染与高级页渲染的重复构建函数（card/item-list/gauge/table/confirm 流程） | `gui/web/app.js` | 输出复用清单（哪些函数两处调用、哪些重复定义） |
| 2.2 | **抽取 `gui/web/ui-kit.js`**：通用 DOM 构建器（`card()`、`itemList()`、`gauge()`、`badge()`、`statCard()`、`confirm2()` 双确认流程），主页与高级页共用；`index.html` 引入该文件 | 新建 `gui/web/ui-kit.js`、`gui/web/index.html`、`gui/web/app.js` | 首页与高级页渲染结果与重构前视觉一致（headless DOM 对比）；无重复函数（grep 计数下降） |
| 2.3 | **双向跳转**：主页报告 Tab 卡片动作 ↔ 高级页互跳（已有单向：卡片→switchView；补高级页"回到报告"按钮） | `gui/web/app.js` | 双向可达，路径记忆（从清理中心跳到整理页后返回仍停在清理中心） |
| 2.4 | **插件面板对齐**：DSH 插件 `client.js` 的 5 Tab 定位与桌面版一致（概览/清理/重复/整理/健康），确认无第三套重复（插件面板是 React，桌面是原生 DOM，不做代码级复用，只对齐**信息架构与文案**） | `plugins/disk-analyzer/client.js` | 两边的 Tab 名称/顺序/动作语义一致 |

**工作量**：L（2-3 天）｜ **风险**：中（重构渲染可能引入视觉回归；需 headless 对比）｜ **依赖**：阶段一（避免在漂移代码上重构）
**里程碑**：任一 UI 改动只改一处；主页/高级页导航心智清晰。

---

## 阶段三：功能增强（按价值排序，各自独立可交付）

### 3.1 健康趋势（最高价值/最低成本）

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 3.1.1 | `lib/health.js` 追加历史：`check()` 成功后把快照 `{ts, name, temp, wear, errors(read+write uncorr), poh}` 追加到 `~/.disk-clean/health-history.json`（按盘名分组，每组上限 100 条，超出丢弃最旧） | `lib/health.js` | 连续 2 次 check 后历史文件含 2 条；重启进程不丢 |
| 3.1.2 | `/api/health-check` 返回 `trend: {name: [{ts,temp,wear,err}...]}` | `lib/serve.js` | API 响应含 trend 字段 |
| 3.1.3 | 健康页画迷你趋势：每盘温度/寿命/错误数三条 SVG polyline（手写、零依赖，时间跨度=历史条数） | `gui/web/app.js`、`gui/web/ui-kit.js`、`gui/web/style.css` | headless 渲染含 `<svg>` 趋势元素；空历史时优雅降级为"—" |
| 3.1.4 | （插件对齐）`host.js` doHealth 同样落历史文件 + RPC 返回 trend | `plugins/disk-analyzer/host.js`、`plugins/disk-analyzer/host.static5.js` | 插件健康 Tab 出现趋势 |

**工作量**：S-M（1 天）｜ **风险**：低

### 3.2 重复文件入口统一：主页内嵌深度查重

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 3.2.1 | 桌面主页"重复文件"Tab：内嵌「深度全盘查重」按钮（调 `/api/dedup {roots: lastScanRoots}`，进行中显示 loading + 进度文案，完成就地渲染分组表） | `gui/web/app.js` | 主页 Tab 内完成 快速查重说明 → 深度查重 → 结果分组 → 硬链接/回收站动作全流程，无需跳高级页 |
| 3.2.2 | 明确文案区分：快速查重（用户区+浅层，扫描期自动）vs 深度查重（全盘哈希，需数分钟） | `gui/web/app.js`（i18n zh/en） | 文案无歧义 |
| 3.2.3 | 深度结果动作：硬链接合并（走 `/api/dedup {hardlink:true}`，确认弹窗）+ 全部移入回收站（走 `/api/clean {type:'duplicates'}`，但注意**深度结果不在扫描建议白名单**——需在 serve.js 增加"按传入组校验"的 duplicates 变体或标注仅支持硬链接，二选一，执行前确认） | `lib/serve.js`、`gui/web/app.js` | 动作可用且安全（不可越权删除白名单外路径） |
| 3.2.4 | 插件面板对齐：已有深度查重（上一轮完成），只需确认文案与桌面一致 | `plugins/disk-analyzer/client.js` | — |

**工作量**：M（1 天）｜ **风险**：中（3.2.3 的校验变体涉及安全模型，需谨慎设计）

### 3.3 文件年龄分布（免费功能感）

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 3.3.1 | 概览 Tab 加「文件年龄分布」横条：`report.timeBuckets.modified`（年份→字节数，引擎已有）渲染为水平条（年份×字节占比） | `gui/web/app.js`、`gui/web/ui-kit.js` | 扫描后概览 Tab 出现年份分布；无 timeBuckets（旧报告）时隐藏 |
| 3.3.2 | 插件面板概览对齐（可选） | `plugins/disk-analyzer/client.js` | — |

**工作量**：S（0.5 天）｜ **风险**：低

### 3.4 安全闭环：还原点 + 回收站定向恢复

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 3.4.1 | **清理前还原点 UI**：`serve.js` 已有 `body.restorePoint && !dryRun` 钩子（调 `restoreLib.create`），前端确认弹窗加「创建还原点（默认勾选）」；审计记录还原点 id | `gui/web/app.js`、`lib/serve.js`（确认钩子完整） | 清理弹窗可见还原点选项；审计日志含还原点 id |
| 3.4.2 | **还原点入口**：配置/审计页列出最近还原点 + 「恢复」按钮（调 `restoreLib` 现有能力，确认 API 形态后接线） | `gui/web/app.js`、`lib/serve.js` | 从 UI 触发一次恢复流程（dryRun 预览→确认） |
| 3.4.3 | **回收站枚举/恢复**（P2，工作量中）：新增 `/api/recycle-list`（枚举 `C:\$Recycle.Bin` 条目，Shell.Application 或解析 `$I/$R` 文件对）与 `/api/recycle-restore`；审计页/清理中心加「回收站恢复」入口 | `lib/` 新模块或 `lib/clean.js`、`lib/serve.js`、`gui/web/app.js` | 列出最近清理项（名称/原路径/时间/大小），勾选可恢复 |
| 3.4.4 | 插件对齐：DSH 审批流已是硬门槛，还原点可后置 | `plugins/disk-analyzer/*` | — |

**工作量**：M-L（2-3 天，3.4.3 大头）｜ **风险**：中（回收站 $I/$R 解析在部分系统差异大；先做 PowerShell Shell.Application 方案验证）

---

## 阶段四：工程固化 —— 发布链路 + 文档同步机制（防复发）

### 4.1 版本 bump 脚本固化

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 4.1.1 | `scripts/bump-version.js <from> <to>`：四源（`bin/disk-clean.js VER`、`lib/serve.js VER`、`DiskCleanUi.csproj Version/FileVersion/InformationalVersion`、`package.json version`）+ `installer/disk-clean-ui.iss MyAppVersion` + `gui/web/index.html verLabel` 一次性替换；Node 读写（UTF-8 无 BOM）；缺失目标时 MISS 报错不静默 | 新建 `scripts/bump-version.js` | `node scripts/bump-version.js 0.3.2 0.4.0` 后 grep 全部版本一致、无 BOM、`node --check` 过 |
| 4.1.2 | 更新 `gui-development` 技能坑 #7：替换必须用此脚本（替代 G46 手工教训） | `plugin/skills/gui-development/SKILL.md` | 技能内容同步三处 |

**工作量**：S（0.5 天）｜ **风险**：低

### 4.2 push 脚本（代理容错）

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 4.2.1 | `scripts/push.ps1`：读取 git 代理配置 → 先带代理 push，失败自动 `-c http.proxy= -c https.proxy=` 直连重试 → 输出结果并 `ls-remote` 校验本地=远端 | 新建 `scripts/push.ps1` | 代理挂/不挂两种情况都能 push 成功并校验 |

**工作量**：S（0.5 天）｜ **风险**：低

### 4.3 Release 发布脚本

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 4.3.1 | `scripts/publish-release.ps1 <ver>`：`git tag` + push tag → `gh release create`（非 draft，notes 从 `docs/RELEASE-NOTES-<ver>.md` 读）→ 5 资产后台上传（`--clobber`）→ API 校验 draft=false → 下载 setup+引擎 sha 双向核对 → 重算 `dist/SHA256SUMS.txt` | 新建 `scripts/publish-release.ps1` | 一条命令完成 v0.4.0 发布全流程，末位输出校验 MATCH=True |
| 4.3.2 | 与 `github-release-publish` 技能互相引用（技能=指针，脚本=执行） | `plugin/skills/github-release-publish/SKILL.md` | 技能文档说明"直接跑脚本即可" |

**工作量**：M（1 天）｜ **风险**：中（gh token、后台任务、超时处理需按 v0.3.1 发布经验实现）

### 4.4 文档/技能同步机制

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 4.4.1 | 新建 `docs/SYNC-CHECKLIST.md`：每轮功能/修复改动必须更新的位置清单——①`lib/`（桌面引擎）②`plugins/`（插件引擎/面板）③`gui/web/`（桌面 UI）④`docs/RELEASE-PLAYBOOK.md` ⑤`docs/PROCESS-REVIEW.md` ⑥`plugin/skills/*`（全局技能）⑦三处同步（product/install/repo）⑧MD5 校验 ⑨commit+push | 新建 `docs/SYNC-CHECKLIST.md` | 本计划每阶段收尾时逐项打勾 |
| 4.4.2 | RELEASE-PLAYBOOK §3.5 补 v0.3.2 桌面改动（rep-tabs/清理中心/健康增强/查重 fallback）+ 引用本计划 | `docs/RELEASE-PLAYBOOK.md` | 文档与实际代码一致 |
| 4.4.3 | 技能指针更新：`gui-development`/`dsh-plugin-creation`/`release-sop` 引用本计划文件路径 | 三份 SKILL.md | 技能三处同步 MD5 一致 |

**工作量**：S（0.5 天）｜ **风险**：低

---

## 阶段五：回归、发布与收尾

| # | 任务 | 验收 |
|---|---|---|
| 5.1 | **全量回归矩阵**（每阶段后执行增量，最后全量）：CLI 全命令、API 矩阵（drives/scan/cancel/clean×4/organize plan-apply-rollback/dedup scan-hardlink-rollback/health/mftscan/quota/schedule/config/audit）、真机扫描（D 盘全量，三重断言：roots==所选 / totalBytes≤容量 / categorySum==totalBytes） | 全绿；数据一致性断言 0 差 |
| 5.2 | **双端一致性回归**：桌面 SEA vs 插件引擎同一测试树输出 diff | 完全一致（阶段一后每轮保持） |
| 5.3 | **headless DOM 回归**：主页 4 Tab 渲染、健康趋势 SVG、无 JS 错误 | `--headless=new` + 独立 user-data-dir；`Uncaught|ReferenceError|TypeError` 为零 |
| 5.4 | **静默安装 + 启动验证**：安装 exit=0 → 引擎版本 → 健康 → 页面 200 | 全过 |
| 5.5 | **版本 bump → 构建 → 发布**：`bump-version.js` → `build-installer.ps1` → `publish-release.ps1` | 发布链路一次成功；GitHub 下载 sha 双向 MATCH |
| 5.6 | **复盘更新**：PROCESS-REVIEW 补本轮新坑（预计 G48+）；SYNC-CHECKLIST 全勾 | 文档与代码一致 |
| 5.7 | **三处同步 + 提交推送**：MD5 校验 + `push.ps1` | local=remote |

---

## 总体依赖与顺序

```
阶段一（规则单源）  ← 一切功能改动的地基，先做
   ↓
阶段二（UI 架构）   ← 依赖阶段一（不在漂移代码上重构）
   ↓
阶段三（功能增强）  ← 3.1 健康趋势 可并行于 3.2/3.3；3.4 安全闭环独立
   ↓
阶段四（工程固化）  ← 4.1-4.3 工具脚本可在阶段三期间并行开发；4.4 每阶段收尾执行
   ↓
阶段五（回归发布）  ← v0.4.0 发布
```

## 优先级裁决（如只做一半）

- **必做**：阶段一（止血）+ 阶段四 4.1/4.2（bump/push 脚本，防再次踩 G46/G47/代理坑）
- **强烈建议**：阶段三 3.1（健康趋势，性价比最高）
- **可选**：阶段二（UI 重构，收益长线但风险中）、阶段三 3.4（安全闭环，工作量最大）

## 风险登记

| 风险 | 等级 | 缓解 |
|---|---|---|
| 规则单源后 SEA 打包或插件 require 路径异常 | 中 | 阶段一 1.6 双端回归兜底；esbuild 正常 bundle lib/rules.js |
| UI 重构视觉回归 | 中 | headless 前后 DOM 对比；ui-kit 抽取时保持 class 名不变 |
| 回收站 $I/$R 解析跨系统差异 | 中 | 先 PowerShell Shell.Application 方案，验证后再扩展 |
| 深度查重结果删除越权 | 中 | 3.2.3 二选一决策（仅硬链接 or 新增按组白名单校验），执行前评审 |
| 健康趋势文件无限增长 | 低 | 每组上限 100 条 + 修剪 |

---
---

# v0.4.1 迭代计划（历史归档；已随 v0.5.0 发布完成）

> **⚠ 以下任务对象在本轮之后已不存在**：`plugin/` 形态于 v0.5.0 整体删除，因此涉及
> `plugins/dsk-helper.js`、`plugins/disk-analyzer/*`、`plugins/dsk-rules.js`、`scripts/sync-rules.ps1`、
> `test/rules-parity.js`、`docs/SYNC-CHECKLIST.md`、`docs/RULES-DIFF.md` 的条目**均已作废**，勿照做。
> 其中仍有效的成果（安全闸门单源 `lib/guard.js`、版本单源 `lib/version.js`、引擎核心单源
> `lib/engine-core.js`、回收站恢复、npm 分发线）已落地并保留。

> 状态：**已完成**（v0.4.1 已于 2026-08-25 发布；原文"等确认后开工"为撰写当时状态）
> 编号说明：**阶段编号从本迭代重新起算（阶段一~七）**，不接续 v0.4.0 计划中的阶段一~五（那些为历史记录）。
> 本轮聚焦：**真问题修复（安全/数据风险）→ 刹车线补硬 → 引擎核心架构单源 → 回收站恢复 → npm 分发线 → 文档债清偿**。

### 已确认决策（2026-08-21）

| 决策点 | 结论 |
|---|---|
| 版本 | **v0.4.1**（安全迭代非大版本） |
| OneDrive | 简化方案：**过滤 + 明确提示「不处理」**，不做多层硬拒绝 |
| 引擎合并 | 仓库内 require 上溯真共享 + 分发副本降级为带校验的构建产物 |
| 回收站范围 | **A：仅本工具清理过的项**（审计日志精确匹配，不枚举无关删除） |
| 一键全清 | 要，但**自动执行仅限低风险**（临时缓存+空目录）；中/高风险仍逐项用户同意；全程审计 |
| npm 包名 | 裸名 `disk-clean`（尽快占坑） |
| npm 发布 | 发布目标 = npmjs.com（全球 JS 注册表）；到阶段五时**提醒用户注册账号**，最终发布由用户执行或提供 automation token |
| 主力入口 | **桌面版主力**持续打磨；插件面板功能同步 |

## 现状补充盘点（v0.4.0 后新发现）

| # | 发现 | 严重度 | 说明 |
|---|---|---|---|
| N1 | **OneDrive 占位文件脱水**：去重哈希打开"仅在线"占位文件会触发静默下载（可能拉 GB 级云端内容占满 C 盘）；且清理 OneDrive 文件虽进本地回收站，**云端副本同步删除**——"可恢复"承诺对云失效 | 🔴 高 | 扫描统计无害（stat 不触发下载），危害在哈希与破坏性建议两个环节 |
| N2 | serve.js 无 Host 头校验 → DNS rebinding 暴露面（恶意网页把域名 rebind 到 127.0.0.1 绕过 CORS） | 🟠 中 | 本地+token 缓解，但刹车线不该靠运气 |
| N3 | serve.js 无请求体大小上限 | 🟡 低 | 同上，顺手修 |
| N4 | `/api/health-check` 每次调用都 spawn PowerShell（2-5s）且追加历史 → 快速切 Tab 产生噪声趋势点 | 🟡 中 | UX + 数据质量 |
| N5 | `rules-parity.js` 默认指向本机绝对路径，CI 上静默 SKIP——**CI 实际只跑 4/5 套件，最关键的双端一致性没被守门** | 🟠 中 | 我上轮交付的缺陷 |
| N6 | HTTP 层（鉴权/路由/静态白名单/防穿越）零自动化测试 | 🟠 中 | serve 是所有破坏性操作的闸门 |
| N7 | `package.json` description 疑似编码损伤（`CLI 鈥?`）、缺 repository/bugs/homepage、scripts.check/smoke 过时 | 🟡 低 | npm 分发前必须清理 |
| N8 | 文档债：RELEASE-PLAYBOOK §3.5 未跟上 v0.3.2–v0.4.0 桌面改动；GUI-PLAN 状态头停在 v0.3.x | 🟡 中 | SYNC-CHECKLIST 列了但没执行，复现了锐评警告的漂移 |
| N9 | engine.js(48KB) 与 dsk-helper.js(~45KB) 核心逻辑仍为两份完整拷贝（阶段一只抽了规则表，未抽引擎逻辑） | 🟠 架构 | 锐评"上帝文件"+"复制缓解重复"的根源 |

---

## 阶段一（P0）：安全与正确性修复

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 1.1 | **OneDrive 不处理 + 明确提示**（简化决策：云数据风险高，只提示不处理）：①查重候选收集跳过路径含 `\onedrive\` 段的文件（防哈希触发云端静默下载）；②stale-large / empty-dirs / duplicates 建议项过滤 OneDrive 路径；③报告与 UI 显著提示条「OneDrive 云端文件不参与查重与清理（避免触发云端下载与删除）」；④扫描统计保留 OneDrive 数据（总大小/类别报告完整）。可选加固一行：clean.validate 对 OneDrive 路径拒绝（防服务端直传绕过） | `lib/engine.js`、`plugins/dsk-helper.js`、`gui/web/app.js` i18n | 测试树含 `\OneDrive\` 占位文件：无 dup 候选、三类建议均不含该路径、页面出现提示条；普通文件行为不变 |
| 1.2 | **Host 校验 + body 上限**：请求 Host 必须 ∈ {127.0.0.1:port, localhost:port} 否则 403；Content-Length > 8MB 返回 413 | `lib/serve.js` | WebView2 正常访问不受影响；伪造 Host 被拒；超大 body 413 |
| 1.3 | **health 缓存与节流**：`/api/health-check` 服务端结果缓存 TTL 30s；`appendHistory` 同盘写入间隔 ≥60s | `lib/serve.js`、`lib/health.js`、插件双 host 对齐 | 连续两次调用第二次 <100ms；60s 内多次 check 历史仅 +1 条 |

| 1.4 | **审计日志轮转**：~/.disk-clean 审计与 .dsk-audit.json 超过 1000 条时修剪保留最近 1000 条（防无限增长） | lib/audit.js、插件 host | 超限后写入自动修剪；最近记录不丢 |
**工作量**：M（1 天）｜**依赖**：无

---

## 阶段二（P0）：测试补强 —— 把 CI 刹车线变硬

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 2.1 | rules-parity 默认 helper 路径改为仓库副本 `plugin/plugins/dsk-helper.js`（env 可覆盖），CI 真跑不再 SKIP | `test/rules-parity.js` | CI 日志出现 PASS rules-parity |
| 2.2 | 新增 `test/serve-integration.js`：临时端口起 serve → 断言 ①无 token 401 ②带 token health/drives 200 ③clean dryRun 预览可用 ④静态 `../` 穿越 403/404 ⑤cancel 未知任务 404 ⑥伪造 Host 403 ⑦超大 body 413 | 新建 `test/serve-integration.js` | 全部断言通过，接入 all.js |
| 2.3 | package.json 清理（配合阶段五 npm）：description 编码核实（已确认文件本身无损坏，是控制台显示问题）、补 repository/bugs/homepage、`scripts.test = node test/all.js`、check 覆盖全部 lib/gui 文件 | `package.json` | npm view 字段正常；npm test 可跑 |
| 2.4 | OneDrive 用例并入 edge/safety 套件（1.1 的验收固化） | `test/engine-edge.js` 或新建 | CI 持续守门 |

**工作量**：M（1 天）｜**依赖**：阶段一（1.2/1.3 的断言）

---

## 阶段三（P1）：架构 —— 引擎核心单源（结构化共享，非脚本副本）

**设计定稿**（回应"换成副本不还是一个文件吗"）：

```
唯一可编辑源：lib/engine-core.js
  （walk/pool/状态机/hashGroup/buildSuggestions/analyzeLooseDirs/finalize/
    buildMarkdown/--dir/--organize/--fix-shortcuts/--restore-shortcuts 模式处理）

仓库布局（开发态）：结构化共享，零拷贝
  plugin/plugins/dsk-helper.js:
    try { R = require('../../../lib/engine-core.js') }     ← 相对 require 上溯到仓库 lib/
    catch { R = require('./dsk-engine-core.js') }          ← 分发布局回退到构建产物

分发布局：plugins/dsk-engine-core.js 为「构建产物」而非第二源
  - 文件头：GENERATED FROM lib/engine-core.js — DO NOT EDIT（含源哈希）
  - scripts/build-plugin.js 从源生成（sync-rules.ps1 升级合并）
  - 三重防漂移校验进 test/all.js：
      ①rules-parity 行为一致（已有）
      ②产物新鲜度：重新生成内容 === 已提交内容
      ③DO-NOT-EDIT 头存在性
```

被否备选：插件 spawn 已安装桌面版 engine.exe（零副本但破坏预设"自包含安装即用"承诺）；纯脚本复制（用户否决：仍是拷贝）。

| # | 任务 | 验收 |
|---|---|---|
| 3.1 | 抽取 `lib/engine-core.js`：导出 `run(argv)`（内部状态自包含），engine.js 变薄壳（argv 兼容 + main 入口 ~100 行） | `node bin/disk-clean.js scan …` 输出与抽取前逐字段一致 |
| 3.2 | dsk-helper.js 改双路 resolve（上溯优先/产物回退），业务逻辑全部走 core | 插件扫描输出与桌面一致（rules-parity 守门） |
| 3.3 | `sync-rules.ps1` 升级为 `build-plugin.js`：生成 rules + core 两类产物到三处 + MD5 + DO-NOT-EDIT 头 | 脚本一次跑完，产物校验通过 |
| 3.4 | 防漂移三重校验进 all.js；SEA esbuild 打包验证（dist exe 冒烟） | CI 全绿；SEA exe 功能冒烟过 |
| 3.5 | engine.js/dsk-helper.js 行数对比基线落盘 RULES-DIFF.md（预期各降至 <150 行） | 上帝文件批评闭环 |

**工作量**：L（2 天）｜**风险**：中（require 上溯深度、SEA bundle、双入口兼容）｜**依赖**：阶段一/二先行（在干净基础上动刀）

---

## 阶段四（P1）：回收站恢复（仅本工具清理项）+ 清理体验

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 4.1 | `lib/recyclebin.js` 枚举能力：**主方案解析 `$I/$R` 文件对**（Win10 格式：8B size + 8B filetime + UTF16 原路径），枚举各卷 `$Recycle.Bin\<SID>\`；Shell.Application 降级兜底。内部能力，返回全量 {name, originalPath, size, deletedAt, drive, key} | 新建 `lib/recyclebin.js` | 枚举真实回收站可见已删项 |
| 4.2 | **审计匹配（决策 A 的核心）**：`list()` 结果 ∩ 审计日志记录（originalPath 精确匹配 + 删除时间窗 ±5min）→ 仅标记「本工具清理项」；API `GET /api/recycle/list` 默认只返回匹配项；`POST /api/recycle/restore {keys}`（dryRun 默认 true，还原同名冲突自动加后缀 `(restored)`，写审计 type=recycle-restore） | `lib/serve.js`、`lib/audit.js` | 无 token 401；dryRun 不动文件；非本工具删除的项不出现 |
| 4.3 | UI：清理中心 Tab 底部「回收站恢复」入口 → 仅显示审计匹配项（原路径/大小/删除时间，勾选）→ 恢复确认弹窗 → toast + 审计 | `gui/web/app.js`、i18n | UI 全流程可用 |
| 4.4 | 测试 `test/recycle-restore.js`：工具清理临时文件 → list 可见且匹配审计 → restore 后内容逐字节一致、原路径复原 | 新建 | 接入 all.js |
| 4.5 | **一键全清（仅低风险批量）**：合并预览 junk-temp + empty-dirs 两类 → **单次确认** → 顺序执行 → 汇总 toast；每类型独立写审计日志。中/高风险卡（stale-large/duplicates/recycle-bin）**维持独立卡片与逐项确认不变**，文案标注「需单独确认」 | `gui/web/app.js` | 一键全清后两类均执行且有各自审计记录；中高风险不受影响 |

**工作量**：L（2 天）｜**风险**：中（$I 版本差异限 Win10 格式 + 兜底；审计时间窗匹配需容错时钟偏差）

---

## 阶段五（P1）：npm 分发线（本轮加上）

| # | 任务 | 涉及文件 | 验收 |
|---|---|---|---|
| 5.1 | 元数据完善：repository/bugs/homepage、files 复核（bin/lib/README/LICENSE 已够）、`scripts.test=all.js`、`prepublishOnly=test/all.js` | `package.json` | `npm pack` 内容正确；npm test 可跑 |
| 5.2 | README 增 npm 安装章节（`npm i -g disk-clean` 用法 + 与 GUI/插件形态关系） | `README.md` | 三条安装路径并列清晰 |
| 5.3 | 发布链路集成：`publish-release.ps1` 增加 `-PublishNpm` 开关（GitHub 步骤成功后 `npm publish`；需 OTP 时输出提示转人工）＋失败不阻塞 GitHub 部分 | `scripts/publish-release.ps1` | 干跑验证开关逻辑 |
| 5.4 | **发布文档更新**：RELEASE-PLAYBOOK §4 增补 npm SOP（账号/OTP/版本一致性检查：tag == package.json 才允许 publish） | `docs/RELEASE-PLAYBOOK.md` | 文档与脚本一致 |
| 5.5 | 首次 `npm publish`：**到本步时提醒用户**——注册 npmjs.com 账号（用户名/邮箱/验证）后二选一：①用户终端执行最后命令（需账号+OTP）②提供 automation token 代发 | — | npm 页面可见 v0.4.1 |

**工作量**：M（1 天）｜**依赖**：v0.4.0 阶段四底座已具备（bump/publish 脚本）；阶段二完成后可跑 prepublishOnly

---

## 阶段六（P1）：文档债清偿（N8）

| # | 任务 | 涉及文件 |
|---|---|---|
| 6.1 | RELEASE-PLAYBOOK §3.5 补 v0.3.2–v0.4.0 桌面改动（rep-tabs 报告 Tab / ui-kit / 健康趋势与增强 / 深度查重内嵌 / 年龄分布 / 还原点勾选 / 测试套件与 CI 全量接入） | `docs/RELEASE-PLAYBOOK.md` |
| 6.2 | GUI-PLAN 状态头更新至 v0.4.x 并引用 OPTIMIZATION-PLAN | `docs/GUI-PLAN.md` |
| 6.3 | 技能指针更新：gui-development / release-sop 补 v0.4.1 要点（新脚本、新测试、npm 线）＋三处同步 MD5 | 三份 SKILL.md ×3 位置 |
| 6.4 | SYNC-CHECKLIST 本轮全勾归档 | `docs/SYNC-CHECKLIST.md` |

**工作量**：S（0.5 天）

---

## 阶段七：回归与 v0.4.1 发布

| # | 任务 |
|---|---|
| 7.1 | 全量回归：`node test/all.js`（含新增 serve-integration / recycle-restore / parity 真跑）+ CLI 全命令 + 真机扫描三重断言 |
| 7.2 | `bump-version.js 0.4.0 0.4.1` → `build-installer.ps1` → 静默安装验证（版本/健康 trend/页面 ui-kit+rep-tabs） |
| 7.3 | `publish-release.ps1 0.4.1 -PublishNpm` → GitHub SHA 双向 MATCH + npm 上架确认 |
| 7.4 | PROCESS-REVIEW 补 G50+（本轮踩坑）+ SYNC-CHECKLIST 归档 |

---

## 明确延后（backlog，非本轮）

- `gui/web/app.js`（56KB）拆分 report-tabs/advanced-tabs：UI 层漂移危害低于数据层，待引擎核心合并稳定后评估
- 回收站恢复的跨系统 $I 版本矩阵（Vista/Win8 老格式）
- MFT/配额页深度增强
- OneDrive 精确属性检测（FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS）：如未来需要支持"云端同步盘也参与查重"再启用

## 本轮依赖顺序

```
阶段一(P0安全) → 阶段二(P0测试) → 阶段三(引擎核心) → 阶段四(回收站) ─┐
                                        ├─ 阶段五(npm+发布文档) ─────┤
                                        └─ 阶段六(文档债) ───────────┴→ 阶段七(v0.4.1 发布)
```

---
---

# v0.5.0 方向调整：去掉 DSH 专有形态，改用 MCP 接入 AI

> 状态：**已完成**（2026-08-25 决策 → 本轮执行完毕；v0.5.0 已于 2026-09-11 发布，代码与文档同步，
> 10/10 测试绿，端到端实测通过）
> 触发：第三方极限锐评（483 行，逐文件核实）+ 用户战略决策
> 决策记录（2026-08-25）：**乙方（独立 app + MCP）**；awesome-dsh-plugin 收录**放弃**（不重要）；MCP **本轮就做**；单源治理采纳评审方案；评审项全清；危险测试环境变量门控；状态目录统一 `~/.disk-clean/`。

## 一、为什么砍掉 DSH 专有形态

实测依据（本次核实，非推断）：

| 事实 | 证据 |
|---|---|
| `harness.*` 只存在于**动态插件求值环境**；静态挂载插件一律用 `ctx.tools.register` | 官方 `dsh-tool-cordis` / `dsh-schedule` 均 `import { defineTool } from '@deepseek-ai/dsh-tools'` + `ctx.tools.register(...)`；`harness.handle` 只出现在文档字符串里 |
| 出货 preset 挂的是静态宿主半，其 `harness` 出现 **0 次**、RPC 段为空 | `agent.cordis.yml` 仅挂 `host.static5.js`；该文件 `harness` 计数 0 → **面板在出货形态技术不可行**（重写即第五份 UI） |
| DSH 自带 **MCP 客户端** | `@deepseek-ai/dsh-mcp-client`：`StdioClientTransport({command})` / Streamable HTTP、`tools/list`、`tools/call` |
| 安全修复已在 DSH 形态漂移失效 | `host.static5.js` **无** `isCloudSyncPath`、**无** `stale-large`（lib 侧已修） |
| DSH 形态缺陷密度最高、测试为零 | 锐评 P0-1/2/3/4 全在宿主半；`test/` 无一文件触及它 |

**结论**：AI 操作磁盘的价值 = "对话式多步分析 + 审批门控的破坏性操作"，这个价值**不需要 DSH 专有代码**；而 DSH 形态是整个仓库维护成本最高、缺陷最密的 3400 行。改用标准协议 MCP：DSH 用户零成本接入（一行 mcp-client 配置），同时覆盖 Claude Desktop / Cursor / 任意 MCP host。

## 二、被删除的问题（随 `plugin/` 一起消失）

评审的 **P0-1**（审计自毁）、**P0-2**（32KB argv 写入天花板 + 绕沙箱）、**P0-3**（死面板）、**P1-5**（状态写在安装目录 + 跨会话泄漏）、**P2-1**（双宿主半 2100 行漂移）、**P2-2**（node 路径硬编码）、**§2.3**（生成物 4300 行冗余 + 硬编码开发机路径的 sync 脚本）、**§2.5**（5 个开发技能污染 preset + 22 处死指针 + release-sop 缺 frontmatter）、**P2-8** —— 全部因删除而解决，无需修复。

## 三、仍需修复（缺陷在共享 `lib/`，CLI/GUI/MCP 三方共用）

| # | 评审项 | 修复 | 状态 |
|---|---|---|---|
| 1 | P0-4 清理失败仍报成功 | `lib/clean.js`：`executed===0 && paths>0` → `ok:false`；`recycle-bin` 校验 stdout 含 OK + 二次确认条目数下降；错误摘要带 `stderr` | ✅ |
| 2 | P1-1 回收站清空无白名单（唯一不可逆操作） | 默认拒绝"部分清空"语义；确认文案写明**将永久删除回收站内全部 N 项（含非本工具项）**，N 取真实值（`recycleStats()`） | ✅ |
| 3 | P1-2 `junk-temp` 白名单是"含 temp 字样" | 改为集合白名单，来源 `suggestions[type=junk-temp].paths`（引擎已输出）；`hasTempSegment` 精确段匹配；`inRoots` 补分隔符边界 | ✅ |
| 4 | P1-3 保护名单 5 份副本且缺项 | 新建 `lib/guard.js` 单一常量 `PROTECTED_SEGMENTS`（补 `windows.old/recovery/perflogs/$windows.~bt/$windows.~ws/msocache/config.msi/boot/efi`，共 16 段）；`clean/organize/serve` 全部 require | ✅ |
| 5 | P1-4 硬链接回滚 read→unlink→write 裸奔 | 改 rename→`copyFileSync`→校验大小→删备份的原子序列（且不再整文件读入内存）；映射升级 `{victim,keep,size}` append-only；失败项保留可重试 | ✅ |
| 6 | P2-3 `engines` 声明与实际不符 | `engines.node` → `>=18.15`（`statfsSync`）；README×2 + PLAYBOOK 三处统一 | ✅ |
| 7 | P2-4 版本散落 6 处 | `lib/version.js` 单一事实源（`VERSION` 字面量，SEA 不依赖外部文件）；bin/serve 改 require；bump 脚本自带一致性自校验；新增 `test/version-consistency.js` 守门 7 个源 | ✅ |
| 8 | P2-6 静态托管前缀比较 | `path.relative` 断言不以 `..` 开头且非绝对路径；测试补"同名前缀兄弟目录"用例 | ✅ |
| 9 | P2-7 token 走 query string | 默认关闭 query 通道，仅 `DSK_ALLOW_QUERY_TOKEN=1` 放开；测试改 Bearer + 新增"query token 必须 401"用例 | ✅ |
| 10 | P2-5 危险测试真删 + rules-parity 静默 SKIP | 真实删除用例 `DSK_TEST_REAL_DELETE=1` 门控；`all.js` 改固定清单（无隐式跳过）；CI 改 `npm ci` + 顶层 `permissions: contents: read` | ✅ |

## 四、新增交付：MCP server

```
lib/mcp/tools.js       12 个工具定义（扫描/报告/盘符/清理/整理/去重/健康/配额/MFT/审计/回收站/配置），复用 lib/* 不复制逻辑  ✅
lib/mcp/server.js      JSON-RPC 2.0 over stdio（initialize/ping/tools/list/tools/call + 5 错误码 + 串行队列），零依赖手写  ✅
bin/disk-clean-mcp.js  入口（package.json bin: disk-clean-mcp）+ CLI `disk-clean mcp` 子命令  ✅
test/mcp-protocol.js   协议测试：握手、注解透传、错误码、dry-run、负例（系统目录/OneDrive/越界/白名单外）、stdout 纯净性  ✅
scripts/mcp-e2e.js     真实子进程端到端：扫描→清理→回收站恢复→查重→负例→审计，并验证 dry-run 零副作用  ✅
```

- **安全语义**：破坏性工具默认 dry-run；执行需显式 `confirm:true`；路径走 `lib/guard.js` 白名单 + 审计；host 侧权限提示由 MCP 客户端负责（DSH/Claude 均会弹）
- **薄 preset：本次不做**。MCP 已让 DSH 零成本接入（一行 mcp-client 配置），而薄 preset 仍会引入 `~/.dsh` 状态目录与 DSH 版本耦合面。若将来需要，按本文件原设计补即可（零 JS，随时可删）。

## 五、验收

- [x] `plugin/` 及其在所有位置的副本删除；仓库无 DSH 专属 JS（`grep` 仅剩历史文档引用）
- [x] MCP server：`initialize` → `tools/list`（12 工具）→ `tools/call` 全通过；负例（系统目录、清单外路径、OneDrive、越界、非法盘符、非法枚举）全拒绝
- [x] `node test/all.js` 10/10 全绿（含 MCP 协议测试、版本一致性；危险用例默认跳过）
- [x] 安全闸门单源：`lib/guard.js` 为唯一 `PROTECTED_SEGMENTS` 定义
- [x] README×2 的"Option C"改为 MCP 接入说明；PLAYBOOK/技能同步更新
- [x] v0.5.0 构建 + 安装验证 + GitHub 发布 ← 2026-09-11 完成（Release 非 draft，6 个资产，
      哈希与本地一致；npm 首发仍待用户 OTP 手动执行）

## 六、实测记录（v0.5.0 端到端）

```
== initialize          server: disk-clean v0.5.0 | protocol 2024-11-05
== tools/list          12 tools
== disk_drives         C: 364 GB / 499 GB (73%)
== disk_scan           ok=true files=6 bytes=27.4 KB dirs=5 elapsed=3ms
== disk_clean dry-run  ok=true dryRun=true pathCount=3 | dry-run 零副作用: true
== disk_clean confirm  ok=true executed=3/3 freed=27.4 KB
== disk_recycle list   toolMatched=6 totalInBin=12
== disk_recycle restore ok=true restored=6 failed=0（同名自动加 " (restored)" 后缀）
== disk_dedup scan     ok=true groups=3 scannedFiles=12 save=42.0 KB
== 安全负例            受保护系统路径 / OneDrive / 越界 / 白名单外 / 非法类型 / 非法盘符 → 全部 REFUSED
== disk_audit          recycle-restore executed=6 ok；junk-temp executed=3 ok
== stdout 纯净性        19 行响应，非协议行: 0；诊断信息只在 stderr
```
