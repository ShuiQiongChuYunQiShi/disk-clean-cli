# 综合复盘整改计划（2027-01-02，v0.38.0–v0.46.0）

> 文档状态：现行 ｜ 最后校验 2027-01-02
>
> 依据：[COMPREHENSIVE-REVIEW-2027-01-02.md](COMPREHENSIVE-REVIEW-2027-01-02.md)（多角色评审 + 竞品 Top5 + 交叉验证）。
> 基线：HEAD `247b24c`（v0.12.0 已发布 tag → `0349d54`；v0.35–v0.37 未发布；全量 61/61、覆盖率 86.79%/88.23%）。
> 本计划按小版本拆分，**由新会话按序执行**；每版独立验证/注入/提交/推送/CI。

## 边界（每版都适用）

- 不删任何主机/笔记本文件（残留只列清单交用户决定）；不自行审批/tag/发布；不改 `lib/guard.js` 安全规则或发布门禁绕过；不改 `lib/version.js`/package 版本（内部迭代 v0.38.0 起，记 CHANGELOG `[Unreleased]`）。
- push 沿用已授权做法：`git push origin master`（不推 tag）；遇到阻塞点停下汇报。
- 每版通用验证：`npm run check`；`node test/all.js`；`npm run coverage:check`；`node test/docs-consistency.js`；`node test/capability-matrix.js`；`node test/repo-refs.js`；涉及宿主敏感改 `node scripts/dev.js host-check`；**注入验证**（旧行为放回必须变红→恢复绿）。
- 文档：`CHANGELOG.md` `[Unreleased]`（v0.xx 节 + feat/fix 短 hash 的记录提交）、`docs/REMEDIATION-2027-01-02.md` 续记、`CAPABILITY-MATRIX`/`BRANCH-MATRIX`/`COVERAGE-BASELINE` 按需；英文提交 + push + 等 CI 绿。

## 执行状态（新会话逐版更新）

| 版本 | 主题 | 状态 |
|---|---|---|
| v0.38.0 | 门面修正（P0 文档一致性） | ☑（`341ca59`） |
| v0.39.0 | reclaim 分层回灌（P1 口径一致性） | ☑（`177c955`） |
| v0.40.0 | HTTP 写通道预览绑定补齐（P1，R1 补齐） | ☑（`1b0f071`） |
| v0.41.0 | 边界 bug 修复（P1 开发维度） | ☑（`5a92607`） |
| v0.42.0 | 测试与发布链假绿修复（P1/P2 测试维度） | ☐ |
| v0.43.0 | 阻塞/互斥与前端 P1 | ☐ |
| v0.44.0 | 并发契约与单源收口（P2 架构） | ☐ |
| v0.45.0 | 前端 P2 / a11y / i18n | ☐ |
| v0.46.0 | 竞品借鉴（可选，逐项评估） | ☐ |

## v0.38.0 · 门面修正（P0 文档一致性）

- `README.md` / `README.zh-CN.md`：合并重复的两个 v0.12.0 段（删旧段「尚未发布 / not released yet」；已发布段写 v0.12.0 快照数字 59/59、85.47%/87.01%、33 组注入；v0.35–v0.37 未发布内容单列「未发布（工作树）」或引用 CHANGELOG `[Unreleased]`，当前 61/61、86.79%/88.23%、42 组）；中文命令表补 `drives`（对齐英文）；竞品表 WizTree 的 quota/SMART ✅ 仓库内无依据 → 改「—/未核实」并加注。
- 全仓 grep「尚未发布 / 待发布」残留（README / notes / guide / CHANGELOG / docs/README）按事实修正；`docs/README.md` SELF-REVIEW 行已改为「v0.12.0 发布前」。
- 验证：`node test/docs-consistency.js`；提交 docs。

## v0.39.0 · reclaim 分层回灌（P1 口径一致性）

- `lib/report.js` 新增 `reclaimBuckets(rep)` 单源（clean / irreversible / organize / review + cleanTotal，复用 `executiveSummary`/`actionForType`）；`disk_explain_usage` 改用它（保持现有 `reclaim` 输出兼容）；`manual-cleanup` risk `low`→`unknown`（同步 `docs/CAPABILITY-MATRIX.md` M5 段与测试）。
- GUI `gui/web/home-scan.js`：摘要表 `rep.execColSize` 文案由「可释放 / Reclaimable」改「估算大小 / Est. size」；按 action 分层展示或加注（organize/recycle/review 不混称可释放）；`gui/web/core.js` i18n 同步。
- CLI/Markdown/HTML（`bin/disk-clean.js`、`lib/report.js` Markdown、`lib/reporthtml.js`）摘要表头/说明改「估算大小（非实际可释放）」。
- 测试：`test/exec-summary.js` 分层断言、`test/gui-e2e.js` 文案/表头、`test/mcp-dialog-bench.js`（已有）；注入 2–3 组（review 计入 cleanTotal / GUI 表头改回「可释放」/ manual-cleanup risk 回 low）。

## v0.40.0 · HTTP 写通道预览绑定补齐（P1，R1 补齐）

- `lib/serve.js` 复用 `issuePreview`/`consumePreview`（`previews` Map、TTL 10min、一次性）：
  - `/api/dedup` hardlink：dry-run 签发 `planId`（kind `dedup-hardlink`，登记 roots+groups 摘要）；`dryRun:false` 必须带 `planId` 并校验后按登记 groups 执行（拒绝直发/伪造/复用/过期）。
  - `/api/recycle/restore`：dry-run 签发 `planId`（kind `recycle-restore`，绑定 keys）；执行必须带 `planId`。
- GUI：`gui/web/view-dedup.js`、`gui/web/home-report.js`（逐组/批量硬链接、回收站恢复）改两段式（预览拿 planId → 确认 → 带 planId 执行）。
- 测试：`test/serve-integration.js:243,517` 改两段式 + 直发 400/伪造/复用/过期；`test/gui-smoke.js:197-198` 静态锁改两段式；`test/gui-e2e.js` 相关断言；注入 2 组（跳过 dedup planId / 跳过 recycle planId）。
- 文档：CAPABILITY-MATRIX、REMEDIATION、CHANGELOG。

## v0.41.0 · 边界 bug 修复（P1 开发维度）

- `lib/recyclebin.js:223/231` `$I` 判定大小写统一（小写 `$i` key 不得把 `$I` 元数据当文件恢复）；测试+注入。
- `lib/dedup.js:583-600` rollback catch：存在 `bak` 时先 unlink 半成品再 rename 还原；测试+注入。
- `lib/mcp/server.js:141-154`：队列轮到时 `if (entry.cancelled) return;` 跳过 `callTool` 并清理 activeCalls；测试+注入。
- `lib/mcp/tools.js`：organize apply / dedup hardlink 先 `ledger.missing` 后 `token.consume`；`disk_safety_check` 补 readonly/excludes/roots 判定（与 clean 实际闸门一致）；`:666-667` 去重、`:676/:737` 让 partial 走结构化 msg/resultFields；测试+注入。
- `bin/disk-clean.js:503,903` organize/dedup rollback 部分失败退出码 2；测试。
- `lib/schedule.js:197-206` `/delete` 失败时区分「任务不存在」与「权限/查询失败」（不能仅凭 `/query` 非 0 删配置）；测试+注入。
- `lib/clean.js:606-610` 0 字节条目用 `hasOwnProperty`；`lib/statefile.js:158-160` 自校验失败 unlink 自有锁；`lib/safety.js:152-157` pathIdentity 改流式哈希（>2GiB）；`lib/serve.js:825-826` apiDedup dryRun 移 worker（或并入 v0.43）；测试+注入。

## v0.42.0 · 测试与发布链假绿修复（P1/P2 测试维度）

- `test/approval-gate.js:233` `gateAt` 只匹配非注释 `$gateArgs = @(`（跳过 `^\s*#`）；`WRITE_VERBS` 扩 `npm publish`/`update-release-status`；注入验证。
- `test/all.js` 校验套件输出（PASS/OK/断言计数，兼容 6 个 OK 套件；空跑判失败）；`test/junction-guard.js` SKIP 改显式 SKIP-RECORD/失败。
- `scripts/dev.js`：verify 加 `--strict`（skip 视为失败）；release-guide 模板顺序改 build-sea → build-installer → verify --strict → fingerprint；`test/ci-workflow.js` 同步。
- `.github/workflows/build.yml`：build job 构建后加 exe 形态 `mcp-e2e --exe dist\disk-clean-win-x64.exe`；`test/ci-workflow.js` 必需步骤加断言。
- `test/remediation-d.js:160,326` 加 `closeAllConnections()`；`docs/MAINTENANCE.md` flaky 登记更新为已修复（根因 + 说明）。
- 覆盖率棘轮：`scripts/coverage.js` 全局 76→83；关键模块阈值按实测−5pp 保守上调（organize 55→65、recyclebin 55→80、bin 50→58、approval 55→80、fingerprint 40→44、release-docs 45→50、mcp-e2e 25→26 等）；补低覆盖测试（mcp-e2e/coverage/fingerprint/release-docs/bin/schedule/move）；`scripts/dev.js` 加 smoke 子进程测试进采集并移出 `NOT_MEASURED_ALLOW`；`COVERAGE-BASELINE.md` 记原始输出。
- `test/task-runner.js` 隔离 tmp/注入时钟（flaky 收口）；注入 3–4 组。

## v0.43.0 · 阻塞/互斥与前端 P1

- `lib/serve.js`：`apiClean` 走 `withEngineLock`/mutating 串行队列；`restore.create` 移出主线程（worker/子进程或默认不勾选）；`schedule run` 后台 job/子进程 + 进度；`schtasks` 异步化。
- GUI：全局忙碌态（cleanByType/bulkLowRiskClean/硬链接/恢复全程禁用）；默认不勾选系统还原点；`api()` 超时/Abort；`view-audit.js:38` `<br>` 修复；`crossVolume` 禁点；历史只读禁深扫；dupes 截断提示；清理后刷新 + 持久收据/「去恢复」按钮（对接审计/恢复索引）。
- `gui/shell/MainForm.cs`/`Program.cs`：`NavigationStarting` 仅允许 `http://127.0.0.1:{port}`；`NewWindowRequested` 取消；`ProcessFailed` 处理；token 按源注入；静态响应加 CSP/`X-Content-Type-Options`（`lib/serve.js`）。
- 安装器：`installer/disk-clean-ui.iss` 下载 bootstrapper 补 SHA256（`DownloadTemporaryFile` 第三参）。
- 测试/注入（可自动化项）+ 手动验证记录。

## v0.44.0 · 并发契约与单源收口（P2 架构）

- `lib/engine-core.js`：模块级状态移入 `createEngine` 闭包（或 `run()` 串行锁 + 修正 AGENTS.md/注释/测试）；`sigtermRequested` 实例化/重置。
- `lib/serve.js` `jobs`/`previews` 进 `start()` 闭包；MCP 队列加超时/取消传播。
- 单源：`lib/safety.js` `checkPath` 委托 `guard`；`engine-core.writeFileAtomic` 改调 `statefile.atomicWriteFileSync`；路径键统一 `guard.normKey`（含 `token.normalizePaths`）；worker 复用父进程计划（`opts.plan`）；`suggestDenied` 目录级缓存；子树遍历合并；`dedup.js` `SKIP_SEGS` 与 guard 对齐。
- 行为等价 + 全量 + 覆盖率 + 注入。

## v0.45.0 · 前端 P2 / a11y / i18n

- a11y：`thead/scope`、progressbar/图表 ARIA、toast 去重、视图切换焦点+公告、`ageSel` label、rem 字号、forced-colors/reduced-motion；i18n 服务端文案双语与动态 key 门禁；e2e 补盲区（health/quota/mft/config/audit/取消）；`el/esc/fmtBytes` 合并；UI 结构收敛。

## v0.46.0 · 竞品借鉴（可选，逐项评估）

- 优先：声明式清理规则（winapp2.ini/CleanerML 兼容 + 安全白名单校验）；重复组「保留一份+引用文件禁选+稀疏哈希预检」。
- 其次：树图/sunburst 可视化、扫描快照 diff、操作历史+撤销面板；USN watch/便携/右键按需。

## 人工/外部（新会话不自动执行）

- 分发：NPM_TOKEN 修复/发布 0.12.x 或明确停更；WinGet PR；签名决策。
- 下次发布：最终 HEAD 重建候选一次 + 真机/Sandbox 复验 + 码头审批（人）；GUI 高 DPI/读屏、长写关窗 >60s 真人验证。

## 阻塞点（遇到即停并汇报）

1. 需要删除主机/笔记本文件或触碰 AGENTS.md 红线；
2. 测试/门禁失败且无法在放宽规则下修复；
3. 需要人工发布/审批/分发决策；
4. 重构（v0.44）出现行为差异且现有测试无法定位。
