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

## 5. 2026-12-30 续作（D/E/F2 与候选沙箱验证）

### 5.1 提交与 CI

- 上一轮 A/B/C/F1 拆成 `a04d202`（docs review）、`86bf5e1`（fix A/B/C）、`4682e11`（test F1）并推送；随后修复 CI 暴露的真实 PowerShell 5.1 数组解析缺陷（`82a534f`）。
- 本轮提交：
  - `82a534f` D-a：快捷方式恢复期望数/120s 超时、硬链接映射告警透出、整理/快捷方式 map 写入失败显式 partial、回收站脚本 PS5.1 数组展平；
  - `667caba` D-b/D-c：查询失败返回未知并继续等待/不强杀、恢复索引 `lib/recycle-index.js`；
  - `bcdb3f3` E：浏览器 profile 50 上限截断标志、quickScope 在 Markdown/CLI/MCP/HTTP/GUI 回读；
  - `2186763` F2：CI compat 矩阵精确到 `18.15.0`（同步 `ci-workflow` 门禁与文档）；
  - `8131908` 修复 D-c 迁移后 `safety-gates` A7 静态断言（要求 serve 直接出现 `guard.canonKey` → 改为接受经 `recycle-index.matchToolCleaned` 委托且 `recycle-index` 使用 `guard.canonKey`）。
- CI：run `52568000072`（HEAD `8131908`）**build + compat (18.15.0 / 20 / 22) 全部 success**；`Node 18.15.0` 精确下限首次实测通过。
  中间 run `52565725910` 失败原因：① A7 静态断言已修；② `statefile.js` 并发子进程偶发 `EPERM`（后续 run 未复现）。

### 5.2 D/E 代码变更与注入

- **D-a**：`restoreShortcuts` 逐条 `RESTORE i OK/FAIL` + 期望数比较，部分失败 `partial:true`、审计 partial、失败快捷方式保留待办（`items=[]` 时只重试快捷方式）；`runPS` 120s 超时；worker 收集 `x.warning` → MCP/HTTP/CLI 透出；engine `--organize` 返回 `mapWriteError`、`organize.apply`/`fixShortcuts` 返回 `mapWarning` 且 partial。
- **D-b**：`MainForm.QueryMutating`/`Program.QueryMutatingCount` 失败返回 -1；关窗确认/等待循环把未知当可能仍有任务；60 秒只告警继续等待，`serve` shutdown 不再 `killActiveSync` mutating。
- **D-c**：`lib/recycle-index.js`（锁+原子写，容量 5000）；清理成功且有回收 key 的项写索引；CLI/MCP/HTTP 的 `recycle list/restore` 统一匹配审计+索引（排除恢复类审计反污染），恢复后移除索引。
- **E**：`quick-roots.listDirs` 返回截断状态；浏览器 profile 超 50 → `browserProfilesTruncated/truncated` + note 告警；Markdown 中英范围段、MCP `disk_report`（默认+`section=quickScope`）、CLI `scan`/`report`、HTTP、GUI `#quickScopeNotice`。
- **测试**：`test/remediation-d.js`（D-a/b/c）、`test/remediation-e.js`（E）；`test/gui-e2e.js`、`test/serve-integration.js`、`test/ci-workflow.js` 等同步；套件 53→55。
- **注入验证**：D-a 6 组 + D-b/c 3 组 + E 3 组，共 12 组旧行为注入均使目标断言变红；干净副本重跑 `remediation-d/e` 均 exit=0。

### 5.3 候选制品（本地构建）

- 主 Sandbox 验证使用提交 `2186763` 构建：引擎 SHA-256 `72e6bf3c397daba6a9fe0bc73e39551fd37d9fc017654f29a6845e6ba741a0ec`、安装器 `9836854df958cbe27ce90a4ac72fe2573f58760156f976a911b40daf53ee3b66`（fingerprint `0.12.0+2186763`，dirty=false）；此后 `8131908`/`d3575b2` 仅测试/文档变更，产品代码相同。
- **最终 HEAD 重建（`d3575b2`，worktree clean）**：
  - 引擎 `dist/disk-clean-win-x64.exe` SHA-256 `cca3bbad09f6b40aaa4fefa568344fbb0d3c948cdb4d25715607243681d66a02`（fingerprint `0.12.0+d3575b2`，dirty=false，`scripts/fingerprint.js check` PASS）；
  - 安装器 `gui/dist/disk-clean-setup-0.12.0.exe` SHA-256 `9c7fb3ca54c45bb5e2f97430c601b5a3915b229a5a8b987c027f1496bb40c36f`，内嵌引擎哈希与引擎一致。
- 最终候选已用 `run2.ps1` 在第二次一次性 Sandbox（任务 `dsk-sbx-rem-20261230b`）复验：身份/指纹、A1、B2、空回收站 noop、整理快捷方式改写/回滚全部 PASS（见 5.5）。

### 5.4 笔记本 Windows Sandbox 实测（`jishi-laptop` / WB_DUZEJUN-1，一次性 Sandbox，候选 `2186763`）

环境：新共享目录 `C:\dsk-sandbox-rem-20261230`，新任务 `dsk-sbx-rem-20261230`；未触碰旧 `C:\dsk-sandbox` 与旧任务，未删除主机文件。

| 项 | 结果 |
|---|---|
| 候选身份 | PASS（SHA-256 匹配、build-info `0.12.0+2186763 dirty=false`、`--version`） |
| A1 保留边界 + 真实回收恢复 | PASS（扫描只出 a.bin/b.tmp 10B；clean 后 keep 仍在；recycle list 2 项 → restore 2 项成功） |
| B2 重复件预览后改写 | PASS（clean 被拒 exit=1，改写文件保留 6B） |
| B3 空目录预览后加文件 | PASS（clean 被拒 exit=1，文件保留） |
| C 回收站清空 1→0 | PASS（before=1 after=0 exit=0，含卷变化 0 B） |
| 空回收站 noop | 主脚本断言正则受 PS5.1 无 BOM 编码影响误报 FAIL；输出实为“回收站当前为空，未执行清空”且 exit=0，已修正脚本并由最终候选复验（见 5.5） |
| 硬链接合并/回滚 | PASS（nlink 2→1，MCP hardlink E2E PASS） |
| 整理 + 快捷方式 + 回滚 | 主脚本夹具路径双反斜杠导致快捷方式未命中（产品 rollback PASS）；已修正夹具并由最终候选复验（见 5.5） |
| 计划任务 add/run/remove | PASS（`schedule run` 写出 report.json；remove 后任务消失） |
| MFT 增量 vs 全量 | PASS（三次 exit=0；沙箱内 C: 约 7k 文件/6.7GB，活跃卷差异见完整输出） |
| 配额分析 | PASS（MFT 9302 条记录，4.1s） |
| health | UNVERIFIED：沙箱无 `Get-PhysicalDisk`/物理盘枚举，命令按设计报错 exit=1（环境限制，非产品回归） |
| 真实 MCP E2E / hardlink E2E（新 exe） | PASS（17 工具、token、清理→恢复 2/2、nlink 1→2→1） |
| 安装器（0.11.0 → 0.12.0 覆盖升级 → GUI 启动 8s 存活 → 卸载） | PASS（安装 exit=0、installed engine build-info `0.12.0+2186763`、GUI 子进程 engine.exe/msedgewebview2.exe、卸载后目录消失且注册表 0 条；WebView2 bootstrapper exit -2147219198 但沙箱内 WebView2 已存在） |
| E 100k 合成树（沙箱，3 复跑） | full：107632 / 108299 / 107682 ms，peakRSS 32.9 / 33.0 / 33.1 MB；quick：29772 / 30370 / 31695 ms，32.8–33.1 MB；首个 quick 计划 13676 ms / 56 MB；100 万级本轮未跑（沙箱 VM I/O + 时间预算，记录未测） |
| 长写关窗 >60s | UNVERIFIED：未在沙箱自动化交互式关窗（需真人/专门 GUI 长写场景） |

完整日志：本机 `logs/sandbox-20261230/result.remote.txt`（已被 `.gitignore` 忽略）。

### 5.5 最终候选小复验（`run2.ps1`，一次性 Sandbox `dsk-sbx-rem-20261230b`）

- `final.identity.hash` PASS（SHA-256 与 `expected.json` 一致：`cca3bbad…`）；
- `final.identity.build-info` PASS（`0.12.0+d3575b2`，dirty=false）；
- `final.A1` PASS（排除 keep 的 Temp 扫描只出 a.bin/b.tmp 10B；clean 后 keep 仍在）；
- `final.B2` PASS（重复件预览后改写 6B → clean 被拒、文件保留）；
- `final.C.recycle-noop` PASS（真实清空后再次 `clean recycle-bin --yes` exit=0，输出“回收站当前为空，未执行清空”）；
- `final.organize-shortcut` PASS（`organize apply` 输出自动重写快捷方式 1 个，快捷方式目标变为 `C:\整理区\其他\TestApp\app.exe`；`rollback` 输出恢复快捷方式 1/1，目标与原文件均恢复）；
- `health` 在 Sandbox 无物理盘 WMI provider（环境限制，记录未验证）；`D.long-write-window-close` 未自动化（记录未验证）。
- 完整日志：`logs/sandbox-20261230/result2.remote.txt`（本机忽略目录）。

### 5.6 主机残留清单（未删除，交用户决定）

- 笔记本 `jishi-laptop`：新增目录 `C:\dsk-sandbox-rem-20261230\`（候选 exe/安装器/脚本/out/out2）；新增计划任务 `dsk-sbx-rem-20261230`、`dsk-sbx-rem-20261230b`。旧 `C:\dsk-sandbox\` 与旧任务 `dsk-sbx-hello`、`dsk-sbx-run` 未改动。
- 本机：构建产物 `dist\`、`gui\stage\`、`gui\dist\disk-clean-setup-0.12.0.exe*`（以及本机 `logs\sandbox-20261230\` 证据，均被 `.gitignore` 忽略）；未删除任何旧文件/旧安装器/测试残留。

## 6. 2026-12-30 主机真机验证与 C 盘清理（非沙箱）

### 6.1 真实主机暴露并修复的缺陷

- **`37f4a29` 安全校验性能放大**：`engine.suggestDenied` 每个文件重建安全上下文，`safety.checkPath` 又对每个 quick 根逐个 `realpath`；35 根 × 1 万文件放大成约 70 万次 realpath。修复为 `suggestDenied` 缓存上下文（quick 根替换时重置）、`makeContext` 预计算 `normRoots/canonRoots`、`checkPath` 复用自身 `canonKey`。同机 `scan C: --quick` 从 **637.7s → 14.4s**（二次 4.5s），`clean junk-temp` 预览 >4 分钟 CPU 空转 → **12.9s**。`test/remediation-a.js` 新增多根性能回归（旧实现 realpath=420 变红，恢复后绿）。
- **`71b90bd` 自扫描进度文件进入 junk-temp 候选**：扫描自身在 `%TEMP%` 写 `dsk-progress-<pid>.json` 并在结束时删除，旧实现把它列入 junk-temp 候选，真实主机执行因此必然 `partial`（107/111 中 1 项失败）。walk 与 `collectTempCandidates.expandSafe` 跳过自身 progress 文件；新增回归旧实现变红（候选含 `dsk-progress-99999.json`）、恢复后绿。
- 其余受影响套件：`remediation-a/b/c/d/e`、`quick-scan`、`clean-safety`、`app-cache-rules` 全部 PASS；`npm run check` PASS（142 文件）。

### 6.2 主机验证（`wb_duzejun-1`，Windows 11 10.0.26300，管理员 SSH `SQCYQS`）

- C: 200 GB，初始可用 12.83 GB（6.4%；清理残留前采样 12.75 GB）。
- 测试残留：4 个 `dsk-sbx-*` 任务 + `C:\dsk-sandbox` / `C:\dsk-sandbox-rem-20261230`（约 635 MB）按精确路径删除，可用 12.75→13.34 GB。
- 候选身份 `0.12.0+d3575b2 dirty=false`；`doctor`（管理员 True、状态目录可写、回收站可访问）；`drives` C: 187/200 GB（93.3%）；`health` 两块 SSD Healthy（SAMSUNG MZVL2512HCJQ-00BL2 40°C / Samsung SSD 980 1TB 33°C，寿命已用 0%）；`quota C:` 17.9s / 1,243,854 条；`mftscan C:` 两次增量（39、26 条变更）与 `--refresh` 全量完全一致（972,760 文件 / 267,508 目录 / 1,243,856 记录 / 153 GB，12.6–16.9s）。
- 真实回收往返（交互 Session 1 计划任务）：合成 Temp 排除 keep → scan 2 项 10 B → clean 2/2 → recycle list 匹配 2 key → restore 2/2 PASS。**发现**：SSH Session 0 下 VB DeleteFile 退化为永久删除且 `recoveryKey` 为 null（审计 keys=0），需交互会话执行；已在文档记录，未改产品。
- 快速扫描（`scan C: --quick --no-mft`）：35 个垃圾根 / 5 profile / 10,050 文件 / 2.0 GB / 571 空目录；E 的 `browserProfilesTruncated=2`、`truncated=true` 在真实主机触发；修复后耗时 14.4s/4.5s。全盘 `scan C: --oddities` 在 oddities 阶段（20 万 open 上限，约 60 次/秒）耗时不可接受，中途终止未完成，未取得全盘 duplicates/stale-large/old-files 建议。

### 6.3 清理结果（用户确认：junk-temp + empty-dirs + 清空回收站；交互 Session 1）

- `clean junk-temp --yes`（`32ab696`）：**107/111 成功**，逻辑量 1.72 GB，退出码 2（partial；卷空间变化 0 B，符合移入回收站不释放空间的预期）。失败：扫描自身进度文件 1 项（`71b90bd` 修复）+ 被占用 3 项（`NVIDIA\DXCache` 160.8 MB、`Temp\BE39…/swap.vhdx` 36 MB（WSL 运行中）、`Temp\~$KC6D3.tmp` 252 KB）；重试 `0/3` 退出码 1，保留原状；手动 VB 重试在 `NVIDIA\DXCache` 阻塞后终止（无窗口/疑似占用），不强删。
- `clean empty-dirs --yes`（显式 4 项，跳过两条空 Temp 根目录）：**4/4 成功**，退出码 0。
- 孤立旧 SID（`S-1-5-21-2564635362-2982989232-1758174225-191698`，不在本机 LocalUser 列表）的回收站：132 个 `$I/$R` 条目、1.31 GB 手工清理（C 盘可用 13.98→15.29 GB）。
- `clean recycle-bin --yes`（工具，交互 Session 1）：**111/111 项删除**，退出码 0，卷可用空间 **+1.4 GB**；`recycle list` 为空（审计 `recycle-bin` 条目 `executed=111, total=111, logicalRemovedBytes=1.72GB, spaceDelta=+1.47GB`）。
- 最终 C 盘可用 **15.86 GB（7.9%）**；初始 12.75→15.86 GB（+3.11 GB）。

### 6.4 后续修复（`7e9dd9f`）与剩余未验证项

- **Session 0 终态误报（已修，`7e9dd9f`）**：普通清理在映射阶段若 `moved` 项拿不到 `recoveryKey` 置 `recoveryUnverified:true`，审计同步记录；CLI 输出“无法确认已移入回收站（可能已永久删除）”并 exit 2；MCP `ok:false+recoveryUnverified`，HTTP 409+字段；worker 透传。主机 SSH Session 0 合成树复测（最终候选 `4ac2620`）：exit 2、warning 文本命中、审计 `recoveryUnverified=True keys=0`、keep 保留（`logs/laptop-20261230/host-verify-new.out`）。
- **回收站多 SID 范围（已修，`7e9dd9f`）**：`recyclebin.currentUserSid()`（`whoami /user` 解析缓存）+ `snapshotRecycle` 按当前 SID 过滤（无 sid 条目兼容 fallback/测试替身，`currentSid` 可注入），与 `Clear-RecycleBin` 一致；`test/remediation-f.js` 单测（当前 SID+无 sid 2 项、其他 SID 排除；旧行为 3 项/60B 变红）。
- **PowerShell UTF-8（已修，`7e9dd9f`）**：`clean.runPS` 与 `engine-core.runPS` 统一加 `[Console]::OutputEncoding=UTF8; $OutputEncoding=UTF8`；`test/remediation-f.js` 实测 `clean.runPS('Write-Output ([Console]::OutputEncoding.WebName)')` 输出 `utf-8`（注入去掉前缀返回 `gb2312` 变红）。
- **oddities 时间预算（已修，`7e9dd9f`）**：`oddities.DEFAULTS.maxMs=30000`、`opts.maxMs`；超时 `timedOut/truncated` 并停止遍历；engine/CLI/MCP/HTTP/worker 透出，CLI 新增 `--max-ms`、MCP/HTTP 支持 `maxMs`，Markdown 注明结果不完整。主机复测 `oddities C:\Users --max-ms 3000 --json`：exit 0、`timedOut=true`、`truncated=true`、耗时 4.1s（`filesChecked=392`）PASS。全盘 `scan C: --oddities` 因 walk 本身约 25 分钟未在主机重跑（oddities 预算由 CLI 直接验证）；duplicates/stale-large/old-files 的全盘真实建议仍未验证。
- GUI 高 DPI/读屏、长写关窗 >60s 仍未验证（同前）；v0.12.0 仍 pending（未 tag/未发布/未审批）。

### 6.5 主机最终残留状态

- 已删除：`C:\dsk-sandbox`、`C:\dsk-sandbox-rem-20261230`、本次全部 `dsk-host-*` / `dsk-verify-*` 计划任务、`C:\dsk-host-verify-20261230` 工作目录；主机无 `dsk-*` 目录/任务。
- 保留：`C:\Users\SQCYQS\.disk-clean`（产品状态/审计，含本轮清理收据与审计 66 KB，非测试目录）；3 个被占用失败项（`NVIDIA\DXCache`、`Temp\BE39…`、`~$KC6D3.tmp`）；`Administrator` 与 `wb_duzejun` 的空 Temp 根目录；`C:\Users\SQCYQS\AppData\Local\Temp\DiagOutputDir`（被 `--exclude`，持续变化）。
- 证据：本机 `logs/laptop-20261230/`（忽略目录），含完整日志、`quick-report*.json`、`audit-final.jsonl`、清理输出；验证用候选 `32ab696` 引擎 SHA-256 `7db433558bb65f48833a939c091d891d1d20997ff5e04d6f839d9815538653bb`（本地 `dist/`，未构建安装器、未推送/发布）。

## 7. 2026-12-30 续作：4 个真机发现修复与最终候选复验

### 7.1 修复提交 `7e9dd9f`（+ CHANGELOG `4ac2620`）

- `recoveryUnverified`：`lib/clean.js` 在映射阶段若 moved 项缺 `recoveryKey` 标 `recoveryUnverified:true` 并写入审计；note/CLI 不再声称“已移入回收站”；CLI 退出 2、MCP `ok:false+recoveryUnverified`、HTTP 409+字段、worker 透传。`test/remediation-a.js`/`remediation-c.js` 的 CLI 替身场景补 `recycleLists`。
- 回收站 SID 过滤：`lib/recyclebin.js` 新增 `currentUserSid()`；`snapshotRecycle` 只统计当前用户 SID（无 sid 条目兼容；`currentSid` 可注入）。
- PowerShell UTF-8：`clean.runPS` 与 `engine-core.runPS` 脚本前加 `[Console]::OutputEncoding=UTF8; $OutputEncoding=UTF8`。
- `oddities` 时间预算：`DEFAULTS.maxMs=30000`、`opts.maxMs`、`timedOut/truncated` 提前停止；engine/CLI（`--max-ms`）/MCP/HTTP/worker 透出；Markdown 注明结果不完整。
- 测试：新增 `test/remediation-f.js`（套件 55→56；README/SAFETY 同步）；4 组隔离副本注入均变红、恢复后绿；受影响套件全部 PASS；push 后 CI run `52746620556` build + compat 18.15.0/20/22 全绿。

### 7.2 最终候选（HEAD `4ac2620`，干净树）

- 引擎 `dist/disk-clean-win-x64.exe`：SHA-256 `2214b07170e193224e5794de3d20994b382a27ba2ba1a86e0b069f25e0b473a9`，fingerprint `0.12.0+4ac2620`、`dirty=false`、`scripts/fingerprint.js check` PASS。
- 安装器 `gui/dist/disk-clean-setup-0.12.0.exe`：SHA-256 `c9f657d3490fae4fcf4ff4f4182e5443fc3feab49a43609caa451624c015d401`，内嵌引擎哈希 `2214b071…` 一致。

### 7.3 笔记本主机复测（SSH Session 0）

- 合成 Temp 排除 keep → `clean junk-temp --yes`（Session 0）：exit 2、输出“无法确认已移入回收站（可能已永久删除）：2/2 项；recoveryKey 缺失”、审计 `recoveryUnverified=True keys=0`、keep 保留 → PASS。
- `oddities C:\Users --max-ms 3000 --json`：exit 0、`timedOut=true`、`truncated=true`、耗时 4.1s / `filesChecked=392` → PASS。

### 7.4 Windows Sandbox 复验（一次性任务 `dsk-sbx-final-20261230`）

| 项 | 结果 |
|---|---|
| 身份（hash / build-info / version） | PASS（`2214b071…` / `0.12.0+4ac2620 dirty=false` / `0.12.0`） |
| A1 保留边界 + 真实回收往返 | PASS（2 项 10B；clean exit 0；recycle list keys=2；restore 2/2；keep 保留） |
| B2 重复件预览后改写 | PASS（clean 被拒，文件保留 6B） |
| oddities 时间预算 | PASS（`--max-ms 0` → `timedOut=true`/`truncated=true`） |
| MCP E2E / hardlink E2E（新 exe） | PASS（E2E PASS；HARDLINK E2E PASS，nlink 1→2→1） |
| 安装器 0.11.0→0.12.0 升级 + GUI + 卸载 | PASS（安装 exit 0；安装版 engine `4ac2620`；GUI 存活含 engine.exe/msedgewebview2.exe；卸载目录消失 reg=0） |
| 全新安装 / 卸载 | PASS（install=0、uninstall=0、目录消失） |
| 100k 基准（3 复跑） | full 56,438 / 58,534 / 58,655 ms（旧 107,632–108,299，约 1.9×），peakRSS 32.9–33.4 MB；quick 18,828 / 18,535 / 17,325 ms（旧 29,772–31,695），peakRSS 33.0–33.3 MB；首个 quick 计划 4,211 ms / 57 MB（旧 13,676 ms / 56 MB） |
| 长写关窗 >60s | UNVERIFIED（未自动化） |
| 1M 基准 | 未跑 |

- 清理：`dsk-sbx-final-20261230` 任务、`C:\dsk-sbx-final-20261230` 与 `C:\dsk-host-verify-20261230b` 已删除；主机 `dsk-*` 任务/目录为 0；保留 `C:\Users\SQCYQS\.disk-clean` 与 3 个被占用失败项。沙箱运行后 C 盘可用 `14.32 GB（7.2%）`（较沙箱前 `15.86 GB` 低约 1.5 GB，疑为 Windows Sandbox/系统缓存，未进一步排查）。
- 完整日志：本机 `logs/laptop-20261230/result-final-sandbox.txt`、`host-verify-new.out`（忽略目录）。
