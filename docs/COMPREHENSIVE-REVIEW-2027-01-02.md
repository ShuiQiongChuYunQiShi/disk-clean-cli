# disk-clean-cli 综合复盘（2027-01-02，多角色 + 竞品 + 交叉验证）

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2027-01-02
>
> 范围：HEAD `0796c9b`（v0.12.0 已发布 tag → `0349d54`；v0.12.0 后 9 提交 / 35 文件 +1801 −933，含未发布的 v0.35–v0.37）。
> 方法：码头（wharf）只读扫描（status/alerts/docs_check/health/audit/memory/units/resources/hosts/metrics）
> + 本机 `dev.js doctor` + GitHub 公开数据 + 5 个角色子代理（架构师/高级开发/高级前端/产品经理/测试经理）
> + 1 个 GitHub 同类开源 Top 5 调研 + 第二轮 data-auditor 交叉验证（20 条断言）+ 关键发现人工抽查。
> 全程只读，未修改业务代码。文档只记录结论与证据；修复计划见后续计划文档。

## 1. 总体结论

**工程底子扎实、安全与测试纪律是同类里少见的强项；当前最大风险不在能力，而在「门面 / 分发 / 一致性」和几个真实的安全一致性缺口。**

- 版本与质量：v0.12.0 已发布（2027-01-02，GitHub Release；npm 仍 0.7.1；WinGet 0.9.0 暂停；未签名）；全量 **61/61**（58 套件 + 3 T1）、覆盖率 **86.79% 行 / 88.23% 函数**、累计注入 42 组、CI 全绿（`0796c9b`）。
- 公开采用：GitHub **3 stars / 0 forks / 2 个 dependabot PR**，无用户 issue。
- 五维评级（综合）：**架构 B+ ｜ 开发 B+ ｜ 前端 B ｜ 产品 B ｜ 测试 B+（8.5/10）→ 综合 B+**。
  未发现可绕过 `guard` 或默认流程静默丢数据的 P0 安全漏洞；有 **1 个 P0 级产品问题（分发断裂）** 与若干 P1。

## 2. 码头（wharf）只读扫描 + 环境

| 项 | 结果 |
|---|---|
| `wharf status disk-clean` | ok=true，但 `freshness=unverified`（清单声明的能力均不支持探测；「无探测」不是「正常」） |
| `wharf docs_check` | 0 error / 1 warn：项目根无 `sop.config.json` → 无法判定「改动未同步」 |
| `wharf alerts` | 2 条均与 disk-clean 无关（8080 端口冲突属 lianghua/videoai；host metrics 33 分钟未采样） |
| `wharf health` | `E_UNSUPPORTED`（清单显式不支持 health） |
| `wharf units` | 空（job 类型项目无服务单元） |
| `wharf audit` | v0.12.0 发布链完整：`version abandon 0.9.0` → `start v0.12.0` → `test`（EV-20270102-002）→ `release`（job 148.9s，AR-20270102-0001-f851） |
| `wharf resources / hosts / metrics` | 主机内存 32GB / 可用 7.1GB、GPU 16GB；hosts 探针缓存 stale（12-28）；mcpInstances 稳定 ~1 |
| `dev.js doctor` | **1 阻塞**：NPM_TOKEN 401；**3 警告**：源码领先 tag 9 提交、本地 2 个旧安装器残留、npm 0.7.1 落后 |

## 3. 五维评审要点（✅=已人工/交叉验证抽查；◻=代理发现待进一步核对）

### 3.1 架构师（B+）

- **P1 ✅ HTTP 写通道预览绑定漏两处**：`/api/dedup` 硬链接执行（`lib/serve.js:813-840`）与 `/api/recycle/restore`（`:1042-1058`）在 `dryRun:false` 时不要求 `planId`，GUI 直接发 `dryRun:false`（`gui/web/view-dedup.js:121`、`gui/web/home-report.js:328`）；clean/organize/dedup rollback 都有。与 R1 不变量不一致（非任意写：服务端仍重扫校验组/仅限本工具清理集合，但属同类缺口）。
- **P1 ◻ 长任务阻塞与重复计算**：MCP `disk_scan` 在 MCP 进程内 `await engine.run`（`lib/mcp/tools.js:172,213`；有 cancel-file 与进度轮询——交叉验证修正「无取消」说法，但仍阻塞事件循环）；walk 的 suggest 模式每文件 `suggestDenied→checkPath→canonKey→realpathSync`（`lib/engine-core.js:448`、`lib/safety.js:70`）；clean worker 内 `buildPlan` 跑两次（`lib/worker-tasks.js:176` + `lib/clean.js:961-962` ✅）；duplicates 父/子进程各做全量 sha256。
- **P2 单源残余**：`safety.checkPath` 复制 `guard.checkDestructivePath` 流程（✅ 未委托）；原子写两份（`engine-core.js:282` 无 wx/fsync/唯一临时名 vs `statefile.atomicWriteFileSync` ✅）；路径键三套（`guard.normKey` / `token.normalizePaths` / `clean` 的 `low()` ✅）；子树遍历三份；MCP token 与 HTTP previews 两套。
- **P2 状态归属**：`engine-core` 十余个状态仍是模块级 `let`（`lib/engine-core.js:146-169` ✅）与 AGENTS.md「状态在闭包里、进程内可并发」矛盾；`sigtermRequested` 模块级不重置 ✅；serve `jobs/previews` 模块级 Map 不重置 ✅；MCP 串行队列无超时 ✅；审计与恢复索引双写非原子。
- **P2 可扩展性 / 大函数**：新增清理类型需改 6+ 处；`tools()` 单函数 ~1280 行；`serve.js` 1260 行；`worker-tasks.js:4-7` 注释过时。

### 3.2 高级开发（B+）

- **P1 ✅ 并发契约名不副实**：`lib/engine-core.js:146-169` 的 `visited/dirMap/stats/results/bySize/junkPaths/staleFiles/looseDirs` 等仍是模块级，`createEngine` 只把 `roots/excludes/args` 放进闭包；两实例并发 `run()` 会互相 `resetState` / 串写（当前靠 serve 锁/MCP 队列兜底）。
- **P1 ✅ 回收站恢复可把 `$I` 元数据当文件恢复**：`lib/recyclebin.js:223` 用 `/^\$I/i`（不敏感）校验，`:231` 用 `iBase.startsWith('$I')`（敏感）——传入小写 `$i…` key 时 `rPath` 指向 `$I` 自身，`renameSync(iPath,dest)` 会把元数据改名成「原文件」并返回 `ok:true`，`$R` 成孤儿。
- **P1 ✅ 硬链接回滚失败留半截文件**：`lib/dedup.js:583-600` catch 仅在 `!existsSync(p)` 时把 `bak` 改回；若 `openSync(dst,'w')` 后复制失败，原路径变损坏文件。
- **P1 ✅ suggest 模式逐文件同步 realpath**（`lib/engine-core.js:448` + `lib/safety.js:70`）。
- **P2 ✅ 已抽查**：0 字节条目被误拒（`lib/clean.js:606-610` `if (!set[low(p)])`）；`pathIdentity` 整文件读内存（>2GiB 抛 `ERR_FS_FILE_TOO_LARGE`）；`lib/statefile.js:158-160` 自校验失败 `return null` 未 unlink 自有锁；**MCP 排队中被取消的调用仍会执行**（`lib/mcp/server.js:141-154` 只在回复前判 `cancelled`，破坏性 `disk_clean confirm` 会真实执行）；`disk_organize apply`/`disk_dedup hardlink` 先 `token.consume` 后 `ledger.missing`（与 `disk_clean` 相反）；CLI `organize rollback`/`dedup rollback` 部分失败仍退出 0（`bin/disk-clean.js:503,903`）；`schedule.remove` 权限不足时 `/query` 也失败 → 误删本地配置并报成功（`lib/schedule.js:197-206`）；`apiDedup` dryRun 在主进程同步做全量 SHA-256（`lib/serve.js:825-826`）；`disk_safety_check` 只判受保护/云同步，未覆盖 readonly/excludes/roots，与「结论与实际闸门完全一致」的描述不符（`lib/mcp/tools.js:544-552`）；`tools.js:666-667` 重复行 + `:676` 提前返回使 `:737` 的 partial 分支对 `ok:false` 不可达；死代码若干（`L2`、`ex`、等价 if、`'\\$extend'` 等）。

### 3.3 高级前端（B）

- **P1 ✅ 写操作执行期无互斥 / 忙碌态**：`gui/web/home-report.js:86-92` 预览打开后按钮立即复位；`bulkLowRiskClean` 全程不禁用；`apiClean` 未用 `withEngineLock`（`lib/serve.js:493`）。
- **P1 ✅ 默认勾选系统还原点同步阻塞**：`restoreLib.create` 在 `lib/serve.js:559` 直接同步 `spawnSync`（最长 180s），期间所有 API/轮询挂起。
- **P1 ✅ schedule「运行」主线程同步扫描**（`lib/serve.js:1014-1020` → `engine.run`，无子进程/无进度）。
- **P1 ✅ 硬链接与回收站恢复缺 planId**（与架构师同）；`test/serve-integration.js:243,517`、`test/gui-smoke.js:197-198` 还把 `dryRun:false` 旧行为锁成契约。
- **P1 ✅ WebView2 token 边界未收紧**：`gui/shell/MainForm.cs:81` 对所有文档注入 token，无 `NavigationStarting`/`NewWindowRequested`/`ProcessFailed`；静态响应无 CSP/nosniff。
- **P2**：服务端文案/i18n 未本地化（英文界面残留中文）；a11y 缺口（表格无 `thead/scope`、进度条/图表无 ARIA、toast 双播报、切视图不移动焦点、`ageSel` 无 label、固定 px、无 forced-colors/reduced-motion）；显示 bug（`gui/web/view-audit.js:38` `esc(join('<br>'))` 把 `<br>` 转义成字面量 ✅；`view-quota`/`view-oddities` 空值；oddities 竞态）；交互一致性（`crossVolume` 组仍可点硬链接；历史只读仍可深扫；dupes 仅 50 组无截断提示；清理后仅 toast 不刷新）；性能（`el/esc/fmtBytes` 两份、ES5/const 混用、报告全量 JSON、轮询无 visibility 节流）；壳/安装器（窗口标题中文不随语言、token 走命令行可见、关窗等待无上限、**安装器下载无 SHA 校验** `installer/disk-clean-ui.iss:61` ✅、PLAYBOOK 称 SVG-free 但用 SVG ✅）；e2e 盲区（health/quota/mft/config/audit 无交互、取消无交互；schedule 有视图断言无实际操作——交叉验证修正）。

### 3.4 产品经理（B）

- **P0 分发与安全叙事断裂**：npm 仍 0.7.1（无 confirmToken/ledger 的新安全模型）、WinGet 0.9.0、exe 未签名。按 README 方式 B/C 或 `npx` 接入会拿到旧模型。
- **P1 ✅ 门面自相矛盾**：`README.md` / `README.zh-CN.md` **各有两个 `What's new in v0.12.0` / `v0.12.0 更新内容` 段**，第一段仍写「Prepared locally on 2026-12-28 — not released yet / 尚未发布」，第二段写已发布；新段把未发布的 v0.35–v0.37 数字（61/61、86.79%）写进已发布 v0.12.0 段，而 `docs/RELEASE_NOTES-v0.12.0.md` 快照是 59/59、85.47%；`docs/README.md:45` 的 SELF-REVIEW 行仍写「待发布」。
- **P1 ✅ 可释放量口径只修到 MCP**：GUI 摘要列表头是「可释放 / Reclaimable」（`gui/web/core.js:252,521`），值取建议级 `estBytes`（`gui/web/home-scan.js:347`），把 organize-folders（移动）、recycle-bin（不可逆）、manual-cleanup（只读、risk 仍 `low`，`lib/engine-core.js:895`）混入并按大小排前；CLI/Markdown/HTML 同理。
- **P1 ◻ 恢复旅程弱**：GUI 清理后仅短暂 toast（`gui/web/home-report.js:448-469` ✅），无持久收据/「去恢复」跳转；恢复入口藏在清理中心底部。
- **P1 ◻ 首次旅程摩擦**：快速上手 `scan C:\ D:\` 未带 `--yes` 被多根确认拒绝；`doctor` 未列第一步；大 C 盘默认全盘 walk 可达 30+ 分钟（真机 16 分钟）。
- **P2**：中文 README 命令表缺 `drives`（交叉验证：英文命令表有、中文没有；两边快速上手示例都没有）；竞品表给 WizTree 的 quota/SMART 标 ✅ 仓库内无依据（外部待核实）；只读能力与 10 个高级 Tab 平铺、首页任务化未做；`--lang en` 仅壳层；日常维护（计划任务仅扫描+报告）闭环弱。

### 3.5 测试经理（B+ 8.5/10）

- **P1**：C# 壳无运行时测试（仅 `test/remediation-d.js:203-226` 正则锁；长写关窗 >60s UNVERIFIED）；**双宿主检查不在 CI**（只在本地 verify；CI 全 pwsh 7）；**发布链缺口**：exe 形态 MCP E2E 不在 CI；`dev.js` 对指纹/exe E2E 的 skip 仍 `ok:true` 且 exit 0；**release-guide 模板顺序先 verify 后 build**（`scripts/dev.js:903-907` ✅）→ 按指南操作这两步必跳过。
- **P2 ✅ 假绿断言**：`test/approval-gate.js:233` 的 `gateAt` 命中 `scripts/publish-release.ps1:2` 注释（`wharf-approval.json` 含 `approval.js` 子串）→「门禁排在任何写操作前」恒真；`WRITE_VERBS` 漏 `npm publish`/`update-release-status`。
- **P2 ✅ 覆盖率阈值滞后**：实测 86.79% vs 全局 76%；`KEY_FILES` 有 11 项 < 76%（organize 55、recyclebin 55、bin 50、approval 55、fingerprint 40、release-docs 45、mcp-e2e 25 等）；实测低覆盖：mcp-e2e 28.7%、coverage.js 37.7%、fingerprint 47.6%、release-docs 52.6%、bin 62.8%、schedule 65.7%、move 72.4%；`scripts/dev.js` 在 `NOT_MEASURED_ALLOW`（0 覆盖，发布链自身无回归锁）；gui/web 与 C# 壳不在行统计。
- **P2 ✅ 静默 SKIP / 空跑可绿**：`test/junction-guard.js:53-56` 无法建 junction 打印 SKIP 后 return（隐式 0）；`test/all.js:74-79` 只认 exit code 不校验输出（无 "PASS" 字样的恰为 clean-safety/cli-and-config/engine-edge/engine-smoke/organize-safety/serve-integration 6 个）；与 `engine-edge` 的 fail-closed 不一致。
- **P2 ✅ flaky 未收口**：`task-runner` 扫整个 `os.tmpdir()` + 真实 15s 轮询；**`test/remediation-d.js:160,326` 的 `server.close` 未 `closeAllConnections()`**（对照 `test/gui-e2e.js:619` 有）——正是 CI Node 18.15「PASS 后 300s 不退出」超时的根因，不是纯偶发。
- **P2**：42 组注入仅记在文档，无 CI 可重放；v0.12.0 后 9 提交/35 文件未发布，真机证据停在 `0349d54`，下次发布前需复验。

## 4. 交叉验证结果（data-auditor，20 条断言）

- **证实 15 条**（含上述所有标 ✅ 的关键点与数字）。
- **部分/需修正 4 条**：① 架构师「MCP disk_scan 无取消传播」不准确——有 `--cancel-file`、signal 转取消与进度轮询，但仍在进程内 `engine.run`；② 前端「schedule 交互未覆盖」略夸大——有打开视图与提示断言，无 add/run/remove 操作；③ 产品「中文缺 drives（英文有）」仅对**命令表行**成立（英文有 `drives` 行，中文命令表没有；两边快速上手示例都没有）；④ `junction-guard` 是 `return` 隐式 0 而非显式 `exit 0`。
- **外部待核实 1 条**：README 竞品表 WizTree 的 quota/SMART ✅ 在仓库内无依据。
- 人工抽查另证实：`approval-gate` 假绿、`release-guide` 顺序、`remediation-d` 缺 `closeAllConnections`、`apiClean` 无锁、`restore.create` 同步、`view-audit` `<br>`、`MainForm` 无导航限制、`gui-smoke` 锁旧契约、高级开发全部 P1 与多条 P2。

## 5. GitHub 同类开源 Top 5 对比（2027-01-02 抓取，stars 已核对）

| 项目 | stars | 语言/许可 | 定位 | 关键优劣 |
|---|---|---|---|---|
| qarmin/czkawka | 37,010 | Rust / MIT | 多功能清理套件（Krokiet GUI+CLI+核心库） | 优：极快、跨平台、缓存加速、CLI 可复用；缺：无清理规则引擎/无恢复索引/无审计 token/无 MCP |
| harry0703/MangoDisk | 8,454 | Rust(Tauri) / GPL-3.0 | 安全优先清理+空间分析+重复+卸载/启动项 | 优：只读默认+确认+历史对比、开发/AI 缓存、CLI、winget/brew；缺：无 MCP/无回收站恢复索引/无 MFT/无回滚（未验证） |
| arsenetar/dupeguru | 8,055 | Python(Qt) / GPL-3.0 | 重复文件查找（模糊匹配） | 优：模糊匹配、引用文件禁选；缺：只做重复文件、无分析/清理/恢复、无官方 CLI |
| bleachbit/bleachbit | 7,974 | Python / GPL-3.0 | CCleaner 开源替代（清理+隐私+粉碎） | 优：CleanerML + winapp2.ini 生态、Preview→Delete、CLI；缺：只清不分析、无恢复/回滚/审计 token |
| windirstat/windirstat | 4,970 | C++ / GPL-3.0 | Windows 磁盘占用分析+清理 | 优：NTFS 加速、硬链接去重、undelete、云存储、CSV/JSON 导出、可视化；缺：无回收站往返/恢复索引/审计/MCP |

**对比结论**
- **我们的优势**：MCP 17 工具 + AI 证据层（5 家全无）；最严安全模型（dry-run/confirmToken/planId/guard 单源/审计/会话账本）；可恢复性闭环（回收站往返+恢复索引+整理/硬链接回滚）；Windows 深度（MFT/USN/quick/SMART/配额/计划任务/只读保留清单）；可执行摘要与 v0.35 reclaim 分层。
- **我们的劣势**：社区/采用近零（3 stars vs 5k–37k）、无树图/sunburst 可视化、仅 Windows、清理规则广度不如 MangoDisk/BleachBit、缺相似媒体/损坏文件检测、分发落后（npm 0.7.1/WinGet 暂停/未签名）、GUI 成熟度不及 Tauri/Qt。
- **值得借鉴（按价值/成本）**：① 声明式清理规则 + winapp2.ini/CleanerML 兼容（高/中）；② 重复组「每组保留一份+引用文件禁选+稀疏哈希预检」（高/低）；③ 树图/sunburst 可视化（高/中）；④ 扫描快照对比/diff（中/低）；⑤ 操作历史+一键撤销面板（中/低）；⑥ USN watch（中/中）；⑦ 便携模式/多语言/Explorer 右键/恢复 WinGet PR（中/低）。
- **不建议跟风**：相似图片/视频/音乐识别、EXIF/视频优化（czkawka 方向）；应用卸载/启动项/系统优化（MangoDisk 方向，风险高）；隐私清理/文件粉碎（与安全模型冲突）；云存储 S3/Azure/SSH、跨平台（成本极高）；undelete（与清理工具安全模型冲突）。

## 6. 综合优先级路线（按 ROI）

**P0（产品门面，1 天内可修）**
1. 修 README 双 v0.12.0 段（删旧段「尚未发布」）、对齐数字（v0.12.0 快照 59/59/85.47% 与当前工作树 61/61/86.79% 分开写）、`docs/README` SELF-REVIEW 行、中文命令表补 `drives`、复核竞品表 WizTree 断言。
2. 分发决策（需人）：修 npm token 发 0.12.x，或明确停更并让默认接入指向 exe；WinGet 提 PR；签名成本决策。

**P1（安全一致性 / 阻塞 / 体验，下个版本）**
3. 补 R1 缺口：`/api/dedup` hardlink 与 `/api/recycle/restore` 接 `consumePreview` + planId，更新锁旧契约的测试（`serve-integration.js:243,517`、`gui-smoke.js:197-198`）。
4. 修真实 bug：recyclebin `$I` 大小写；dedup 回滚 catch 先删半成品再还原；MCP 取消后队列跳过执行；token/账本顺序统一；CLI 部分失败退出码；`schedule.remove` 权限误判；`view-audit` `<br>`。
5. 修「假绿」：`approval-gate` `gateAt` 只匹配非注释 `$gateArgs` + 扩 `WRITE_VERBS`；`all.js` 校验套件输出；`dev.js verify` 的 skip 不计「全部通过」；release-guide 改 build→verify；CI 加 exe MCP E2E。
6. 阻塞/互斥：`apiClean` 走 `withEngineLock`/mutating 串行队列；默认不勾选还原点并移出主线程；`schedule run` 改后台；`remediation-d` 加 `closeAllConnections()`；前端忙碌态。
7. reclaim 分层回灌 GUI/CLI/Markdown/HTML（摘要列改「可清理/不可逆/整理移动/人工确认」），`manual-cleanup` risk 改 `unknown`。
8. 并发契约收口：`engine-core` 模块级状态移入闭包（或 `run()` 串行锁并改文档）；WebView2 `NavigationStarting`/token 按源注入/CSP；恢复旅程（持久收据+去恢复）。

**P2（测试/架构/体验加固）**
9. 覆盖率棘轮（全局提至实测−3pp ≈83%，关键模块阈值≥全局或实测−5pp；补 release-docs/fingerprint/approval/bin/mcp-e2e）；C# 壳最小可执行验证；双宿主进 CI（Git Bash job）；注入可重放（`mutation-check`）。
10. 单源收口（safety 委托 guard、原子写单源、路径键统一、子树遍历合并）；`suggestDenied` 目录级缓存；worker 复用父进程计划；`tools()`/`serve`/`engine-core` 继续拆。
11. 竞品可借鉴：声明式规则/winapp2.ini、重复组保留策略+引用禁选、树图可视化、快照 diff、操作历史+撤销。
12. 下次发布前对最终 HEAD 候选补真机/Sandbox 复验；GUI 高 DPI/读屏与长写关窗 >60s 真人验证。

## 7. 未验证与局限

- 本次为只读评审：未修改业务代码、未运行全量测试/真机验证（除 `dev.js doctor` 与 `safety-gates` 等只读检查外，未重复跑全量）。
- 各角色代理基于代码/文档静态阅读与只读命令；P1 与关键 P2 已人工/交叉验证抽查，其余代理发现（标 ◻ 或未逐条抽查者）在修复前应先复现。
- 竞品数据为 GitHub 公开数据（stars/license/README，2027-01-02）；「缺点」多由 README/功能缺失推断，未做性能实测与下载量统计；WizTree 的 quota/SMART 断言在仓库内无依据、需外部核实。
- 真机/沙箱证据停在已发布候选 `0349d54`；v0.12.0 后未发布改动（v0.35–v0.37 及后续修复）下次发布前需复验。
