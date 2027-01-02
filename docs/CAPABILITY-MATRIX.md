# 能力矩阵（CAPABILITY-MATRIX）

> 文档状态：现行 ｜ 最后校验 2026-12-28

> 本文件回答一个具体问题：**同一件事，在三个面上能不能做？**
> 由 `test/capability-matrix.js` 守门——矩阵里写的入口必须真实存在，
> 实现里的入口也必须出现在本文件里。新增能力却忘了更新这里，构建会失败。

## 0. 先说清"三个面"是什么

| 面 | 是什么 | 协议 | 入口文件 |
|---|---|---|---|
| **CLI** | 面向人与脚本的文本界面 | 文本 + 退出码 | `bin/disk-clean.js` |
| **MCP** | 面向 AI 客户端的工具接口 | JSON-RPC + JSON Schema | `bin/disk-clean-mcp.js` + `lib/mcp/` |
| **GUI** | 面向鼠标的原生窗口 | HTTP + DOM | `gui/shell/`（C# 壳）+ `lib/serve.js` + `gui/web/` |

两条容易搞混的事实：

1. **GUI 的引擎和 CLI 是同一个文件**：`build-installer.ps1` 把 `dist/disk-clean-win-x64.exe`
   复制成 `gui/stage/engine.exe` 打包进安装器。所以"CLI 与 GUI"其实在维护同一个产物。
2. 因此真正独立的第三个入口只有 **MCP**（随 npm 包分发）。

**同源的原则**：业务逻辑只写在 `lib/`。三个面都只是**协议薄壳**，
不得各自实现一遍能力。下面表格里的"差异"要么是**协议限制**（有理由保留），
要么是**待补的能力**（列在 §3）。

## 1. 矩阵

`—` 表示该面不支持。GUI 列列的是服务层端点（`lib/serve.js`）。

| 能力 | CLI | MCP | GUI |
|---|---|---|---|
| 磁盘扫描（分类/大文件/垃圾/空目录；--quick 直达枚举垃圾根） | `scan`（--quick） | `disk_scan`（quick） | `/api/scan`（quick） |
| 扫描进度反馈 | 状态行轮询 | `disk_scan`、`disk_job` 以及各长工具（起始与阶段 progress 通知） | `/api/scan/status`、`/api/scan/cancel` |
| 扫描范围确认（防误扫） | `scan`（多根时需加 --yes） | — | 前端弹窗（无独立端点） |
| 报告渲染与读取 | `report` | `disk_report` | `/api/report` |
| 报告溯源（生成时间与范围） | `report`、`scan` | `disk_report` | `/api/report` |
| 报告历史（归档清单） | `report`（--history） | `disk_report`（section=history） | `/api/reports` |
| 占用解释与可释放量（决策级） | — | `disk_explain_usage` | — |
| 路径安全自检（删除前判定） | — | `disk_safety_check` | — |
| 盘符与真实容量 | `drives` | `disk_drives` | `/api/drives` |
| 清理（垃圾/空目录/重复/回收站；超过每批 500 项可续跑） | `clean`（--continue 分批续跑） | `disk_clean`（cursor / nextCursor 续跑） | `/api/clean` |
| 只读手动处理清单（AI 模型缓存 / WSL·Docker vhdx / ProgramData 更新包） | `scan`、`report` | `disk_scan`、`disk_report` | `/api/scan`、`/api/report` |
| 久未使用的程序（只读建议，仅提示，`risk=unknown`） | `scan`、`report`（unused-programs 建议） | `disk_scan`、`disk_report`（suggestions） | `/api/scan`、`/api/report` |
| 目录整理（计划/执行/回滚） | `organize` | `disk_organize` | `/api/organize` |
| 重复文件检测与硬链接合并 | `dedup` | `disk_dedup` | `/api/dedup` |
| 磁盘健康（SMART / SSD） | `health` | `disk_health` | `/api/health`、`/api/health-check` |
| 每用户配额分析 | `quota` | `disk_quota` | `/api/quota` |
| MFT 直读快速扫描 | `mftscan`、`scan`（单盘符根默认概览，可 --no-mft） | `disk_mftscan`、`disk_scan`（mft 默认 true） | `/api/mftscan`、`/api/scan`（mft 默认 true） |
| 相似图片检测（感知哈希，只读） | `similar` | `disk_similar_images` | `/api/similar` |
| 问题文件检测（空/不可读/失效链接，只读） | `oddities` | `disk_oddities` | `/api/oddities` |
| 审计日志 | `audit` | `disk_audit` | `/api/audit` |
| 回收站恢复（仅本工具项） | `recycle`（list / restore） | `disk_recycle` | `/api/recycle/list`、`/api/recycle/restore` |
| 规则配置读写 | `config` | `disk_config` | `/api/config` |
| 定时扫描（仅扫描+报告，不清理；注册/删除 Windows 计划任务） | `schedule` | — | `/api/schedule` |
| 快捷方式修复 | `fix-shortcuts` | — | — |
| 系统还原点 | `clean`、`organize`（--restore-point） | — | `/api/clean`、`/api/organize` |
| 构建自述（版本/commit/脏树） | `build-info` | — | — |
| 环境自检与首次引导 | `doctor` | — | — |
| MCP 服务本身 | `mcp` | — | — |
| 后台只读长任务（启动/查询/取消） | — | `disk_job` | — |
| 引擎在途任务计数（GUI 关窗前等待） | — | — | `/api/tasks/active` |
| GUI 引擎 HTTP 服务 | `serve` | — | 由 C# 壳启动 |

> MFT 派生扫描（mftscan / quota / scan 的概览）默认使用 USN 日志驱动的增量缓存，`--refresh`（MCP `refresh:true`、GUI「忽略缓存」勾选）强制全量重读；缓存不参与 walk 与任何清理决策。
>
> **只读/建议/系统变更口径（M5，v0.32.0）**：`similar`、`oddities` 是只读检测（不删除、不移动任何文件）；`unused-programs` 与 `manual-cleanup` 是 `scan` 报告里的只读建议（仅提示、不自动执行，`unused-programs` 与 `manual-cleanup` 的 `risk` 均为 `unknown` 而非 `low`）；`schedule` **不是**只读能力——`add` 直接注册 Windows 计划任务、`remove` 默认预览（`--yes` 才删除），任务本身只做扫描+报告、不做清理。
>
> **占用解释 vs 可释放量口径（v0.35.0）**：`disk_explain_usage` 的占用解释字段（`totalBytes` / `categories` / `junk` / `uncategorizedTop`）与可释放量分层 `reclaim` 分开：`clean`（junk-temp/empty-dirs/duplicates/stale-large/old-files，计入 `cleanTotal`）、`irreversible`（清空回收站，单列不计入）、`organize`（整理移动，不删除）、`review`（unused-programs/manual-cleanup/created-old 等只读提示，不计入可清理量）。**v0.39.0 起分层单源为 `lib/report.js` 的 `reclaimBuckets(rep)`**（复用 `executiveSummary()`/`actionForType()`，`disk_explain_usage` 直接调用；GUI/CLI/Markdown/HTML 的摘要表头统一为「估算大小（非实际可释放）/ Est. size (not actual freed)」并加注）。`junkTotal` 是报告 junk 段（垃圾匹配）的字节和（含回收站/Windows.old/扩展名垃圾等），**不等于安全可清理量**（`junkTotalNote` 明示）。`estBytes` 是建议级估算（未按本批过滤），执行前用 `disk_clean` dry-run 看过滤后逻辑量；真正释放看执行后 `space.deltaBytes`（移入回收站不立即释放）。固定对话基准见 `docs/BENCHMARKS.md` §1.4（`scripts/mcp-dialog-bench.js`，18 组，只读）。

## 2. 为什么有些格子是空的（有理由的差异，不是欠债）

| 差异 | 理由 |
|---|---|
| MCP 没有定时扫描（`schedule`）、快捷方式修复（`fix-shortcuts`）、系统还原点（`--restore-point`） | 这三个都要求**改变系统状态**（注册计划任务、改快捷方式、建还原点），且需要交互式确认或管理员上下文。MCP 的工具刻意聚焦"AI 可以安全自动化"的范围；把系统级改动暴露给模型没有收益。**M5 口径**：`schedule` 不是只读能力——`add` 直接注册 Windows 计划任务、`remove` 默认预览（`--yes` 才删除）；任务本身只做扫描+报告、不做清理；CLI 帮助与 GUI 计划任务页均已明示。 |
| MCP 没有交互式扫描范围确认 | MCP 的扫描/任务进度已通过 `notifications/progress`（`disk_scan` 轮询进度文件、只读工具经 `taskOpts` 转发）与 `disk_job` 的 `status.progress` 提供；但**交互式确认**不在协议内：扫描范围由单次调用的 roots 显式给出并在结果中回显，确认弹窗属于客户端职责（P2-10 已更正旧版“无扫描进度”的过时表述）。 |
| MCP 破坏性工具需要两阶段确认 | `confirm:true` 之外还必须有 dry-run 签发的 `confirmToken`（一次性、10 分钟过期、绑定 type/paths/olderThan/cursor/报告指纹与会话；token 记录还绑定 dry-run 的 `cutoffMs`，confirm 按同一阈值复算展开，避免时间漂移）。它证明“执行的就是预览过的内容”，是有意的调用契约，不是兼容性缺陷。**R2 会话路径约束**：破坏性工具（clean/organize/dedup/recycle restore）还只接受本会话 `disk_scan`/`disk_report`/`disk_organize plan`/`disk_dedup scan`/`disk_recycle list` 实际返回过的路径/键（`lib/mcp/ledger.js`，仅内存、随会话结束），跨会话或自造路径被拒绝；账本校验先于 token 消费（账本拒绝不消耗一次性 token）。 |
| CLI 的扫描范围确认 | 多根目录扫描（如 `scan C:\ D:\`）会先打印将扫描的范围与各盘容量，必须加 --yes 才执行（bin/disk-clean.js 的多根检查）；单根扫描不需要。GUI 之所以用弹窗，是因为它默认勾选盘符、可能一键全盘。 |
| CLI 与 GUI 没有占用解释与可释放量、路径安全自检 | **明确口径（2026-12-26，P2-10）**：这两个是 MCP 专属的决策级只读工具（`disk_explain_usage` / `disk_safety_check`），面向 AI 代理在删除前调用；CLI 用户用 `clean` / `organize` 的默认 dry-run 预览查看判定与候选，GUI 的清理确认弹窗列出实际路径、不可逆提示并复用同一 `lib/guard.js` 过滤受保护/云同步路径。不新增独立 CLI/GUI 入口，避免再维护第四份判定展示。 |
| GUI 没有独立的快捷方式修复入口 | 整理移动程序目录时自动重写快捷方式（`organize.apply` 的 `fixShortcuts`，GUI 与 CLI 共用实现）；CLI 的 `fix-shortcuts` 是给 `pairs.json` 单独修复用的诊断命令。 |
| `build-info`（构建自述）、`doctor`（环境自检与首次引导）、`mcp`（MCP 服务本身）、`serve`（GUI 引擎 HTTP 服务）只在 CLI | 它们是**入口本身**，不是能力：`mcp` 与 `serve` 是启动另外两个面的进程，`build-info` 与 `doctor` 是给用户核对下载物/首次引导的诊断命令。 |
| 后台只读长任务（启动/查询/取消）在 CLI/GUI 没有独立入口 | CLI 的同步命令（`similar` / `mftscan` / `quota` / `health` / `dedup`）本身就是独立进程、天然不阻塞；GUI 页面在请求内等待只读子进程结果（事件循环不被阻塞，页面已有加载态），不暴露后台任务选择。MCP 的 `tools/call` 是同步串行协议，因此用 `disk_job` 提供 `start/status/cancel/list` 轮询契约（仅允许只读任务 `similar/mftscan/quota/healthCheck/dedupScan/oddities`）。**R3 持久化**：任务记录/结果落盘到状态目录 `jobs/`（默认 30 分钟 TTL），服务重启后可查询已完成任务；运行中被重启打断的任务标为 `failed+interrupted`，过期/不存在分别返回 `JOB_EXPIRED`/`JOB_NOT_FOUND`。 |
| 引擎在途任务计数只在 GUI 有独立入口 | `/api/tasks/active` 是 GUI 关闭流程的一部分：关窗前判断是否还有不可硬杀的 mutating 任务（clean/organize/hardlink），等它们完成后才终止引擎进程树。CLI 随进程退出、MCP 在 stdin 关闭时已等待队列，两者都不需要这个端点。 |

**2026-12-29 整改口径（A/B/C）**：三端的清理预览/执行共享同一计划与安全校验（`lib/clean.js` `planId`、对象身份、
回收站快照）；CLI/MCP/HTTP 执行请求都必须携带/绑定预览过的候选，HTTP 不再允许空 `paths` 执行时从报告重选；
部分成功/未知/审计失败统一透出 `failedPaths/retryPaths/items/logicalRemovedBytes/recycledConfirmedBytes/space/auditFailed`。
能力集合未新增入口（不扩协议、不重做 UI）。

**2026-12-30 D/E 补充**：恢复列表/恢复三端统一从「审计 + 独立恢复索引」匹配（审计轮转不失证）；GUI 关窗等待与
`serve` shutdown 查询失败按未知、超 60 秒不强杀；`quick` 报告的范围（`quickScope`：输入根/枚举根数/过滤数/
浏览器 profile 截断）在 Markdown、CLI `scan`/`report`、MCP `disk_report`（默认与 `section=quickScope`）、
HTTP `/api/report` 与 GUI 清理中心 `#quickScopeNotice` 均可回读。

**2026-12-31 R1（v0.24.0）**：HTTP 写通道（`/api/clean`、`/api/organize apply/rollback`、`/api/dedup rollback`）执行前
必须回传预览签发的一次性 `planId`（10 分钟 TTL，服务端登记计划），单请求直发/伪造/复用/过期均 400 拒绝；
GUI 对应流程改为先 dry-run 预览再带 `planId` 执行。能力集合未变。

**2027-01-02 R1 补齐（v0.40.0）**：`/api/dedup` 硬链接合并与 `/api/recycle/restore` 也接入两段式预览绑定：
dry-run 预览签发一次性 `planId`（`dedup-hardlink` 登记 roots + 组签名，`recycle-restore` 登记 keys），
`dryRun:false` 必须带 `planId` 并只按登记内容执行（拒绝直发/伪造/复用/过期）；GUI 去重页/主页逐组硬链接与
回收站恢复改为先预览 → 确认 → 带 `planId` 执行。能力集合未变。

**2027-01-02 v0.41.0 口径**：`disk_safety_check` 除受保护/云同步外，还判只读保留对象/扫描排除项/扫描根归属/备份树
（`lib/safety.js` `checkPath`，与执行侧同一实现）；可选 `roots`/`excludes` 参数，省略时回退最近报告
`summary.roots`/`summary.excludes`。`disk_clean` 部分失败（`ok:false + partial:true`）走结构化错误与收据字段；
`disk_organize apply` / `disk_dedup hardlink` 的账本校验先于 token 消费。

**2026-12-31 R4（v0.26.0）**：GUI 首页扫描区新增快扫开关（`/api/scan` 透传 `quick:true` → `--quick`，仅单根，
多根 400）；无报告启动时 GUI 展示清理中心（回收站清空不需要报告，其余清理类型禁用并提示先扫描）。
能力集合未变（入口补齐）。

## 3. 已登记的不一致

**当前未修复：0 项。**

**已修复（6 项）**——下表记录的是曾经存在、现已修好的六项；
保留它们是为了让后来的人知道那些问题真实发生过，而不是把记录删掉当作没发生过。

| # | 曾存在的问题 | 现状 |
|---|---|---|
| 1 | **GUI 没有报告历史端点**：`report --history`（CLI）与 `section=history`（MCP）都有，而 `lib/serve.js` 连端点都没有 | ✅ 已修：`GET /api/reports`（清单）与 `GET /api/reports?file=<name>`（单份归档；只接受历史目录内的文件名，防目录穿越） |
| 2 | **GUI 前端不调用 `/api/report`**：端点一直存在，但 `gui/web/app.js` 从不请求它 | ✅ 已修：启动时加载最近报告。报告是全局单例、每次扫描覆盖，"上次扫出什么"恰恰是最常见的使用场景 |
| 3 | **CLI 没有扫描进度百分比/ETA** | ✅ 已处理，**结论是"不该给"**：扫描前总量未知（要遍历完才知道），画百分比是编造而非测量。改为已处理量 + 已用时间 + **吞吐速率**，足够区分"在动"与"卡住"；真实总量在结束时给出 |
| 4 | **GUI 恒定提权**（`app.manifest` 是 `requireAdministrator`） | ✅ 已修（T11）：改为 `asInvoker`；真正需要管理员的三个端点（MFT 直读 / SMART / 配额）在缺权限时返回明确提示 |
| 5 | **GUI 没有相似图片检测**：`similar`（CLI）与 `disk_similar_images`（MCP）都有，GUI 没有 `/api/similar` 端点与视图 | ✅ 已修：`POST /api/similar`（只读，roots 缺省复用最近报告范围，分组上限默认 50/最大 200）+ GUI「相似图片」Tab（阈值 0–7、只读提示、不从界面删除文件） |
| 6 | **CLI 没有回收站恢复命令，矩阵却把 `clean recycle-bin` 写成恢复入口**（它其实是清空回收站，方向相反） | ✅ 已修：新增 `recycle list` / `recycle restore <key...>`（仅本工具清理项，restore 默认预览、`--yes` 执行）；同时 GUI 主页加「历史报告」入口，`/api/reports` 不再只有端点没有界面 |

> **"修好了"不等于"从文档里删掉"。** 本文件的 §3 由 `test/capability-matrix.js` 守门：
> 已登记的欠债不能在修复之前被删（那等于把问题抹掉），而修好之后必须留下记录
> （否则同一个不对称会被重新引入）。另有两条机械断言：§2 不得声称 GUI 缺少某个 §1 已声明有入口的能力；
> §1 里每个空单元格（`—`）都必须在 §2（有理由的差异）或 §3（已登记的不一致）里被点名解释。
## 4. 怎么加一个新能力（照做就不会漂移）

1. 逻辑写在 `lib/` 里（唯一实现）；若已有实现，先把它抽到 `lib/`，不要在壳里写第二份。
2. 在 CLI 的 `switch` 加 `case`，在 `lib/mcp/tools.js` 注册工具，需要时在 `lib/serve.js` 加端点。
3. **在本文件的 §1 表格里加一行**（哪些面支持就填哪些入口）。
4. 跑 `node test/all.js`：`capability-matrix` 会检查"矩阵声明的入口真实存在"与
   "实现里的入口都在矩阵里"，两边任何一边漏了都会失败。

> 这条流程的用处不是形式主义：本仓库历史上出现过多次"某能力只有 CLI 有、
> MCP 忘了加"或"加了工具但文档没写"，而**没有任何机制在它发生时发出声音**。
> 现在有了。
