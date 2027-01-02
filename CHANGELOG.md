# Changelog

> **补记说明（v0.7.0）**：本文件此前在 v0.1.0 与 v0.4.0 之间**缺少 0.2.0 / 0.3.0 / 0.3.1
> 三个版本条目**（只有 tag 与 GitHub Release）。这三条于 v0.7.0 补写，**已按倒序放在
> 0.1.0 之前**；依据是 `git log <prev>..<tag>` 的真实提交、当年的 GitHub Release 正文，
> 以及 `docs/RELEASE_NOTES-v0.2.0.md` —— 不凭印象编造，无据可依的内容一律不写。
>
> 另注：npm 渠道曾在 2026-08-25 → 2026-09-11 期间停留在 **0.4.1**（含 v0.6.0 修复的 P0、
> 且没有 MCP server）。**0.6.0 已于 2026-09-11 发布到 npm**，`dist-tags.latest` 已更新，
> `npx -y disk-clean mcp` 亦经端到端验证可用。

## [Unreleased]

> 下一版本的工作区（尚未发布）。

### 2027-01-02 v0.41.0 边界 bug 修复：$I 大小写 / 回滚半成品 / MCP 取消与账本顺序 / 闸门对齐 / CLI 退出码 / schedule / 0 字节 / 锁 / 流式哈希（`5a92607`）

#### Fixed
- **回收站恢复 `$I` 大小写统一**（`lib/recyclebin.js`）：`$R` 路径推导改用与入口校验一致的 `/^\$i/i`；小写 `$i` key 正确解析为 `$R`，不再把 `$I` 元数据当原文件恢复。
- **硬链接回滚复制失败留半成品**（`lib/dedup.js`）：`rollbackHardlinks` catch 在备份存在时先 unlink 可能写了一半的 `p` 再 rename 还原；不再让损坏文件留在原路径。
- **MCP 排队取消仍执行**（`lib/mcp/server.js`）：队列轮到时若 `entry.cancelled` 直接清理 `activeCalls` 并跳过 `callTool`（不再只跳过回复）。
- **MCP 账本先于 token 消费**（`lib/mcp/tools.js`）：`disk_organize apply` 与 `disk_dedup hardlink` 改为 peek（不消费）→ `ledger.missing` → `consume`；账本拒绝不再烧掉一次性 token。
- **`disk_clean` partial 走结构化结果**（`lib/mcp/tools.js`）：`ok:false + partial/unknown` 不再提前原样返回，统一进入结构化分支（`部分完成：…` error、`rollbackHint`、`resultFields`、`moreMeta`）；同时删除重复的 `!cv.ok` 判断。
- **`disk_safety_check` 与执行闸门对齐**（`lib/mcp/tools.js`）：改用 `lib/safety.js` `checkPath`，补只读保留对象/扫描排除项/扫描根归属/备份树判定（`readonly`/`excluded`/`outsideRoots`/`backup`/`gate` 字段，`verdict: blocked-gate`）；新增可选 `roots`/`excludes` 参数，省略回退最近报告 `summary.roots`/`summary.excludes`。
- **CLI 回滚部分失败退出码**（`bin/disk-clean.js`）：`organize rollback` 与 `dedup rollback` 部分失败退出 2（全部失败 1，全部成功 0），不再返回 0 假成功。
- **`schedule remove` 权限误判**（`lib/schedule.js`）：`/delete` 失败且 `/query` 非 0 时，只有明确“任务不存在”证据（本地化消息匹配）才清理本地配置；权限拒绝/查询失败保留配置并报错。
- **0 字节清单条目误拒**（`lib/clean.js`）：`stale-large`/`old-files` 清单判定改用 `hasOwnProperty`（`estBytes=0` 合法候选不再被当作不在清单）。
- **状态锁自校验失败残留自有锁**（`lib/statefile.js`）：读回内容无法解析时清理自己刚创建的锁文件再重试（读到他人 nonce 时仍不删）。
- **`pathIdentity` 大文件哈希**（`lib/safety.js`）：`digest` 改为 1MB 缓冲 `readSync` 流式 sha256（不再 `readFileSync` 整个文件；>2GiB 不再 `ERR_FS_FILE_TOO_LARGE`）。

#### Tests / Injections
- 测试：`test/recyclebin.js` 6e（小写 `$i` key）；`test/remediation-d.js`（回滚复制失败还原）；`test/mcp-protocol.js` A9e（账本先于 token×2）、A9f（partial 结构化）、A11b（safety_check 只读/排除/根/备份 + 报告回退）、A15（排队取消跳过执行）；`test/cli-and-config.js`（organize/dedup rollback 退出码 2；schedule remove 权限保留 vs 任务不存在清理）；`test/age-clean.js`（0 字节条目）；`test/statefile.js` 4c（自校验清理自有锁）；`test/safety-gates.js`（流式哈希）。
- 注入验证（13 组，均红→恢复绿）：`$i` 大小写 / 回滚半成品 / 队列取消 / 账本顺序（organize、dedup）/ partial 提前返回 / safety_check 闸门 / CLI 退出码（organize、dedup）/ schedule 权限 / 0 字节 / 锁自校验 / pathIdentity 流式。
- `npm run check` PASS（149 文件）；`node test/all.js` 61/61；`npm run coverage:check` PASS 87.30% 行 / 88.55% 函数（1245/1406）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。首次 `coverage:check` 中 `gui-e2e` 9b 导航超时一次，重跑与全量通过（已登记 MAINTENANCE flaky 观察）。
- **未含**：`apiDedup` dryRun 在主进程同步做全量哈希（`lib/serve.js`）按计划并入 v0.43.0 阻塞/互斥项。

### 2027-01-02 v0.40.0 HTTP 写通道预览绑定补齐：dedup 硬链接与回收站恢复接 planId（`1b0f071`）

#### Changed
- **`/api/dedup` 硬链接合并两段式**（`lib/serve.js`）：dry-run 预览签发一次性 `planId`（kind `dedup-hardlink`，登记 roots、minBytes 与选中重复组的路径签名 `groupSigs`）；`dryRun:false` 必须带 `planId`，按登记签名匹配当前扫描组执行（忽略 body.groups，组变化即 400）；直发/伪造/复用/过期均 400。
- **`/api/recycle/restore` 两段式**（`lib/serve.js`）：dry-run 预览校验 key 属于本工具清理集合后签发 `planId`（kind `recycle-restore`，登记 keys）；`dryRun:false` 必须带 `planId` 并按登记 keys 执行；直发/伪造/复用/过期均 400。
- **GUI 两段式**：`gui/web/view-dedup.js`（批量硬链接）、`gui/web/home-report.js`（逐组硬链接、回收站恢复）改为先 dry-run 预览拿 `planId` → 确认弹窗 → 带 `planId` 执行。
- **文档**：`docs/CAPABILITY-MATRIX.md` 新增 v0.40.0 R1 补齐口径；`docs/SAFETY.md` 不变量 16 与 `docs/BRANCH-MATRIX.md` 行更新（列出 5 个写通道与守门测试）。
- **测试修正（CI 宿主语言）**：`test/app-cache-rules.js` 的 Markdown 摘要表头断言改为同时接受中/英文（v0.39.0 新增断言在英文宿主 CI 上因 `i18n.detect()` 返回 `en` 失败；本机中文宿主未暴露）。

#### Tests / Injections
- 测试：`test/serve-integration.js` 7g（hardlink 直发/伪造/预览/按登记执行/复用）、7m（预览→执行 + 子进程任务）、7p（dedup hardlink 直发/伪造/过期 + recycle restore 直发/伪造/预览→执行/复用/过期）；`test/remediation-d.js`（HTTP hardlink 两段式、restore 两段式 + 直发/伪造/复用）；`test/gui-smoke.js` 静态锁改两段式（view-dedup / home-report 逐组 / restore）；`test/gui-e2e.js`（dedup 硬链接预览→确认→带 planId 执行；回收站恢复预览→确认→带 planId 执行）。
- 注入验证（2 组，均红→恢复绿）：① 跳过 dedup hardlink planId 绑定；② 跳过 recycle restore planId 绑定。
- `npm run check` PASS（149 文件）；`node test/all.js` 61/61；`npm run coverage:check` PASS 86.96% 行 / 88.40% 函数（1242/1405）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS；`DSH_LANG=en node test/app-cache-rules.js` PASS。

### 2027-01-02 v0.39.0 reclaim 分层回灌：reclaimBuckets 单源 / manual-cleanup risk=unknown / 摘要改「估算大小」（`177c955`）

#### Changed
- **可释放量分层单源**（`lib/report.js`）：新增 `reclaimBuckets(rep)`（`clean` / `irreversible` / `organize` / `review` 与各桶合计 `cleanTotal`/`irreversibleTotal`/`organizeTotal`/`reviewTotal`，内部复用 `executiveSummary()`/`actionForType()`）；`lib/mcp/tools.js` 的 `disk_explain_usage` `reclaimOf` 改调它，输出字段保持兼容（分桶、`*Total`/`*TotalText`、`note`、逐项 `text`/`pct`）。
- **`manual-cleanup` risk 改 `unknown`**（`lib/engine-core.js`）：只读手动处理清单不再标 `low`（与 `unused-programs` 一致，仅提示）；`scripts/capture-demo.js` 与 `test/gui-e2e.js` 夹具同步。
- **摘要表头/说明统一为「估算大小（非实际可释放）」**：GUI（`gui/web/core.js` `rep.execColSize` zh「估算大小」/ en「Est. size」，新增 `rep.execSizeNote` 加注；`gui/web/home-scan.js` 摘要卡片渲染加注）；Markdown（`lib/engine-core.js` 表头 `估算大小（非实际可释放）` / `Est. size (not actual freed)` + 表下口径说明）；HTML（`lib/reporthtml.js` 表头 + 加注）；CLI（`bin/disk-clean.js` 智能建议标题下加「（括号内为估算大小，非实际可释放）」+ `lib/i18n.js` 英文条目）。
- **文档**：`docs/CAPABILITY-MATRIX.md` M5 段 `manual-cleanup` risk=unknown；口径段补 `reclaimBuckets` 单源与摘要文案。

#### Tests / Injections
- 测试：`test/exec-summary.js` 新增 reclaimBuckets 分层断言（第 4 组）；`test/mcp-dialog-bench.js` 单源静态锁改为 `reclaimOf`→`reclaimBuckets` + `report.js` 内复用 `executiveSummary`；`test/app-cache-rules.js` 断言 `manual-cleanup` risk=unknown 与 Markdown/HTML 表头加注；`test/gui-e2e.js` 断言中英表头与加注（夹具 `junk-temp` 补 risk=low、`manual-cleanup` 改 unknown）。
- 注入验证（4 组，均红→恢复绿）：① review 桶计入 cleanTotal；② GUI 表头改回「可释放」；③ manual-cleanup risk 改回 low；④ Markdown 表头改回「可释放」。
- `npm run check` PASS（149 文件）；`node test/all.js` 61/61；`npm run coverage:check` PASS 86.89% 行 / 88.33% 函数（1241/1405）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。

### 2027-01-02 v0.38.0 门面修正：README 双 v0.12.0 段合并 / 数字对齐 / 中文命令表补 drives / 竞品表去无依据断言（`341ca59`）

#### Fixed
- **README 双 v0.12.0 段合并**（`README.md` / `README.zh-CN.md`）：删除仍写「Prepared locally on 2026-12-28 — not released yet / 尚未发布」的旧段，合并为唯一 v0.12.0 已发布段（v0.12.0–v0.34.0 能力）；质量数字改为 v0.12.0 发布快照（59/59、85.47% 行 / 87.01% 函数、33 组注入），未发布的 v0.35.0–v0.37.0 单列「未发布（工作树）/ Unreleased (working tree)」段（当前 61/61、58 套件 + 3 T1、86.79% 行 / 88.23% 函数、42 组注入），并引用 CHANGELOG `[Unreleased]`。
- **中文命令表补 `drives` 行**：与英文 README 对齐（`quota` 与 `health` 之间）。
- **竞品表 WizTree 去无依据断言**：按用户配额 / SMART 两行 WizTree 列由 `✅` 改 `—`，表下加注「未核实（仓库内无一手依据）」。
- **CHANGELOG 历史残留修正**：`[0.12.0]` 节内「定版准备（仅本地）…尚未发布、尚未打 tag」改为已发布事实（2027-01-02 码头审批发布，tag → `0349d54`）。
- **文档门禁补断言**（`test/docs-consistency.js`）：E2 中英文命令表命令集合对齐；E3 当前已发布版本段恰好 1 个且 README 不再出现「尚未发布 / not released yet」；E4 竞品表 WizTree 的 quota/SMART 不得标 `✅`。

#### Tests / Injections
- 3 组旧行为注入均变红→恢复绿：① 恢复重复 v0.12.0 段 + not released yet；② 删中文 `drives` 行；③ WizTree quota 改回 `✅`。
- `npm run check` PASS（149 文件）；`node test/all.js` 61/61；`npm run coverage:check` PASS 86.78% 行 / 88.23% 函数（1237/1402）；`docs-consistency`/`capability-matrix`/`repo-refs` PASS。

### 2027-01-02 v0.37.0 R9 剩余大函数拆分与 CHANGELOG 门禁评估（`80400a8`）

#### Changed
- **`lib/clean.js`**：`execute()` 的清空回收站执行段（~106 行）拆为同文件独立函数 `executeRecycleBin(type, v, fresh, runner, o)`；`execute` 的 `recycle-bin` 分支只调用它。行为/返回值/错误不变。
- **`lib/move.js`（新）**：从 `lib/engine-core.js` 的 `--organize` 分支拆出整理移动执行（`existsP`/`ensureParent`/`movePath`/`runOrganizeMove`）；安全闸门仍走 `lib/guard.js` `checkDestructivePath`，映射写仍用调用方传入的 `writeFileAtomic`（engine-core 原子写单源）。`engine-core.js` 的 `--organize` 分支只做参数解析并调用 `runOrganizeMove`（main 减少 ~106 行）。
- **测试**：`test/cli-and-config.js` v7-7 静态锁跟随实现位置（检查 `lib/move.js` 含「已复制但源未删除」且 `engine-core.js` 仍经 `runOrganizeMove` 调用）。
- **CHANGELOG 门禁流程债评估（结论：保持现状）**：`scripts/release-docs.js` `findMissingChangelogCommits` 要求 feat/fix 短 hash 出现在 `[Unreleased]`/当前版本节，已有正文 `Changelog: none` 豁免。保持理由：hash 绑定可追溯（可反查提交）、豁免已覆盖纯内部重构、改门禁（描述匹配/notes）复杂度与脆弱性更高；接受"fix + 记录"两次提交为固定成本。评估记录见 `docs/REMEDIATION-2027-01-02.md` §10。

#### Tests
- 纯重构：无行为变化，无注入组；全量 61/61、覆盖率 86.79% 行 / 88.23% 函数；相关套件（clean-safety/remediation-c/remediation-f/age-clean/organize-plan/organize-safety/remediation-d/task-runner/engine-edge/cli-and-config）均通过。

### 2027-01-02 v0.36.0 流程改进：双宿主检查 / flaky 登记 / 发布指南同步 / 候选重建规则（`c3b3166`）

#### Added
- **双宿主检查**：`scripts/host-check.js`（宿主敏感套件 `remediation-f`/`engine-smoke`/`statefile`/`cli-and-config`/`release-env`/`quick-scan`/`mcp-protocol` 在「直接宿主（Git Bash）」与「PowerShell 宿主（绝对路径 powershell.exe）」各跑一次；`--json/--suites/--timeout`；找不到 powershell.exe 或套件失败/不存在必须非 0，不静默跳过）。`scripts/dev.js` 新增 `host-check` 子命令 + `verify` 新步骤「双宿主检查（宿主敏感套件 · PowerShell 宿主）」；`test/host-check.js` 套件注册（57→58 套件，60/60→61/61）。
- **flaky 登记**：`docs/MAINTENANCE.md` 新增「## 已知 flaky 登记」（规则：出现即登记、不靠重跑掩盖、修复配确定性注入、已修复保留记录；初始三条：statefile 并发 EPERM v0.33.0、remediation-f SID 宿主依赖 `7f55e94`、task-runner TTL 偶发一次待观察）。
- **发布文档随整改同步**：`docs/MAINTENANCE.md` 周期表新增「每个内部迭代（fix/feat）后跑 `node scripts/dev.js doctor` 看「发布指南新鲜度」」；`AGENTS.md` 工作规则同步。
- **候选重建规则**：`docs/RELEASE-PLAYBOOK.md` §4.6（所有准备/整改提交完成后在最终 HEAD 只重建一次；候选哈希不写进发布前提交——`RELEASE-STATUS.json` 由 `publish-release.ps1` 回写、CHECKLIST 放发布后回填；重建后 HEAD 再前进必须重建；记录 v0.12.0 前 4 次重建教训）；§4.5 清单 + §4.4 CI 铁律（本地双宿主检查）+ `docs/MAINTENANCE.md` + `AGENTS.md` 同步。
- **文档**：`docs/COVERAGE-BASELINE.md` v0.36.0 校准行；README 质量数字（58 套件 + 3 T1 = 61/61，86.78% 行 / 88.21% 函数，40 组注入）。

#### Tests / Injections
- **注入验证（2 组，均红→恢复绿）**：① host-check 跳过 PowerShell 宿主（假绿）；② flaky 登记节缺失（`## 已知 flaky 登记` 被改）→ `test/host-check.js` 红。

### 2027-01-02 v0.35.0 MCP 固定对话基准与 disk_explain_usage 口径收口（`bf44f67`）

#### Added
- **固定对话基准**：`scripts/mcp-dialog-bench.js`（18 组「占用解释 → 可释放量」：合成树 + 隔离 HOME + 调低 thresholds；只调只读/预览工具 `disk_scan`/`disk_report`/`disk_explain_usage`/`disk_clean` dry-run，不执行 confirm、不删/不移文件；`--json/--out/--only`；合成树建在仓库内 `.dsk-dialog-*` 并自清理）。`test/mcp-dialog-bench.js` 套件注册进 `test/_suites.js`（56→57 套件，59/59→60/60）并锁定单源与文档登记。
- **`disk_explain_usage` 可释放量分层 `reclaim`**：`clean`（junk-temp/empty-dirs/duplicates/stale-large/old-files，计入 `cleanTotal`）/ `irreversible`（清空回收站，单列不计入）/ `organize`（整理移动，不删除）/ `review`（unused-programs/manual-cleanup/created-old 等只读提示，不计入可清理量），单源复用 `lib/report.js` `executiveSummary()`/`actionForType()`；新增 `reclaim.note` 说明建议级 `estBytes`、dry-run 过滤后逻辑量与执行后 `space.deltaBytes` 的区别。
- **`junkTotal` 口径明示**：`junkTotalNote` 写明 `junkTotal` 是报告 junk 段（垃圾匹配）字节和（含回收站/Windows.old/扩展名垃圾等），不等于安全可清理量；`catDirHint` 补 `'游戏资产'`（扩展名分类）代表路径提示。
- **文档**：`docs/BENCHMARKS.md` §1.4/§2.6（MCP 固定对话基准）；`docs/CAPABILITY-MATRIX.md` 占用解释 vs 可释放量口径；`docs/COVERAGE-BASELINE.md` 校准行；`README` 质量数字（57 套件 + 3 T1 = 60/60，86.76% 行 / 88.12% 函数，38 组注入）。

#### Tests / Injections
- 18 组固定对话覆盖：纯 junk-temp；扩展名垃圾（junkTotal ≠ 可清理量）；回收站 irreversible；重复文件；stale-large（estBytes 全量 vs dry-run 前 50 截断）；old-files；空目录；混合树；OneDrive 排除；只读清单（review）；无报告/零字节/非法 section/无 token/篡改被拒且可重试；报告过期 provenance；section 过滤；limit 边界；未分类不计可释放；quick 范围。
- **注入验证（5 组，均红→恢复绿）**：① review 计入 cleanTotal；② junkTotal 当 cleanTotal（g02）；③ dry-run estBytes 口径改错；④ reclaim.note 口径缺失；⑤ catDirHint 去掉 `'游戏资产'` 键（静态锁）。

### 2027-01-02 发布审批只走码头审批（本地人工审批停用）

#### Changed
- **本地人工审批停用**：`scripts/approval.js` 的 `request`/`confirm`（含 `--session`）/`list`/`revoke` 一律输出「本地人工审批已停用」并退出 1；`check` 只接受 `--wharf-approval <path>`（码头审批：version + commit == HEAD、confirmed、30 分钟 TTL；带 artifacts 时逐件比 sha256，否则 commit 级 + `fingerprint.js` 补字节级）。删除本地 `validateDoc`/`validate` 与本地审批文件读写路径。
- **发布脚本强制码头审批**：`scripts/publish-release.ps1` 必须带 `-ApprovalFile`（码头审批文件）；未带直接 Fail（提示 `wharf release disk-clean --version <v>` → 看板「通过并执行」）；`$gateArgs` 固定为 `approval.js check --version <ver> --wharf-approval <file>`。
- **清单与生成器**：`wharf.project.json` 移除 `approval.js request/list/confirm/revoke` 条目（保留 `check`）；`scripts/dev.js` 的 release-guide 模板/帮助改为码头审批步骤（不再生成 `approval.js confirm/request` 命令）；`doctor` 审批项改为「本地审批已停用；发布审批走码头」。
- **文档**：`docs/WHARF-APPROVAL.md` 重写为「发布审批唯一路径=码头审批」（含 v0.12.0 实测证据、风险分级更新）；`docs/RELEASE-PLAYBOOK.md` 门禁一/§4.5 清单、`AGENTS.md` 硬边界、`skills/release-sop/SKILL.md`、`docs/README.md` 同步。
- **测试与注入**：`test/approval-gate.js` 重写（码头审批校验 + 本地入口停用 + check 只认 `--wharf-approval` + 发布脚本强制 `-ApprovalFile` + 模板只写码头 + 门禁位置，共 15 项）；`test/release-gate-args.js` 新增「无 `-ApprovalFile` 必被拒」行为断言；注入验证 4 组（恢复本地入口 / 去掉强制 / check 接受无 wharf / 模板改回 confirm）均变红→恢复绿。

## [0.12.0] - 2027-01-02

### 2027-01-02 发布验证链修复（`2be87a6`）

#### Fixed
- **`dev.js verify` 的 exe 形态端到端**：临时测试树原先建在 `os.tmpdir()`（路径含 `AppData\Temp`），`mcp-e2e` 的「白名单外 / OneDrive 不清理」负例因此失真、该步在首次真正执行时失败；改为建在仓库内 `.dsk-dev-e2e-*`（`.gitignore` 的 `.dsk-*` 已忽略，`finally` 自清理）。不影响产品代码。

### 2027-01-02 v0.12.0 候选重建（`454008b`，v0.32–v0.34 后，最终候选）

#### Changed
- **候选制品重建**：v0.32–v0.34 续推并推送（`b72b8e0..454008b`）后重新构建引擎与安装器（干净树 `dirty=false`）：引擎 SHA-256 `bfeed64c764b93b1e4bb8fc507b5c12bc3928e2f45916ca7273d6d127cc0f38c`（fingerprint `0.12.0+454008b`，86,894,592 字节）、安装器 SHA-256 `6c1ebc65e98cc52e4f9b30b2302008a488b8b51d3a94ccbbc423cc2ecddb8502`（26.0 MB，内嵌引擎哈希一致）。
- **验证**：`scripts/fingerprint.js check --require-clean-worktree` PASS；`scripts/mcp-e2e.js --exe dist/disk-clean-win-x64.exe` PASS（22 行响应 / 非协议行 0）。
- **说明**：取代上一候选 `294e52e`（`5b0d44ff…`/`6cc7be24…`）与 `7f55e94`（真机/Sandbox 证据仍见 `docs/REAL-ENVIRONMENT-CHECKLIST.md`；新候选真机复验未做）；未 tag/发布。

### 2027-01-02 v0.34.0 R11 已知取舍注释与整改记录

#### Changed
- **规则注释**：`lib/rules.js` 写明 R11 两项已知取舍——备份树保守否决（整段目录名匹配、宁漏不误伤）；只读清单根目录本身若为空会进入 `empty-dirs` 样本的窄缝（`isFile === false` 只查祖先、不查目录自身；空目录无数据，属不扩大只读否决的保守取舍）。**不改任何行为**。
- **文档**：新增 `docs/REMEDIATION-2027-01-02.md`（v0.32–v0.34 实施、测试、注入与未证事项）并登记 `docs/README.md` 现行表。

### 2027-01-02 v0.33.0 状态文件锁瞬时 EPERM 加固（`b205349`）

#### Fixed
- **锁获取瞬时占用**：`lib/statefile.js` `tryAcquire` 对 `openSync(lockFile,'wx')` 的 `EPERM/EACCES/EBUSY`（Windows delete-pending / 共享冲突 / 杀毒扫描占用）不再直接抛出，而是视为瞬时锁竞争，由 `acquireSync` 按 `retryMs` 重试到 `timeoutMs`（持续错误最终 `LOCK_TIMEOUT`）；open 成功但写入阶段瞬时失败时清理自造锁文件。修复 CI `compat (20)` 出现的 `statefile.js` 并发自增子进程 `EPERM`。
- **释放/原子写/删除/追加重试**：`releaseLock` 的 `unlink`、`atomicWriteFileSync` 的临时文件 `open/write/close` 与失败清理 `unlink`、`runMutation` 的 DELETE `unlink`、`appendLineLocked` 的 `appendFileSync` 对 `EPERM/EACCES/EBUSY` 做有限次短退避重试（`ENOENT` 幂等保持）；`atomicWriteFileSync` 失败返回保留 `code`。
- **测试可诊断性**：`test/statefile.js` 新增 4b 确定性注入（`open(.lock,'wx')`/`unlink(.lock)`/`rename` 第一次 EPERM → 成功；持续 EPERM → `LOCK_TIMEOUT`；原子写失败保留 `EACCES`）；`runWorker` 真正使用 `opts.timeoutMs`（超时 kill）并监听 `error`；`test/_statefile-worker.js` 失败输出 `{code,error}`；`rmQuiet` 带 `maxRetries/retryDelay`。
- **注入验证（v0.33.0）**：3 组旧行为注入均变红、恢复后绿——① 瞬时 EPERM 改回 throw；② releaseLock 去重试；③ 原子写失败丢 `code`。

### 2027-01-02 v0.32.0 名义与只读能力分级（M5，`5230198`）

#### Changed / Fixed
- **`unused-programs` 风险口径**：`lib/programs.js` 只读建议 `risk: 'low'` → `'unknown'`（note 写明「使用情况未知（仅提示，不代表低风险）」）；GUI 可执行摘要显示「未知 / Unknown」而非「低」；`action:'review'` 不变。
- **`schedule` 非只读明示**：GUI 计划任务页新增常驻提示 `sched.notice`（仅扫描+报告、不清理；新增/删除会注册/删除 Windows 计划任务）；CLI `--help` 中英补「add/remove 会注册/删除 Windows 计划任务」。
- **MCP 描述与注解**：`disk_scan` 描述改为「不修改用户文件（会写报告与本地缓存）」并列出只读建议（久未使用的程序、手动处理清单）；`test/mcp-protocol.js` 显式断言 `disk_similar_images`/`disk_oddities` 的 `readOnlyHint:true && destructiveHint:false`。
- **文档**：`docs/CAPABILITY-MATRIX.md` 新增 `unused-programs` 只读建议行、schedule 行补「仅扫描+报告，不清理；注册/删除 Windows 计划任务」、新增 M5 只读/建议/系统变更口径段；README 中英同步。
- **测试**：`test/programs-usage.js`（risk=unknown + execSummary）、`test/gui-e2e.js`（摘要风险列含「未知/unknown」、计划任务页提示可见）、`test/cli-i18n.js`（中英 schedule 帮助）、`test/docs-consistency.js`（矩阵 M5 口径）、`test/mcp-protocol.js`。
- **注入验证（v0.32.0）**：4 组旧行为注入均变红、恢复后绿——① risk 改回 `low` → programs-usage 红；② 去掉 GUI 计划任务提示 → gui-e2e 红；③ 帮助去掉计划任务说明 → cli-i18n 红；④ `disk_scan` 描述改回「不修改任何文件」→ mcp-protocol 红。

### 2027-01-02 v0.12.0 候选重建（`7f55e94`）

#### Changed
- **候选制品重建**：v0.24–v0.31 整改合并后重新构建引擎与安装器（干净树 `dirty=false`）：引擎 SHA-256 `9a685e7a57a2deb24b910df748214dac81072233441ff5b43b4aa8b5c4b0a55c`（fingerprint `0.12.0+7f55e94`，86,892,544 字节）、安装器 SHA-256 `471acaa5f7b7740b34481d2ea532fe21df267b4a05c005ea1c0ae516cfec0fbb`（26.0 MB，内嵌引擎哈希一致）。
- **验证**：`scripts/fingerprint.js check`（含 `--require-clean-worktree`）PASS；`scripts/mcp-e2e.js --exe dist/disk-clean-win-x64.exe` PASS（22 行响应 / 非协议行 0）。
- **说明**：构建于 `7f55e94`（产品代码同 `f21d8c3`；后续提交仅测试/文档）。取代旧候选 `4ac2620`（其真机/Sandbox 复验证据仍见 `docs/REAL-ENVIRONMENT-CHECKLIST.md`；新候选的真机复验未做）；已推送 `40ec815..7f55e94` 到 `origin/master`（CI build/codeql/zizmor 绿），未 tag/发布。

### 2026-12-31 v0.31.0 架构收敛：统一 PowerShell 执行器 / 收据字段单源 / 路径键单源（R9，`f5786b4`）

#### Changed
- **统一 PowerShell 执行器 `lib/ps.js`**（新文件）：`-NoProfile -NonInteractive -EncodedCommand` + UTF-8 输出前缀 + 超时/maxBuffer 默认值归一；提供 `runScript`（spawnSync，`{ok,status,out,err}`）、`execScriptSync`（execFileSync，返回 stdout，失败抛错）、`runFile`（`-File`，同时返回 out/err 与 stdout/stderr 兼容字段）。
  - 迁移：`clean.runPS`、`engine-core.runPS`、`programs.runPS`（**补上此前缺失的 UTF-8 前缀**）、`i18n.detect`、`recyclebin` Shell fallback、`dedup` 硬链接 PS 回退、`health` 默认 runner、`usn` 默认 PS runner、`restore` 默认 runner/status。`clean.js` 的 `utf16leB64` 死代码移除。
  - 超时错误归一：spawnSync 超时（ETIMEDOUT）现在保留错误码并附 stderr。
- **共享收据字段单源 `clean.resultReceipt(r, planIdFallback)`**：`lib/serve.js` `apiClean` 与 `lib/mcp/tools.js` `disk_clean` 的 `resultFields` 改用它（items/failedPaths/retryPaths/auditFailed/planId/logicalRemovedBytes/recycledConfirmedBytes/recycledUnverifiedBytes/freedBytesPartial/recoveryUnverified/space/volumeDeltaBytes），不再各抄一份。
- **路径键单源 `guard.normKey(p)`**：`safety.normKey`、`clean.keyOfPath`、`engine-core.keyOf` 统一委托 `guard.normKey`（词法归一+小写+去尾斜杠）。
- **测试**：`test/remediation-f.js` F3 改为 `lib/ps.js` 行为断言（UTF-8 前缀生效/对照 `utf8:false`/超时返回错误）+ engine-core/clean/programs 接线断言；`test/remediation-c.js` 增 R9（resultReceipt 归一与 planId 回退、guard.normKey 归一含盘根、三处委托静态断言）。
- **注入验证（v0.31.0）**：3 组旧行为注入均变红、恢复后绿——① ps.js 去掉默认 UTF-8 前缀 → clean.runPS 输出 gb2312 红；② resultReceipt 丢 logicalRemovedBytes → HTTP 成功响应断言红；③ guard.normKey 不去尾斜杠 → 盘根断言红。

### 2026-12-31 v0.30.0 UNC 根前缀保留 + 逃生白名单审计（R7，`0456422`）

#### Fixed
- **UNC 扫描根路径构造**：`lib/engine-core.js` 新增 `uncPrefix()`；`splitSegs` 先剥 `\\server\share` 前缀再分段（规则匹配不再把 server/share 当普通段）；`rootPathOf` 对 UNC 偏移 2 段并补回 `\\` 前缀（旧实现把 UNC 垃圾根拼成相对路径 `server\share\...`）。纯函数提升到模块级并导出 `_paths` 供单测。
- **`guard.canonKey` UNC 安全**：UNC 路径不做 `realpathSync.native`（网络共享 realpath 可能阻塞/触网），改为词法 `path.resolve` + 小写并保留 UNC 前缀。
- **`escapedWhitelist` 写入审计**：`lib/clean.js` 普通清理审计条目新增 `escapedWhitelist`（junk-temp 临时段逃生通道的路径清单），事后可核对哪些路径绕过白名单。
- **测试**：`test/engine-edge.js` R7（splitSegs/rootPathOf/guard.canonKey/safety.checkPath UNC 根内外/clean 计划往返，lstat 桩避免触网）；`test/remediation-c.js` R7（escapedWhitelist 计划与审计）。
- **注入验证（v0.30.0）**：4 组旧行为注入均变红、恢复后绿——① splitSegs 不剥 UNC 前缀；② rootPathOf 丢 UNC 前缀；③ canonKey UNC 不归一；④ 审计不写 escapedWhitelist。

### 2026-12-31 v0.29.0 验证补证：长写等待行为 + 100 万级基准（R3，`de96dfe`）

#### Added / Changed
- **长写等待循环行为化**：`lib/serve.js` 在 `mutatingWaitStep` 之上抽出 `waitForMutatingDrain`（可注入 getCount/now/grace/poll），shutdown 改用它；`test/remediation-d.js` 增行为断言（count 序列 -1→2→0：持续等待、只告警一次、最终 done；`-1` 未知永不当作已归零；超时永不 done）。
- **100 万级合成基准（R3）**：运行 `scripts/bench-scan.js --dataset --files 1000000 --dirs 10000 --dup-groups 20`（隔离临时 HOME、自清理，约 16 分钟）：生成 486,073 ms；walk 311,239 ms / 1,000,000 文件 / 峰值 RSS 169.9 MB；dedup 123,979 ms（225,920 组，合成内容周期性重复）；oddities 30,000 ms 触达默认 30s 预算（`truncated=true`，149,368 文件）。结果记入 `docs/BENCHMARKS.md` §2.5 与 `docs/REAL-ENVIRONMENT-CHECKLIST.md`。
- **注入验证（v0.29.0）**：`mutatingWaitStep` 恢复旧行为（`left<=0` 当作已归零）→ remediation-d R3 行为断言红、恢复后绿。
- **仍未验证（需真人）**：真实交互式关窗长写 >60s（C# 壳）、GUI 高 DPI/读屏。

### 2026-12-31 v0.28.0 测试加固（R6，`60b2ec1`）

#### Changed
- **engine-edge 显式 SKIP**：链接/长路径创建失败不再静默 `console.log`，记录为 `SKIP-RECORD: ...`；若 symlink 与 junction 同时不可用则测试失败（受控环境可 `DSK_ALLOW_SKIP_LINKS=1` 显式降级）。
- **D-b 等待决策行为化**：`lib/serve.js` 抽出并导出纯函数 `mutatingWaitStep(left, elapsed, warned, grace)`（shutdown 使用）；`test/remediation-d.js` 增行为断言（count=0 才 done、-1 未知不得当已归零、超 60s 首次告警且只告警一次、超时永不 done）。
- **GUI quickScope 断言行为化**：删除 `test/remediation-e.js` 对 `home-report.js` 的源码字符串断言；`test/gui-e2e.js` 增负例（无 quickScope 的历史报告不显示 `#quickScopeNotice`），与既有正例成对。
- **remediation-f 真实 worker**：MCP/HTTP 的 `recoveryUnverified` 用例不再 mock `taskRunner.runTask`，改为设置 `NODE_OPTIONS=--require _fake-system-preload.js` 走真实 worker 子进程 + 系统动作替身，并断言夹具文件已被模拟移走、`cleanPaths` 有记录。
- **capability-matrix 剥注释**：CLI `case '...'` 提取前先用 `_source.js` 的 `stripJsComments` 剥注释，并加自检（注释里的 `case` 不得计入）。
- **注入验证（v0.28.0）**：5 组旧行为/弱点注入均变红、恢复后绿——① 不剥注释 + 注释里 ghost case → “这些 CLI 命令没写进能力矩阵：ghost-cmd”（探针：修复后仅 ghost 注释仍绿）；② mutatingWaitStep 把 -1 当已归零 → D-b 行为断言红；③ 无条件渲染 quickScopeNotice → gui-e2e 负例红；④ worker 不返回 recoveryUnverified → MCP 断言红；⑤ 强制 symlink/junction 失败 → engine-edge 报“链接跳过不可静默”。

### 2026-12-31 v0.27.0 文案诚实化 + 帮助/退出码（R5 + R8，`f76c5bb`）

#### Fixed
- **首页文案**：`gui/web/index.html` 副标题去掉「微信/QQ 等缓存」（与 `core.js` 的 `home.sub` 中性文案一致；rules 并无微信/QQ 规则）。
- **风险列 i18n**：`home-scan.js` 执行摘要风险列改为 `risk.*` 翻译（zh: 低/中/高（不可逆）/未知；en: low/medium/high (irreversible)/unknown），`core.js` 增 4 对键。
- **README 口径诚实化（中英）**：`~8x faster` 改为「单机实测约 8×，非逐机保证」（4 处 + 中文对应）；`Markdown report (EN/ZH)` 改为「中文模板；快扫范围段中英双语」；截图说明由「kept out of repo」改为 `docs/images/`（文件确实存在）；GUI 双语声明去掉「fully/完整」；退出码改为实际语义「0 成功 / 1 错误 / 2 部分完成或结果未知 / 3 扫描取消」。
- **CLI 帮助**：`--help` 新增退出码段（0/1/2/3 语义）、`--quick` 仅单根约束、无报告也可清空回收站说明；`lib/i18n.js` 同步英文条目；mftscan 说明改「单机实测约 8x 提速」。
- **日程视图**：`view-schedule.js` 频率/星期/状态本地化（daily/weekly/once、周一..周日、Ready/Running/Disabled），`core.js` 增中英键。
- **测试**：`test/gui-e2e.js` 断言 zh 风险列为中文标签、切英文后为英文标签；`test/cli-i18n.js` 断言中英 help 均含退出码、`--quick` 单根与无报告回收站说明。
- **注入验证（v0.27.0）**：2 组旧行为注入均变红、恢复后绿——① 风险列恢复原样输出 `x.risk` → gui-e2e「R5 风险列应本地化为中文标签」红；② 帮助去掉 `--quick` 仅单根说明 → cli-i18n 红。

### 2026-12-31 v0.26.0 GUI 快扫入口 + 无报告清理中心（R4，`6035aa0`）

#### Added
- **GUI 快扫开关**：`gui/web/index.html` 扫描区新增「快扫（只查常见缓存）」勾选；`home-scan.js` 点击扫描时校验单根（多选盘直接提示 `home.quickSingleRoot`，不发请求），确认弹窗显示「不覆盖全盘」范围提示，`/api/scan` 请求体带 `quick:true`。
- **`/api/scan` 透传 `--quick`**：`lib/serve.js` `spawnScanJob` 接受 `body.quick===true` 追加 `--quick`；多根 + quick 返回 400（与 engine-core 单根约束一致）。
- **无报告清理中心**：`gui/web/home-scan.js` 新增 `renderNoReport()`（隐藏报告 tab、只显示清理中心）；`boot.js` 在 `/api/report` 404 时调用它；`home-report.js` `renderCleanCenter(null)` 安全渲染并提示「清空回收站不需要报告」，回收站按钮不再因无报告/无建议而禁用（仍先预览后确认），一键全清在无报告时禁用；`findSugg` 空安全。
- **i18n**：`home.quick`/`home.quickNote`/`home.quickSingleRoot`/`rep.noReportCleanHint` 中英。
- **测试**：`test/serve-integration.js` 7q（多根快扫 400、单根 quick 真实走 worker 得 quick 专属错误证明 `--quick` 透传）；`test/gui-e2e.js` 3b（多盘快扫拦截、单盘确认弹窗提示、请求带 `quick:true`）与 9b（无报告启动：隐藏 tab、显示说明、回收站按钮可用、junk-temp 禁用）。
- **注入验证（v0.26.0）**：4 组旧行为注入均变红、恢复后绿——① serve 不透传 `--quick`；② 去掉多根快扫 400；③ GUI 不发送 `quick` 字段；④ 无报告时回收站按钮仍禁用。

### 2026-12-31 v0.25.0 收据语义四点收口（R2，`0ae4547`）

#### Fixed
- **无逐项行不再凭 `OK N` 假成功**：`lib/clean.js` 删除“无逐项行且 OK N>0 时把前 N 项强标 moved”的替身兼容分支；无逐项行时只按原路径是否仍存在判定，不能证明的项保持 `failed`（`ok:false`/`partial` 如实呈现）。
- **`recycledConfirmedBytes` 只计可确认项**：`recoveryUnverified` 时只计拿到 `recoveryKey` 的 moved 项，未确认部分单列 `recycledUnverifiedBytes`（结果与审计同步）；已验证路径口径不变；`logicalRemovedBytes` 仍为原路径消失的逻辑量。
- **`currentUserSid` 失败不缓存**：解析失败不再置 `_currentSidResolved`（下次调用重试）；whoami 改用 `%SystemRoot%\System32\whoami.exe` 绝对路径优先（修复 Git Bash 等 PATH 先命中 Unix whoami 导致恒失败的环境）。
- **恢复归属只认成功项**：`lib/recycle-index.js` 的 `cleanedPathSet/cleanedKeySet` 对含 `items` 的审计只取 `status==='moved'`（清空回收站按 `removed`），排除 `result==='error'` 条目与 `*:\$RECYCLE.BIN` 通配符；无 items 的旧审计回退 paths 但仍排除通配符。
- **测试**：`test/remediation-c.js` 新增 R2 三组（无逐项行假成功、unverified 确认量分列、恢复归属集合）；`test/remediation-f.js` 新增 R2 `currentUserSid` 失败后重试（子进程模拟 SystemRoot 缺失再恢复）。
- **注入验证（v0.25.0）**：4 组旧行为注入均使目标断言变红、恢复后绿——① 恢复 okCount 强标回退；② `recycledConfirmedBytes` 计入全部 moved；③ `cleanedPathSet` 纳入失败项；④ `currentUserSid` 失败缓存 null。
- **文档**：`docs/SAFETY.md` 不变量 17、`docs/BRANCH-MATRIX.md` 收据/恢复索引行。

### 2026-12-31 v0.24.0 HTTP 写通道预览绑定（R1，`0ab7245`）

#### Fixed
- **HTTP 写通道缺跨请求预览绑定（R1）**：`lib/serve.js` 新增一次性预览登记表（`issuePreview`/`consumePreview`，TTL 10 分钟、上限 200、`DSK_PREVIEW_TTL_MS` 可注入）：
  - `/api/clean`：dry-run 预览返回服务端签发的一次性 `planId`（`pv-…`）并登记类型/原始输入路径/olderThan/cursor/cutoffMs/计划指纹；执行（`dryRun:false`）必须回传该 `planId`，服务端按登记参数重算 `clean.validate` 并比对计划指纹（文件/报告/回收站在预览后变化即 400），并保留“执行必须原样回传预览候选 paths”检查；`recycle-bin` 同样预览→执行；响应新增 `planDigest`（确定性计划指纹）。
  - `/api/organize`：`apply`/`rollback` 的 dry-run 预览签发 `planId`（apply 绑定 items+roots，rollback 绑定 batch 摘要）；执行必须带该 `planId`，apply 只执行服务端登记的 items/roots（篡改 `body.items` 400），rollback 将 `expectBatch` 透传给 worker。
  - `/api/dedup`：`rollback:true` 默认只 dry-run 预览（返回 `wouldRestore` 与 `planId`，不改文件）；执行需 `dryRun:false` + `planId`，可回滚记录自预览后变化时 400 拒绝。
  - GUI：`view-dedup.js` 回滚先预览再确认再带 `planId` 执行；`view-organize.js` apply/rollback 预览→确认→带 `planId` 执行。
- **测试**：`test/serve-integration.js` 新增 7p（单请求直发 400、伪造/复用/过期 planId、预览后候选变化 400、organize apply 预览→执行与篡改 items 400、organize/dedup 直发 400、dedup rollback 默认只预览）；`test/remediation-a/c/f.js` 的 HTTP 执行用例改为预览→带 planId；`test/gui-e2e.js` stub 返回 planId 并断言回收站/junk/批量/续跑/回滚执行都回传 planId。
- **注入验证（v0.24.0）**：3 组旧行为注入均使目标断言变红、恢复后绿——① 跳过 clean planId 绑定 → “R1 直发 clean 必须 400：200 …”；② organize apply 接受任意 items → “R1 直发 organize apply 必须 400：200 …”；③ dedup rollback 忽略 dryRun → “dedup rollback 默认应只预览并签发 planId：400 …”。
- **文档**：`docs/SAFETY.md` 安全不变量 16、`docs/BRANCH-MATRIX.md` serve 写通道行、`docs/CAPABILITY-MATRIX.md` R1 口径。

### 2026-12-30 真机发现修复（`7e9dd9f`）

#### Fixed
- **Session 0 未验证回收站（`recoveryUnverified`）**：普通清理在真实/可映射路径下若 `moved` 项拿不到 `recoveryKey`（如 SSH Session 0 下 Shell 退化永久删除），结果与审计标 `recoveryUnverified:true`，note 不再声称“已移入回收站”；CLI 打印“无法确认已移入回收站（可能已永久删除）”并退出 2；MCP 返回 `ok:false+recoveryUnverified`，HTTP 返回 409+字段；worker 原样透传。注入 `runPS` 测试夹具的既有语义不变。
- **回收站多 SID 范围**：`lib/recyclebin.js` 新增 `currentUserSid()`（`whoami /user` 解析并缓存）；`snapshotRecycle` 默认只统计当前用户 SID 的条目（条目无 sid 时兼容 Shell fallback/测试替身；`currentSid` 可注入），与 `Clear-RecycleBin` 只清当前用户一致，避免孤立 SID 导致 `clean recycle-bin` 计数不一致/partial。
- **PowerShell UTF-8 输出**：`lib/clean.js` 与 `lib/engine-core.js` 的 `runPS` 统一在脚本前加 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;`，修复中文系统下 `$_.Exception.Message` 等本地化错误在审计 `items[].reason` 的 GBK 乱码。
- **oddities 时间预算**：`lib/oddities.js` 新增 `DEFAULTS.maxMs = 30000` 与 `opts.maxMs`，在文件/目录检查前检查预算，超时置 `timedOut:true`/`truncated:true` 并停止遍历；engine `scan --oddities`、CLI/MCP/HTTP/worker 透出 `timedOut`，Markdown 报告注明结果不完整；CLI 新增 `--max-ms`，MCP/HTTP 支持 `maxMs`。
- **测试**：新增 `test/remediation-f.js`（套件 55→56）；4 组隔离副本注入（去掉 unverified 标记 / 去掉 SID 过滤 / 去掉 PS 前缀 / 去掉时间预算）均变红，恢复后绿；`test/remediation-a.js`、`test/remediation-c.js` 的 CLI 替身场景补 `recycleLists` 以模拟成功移入回收站。
- **真实主机发现（已由 `7e9dd9f` 修复）**：① Session 0 清理退化永久删除却仍称移入回收站；② `snapshotRecycle` 统计所有 SID 而 `Clear-RecycleBin` 只清当前用户；③ PowerShell 本地化异常消息 GBK 乱码；④ `scan --oddities` 在主机上逐文件 open 过慢（20 万上限约 60 次/秒）。
- **最终候选与复验（`4ac2620`）**：引擎 SHA-256 `2214b07170e193224e5794de3d20994b382a27ba2ba1a86e0b069f25e0b473a9`（fingerprint `0.12.0+4ac2620`，dirty=false）、安装器 `c9f657d3490fae4fcf4ff4f4182e5443fc3feab49a43609caa451624c015d401`（内嵌引擎一致，`fingerprint.js check` PASS）。主机 SSH Session 0 复测 `recoveryUnverified` exit 2 + 审计标记 + keep 保留 PASS，`oddities C:\Users --max-ms 3000 --json` 4.1s `timedOut=true` PASS；Windows Sandbox（`dsk-sbx-final-20261230`）identity/A1 真实回收往返/B2/oddities/MCP E2E/hardlink E2E/安装器 0.11.0→0.12.0 升级 + GUI 存活 + 卸载 reg=0/全新安装卸载全部 PASS；100k 3 复跑 full 56.4/58.5/58.7s（旧 107.6–108.3s，约 1.9×）、quick 17.3–18.8s（旧 29.8–31.7s）、首次计划 4.2s；长写关窗 UNVERIFIED、1M 未跑。测试目录/任务已清理，主机保留 `.disk-clean` 与 3 个被占用项，沙箱后 C 盘可用 14.32 GB（7.2%）。

### 2026-12-30 主机真机验证发现与修复（`37f4a29` / `71b90bd`）

#### Fixed
- **安全校验性能放大（真实主机发现）**：`lib/engine-core.js` `suggestDenied` 改为复用一次构建的安全上下文（quick 枚举替换 roots 后重置）；`lib/safety.js` `makeContext` 预计算 `normRoots/canonRoots`，`checkPath` 不再对每个文件重复 `realpath` 全部扫描根并复用自身 `canonKey`。真实主机 `scan C: --quick` 的 1 万文件曾耗时 637.7s，修复后同机实测 14.4s（二次 4.5s）。新增 `test/remediation-a.js` 多根性能回归（旧实现 realpath=420 变红，恢复后绿）。
- **自扫描进度文件进入候选（真实主机发现，`71b90bd`）**：walk 与 `collectTempCandidates.expandSafe` 跳过 `--progress` 自身临时文件（`%TEMP%\dsk-progress-<pid>.json`）。此前 `clean junk-temp` 在主机上 107/111 成功、1 项失败正是扫描结束后已被 CLI 删除的进度文件，导致必然 `partial`（exit 2）。新增回归断言旧实现变红、恢复后绿。
- **真实主机验证与清理（笔记本 `wb_duzejun-1`，非沙箱）**：删除 4 个 `dsk-sbx-*` 任务与 `C:\dsk-sandbox*` 两目录（C 盘可用 12.75→13.34 GB）；`build-info 0.12.0+d3575b2`、`doctor`、`drives`、`health`（两块 SSD Healthy）、`quota C:`（17.9s / 1,243,854 条）、`mftscan C:` 两次增量与 `--refresh` 全量完全一致（972,760 文件 / 267,508 目录 / 153 GB）、交互 Session 1 真实回收往返 PASS；性能修复后 `scan C: --quick` 同机 637.7s→14.4s（二次 4.5s），`clean junk-temp` 预览 12.9s，并触发 E 真实截断告警（35 垃圾根 / 5 profile / 2 处浏览器 profile 截断）。清理结果：`junk-temp` 107/111 项成功（逻辑量 1.72 GB，3 项被占用失败：`NVIDIA\DXCache` 160.8 MB、`Temp\BE39…/swap.vhdx` 36 MB、`~$KC6D3.tmp` 252 KB；重试 0/3 失败）；`empty-dirs` 4/4 成功（保留空 Temp 根目录）；孤立旧 SID 回收站 132 个 `$I/$R` 条目（1.31 GB）手工清理；`clean recycle-bin` 111/111 成功、卷可用空间 +1.4 GB、`recycle list` 为空。C 盘最终可用 15.86 GB（7.9%）；临时计划任务与 `C:\dsk-host-verify-20261230` 已删，`C:\Users\SQCYQS\.disk-clean` 保留审计/状态。候选 `32ab696` 构建 SHA-256 `7db433558bb65f48833a939c091d891d1d20997ff5e04d6f839d9815538653bb`（fingerprint `0.12.0+32ab696 dirty=false`）。
- **真实主机发现（后续于 `7e9dd9f` 修复）**：① SSH Session 0 下 `clean` 的 Shell 删除退化为永久删除且 `recoveryKey` 为空，CLI 仍称“已移入回收站”；② `snapshotRecycle` 统计所有 SID 的回收站而 `Clear-RecycleBin` 只清当前用户，存在孤立 SID 时 `clean recycle-bin` 会报 partial；③ PowerShell 本地化异常消息经 GBK 输出被按 UTF-8 解码，审计 `items[].reason` 乱码；④ 全盘 `scan C: --oddities` 的 oddities 阶段逐文件 open 上限 20 万，在主机上约 60 个/秒，本次中途终止未完成（非清理决策依赖）。

### 2026-12-30 F2/候选验证（`2186763` + 沙箱）

#### Added / Changed
- **CI 精确下限**：compat 矩阵改为 `[18.15.0, 20, 22]`（`test/ci-workflow.js` 同步），run `52568000072` 四 job 全绿（首次实测 Node 18.15.0 通过）。
- **稳定化**：`safety-gates` A7 断言适配 D-c 的 `recycle-index` 委托（要求 `recycle-index` 使用 `guard.canonKey` 且 serve 委托 `matchToolCleaned`，保留单源检查）。
- **本地候选**：最终 HEAD `d3575b2`（worktree clean）重建：引擎 SHA-256 `cca3bbad09f6b40aaa4fefa568344fbb0d3c948cdb4d25715607243681d66a02`（fingerprint `0.12.0+d3575b2 dirty=false`）、安装器 `9c7fb3ca54c45bb5e2f97430c601b5a3915b229a5a8b987c027f1496bb40c36f`（内嵌引擎哈希一致）。
- **Sandbox 实测（`jishi-laptop`，一次性 Windows Sandbox）**：主轮（commit `2186763`，产品代码同最终 HEAD）A1/B2/B3、回收站清空 1→0、真实 MCP E2E/hardlink E2E、硬链接合并回滚、计划任务、MFT 退出、配额、安装器 0.11.0→0.12.0 升级 + GUI 启动存活 + 卸载均 PASS；`health` 因沙箱无物理盘 WMI 未验证；100k 树 3 复跑 full 107.6–108.3s / quick 29.8–31.7s / RSS≈33MB；最终候选 `run2` 复验身份/A1/B2/空回收站 noop/整理快捷方式改写与回滚全部 PASS。详见 `docs/REMEDIATION-2026-12-29.md` §5 与 `docs/REAL-ENVIRONMENT-CHECKLIST.md`。

### 2026-12-30 E 快速扫描范围回读（`bcdb3f3`）

#### Fixed
- **浏览器 profile 截断告警**：`lib/quick-roots.js` `listDirs` 返回截断状态；某浏览器 User Data profile 数超过 50 时置 `truncated:true` 与 `browserProfilesTruncated`，note 明示列表可能不完整（第 51 个不再静默丢失）。
- **quickScope 全链路回读**：engine `quickScope` 带 `browserProfilesTruncated`；Markdown 新增中英双语「定向快速扫描范围 / Quick scan scope」段（输入根、枚举根数、profile、过滤数、截断/不完整告警、不覆盖全盘说明）；MCP `disk_report` 默认响应带 `quick/quickScope` 且 `section` 支持 `quickScope`；CLI `scan`/`report` 终端显示范围与不完整告警；GUI 清理中心新增 `#quickScopeNotice`（含过滤与截断提示，i18n 中英）。
- `test/remediation-e.js`（套件 54→55）与 `test/gui-e2e.js` 覆盖 51/50 profile 边界、报告/Markdown/CLI/MCP/HTTP/GUI 回读；3 组注入均变红。

### 2026-12-30 D-b/D-c 收口（`667caba`）

#### Fixed
- **关窗等待与查询失败（D-b）**：`MainForm.QueryMutating` / `Program.QueryMutatingCount` 在 HTTP 失败/解析失败时返回 `-1`（未知）而非 0；关窗确认与 `WaitForMutatingTasks` 把未知当可能仍有任务处理；60 秒后只告警并继续等待，不再终止进程树；`serve` shutdown 不再对 mutating 调用 `killActiveSync`（只清理只读任务并等待）。
- **恢复索引（D-c）**：新增 `lib/recycle-index.js`（锁 + 原子写，容量 5000）；普通清理成功且有恢复 key 的成功项写入索引；CLI `recycle list/restore`、MCP `disk_recycle`、HTTP `/api/recycle/*` 统一从「审计 + 索引」并集匹配（排除恢复类审计反污染）；恢复成功后移除索引项；审计轮转后仍可恢复，审计写失败仍报 `auditFailed`。

#### Tests
- `test/remediation-d.js` 扩展 D-b/D-c：查询失败返回 -1、超 60 秒继续等待、恢复索引在审计清空后 CLI/HTTP/MCP 仍匹配并可恢复清除；D-b/D-c 注入验证均变红。

### 2026-12-30 D-a 收口（`82a534f`）

#### Fixed
- **快捷方式恢复期望数与超时**：`restoreShortcuts` 逐条输出 `RESTORE i OK/FAIL` 并返回 `expected/items/failed`；`organize.rollback` 比较期望数，部分/全部失败时 `partial:true`、审计 `partial`、失败快捷方式保留在待办映射可重试（`items=[]` 时只重试快捷方式）；`runPS` 的 `execFileSync` 加 120s 超时。
- **硬链接回滚映射告警**：worker 收集 `dedup.js` 的 `x.warning` 并返回 `warnings/mapWriteFailed`；MCP `disk_dedup`、HTTP `/api/dedup`、CLI `dedup` 透出告警且不宣称可完整回滚。
- **整理映射写入失败**：`engine --organize` 不再吞掉 `writeFileAtomic` 异常，返回 `mapWriteError`；`organize.apply` 标 `partial:true` + `mapWarning` 并写审计 `partial`；`fix-shortcuts` 同样透出 `mapWarning`。
- **回收站脚本 PowerShell 5.1 数组解析**：`buildRecycleScript` / `restoreShortcuts` 改为先赋值 `ConvertFrom-Json` 结果再 `@($parsed)` 展平，修复 CI 真实 MCP E2E 暴露的嵌套数组路径错误（`test/remediation-d.js` 用不存在路径做无副作用 PowerShell 回归）。

#### Tests
- 新增 `test/remediation-d.js`（注册套件数 54）；D-a 6 组旧行为注入均变红，恢复后绿。

### 2026-12-29 复盘整改（A/B/C 与 F1，`86bf5e1` / F1 `4682e11`；基线 `98832ed`）

#### Fixed
- **A·保留文件保护**：新增 `lib/safety.js` 统一对象级与整子树校验；`summary.excludes` 记录排除/保留前缀，junk-temp 含受保护/排除/只读/联接项的祖先目录不再整收（展开安全叶子，3B+7B=10B 夹具；显式传祖先/保留项拒绝并说明原因）；只读模型/`vhdx`/ProgramData/云同步变体 `OneDrive - <组织>`/备份树（`backup/Users/...`）在垃圾、陈旧大文件、老旧文件、空目录、重复组、显式传参、年龄展开与父目录包裹中统一否决；旧报告缺 `summary.excludes` 拒绝整目录；`roots=[]` 异常报告拒绝。
- **B·确认对象绑定**：清理计划记录对象身份（文件大小+mtime、重复件全量摘要、空目录状态、目录子树签名、回收站 keysHash）与 `planId`，MCP token/HTTP/worker 执行前复核；空目录增项、重复件被改写（1,100,000B→6B 或同大小不同内容）、报告替换、回收站增项/无法枚举均零写入拒绝并要求重新预览；游标内嵌 `cutoffMs`；分页 499/500/501/1203 精确集合/顺序/无重漏；65 个 `.tmp` 与 501 个空目录不再上游截断；部分失败只重试 `failedPaths/retryPaths`；GUI 批量预览失败即停止、空数组执行被 HTTP 400 拒绝。
- **C·结果与空间可核对**：逐项 `items`（状态/原因/恢复键）写入返回与审计；`buildRecycleScript` 输出逐项结果；清空回收站区分 noop/2→0 成功/2→1 部分/2→2 或进程失败/枚举失败未知（CLI 不再 0 次执行退出 0，退出码 0/2/1 与 MCP/HTTP 一致）；`estBytes` / `logicalRemovedBytes` / `recycledConfirmedBytes` / `space`（同卷可用空间前后采样差，允许 0/负，无法测量为 `unknown`）分列；父子路径不重复累计；`measurePathBytes` 顶层不可读报不完整；审计写入失败报 `ok:false + auditFailed`。
- **F1 双语测试**：`age-clean` / `programs-usage` 显式覆盖中英文并保留 `i18n.detect('')` 默认语言选择验证；`DSH_LANG=zh/en` 均通过。

#### Tests / Docs
- 新增 `test/remediation-a.js`、`test/remediation-b.js`、`test/remediation-c.js`（测试替身 `test/_fake-system-preload.js`）；套件 50→53；`test/gui-e2e.js` 新增批量预览失败不写与部分成功待核对象/空间未知提示用例；既有夹具补 `summary.excludes` 并按分页契约更新 >500 输入断言。
- 12 组旧行为注入均使目标断言变红，恢复后三套件绿；详情与未证事项见 [docs/REMEDIATION-2026-12-29.md](docs/REMEDIATION-2026-12-29.md)。同步 `docs/SAFETY.md`、`docs/BRANCH-MATRIX.md`、`docs/CAPABILITY-MATRIX.md`、`docs/README.md`。

> **定版准备（仅本地）**：合并 v0.11.0 之后的全部内部迭代（v0.12.0–v0.23.0，2026-12-26 至 2026-12-28）；随后并入 v0.24.0–v0.34.0，并已于 2027-01-02 经码头审批发布（GitHub Release v0.12.0，tag `v0.12.0` → `0349d54`，见 [docs/release-guide-v0.12.0.md](docs/release-guide-v0.12.0.md) 与 [docs/RELEASE_NOTES-v0.12.0.md](docs/RELEASE_NOTES-v0.12.0.md)）。
>
> 内部迭代的逐版明细保留在下方（日期与短 hash 不变），供追溯与注入验证核对。

### Highlights（v0.12.0）

#### Added
- **按年龄清理**：`--older-than <dur>`（24h / 7d / 2w / 1y；mtime 与 birthtime 都旧才算旧、atime 不参与）覆盖 `junk-temp`（子树年龄展开）、`stale-large`、`old-files`；报告与 GUI 新增 `ageBuckets` 5 桶年龄分布。
- **程序使用证据（只读）**：Prefetch / UserAssist 回退 / 注册表卸载项 → `unused-programs` 只读建议（四值 evidence，「无数据 ≠ 未使用」）。
- **清理计划与续跑**：`buildPlan` 产出不可变计划（固定 `cutoffMs`），候选按规范化路径排序、每批仍 ≤500，`nextCursor` 游标续跑；CLI `clean --continue`、MCP `disk_clean cursor`、GUI「继续清理」。
- **规则包与只读清单**：Playwright / pip / PyTorch 缓存（位置锚定）进入可清理规则；Ollama / HuggingFace / LM Studio 模型缓存、WSL/Docker `.vhdx`、ProgramData 更新包进入只读 `manual-cleanup` 清单（永不进入任何清理类型）。
- **定向快速垃圾扫描**：`scan <根> --quick` / `disk_scan quick:true` 按规则锚点枚举现存垃圾根并只遍历这些目录（`quick:true` + `quickScope`）；清理仍走白名单/guard/token/回收站。
- **MFT 正确性、边界与性能**：USA fixup（351GB vs 485GB 与 743 万条 mismatch 根因）、ATTRIBUTE_LIST 扩展 extent、缓存格式 v2、盘符统一 `C:`、`zeroReads` 告警、512 字节簇显式拒绝、属性头/len 越界保护、路径缓存 + 目录逆序聚合（4 万记录 43.2→26.3 ms）。
- **其它性能**：walk 去掉每目录 realpath；`staleFiles` 收集即按阈值过滤；程序证据 24h 落盘缓存（`--refresh` 强刷）。
- **治理与文档**：CI 兼容矩阵 Node 18/20/22；docs-consistency O/P 结构化 + `testFiles` 递归；GUI 行为锁迁 e2e；覆盖率阈值扩展与原始汇总留档（`docs/coverage-baseline-2026-12-28.json`）。

#### Fixed
- **P1 收口**：MFT 缓存命中（盘符形态）、GUI 可执行摘要三接口同源、无报告清空回收站三面可用、垃圾规则位置锚 + Edge 缓存、清理度量同源（`measurePathBytes` / `pathItems` / `freedBytesPartial`）。
- **MCP token 时序**：`peek` 取 token 绑定的 `cutoffMs` 复算展开、账本校验先于 `consume`（账本拒绝不耗一次性 token）、`cursor` 进 payload 绑定。
- **展示/文案**：`duplicates` 建议计数/大小修正、`uninstall-orphans` 空占位移除、CLI 英文文案补齐 13 条、Markdown 程序证据四值渲染。

#### Tests
- 50 个套件 + 3 项 T1/状态目录自检（`node test/all.js` 53/53）；本地 Node 18.16.0 / 20.18.0 / 22.21.1 全量通过；覆盖率 83.42%（函数 85.08%）。每版注入验证记录见下方内部迭代条目。

**内部迭代记录（v0.12.0–v0.23.0，保留日期与短 hash）**

### 2026-12-28 v0.23.0 测试与治理加固（`6ab9bd2`，M4）

#### Added
- **CI 兼容矩阵 Node 18/20/22**（`.github/workflows/build.yml`）：新增 `compat` job（`windows-latest`、`strategy.matrix.node-version: [18, 20, 22]`、`fetch-depth: 0`、语法检查 + `npm ci` + `node test/all.js`；不重复覆盖率/构建/真实回收站步骤）。`test/ci-workflow.js` 断言 compat job 存在、矩阵精确为 `[18, 20, 22]`、必需步骤齐全且无 `continue-on-error`/`if: false` 绕过；build job 的「不重复跑 test/all.js」断言收窄到 build job 范围（含 `sliceJob` 自检）。**本地实测**：Node 18.16.0 / 20.18.0 / 22.21.1 全量 53/53 通过；`engines.node >= 18.15` 不变。
- **覆盖率阈值与证据**：`scripts/coverage.js` `KEY_FILES` 新增 `lib/quick-roots.js` 85、`scripts/fingerprint.js` 40、`scripts/release-docs.js` 45、`scripts/mcp-e2e.js` 25（按实测 100% / 47.6% / 52.6% / 28.7% 留缓冲）；原始汇总留档 `docs/coverage-baseline-2026-12-28.json`（`docs/COVERAGE-BASELINE.md` 引用并补 v0.18–v0.23 校准行）。

#### Changed
- **GUI 静态文本锁迁行为**（`test/gui-smoke.js`）：移出 8 处已被 `test/gui-e2e.js` 行为覆盖的源码正则锁（回收站 `rbConfirm`/确认按钮禁用、整理页 0 勾选不执行、模态框 `inert` 开合与 `closeModal`、危险模态框焦点 Cancel、`Escape` 关闭、报告历史打开、去重内联 `role=alert`），保留结构性/未覆盖项（`aria-modal`/`role=dialog`、DPI manifest、CSS、live region、i18n 属性、未在 e2e 覆盖的错误态等）。
- **文档门禁结构化**（`test/docs-consistency.js`）：新增 `mdSection`（按标题切片，跳过 fenced code block 内的 `#` 注释行）；O（反馈闭环）与 P（分发恢复）从全文子串改为「条目必须出现在正确章节」——issue 模板 frontmatter 完整性、MAINTENANCE 表格/反馈口径、DISTRIBUTION 四章节各自命令、CODE-SIGNING 方案对比三行表格与接入/不做边界、WinGet README/PR-CHECKLIST 分章节核对项；`testFiles` 改为递归枚举（相对 posix 路径 + 排除 `_` 辅助模块 + 临时目录递归自检）。
- **维护清单**（`docs/MAINTENANCE.md`）：新增「CI 兼容矩阵（Node 18/20/22）」检查项与 v0.16–v0.23 两条维护记录。

#### Tests
- `npm run check` PASS 134 files；`node test/all.js` 53/53（Node 18.16.0 / 20.18.0 / 22.21.1 均通过）；`npm run coverage:check` PASS 83.42%（函数 85.08%，992/1166）。

> 注入验证：compat 矩阵改回 `[20, 22]` → `test/ci-workflow.js` 变红；把 `npm publish --dry-run` 移出「npm 恢复清单」章节（仍留在文件末尾）→ 结构化 `test/docs-consistency.js` 变红（旧子串门禁不会红）；把 `core.js` 的 `inert` 改名 → `test/gui-e2e.js` 变红（迁移后的行为断言仍生效）（均已还原，`cmp` 一致）。

### 2026-12-28 v0.22.0 定向快速垃圾扫描 `--quick`（`2163ffd`，M2 后半）

#### Added
- **定向快速垃圾扫描**（`lib/quick-roots.js` + `lib/engine-core.js`）：按 `lib/rules.js` 位置锚枚举现存垃圾根——每用户 profile 的 `AppData\{Local,Roaming,LocalLow}\Temp`、开发缓存根（`ms-playwright`/`pip\Cache`/`uv\cache`/`npm-cache`/`D3DSCache`/`NVIDIA\DXCache`/`LocalLow\NVIDIA\PerDriverVersion\DXCache`/Chrome `OptGuideOnDeviceModel`）、浏览器 profile 缓存（Chrome/Edge/Chromium `<User Data>\<profile>\{Cache,Code Cache,GPUCache}`），以及卷根 `Windows\Temp`、`Windows\Prefetch`、`Windows\SoftwareDistribution\Download`；跳过 `Public`/`Default` 等系统 profile、不枚举只读 AI 模型目录；`maxProfiles=50`/`maxRoots=200` 截断保护。
- **CLI/MCP 入口**：`scan <根> --quick`、`disk_scan quick:true`（恰好一个扫描根）把该根替换为枚举出的垃圾根，用现有 walk 产出正常 schema 报告并标 `quick:true`、`quickScope {inputRoot, drive, profiles, rootsFound, truncated, note}`、`summary.roots`=垃圾根；quick 模式不做 MFT 概览预扫；`clean` 仍走同一套白名单/guard/token/回收站（不做 MFT 驱动清理——MFT 粗分类/无目录语境/约 98%+ 覆盖，不能作为清理白名单来源；理由写入 BENCHMARKS §2.4）。
- 参数边界：多根/无垃圾根/非目录根明确报错；CLI `--quick` 为布尔开关（不吞根）；help 与 en 译文同步（5 条）。

#### Tests / Docs
- 新套件 `test/quick-scan.js`（注册进 `test/_suites.js`，套件数 49→50）：enumerate 正反例（只读模型目录、Public、Temp-old、普通目录不入选）、`maxRoots`/`maxProfiles` 截断、engine `--quick` 端到端（quick/quickScope/summary.roots/MFT 预扫跳过/junk-temp 候选）、`clean.validate` 安全边界不放宽、多根与空根报错、CLI 解析；`test/mcp-protocol.js` A9h（`disk_scan quick:true` 返回 quick/quickScope/summary.roots 且可直接 `disk_clean` dry-run，多根拒绝）。
- `docs/BRANCH-MATRIX.md` 新增 1 行；`docs/CAPABILITY-MATRIX.md` 扫描行；`docs/SAFETY.md` 补「定向快速扫描不绕过闸门」；`docs/BENCHMARKS.md` §2.4 记不用 MFT 驱动的理由；README 中英 scan 行与套件数同步。
- `npm run check` PASS 134 files；`node test/all.js` 53/53（50 套件 + 3 项）；`npm run coverage:check` PASS 83.41%（函数 85.08%）。

> 注入验证：`quick-roots` 把 `.ollama\models` 加入枚举 → `test/quick-scan.js` 变红；engine 去掉 `out.quick=true` → 变红；去掉 `--quick` 多根拒绝 → 变红（均已还原，`cmp` 一致）。

### 2026-12-28 v0.21.0 MFT 边界加固 + 性能（`aff7463`，M2 前半；`--quick` 拆分到 v0.22.0）

#### Fixed
- **MFT 边界保护**（`lib/mftscan.js`）：
  - `applyFixup`：USA 扇区数超过缓冲区 / USA 数组越界现在返回 `false`（旧实现返回 `true`，调用方会按「无 fixup」继续解析损坏数据）；`parseRecord`/`parseRunsInfo`/`readAttributeListEntries` 增加属性头与 `len` 越界保护（非驻留 DATA / resident FILE_NAME / 非驻留 ATTRIBUTE_LIST 头越界不再抛 `RangeError`，安全返回 null/空）。
  - `ATTRIBUTE_LIST`：条目 >256 时标 `entries.truncated`（旧实现静默丢弃第 257+ 项），`mergeAttributeListData` 将其透传为 `truncated` 保守告警；DATA 扩展项 >64 同样标截断。
  - `zeroReads` 进 `warnings` 与 `mftReadIssues`（`readStats.zeroReads` 随 run 累计；告警文本「短读/零读/读错误」）。
  - `clusterSize < 1024` 显式拒绝（`$MFT` 记录 1KB，512 字节簇会跨簇截断，不再静默返回空结果）。

#### Changed（性能）
- **`deriveResult` 派生加速**（`lib/mftscan.js`）：`pathOf` 解析一次即把沿途祖先写入 `nameCache`、失败沿链标 null；目录字节改为「按深度逆序聚合」（文件只累加到直接父目录，再自深向浅合并，O(records) 而非 O(files×depth)；保留 `$` 系统目录等慢路径与环/断链语义）。40,041 记录 / 20 层深合成树：43.2 ms → 26.3 ms；30 棵随机合成树新旧输出逐字段相等（0 diff）。
- **`staleFiles` 收集即过滤**（`lib/engine-core.js`）：命中 `STALE_LARGE_MIN` 才入数组（旧实现收全部超龄文件、最后才筛大小，老旧小文件多时数组无界增长；行为等价）。
- **程序证据落盘 TTL 缓存**（`lib/programs.js`、`lib/engine-core.js`）：`~/.disk-clean/cache/programs-signals.json`（statefile 原子写，默认 24h，版本/时间戳校验，损坏/过期/未来时间自动降级重采）；`scan --refresh`（及 `suggestUnusedPrograms({refresh:true})`）强制重采；`DSK_PROGRAMS_CACHE=0` 可整体关闭。避免每次新进程 scan 都同步 spawn 两次 PowerShell（本机实测注册表 ~758 ms + UserAssist ~257 ms）；help 文案与 en 译文同步。

#### Tests / Docs
- `test/mft-cache.js` §12（`12a` USA 越界 false、`12b` 属性头越界不抛错、`12c` ATTRIBUTE_LIST >256 截断 + merge 告警、`12d` zeroReads 进 warnings/mftReadIssues、`12e` 512 字节簇拒绝、`12f` 逆序聚合含父目录 recNo 更大的情况）；`test/programs-usage.js` §6（落盘缓存序列化/Maps 还原/TTL/未来时间/损坏/版本不符；`collectSignals` 命中/refresh/过期；注入 collectors 断言零 PowerShell 调用）；`docs/BENCHMARKS.md` §2.4；`docs/BRANCH-MATRIX.md` 新增 4 行。
- `npm run check` PASS 132 files；`node test/all.js` 52/52；`npm run coverage:check` PASS 83.25%（函数 84.91%）。

> 注入验证：`applyFixup` 越界改回 `true` → `test/mft-cache.js`（12a）变红；去掉 `zeroReads` 告警条件 → 12d 变红；禁用 `clusterSize < 1024` 拒绝 → 12e 变红；`readDiskSignals` 恒返回 null → `test/programs-usage.js` 缓存命中断言变红（均已还原，`cmp` 一致）。**范围说明**：原计划 v0.21 含 `--quick` 定向快速扫描；因工程量较大按计划授权拆分，`--quick` 移到 v0.22.0，测试与治理加固/定版准备顺延为 v0.23.0/v0.24.0。

### 2026-12-28 v0.20.0 规则包扩展 + 只读清单（`e89c78c`）

#### Added
- **开发工具缓存规则**（`lib/rules.js`）：`Playwright 浏览器缓存`（`%LOCALAPPDATA%\ms-playwright`）、`pip 缓存`（`%LOCALAPPDATA%\pip\Cache`）、`PyTorch 缓存`（`~/.cache/torch/hub`）进入 `JUNK_RULES` + `JUNK_TEMP_LABELS`（可一键清理，仍走白名单/guard）；新增 `inUserHomeSub` 位置锚（`users,<用户名>,<连续子链>`）。
- **只读手动处理清单**（`lib/rules.js` `READONLY_RULES` + `lib/engine-core.js` + `lib/report.js` + GUI）：
  - 规则（依据官方默认路径核定）：Ollama 模型（`~/.ollama/models`）、HuggingFace 模型缓存（`~/.cache/huggingface/hub`）、LM Studio 模型（`~/.lmstudio/models`）、WSL/Docker 虚拟磁盘（`AppData\Local\Packages\*\LocalState\ext4.vhdx`、`AppData\Local\Docker\wsl\{data,disk,distro}\*.vhdx`）、ProgramData 更新包（NVIDIA App `UpdateFramework\ota-artifacts`、G HUB `depots`、`Package Cache`）。
  - 报告新增建议类型 `manual-cleanup`（`risk:'low'`、`estBytes` 为合计、items 按类别含 label/kind/hint/bytes/paths/pathCount）：AI 模型按根目录聚合字节，vhdx 记文件本身；与 `JUNK_RULES`/`JUNK_TEMP_LABELS` 严格互斥，**永不进入任何 clean 类型**；`clean.validate` 拒绝该类型、`pathsFromReport` 不提取其路径；`execSummary` 动作为 `review`。
  - 可见性：CLI 建议摘要（`[manual-cleanup] … → 人工确认`）、Markdown 报告表格（项目/大小/路径示例/建议，中英表头）、GUI 概览只读卡片 `#manualCleanupCard`（无清理按钮；i18n `sugg.manual-cleanup`/`rep.manual*` zh/en 成对）。

#### Docs
- `docs/SAFETY.md` 安全不变量 9（只读清单与清理类型隔离）；`docs/BRANCH-MATRIX.md` 新增 2 行；`docs/CAPABILITY-MATRIX.md` 新增「只读手动处理清单」行；README 中英特性对照表补一行。

#### Tests
- `test/app-cache-rules.js`：开发缓存正反例/`junkRootFor` 根目录、只读清单正反例（`readonlyFor` 标签/根前缀/fileLevel、`inUserHomeSub`）、合成树扫描断言新缓存字节与 `pathItems`、`manual-cleanup` 聚合字节/路径与 Markdown 渲染、`clean` 拒绝类型、`pathsFromReport` 不提取、`execSummary` review；`test/gui-e2e.js`：`#manualCleanupCard` 存在且无按钮。
- `npm run check` PASS 132 files；`node test/all.js` 52/52；`npm run coverage:check` PASS 83.14%（函数 84.80%）。

> 注入验证：删除 `PyTorch 缓存` 规则 → `test/app-cache-rules.js` 变红；只读路径混入 `junkPaths` → `test/app-cache-rules.js`（4b）变红；隐藏 GUI 只读卡片 → `test/gui-e2e.js` 变红（均已还原，`cmp` 一致）。

### 2026-12-28 v0.19.0 清理计划 + 500 项续跑 + token 时序（`0577025`）

#### Added
- **共享清理计划**（`lib/clean.js`）：`validate` 升级为 `buildPlan`（保留旧名别名）——产出不可变计划 `{ paths, cutoffMs, olderThan, estBytes, estPartial, truncated, nextCursor, remaining, totalCount, cursor, entries }`；年龄阈值只在计划生成时算一次（`now` 可注入、`cutoffMs` 可显式传入），`execute` 复用 `opts.plan` / 同一 `cutoffMs`，确认与执行不再各自 `Date.now()` 重算展开；候选按规范化路径排序；每批仍上限 `MAX_CLEAN_PATHS=500`，新增 `pagePlan(plan, {cursor, limit})` 复用计划快照切片（CLI 逐批不重扫磁盘）；游标 `encodeCursor`/`decodeCursor`（`k1:` + base64url 规范化路径键；按路径而非偏移量，前批被移走后不漂移）。非法 cursor 与「cursor 之后为空」明确报错。
- **CLI `--continue`**（`bin/disk-clean.js`、`lib/cli-args.js`）：`clean <type> [--older-than <dur>] --continue` 复用一份计划逐批执行（`MAX_CLEAN_BATCHES=1000` 保护，逐批显示已处理/剩余；仍须 `--yes` 才执行；`recycle-bin` 拒绝 `--continue`）；help 与 en 译文补齐（`lib/i18n.js` 新增 13 条）。
- **MCP `disk_clean cursor`**（`lib/mcp/tools.js`）：新增 `cursor` 参数并进 token payload 绑定；dry-run/执行返回 `nextCursor`/`remaining`/`truncated`/`totalCount`/`estPartial`；token 记录绑定 `cutoffMs` 与 `nextCursor`，本批完成后用 `cursor: nextCursor` 重新 dry-run 继续。
- **GUI 分批续跑**（`gui/web/home-report.js`、`lib/serve.js`、`gui/web/core.js`）：`/api/clean` 接收 `cursor` 并返回 `truncated/nextCursor/remaining/totalCount/estPartial`；确认弹窗显示「共 N 项：本批 X，剩余 Y」；执行后若还有剩余弹出「继续清理」（以 nextCursor 重新预览下一批）；zh/en 成对新增 `rep.truncatedNote`/`rep.continue*`。

#### Fixed
- **MCP token 时序与 cutoff 漂移（P2-2）**：`lib/mcp/token.js` 新增 `peek`（校验存在/过期/tool+action/报告指纹但不消费）；confirm 先用 token 记录的 `cutoffMs` 复算展开（`planOptsForClean`），会话账本校验先于 `token.consume`——账本拒绝不再白耗一次性 token；`cursor` 进 payload 绑定（篡改编码即判不匹配）。
- **worker 复用父进程计划**（`lib/worker-tasks.js`）：`clean` worker 接收并使用 `cutoffMs` / `cursor`（不在子进程重算年龄阈值），输入为父进程计划的本批路径（≤500）。

#### Tests
- `test/age-clean.js`（5b）：注入 `now` 的 cutoff 边界（恰好等于 mtime 不算旧）、`cutoffMs` 覆盖 `now`、7 文件 3+3+1 游标续跑与并集、`pagePlan` 一致、注入 `runPS` 逐批执行释放 2800 字节；CLI `--continue` dry-run 与 `recycle-bin` 拒绝。
- `test/mcp-protocol.js`（A9f/A9g）：cursor 过滤 + token 绑定 cutoffMs/cursor + 非规范 cursor 编码判不匹配 + 游标之后为空报错；账本拒绝后 token 仍可用（重试不再报 token 错误）+ `peek` 不消费 + `planOptsForClean` 带 cutoffMs。
- `test/task-runner.js`：worker 使用传入 `cutoffMs`（不重算）；`test/serve-integration.js`（7i-b）：505 候选 dry-run 返回 500 + remaining 5 + nextCursor，cursor 续跑取剩余 5 项且不重叠，非法 cursor 400；`test/gui-e2e.js`（4c）：truncated 预览/确认弹窗剩余提示/执行后「继续清理」/带 cursor 重新预览与执行；`test/cli-and-config.js`：`--continue` 布尔解析。
- `docs/BRANCH-MATRIX.md` 新增 5 行（计划/游标、token 时序、worker、CLI、GUI）；`docs/CAPABILITY-MATRIX.md` 清理行与 MCP 两阶段确认说明更新；README 中英 `clean` 行补续跑说明。
- `npm run check` PASS 132 files；`node test/all.js` 52/52；`npm run coverage:check` PASS 83.06%（函数 84.68%）。

> 注入验证：`finalizePlan` 忽略 cursor → `test/age-clean.js` 变红；`planOptsForClean` 丢 `cutoffMs` → `test/mcp-protocol.js`（A9g）变红；账本拒绝时提前删 token（模拟 consume 前置）→ A9g 变红；token payload 去掉 `cursor` → A9f 变红（均已还原，`cmp` 一致）。

### 2026-12-27 v0.18.0 呈现与文案收口（`c635447`）

#### Added
- **GUI 概览露出新信号**（`gui/web/home-scan.js`）：新增只读「久未使用的程序」卡片（`#unusedProgramsCard`：程序/版本/安装日期/大小/上次运行/依据四值，最多 20 条 + note，无清理按钮）与「文件年龄分布」5 桶图（`#ageBucketCard`，`ageBuckets`，保留旧年份图）；`suggestionBadge` 支持 `unused-programs`；zh/en 新增 `rep.unused*`/`rep.ev*`/`rep.bucket*`/`home.ageBuckets`/`rep.age24h`/`rep.age1d` 等键。
- **年龄筛选扩展到三类**（`gui/web/home-report.js`）：`junk-temp`/`stale-large`/`old-files` 卡片都有年龄下拉（全部 / 24h / 1d / 7d / 30d / 1y），与 `--older-than` 后端能力对齐（案例使用的 24h 可在 GUI 选择）。
- **确认弹窗列路径**：`bulkLowRiskClean` 预览保存并逐项列出实际 paths，执行回传同一份 paths（不再传 `[]` 让服务端重提）；硬链接确认（`view-dedup.js` 全量 + `home-report.js` 单组）列出待合并文件路径（前 10 条 + 更多）；抽出 `pathListHtml` 复用。
- **MFT / 配额告警可见**（`gui/web/view-mft.js`、`view-quota.js`）：渲染 serve 返回的 `warnings`（`role="status"` notice，i18n `mft.warnings`/`quota.warnings`）。
- **CLI 建议摘要修正**（`bin/disk-clean.js`）：`duplicates` 建议的计数/大小改从 `groups[].removable` 与 `estBytes` 统计（旧实现读 `items` → 恒显示「0 项」且无大小）。

#### Changed
- **程序使用证据 Markdown 四值渲染**（`lib/engine-core.js`）：`prefetch` / `userassist` / `no-evidence` / `prefetch-unavailable` 分别输出不同标签（旧实现把 userassist 显示为「无记录」且与上次运行日期自相矛盾）。
- **移除 `uninstall-orphans` 空占位**（`lib/engine-core.js`）：不再每份报告无条件多一条无检测逻辑的空建议（`lib/report.js` 的 `ACTION_BY_TYPE` 映射保留以兼容旧报告摘要）；`stale-large`/`old-files` 超过 50 项时标 `itemsTruncated` 并在 note 写明截断。
- **MCP**：`disk_explain_usage` 的 `stale` 包含 `old-files`；`disk_report` 增加 `ageBuckets` section 与默认返回字段；`disk_audit` note 改「实测释放量（旧版本记录或为估算）」。
- **示例刷新**：用隔离合成树（不在 Temp 下、禁用程序证据采集、不读真实盘）重新生成 `docs/demo-report.md` 与 `docs/demo-scan.txt`（UTF-8，含年龄分桶、四类建议与新缓存规则）。

#### Tests
- `test/gui-e2e.js`：`#unusedProgramsCard`/无清理按钮/`#ageBucketCard` 断言、一键全清弹窗含路径且执行回传同一 paths、硬链接弹窗含文件路径；`test/programs-usage.js`：userassist 四值 Markdown 断言；`test/mcp-protocol.js`：`disk_explain_usage` stale 含 `old-files`。`npm run check` PASS 132 files；`node test/all.js` 52/52；`npm run coverage:check` PASS 82.94%（函数 84.46%）。

> 注入验证：改 `#unusedProgramsCard` id → gui-e2e 变红；一键全清执行改回 `paths: []` → gui-e2e 变红；userassist 标签改回错误值 → programs-usage 变红（均已还原，`cmp` 一致）。

### 2026-12-27 v0.17.0 门禁与文档治理（`443c2a8`）

#### Fixed
- **CI 必需步骤防绕过（`test/ci-workflow.js`，P2-9）**：新增 `splitStepBlocks`/`blockBypass` —— 把 build.yml 的 steps 切成块，对 12 个必需步骤逐块断言无 `continue-on-error: true`、无 `if: false`；必需步骤块仅允许两条 attest 步骤既有的 tag/dispatch `if:` 白名单；并加合成 YAML 自检防止门禁恒真。
- **覆盖率关键模块补登记（`scripts/coverage.js`，P2-11）**：`KEY_FILES` 新增 `lib/age.js` 85、`lib/programs.js` 85、`lib/mcp/ledger.js` 85、`lib/mcp/job-store.js` 85（实测 97–99%）；`docs/COVERAGE-BASELINE.md` 阈值表与校准记录同步（补 v0.12–v0.15 与 v0.16–v0.17 两行）。
- **AGENTS 文档地图门禁（`test/docs-consistency.js`，J2）**：解析 `docs/README.md` 的「快照」「历史 / 归档」表，断言其中全部 .md（除示例 `demo-report.md`）出现在 `AGENTS.md` 文档地图；`AGENTS.md` 补登 `CASE-STUDY-2026-12-27.md`、`COMPREHENSIVE-REVIEW-2026-12-27.md`，最后校验日期更新。
- **文档/注释漂移修正**：`CHANGELOG.md` v0.12 条目更正 `rules.DEFAULTS` 实际字段名为 `OLD_MS` / `OLD_MIN`（`config.DEFAULT_CONFIG.thresholds` 才是 `oldMinDays` / `oldMinBytes`）；`ROADMAP.md` 两处「零依赖」表述改为「无第三方运行时依赖/外部依赖」（v0.9.0 起有 jpeg-js/pngjs 两个纯 JS 依赖）；README 中英「最新复盘」链接指向 `docs/COMPREHENSIVE-REVIEW-2026-12-27.md`；`docs/ROADMAP-REVIEW-2026-12-26.md` 的 `docs/ROADMAP.md` 引用改为 `../ROADMAP.md`；`lib/rules.js` 头注释移除已不存在的 `scripts/sync-rules.ps1`；`lib/quota.js` 移除未消费的 `allDirs` 参数；`lib/clean.js` 移除未使用的 `BS`。

> 注入验证：给 `Test suite + coverage gate` 步骤块加 `continue-on-error: true` → `test/ci-workflow.js` 变红；把 `AGENTS.md` 的 `CASE-STUDY-2026-12-27.md` 改名 → `test/docs-consistency.js` 变红（均已还原，`cmp` 一致）。`npm run check` PASS 132 files；`node test/all.js` 52/52；`npm run coverage:check` PASS 82.98%（函数 84.62%）。

### 2026-12-27 v0.16.0 安全与正确性收口（5 条 P1 修复，`cfbd490`）

#### Fixed
- **MFT 盘符形态统一（P1-1）**：`lib/mftscan.js` 的 `scan()` 入口把 `drive` 收敛为 `driveKey`（`C:`）→ `openVolume`/`usn`/`deriveResult`/`tryIncremental`/`makeMeta` 全链路一致；`topDirs`/`dirsFull` 拼接改用 `topFilePath`（不再出现 `C:\\Users` 双反斜杠）。修复引擎 `scan C:` 经 `drives.normalizeRoot` 传入 `C:\`、与 `meta.drive='C:'` 交叉校验不等导致无变更也回退全量的问题。行为变化：`overview.drive` 由 `C:\` 收敛为 `C:`；旧快照因盘符不一致首次回退全量并重建（安全）。
- **GUI 可执行摘要链路（P1-2）**：`/api/scan/status` 与 `/api/reports?file=` 响应增加与 `lib/report.js` 同源的 `execSummary`（`/api/report` 原有）；`gui/web/boot.js`、`gui/web/home-scan.js`（reloadReport/历史加载）透传 `execSummary`；摘要表新增「风险」列（i18n `rep.execColRisk` zh/en 成对）。此前三条 GUI 路径均不显示 `#execSummaryCard`，V10 的承诺实际未接线。
- **无报告清空回收站（P1-3）**：`lib/worker-tasks.js` 的 `clean` 任务仅对非 `recycle-bin` 类型要求报告 → MCP/GUI 无报告清空回收站不再在 worker 层失败（与 `clean.validate`/MCP handler/serve 契约一致）。
- **垃圾规则位置锚 + Edge 缓存（P1-4）**：`lib/rules.js` 13 条 `JUNK_RULES` 改为位置锚定（`users,<用户名>,appdata,(local|roaming|locallow)` 连续链；`windows` 卷根下的 Temp/Prefetch/SoftwareDistribution；`$recycle.bin`/`windows.old` 在 `segs[0]`）；浏览器缓存规则支持标准 `Microsoft\Edge\...\Cache`（`microsoft`+`edge`）。行为变化：`D:\projects\d3dscache`、`D:\backup\appdata\npm-cache` 等非标准位置不再命中（垃圾识别更窄、宁缺勿误）。
- **清理度量同源（P1-6）**：`lib/clean.js` 新增 `measurePathBytes`（递归统计目录、跳过 symlink、上限 50 万项，不完整时返回/审计 `freedBytesPartial:true`），`execute` 的 `sizeBefore` 对目录递归统计 → 目录型 junk-temp 的 `freedBytes` 不再恒为 0；`lib/engine-core.js` 的 `junkPaths` 改为按根累计字节，`junk-temp` 建议新增 `pathItems:[{path,bytes}]`，`clean.validate` 的 `estBytes` 按传入 paths 对应的 `pathItems` 求和（旧报告无 `pathItems` 时回退 `items` 之和）。

#### Tests
- `test/mft-cache.js` §5b（`scan('D:\\')` 缓存命中、`drive` 收敛、`topDirs`/`dirsFull`/`topFiles` 无双反斜杠）；`test/gui-e2e.js` 三路径 `#execSummaryCard` 与风险列；`test/serve-integration.js` 三接口 `execSummary` + 无报告 recycle-bin dry-run；`test/task-runner.js` worker 无报告 recycle-bin；`test/mcp-protocol.js` A0 无报告 recycle-bin；`test/app-cache-rules.js` 位置锚反例/系统正例/Edge 正例 + `pathItems`；`test/clean-safety.js` 13c（`measurePathBytes`、estBytes 同源、旧报告回退、注入 runPS 的目录 freedBytes）。
- `docs/BRANCH-MATRIX.md` 新增/更新 5 行；`npm run check` PASS 132 files；`node test/all.js` 52/52；`npm run coverage:check` PASS 82.94%（函数 84.53%）。

> 注入验证：去掉 `mftscan` 入口 `drive = driveKey` → §5b 变红；`boot.js` 不传 `execSummary` → gui-e2e 启动断言变红；worker 恢复无条件 `if (!rep)` → task-runner 变红；D3DSCache 规则改回全局段匹配 → 项目目录反例变红；`sizeBefore` 退回仅文件 → freedBytes 断言变红；禁用 pathItems 分支 → estBytes 断言变红（均已还原，`cmp` 一致）。

### 2026-12-27 v0.15.0 MFT 正确性（USA fixup 根因）+ 扫描性能（`3ccbf49`）

#### Fixed
- **NTFS USA fixup 未应用（C 盘 351 GB vs 485 GB 与 743 万条 `header-record-number-mismatch` 的根因）**：每条 MFT 记录每个 512 字节扇区最后 2 字节在磁盘上被 USN 覆盖，真实字节存在 USA 数组。`$MFT` record 0 的 DATA runlist 长度字段正好位于字节 510–511：被 USN `0x1f62` 覆盖成 8034（真实 4352）→ run 映射整体偏移 3682 簇。新增 `applyFixup()` 并在 `parseRecord`/`parseRunsInfo` 中还原；`startVCN`/`lastVCN` 按 64 位读取、`runOff` 按 u16 读取；runs 带 `vcn`。
- **ATTRIBUTE_LIST 扩展 DATA extent 合并**：解析 0x20 属性条目（resident / non-resident），对 DATA 的扩展 extent 读取扩展记录并合并 runlist（各自 startVCN）；只有基础 extent 时不再误报截断；无法解析/记录缺失/startVCN 不一致 → 保守 `runlistTruncated` 告警。
- **全量读取记录号与槽位校验**：`parsed.recNo !== 槽位` 的记录跳过并计数（`recordMismatch`）；短读只推进已消费记录数并重试剩余（`shortReads`）；读错误计数 `readErrors`；非零时 `attachReadWarnings` 写入 `warnings` 与 `mftReadIssues`。
- **缓存格式版本 1 → 2**：旧快照由未 fixup 的 runlist 解析生成，版本不匹配即视为无缓存、强制全量重读。

#### Changed
- **walk 去掉每目录 `fsp.realpath`**：junction/symlink 已在 `dirent.isSymbolicLink()` 处跳过（不会成环），visited 改用归一化字符串路径键；`C:\Windows\WinSxS` 实测 4838/4793 ms → 4328/4353 ms（约 −10%）；多根/重复入队仍去重。
- **测试**：`test/mft-cache.js` 新增 §11（fixup 单元、fixup 修复 runlist、短读续读、记录号不符、ATTRIBUTE_LIST 扩展 extent 合并与不匹配截断）；`docs/BENCHMARKS.md` §2.3、BRANCH-MATRIX、案例文档同步。

> 注入验证：跳过 `applyFixup` → §11 fixup 断言变红；去掉槽位校验 → §11d 变红；短读退回直接 break → §11c 变红；不合并 ATTRIBUTE_LIST 扩展 → §9 截断告警断言变红（均已还原，`cmp` 一致）。`npm run check` PASS；`node test/all.js` 52/52（49 套件 + 3 项）；`npm run coverage:check` PASS 82.83%（函数 84.41%）。**只读实测**（C:）：`mftscan C: --refresh` 25.3s、2,467,218 文件 / 1,004,472 目录 / 292 GB、无 warnings、`runlistTruncated=false`；`mftscan C:` 增量重放 3,559 条变更 15.5s（不再 743 万 mismatch 回退），再跑 15.9s。口径说明：MFT 总量仍低于卷「已用」统计（目录索引/元数据等不在文件记录内，属既有 口径 差异，非本轮修复范围）。

### 2026-12-27 v0.14.0 程序使用证据（只读，`09f02ad`）

#### Added
- **`lib/programs.js`**：程序使用证据的只读分析。证据源：① 注册表卸载项（HKLM 64/32 + HKCU：DisplayName / DisplayVersion / Publisher / InstallDate / InstallLocation / EstimatedSize，PowerShell UTF-8 JSON，失败降级为空）；② **Prefetch**（`%SystemRoot%\Prefetch\*.pf` 文件名 → exe；mtime=最后运行、birthtime=首次运行；目录为空/不可读 → `unavailable`）；③ **UserAssist 回退**（`HKCU\...\Explorer\UserAssist\{GUID}\Count`：值名 ROT13 解码、72 字节值偏移 60 的 FILETIME=最后运行、偏移 4=运行计数）——本机实测 Prefetch 目录为空（Win11 常见），UserAssist 有 60 个 exe 记录。匹配两档：InstallLocation 顶层 `.exe` 名一致（high）/ 显示名去符号包含 exe 基名且非通用名（low）；都匹配不上记 `no-evidence`（**无数据 ≠ 未使用**）。60 秒进程内缓存，避免 GUI 反复扫描重复 spawn PowerShell。
- **`lib/engine-core.js`**：`--suggest` 模式追加只读建议 `unused-programs`（`risk:'low'`、`estBytes:null`、items ≤50 按大小降序：name/version/publisher/installDate/sizeBytes/lastRun/lastRunDays/evidence/confidence；note 写明只读不卸载、依据与「无数据 ≠ 未使用」）；外层 try/catch，采集失败不影响扫描；Markdown 报告渲染程序表（中英）。
- **`lib/report.js`**：`ACTION_BY_TYPE['unused-programs'] = 'review'`（只列不删，不进入任何清理类型）。
- **测试**：新套件 `test/programs-usage.js`（parsePrefetchName / parseInstallDate / parseRegistryJson / rot13 / parseUserAssistValue / exeFromUserAssistName 边界；collectPrefetch 夹具；analyze 的 Prefetch 高/低置信度、UserAssist 回退、无证据语义；suggest 的候选排序/cap 50/无候选 null；引擎 wiring stub：报告含建议、Markdown 表、抛错不影响扫描）；注册 `_suites.js`，README 中英套件数 48→49、SAFETY 计数 52/52、BRANCH-MATRIX 与案例文档同步。

> 注入验证：破坏 `parsePrefetchName` → `test/programs-usage.js` 变红；去掉 no-evidence 候选 → 变红；禁用 UserAssist 回退 → 变红；去掉引擎 push → 变红（均已还原，`cmp` 一致）。`npm run check` PASS；`node test/all.js` 52/52（49 套件 + 3 项）；`npm run coverage:check` PASS 82.65%（函数 84.27%）。只读实测：本机 `suggestUnusedPrograms()` 返回 50 条候选（约 1.4s，含 UserAssist 命中如 Ollama lastRun 2026-06-25 与大量 no-evidence）。

### 2026-12-27 v0.13.0 应用缓存规则包（`221823a`）

#### Added
- **`lib/rules.js` 新增 5 条应用缓存 `JUNK_RULES`（精确段匹配，宁缺勿误）**：`Chrome 本地模型`（chrome + optguideondevicemodel）、`DirectX 着色器缓存`（d3dscache）、`NVIDIA 着色器缓存`（nvidia + dxcache，含 PerDriverVersion\DXCache）、`uv 缓存`（appdata + uv + cache）、`npm 缓存`（appdata + npm-cache）。`JUNK_TEMP_LABELS` 升为规则单源（从 engine-core 迁到 rules.js），新增 label 自动进入 junk-temp 建议。
- **有意不纳入**：ProgramData 下的 LGHUB cache 与 NVIDIA 更新包——`lib/guard.js` 把 `\programdata\` 列为受保护段，加入规则只会产生永远被 guard 过滤的不可达候选；按 AGENTS 权限边界不改 guard，留作人工清理（案例文档已记录）。
- **`lib/clean.js` 修复**：`--older-than` 展开出的候选若位于「白名单根目录之下」也放行（D3DSCache / OptGuideOnDeviceModel / npm-cache 等根目录名不含 temp 段；旧判定只看精确白名单或 temp 段，会误拒这些缓存的年龄展开）。
- **测试**：新套件 `test/app-cache-rules.js`（每条正例、9 条反例、junkRootFor 根目录、JUNK_TEMP_LABELS 一致性、合成树扫描、非 temp 段缓存根的 `--older-than`）；注册 `_suites.js`，README 中英套件数 47→48、SAFETY 计数 51/51、BRANCH-MATRIX 与案例文档同步。

> 注入验证：删 uv 规则 → `test/app-cache-rules.js` 变红；放宽 npm 规则 → 变红；去掉 uv 的 appdata 条件 → 反例变红；撤回 clean 的 underWhitelisted 放行 → 变红（均已还原，`cmp` 一致）。`npm run check` PASS；`node test/all.js` 51/51（48 套件 + 3 项）；`npm run coverage:check` PASS 82.14%（函数 83.83%）。

### 2026-12-27 v0.12.0 按年龄清理（`70fd88c`，案例 `95fe224`）

#### Added
- **`lib/age.js`**：`parseDuration`（`24h / 7d / 2w / 1y`，正整数 + 单位、上限 50 年、非法返回 null）；`isOldEnough`（mtime 与 birthtime 有效时必须**都**早于 cutoff，任一较新不算旧；atime 不参与——Windows 默认关闭/延迟更新）；`bucketKey`（`<30d / 30-90d / 90-365d / 365-730d / >730d` 5 个分桶）。
- **扫描与报告**：新建议类型 `old-files`（用户区、非云同步、mtime 超过 `thresholds.oldMinDays` 默认 365 天且 ≥ `thresholds.oldMinBytes` 默认 50MB，按大小 Top 50，items 带 `ageDays`；`ACTION_BY_TYPE → clean`）；报告新增 `ageBuckets`（按 mtime 分桶字节+文件数，JSON + Markdown「文件年龄分布」）；`stale-large` / `created-old` 的 note 改为读取实际阈值（不再写死 730 天 / 500MB）；`config.DEFAULT_CONFIG.thresholds` 增加 `oldMinDays` / `oldMinBytes`，`rules.DEFAULTS` 增加 `OLD_MS` / `OLD_MIN`（引擎读取 config 字段并映射到这两个默认值）。
- **junk-temp 候选改「垃圾根目录」**：`rules.junkRootFor(segs)` 取最浅命中前缀（如 `AppData\Local\Temp`、`...\Default\Cache`、`Windows\Prefetch`），engine 记录根目录而不是采样命中的深层子目录（EXT_JUNK 的 .tmp/.dmp 仍记文件）。**行为变化**：`clean junk-temp` 现在清理根目录整体（可恢复），不再只覆盖采样目录。
- **`clean --older-than <dur>`**：`junk-temp` 按子树年龄展开（目录整棵子树都旧才整目录收，否则只看直接子项；跳过 junction/symlink；上限 500；`estBytes` 实测）；`stale-large` / `old-files` 按文件实测时间过滤；其它类型明确报「不支持 --older-than」；非法 duration 报错；审计记录 `olderThan`。
- **MCP**：`disk_clean` 新增 `olderThan` 参数（`CLEAN_TYPES` 加 `old-files`）；`confirmToken` payload 增加 `olderThanMs`（篡改即失效）；dry-run 展开出的候选路径登记进会话账本（`ledger.registerPaths`）。
- **CLI / GUI / serve**：CLI `clean <type> --older-than <dur>`（help 与 en 文案同步）；GUI 清理中心新增「老旧文件」卡片与 junk-temp 年龄下拉（全部 / 7 天 / 30 天 / 1 年前）；`/api/clean` 接受可选 `olderThan`。
- **文档**：`docs/CASE-STUDY-2026-12-27.md`（2026-12-27 真实 C 盘清理复盘：97.1%→82.1%、约 +75 GB、4 个产品缺口 → v0.12.0–v0.15.0）；README 中英 `clean` 命令表、SAFETY 计数、BRANCH-MATRIX 分支行同步。

> 注入验证：去掉 `isOldEnough` 的 birthtime 判断 → `test/age-clean.js` 变红；关闭 old-files 采集 → 变红；把 junk 根目录改回采样目录 → 变红；关闭 junk-temp 年龄展开 → 变红；忽略 stale-large/old-files 年龄过滤 → 变红；token payload 丢掉 `olderThanMs` → `test/mcp-protocol.js` 变红；去掉 `ledger.registerPaths` → A9e 变红（均已还原，`cmp` 一致）。`npm run check` PASS；`node test/all.js` 50/50（47 套件 + 3 项）；`npm run coverage:check` PASS 82.11%（函数 83.53%）。

### 2026-12-26 CI 干净 checkout 引用门禁修复（`59bdb9a`）

#### Fixed
- **`test/repo-refs.js` 的 `BUILD_OUTPUT` 豁免目录本身**：旧正则要求 `dist/`、`gui/dist/` 等后面必须有 `/`，于是 `.github/workflows/build.yml` 引用目录 `gui/dist` 时，本地因目录存在而通过、GitHub 干净 checkout 失败（`repo-refs: 1 dangling reference(s) in configuration files`）。改为 `(?:\/|$)` 同时匹配目录本身与子路径；新增自检断言（构建目录/子路径必须豁免，`gui/dist-old`、`gui/web/app.js`、`distribution` 等不得误豁免）。
- 工作区残留清理（用户授权）：删除历史版本安装器（`gui/dist` 中 0.3.0–0.10.0 的 exe/sha256）、`.dsk-e2e-ZWRvu3`、`wharf.project.json.bak-*`、`logs/sop-audit.jsonl`、旧 `dist/` 构建产物；`doctor` 的“本地构建残留”归零。

> 注入验证：还原旧的正则（仅匹配带 `/` 的路径）→ `test/repo-refs.js` 自检 4 项变红（已还原，`cmp` 一致）。`npm run check` PASS；`node test/all.js` 49/49。

### 2026-12-26 CI 失败诊断输出（`08135ea`）

#### Fixed
- **`scripts/coverage.js` 失败时打印测试失败块**：此前把 `test/all.js` 输出收进 `spawnSync` 后只报「测试未全部通过」，CI 日志看不到哪个套件失败。新增 `failureTail(out, maxLines)`：抽取 `FAIL` 块（含 T1 探针/真实状态目录失败块）与 `SUMMARY`/`evaluated` 行，限制 120 行并标注截断；无失败块时回退最后 N 行。`test/safety-gates.js` G5b 覆盖抽取、过滤无关 PASS、截断与回退。

> 注入验证：让 `failureTail` 恒返回空串 → `safety-gates` 变红（已还原，`cmp` 一致）。`npm run check` PASS；`npm run coverage:check` PASS 81.80% / 函数 83.30%（883/1060）。

### 2026-12-26 R8 分发与信任准备（`f73f26d`）

#### Added
- **`scripts/sync-winget.js --dry-run`**：对三份 WinGet 清单执行完整的字段改写与同一套一致性/URL/SHA/日期校验，但**不写任何文件**；用于分发恢复前预览升级（`--version <ver> --sha256 <hex> --date <YYYY-MM-DD> --dry-run`）。同步函数返回 `dryRun:true`，CLI 输出「未写入任何文件」；非法参数/哈希仍被拒绝。`test/winget-manifest.js` 新增 2b 组（函数与 CLI dry-run 不改动三份清单、非法 SHA 仍失败、dry-run 后清单仍内部一致）。
- **`docs/DISTRIBUTION.md`**：分发渠道状态快照（权威源仍为 `RELEASE-STATUS.json`）与恢复清单——统一前置检查、npm 恢复（权限核验、`npm publish --dry-run` 零写入预演、人工发布/OTP、回填状态、撤回口径）、WinGet 恢复（从 Release 哈希 dry-run 预览 → 同步 → `--check` → 同提交更新 `RELEASE-STATUS` → `winget validate` → 人工 PR → 合并后回填）、代码签名入口与停止条件；明确不自动执行外发动作。
- **`docs/CODE-SIGNING.md`**：代码签名方案对比（Azure Trusted Signing / OV / EV / 保持不签名）与成本量级（明示未采购、未询价，费用以官方报价为准，不按文档数字下单）、推荐顺序（建议非决定）、接入流程（身份审核、私钥/HSM 保护、构建后签名 + RFC 3161 时间戳、fail-closed、签名后重算哈希、签名门禁与 `SECURITY.md` 来源说明同步）与不做什么。
- **`installer/winget/PR-CHECKLIST.md`**：人工 PR 提交包——提交前核对（Release 资产可下载、dry-run 确认、`--check`、状态文件一致、临时目录 `winget validate`、不含凭据/隐私）、PR 标题与正文模板、提交路径与提交后回填；`installer/winget/README.md` 同步记录 `--dry-run` 并指向恢复清单/PR 提交包。**清单本身保持 v0.9.0（pending-pr）未改动**，不提交 WinGet PR、不发布 npm、不购买证书。
- **`docs-consistency` 门禁 P（R8）**：校验 `DISTRIBUTION.md` 必需章节与关键命令/闸门、`CODE-SIGNING.md` 方案/流程/口径、WinGet README 与提交包的一致性，以及 `docs/README.md`/`AGENTS.md` 登记。

> 注入验证：把 `sync-winget.js` 的 `if (o.dryRun)` 改成 `if (false)` → `test/winget-manifest.js` 的 dry-run 断言变红；把 WinGet README 中的 `--dry-run` 改词 → `docs-consistency` 门禁 P 变红（均已还原，`cmp` 一致）。全量 49/49，覆盖率 81.79% / 函数 83.27%。

### 2026-12-26 R7 用户反馈闭环（`876397b`）

#### Added
- **Issue 模板与私下安全入口**：新增 `.github/ISSUE_TEMPLATE/question.md`；`bug_report.md`/`feature_request.md`/`question.md` 均明确引导安全漏洞与数据丢失走 [SECURITY.md](SECURITY.md) 私下渠道、不要在公开 issue 暴露敏感信息；新增 `config.yml` 关闭空白 issue，并在 issue 选择页提供「安全漏洞（私下）」与「安全模型文档」两个入口。`bug_report`/`feature_request` 保持原有字段与标签。
- **`docs/MAINTENANCE.md`**：维护清单（每次发布前 / 每月 / 每季度）——发布状态机与渠道、全量门禁、文档一致性、CI 健康、依赖与供应链告警、issue/反馈回访、规则缺口（`scripts/analyze-report.js`）、基准复测、安全叙事/分支矩阵复核、分发渠道状态复核；附反馈处理口径（安全私下处理、可复现信息要求、不承诺时间表、stale 规则、隐私红线）。
- **README 支持与反馈段**（中英）：指向 issue 选择页、私下安全渠道、响应预期与维护清单，并说明可用 `analyze-report.js` 分析脱敏报告的分类缺口。
- **CONTRIBUTING 反馈说明**：将原 Reporting issues 扩为 Feedback and issues（bug/feature/question 模板、私下安全渠道、隐私红线、维护清单指针），并修正"权威套件清单"为 `test/_suites.js`。
- **`docs-consistency` 门禁 O（R7）**：校验三个 issue 模板存在且含 frontmatter + `SECURITY.md` 引导、`config.yml` 关闭空白 issue 且含私下报告入口、`MAINTENANCE.md` 必需章节与命令/链接、`docs/README.md`/`AGENTS.md` 登记、README 中英支持段与 CONTRIBUTING 反馈入口一致。

> 注入验证：删除 `question.md` 的 SECURITY.md 引导 → 门禁 O 变红（`issue 模板必须引导安全漏洞到 SECURITY.md：question.md`）；把 `blank_issues_enabled` 改成 `true` → 变红（`config.yml 应关闭空白 issue`）（均已还原，`cmp` 一致）。全量 49/49（46 套件 + 3 项自检）。

### 2026-12-26 R6 分类规则校准（`c8f09f6`）

#### Added
- **只读报告分析脚本 `scripts/analyze-report.js`**：输入一份报告 JSON（不扫描磁盘、不联网、不改文件），输出「其他」占比与 `< 10%` 目标判定、未分类 Top（按占用排序）、未列入 Top 20 的残余占用说明，以及每个扩展名的处理判断：现行规则已覆盖（旧报告→重新扫描可归类）/ 建议补规则（`SUGGEST_RULES`，尚未应用）/ 语义不唯一保持「其他」（`bin`/`dat`/`pgf`/`enc`/`dsv`/`ttf`/`otf`/`woff*`/`wim`/`asar`）/ 暂无建议。支持 `--json`、`--out`、`--top`、`--max-other`、`--check`（超阈值退出码 2，输入/参数错误退出码 1）。
- **规则表校准（`lib/rules.js`）**：按语义明确的扩展名补充 123 项——代码（lua/dart/r/asm/cmake/proto/graphql/…）、文档（tex/rst/srt/odt/ods/odp/mobi/…）、图片（heif/jxl/raw 相机格式/xcf/tga/exr/…）、媒体（mpg/3gp/aiff/ape/midi/vob/…）、压缩包（tgz/tbz2/txz/lz4/cpio/…）、安装包（msixbundle/appxbundle/deb/rpm/pkg）、系统（cpl/msc/scr/efi/…）、数据库（db3/dbf/mdbx/…）、虚拟磁盘（avhdx/qcow/…）、依赖包（egg）、开发产物（pyo/wasm/gcov/…）、游戏资产（unity3d/unitypackage）、移动安装包（xapk/apks/apkm）。歧义扩展名仍留在「其他」并由目录语境补判，系统相关类型不会被归入可清理类。
- **`test/rules-calibration.js` 新套件（46 套件 / 49 项检查）**：R6 新增 123 项规则逐项回归（含大小写不敏感与系统目录安全断言）、歧义扩展名保持未分类且目录语境仍生效、`SUGGEST_RULES` 与 `EXT_CAT`/`AMBIGUOUS` 不重叠；`analyze()` 纯函数（占比/目标边界 10% 不达标/残余/旧报告无 uncategorizedTop/无 category 降级/英文 Other/非法输入）；CLI（`--json`/`--out`/`--check` 0 与 2/`--max-other`/`--top`/错误路径/`--help`）；端到端用引擎真实扫描报告喂给分析脚本，断言字段兼容与 `.lua` 不再落入未分类。`test/_suites.js`、README（中英 46 suites）、`SAFETY.md` 计数同步。

> 注入验证：从 `EXT_CAT` 暂时移除 `.lua` → 规则回归变红（`R6 规则 .lua 应归「代码」，实际 undefined`）；禁用 `SUGGEST_RULES` 分支 → `.nim` 建议断言变红（均已还原，`cmp` 一致）。全量 49/49，覆盖率 81.77% / 函数 83.27%。

### 2026-12-26 R5 性能基准库（`62c1748`）

#### Added
- **`scripts/bench-scan.js` 扩展**（`62c1748`，L3）：
  - 新增 `--dataset` 合成数据集模式：在隔离临时 HOME 生成确定性合成树（`--files` 默认 400、`--dirs` 40、`--dup-groups` 20：成对同内容文件 + 约 5% 空文件），测量 `walk`（--suggest --no-mft）、`dedup scan`、`oddities scan`；输出文件/目录/字节/重复组/空文件/耗时/峰值 RSS/环境信息；MFT 如实标 `skipped`（目录不是 NTFS 卷根），不伪造数字；结束后删除临时目录。
  - 真实盘符模式保留 walk vs MFT 对照（`--json` / `--cancel` / `topFilesPathOk` / 差异百分比），并新增可选 `--with-dedup`、`--with-oddities` 与 `--out <file>` 归档结果。
  - 竞品对比**不自动下载/不自动执行**：脚本输出与文档明确需用户批准后手工同机运行并记录口径。
- **`test/bench-scan.js` 新套件（45 套件 / 48 项检查）**：运行 `--dataset --files 40 --dirs 4 --dup-groups 3 --json --out`，断言 walk 文件数/字节数 == 数据集、dedup 识别 3 组、oddities 检查 40 文件且识别 2 个空文件、MFT 在目录模式如实跳过、`--out` 文件与 stdout 一致、文本模式可读、文档已登记；`test/_suites.js`、README（中英 45 suites）、`SAFETY.md` 计数同步。
- **`docs/BENCHMARKS.md`**：基准方法与参考数据（隔离合成数据集 400 文件：walk 416ms/108.8MB、dedup 20ms/20 组、oddities 40ms/20 空文件；D5 微基准前后表；真实盘 MFT 流程与竞品人工批准流程；明确不是 CI 耗时门禁）并登记进 `docs/README.md`。
- **覆盖率白名单维护**：`scripts/bench-scan.js` 因 `test/bench-scan.js` 子进程运行进入覆盖率测量（行覆盖 82.0%），按“登记过期”规则从 `NOT_MEASURED_ALLOW` 移除（当前 4 项）；`COVERAGE-BASELINE.md` 同步。

> 注入验证：把合成数据集重复文件分支改成永不触发 → `test/bench-scan.js` 的 dedup 3 组断言变红（已还原，`cmp` 一致）。全量 48/48，覆盖率 81.36% / 函数 83.14%。

### 2026-12-26 R4 GUI 任务化首页与首次引导（`2263ae4`）

#### Added
- **首页任务卡片**（`2263ae4`，M2）：`#homeTasks` 由三个小按钮升级为三张任务卡片（标题+说明，内层 `data-i18n` 随语言切换更新）：盘快满了→滚动并聚焦「开始扫描」；重复文件太多→切到去重页并聚焦扫描按钮；目录太乱→切到整理页并聚焦生成计划。
- **首次三步引导**（`2263ae4`，M2）：首次打开主页显示 `#onboardingCard`（三步：选择磁盘只读扫描 → 查看可执行摘要/默认预览 → 执行前列路径、回收站可恢复/整理与硬链接可回滚）；点击「知道了，开始使用」写入 `localStorage.dc_onboarded=1`、隐藏并聚焦扫描按钮，刷新后不再出现。
- **审计/配置页细节**（`2263ae4`，P2-13）：审计页新增刷新按钮、空状态提示（引导首次操作）、`partial` 结果用黄色显示；配置页显示 `/api/config` 的 `warning`（损坏配置被默认值兜底时不再静默）。
- **GUI E2E**（`2263ae4`）：真实浏览器断言首次引导可见/关闭/写入 localStorage/焦点、刷新后不再出现、3 张任务卡片及跳转/聚焦、英文切换后卡片标题更新。

> 注入验证：禁掉 `card.classList.remove('hidden')`（引导永不显示）→ gui-e2e “首次启动应显示三步安全上手引导”变红（已还原，`cmp` 一致）。全量 47/47，覆盖率 81.38%（GUI 前端 JS 仍不在 Node 行覆盖内，由 gui-smoke/gui-i18n/gui-e2e 守门）。

### 2026-12-26 R3 MCP 任务持久化与恢复（`5463ed7`）

#### Added
- **`disk_job` 任务持久化**（`5463ed7`，L2 后半）：新增 `lib/mcp/job-store.js`（`JobStore`：严格 jobId 文件名校验、`statefile.atomicWriteJson` 原子写、`loadAll` 忽略损坏记录、`pruneExpired` 按 TTL 清理）与 `audit.jobsDir()`（`~/.disk-clean/jobs`）。`TaskRegistry` 支持注入 `store`：启动时先写 `running` 记录（父进程崩溃可追踪）；完成/失败/取消时回写状态与结果；新 registry 启动扫描加载已完成任务（重启后可 `status/list` 查询结果）；**运行中被打断的任务如实标为 `failed + interrupted:true`**（错误说明“服务重启后中断，结果不可恢复”，不伪造结果）并回写记录；损坏记录跳过；`maxJobs` 容量淘汰同时删除磁盘文件；`resultTtlMs` 过期清理同时删除文件并记住已过期 ID，`status/cancel` 区分 `JOB_EXPIRED`（已过期）/`JOB_NOT_FOUND`（不存在）/`JOB_FINISHED`（已结束）并核回 `code`。`tools.js` 的 `jobRegistry` 接入 `JobStore`，`disk_job` 描述说明持久化/TTL/中断语义。
- **测试**：`test/task-runner.js` 新增第 14 组（持久化完成→新 registry 重启查询结果、crashed running 记录→failed+interrupted 并回写、损坏记录忽略、`JOB_NOT_FOUND`、TTL 过期 `JOB_EXPIRED`+删除文件+取消语义、`maxJobs` 容量淘汰旧文件）；第 13 组更新为断言 `JOB_EXPIRED`；`test/mcp-protocol.js` A13 断言完成任务写入 `jobs/<jobId>.json` 且含结果。

> 注入验证：去掉完成时 `_persist` → 持久化记录仍为 running/不含结果变红；禁用 `wasRunning` 中断标记 → crashedjob 以 running 返回变红；跳过 TTL 删除文件 → “TTL 过期后应删除持久化文件”变红（均已还原，`cmp` 一致）。全量 47/47，覆盖率 81.35% / 函数 83.41%。

### 2026-12-26 R2 MCP 会话路径约束与工具级进度流（`6ca29ca`）

#### Added
- **会话内路径账本**（`6ca29ca`，L2 前半）：新增 `lib/mcp/ledger.js`（挂在 server session 上、仅内存、LRU 上限 50000，不落盘/不跨连接）。`disk_scan`（读取写出的报告）与 `disk_report`（读取的报告）把报告里的候选路径（suggestions paths/items/groups、emptyDirSample、organizeCandidates）登记入账；`disk_organize cmd=plan` 登记 items 的 src/dst；`disk_dedup cmd=scan` 登记重复组文件路径；`disk_recycle cmd=list` 登记 key/originalPath。破坏性工具 `disk_clean`（显式路径与自动提取路径）、`disk_organize cmd=apply`（items src/dst）、`disk_dedup cmd=hardlink`（groups 文件路径）、`disk_recycle cmd=restore`（keys）在原有 guard/白名单/token 校验之外，要求路径/键来自本会话账本；跨会话或自造路径被拒绝（白名单/guard 本身不通过的路径仍先返回原有错误文案，不改变既有安全负例语义）。工具描述与 `CAPABILITY-MATRIX.md` §2 同步说明。
- **工具级进度流**（`6ca29ca`，L2 前半）：`tools.js` 新增 `toolProgress` 帮助函数；长工具（`disk_scan`、`disk_clean`、`disk_organize`、`disk_dedup`、`disk_health`、`disk_quota`、`disk_mftscan`、`disk_similar_images`、`disk_oddities`）在带 `progressToken` 时于开始时立即发一条 `notifications/progress`（阶段进度仍由 `taskOpts`/扫描轮询转发）；未带 token 时一条也不发。

#### Changed
- `test/mcp-protocol.js`：A6 先走本会话 `disk_dedup scan` 再 hardlink（并断言 scan 之后新增的同内容文件被账本拒绝）；A8c 先在本会话 `disk_report` 读改写后的报告；新增 A9d（新会话直接 clean 被账本拒绝 → disk_report 后允许，自造路径仍按白名单拒绝）、A11（未见过的整理项被拒）、A14b（跨会话 restore key 被拒、本会话 list 后允许）；新增 A15b（真实 `disk_oddities` 带 token 发进度、无 token 不发）。`safety-gates` B4 的 MCP partial 行为测试显式登记账本模拟本会话已见路径。

> 注入验证：把 `ledger.missing` 改为恒返回 `[]` → A6 未扫路径 hardlink dry-run 被接受变红；去掉 `disk_oddities` 的起始进度 → A15b 变红（均已还原，`cmp` 一致）。全量 47/47，覆盖率 81.16% / 函数 83.15%。

### 2026-12-26 R1 安全叙事与分支验证矩阵（`3f559d0`）

#### Added
- **`docs/SAFETY.md`**（`3f559d0`，M6）：安全模型单源——威胁模型（误删/命令注入/重解析点/路径穿越/云同步/两阶段 token 绕过/并发崩溃/半完成假成功/缓存旧数据）、8 条安全不变量（guard 单源、默认 dry-run + confirmToken、扫描根归属、不可逆显式化、可追溯可回滚、执行隔离与并发边界、失败诚实、状态目录隔离）、“为什么敢全盘扫描”、明确的边界与不担保项（TOCTOU、审计非防篡改、MCP 客户端责任、PowerShell/.NET 依赖、MFT 口径、未签名等）与验证入口。
- **`docs/BRANCH-MATRIX.md`**（`3f559d0`，M5）：行覆盖率之外的分支验证矩阵——按安全闸门/清理、状态/缓存/锁、服务/任务/GUI 三组列出关键模块的决策分支 → 触发测试 → 实际做过的注入验证（或如实标注“行为断言/静态锁”），并声明维护规则。
- **文档门禁 N**（`3f559d0`）：`test/docs-consistency.js` 断言 SAFETY.md 的必需章节与关键概念（guard 单源/dry-run/confirmToken）、BRANCH-MATRIX 覆盖 10 个关键模块、矩阵引用的 `test/*.js` 真实存在、两份文档已登记进 `docs/README.md`；`AGENTS.md` 文档地图同步。

> 注入验证：删掉 SAFETY.md 的「边界与不担保」章节 → N 门禁变红；把矩阵里的 `test/safety-gates.js` 改成不存在文件 → N 门禁变红（均已还原，`cmp` 一致）。

### 2026-12-26 D6 门禁、契约与文档收口（`34f4560`）

#### Fixed
- **套件注册门禁改为求值清单 + T1 运行期隔离探针**（`34f4560`，P1-14）：新增 `test/_suites.js`（`all.js` 与 `docs-consistency` 共用同一求值数组，不再从源码正则提取，数组内注释/拼接无法伪造注册）；新增 `test/_probe.js`，`_isolate.js` 与两个自带隔离的套件在设置临时 HOME 后写入 `{suite, home}`，`all.js` 逐套件核对“确有记录且不是真实 HOME”（静态正则降为预检，运行期探针才是权威）。
- **发布安装器绑定 fail-closed + CI 构建/attest**（`34f4560`，P1-7）：`publish-release.ps1` 在 `<installer>.engine.sha256` 缺失时不再只 WARN，而是 Fail 拒绝发布；CI 改为用 `build-installer.ps1` 同时构建 SEA 引擎与 Inno Setup 安装器，断言安装器内嵌引擎哈希 == dist 引擎哈希与 `.sha256` 存在，并对安装器补 `attest-build-provenance`（glob subject-path），一起上传 artifact。
- **CI 单次测试+覆盖率 / 真实回收站往返**（`34f4560`，P3-3 / P2-9）：`build.yml` 移除单独的 `node test/all.js` 步骤（`coverage:check` 内部以 `NODE_V8_COVERAGE` 跑全量测试并失败即中止，不再每轮跑两遍）；新增 `DSK_TEST_REAL_DELETE=1 node test/clean-safety.js` 步骤在一次性 runner 上覆盖真实回收站往返（本地默认跳过）。
- **行为化安全断言**（`34f4560`，P2-8）：`clean.execute` 支持注入 `runPS` 测试执行器；`safety-gates` 的 B4 改为真实 partial 行为（1/2 成功 → `partial:true`、`freedBytes` 只计实测项、MCP 层返回 `ok:false+partial:true`）；B3/G7 去掉源码正则改为写入行为断言（完整 JSON、覆盖写、无临时残留）；B6 去掉源码正则（行为由 `serve-integration` 的 `/%zz` → 400 覆盖）。`README` 测试隔离说明改为“静态预检 + 运行期探针 + 内容哈希快照”三道防线。
- **契约与文档口径**（`34f4560`，P2-10 / P2-11 / P2-12 / P3-4 / P3-5）：
  - `disk_job` 描述与 `args` 说明补 `oddities`；能力矩阵“扫描进度反馈”补 MCP progress 通知/`disk_job` 进度，修正 §2 过时的“MCP 无扫描进度”表述，明确 `disk_explain_usage` / `disk_safety_check` 的 CLI/GUI 口径（MCP 专属决策级只读工具，CLI/GUI 用 dry-run 预览与确认弹窗），§2 的 `disk_job` 只读 kind 列表补 `oddities`；修正矩阵中段被引用块打断的表格行；
  - `PLAYBOOK` 补 `docs/RELEASE-STATUS.json` 机读单源、发布后回写提交与安装器绑定 fail-closed 清单项，及 CI 单次覆盖率/真实回收站/运行期探针条目；
  - 中英 README 明确 `--lang en` 是 CLI 壳层边界（`lib/*` 提示、分类名、`整理区`、Markdown/HTML 模板、相对时间仍中文），`cli-i18n` 增加边界关键词断言；
  - `mcp/server.js` 串行队列注释更正为“共享 reportFile/状态文件串行（引擎自 V14 已实例化）”；`coverage.js` 头注释更新；`capability-matrix` 改为读取 `serve.js` 导出的 `ROUTES` 而非正则扫源码；`mcp-protocol` A9b 不再按 `C:\TempZone\Temp` 是否存在静默跳过成功路径（改用唯一不存在的白名单临时路径，断言 token 被接受并进入执行器、复用被拒）；
  - `COVERAGE-BASELINE.md` 新增分支覆盖率评估（V8 range 无法可靠映射分支 → 不引入伪指标；以 R1 定向分支矩阵 + 注入验证替代）与 D3–D6 校准行；`version-consistency` 增加 GUI 壳/安装器结构 smoke（iss 引用、构建链步骤、`.engine.sha256`、WebView2/asInvoker）。
- **GUI 真实流程抽样**（`34f4560`，P2-9）：`gui-e2e` 的 junk-temp dry-run 改走真实 `/api/clean`（隔离报告 + 白名单校验 + 子进程执行器），断言真实返回路径出现在确认弹窗（执行仍 stub，避免真实删除）；中/英文切换增加浏览器内 `DC.t` 运行时抽样断言。

> 注入验证：向 `_suites.js` 注入不存在的套件 → `docs-consistency` 变红；从导出的 `ROUTES` 过滤 `/api/oddities` → `capability-matrix` 变红；`clean.js` 的 `partial` 恒为 false → `safety-gates` B4 变红（`partial:false`）；禁用 `_isolate` 探针记录（exec-summary）→ `all.js` 报 `FAIL T1 运行期隔离探针：…exec-summary.js`；GUI stub 拦截 junk-temp dry-run → `gui-e2e` 变红（确认弹窗无真实路径）；还原 `publish-release.ps1` 缺失哈希为 WARN → `release-gate-args` 变红；删 `build-installer.ps1` 的 `.engine.sha256` 写入 → `version-consistency` 变红（均已还原，`cmp` 一致）。
> 注：CI 新增的安装器构建/attest 与 `DSK_TEST_REAL_DELETE=1` 真实回收站步骤已在本地用 `ci-workflow` 结构断言校验；真实 GitHub runner 执行需下一次 push 后观察（本机按用户约束不执行真实删除）。全量 `node test/all.js` 47/47 通过，覆盖率 80.66% / 函数 82.44%。

### 2026-12-26 D5 性能与资源纪律（`32441fb`）

#### Changed
- **全局 IO 信号量与工作队列**（`32441fb`，P2-6）：新增 `lib/limiter.js`；`engine-core` 与 `dedup` 的递归目录遍历改为单一工作队列 + 全局信号量（`CONCURRENCY` 个在途异步 IO 名额），不再为每层目录各开一组 `pool`（旧实现深树在途 IO 理论上按深度相乘）。行为与结果不变（`engine-smoke`/`engine-edge`/`dedup-*` 全绿，含并发 run 隔离断言）；在途 `fsp.stat` 峰值：engine ≤64（注入去掉信号量时实测 150）、dedup ≤16（注入时实测 64）。
- **TopN 最小堆**（`32441fb`，P2-6）：新增 `lib/topn.js`；`engine-core` 与 `mftscan.deriveResult` 的 `topFiles` 由“每次插入都 sort(100)”改为最小堆（O(n log 100)），输出前统一降序排序一次；保留同一组条目与排序结果（`test/engine-edge`、`test/mft-cache` 断言）。
- **oddities 目录级 guard**（`32441fb`，P2-6）：进入 `visit(dir)` 的目录/符号链接仍走完整 `checkDestructivePath`（词法 + realpath + 根归属 + 受保护/云同步）；目录内普通文件只做词法级 `isProtectedPath`/`isCloudSyncPath`，不再逐文件 realpath（受保护名如 `windows` 仍跳过）。
- **audit 轮转检查缓存**（`32441fb`，P2-6）：`appendAudit` 在未到阈值前不再每次 `statSync(audit.jsonl)`（本进程追加字节数可推，每 64 次或越阈值时以真实 stat 校准）；低阈值轮转与并发追加语义保持。
- **报告指纹缓存**（`32441fb`，P2-6）：MCP `reportFingerprint` 按文件身份（size + mtimeMs + ctimeMs）缓存内容哈希，报告未变化时不重复读整份报告；每次仍校验证书级身份（改写并还原 mtime 也会因 ctime 变化而重算）；导出 `reportFingerprint` / `resetReportFingerprintCache` 供测试。

> 前后基准（合成树 4096 文件；同一脚本 `logs/d5-bench/bench.js`，取两轮最小值）：oddities 1797.5→407.9ms；报告指纹 ×100（2MB 报告）196.1→9.7ms；mft.deriveResult 40k 记录 44.3→43.0ms；audit 追加 ×300 1838.6→1817.0ms（瓶颈是每次锁文件 fsync，stat 已由缓存消除）；engine 扫描 461.1→477.5ms、dedup 扫描 41.7→59.1ms（并发从无界嵌套收窄到全局上界后的预期吞吐取舍，换取资源纪律）。
> 注入验证：oddities 改回逐文件 guard → 调用次数断言变红（38 次）；绕过 dedup/engine 信号量 → 在途峰值断言变红（64 / 150）；禁用堆替换 → TopN 断言变红（保留前 100 条 [100,1]）；禁用 audit 快路径 → stat 次数 20 变红；禁用指纹缓存 → 读取 2 次变红（均已还原，`cmp` 一致）。

### 2026-12-26 D4 MFT 缓存正确性（`a463bac`）

#### Fixed
- **MFT 缓存命中语义与校验**（`a463bac`，P2-2）：
  - 命中路径不再谎报 `saved:true`（未写盘），改为 `saved:false`；
  - 命中结果先与 meta 交叉校验（`mftcache.crossCheckHit`：盘符、`mftRecords === meta.recordCount`、`totalFiles + totalDirs + sysFiles === mftRecords`），不一致或损坏则回退全量并重建快照；
  - `inflateRecords` 的 `maxOutputLength` 从固定 4GB 改为按 `meta.recordCount` 估算（4 + N × 单条最大 2067 字节），压缩炸弹不再能撑爆内存；
  - 新增 `mftscan.parseRunsInfo` 检测 `$MFT` 基础记录中的 `ATTRIBUTE_LIST`(0x20)、起始 VCN 非 0 或 lastVCN 与簇数不符：命中时在结果中给出 `runlistTruncated:true` 与 `warnings`（含原因），并随快照 meta/结果持久化，全量/增量/命中与配额路径都保留告警；CLI `mftscan`/`quota`、MCP `disk_mftscan`/`disk_quota`、serve `/api/mftscan`/`/api/quota` 与扫描概览均透出告警（不静默返回偏小结果）。

> 注入验证：把解压上限改回 4GB → 压缩炸弹断言变红（变成“记录数异常”）；命中改回 `saved:true` → `saved` 断言变红；`crossCheckHit` 恒返回 null → 盘符/结果数断言变红；关掉 ATTRIBUTE_LIST 检测 → 截断告警断言变红；去掉告警持久化（result+meta）→ 命中保留告警断言变红（均已还原，`cmp` 一致）。

### 2026-12-26 D3 服务与任务生命周期（`84952c5`）

#### Fixed
- **并发扫描与报告串号**（`84952c5`，P2-4）：`/api/scan` 改为单飞（已有未完成任务时返回 409 + `runningJobId`）；每个扫描任务在启动前记录目标报告指纹、完成时校验报告确实被本次扫描更新且 `summary.roots` 与任务一致；`report.json` 被后续扫描覆盖后，旧任务的 status 返回 `report:null` / `reportOverwritten:true`，绝不再返回别的任务的报告；失败或取消（无部分报告）时 status 返回 `report:null`，不回落旧报告、不覆盖磁盘上的上一次报告。GUI 在无报告时不再渲染空对象，恢复此前展示的报告区域。
- **`/api/oddities` 同步阻塞**（`84952c5`，P1-13）：改走 `taskRunner.runTask('oddities')` 子进程（可取消、可超时），`maxFiles` 等参数校验后透传；GUI 截断文案明确“可在 CLI / MCP 调大”，不再承诺界面调不了的参数。
- **子进程生命周期**（`84952c5`，P2-3）：`task-runner` 在取消/超时/kill 后若进程不响应终止，由兜底 timer 强制 settle（默认 2s，可配 `killSettleMs`）并清理句柄；`runTask` 在任务结束或启动失败时移除 `AbortSignal` 监听器；模块加载时清理超过 1 小时的 `dsk-task-*` 残留；`TaskRegistry` 增加结果 TTL（默认 30 分钟），过期结果自动清理。
- **扫描临时文件**（`84952c5`，P3-2）：扫描完成即删除进度与取消标记文件（最终进度保存在内存供 status 读取）；serve 启动时清理超过 1 小时的 `dsk-gui-progress-*` / `dsk-gui-cancel-*` 残留；清理失败记录 `cleanupWarnings` 并输出日志，不再静默。

> 注入验证：去掉扫描单飞分支 → `serve-integration` 并发扫描断言变红（第二次返回 200）；把 status 改回无条件读报告 → “失败扫描不得回落到旧报告”变红；跳过完成时清理 → “进度临时文件应立即删除”变红；去掉 `maxFiles` 透传 → oddities 上限断言变红；改坏 worker 接线 → 静态锁定变红；禁用过期清理 → 过期清理断言变红；去掉 kill 兜底 → “兜底 settle 应返回 cancelled”变红（返回 `ok:true`）；不移除 abort 监听 → 残留 1 个监听器变红；禁用 `_prune` → TTL 过期断言变红（均已还原，`cmp` 一致）。

### 2026-12-26 D2 锁与临界区（`9989809`）

#### Fixed
- **状态锁并发边界**（`9989809`，P2-1）：`statefile.withLock` 同进程异步/嵌套调用可重入（旧实现嵌套会等到 timeout）；`tryAcquire` 写锁后重新读取确认 nonce（代际校验，避免被误隔离替换后两个持有者同时进入临界区）；`breakStaleLock` 以原始锁内容比对代际而非字段相等；心跳只在锁仍带自己 nonce 时刷新 mtime，不触碰/不删除别人的锁。同步锁仅用于短临界区（注释明确），长操作统一走带心跳的异步 `withLock`。
- **organize apply/rollback 锁范围**（`9989809`，P2-5）：`apply` 在移动 + `fixShortcuts` + 审计全程持 `organize-map.json` 锁（`fixShortcuts` 命中同进程重入）；`rollback` 从读 map、恢复快捷方式、反向移动到更新 map 全程持同一把锁（旧实现读 map 与移动在锁外）。

> 注入验证：去掉异步重入分支 → `statefile` 嵌套 withLock 用例超时变红；绕过 rollback 外层锁 → `organize-plan` 子进程锁探测得到 `ACQUIRED` 变红（均已还原，`cmp` 一致）。

### 2026-12-26 沙箱真实验证 + D1 安全与输入边界（`0ec1f67`）

#### Fixed
- **定时扫描不写报告**（`0ec1f67`，沙箱 #10 真实验证发现）：`schedule run` 没传 `--report`，引擎只在有 `reportFile` 时写 JSON/MD 并归档 → 定时扫描“扫描完成”但 `reportFile`/`mdFile` 为 null、无归档。现传默认 `audit.reportFile()`；`report-history` 与 `cli-and-config` 断言守门。
- **D1 安全与输入边界**（`0ec1f67`，P1-15 / P2-7 / P3-6）：
  - dedup PowerShell 回退不再把路径拼进 `-Command`（改 JSON 数据文件 + `-File` 位置参数；含 `$`/反引号/`&`/`;` 的文件名测试通过）；
  - 非目录扫描根在 `scan`/`--dir`/`dedup` 明确失败（旧实现静默 0 文件/0 组）；
  - `scan`/MCP/serve/schedule 改用 `--roots-json`（路径含分号不再被拆根；`--roots` 仍兼容）；`--exclude` 去尾斜杠；
  - `recyclebin.restore` 库层拒绝非 `$I` 前缀 key（只允许回收站列表中的 fallback 条目）；`psDataFile` 改 `wx` + 随机唯一名；`restore.ps1` 唯一名并在执行后清理；`health-run-*` 启动清理过期残留。

> 注入验证：回退 PS 回退拼接、去掉 isDirectory 校验、去掉 `schedule.run` 的 `--report`、去掉 `recyclebin.restore` 前缀校验 → 对应新测试分别变红（均已还原，`cmp` 一致）。
> 真实环境验证（一次性 Windows Sandbox + v0.11.0 Release 产物）：#3 清空回收站、#5 整理+快捷方式重写+回滚、#8 安装器静默安装/GUI 启动/卸载、#10 计划任务注册/运行/删除、MCP e2e（17 工具）与 hardlink 真实 nlink 1→2→1 全部通过；#9 高 DPI/读屏仍需真人。详见 `docs/REAL-ENVIRONMENT-CHECKLIST.md`。

### 2026-12-26 v0.11.0 发布后 CI 修复（`0ffaade`、`f9da065`）

#### Fixed
- **CodeQL action 固定注释与上游 tag 不一致**（`0ffaade`）：`codeql.yml` 的 `github/codeql-action` pin 从 v3.39.6（注释 `# v3`）更新到 v3.39.7（`# v3.39.7`），修复 zizmor 恒红（exit 13）。
- **`lib/usn.js` 覆盖率依赖本机环境**（`f9da065`）：v0.11.0 tag 的 CI 上 `npm run coverage:check` 因 `lib/usn.js` 75.9% < 80% 失败（本机走 PowerShell 回退而 CI 走 fsutil）；`test/mft-cache.js` 新增注入执行器用例，固定覆盖 `queryJournal` 两条路径与 `readChanges` 成败/取消/上限分支（实测 99.3%）。

## [0.11.0] - 2026-12-26

> 自 v0.10.0（2026-12-23）起的迭代（V9–V14）：真实 GUI 截图与 README、可执行摘要与预计/实际释放、
> oddities 闭环、跨卷移盘预览、函数覆盖率与真实环境清单、引擎实例化。已发布说明见
> `docs/RELEASE_NOTES-v0.11.0.md`。

### 2026-12-22 版本 V14：引擎实例化（`d732435`、`feaf4bb`、`4024bc1`）

#### Changed
- **引擎实例化**（`feaf4bb`、`4024bc1`）：`lib/engine-core.js` 的模块级可变状态（args/roots/stats/results/
  阈值/取消标记/各类 Map）收进 `createEngine(argv)` 的闭包，每次 `run()` 一个独立实例；
  删除 `runSerialized`/`runChain`，进程内并发真正并行。`lib/serve.js` 的 `withEngineLock` 保留
  （不再保护共享引擎状态，而是保护“引擎调用 + 周边文件读写”的临界区），注释同步更新。
- **不再导出内部入口**（`d732435`）：`main`/`analyzeLooseDirs` 无外部调用者，移除导出，避免绕过 `run`。
- **并发回归**（`d732435`）：`engine-edge` 的并发用例扩为 3 棵树（300/5/50 文件），断言各自 roots/文件数不串号。

> 注入验证：把 `stats` 改为模块级共享 → 并发用例必红（“并发 run 0 文件数串号：361 期望 300”），已还原。
> 覆盖率：全局行 78.80% / 函数 80.11%；`engine-core` 行 76.68% / 函数 64.29%
> （重构前 76.72% / 64.04%，无下降）。

### 2026-12-22 版本 V13：真实环境清单 + 函数覆盖率（`ed5dcae`）

#### Added
- **函数覆盖率指标**（`ed5dcae`）：`scripts/coverage.js` 从 V8 的 `functions[].ranges[0].count` 计算函数覆盖率
  （跨进程按函数去重），写入 `coverage-summary.json` 的 `total.functions` 并在 PASS 行显示。
  这是披露指标：行覆盖阈值不变（实测行 78.80%、函数 80.04% = 762/952）。
- **`docs/REAL-ENVIRONMENT-CHECKLIST.md`**（`ed5dcae`）：真实 Windows 环境验证清单
  （MFT 增量 vs `--refresh`、回收站恢复/清空、硬链接+回滚、整理+快捷方式、SMART、配额、安装器、GUI DPI、计划任务），
  每项含命令、预期、证据与环境要求。2026-12-23 本机实测项已记录：`drives`、管理员 `mftscan C:`、
  `report --oddities`（空文件 3974 / 不可读 3 / 失效链接 0）。`docs/README.md` 已登记。

### 2026-12-22 版本 V12：跨卷移盘预览（`48695d8`）

#### Added
- **跨卷移盘预览（只读）**（`48695d8`）：`dedup.crossVolumePlan(groups)` 把每个跨卷组的副本集中到
  文件最多的盘（移动次数最少），并按目标盘汇总可合并组数/字节与需移动的副本数。
  CLI `dedup` 在跨卷提示下列出，GUI 去重页展示，serve 在扫描响应中附带该汇总（前端只展示）。
- `test/dedup-cross-volume.js` 增加多盘汇总、同卷组排除与空输入断言。

> 注入验证：把可合并字节改为 0 → 套件必红（`mergeableBytes: 0`）。

### 2026-12-22 版本 V11：oddities 闭环（`300f330`）

#### Added
- **扫描可选附带问题文件体检**（`300f330`）：`scan --oddities`（MCP `oddities:true`、GUI 复选框
  “顺带检查问题文件”、`schedule add --oddities`）在写盘前跑一次有上限的只读检测，把摘要写入报告
  JSON 的 `oddities`，并随 Markdown 与归档一并保存；默认关闭（额外 IO），clean/organize/dedup 的决策不读它。
- **GUI 问题文件页优先展示报告数据**（`300f330`）：进入时读取最近报告的 `oddities` 摘要（只读），
  没有时留空由用户手动检测。

> 注入验证：关掉 `--oddities` 分支 → `oddities` 套件新增的端到端断言必红（报告里 `oddities` 为 undefined）。

### 2026-12-22 版本 V10：可执行摘要 + 预计 vs 实际（`aebf103`）

#### Added
- **可执行摘要单源**（`aebf103`）：`lib/report.js` 新增 `executiveSummary(rep)` / `actionForType()`
  （每类：标题、风险、可释放字节、建议动作；大小未知如实为 null）。
  CLI 智能建议、Markdown、HTML 与 GUI 概览都只展示它；GUI 摘要由 `/api/report` 附带下发，前端不重新推导。
- **预计 vs 实际释放**（`aebf103`）：`clean.execute` 执行前记录各项大小、执行后只累加确实已移走的项，
  返回实测 `freedBytes`（审计同值，不再是预计值）；serve 透出，GUI 清理结果同时显示预计与实际。
- **新套件 `test/exec-summary.js`**（`aebf103`）：派生、动作映射、null 兜底、空输入、顺序一致。

> 注入验证：把 `recycle-bin` 的动作映射改错 → `exec-summary` 必红。

### 2026-12-22 版本 V9：演示素材与 README（`250a0a2`）

#### Added
- **真实 GUI 截图**（`250a0a2`）：`test/_cdp.js` 新增 `screenshot()`（`Page.captureScreenshot`）；
  `scripts/capture-demo.js` 在隔离 HOME、合成演示报告、stub 盘符下进程内启动 serve，
  用 headless Edge/Chrome 截取首页、清理中心、配置页到 `docs/images/`。
- README（中英）头部插入主截图，并注明“真实 GUI 渲染、演示数据、可重新生成”。

> `scripts/capture-demo.js` 是人工脚本（需要真实浏览器），已登记进覆盖率未测量白名单并写明原因。
> 注入验证：把 README 图片路径改错 → `docs-consistency` L 段必红。

- `87a7da2` fix(test)：WinGet 清单回滚断言改为“内部一致”（分发暂停时清单版本故意落后于 VERSION，不再用严格模式误判）。

## [0.10.0] - 2026-12-23

> 自 v0.9.0（2026-12-21）起的综合复盘整改与多版本推进（V1–V7）：P0 正确性、执行隔离语义、
> 测试假绿、发布链可信、文档口径、GUI 体验、三面契约与新能力。已发布说明见
> `docs/RELEASE_NOTES-v0.10.0.md`。

### 2026-12-22 版本 V7：三面契约统一 + 新能力（`efafd8a`）

#### Fixed
- **CLI 部分成功仍返回成功退出码**（`efafd8a`）：`clean` 的 partial、`organize apply` 的失败项、
  `dedup hardlink` 的失败/拒绝项现在返回退出码 2（脚本不再误判全部成功）。
- **清空回收站被迫先扫描**（`efafd8a`）：`clean.validate('recycle-bin')` 不再要求报告，
  CLI/serve/MCP 三面同步跳过报告前置检查。
- **`disk_clean` 路径契约矛盾**（`efafd8a`）：超过展示上限时，`next` 不再要求“原样传回”被截断的
  paths，而是说明可省略 paths（服务端按当前报告重提取，必须与预览一致）或传回全部。
- **`disk_scan` 无法真正取消**（`efafd8a`）：MCP 的 `notifications/cancelled` 转为引擎
  `--cancel-file` 协作取消，并轮询 `--progress` 转发进度通知。
- **`oddities` 达上限仍遍历整棵树**（`efafd8a`）：`maxFiles` 现在是遍历上限（并支持 `shouldCancel`）；
  `/api/oddities` 透传 `maxFiles`。

#### Added
- `oddities` 成为只读 worker 任务并接入 `disk_job`（`disk_oddities` 走子进程执行器，可取消）。
- **`report --oddities`**：对报告范围做只读体检，并把结果并入终端、Markdown 与 HTML 渲染（不写回 JSON）。
- GUI MFT 页显示缓存模式（命中/增量/全量、脏记录数、快照时间）。
- GUI 首页新增“按症状入口”（盘满 / 重复文件 / 目录整理）。

#### Changed
- `worker-tasks` / `task-runner` 注释与实现一致（mutating 也走子进程但不可取消/硬杀）。

> 注入验证：禁用 `maxFiles` 上限 → `oddities` 必红（“maxFiles 应停止遍历而不是继续走完整棵树”）。
> 未做自动注入验证的两项：CLI partial 退出码、`disk_scan` 取消（需要构造真实部分失败/长扫描，
> 由代码审查与现有 clean/MCP 套件兜底）。

### 2026-12-22 版本 V6：GUI 体验与“看到≠执行”（`251b8be`）

#### Fixed
- **历史报告视图与执行对象不一致**（`251b8be`）：载入归档报告后显示只读横幅、禁用清理/一键全清/硬链接按钮，`cleanByType` 在历史模式下直接拒绝（清理原本作用于当前 `report.json`，而不是界面上的归档）。
- **清理确认不列路径、预览与执行不绑定**（`251b8be`）：`/api/clean` 响应新增顶层 `paths`；GUI 确认弹窗列出前 15 条路径与总数，并把预览返回的路径原样带回执行（不再由服务端两次各自重新提取）。
- **扫描进度伪造百分比**（`251b8be`）：进度文件从不写总字节，旧前端回落约 20%；改为不确定进度动画 + 已处理量 + 实测速率。
- **去重“可释放”含跨卷组**（`251b8be`）：去重页统计优先用 `sameVolumeSaveBytes`，跨卷组单独提示“仅报告”；硬链接确认只估算同卷组；主扫描的重复建议组新增 `crossVolume` 标记。
- **健康/配额页进入即自动请求**（`251b8be`）：改为说明 + 显式按钮（SMART/MFT 分析可能耗时数十秒）。
- **GUI 术语与空态**（`251b8be`）：硬链接按钮去掉 `--yes`；无候选与无报告区分；审计页显示截断提示。

#### Changed
- **CLI `--help` 分组**（`251b8be`）：按扫描分析 / 清理回收站 / 整理去重 / 健康配置定时 / 服务诊断分组，中英同步。
- **GUI E2E**（`251b8be`）：`gui-e2e` 断言历史模式横幅存在、`isHistorical()` 为 true、清理按钮禁用（stub 历史报告带可清理候选，避免断言恒真）。

> 注入验证：让 `isHistorical()` 恒为 false → `gui-e2e` 必红（“历史报告模式标记必须为 true”）。

### 2026-12-22 版本 V5：文档口径与门禁（`f7414ea`）

#### Fixed
- **README 版本段混入未发布能力**（`f7414ea`）：v0.9.0 段（中英）改回该 tag 的事实（15 个 MCP 工具）；
  顶部语言声明明确"双语仅主干（未发布），v0.9.0 Release 的 CLI 仍为中文"；主干能力说明保留在现状段。
- **散文计数漂移**（`f7414ea`）：`CAPABILITY-MATRIX`/`tools.js` 注释的"16 个工具"、
  `RELEASE-PLAYBOOK` 的"15 个工具 / 9 Tab / 覆盖率 67%"、`release-sop` 的"15 个工具"、
  `gui-development` 的"14 个 JS"改为不写易漂移的数字（以实现/矩阵为准）。
- **现状声明同步**（`f7414ea`）：README 命令表补 `recycle list/restore`；GUI 高级页列表补"问题文件"；
  ROADMAP 的"零 npm 运行时依赖"标注为历史目标；AGENTS 更新日期、版本状态与文档地图（加入 `RELEASE-STATUS.json`）。

#### Added
- **版本段门禁 C9**（`f7414ea`）：README 的 v<tag> 段中出现的每个 `disk_*` 必须存在于该 tag
  （`git show <tag>:lib/mcp/tools.js`），工具计数必须等于 tag 的工具数；"当前值"检查改为跳过版本段。
- **GUI 计数门禁 C7**（`f7414ea`）：`index.html` 的实际脚本数与高级视图集合必须与 `gui-development` 文档一致。

> 注入验证：把 `disk_oddities` 放回 v0.9.0 段 → C9 必红；把 JS 数改回 14 → C7 必红。

### 2026-12-22 版本 V4：发布链可信（`4635e07`）

#### Fixed
- **已发布版本可被重发覆盖资产**（`4635e07`）：`publish-release.ps1` 在 tag 段后断言 `tag commit == HEAD`
  （除非显式 `-Rerelease`）；当 `docs/RELEASE-STATUS.json` 显示该版本已发布时默认拒绝重发；
  新增 `-Rerelease` 且要求构建 commit == tag commit（不能把 HEAD 的新构建挂到旧 tag）。
  `release-docs.js` 新增 `--for-publish`（已发布指南不得作为新发布通过）与 `--rerelease` 模式。
- **发布路径不跑文档门禁**（`4635e07`）：发布前置新增 `test/docs-consistency.js`（0d）。
- **`RELEASE-STATUS.json` 只读不写**（`4635e07`）：新增 `scripts/update-release-status.js`，
  发布成功后自动回写 GitHub 渠道与资产 sha256（写前用 `lib/release-status.js` 校验）；
  npm/WinGet 保持原状，不因 GitHub 发布被改写。
- **CI 必需步骤门禁只断言 4 项**（`4635e07`）：扩展为全部关键步骤（`npm ci`、audit、依赖白名单、
  语法、全量测试、MCP E2E、覆盖率、SEA 构建、指纹、attestation、artifact 上传），
  并先剥离 YAML 注释（注入验证发现：注释掉 `npm ci` 时旧门禁仍绿）。
- **安装器不绑定引擎**（`4635e07`）：`build-installer.ps1` 在旁边记录内嵌引擎 sha256
  （`<setup>.engine.sha256`）；`publish-release.ps1` 存在该文件时强制与待发布引擎一致（缺失时 WARN）。
- **release-guide 模板默认 `-PublishNpm`**（`4635e07`）：默认 GitHub-only，npm 为显式开关；
  npm 验证项标为"仅当本次发布 npm"。
- **`--session` 审批渠道未文档化**（`4635e07`）：`docs/WHARF-APPROVAL.md` 披露其存在、风险与追溯要求。
- **doctor 不显示源码领先 tag**（`4635e07`）：新增提示（N 个提交未发布），避免把主干能力当成已发布。

> 注入验证：关掉 tag==HEAD 断言 → `release-gate-args` 必红；注释掉 `npm ci` → `ci-workflow` 必红
> （并据此修复了门禁自身的注释绕过）。`-EnvCheck` 通过；`release-docs --for-publish` 对 v0.9.0 失败、
> `--rerelease` 通过；`update-release-status` 正例成功、错版本被拒；`node test/all.js` 44/44。

### 2026-12-22 版本 V3：测试假绿与覆盖率门禁（`e37569c`）

#### Fixed
- **套件注册门禁可被注释绕过**（`e37569c`）：`docs-consistency` 的注册提取与 `test/all.js` 的 T1 隔离自检
  现在先剥离 JS 注释（新增 `test/_source.js`）再匹配。数组内注释掉的套件、注释里写的 `_isolate`
  不再被当作"已注册/已隔离"。
- **真实状态守门只看 `~/.disk-clean`**（`e37569c`）：`_home-guard` 同时快照
  `%LOCALAPPDATA%\disk-clean` 与 `%APPDATA%\disk-clean`（跳过 GUI 的 webview2 目录），
  写到应用数据目录的测试污染不再隐身；分类按根前缀归一。
- **覆盖率关键模块盲区**（`e37569c`）：`KEY_FILES` 纳入 `lib/mcp/token.js` 90、`lib/dedup.js` 80、
  `lib/recyclebin.js` 55、`lib/restore.js` 80、`lib/audit.js` 90、`bin/disk-clean.js` 50；
  `untracked` 对 `bin`/`scripts` 也递归枚举（子目录里完全未测量的文件不再从门禁消失）；
  顶部 67% 的陈旧注释改为 76%。校准与原始输出记录在 `docs/COVERAGE-BASELINE.md`。
- **死配置门禁按短键名全局匹配**（`e37569c`）：改为按父链属性访问、`.key` 属性或解构键判定；
  同名的无关标识符不再让未接线配置项被判为"已接线"。
- **`gui-smoke` 使用固定端口段**（`e37569c`）：改为 `--port 0` 并从 `DSK_SERVE_URL` 解析实际端口，
  并发运行套件时不再撞端口假红。
- **`_isolate` 清理失败完全静默**（`e37569c`）：改为在 stderr 告警，临时目录残留可见。

> 注入验证：注释掉一个已注册套件 → `docs-consistency` 必红；注释掉 `oddities` 的
> `require('./_isolate.js')` → T1 自检必红（全量 43/44）。还原后 `node test/all.js` 44/44，
> `coverage` 78.95% ≥ 76%。

### 2026-12-22 版本 V2：执行隔离语义（`86796a7`）

#### Fixed
- **serve shutdown / GUI 关窗不再硬杀 mutating 任务**（`86796a7`）：`shutdown()` 改用
  `killReadOnlySync()`（只读子进程可安全终止），并在退出前等待 `activeMutatingCount()` 归零
  （60 秒宽限，超时才兜底终止并在 stderr 留痕），不再无条件 `killActiveSync()`。
  新增只读端点 `GET /api/tasks/active`（active/mutating/readOnly）；GUI 的 `MainForm.FormClosing`
  在有在途任务时先提示确认，`Program` 在窗口关闭后等待任务完成再终止引擎进程树。
  与「mutating 任务不可硬杀」的既有承诺一致。
- **`disk_job` 契约泄漏**（`86796a7`）：`kind` 缺失提示与 `list().kinds` 改为只列只读任务
  （新增 `workerTasks.listReadOnlyKinds()`），不再暴露 clean/organize/hardlink 等 mutating 任务。
- **`lib/task-runner.js` 头注释**（`86796a7`）：与实现一致（mutating 也走子进程，但不可取消/硬杀）。

### 2026-12-22 版本 V1：P0 正确性止血（`748919d`）

#### Fixed
- **MCP `disk_dedup cmd=hardlink` 确认成功路径 `ReferenceError`**（`748919d`）：R3 把硬链接合并搬进子进程后，
  返回对象仍引用已不存在的局部变量 `results`，于是硬链接已真实建立却向客户端返回 isError（可能被误判失败并重试）。
  改为从子进程结果 `taskRes.victims` 构造 `results`。`test/mcp-protocol.js` A6 新增
  dry-run → confirm → rollback 成功路径断言（把旧行放回去必红），并顺带覆盖 rollback 成功路径。
- **`recyclebin.restore` 行为测试**（`748919d`）：`test/recyclebin.js` 新增注入 `$I/$R` 夹具的行为用例
  （成功恢复、目标已存在时改名且不覆盖、`$R` 缺失时明确失败）；只读 fallback 与非绝对路径分支依赖真实回收站，
  保留源码契约断言。

### 2026-12-22 版本 L：MFT 增量扫描缓存（USN 驱动）

#### Added
- **MFT 增量缓存**（`4e92652`）：`mftscan.scan` 默认在 `~/.disk-clean/cache/mft-<D>.cache` 维护一份经校验的 `$MFT` 记录快照，并用 USN 日志重放检查点之后的变更——只按记录号重读脏记录（runlist 随机读），再用**与全量扫描同一个** `deriveResult()` 重算。任何不确定因素都回退全量：无管理员、非 NTFS、USN 不可用、日志 ID 变化/回绕/检查点超前、快照 magic/版本/长度/校验和/结构/记录数不符、脏记录越界或读失败、记录头号不一致、变更超限。`lib/usn.js` 负责日志查询（优先 `fsutil usn queryjournal`，解析失败回退 PowerShell + 内联 C# `DeviceIoControl`；中英文措辞均按语义匹配）与 `USN_RECORD_V2` 严格解析（V3 明确拒绝，FRN 取低 48 位）；`lib/mftcache.js` 负责快照编解码（SHA-256 尾部、UTF-16LE 文件名，保证含孤立代理项的名字无损往返）、失效判定与脏记录应用。**walk 的完整扫描与 clean/organize/dedup 的任何决策都不读缓存**（`test/mft-twophase.js` 继续守门）。
- **三面 `--refresh` 与缓存模式回显**（`80e31c5`）：CLI `mftscan`/`quota`/`scan` 接受 `--refresh`，`mftscan`/`quota` 打印 `缓存: 命中/增量/全量` 行；MCP `disk_mftscan`/`disk_quota`/`disk_scan` 新增可选 `refresh` 布尔并返回 `cache` 摘要；`/api/mftscan`、`/api/quota` 透传 `refresh` 并在响应中带 `cache`；GUI 的 MFT 与配额页新增「忽略缓存（全量重扫）」勾选。
- **`test/mft-cache.js`**（`4e92652`）：在临时目录构造最小 NTFS 卷镜像（引导扇区 + `$MFT` runlist + MFT 记录），注入 `openVolume`/`readSync`/USN provider，真实跑全量→命中→增量的编排。覆盖：快照编解码往返（Unicode/孤立代理项/大 size/目录/系统记录/null 父引用）、**全量与增量逐字段相等**（新建、改大小、改名、移动目录、父目录改名、删除、记录号复用、同一变更重放幂等）、失效矩阵（损坏、日志 ID、回绕、超前、卷序列号、规则指纹、越界与错位脏记录、缓存不可写、`cache:false`）、命中路径零 `$MFT` 读取（注入读取计数）、USN V2/V3/截断解析与中英文 fsutil 输出解析。注入验证（逐条实测变红并恢复）：去掉日志 ID 校验、跳过脏记录应用、用旧结果代替重算、绕过校验和、忽略 `refresh`、去掉记录号一致性检查。

#### Fixed
- **`worker-tasks similar` 进度回调 `ReferenceError`**（`80e31c5`）：`run` 的签名漏了 `ctx`，而进度回调引用了它（每 200 张图触发一次）。现在签名是 `(args, ctx)` 并对 `ctx.progress` 做存在性保护。

#### Changed
- **覆盖率重校准**（`4e92652`）：实测 78.41%，全局阈值 75% → 76%；关键模块新增 `lib/mftcache.js` 90（实测 99.57%）、`lib/mftscan.js` 85（93.22%）、`lib/usn.js` 80（88.78%）。

> 真实环境（管理员，隔离 HOME，仅在自建 D: 临时目录造变更；本机 2.4M 条 MFT 记录实测）：
> 全量（含写快照）约 15.1–15.3s，增量约 10.9–11.4s，快照约 38.8 MB；增量与 `--refresh` 全量结果逐字段相等。
> 不写快照的全量约 12.5s，所以**首次扫描多付约 2.5–3s**。真正“命中”（零变更、完全不读 $MFT）在活跃卷上很难出现——
> 实测 11 秒内 D: 就有 17–47 条 USN 变更，因此常见路径是增量而不是命中。命中路径只读快照（校验和 + 解压结果，不读记录区）。

### 2026-12-22 版本 R：可靠性与架构（执行隔离补齐）

#### Fixed
- **不存在的扫描根假成功并覆盖报告**（`f374052`）：`engine.run --roots <不存在路径>` 此前 exit 0、0 文件，并把已有报告覆盖成全零（真实验证发现）；现在 walk 前校验所有根，任一根不存在/不可访问即 exit 1 并点名，且不写报告（`--dir` 同样校验）。`skipped` 区分 `missing`（ENOENT/ENOTDIR）与 `permission`。
- **引擎进程内并发串号**（`f374052`）：`engine-core` 是模块级状态，旧实现只靠 serve 自己的锁；现在 `run()` 在引擎层用 promise 链串行，CLI/MCP/serve/schedule 都受益。并发两个不同树的 run 不再互相覆盖 `summary.roots`/文件数。
- **`dev.js doctor` 崩溃**（`ced0b21`）：发布状态重构后 `currentVersion` 未定义导致 doctor 抛 ReferenceError；已恢复并在真实环境验证。

#### Added
- **mutating 任务子进程化 + 不可硬杀语义**（`446969e`）：`lib/worker-tasks.js` 增加 `clean`、`dedupHardlink`、`dedupRollback`、`organizeApply`、`organizeRollback`（`readOnly:false`）；`lib/task-runner.js` 对 mutating 任务不设 kill 定时器、`cancel()` 返回 false（只记录意图），只读任务仍可取消；`lib/serve.js` 的 `/api/clean`、`/api/dedup`（hardlink/rollback）、`/api/organize`（apply/rollback 的真实执行）与 `lib/mcp/tools.js` 的对应工具统一走 runner 并 await，**响应字段不变**；`schedule add/remove`、`recycle restore` 因有界/快速仍留进程内。serve shutdown 对只读任务立即终止、mutating 任务保留（不再比旧行为更差）。
- **MCP 原生进度与取消**（`446969e`）：`tools/call` 读取 `_meta.progressToken` 时按 token 节流发送标准 `notifications/progress`；处理 `notifications/cancelled`（requestId → AbortSignal，绕过队列，仅可取消的只读子任务被终止；按规范被取消请求不再回复，队列保持可用）。`similar`/MFT/配额/健康/硬链接在 worker 内写入粗粒度进度，`task-runner` 轮询并转发。
- **可注入执行器的低覆盖模块测试**（`446969e`）：`lib/restore.js` 的 `create/status` 支持 `opts.runner`，新增 `test/restore.js`（成功/非零退出/无 OK 标记/执行器异常/status 解析/隔离 HOME）；`lib/health.js` 的 `check(opts.runner)` 可注入，`safety-gates` H3 覆盖成功解析、失败不读旧 `health.json`、临时文件清理与空数据。
- **覆盖率重校准**（`446969e`）：实测 76.70%（7616/9929 行，40 文件），阈值 74%，关键模块新增 `lib/task-runner.js` 70；`docs/COVERAGE-BASELINE.md` 记录原始输出。注入验证：mutating 分支回退同步 / 后台 job 接受 mutating / 取消保护移除 / progress token 忽略 / cancelled 忽略 / 恢复 8 层上限 / restore 假成功 / health 临时文件不清理，全部变红并已恢复。

### 2026-12-22 可靠性底座 + 测量补盲（状态并发 / serve 覆盖率与契约 / GUI i18n 与错误态）

#### Added
- **`lib/statefile.js` 跨进程状态事务**（`14397d6`）：旁路锁文件（`openSync('wx')` + pid/host/nonce；存活检测/过期锁原子隔离/释放核验 nonce/同进程可重入）、Windows 重命名重试、原子 JSON 写（唯一临时文件 + fsync）、`mutateJsonSync`/`mutateJson`（CAS `expectedRev`、`skip`、`DELETE`）。接入 `audit`（追加/轮转同锁 + 原子写）、`config`（`updateKey`/`reset`；损坏 JSON 拒绝覆盖）、`dedup-map`（锁内追加/新增 `removeDedupEntries`，三面回滚统一；修复 serve 用旧快照覆盖并发新增）、`organize`（apply/fixShortcuts 持锁 + rollback 锁内核对 `batchDigest`）、`health`（历史锁内节流；每次检查唯一 ps1/输出文件并原子发布 `health.json`）、`report`（归档选名/发布/裁剪同目录锁，不再暴露半截 gzip）、`schedule`（同名 add/remove 互斥 + 原子写）。新增 `lib/health.js` 稳定 `gradeCode`（healthy/notice/warning/danger，保留 `level`）。
- **状态并发回归套件**（`14397d6`）：`test/statefile.js` + `test/_statefile-worker.js`（10 组断言：原子写/CAS/重入/锁超时/死进程过期锁接管/4 进程×15 次自增无丢更新/并发 CLI `config set`/损坏配置保护/并发 dedup-map+audit+health-history+report.archive）。注入验证：去掉 `mutateJsonSync` 的锁后并发自增 60→14 必红；去掉损坏保护后 `updateKey` 覆写必红。
- **serve 覆盖率与 HTTP 契约**（`8095e14`）：`test/serve-integration.js` 与 `test/serve-routes-golden.js` 改为进程内 `start({port:0, handleSignals:false})` + `server.close()`，`lib/serve.js` 进入覆盖率（82.75%）并从 `NOT_MEASURED_ALLOW` 移除；整体 73.84%（6460/8749 行，40 文件），阈值 71% / 每文件 25% / 关键模块新增 serve 75、statefile 70。`serve` 修复 `spawnScanJob` 非 SEA 入口不再用 `process.argv[1]`；`Host` 缺失/伪造 403；路由声明 `methods`（不符 405 + Allow，`/api/quota` 回归 POST）；token 改 sha256 + `timingSafeEqual`；`requireBody` 非对象 400；`/api/recycle/list` 精确匹配；`/api/recycle/restore` dry-run 同样校验本工具清理集合；`apiConfig`/`apiDedup` 走新状态 API。新增 405/Host/畸形 body/静态错误/归档穿越/clean dry-run/organize plan+apply dry-run/config reset/非管理员 403 等测试。
- **GUI 全量 i18n + 可访问性/错误态**（`a25018c`）：`gui/web/core.js` 双语字典增至 333 对 key（`t()` 支持 `{var}` 占位）；`applyI18n` 支持 `data-i18n-title`/`data-i18n-aria-label`；语言切换重绘当前报告。全部 view/home/ui-kit 文案迁移（`ui-kit` 健康卡按 `gradeCode` 取文案，去除英文硬编码）；audit/config/schedule/organize/dedup/quota 加载与操作失败改为 `role="alert"` 内联错误 + 重试/持久提示，异步操作 pending 禁用；表单/计划勾选补可访问名称；报告 Tab 增加 `tabpanel`/`aria-controls`/`aria-labelledby`/方向键切换，导航 `aria-current`，回收站恢复勾选/列表带 label。新增 `test/gui-i18n.js`（字典键一致、引用 key 存在、JS/HTML 无硬编码中文、UIKit 无硬编码英文）；`test/gui-smoke.js` 增补静态回归锁。注入验证：删 `audit.loading` → gate 红；view 写回中文 → gate 红；删 `role=alert` → smoke 红。

### 2026-12-22 V1 — 执行隔离与长任务（T-03，`549c245`）

#### Added
- **只读长任务子进程化**（`549c245`）：新增 `lib/worker-tasks.js`（静态 allowlist：`similar`/`mftscan`/`quota`/`healthCheck`/`dedupScan`，不登记 mutating 任务）与 `lib/task-runner.js`（source/SEA 自调用前缀、唯一 request/result/progress/cancel 临时文件、超时/取消/清理、内存 `TaskRegistry`）；`bin/disk-clean.js` 新增 `--internal-task` 早退入口（未知任务 exit 2、结果写 result 文件、stdout 只留一行 JSON）。
- **serve/MCP 接线**：`/api/similar`、`/api/mftscan`、`/api/quota`、`/api/health-check` 与 `/api/dedup` 扫描阶段改为 `await runTask(...)` 子进程执行，响应形状不变；事件循环在任务期间仍响应 `/api/health`；serve shutdown 清理只读子进程。MCP 既有 `disk_health`/`disk_quota`/`disk_mftscan`/`disk_similar_images` 走同一 runner；新增第 16 个工具 `disk_job`（`start/status/cancel/list`，仅只读 kind，并发上限 1，stdin 关闭时取消后台任务）。`lib/quota.js` 的 `analyze(drive, opts)` 透传 `shouldCancel`。
- **测试**：新增 `test/task-runner.js`（8 组断言：只读 allowlist/原型键拒绝、worker 协议/未知任务 exit 2、similar/dedupScan 往返、错误传播、超时、取消、TaskRegistry 生命周期）；`test/serve-integration.js` 加 40×900² PNG 夹具的响应性测试（子进程任务运行中 `/api/health` 先返回且 <1s）；`test/mcp-protocol.js` 加 `disk_job` 契约与子进程工具往返；README/能力矩阵同步（16 MCP 工具、35 套件；`docs/RELEASE-PLAYBOOK` 补执行隔离说明）。注入验证：禁用 `--internal-task` → worker 测试红；serve similar 改回同步 → 响应性测试红；任务表允许原型键 → 测试红；禁用 `TaskRegistry.cancel` → 测试红（均已恢复）。

### 2026-12-22 V2 — GUI 真实浏览器 E2E 与可访问性（T-07，`81fd120`）

#### Added
- **零依赖 CDP 辅助 + 真实浏览器 E2E**（`81fd120`）：`test/_cdp.js`（net 自写 RFC6455 WebSocket、Edge/Chrome 发现、`DevToolsActivePort`/`/json/list`、`Fetch` stub、真实鼠标/键盘、`Emulation` 高 DPI 视口、AX 树；找不到浏览器时明确失败不静默跳过）；`test/gui-e2e.js` 覆盖启动真实 `/api/report`、语言切换/刷新、盘符键盘+扫描确认、清理确认与回收站不可逆门禁（未勾选 `#rbConfirm` 时确认按钮禁用、不发 `dryRun:false`）、整理 0 勾选不执行、去重/相似错误内联、报告历史与焦点恢复、960×640@2x 布局与 dialog AX 语义，并断言全程无未捕获/console 错误。注册进 `test/all.js`（36 套件 / 38 项检查）；README 与 `docs/RELEASE-PLAYBOOK` 同步。
- **可访问性/交互前置修复**（`81fd120`）：模态框打开时 `#app` inert + `aria-hidden` + 背景滚动锁；关闭统一 `closeModal()`（清 inert/恢复焦点，支持回调内打开下一个模态框）；危险/不可逆模态框初始焦点在「取消」；回收站二次确认未勾选前 `#modalOk` 禁用；`#liveStatus` 持久 live region + 扫描阶段公告（进度文本 `aria-live=off`，不再每 900ms 刷屏）；导航/报告 Tab 加 `aria-label` 与装饰图标 `aria-hidden`；tabpanel 可聚焦；通用 `:focus-visible` 与 ≥24px 点击目标；首页清理按钮去掉固定 1500ms 复位定时器；`app.manifest` 声明 PerMonitorV2 DPI awareness；清理/整理/去重/相似按钮补 `data-*` 测试锚点。注入验证：去掉 inert / 危险焦点改回确认 / 去掉回收站确认禁用 / 指定不存在浏览器 → E2E 或 smoke 必红（均已恢复）。

### 2026-12-22 V3 — Windows 深度与系统证据（T-04/T-05/T-06/T-08/T-11/T-12，`b7c683a`）

#### Fixed
- **T-04 MFT 路径与基准**（`b7c683a`）：`topFiles[].path` 改为完整 `<drive>\<路径>`（新增导出 `topFilePath`，保留 `name`）；`scripts/bench-scan.js` 增加峰值 RSS、walk/MFT 文件数与字节差%、`topFilesPathOk`/样例、`--cancel` 取消验证与证据说明；`test/mft-twophase.js` 增加 `topFilePath`/源码完整路径/基准字段回归。
- **T-05/T-06 回收站严格解析**（`b7c683a`）：`parseIFile` 严格区分 v1/v2（v2 校验 `pathLen`@24 + `28+pathLen*2<=len`，允许尾部 NUL 填充；拒绝未知版本、截断、负/超安全整数 size、非 NUL 尾垃圾、相对路径、嵌入 NUL）；支持盘符/UNC/`\\?\`/CJK/长路径；Shell fallback 改用 `ExtendedProperty('System.Recycle.DeletedFrom'/'DateDeleted'/'Size')` + JSON，解析不到绝对原路径的条目标 `restorable:false`/只读原因；`restore()` 拒绝不可恢复或非绝对路径条目（不再猜 basename）。新增 `test/recyclebin.js`（5 组断言：v2/v1、畸形拒绝、fallback JSON、restore 源码契约）。
- **T-08 配置/审计**（`b7c683a`）：新增 `config.loadWithStatus`（`{config,exists,parseError,warning}`；`load` 兼容不变），CLI `config show` 输出损坏警告、serve `GET /api/config` 与 MCP `disk_config get` 返回 `warning`；审计轮转阈值按 `auditLines` 动态缩放（`max(1KB,min(512KB,limit*256))`，`auditLines=10` 不再等 512KB），保留至少 1 行并继续原子写/锁。
- **T-11 CLI 确认模型/默认值**（`b7c683a`）：`fix-shortcuts` 默认只预览（`--yes` 才执行，预览不写 map/审计/不改快捷方式）；`schedule remove` 默认预览（`--yes` 才调 schtasks/删配置），`schedule.remove` 支持注入 runner 便于隔离测试；`mftscan`/`quota` 未指定盘符时明确提示默认 `D:`/`C:`；help/README 同步。
- **T-12 相似图片上限**（`b7c683a`）：新增 `maxFileBytes`（默认 64MB）/`maxPixels`（默认 40MP），stat 超限 `skipped.tooLarge`、PNG IHDR/JPEG SOF 头部尺寸预检超限 `skipped.tooManyPixels`（不分配解码缓冲）；已知未支持扩展（webp/gif/bmp/tif/heic 等）计入 `skipped.unsupportedFormat`；选项贯通 CLI `--max-file-bytes/--max-pixels`、`/api/similar` 校验与响应、MCP schema、worker 任务与测试（`hashDimensions` 单测 + 上限/格式测试）。

### 2026-12-22 V4 — 发布工具链与文档固化（T-10/T-13/T-14 + 文档债，`946efc3`）

#### Fixed
- **`sync-winget` 非原子写**（`946efc3`）：三份清单先在内存改完并按 `check()` 同一套规则校验，再逐个同目录临时文件 + fsync + rename 写入；任一失败回滚已写文件；写后重读并再次一致性校验（防混合版本/半写）。测试新增注入写失败回滚与写后自检失败回滚。
- **`release-docs` fail-closed**（`946efc3`）：`guideFreshness` 默认严格模式——浅克隆、git 探测/计数/日志失败、指南缺失或不可解析都返回 `ok:false`（`SHALLOW`/`GIT_FAILED`/`GIT_COUNT_FAILED`/`GIT_LOG_FAILED`/`PARSE`），仅显式 `DSK_ALLOW_SHALLOW_GIT=1` 时本地降级；新增 `node scripts/release-docs.js --check-guide <ver>` CLI，接入 `dev.js verify` 硬门禁与 `publish-release.ps1` 发布前置检查；`docs-consistency` I3 默认对浅克隆/git 失败硬失败；`test/release-gate-args.js` 静态锁定门禁调用位置与失败退出。

#### Added
- **发布状态单一机读源**（`946efc3`）：`docs/RELEASE-STATUS.json` + `lib/release-status.js`（加载/校验/`guidePending`/摘要），记录 GitHub v0.9.0（tag/commit/日期/引擎与安装器 sha256）、npm 0.7.1（落后）、WinGet 0.9.0（待提 PR）。`docs-consistency` C5b 交叉校验指南头部 tag/commit/sha256；`dev.js doctor`、`sync-winget` 待发布判定、`test/winget-manifest.js` 均改读该源（失败才回退旧文本）；篡改版本/哈希/缺 commit 必红。
- **文档状态块与相对链接门禁**（`946efc3`）：全部 `docs/*.md` 顶部统一 `> 文档状态：现行|版本快照|历史归档|示例 ｜ 最后校验 YYYY-MM-DD`，`docs-consistency` K 守门；新增 Markdown `[]()`/`![]()` 相对链接与图片死链检查（L，跳过代码块/外链/锚点）；docs 索引 J 扩展到版本快照并要求列出 Release Notes/指南；`.gitignore` 增加 `logs/`（M）。
- **`fmtBytes` 单源**（`946efc3`）：新增 `lib/format.js`，替换 `organize`/`reporthtml`/`drives`/`mcp/tools`/`clean`/`bin/disk-clean`/`bench-scan` 的 7 份副本（行为保持）；`safety-gates` H2 覆盖 0/负数/字节/KB/MB/TB 并静态禁止新增副本。
- **MCP 分页**（`946efc3`）：`disk_audit`、`disk_recycle list`、`disk_mftscan`、`disk_similar_images` 增加 `offset`/`limit`/`total`/`nextOffset`（保留原字段与默认首页；recycle 条目带 `restorable`/`reason`）。`test/mcp-protocol.js` A14 覆盖倒序翻页无重无漏、末页 `nextOffset=null`、相似组翻页覆盖全部组。
- **本地构建残留提示**（`946efc3`）：`dev.js doctor` 只读列出旧版本安装器与 `.dsk-*` 残留并给人工清理建议，不自动删除。

### 2026-12-22 功能版本 F（`99314b6`）

#### Added
- **跨卷重复报告（只读）**（`99314b6`）：`dedup.summarizeVolumes` 为每组标注 `volumes`/`crossVolume`/`saveBytes`；`scan` 新增 `crossVolumeGroups`/`crossVolumeBytes`/`sameVolumeSaveBytes`（`totalSaveBytes` 仍为理论可省）；`validateGroupForHardlink` 对跨卷组明确拒绝（不再依赖底层 EXDEV）。CLI、serve `/api/dedup`、MCP `disk_dedup scan` 与 GUI 去重/重复文件表均展示“跨卷仅报告”。新 `test/dedup-cross-volume.js`（合成 C:/D:、真实同卷、跨卷拒绝）。
- **问题文件小工具集（只读）**（`99314b6`）：新 `lib/oddities.js`（空文件、不可读文件带错误码、失效符号链接/junction；`lstat` 不跟随、逐路径过 guard、跳过受保护/云同步、不读文件内容、上限与去重、`.gitkeep/.lock` 默认排除）；三面入口：CLI `oddities [roots...]`、MCP `disk_oddities`、serve `POST /api/oddities`、GUI「问题文件」Tab（只读，无删除按钮）；`test/oddities.js` + GUI E2E 流程。
- **分类小修（T6 收尾）**（`99314b6`）：`uncategorizedTop` 条目增加 `count`/`share`（Top N 常量化），Markdown 未分类表增加文件数与占比列；补安全扩展名（tcl/pyi/pyx、mka/m4b/ogv、chm、ndf/ibd、qcow2/vmem/vmsn/vmsd、`'regtrans-ms'`），刻意不加 wim/字体/asar/歧义扩展名；`category-coverage` 重复键正则覆盖带连字符引号键并断言值非空且非「其他」；`engine-smoke` 固化“未知扩展名在 %TEMP% 下由目录语境归为应用数据”。
- **CLI 英文输出**（`99314b6`）：`lib/i18n.js` 增加以中文原文为键的 `CLI_EN` 目录（266 条）与 `cliText()`；`bin/disk-clean.js` 全部自有文案（help、错误、各命令输出）改走 `L()`，`--lang en` 切换，默认中文逐字节不变（保留行首缩进）；新 `test/cli-i18n.js` 门禁（L 键与字典双向一致、无重复/死条目/空值、注释与 L() 外无中文字面量、help/drives 中英实测）。如实边界：`lib/*` 内部产生的部分提示与分类名仍为中文，README 已写明。

### 2026-12-21 复盘整改（`edf34e3`）

### Fixed
- **覆盖率统计器假绿**（`edf34e3`）：旧 `scripts/coverage.js` 直接并集所有 `count>0` 的 V8 range（模块
  包装函数 `count=1` 覆盖整份文件）且按 UTF-8 字节/固定 `+1` 算行偏移（V8 为 UTF-16、仓库 CRLF）；
  修正为最内层 range 判定 + 正确行偏移。真实覆盖率 69.09%（5309/7684，34 套件），阈值从失效的 81%
  重校准为 67% / 每文件 25% / 关键模块 55/80/90/70/55；`docs/COVERAGE-BASELINE.md` 已重写并标明旧值作废。
- **guard 路径归一化绕过**（`edf34e3`）：`C:/Windows/...`、`C:\Temp\..\Users\...`、8.3 短名/junction
  可绕过受保护路径/扫描根判定；`normalizeLexical` + `protectedHits` + `checkDestructivePath` 词法与
  canonical realpath 双层检查（未削弱任何安全规则），`disk_safety_check` 同步复用。
- **organize 绕过 OneDrive 云同步**（`edf34e3`）：候选/plan/apply/rollback/引擎 `--organize` 全部接入
  `checkDestructivePath`；`apply` 0 成功返回 `ok:false`、部分失败标 `partial`。
- **MCP hardlink 信任自造 groups**（`edf34e3`）：硬链接前校验存在/普通文件/同大小/≤32MB/全量
  SHA-256 一致；MCP dry-run 即拒绝不合法组；备份恢复不删唯一原件；rollback 合并当前 map 不丢新增记录。
- **MCP `disk_scan` 空 roots 覆盖报告**（`edf34e3`）：引擎空 roots 返回 exit 1 不写报告；MCP 省略 roots
  回退本地盘并规范化盘符根；报告写入失败返回非零退出码并透出 `reportWriteError`。
- **取消链路**（`edf34e3`）：新增 `--cancel-file` 协作取消 → `status:'cancelled'` 部分报告 exit 3；
  serve 10 秒兜底 kill；scan 错误改从 stdout JSON 提取原因；job 淘汰只删已完成任务。
- **三面候选提取漂移**（`edf34e3`）：`clean.pathsFromReport` 单源（过滤受保护/OneDrive/扫描根、去重、
  上限 500），CLI junk-temp 不再忽略 suggestion paths，MCP 不再因 `C:\Windows\Temp` 整批拒绝。
- **CLI 参数解析**（`edf34e3`）：新增 `lib/cli-args.js` 显式布尔/值表，修 `--yes/--dry-run/--json/--no-mft`
  吞位置参数、`dedup --dry-run`/`-y` 失效；新增 `recycle list|restore` 命令；`report <文件名>` 可查归档。
- **阈值/确认/审计/状态写入**（`edf34e3`）：>32MB 重复组标 approx 且不进 clean 候选；`health.check`
  失败不读旧结果；`quota.aggregate` 不再父子重复计费/前缀误命中；`report.archive` `wx` 占位 + 排序
  修正 + keep=0；`config.save`/报告/健康历史/定时配置原子写；schedule 注册失败回滚配置；CLI/GUI
  dedup 审计与逐组落盘；`clean` 路径清单改 UTF-8 临时文件（不再内联超长命令行）+ 每项 try/catch；
  清空回收站 fail-closed + 真实数量二次确认；回收站空 fallback 不跑 PowerShell。
- **GUI 误报/误操作/XSS/可访问性**（`edf34e3`）：回收站清空独立不可逆确认（不再默认还原点）；清理
  partial/预览金额正确显示；整理页 0 勾选不再回退整份计划；主页逐组硬链接真实执行且只合并该组、
  正确渲染路径（修 `[object Object]`）；报告 roots/note 转义；报告历史 UI（`/api/reports` 可达）；
  模态框 dialog/Esc/焦点管理、盘符卡片键盘操作、toast/进度 live region、危险按钮对比度、配额页盘符选择、
  健康页 force 刷新、定时任务删除确认；C# 日志对 `--token`/`DSK_SERVE_TOKEN` 脱敏。

### Added
- `lib/cli-args.js`（CLI 参数解析单测在 `test/cli-and-config.js` T14）。
- CLI `recycle list / restore <key...>`（能力矩阵 #6 修复）、GUI 报告历史入口、`view-similar` i18n 范围标签。
- 门禁：CI 必需步骤与全部 `uses` 40 位 SHA（`ci-workflow`）、发布后状态 C5 与 docs 索引登记 J
  （`docs-consistency`）、GUI 模块全集与交互静态锁（`gui-smoke`）、WinGet 清单与已发布指南 SHA/URL 交叉
  （`winget-manifest`）、覆盖率算法单测 G5 与路径归一化/云同步/配额/硬链接内容 G1–G7（`safety-gates`）。

### Changed
- 文档发布状态与覆盖修正：`README*`（Option C npm 0.7.1 警告、GUI 双语措辞精确化）、`RELEASE_NOTES-v0.9.0`、
  `release-guide-v0.9.0`（发布后实际执行回填）、`docs/README`（现行/快照分离）、`AGENTS`、`ROADMAP`、
  `CONTRIBUTING`、`RELEASE-PLAYBOOK`（9 Tab/取消机制/发布后 WinGet+npm 收尾）、`WHARF-APPROVAL`（v0.9.0
  看板证据）、`installer/winget/README`、`skills/release-sop`、`skills/gui-development`、`COVERAGE-BASELINE`。
- 新增 `docs/RETROSPECTIVE-2026-12-21-POST-RELEASE.md` 并登记进 docs 索引。

## [0.9.0] - 2026-12-21

> v0.9.0 已于 2026-12-21 发布 GitHub Release（tag `v0.9.0` → `5af7f1a`，6 资产；npm 渠道仍为 0.7.1）。
> 本节包含 2026-12-12 主体提交，以及 `181fbf4` 之后的发布前整改与 2026-12-21 复盘/发布收口提交
>（全部随 v0.9.0 一并交付）。

### 2026-12-16 发布前整改（`181fbf4` 之后 11 个提交）

#### Fixed
- **dedup 回滚记录逐组持久化**（`57fde60`）：CLI/MCP 硬链接合并在每组成功后立即写入
  `dedup-map.json`（`hardlinkGroupsPersisting`），中途崩溃不再留下无回滚记录的硬链接；
  CLI 同时记录真实 keep/size，回滚可直接从保留副本复制。
- **MCP E2E 对齐两阶段 token 契约**（`214bf09`）：dry-run 取 token 后原样回传执行，新增
  无 token / 篡改 paths / 复用 token 负例；无参数时自建隔离测试树。
- **doctor 分渠道报告发布状态**（`5450b66`）：GitHub Release 与 npm 分别显示已发布/未发布/落后。
- **门禁盲区四修**（`f192e5a`）：dev verify 改用 `scripts/check-syntax.js`；相似图片文件根
  与目录遍历共用准入检查；organize rollback token 绑定批次摘要；coverage 未采集文件 fail-closed。
- **P2 边界加固**（`a17cbf0`）：token 过期清理与单会话上限 100；报告指纹改内容 sha256；
  config set 只接受已声明标量叶子并拒绝原型键；similar 阈值 clamp 到 7；MFT 取消逻辑可测；
  scan 的 dsk-progress 临时文件清理；drives 统一 `parseDrive`。
- **构建链 fail-closed**（`f83bb42`、`22bb374`、`452b867`）：installer 缺 setup 即失败；
  build-bundle 强制 `--commit`；build-sea 断言 Node 版本；CI 增加 concurrency / timeout 并上传
  覆盖率摘要；`build-sea.ps1` 与 `build-installer.ps1` 恢复全 ASCII。
- **Dependabot 分组与 CLI 命令全覆盖分级**（`5e9687f`）：CodeQL Actions 合并升级；
  wharf 清单与文档补齐 `similar` 等命令。
- **文档修正与门禁扩展**（`de8bc9d`）：README 中英文补 v0.9.0 段落与真实 npm 状态、
  依赖白名单；新增 SECURITY.md；重写两个 skills；docs-consistency 扩展计数/依赖/旧表述检查。
- **发布指南标注未发布状态**（`4d19589`）：当时 v0.9.0 已提交、仍在等待发布（后于 12-21 发布），token 当时失效。

### 2026-12-21 综合复盘整改

#### Fixed
- **`scripts/mcp-e2e.js` 失败路径清理**（`15ed1a4`）：`.catch` 的 `process.exit(1)` 会跳过 Promise `.finally`，
  曾在仓库根留下 `.dsk-e2e-*` 与临时 HOME；清理改挂 `process.on('exit')`，并新增
  `test/e2e-cleanup.js` 守住失败路径（注入验证：去掉 exit 钩子必红）。
- **`lib/mcp/server.js` stdin 关闭不再打断在途调用**：`close` 事件先等已入队的
  `tools/call` 完成再退出（旧实现直接结束进程，慢工具会丢响应/被半途打断）；
  `test/mcp-protocol.js` 新增 B2（注入验证：换回直接退出必红）。
- **`lib/audit.js` 的 `writeJson` 改原子写**（同目录临时文件 + rename）：dedup-map 现按组落盘，
  半截 JSON 会让回滚记录静默全丢；`test/safety-gates.js` B3 新增原子写断言（注入验证必红）。
- **README 发布状态事实错误**（中英）：原文称可从 Releases 的 exe 获取 v0.9.0 能力，
  但当时最新 Release 仍是 v0.8.1、v0.9.0 还没有 tag；改为说明需从源码构建。
- **README 方向指针过期**（中英）：不再指向不存在的 ROADMAP §18 后继章节，改指 DIRECTION-REVIEW。
- **CAPABILITY-MATRIX 矛盾**：§2 删掉“GUI 没有报告历史”（§1 已有 `/api/reports`、§3 已记已修）；
  §1「系统还原点」GUI 列补上实际存在的 `/api/clean`、`/api/organize`；
  「相似图片」GUI 缺失登记为 §3 当前未修复项并给出说明。
- **RELEASE-PLAYBOOK 旧表述**：GUI manifest 改为 `asInvoker`（不再写 UAC 提权 /
  requireAdministrator），修正“8 个工具”的过期数量描述。

#### Changed
- **门禁补齐**：
  - `test/capability-matrix.js`：新增 §2 散文与 §1 矩阵的反向一致性断言，以及“每个 `—`
    空单元格必须在 §2（有理由差异）或 §3（待办欠债）被点名解释”的断言。
  - `test/docs-consistency.js`：新增 README 发布状态（发布指南标“待发布”时不得声称
    Releases 提供当前版本能力）、DIRECTION-REVIEW 指针与 PLAYBOOK asInvoker 断言。
  - `test/ps1-ascii.js`（新增）：把 .ps1 全 ASCII 铁律放进 `node test/all.js`（此前只在
    `dev verify` 里，12-16 两次违反都没被提交前门禁拦住）。
  - `.github/workflows/build.yml`：新增源码形态 MCP E2E 步骤（此前只在本地 dev verify 跑，
    v0.9.0 契约变更因此长期未被发现）。
  - `test/release-env.js`：不再硬编码 0.8.1，改读 `lib/version.js` 的 `VERSION`。
- 复盘批次全量套件增至 33/33（新增 2 个套件），覆盖率当时记录 84.11%（阈值 81%；**该数值基于有缺陷的统计器，已作废**，见 [Unreleased]）；
  `scripts/coverage.js` 的 `NOT_MEASURED_ALLOW` 移除过期条目 `scripts/mcp-e2e.js`
  （新测试以子进程运行它，已进入采集，过期登记按门禁规则报错后清理）。

### 2026-12-21 发布收口与 P0 工程

#### Added
- **GUI 相似图片视图与 `POST /api/similar`**（`ddd2223`）：只读端点，roots 缺省复用最近报告范围、绝不默认全盘，
  groups 默认上限 50/最大 200；新增高级页「相似图片」Tab（阈值 0–7、加载/空/错误/截断态、只读提示），
  相似组携带每文件 `bytes` 与 `totalBytes`；关闭能力矩阵 §3 唯一未修欠债。
- **WinGet 清单工具链**（`705e11f`）：新增 `scripts/sync-winget.js`（发布后用一条命令同步
  `PackageVersion`/`ReleaseDate`/`InstallerUrl`/`InstallerSha256`，`--check` 校验三份清单内部一致与
  `--allow-pending` 待发布语义）与 `test/winget-manifest.js`（套件 31→32，总数 34/34）；
  `installer/winget/README.md` 写明 0.9.0 发布后步骤与 `microsoft/winget-pkgs` PR 路径；
  发布后清单已同步到 0.9.0（`60a837c`）并通过 `winget validate`；`microsoft/winget-pkgs` PR 尚未提交。

#### Changed
- **MFT 概览预扫默认化**（`1acea6c`）：单盘符根扫描不再要求 `--suggest` 即默认尝试 MFT 概览（失败/无权限/非 NTFS
  自动降级）；新增配置 `scan.mftPrepass`（默认 true），`--no-mft` / MCP `mft:false` / GUI 复选框均可关闭；
  CLI 修复 `--no-*` 开关吞根路径；MCP `disk_scan` 单独返回 `mftOverview`/`mftSkippedReason`（绝不混入决策字段）；
  `/api/config` 改用 `configLib.setKey`（布尔不再存成字符串、拒绝原型键）。
- **发布文档门禁**（`87ff821`）：新增 `scripts/release-docs.js`；`docs-consistency` 检查当前版本范围内的
  `feat`/`fix` 提交短 hash 是否出现在待发布文本（支持提交正文 `Changelog: none` 豁免）；`dev.js doctor`
  增加「发布指南新鲜度」软警告；`release-guide` 输出「生成基线」；CI checkout 改 `fetch-depth: 0`。
- **CI 构建证明**（`b1c87c8`）：tag push / workflow_dispatch 对 CI 构建的 `dist/disk-clean-win-x64.exe`
  生成 `actions/attest-build-provenance`（pin 到 v4.2.2）；范围限制已写明：发布脚本上传的本机产物
  字节不同，attestation 只覆盖 CI 产物（不声称覆盖 Release 资产）。

> 主题：**AI 接入从"命令封装"变成"可审计的两阶段代理协议"，并补上相似图片检测。**
> 本版有一个 breaking change：MCP 破坏性工具执行必须携带 dry-run 签发的一次性
> `confirmToken`。这也是第一个带运行期依赖的版本（纯 JS 图片解码）。

### Added
- **MCP 两阶段确认 token**（`lib/mcp/token.js`）：dry-run 签发，绑定工具、动作、
  规范化后的 type/paths、最近报告的指纹与会话；10 分钟过期、成功即作废。
  `disk_clean`、`disk_organize`（apply/rollback）、`disk_dedup`（hardlink/rollback）
  执行时必须携带它，且执行的是 token 里记录的内容，不是调用方新传的参数。
- **MCP 会话上下文**：每个连接一个 session（`lib/mcp/server.js`），token 不跨连接。
- **渐进式返回**：`disk_report` 的数组 section 支持 `offset`，返回 `total` / `nextOffset`；
  `disk_scan` 返回分页指引。工具描述仍是同步协议，不含流式进度。
- **相似图片检测**：`disk-clean similar [roots...]` 与 MCP `disk_similar_images`（只读）。
  dHash 感知哈希 + 8 段索引预筛 + 并查集分组，支持 JPEG/PNG；相似 ≠ 完全相同，不删除文件。
- **`npm run bench`**：同一根目录下对比 walk 与 MFT 的耗时（环境相关，不纳入 CI）。
- `package.json` 的 `exports` map：`.`, `./rules`, `./guard`, `./mcp/server`, `./mcp/tools`。
- `zizmor` workflow 与 `dependabot.yml`；`doctor` 增加"新版本可用"只读提示。

### Changed
- **运行期依赖从 0 变为 2 个纯 JS 包**（`jpeg-js`、`pngjs`）。CI 的"零依赖"断言改为
  白名单断言；README、CAPABILITY-MATRIX 与 package 描述的声明同步。
- MCP 工具数 14 → 15（新增 `disk_similar_images`）。
- Actions 全部 pin 到 commit SHA（checkout 同时 `persist-credentials: false`，
  setup-node 关闭 package cache）；依赖更新交给 dependabot（7 天冷却）。
- wharf 风险分级：普通 `dedup` 也按 destructive 处理（前缀匹配下
  `dedup <root> --hardlink` 会落到基础条目）；已向上游提交改进请求。

### Fixed
- **`publish-release.ps1` 的审批门禁参数从未被赋值**：`Write-Output ... $gateArgs = @(...)`
  粘连成一行后，PowerShell 把赋值当成 Write-Output 的参数；本地与码头两条审批路径都无法
  通过门禁（错误信息还误报成"没有审批"）。新增 `release-gate-args` 回归测试。
- **MFT 预扫不响应取消**：SIGTERM 后同步读取循环仍会读完整个盘。现在 runlist 与顺序读
  循环都检查取消，并与 walk 走同一条 CANCELLED 出口。
- walk 进度补上 `phase: 'walk'`，两个阶段之间不再字段跳变。
- 覆盖率门禁增加每文件底线与关键模块阈值，并接入 CI（此前只在 wharf 链里跑）。
- CI 语法检查与本地 `npm run check` 合并为发现式脚本（`scripts/check-syntax.js`），
  配置文件的悬空引用由 `test/repo-refs.js` 守住。

## [0.8.1] - 2026-12-07

> 主题：**发布审批接入码头看板**。原来只能命令行手工签发，现在看板「通过并执行」
> 也能驱动同一个发布脚本；两层门禁都保留。

### Added
- `scripts/approval.js check --wharf-approval <path>`：接受码头（wharf）看板签发的审批。
  校验版本一致（`v` 前缀归一）、`confirmed:true`、批准人、30 分钟 TTL、**commit == 当前 HEAD**；
  码头审批若带 `artifacts` 则逐件比对 sha256。**强度差异如实标注**：码头 release 审批通常
  不带 artifacts，因此是 commit 级绑定，字节级由 `scripts/fingerprint.js` 补上。
- `wharf.project.json` 的 `providers.release`：看板/CLI 可调用 `publish-release.ps1`
  （`{version}` 位置参数 + `-ApprovalFile {approvalFile}`）。
- `wharf.project.json` 的 `commands[]` 风险分级：只读命令不再按 write 处理
  （`scan`/`health`/`doctor` 等为 read，`clean` 等为 destructive）。
- `docs/WHARF-APPROVAL.md`：两种签发方式各自证明什么。

### Changed
- `scripts/publish-release.ps1` 新增 `-ApprovalFile <path>` 参数并转交给第 0 步门禁；
  门禁本身不变（仍无 `--yes` / `--force` / `--skip-approval`）。版本参数接受 `v` 前缀。
- `test/approval-gate.js` 增加 6 项码头审批断言（共 27 项）。

## [0.8.0] - 2026-12-07（未单独发布，内容并入 0.8.1）

> 主题：**修掉三个真实使用中暴露的缺陷，并把 GUI 前端拆成可维护的模块**。缺陷来源是一次
> 真机 C 盘全盘扫描（在 v0.7.2 发布 60 天后）与一轮项目棱镜审查 —— 两个 P0 都带着
> v0.7.0/v0.7.1/v0.7.2 三个版本发出去过。本版同时完成 `PLAN-v0.7.md` §3 登记过的
> `gui/web/app.js` 拆分。

### Fixed
- **`organize plan` 自 v0.7.0 起 100% 崩溃**（`ReferenceError: BS is not defined`）：
  f4e7ef3 删掉了 `lib/organize.js` 里的 `const BS`，但 `plan()` 的两处 dst 拼接仍在引用。
  只要计划非空就抛异常，CLI / MCP / GUI 三条入口全部受影响。
  测试没抓到是因为 A11 用的是空计划报告（提前 return），organize-safety 又只测引擎层。
- **扫描器跟随 NTFS 联接点，导致用户文件路径被整体错标**：`C:\Documents and Settings`
  （junction → `C:\Users`）按字母序先被访问并占用 realpath 去重，真正的 `C:\Users` 随后被判成
  cycle 跳过。实测报告里 1422 处文件路径全标成 `C:\Documents and Settings\...`（`C:\Users`
  出现 0 次），且该联接点被列为「可整理的散落目录」标称 304 GB —— 照做会去 rename 系统联接点。
  现在 reparse point 一律不进入遍历，单独计入 `skipped.junction`。
- **`health` 读写错误永远显示 `undefined`**：CLI 读 `d.readErr`/`d.writeErr`，而
  `lib/health.js` 产出的是 `readErrCorr/readErrUncorr/writeErrCorr/writeErrUncorr`。
  字段不存在 → `!== null` 恒真 → 打印 undefined，真正的不可纠正错误计数被吞掉。
- **`/api/health-check` 等管理员路由每次都 spawn 一次 `net session`**：
  `let adminCache = null` 声明在 `handleApi` 函数体内，每次请求都重新声明，缓存从未命中。
  已提到模块级（进程权限在生命周期内不变）。GUI 连点刷新时这条有可感卡顿。

### Changed
- **`gui/web/app.js` 拆分**（1155 行单文件 → 13 个模块）：`core.js`（共享状态 `DC.state`、
  工具、i18n、导航）、`home-scan.js`、`home-report.js`、8 个 `view-*.js`、`boot.js`。
  沿用 `ui-kit.js` 的 IIFE 范式，每个文件只挂 `window.DC.*`；共享状态只有一份
  （`lastScanRoots` / `lastDrives` / `selectedDrives` / `modalCb` 此前分散在 5 处读写，
  拆成多份副本会让跨 Tab 功能静默失效）。`index.html` 按依赖顺序引入，
  `package.json` 的 `check` 与 `test/gui-smoke.js` 的静态资源列表同步覆盖全部新文件。
  浏览器逐 Tab 冒烟（8 个高级页 + 4 个报告子 Tab + 中英切换 + 全选）无运行时错误。
- **MCP 工具数文档修正**：`README.md`、`README.zh-CN.md`、`docs/CAPABILITY-MATRIX.md`
  仍写「12 个工具」，实际在两个决策级只读工具加入后已是 14。
- **`lib/serve.js` 的 `handleApi` 拆分**（圈复杂度 163 → 分发器约 4）：
  18 个路由从 324 行单体 if 链抽成独立 handler + `ROUTES` 分发表，每个 handler 是原 if 块的
  **原样搬运**（连 `ok(res,...)`/`bad(res,...)` 的调用形式都不变），分发顺序与条件保持，
  行为零变更经 golden 比对。现在新增端点只需往 `ROUTES` 加一行。
  acorn 实测：全仓最高圈复杂度 163 → 103（`lib/serve.js` 已从"最可疑文件"清单消失）。
- `postject` 从 `^1.0.0-alpha.6` 固定为 `1.0.0-alpha.6`：caret 会在 alpha 段内自动升级，
  而 SEA 注入对 postject 内部行为敏感，升级失败只在打包时才暴露。
- `wharf.project.json` 的 default 链 `framework: custom → gate`、`expectTests: false → true`：
  `custom` 框架在 wharf 侧永远解析不出用例计数（不是配置问题，是框架限制），
  换成 `gate` 后能识别 `evaluated: N  blocker: N`。实测 `wharf test disk-clean` 现在报 `tests=23`。

### Added
- `test/organize-plan.js`：强制走**非空计划**分支，锁住 dst 拼接形态（补上 A11 的覆盖空洞）。
- `test/junction-guard.js`：真建一个目录联接点，断言数据只统计一次、且路径用真实路径。
- `test/serve-routes-golden.js`：10 条只读 API 路由的响应形状快照（status + 顶层字段名）。
  既有 serve 测试只覆盖 3 个路由，不足以证明 `handleApi` 拆分是行为零变更的重构。
- `test/all.js` 末尾追加机器可读汇总行 `evaluated: N  blocker: N`（人类可读的 SUMMARY 行保留）。
- `.github/workflows/build.yml` 加两步门禁：
  `npm audit --audit-level=high`，以及**零运行期依赖契约断言**
  （`dependencies`/`peerDependencies`/`optionalDependencies` 必须为空 —— README 以此作为产品卖点，
  没有断言的话某次 `npm install` 就会静默违约）。
- 扫描 `skipped` 新增 `junction` 计数，报告可看出跳过了多少个 reparse point。
- **`npm run coverage` / `scripts/coverage.js`**：零新依赖的行覆盖率基线（**83.75%**，5563 行）。
  用 Node 内置 `NODE_V8_COVERAGE` 而非 c8/nyc —— 守住"零运行期依赖"，且该环境变量天然继承到
  `execFileSync` 起的子进程，正好适配本项目的自研 runner（`--experimental-test-coverage`
  只能测到主进程，覆盖不到子进程）。
  输出 `coverage/coverage-summary.json`，采用 **istanbul 兼容形状**（`total.lines.pct`），
  因此棱镜 `prepare` 的覆盖率采集器能直接读到。
  诚实缺口：5 个文件本次无覆盖率数据（`lib/serve.js` 等只被长驻子进程 require，而测试用
  `proc.kill()` 结束它们 —— Windows 上 Node 的 SIGTERM 走 TerminateProcess，进程来不及 flush）。
  这些单列在 `notMeasured` 且**不计入分母**：「未测量」与「未覆盖」不能混为一谈。
- `test/gui-smoke.js`：GUI 最小冒烟 —— 4 个静态资源可加载、9 个关键元素 id 存在、
  9 个 API 路由连通、organize 入口端到端不返回 5xx。
  **有效性已注入验证**：删掉 `lib/organize.js` 的 `BS` 后该测试报
  `ok=false，error=BS is not defined`，还原后 PASS。
- `test/docs-consistency.js` 新增 H 段「活跃文档真死链」门禁：只查活跃文档里的**多段路径引用**，
  显式豁免已标注的归档文档（`docs/OPTIMIZATION-PLAN.md`、`CHANGELOG.md`）与示例占位符（`./x.js`）。
  裸文件名（`guard.js`、`report.json`）一律不算 —— 否则门禁会变成"发文越多、红灯越多"，最终没人看。
- **MFT 两阶段扫描**：单盘根 + `--suggest` 时先用 MFT 直读出概览（实测 C 盘 2.9s），
  再照常跑目录遍历补全 junk/空目录/建议/整理候选。概览写进进度文件（`phase: 'mft'`），
  CLI 状态行与 GUI 轮询都能立刻看到"空间去哪了"。
  这实现了 `ROADMAP.md:171` 早已声明但一直缺失的**降级**：非 Windows / 非管理员 /
  非 NTFS / 多根 / MFT 抛错 → 静默跳过并写入 `mftSkippedReason`（不静默缺失）。
  **关键诚实性处理**：实测同一块 C 盘，MFT 报 291 GB、walk 报 383 GB（差 24%）。
  根因不是记录遗漏（文件数只差 5%），而是 **MFT 只按扩展名粗分类**，而 walk 的
  `DIR_CAT_RULES` 按目录语境细分（appdata→应用数据、program files→程序目录、.vhd→虚拟磁盘），
  这 90 GB 在 MFT 侧全被归进"其他"。因此概览带 `granularity: 'coarse'` 与说明文案，
  绝不把两份不同粒度的分类并排展示而不加标注。`--no-mft` 可显式关闭。
- **两个决策级 MCP 工具**（只读，工具数 12 → 14）：
  - `disk_explain_usage`：把报告里的原始数组归并成结论——每个类别的占比、代表路径、
    可释放量、风险等级与建议动作。回答"这 47GB 是什么、能不能删"。
  - `disk_safety_check`：批量判断路径是否可安全操作，判定**直接复用 `lib/guard.js`**
    （不新增任何安全规则），因此结论与实际执行时的闸门完全一致。
- `lib/win.js`：`isAdmin()` 收敛为单一事实源。此前 serve / CLI doctor 各写一份，
  MFT 预扫又要一份；任一份判错就会出现"GUI 说需要管理员、CLI 说不需要"。
- `.github/workflows/codeql.yml`：GitHub 原生 code scanning（`security-extended` 查询集）。
  对"会删除用户文件"的工具，路径拼接/注入类缺陷价值极高，而 `npm audit` 只管依赖不管自己的代码。
- `installer/winget/`：WinGet manifest 三件套（未提交 PR，需人工确认后发布）。
- `docs/COMPETITIVE-ANALYSIS-2026-11-12.md`：与 czkawka(35.1k) / bleachbit(7.5k) /
  dua-cli(6.5k) 的功能与工程对比，含未验证项清单。
- `test/mft-twophase.js`：守两阶段的边界——降级路径下 walk 字段一个不能少、
  未跑 MFT 必须给原因、概览必须自我标注粗分类。
- README/README.zh-CN 增加界面截图小节与规避误导的说明。

### 已知限制（本轮实测发现，未在本版修复）

- **MFT 分类粒度比 walk 粗**：见上，已在字段与文案中标注，但根本解法是让 MFT 也走
  `DIR_CAT_RULES`（需在 MFT 解析时保留父链并复用 `catOf`）。属后续工作。
- **MFT 对碎片化 `$MFT` 的覆盖不是 100%**：实测文件数 1,906,062 vs walk 2,006,494（差 5%）。
- **棱镜的 depGraph 会把注释里的示例代码误判为依赖**：`engine-core.js` 顶部注释写着
  `require('./engine.js')`（只是用法示例）、`version.js` 注释里有 `require('./version.js')`，
  采集器不剥注释就会报出 2 个假循环依赖。实测剥掉注释后真实环数为 0。
  本轮同时消除了一个**真实**的环（`mftscan.js` 曾从 `engine.js` 取 `EXT_CAT`，
  导致 engine-core → mftscan → engine → engine-core），改为直接从 `rules.js` 取。

## [0.7.2] - 2026-09-12

> 主题：**让它对最真实的磁盘有用**。这一版集中修"在真实使用中才暴露"的问题：
> 分类对游戏/模型盘失效、错误消息是死路、GUI 每次启动弹 UAC、报告只能看最近一份。
> 详见 `docs/RELEASE_NOTES-v0.7.2.md` 与 `docs/PRODUCT-REVIEW.md`（P0–P3 已全部完成）。

### Added
- **`disk-clean doctor`**：环境自检 + 首次引导。检查 Node 版本、状态目录可写、管理员权限、
  最近报告是否过期、回收站是否可访问，**逐项给下一步命令**，收尾给"从这里开始"的三步。
  此前新用户只能从文档里推断"要先 scan"。
- **`report --html`**：导出**自包含单文件** HTML（样式内联、零外部引用），双击可开、转发后样子不变。
  每一处插值都转义——报告字段来自被扫描的磁盘，未转义的类别名会在打开者浏览器里执行。
- **报告的"未分类占用 Top"**：新增 `uncategorizedTop` 字段与 Markdown 段落。没有它，
  规则缺口只会表现为一个没人能处理的「其他 XX%」；有了它，"pak 296.88 GB 未分类"直接指向该补哪条规则。
- **`docs/CAPABILITY-MATRIX.md`**：24 条能力 × CLI/MCP/GUI 三面，含不对称的**理由**。
  由 `test/capability-matrix.js` **双向**守门：矩阵写的入口必须存在，实现里的入口必须都在矩阵里。
- **GUI 报告历史端点**：`GET /api/reports`（清单）与 `?file=<name>`（单份归档）。
- `lib/suggest.js`（"最接近的匹配"）、`lib/reporthtml.js`（HTML 生成）。

### Changed
- **分类重建（本次最大的一项）**：真实盘上「其他」从 **76.6% 降到 11.8%**。
  新增「游戏资产 / AI 模型 / 开发产物 / 移动安装包」四类与 `models`、`hf_cache`、`wegameapps`、
  `backup` 等目录规则；分类改为**扩展名优先、目录语境兜底**（`.bin`/`.dat` 这类扩展名本身
  不携带用途信息）。无扩展名单独成类（真实盘 31.87 GB，排第 4）。
- **GUI 不再恒定提权**：`app.manifest` 从 `requireAdministrator` 改为 `asInvoker`，
  启动不再弹 UAC。真正需要管理员的三个端点（MFT 直读 / SMART / 配额）在缺权限时返回明确提示。
- **CLI 多范围扫描要求确认**：先列出各范围与其已用容量，再要求 `--yes`（与 GUI 的范围弹窗对等）。
  单范围不要求——命令行本身就是范围。
- **进度反馈**：非 TTY（管道 / CI 日志）下不再用 `\r` 覆盖同一行（那会把日志刷成一堆半行），
  改为每 3 秒一行。**不假称 ETA**：扫描前总量未知，画百分比是编造；改为已处理量 + 已用时间 + 吞吐速率。
- **错误消息不再是死路**：`clean` 缺类型会列出可选值并给示例（此前是 `未知清理类型: undefined`）；
  `junk` → `是否想用 junk-temp？`（前缀匹配）；`emty-dirs` → `empty-dirs`（编辑距离）；
  `scna` → `是否想用 scan？`。**无关输入不给建议**——乱猜比不说更让人困惑。
- `report` 头部现在同时显示生成时间、扫描范围与**版本**。
- GUI 启动时加载最近报告（此前端点存在但从不调用，打开界面看不到上次结果）。

### Fixed
- **CLI 的 `fail()` 静默丢弃 hint**：只接受一个参数，所有调用方传的第二个参数都被丢掉；
  而 MCP 侧的 `fail()` 一直支持。拒绝必须带下一步，现在两侧一致。
- **`clean` 的类型校验顺序**：以前排在"读报告"之后，于是全新环境里拼错类型会先收到
  "未找到扫描报告"，用户跑去扫一遍才发现真正的问题是类型写错了。类型是否合法不需要报告即可判定。
- `/api/reports?file=` 的目录穿越防护（只接受历史目录内的文件名）。

### Docs
- `ROADMAP.md` 补 `Phase 17`(v0.7.0) / `Phase 18`(v0.7.1)；修正 `Phase 11` 的错误验收
  （原文写着一行从未实现的能力）。
- `PRODUCT-REVIEW.md` 的 P0–P3 **全部标记完成**，并保留两处事后修正（T5 的错误诊断、版本标号）。
## [0.7.1] - 2026-09-12

> 主题：**可信数据与脚本级门禁**——不做新功能。上半批把"流程"从文档搬进脚本
> （发布审批、制品指纹、文档一致性守门），下半批修掉"报告不可信"与"测试污染用户数据"这两类问题。
> 详见 `docs/RELEASE_NOTES-v0.7.1.md`、`docs/PRODUCT-REVIEW.md`、`docs/SOP-UPGRADE-PLAN.md`。

### Added
- **`disk-clean build-info`**：输出本构建的身份 JSON（版本 / commit / 是否脏树 / 构建时间）。
  单文件 exe 因此能自证"由哪个提交打出"，用户下载后可拿它核对发布页上的 `commit=` 字段。
- **报告历史（`report --history`）**：每次扫描自动归档一份到 `~/.disk-clean/reports/`，
  只保留最近 N 份（`retention.reports`，默认 30）；归档为 gzip（磁盘清理工具不该为存历史
  自己吃掉几百 MB），读取时自动解压。**该配置项从更早版本就写在默认配置里，但从未被任何代码读取**
  ——本版才真正实现它。
- **报告溯源**：报告写入 `generatedAt` 与工具版本；`scan` / `report` 的终端输出、MCP 的
  `disk_scan` / `disk_report`（新增 `provenance` 字段）、GUI 界面**都会显示生成时间与范围**，
  超过 24 小时给出"建议重新扫描"提示。此前终端完全不显示生成时间（Markdown 有、两者还不一致），
  而 `clean` / `organize` 的候选路径恰恰取自"最近报告"。
- 研发/发布工具：`scripts/approval.js`（发布审批门禁）、`scripts/fingerprint.js`（制品指纹断言）、
  `disk-clean.config.json`（发布身份与产物清单唯一事实源）、
  `scripts/dev.js analyze | changelog | release-guide`。
- 测试 12 → **17 个套件**（新增 `docs-consistency` / `build-fingerprint` / `approval-gate` /
  `report-provenance` / `report-history`），另加 2 项 runner 自检，合计 **19 项检查**。

### Changed
- **CLI 建议行现在显示标题**：此前读的是不存在的字段，输出成 `[junk-temp] junk-temp`；
  现为 `[junk-temp] 清理临时与缓存文件`。README 里记录的示例
  （`[organize-folders] 目录整理建议`）一直是对的——错的是代码。
- **英文 README 顶部新增语言说明**：CLI 控制台输出与建议标题是中文，`--lang` 只切换报告的
  **结构性标签**。此前英文 README 的措辞让人以为存在英文界面。
- **CI 不再在 push tag 时自动创建 Release**：此前 `git push --tags` 会发布一个未经审批、
  且只有引擎（没有 GUI 安装器）的半成品 Release——等于绕过发布审批。现在 CI 只构建、断言指纹、
  上传 workflow artifact；发布只能由 `scripts/publish-release.ps1` 完成（它内部要求人工审批）。
- 报告 Markdown 与终端现在使用**同一个**生成时间字段（此前 MD 用 `summary.scannedAt`、终端根本没有）。
- 定时扫描不再自己往 `reports/` 写第二份报告，改由引擎统一归档（否则同一时刻会出现两份重复归档）。

### Fixed
- **测试会覆盖用户真实数据（P0）**：15 个套件里有 12 个直接读写用户真实的 `~/.disk-clean/`。
  实际后果三条都发生过：用户的扫描报告被覆盖成测试临时树的扫描结果；审计日志被污染
  （审计是"工具到底动过什么"的证据，实测多数记录来自测试）；测试文件被真的丢进用户回收站。
  现全部隔离到临时目录，并加两层守卫——静态（新增套件漏隔离则整体失败）与运行时
  （跑测试前后对真实状态目录做**内容哈希**比对，新增/修改/删除都会被抓到）。
- **报告没有历史、无法回溯**：报告是全局单例，每次扫描直接覆盖，此前无法回答
  "昨天那 40 GB 是哪些目录"。

### Removed
- **`config.junkRules` / `config.organizeRules`**：两个从未被引擎读取、却在 MCP 工具描述里被
  当成已有能力承诺的配置项。v0.7.0 处理过同类的 `blacklist`，但当时是**逐项修而不是按类别修**，
  这两项因此漏网并在同一版又被承诺了一遍。现按"要么实现、要么从描述里删掉"删除，
  并加了类别级守门（已删除的字段不得在 README 或任何工具描述里重新出现）。
- **`config.version`**：从未被读取，且与应用版本号同名，容易被误认为能改版本号。

## [0.7.0] - 2026-09-11

> 主题：**质量周**——不做新功能，清除"工具在骗你"的三类问题（假承诺 / 口径不一 / 夸大数字）。
> 详见 `docs/RELEASE_NOTES-v0.7.0.md` 与 `docs/PLAN-v0.7.md`。

### Changed
- **`dedup rollback` 现在需要 `--yes`**（唯一行为变更）：此前无条件执行，而
  `organize rollback` 与 MCP 的 `disk_dedup cmd=rollback` 都要求确认——同一动作三种确认模型。
  现统一：无 `--yes` 只预览（列出将还原的项与预计重新占用空间）。
- `clean` 的 dry-run **现在列出将处理的路径**（此前只说数量，用户无从判断；MCP 侧一直是返回清单的）。
- `clean` 的类型提示补上 `stale-large`。

### Removed
- **`config.blacklist`**：该字段从未被任何引擎代码读取，却在 MCP 工具描述里被承诺为
  "强制清理候选"——等于对调用方（尤其 AI）的假承诺。按本仓库"要么实现、要么从描述里删掉"
  的原则删除，并同步 README 命令表与 `ROADMAP.md`（标注"从未实现"）。

### Fixed
- **`retention.auditLines` 不再失效**：此前 `lib/audit.js` 把上限硬编码为 2000，
  配置里的 5000 写了没人读。现惰性读取配置（改完立即生效），非法值回落 2000。
- **CLI 缺 `stale-large` 分支**：MCP 的 `disk_clean` 一直支持，CLI 却会报"未知清理类型"。
- **跨盘移动的"双份副本"不再隐身**：复制成功但删除源失败时，会留下两份副本，
  而重试被 `COPYFILE_EXCL` 卡成 `EEXIST`，用户只看到一条 fail。现显式识别并上报
  "已复制但源未删除"，附两份路径，审计标记 `partial`，MCP/GUI 拿到独立的 `duplicated` 列表。

### Added
- **`disk-clean drives`**：列出本地盘符与真实容量（总/已用/可用/使用率）。
  实现前先做了**单源化**——查代码发现该能力已有两份实现（`lib/mcp/tools.js` 与 `lib/serve.js`
  各算一遍 `statfsSync`），若再加第三份就是重犯 A3。故抽出 `lib/drives.js` 作为唯一事实源。
- `test/cli-and-config.js`（套件 11 → **12**），7 组断言专守本版各项。

### Performance
- **硬链接合并不再使用 PowerShell**：原实现对每个 victim `spawnSync` 一次（实测 144ms/个，
  1000 个约 2.4 分钟）。实测 Node 内建 `fs.linkSync` 直接可用（同 inode/nlink=2/共享数据），
  **0.66ms/个 → 1000 个约 0.7 秒（218x）**。保留 PowerShell 回退以免极少数环境回归。
- **`dedup` 的文件 `stat` 改为并发**（复用既有 `pool`，并发 16）：1 万文件基准
  stat 阶段 292ms → 71ms，整体 772ms → 540ms；外推 40 万文件约省 9 秒。
- 注：锐评原估"上千重复文件需 30–50 分钟"**实为约 2.4 分钟（夸大 ~15 倍）**，
  本版据此重排了优先级（见 `docs/PLAN-v0.7.md` §1.0）。

### Docs
- CHANGELOG 补齐 **0.2.0 / 0.3.0 / 0.3.1** 三个版本条目（依据真实提交与当年 Release 正文重写，
  不凭印象编造），并整理为严格倒序。
- `lib/mcp/server.js` 的 GBK 编码疑虑（锐评标注为*推测*）经实测**未复现**，
  结论写入代码注释，以免后人重复排查。

## [0.6.0] - 2026-09-11

> 主题：**安全加固**。一次第三方锐评对 v0.5.0 提出 1 个 P0 与 5 个安全/正确性缺陷，
> 全部复现后修复；不新增功能。

### Security
- **硬链接合并不再接受"仅头尾抽样"的近似重复组**（P0，评审 A1）：`dedup.js` 对 >32MB 的文件
  只比对 head 64KB + tail 64KB 就标 `approx:true`，而 CLI、MCP、GUI **三条路径都不过滤该标志**
  就直接合并为硬链接。实测复现：两个 33MB 文件（头尾相同、中间不同）被判为重复，合并后中段字节
  由 `17/34` 变为 `17/17` —— 第二个文件内容永久消失，且 `.dsk-dup-bak` 备份在成功后即删除，**不可逆**。
  现于唯一收口 `hardlinkGroup()` 内硬性拒绝 approx 组（fail-closed），三个调用方无需各自过滤；
  MCP 侧显式分流并给出"改用 `disk_clean duplicates`（移入回收站，可恢复）"的可行动提示。
- **硬链接合并/serve/CLI 的路径写入现在都过统一安全闸门**（评审 A2）：`hardlinkGroup()` 此前全程
  不调 `guard`；同时 `dedup.scan()` 对扫描根传 `segs=[]`、不校验根自身，于是
  `roots=['C:\\Windows\\System32\\drivers']` 会放行并开始哈希系统文件。现根自身先过
  `guard.isProtectedPath`（命中记入 `skippedRoots`，不静默），每个 keep/victim 也逐一过闸门。
- **保护名单收敛为真正单源**（评审 A3）：`README` 宣称已收敛到 `lib/guard.js`，实际
  `engine-core.js`（`DANGER`）、`organize.js`（`SYS_PREFIX`）、`bin/disk-clean.js`（正则）、
  `serve.js`（`SYS_RE`）各自还留一份 **7 段**副本，缺 `windows.old` / `boot` / `efi` / `recovery` /
  `perflogs` / `msocache` / `config.msi` / `$windows.~bt` / `$windows.~ws` 共 **9 段**；
  且 organize 副本无 guard 的尾部匹配，导致同一个 `C:\Users\me\windows` 在清理侧被拒、在整理侧放行。
  现四处全部改为 `require('./guard.js')`，源码内保护名单只剩一处定义。
- **整理目标不再允许路径穿越**（评审 A4）：`organize.js` 此前只做 `^[a-z]:\\整理区\\` 前缀正则，
  `C:\整理区\..\boot\x` 可通过并被 OS 解析为 `C:\boot\x`（管理员会话下真的会移进受保护目录）。
  新增 `guard.checkOrganizeDest()`：归一化 + 显式拒绝 `.`/`..` 段 + 断言归一化后仍位于 `<盘>:\整理区\<分类>`。
  `engine-core.js` 的第二道拦截也改用 `guard.isProtectedPath`（补尾部匹配与 16 段）。
- **`organize` 不再自写带边界 bug 的扫描根匹配**（评审 A5）：`lp.indexOf(root) === 0` 会让
  `C:\UsersOther` 命中 `C:\Users`；现统一走 `guard.inRoots`。

### Fixed
- **`dedup-map.json` 收敛为单一 schema**（评审 A6）：MCP 写 `{entries:[{victim,keep,size,at}]}`，
  而 CLI 与 GUI 写 `{merged:[path]}`，读取端各读各的 —— 结果是"AI 合并的文件，GUI/CLI 回滚不了"
  （读到空的 `merged` 后报"没有可回滚记录"）。现读写只在 `lib/dedup.js` 一处（`readDedupMap` /
  `writeDedupMap` / `appendDedupEntries`），一律写 `entries`、兼容读旧 `merged`；
  回滚改为 append-only（失败项保留记录供重试），不再整文件删除映射。
- **回收站匹配统一走 `canonKey`**（评审 A7）：`tools.js` 早已用 `canonKey` 修掉 8.3 短名失配，
  而 `serve.js` 仍用裸 `toLowerCase()` 比较 —— GUI 的"回收站恢复"列不出自己刚清理的项。
  现 `canonKey` 上移到 `lib/guard.js` 单源，`tools.js` 与 `serve.js` 共用同一实现
  （`tools.js` 保留同名导出以免破坏既有调用）。
- **部分成功不再伪装成成功**（评审 B4）：`clean.execute` 在 `$ErrorActionPreference="Continue"`
  下会静默跳过被占用/权限不足的项，`3/5` 也返回 `ok:true`，AI 只读 `ok` 便会宣布"清理完成"。
  现返回 `partial:true` 并在措辞里写明"其余 N 项失败，未全部完成"；MCP 层对该情形上报
  `isError:true`，确保模型不会照 `ok` 复述结论。
- **回滚映射改为原子写**（评审 B3）：`organize-map.json` / 快捷方式记录此前用裸 `writeFileSync`，
  进程在写入中途被杀会留下半截 JSON —— 读取端一律把解析失败 catch 成"空数组"，
  于是回滚记录静默消失、已移动的文件再也回不来。现新增 `writeFileAtomic()`（临时文件 + 同目录 rename）。
- **畸形 URL 转义不再打崩服务层**（评审 B6）：`serveStatic` 里 `decodeURIComponent` 遇到
  `/%`、`%zz` 会抛 `URIError` 且无人捕获；现捕获后返回 400。
- **发布产物不再被写成"哈希属于已不存在的构建"**（G53）：CI 在 tag 推送时用它自己的 SEA 产物
  创建 Release 并上传 `checksums.txt`，而 `publish-release.ps1` 随后把 exe 覆盖成本地构建——
  旧的 `checksums.txt` 因此留在了 Release 上。v0.5.0 实际发生过：资产写着
  `sha256=72ce9f21…`，而 exe 是 `3cbdc188…`。现第 3 步重算该文件并纳入上传清单，
  第 4 步**下载回来断言哈希**（只比 size 抓不到）。
- `publish-release.ps1` 新增的响应体断言会在 PS 5.1 下误报（G54）：
  `Invoke-WebRequest -UseBasicParsing` 的 `.Content` 在 5.1 返回 `Byte[]` 而非 String，
  与 `-match` 比较恒为失败。已显式按 UTF-8 解码，并在 PS 5.1 宿主上复验通过。

### Added
- `test/safety-gates.js`（接入 `test/all.js`，套件 10 → **11**）：专守上述 A1–A7 / B3 / B4 / B6。
  其中 A1 用**真实 >32MB 文件对**做端到端可达性证明 —— 先断言扫描确实判为 `approx`，
  再断言合并被拒绝且两文件内容未变，而非只喂合成对象。该套件在编写过程中即抓到
  修复自身的一次过度收紧（用遍历用 `isSkip` 判扫描根会连带跳过 `%TEMP%`）。

### Docs
- 修正全仓库过期的测试套件数（9 → **10** → **11**）：`README.md`、`README.zh-CN.md`、
  `docs/RELEASE-PLAYBOOK.md` §3.2、`skills/release-sop/SKILL.md`
  （后者同时补上此前漏列的 `ci-workflow.js`）。
- 修正 CHANGELOG 中三个错误日期（与 GitHub Release / tag 实际日期对账）：
  0.5.0 `2026-08-17` → `2026-09-11`、0.4.1 → `2026-08-25`、0.4.0 → `2026-08-21`。
- `docs/OPTIMIZATION-PLAN.md`：加"历史归档"横幅；把 v0.4.0/v0.4.1 的状态头由
  "待执行/等确认后开工"改为已发布；标注 v0.4.1 中**涉及已删除 `plugin/` 形态的任务全部作废**；
  勾选 v0.5.0 的发布验收项。
- `docs/PROCESS-REVIEW.md`：修复重复的 `### 7.2` 标题（改为 7.2 / 7.3 / 7.4）；
  补编号体系图例（1–27 与 G1–G54 两套并存、G1–G8 是决策不是缺陷、G50–G54 的去向）；
  更新过期的文件头与第七节标题；把"版本四源 + 人工 grep"更正为"`lib/version.js` 单源 + 测试守门"。
- `docs/GUI-PLAN.md`：状态头由"v0.4.1 迭代进行中"更新为已随 v0.5.0 发布。
- `ROADMAP.md`：合并重复的 `## 9. Phase 7` 段；状态追踪表的 Phase 13/14/15 日期与真实 Release 对账；
  更正"npm 已发布"（实际首发未执行）与"测试 5→8 套件"（实为 11）。
- `docs/RELEASE-PLAYBOOK.md`：§4.3 补 checksums.txt 的 G53 铁律；§4 补第 32–35 条
  （抽样判重不得驱动破坏性操作 / 单源声明要能用 grep 证伪 / 前缀匹配与路径穿越一起审 /
  测试没覆盖的边界等于没有边界）；§6 补第 31 条（G54）。

## [0.5.0] - 2026-09-11

### Changed
- **AI 接入形态从 DSH 专有插件改为 MCP**（**破坏性变更**）：删除 `plugin/`（约 3400 行 DSH 专属代码、
  与 CLI 双份引擎、出货形态下面板技术不可行、零测试覆盖），新增内置
  [MCP](https://modelcontextprotocol.io) server。同一个 server 可被 DeepSeek Harness、
  Claude Desktop、Cursor 及任何 MCP 客户端使用。
- `engines.node` 从 `>=14.16` 提升到 `>=18.15`（`fs.statfsSync` 与 `node:sea` 的下限），
  三处文档同步。
- `lib/serve.js` 静态托管的越界判定改用 `path.relative`（原 `startsWith` 会放行同名前缀兄弟目录）。
- `lib/serve.js` 默认不再接受 URL query 里的 token（需 `DSK_ALLOW_QUERY_TOKEN=1` 才放开）。
- `clean-safety` 测试中的真实回收站删除改为 `DSK_TEST_REAL_DELETE=1` 门控；CI 改用 `npm ci`；
  workflow 顶层加 `permissions: contents: read`。

### Added
- **MCP server**：`lib/mcp/server.js`（协议核心，零依赖，stdio NDJSON，JSON-RPC 2.0，
  `initialize` / `ping` / `tools/list` / `tools/call`，五个标准错误码，`tools/call` 串行队列）
  + `lib/mcp/tools.js`（12 个工具）+ `bin/disk-clean-mcp.js` + `disk-clean mcp` 子命令 +
  `disk-clean-mcp` bin。
- **12 个 MCP 工具**：`disk_scan` / `disk_report` / `disk_drives` / `disk_clean` / `disk_organize` /
  `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_audit` / `disk_recycle` /
  `disk_config`。每个都带 MCP 注解（`readOnlyHint` / `destructiveHint` 等）；
  破坏性工具默认 dry-run，需 `confirm:true`；所有失败都返回 `error + hint`（下一步动作）。
- **路径安全闸门单源化**：`lib/guard.js` —— 受保护路径段从 8 个扩到 16 个
  （新增 `Windows.old`、`$Windows.~BT`、`$Windows.~WS`、`Recovery`、`PerfLogs`、`MSOCache`、
  `Config.Msi`、`Boot`、`EFI`）；OneDrive 云同步段与扫描根归属判定也集中于此。
  `clean.js` / `organize.js` / `serve.js` 不再各写一份。
- **版本单一事实源**：`lib/version.js` —— 此前版本号散落在 6 处且只有一条 bump 脚本串联；
  现只有 `VERSION` 可写，`bin/disk-clean.js` 与 `lib/serve.js` 改为引用，
  `scripts/bump-version.js` 改完立即自校验，`test/version-consistency.js` 守住 7 个版本源。
- `test/mcp-protocol.js`：MCP 协议一致性 + 工具安全闸门测试（握手 / 注解透传 / 五个错误码 /
  受保护路径与 OneDrive 等安全负例 / 未确认即 dry-run / 子进程 stdout 纯净性）。
- `test/version-consistency.js`：版本漂移守门。
- `test/rules-integrity.js`：规则表完整性 —— 守住"同名 key 静默覆盖"这类看不见的缺陷
  （见下方 Fixed），并断言歧义扩展名的既定归属、阈值健全性、规则表与配置默认值一致。
- `scripts/mcp-e2e.js`：真实子进程端到端冒烟（扫描 → 清理 → 回收站恢复 → 查重 → 安全负例 →
  审计 → stdout 纯净性），并验证 dry-run 零副作用；可对源码或打包后的 exe 运行（`--exe`）。`npm run e2e:mcp`。
- `test/dsh-config.js`：验证 README 里给 DSH 的那段 `@deepseek-ai/dsh-mcp-client` 配置**可执行地**
  成立 —— 真拉起 server、走 DSH 握手、断言工具公开名 `mcp__disk-clean__<name>` 合法唯一、
  用公开名反查调用成功，并确认破坏性工具经该通道仍默认 dry-run。

### Fixed
- **清理 0 项不再误报成功**（模型/用户会据此宣布"清理完成"）：`clean.execute` 在
  `executed === 0` 时返回 `ok:false` 并说明原因。
- **`EXT_CAT` 里 `.ts` 重复定义被静默覆盖**：`.ts` 同时出现在「媒体」（MPEG 传输流）与
  「代码」（TypeScript）两行，后写覆盖先写 —— 分类结果与源码字面意思不符，`node --check`
  不报，只有 esbuild 打包时给一条易被忽略的 `duplicate-object-key` 警告。
  现只声明一次并显式定为「代码」（桌面/开发机上前者罕见），补入 `.mts`/`.m2ts`/`.mjs`/`.cjs`；
  由 `test/rules-integrity.js` 从源码层面守住不再复发。
- **清空回收站回报真实规模**：清理前枚举回收站得到真实条目数与字节数，
  返回里标注 `irreversible`，并二次校验"清空后条目数确实下降"才判成功。
- **硬链接回滚原子化**：原实现 `readFileSync` 整文件读入内存（几 GB 视频打爆内存）
  且先 `unlink` 再 `write`（中途失败即数据丢失）。现改为
  rename → 从保留副本 `copyFileSync` → 校验大小 → 删备份，任一步失败原地复原；
  回滚记录升级为 `{victim, keep, size}` 并 append-only，失败项保留以便重试。
- **临时目录判定改精确段匹配**：`temporary-report` 不再被当作临时目录；
  `hasTempSegment` 统一大小写不敏感。
- **dedup 扫描根不可访问时不再静默返回"0 组重复"**，而是明确报错。
- **盘符参数严格校验**：`/^([a-zA-Z]):?/` 会把 `nonsense` 当成 N 盘，改为整体匹配。
- `mcp`/`serve` 的版本号去掉硬编码，改从 `lib/version.js` 读取。

### Removed
- `plugin/` —— DSH 专有插件形态（host.static5.js / host.js / client.js / dsk-*.js / dsk-lib/ /
  DSH 技能副本）整体删除；仓库不再包含 DSH 专属 JS。
- `test/rules-parity.js` —— 随插件形态一起失去意义。
- `scripts/sync-rules.ps1` —— 为同步"双份引擎"而生，双份已不存在。
- `docs/SYNC-CHECKLIST.md`、`docs/RULES-DIFF.md` —— 同理，随插件形态失效。

### Docs
- `README.md` / `README.zh-CN.md`：Option C 从"DSH 插件"改为"MCP server"（含客户端配置示例与
  典型调用链）；特性表、安全模型（16 个受保护段 + OneDrive）、命令表、开发说明同步更新。
- `docs/RELEASE-PLAYBOOK.md`：§0 机制图与 §2 从"插件 SOP"重写为"MCP SOP"
  （含历史教训、协议要点、工具设计铁律、验证清单），并新增 5 条 MCP 编码铁律。
- `skills/release-sop`、`skills/gui-development`：提升为全局技能（`~/.agents/skills/`），
  内容与 MCP 形态对齐。

## [0.4.1] - 2026-08-25

### Added
- **OneDrive 云端安全**：含 `\OneDrive\` 段的路径计入统计，但排除哈希/查重与破坏性清理建议；
  报告与 GUI 显示提示条。
- **一键全清（仅低风险）**：清理中心合并预览 `junk-temp` + `empty-dirs`，单次确认顺序执行。
- **健康趋势**：`/api/health-check` 返回 `trend` 迷你趋势线（最近 20 点，60s 节流 + 30s 缓存）。
- **回收站恢复（仅本工具项）**：`/api/recycle/list` 与 `/api/recycle/restore` + GUI 入口。
- **引擎核心单源**：`lib/engine-core.js` 为唯一可编辑核心，`lib/engine.js` 为薄壳。

## [0.4.0] - 2026-08-21

### Added
- **MFT 直读快速扫描**（`mftscan <drive>`，需管理员）：解析碎片化 $MFT runlist、路径重建、alloc/real 合理性 size 规则；实测 ~8x 提速（D 盘 5.5s vs 43.1s），文件数/目录数与常规遍历一致（99%/100%）。
- **全盘去重**（`dedup [roots...]`）：head/tail 两阶段哈希 + 小文件全哈希确认；`--hardlink --yes` 转硬链接省空间，`dedup rollback` 还原。D 盘实测 1503 组、可释放 17.3 GB。
- **每用户配额分析**（`quota [drive]`，需管理员）：基于 MFT 目录聚合，用户排行 + Downloads/Documents/Desktop/AppData 等子目录明细。
- **SMART/SSD 健康检查**（`health`）：温度 / 寿命 Wear / 通电小时 / 读写错误 + 健康分级（健康/注意/警告/危险）。
- **定时扫描**（`schedule add|run|list|remove`）：Windows 任务计划注册 + 报告归档到 `~/.disk-clean/reports/`。
- **系统还原点**（`--restore-point`）：破坏性操作前可选创建，失败降级不中断。
- **i18n 报告**（`--lang en|zh`）：Markdown 报告双语模板，自动检测系统语言。
- **规则配置**（`config`）：阈值 / exclude 白名单 / 保留策略。

### Fixed
- schtasks 中文输出 GBK 解码；cmd /c 引号包裹；任务入口路径。
- MFT 记录解析：FILE_NAME 偏移、runlist 符号扩展 32 位溢出、稀疏文件 size 超卷兜底。

## [0.3.1] - 2026-08-16

> GUI 修复迭代，由用户反馈回归触发。依据：`git log v0.3.0..v0.3.1` + 该版 Release 正文。

### Fixed
- **盘符容量显示错误**：改用 `fs.statfsSync` 读真实卷容量 —— 此前用 `statSync(root).blocks`
  得到的是**根目录自身占用的块数**（几十 KB，界面上显示约 24KB），与卷容量无关。
- **默认选择**：首次启动默认只选 `D:` 并记住上次选择（不再默认全选）。
- **"选中 D 却扫出 2.2TB"**：实为默认全选 + 点击切换导致扫了 C+E+F 三盘合计。
  新增**扫描前范围确认弹窗**（列出各盘已用/合计/排除路径），报告顶部回显扫描范围。
- **去重硬链接合并的范围**：不再静默回退到扫描 `C:\`+`D:\`，只复用最近一次主页扫描范围，
  无报告则明确报错。

### Changed
- 统一包版本号为 0.3.0 并刷新校验和；`--help` 补上 `serve` 子命令说明。

## [0.3.0] - 2026-08-16

> 第三形态：原生 GUI 桌面应用（WebView2）。依据：`git log v0.2.0..v0.3.0` + 该版 Release 正文。
> 同期把 DSH 插件预设入仓（该形态已于 v0.5.0 整体删除）。

### Added
- **原生 GUI 桌面应用**（C# WinForms + WebView2，.NET 8 框架依赖单 exe ~24MB），
  配 Inno Setup 安装器 `disk-clean-setup-0.3.0.exe`（~26MB）：
  自动检测 .NET 8 Desktop Runtime / WebView2，缺失时引导官方下载；含开始菜单/桌面快捷方式与卸载器。
- **引擎 `serve` HTTP 层**（`lib/serve.js`）：仅绑 `127.0.0.1` + Bearer 鉴权，GUI 复用 CLI 引擎。
- **两级前端 UI**：主页 + 8 个高级 Tab。
- `README.zh-CN.md`（含语言切换）。

### Docs
- `docs/RELEASE-PLAYBOOK.md`（可复用制作/发布 SOP）、`docs/PROCESS-REVIEW.md`（全流程复盘）。

## [0.2.0] - 2026-08-16

> 首个功能完整版本（v0.1.0 只有 scan/report/organize/clean/audit 骨架）。
> 依据：`git log v0.2.0` 的 10 个提交 + `docs/RELEASE_NOTES-v0.2.0.md`。

### Added
- **MFT 直读快速扫描**（`mftscan <drive>`，需管理员）：解析碎片化 NTFS `$MFT`（runlist、
  路径重建、alloc/real 尺寸规则）。实测比目录遍历**快约 8 倍**（150 万记录卷：5.5s vs 43.1s），
  文件数/目录数与遍历一致（99%/100%）。
- **全盘去重**（`dedup [roots...]`）：head/tail + 全量哈希两阶段，排除系统/程序目录。
  D 盘实测 **1503 组重复、约 17.3 GB 可释放**。可选 `--hardlink --yes` 合并为硬链接，
  配 `dedup rollback` 回滚。
- **每用户配额**（`quota <drive>`，需管理员）：基于 MFT 的用户占用排行 + 子目录明细。
- **SMART / SSD 健康**（`health`）：温度、寿命 Wear、通电小时、读写错误 + 健康分级。
- **定时扫描**（`schedule add|run|list|remove`）：Windows 任务计划 + 报告归档。
- **系统还原点**（`--restore-point`）：破坏性操作前可选创建，系统保护关闭时优雅降级。
- **i18n 报告**（`--lang en|zh`）：双语 Markdown 报告 + 语言自动检测。
- **规则配置**（`config`）：阈值、exclude 白名单、保留策略。

### Fixed
- `bin/package.json` 曾被 GBK 重写破坏，本版修复并验证 exe 内全命令可用。

## [0.1.0] - 2026-08-16

### Added
- v0.1.0 首个可运行版本：独立 CLI（scan / report / organize / clean / fix-shortcuts / audit）
  - 全盘扫描 + 智能建议（散落目录/重复文件/垃圾/陈旧大文件/空目录）
  - 目录整理：移动可回滚，程序目录自动重写快捷方式（fixShortcuts）
  - 垃圾清理：移入回收站（可恢复），默认 dry-run + `--yes` 确认
  - 审计日志 JSONL
  - 报告输出 JSON + Markdown 双格式
（首个发布版）
