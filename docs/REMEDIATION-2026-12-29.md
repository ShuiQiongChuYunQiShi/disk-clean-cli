# 2026-12-29 复盘整改实施记录（A/B/C 与 F1）

> 文档状态：现行 ｜ 最后校验 2026-12-29

> 依据：[COMPREHENSIVE-REVIEW-2026-12-29-2.md](COMPREHENSIVE-REVIEW-2026-12-29-2.md) §5–8 与整改启动提示词。
> 基线：`98832ed`（保留原有未跟踪报告与提示词）。本记录只登记**本次实际实施的代码修复、行为测试与注入证据**；
> 不改旧快照，不发布、不推送、不提交、不操作真实用户数据/真实回收站/系统配置。

## 1. 结论（先行）

- **保留文件是否安全**：A1 合成夹具（3B `a.bin`、7B `b.tmp`、100B `keep/hidden.bin`，扫描排除 `keep`）现得到
  候选 `a.bin` + `b.tmp`（合计 10B）；保留项与覆盖它的祖先 `Temp` 均不交给执行器；显式传 `Temp`/`keep` 均拒绝并说明原因。
  模型/虚拟盘/只读缓存/ProgramData/云同步变体（`OneDrive - Team`）/备份树（`backup/Users/...`）全部在统一校验层被否决；
  含联接点的目录不整收，展开后只收安全叶子；旧报告缺 `summary.excludes` 拒绝整目录；`roots=[]` 异常报告拒绝。
- **确认集合是否一致**：计划记录每个候选的对象身份（文件大小+mtime、重复件全量摘要、空目录状态、目录子树签名、
  回收站快照指纹），并以 `planId` 绑定 MCP token/HTTP/worker；空目录增文件、重复件被改写、报告被替换、
  回收站增项均在写前拒绝（零写入、零执行器调用）。分页 499/500/501/1203 精确集合/顺序/无重漏且跨页 cutoff 一致；
  65 个 `.tmp` 与 501 个空目录不再被上游静默截断；部分失败只重试 `failedPaths/retryPaths`。
- **空间是否可核实**：逐项返回/审计 `status/reason/recoveryKey`；分列 `estBytes`（预估）、`logicalRemovedBytes`
  （原路径消失逻辑量）、`recycledConfirmedBytes`（确认移入回收站量）、`space`（同卷可用空间前后采样差）。
  无法测量时 `space.status='unknown'`；允许 0 与负变化；不凭成功推算卷净增。CLI 清空回收站不再 0 次执行退出 0；
  2→1 报部分完成、2→2/进程失败报失败、清空后枚举失败报未知、空回收站报 noop 且不调执行器；审计写入失败报 `ok:false+auditFailed`。
- **F1**：`test/age-clean.js` 与 `test/programs-usage.js` 已显式覆盖中英文并保留默认语言选择验证；`DSH_LANG=zh/en` 均通过。

## 2. 变更文件

### A · 保留文件保护
- 新增 `lib/safety.js`：统一 `checkPath`（受保护/云同步/根外/排除/只读/备份树）与 `inspectDirectory`
  （整子树否决项、符号链接/联接点、读失败/50 万项上限）、`pathIdentity`（对象身份指纹）。
- `lib/rules.js`：用户链备份树否决（`backup/Users/.../AppData/...` 不再命中缓存规则）；`isBackupTreePath`；
  `readonlyInfoForPath`（跨路径/祖先只读规则）。
- `lib/guard.js`：云同步段识别 `OneDrive - <组织>` 变体（仅加强，不削弱规则）。
- `lib/engine-core.js`：报告写 `summary.excludes` 与 `summary.safety`；`junk-temp` 候选改为按子树安全边界生成
  （含保留/排除/只读/联接项的根不整收，展开为安全叶子）；去重/陈旧大文件/老旧文件/空目录排除只读、受保护、
  云同步、备份树与根外路径；候选上限由静默 60/300 改为 5000 + 显式 `pathsTruncated/pathsIncomplete/safetySkipped`；
  quick 模式保留 `--exclude` 前缀否决。
- `lib/worker-tasks.js`、`lib/mcp/tools.js`、`lib/serve.js`、`bin/disk-clean.js`、`gui/web/home-report.js`：三端与 worker
  统一使用新的计划/安全校验；HTTP 执行禁止空 `paths` 从报告重选；GUI 批量预览失败立即停止、不进入确认/执行。

### B · 确认对象绑定
- `lib/clean.js`：计划携带对象身份与 `planId`（类型/cutoff/条目身份/回收站快照）；执行前 `verifyPlanFresh`
  重新核验安全与对象身份（重复件重新全量比对当前副本与保留件），任何变化 `PLAN_STALE` 零写入；
  回收站快照记录 keysHash/count/bytes，增项或无法枚举时拒绝；游标内嵌 `cutoffMs`（兼容旧 `k1:` 游标）；
  `pathsFromReport` 不再在上游截断 500；移除 `>500 输入即拒绝`（改为分页）；父子路径收敛去重。
- `lib/mcp/tools.js`：回收站同样构建计划；`planId` 写入一次性 token payload/data；确认前比对计划指纹，
  变化即要求重新预览（不消耗 token 不执行）；部分结果透出 `failedPaths/retryPaths/items/space/...`。
- `lib/serve.js`：执行必须携带预览返回的非空 `paths`；传递 `expectedPlanId/inputPaths`；部分失败返回 409 结构化结果。
- `lib/worker-tasks.js`：worker 用 `inputPaths` 重建计划并比对 `expectedPlanId`，报告/候选变化即拒绝执行。
- `gui/web/home-report.js`、`gui/web/core.js`：批量失败停止；执行回传预览 `planId`；提示失败项与测量不完整。

### C · 结果与空间可核对
- `lib/clean.js`：逐项状态/原因/恢复键；`buildRecycleScript` 输出逐项 `ITEM i OK/FAIL`，离线替身无逐项行时按存在性推定；
  回收站按 before/after 快照差异判定 removed/remaining/unknown；审计含 `requested/executed/items/logicalRemovedBytes/
  recycledConfirmedBytes/space/freedBytesPartial/planId`；空间采样 `fs.statfsSync` 可注入（未知不推算、允许 0/负）；
  `measurePathBytes` 顶层不可读/不存在返回 `complete:false`；移除 0 次清空循环。
- `lib/audit.js`：`appendAudit` 返回布尔，写失败由调用方标记 `auditFailed`。
- `bin/disk-clean.js`：清空回收站单次执行、noop 区分；退出码 0 成功/2 部分或未知/1 失败；输出逻辑量、卷变化未知/实测与待核项；
  `lib/i18n.js` 补 CLI 英文映射。
- `lib/mcp/tools.js`、`lib/serve.js`：错误/部分/未知/审计失败与空间字段透出。

### F1 · 双语测试
- `test/age-clean.js`：默认语言选择断言按 `i18n.detect('')` 匹配；新增显式 `--lang zh` / `--lang en` 扫描与 Markdown 断言。
- `test/programs-usage.js`：中文断言显式 `--lang zh`；新增 `--lang en` 复测（`no Prefetch data` 等）；保留默认语言选择验证。

### 测试与文档
- 新增 `test/remediation-a.js`、`test/remediation-b.js`、`test/remediation-c.js` 与测试用系统动作替身
  `test/_fake-system-preload.js`（仅拦截合成树中的 PowerShell/回收站/statfs 调用）。
- 既有夹具补充 `summary.excludes: []` 以匹配新报告契约；`test/clean-safety.js` 更新 >500 输入为分页契约；
  `test/gui-e2e.js` 新增批量预览失败不得发执行请求（4b2）与部分成功待核对象/空间未知提示（4d）用例。
- 注册 `test/_suites.js`；README 中英文套件数 50→53；`docs/SAFETY.md`、`docs/BRANCH-MATRIX.md`、
  `docs/CAPABILITY-MATRIX.md`、`docs/README.md`、`CHANGELOG.md` 同步。

## 3. 验证与注入证据

命令与结果（均使用隔离 HOME / 临时合成树 / 系统动作替身；未执行审批、发布、提交、推送）：

| 命令 | 结果 |
|---|---|
| `npm run check` | PASS（语法 135+ 文件） |
| `node test/remediation-a.js` | PASS（A1/A2/旧报告/只读/云/ProgramData/备份树/联接/年龄展开/CLI·MCP·HTTP·worker） |
| `node test/remediation-b.js` | PASS（空目录/重复件内容/报告替换/回收站增项/499-1203 分页/游标 cutoff/65 tmp/501 空目录/部分失败重试） |
| `node test/remediation-c.js` | PASS（回收站 2→0/2→1/2→2/枚举/空/审计失败；普通清理空间零负未知/父子不重复/CLI 退出码/MCP·HTTP） |
| `DSH_LANG=zh/en node test/age-clean.js` | 均 PASS |
| `DSH_LANG=zh/en node test/programs-usage.js` | 均 PASS |
| 受影响既有套件 | `clean-safety`、`safety-gates`、`app-cache-rules`、`quick-scan`、`mcp-protocol`、`serve-integration`、`gui-e2e`（含新增 4b2）、`task-runner`、`cli-and-config` 均 PASS；`docs-consistency` / `capability-matrix` 见下 |

注入验证（隔离副本放回旧行为 → 目标断言变红 → 恢复后三套件绿；脚本记录摘要）：

| 注入旧行为 | 变红断言（exit=1） |
|---|---|
| A：移除整目录子树安全检查 | `A1 junk-temp estBytes 应为 10，实际 undefined` |
| A：移除旧报告整目录拒绝 | `旧报告整目录必须拒绝`（返回 ok:true, estBytes 110） |
| A：移除备份树否决 | `保留/只读/云/备份对象不得进入清理建议：...backup\Users\K\...` |
| B：移除执行前对象复核 | `空目录变非空后必须拒执且零写入`（返回 ok:true） |
| B：移除重复件内容复核 | `重新预览应发现重复件内容已变化`（返回 ok:true） |
| B：上游候选恢复 500 截断 | `N=501 page0 计划应成功：单次清理路径过多（>500）` |
| B：移除游标 cutoff 复用 | `N=501 续页仅凭游标也必须复用原截止时刻`（got/want 不同） |
| C：回收站 2→1 恢复误报完成 | `回收站 2→1 应报部分完成`（返回 ok:true executed 1/2） |
| C：CLI 清空回收站恢复空循环 | `CLI 回收站 2→0 应 exit 0 且执行 1 次`（clears=0，输出 0/0） |
| C：空间未知恢复为 0 | `无法测量时空间必须显示未知/null`（返回 measured/0） |
| C：审计失败恢复静默吞掉 | `回收站审计失败必须报 ok:false+auditFailed`（返回 ok:true） |
| C：测量不完整标志恢复 | `measurePathBytes 顶层不存在/不可读应 complete:false` |

干净副本重跑：`remediation-a/b/c` 均 exit=0（PASS）。

## 4. 未证事项与剩余风险

- 本轮**未执行**真实 PowerShell 移入回收站/清空真实回收站/真实卷扫描/真实 MFT/管理员任务/安装卸载/发布脚本/审批确认；
  相关行为仅由系统动作替身与临时合成树验证。真实回收往返与安装版证据仍属复盘 §7.4 的 D 项欠账。
- GUI 仅扩展了无头浏览器行为用例（批量预览失败停止/不写）；真实安装版 WebView2、读屏与 960×640/200% 缩放未复测。
- 无法创建联接点的环境会跳过联接越界用例（本机已成功创建并执行）。
- 未运行 `test/all.js` 全量（其中 `release-env`/`release-gate-args` 即使错误输入也会调用被禁止的发布脚本，`clean-safety`
  真实回收选项需 `DSK_TEST_REAL_DELETE=1`）；按提示词拆跑受影响安全子集并保留缺口说明。
- 备份树否决按整段精确匹配 `backup/backups/bak/copy/archive/archives/old/备份/归档/副本`，属保守漏选（宁漏不误伤）。
- 仍待人工：D 项关窗长写/升级/同版制品证据、F2 最小 Node 18.15 精确下限、E/G 方向验证；本记录不构成发布批准。
