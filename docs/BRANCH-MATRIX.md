# BRANCH-MATRIX.md — 关键模块分支矩阵与注入验证记录

> 文档状态：现行 ｜ 最后校验 2026-12-26

> 背景：`coverage/coverage-summary.json` 的行覆盖率无法可靠映射 if/else/三元/短路分支
>（V8 range 不带分支标签；评估见 [COVERAGE-BASELINE.md](COVERAGE-BASELINE.md)）。
> 本文件用**定向矩阵**补齐：对每个安全关键模块，列出决定安全结论的分支 → 触发它的测试 →
> 注入验证记录（把缺陷放回 → 测试必须变红）。新增关键分支时在此登记，并保证表里的测试文件真实存在
>（`test/docs-consistency.js` 守门）。
>
> 口径：**测试**列是回归锁；**注入**列只写实际执行过的注入验证（见 CHANGELOG 对应版本）；
> 未做过注入的分支标注“行为断言/静态锁”，不冒充注入证据。

## 1. 安全闸门与清理

| 模块 | 关键分支 / 决策 | 触发测试 | 注入验证 / 备注 |
|---|---|---|---|
| `lib/guard.js` | 16 个受保护段命中（含 `windows.old`/`$windows.~bt`/`boot`/`efi` 等曾漏项）；正斜杠/`..`/裸盘符归一化 | `test/safety-gates.js`（A3/G3）、`test/rules-integrity.js` | 行为断言；规则段由 docs-consistency D 与 guard 单源核对 |
| `lib/guard.js` | 扫描根归属段边界（`C:\UsersX` 不得命中 `C:\Users`） | `test/safety-gates.js`（A5） | 行为断言（旧前缀匹配回归） |
| `lib/guard.js` | 整理目标 `checkOrganizeDest` 拒绝 `.`/`..` 段与真实路径逃逸 | `test/safety-gates.js`（A4）、`test/organize-safety.js` | 行为断言 |
| `lib/guard.js` | OneDrive 云同步段过滤（报告/哈希/清理/整理候选） | `test/safety-gates.js`（G4）、`test/engine-edge.js` | 行为断言 |
| `lib/guard.js` | `canonKey` 8.3 短名/尾分隔符/`..` 归一；serve/工具同源 | `test/safety-gates.js`（A7）、`test/mcp-protocol.js`、`test/recyclebin.js` | 行为断言 + 短名夹具 |
| `lib/clean.js` | 白名单外路径/受保护/云同步/越界拒绝；`recycle-bin` 不依赖报告；未知类型拒绝 | `test/clean-safety.js`、`test/safety-gates.js`（B4） | 行为断言；部分路径逐项拒绝 |
| `lib/clean.js` | 0 项成功 `ok:false`；部分成功 `partial:true` + `freedBytes` 只计实测项；MCP `ok:false+partial:true` | `test/clean-safety.js`（0 项）、`test/safety-gates.js`（B4） | **D6 注入**：`partial` 恒 false → B4 变红 |
| `lib/safety.js` / `lib/rules.js` / `lib/guard.js` / `lib/engine-core.js` | A 整改保留边界：`summary.excludes` 记录；对象级否决（受保护/云同步含 `OneDrive - <组织>`/根外/排除/只读/备份树）；整子树安全（含否决项/联接点/读失败/超限拒绝整目录）；含保留项祖先不整收、展开安全叶子；旧报告/空 roots 拒绝整目录；只读/云/备份不进垃圾/陈旧/老旧/空目录/重复/年龄展开 | `test/remediation-a.js`、`test/app-cache-rules.js`、`test/clean-safety.js` | **2026-12-29 注入**：移除子树安全检查 / 旧报告拒绝 / 备份树否决 → `remediation-a` 均变红（详见 `docs/REMEDIATION-2026-12-29.md`） |
| `lib/clean.js` / `lib/mcp/tools.js` / `lib/serve.js` / `lib/worker-tasks.js` / `gui/web/home-report.js` | B 整改对象绑定：计划身份（文件/重复摘要/空目录/子树/回收站快照）+ `planId`；执行前复核；游标内嵌 cutoff；上游不截断；部分失败只重试失败项；GUI 批量预览失败停止/空数组执行拒绝 | `test/remediation-b.js`、`test/gui-e2e.js`（4b2）、`test/mcp-protocol.js` | **2026-12-29 注入**：移除执行前复核 / 重复内容复核 / 500 截断 / 游标截止复用 → `remediation-b` 均变红 |
| `lib/clean.js` / `lib/audit.js` / `bin/disk-clean.js` / `lib/mcp/tools.js` / `lib/serve.js` | C 整改收据与空间：逐项状态/原因/恢复键；回收站 2→0/2→1/2→2/枚举失败/空/审计失败；`estBytes`/`logicalRemovedBytes`/`recycledConfirmedBytes`/`space` 分列（未知不推算、允许 0/负）；父子不重复；CLI 退出码 0/2/1 | `test/remediation-c.js`、`test/age-clean.js` | **2026-12-29 注入**：回收站 2→1 误报完成 / CLI 空循环 / 空间未知归零 / 审计失败吞掉 / 测量不完整恒真 → `remediation-c` 均变红 |
| `lib/clean.js` / `lib/recyclebin.js` / `lib/recycle-index.js` | 收据语义（R2，v0.25.0）：无逐项行不凭 `OK N` 强标 moved（按存在性判定，不能证明即 failed）；`recoveryUnverified` 时 `recycledConfirmedBytes` 只计有 `recoveryKey` 的 moved 项并单列 `recycledUnverifiedBytes`；`currentUserSid` 失败不缓存且 whoami 用 System32 绝对路径优先；`cleanedPathSet/cleanedKeySet` 只认 `status==='moved'`（清空回收站按 `removed`），排除失败项/error 条目/通配符 | `test/remediation-c.js`（R2 三组）、`test/remediation-f.js`（R2 currentUserSid 重试） | **v0.25.0 注入**：恢复 okCount 回退 / 确认量计入全部 moved / cleanedPathSet 纳入失败项 / SID 失败缓存 null → 4 组均红（详见 CHANGELOG） |
| `lib/engine-core.js` / `lib/organize.js` / `lib/worker-tasks.js` / `lib/mcp/tools.js` / `lib/serve.js` / `bin/disk-clean.js` | D-a：快捷方式恢复逐项 `RESTORE i OK/FAIL` + 期望数比较（部分失败 partial 且保留待办映射）+ `runPS` 120s 超时；硬链接 `x.warning` 经 worker 透出 MCP/HTTP/CLI；整理/快捷方式 map 写入失败 `mapWriteError/mapWarning` partial；回收站脚本 PS5.1 数组展平 | `test/remediation-d.js`、`test/organize-plan.js`、`test/organize-safety.js`、`test/task-runner.js`、`test/serve-integration.js`、`test/mcp-protocol.js` | **2026-12-30 注入**：期望数比较/超时/worker 告警/mapWriteError/organize mapWarning/PS 嵌套数组 6 组 → `remediation-d` 均变红；真实 MCP E2E 在 CI 实测通过 |
| `gui/shell/MainForm.cs` / `gui/shell/Program.cs` / `lib/serve.js` | D-b：查询在途任务失败返回 -1（未知）；关窗确认/等待把未知当可能仍有任务；超 60 秒只告警继续等待不强杀；serve shutdown 仅清只读并等待 mutating | `test/remediation-d.js`（源码契约）、`test/serve-integration.js` | **2026-12-30 注入**：C# 查询返 0 / serve 恢复 `killActiveSync` → 变红 |
| `lib/recycle-index.js` / `lib/clean.js` / `bin/disk-clean.js` / `lib/mcp/tools.js` / `lib/serve.js` | D-c：清理成功项写独立恢复索引（锁+原子写）；三端 `recycle list/restore` 统一审计+索引并集匹配（排除恢复审计）；恢复后移除索引；审计轮转后仍可恢复 | `test/remediation-d.js`、`test/recyclebin.js`、`test/mcp-protocol.js`、`test/cli-and-config.js` | **2026-12-30 注入**：不写恢复索引 → 变红 |
| `lib/quick-roots.js` / `lib/engine-core.js` / `lib/mcp/tools.js` / `bin/disk-clean.js` / `gui/web/home-report.js` | E：浏览器 profile 超 50 标 `browserProfilesTruncated/truncated`；quickScope 透传 Markdown（zh/en）、CLI scan/report、MCP disk_report（默认+section）、HTTP /api/report、GUI `#quickScopeNotice` | `test/remediation-e.js`、`test/quick-scan.js`、`test/gui-e2e.js`、`test/gui-i18n.js`、`test/cli-i18n.js` | **2026-12-30 注入**：截断标志丢失 / MCP 透传丢失 / Markdown 范围段丢失 3 组 → `remediation-e` 均变红 |
| `lib/clean.js` | 近似重复组（`approx`）拒绝清理；便携白名单逃生通道只认精确临时段 | `test/clean-safety.js`、`test/safety-gates.js` | 行为断言 |
| `lib/age.js` / `lib/clean.js` | `--older-than`：duration 解析；mtime+birthtime 任一较新即判否（atime 不参与）；junk-temp 子树年龄展开（全旧才收整目录，混合目录不收）；stale-large/old-files 过滤 | `test/age-clean.js` | **v0.12 注入**：去掉 birthtime 判断 / 关闭展开 / 忽略过滤 → 均变红 |
| `lib/mcp/tools.js` | `olderThan` 进 `confirmToken` payload；dry-run 展开路径登记进会话账本 | `test/mcp-protocol.js`（A9e） | **v0.12 注入**：payload 丢 `olderThanMs` → A9b 变红；去掉 `ledger.registerPaths` → A9e 变红 |
| `lib/rules.js` / `lib/clean.js` | 应用缓存规则（Chrome 本地模型 / D3DSCache / NVIDIA DXCache / uv / npm）精确段匹配；`--older-than` 展开项在 whitelist 根目录之下放行 | `test/app-cache-rules.js` | **v0.13 注入**：删 uv 规则 / 放宽 npm 与 uv 条件 / 撤回 underWhitelisted → 均变红 |
| `lib/rules.js` | 垃圾规则位置锚（P1-4）：`users,<用户名>,appdata,(local\|roaming\|locallow)` 连续链；`windows` 卷根下的 Temp/Prefetch/SoftwareDistribution；`$recycle.bin`/`windows.old` 在 `segs[0]`；标准 Edge 缓存归「浏览器缓存」 | `test/app-cache-rules.js`（2b：项目/备份同名段反例；Edge/系统正例） | **v0.16 注入**：D3DSCache 规则改回全局段匹配 → 项目目录反例变红 |
| `lib/clean.js` / `lib/engine-core.js` | 度量同源（P1-6）：目录递归统计（`measurePathBytes`；上限 50 万项/失败标 `freedBytesPartial`）；junk-temp `pathItems` 按根累计字节，`validate` 的 `estBytes` 与传入 paths 同源（旧报告回退 items） | `test/clean-safety.js`（13c）、`test/app-cache-rules.js`（pathItems） | **v0.16 注入**：`sizeBefore` 退回仅文件 → freedBytes 测试红；禁用 pathItems 分支 → estBytes 断言红 |
| `lib/worker-tasks.js` / `lib/mcp/tools.js` / `lib/serve.js` | 无报告清空回收站三面一致（P1-3）：validate/MCP/serve/worker 都允许 `recycle-bin` 无报告（非 recycle 类型仍要求报告） | `test/task-runner.js`（worker 无报告 recycle-bin dry-run）、`test/mcp-protocol.js`（A0）、`test/serve-integration.js`（7i） | **v0.16 注入**：worker 恢复无条件 `if (!rep)` → task-runner 变红 |
| `lib/clean.js` | 清理计划（v0.19）：`buildPlan` 产出不可变计划（`cutoffMs`/排序候选/`estBytes`/`estPartial`/`truncated`/`nextCursor`；`now` 与 `cutoffMs` 可注入）；`execute` 复用 `opts.plan`；游标按规范化路径键（前批删除后不漂移）；每批仍上限 `MAX_CLEAN_PATHS=500`；`pagePlan` 复用计划快照不重扫 | `test/age-clean.js`（5b：cutoff 边界、3+3+1 续跑、注入 runPS 逐批执行）、`test/serve-integration.js`（7i-b，505 候选） | **v0.19 注入**：finalizePlan 忽略 cursor → age-clean / mcp A9f / serve 7i-b 变红 |
| `lib/mcp/token.js` / `lib/mcp/tools.js` | confirm 时序（v0.19）：`peek` 先取 token 记录的 `cutoffMs` 复算展开（不重算 Date.now，防阈值漂移）；会话账本校验先于 `consume`（账本拒绝不消耗一次性 token）；`cursor` 进 token payload 绑定 | `test/mcp-protocol.js`（A9f 游标绑定 / A9g 账本不耗 token + planOptsForClean） | **v0.19 注入**：planOptsForClean 丢 cutoffMs → A9g 红；账本拒绝时删 token → A9g 红；payload 去掉 cursor → A9f 红 |
| `lib/worker-tasks.js` | clean worker 沿用父进程传入的 `cutoffMs` / `cursor`（不在子进程重算阈值），输入是父进程计划的本批路径（≤500） | `test/task-runner.js`（worker cutoffMs 用例） | **v0.19 注入**：worker 不传 cutoffMs → task-runner 变红 |
| `bin/disk-clean.js` / `lib/cli-args.js` | CLI `clean --continue`：布尔开关（不吞类型）；复用一份计划逐批切片执行；`MAX_CLEAN_BATCHES=1000` 保护；始终需 `--yes`；`recycle-bin` 拒绝 `--continue` | `test/age-clean.js`（CLI dry-run --continue、recycle-bin 拒绝）、`test/cli-and-config.js`（T14 解析） | 行为断言（不触碰真实回收站） |
| `lib/rules.js` | 开发缓存位置锚（v0.20）：Playwright `AppData\Local\ms-playwright`、pip `AppData\Local\pip\Cache`、PyTorch `~/.cache/torch/hub` 进入 `JUNK_RULES` + `JUNK_TEMP_LABELS`；`READONLY_RULES`（Ollama / HuggingFace / LM Studio 模型、WSL/Docker `.vhdx`、ProgramData NVIDIA/LGHUB/Package Cache）与 `JUNK_RULES`/`JUNK_TEMP_LABELS` 互斥 | `test/app-cache-rules.js`（正反例/rootCases/2c） | **v0.20 注入**：删 PyTorch 规则 / 把 Ollama 加进 JUNK_TEMP_LABELS / 去掉 vhdx fileLevel → 变红 |
| `lib/engine-core.js` / `lib/report.js` / `gui/web/home-scan.js` | 只读清单 `manual-cleanup` 建议（AI 模型聚合根、vhdx 记文件本身；只统计不清理；Markdown 表 + GUI `#manualCleanupCard` 无清理按钮 + execSummary `review`；`clean` 不接受该类型、`pathsFromReport` 不提取） | `test/app-cache-rules.js`（4b）、`test/gui-e2e.js` | **v0.20 注入**：只读路径混入 junkPaths → app-cache 4b 红；去掉 GUI 卡片 → gui-e2e 变红 |
| `lib/mftscan.js` | MFT 边界加固（v0.21）：`applyFixup` USA 越界返回 false；属性头/len 越界保护（`parseRecord`/`parseRunsInfo`/`readAttributeListEntries` 不抛 RangeError）；ATTRIBUTE_LIST 条目 >256 标 `truncated` 且 `mergeAttributeListData` 透传为保守告警；DATA 扩展项 >64 保守截断；`zeroReads` 进 `warnings`/`mftReadIssues`；`clusterSize < 1024` 显式拒绝 | `test/mft-cache.js`（12a–12e） | **v0.21 注入**：`applyFixup` 越界改回 true / 去掉 `zeroReads` 告警条件 / 去掉 `clusterSize` 拒绝 → 均变红 |
| `lib/mftscan.js` | `deriveResult` 路径缓存（沿途祖先一并写 `nameCache`）+ 目录按深度逆序聚合（O(records)）；与旧实现逐字段一致（30 棵随机树差分为 0） | `test/mft-cache.js`（12f + 既有 13 组）、`docs/BENCHMARKS.md` §2.4 | 行为/差分验证（性能优化，无安全分支） |
| `lib/programs.js` / `lib/engine-core.js` / `lib/statefile.js` | 程序证据落盘 TTL 缓存（`cache/programs-signals.json`，默认 24h；`--refresh` 强制重采；`DSK_PROGRAMS_CACHE=0` 关闭）；statefile 原子写、版本/时间戳校验、损坏/过期/未来时间降级重采；`suggestUnusedPrograms({refresh})` | `test/programs-usage.js`（6） | **v0.21 注入**：`readDiskSignals` 恒返回 null → 缓存命中断言变红 |
| `lib/engine-core.js` | `staleFiles` 收集即按 `STALE_LARGE_MIN` 过滤（内存上界优化，行为等价） | `test/engine-edge.js`（OneDrive 排除）、`test/age-clean.js` 等既有断言；`docs/BENCHMARKS.md` §2.4 | 行为等价（性能优化，无注入） |
| `lib/quick-roots.js` / `lib/engine-core.js` / `bin/disk-clean.js` / `lib/mcp/tools.js` | 定向快速垃圾扫描（v0.22）：按规则锚点枚举现存垃圾根（每 profile Temp/开发缓存/浏览器 profile 缓存 + Windows Temp·Prefetch·Update 缓存；跳过 Public 等、只读 AI 模型不入列；`maxProfiles=50`/`maxRoots=200` 截断）；`--quick` / `quick:true` 替换 roots 走同一 walk/schema（`quick:true`、`quickScope`、`summary.roots`=垃圾根；不做 MFT 预扫；需恰好一个根）；clean 白名单/guard/token 不变 | `test/quick-scan.js`、`test/mcp-protocol.js`（A9h） | **v0.22 注入**：枚举不跳过 Public/模型目录 / 去掉 `quick:true` 标记 / 去掉多根拒绝 → 变红 |
| `lib/programs.js` / `lib/engine-core.js` | 程序使用证据：Prefetch/UserAssist 匹配（高/低置信度）、无证据语义（prefetch-unavailable / no-evidence）、`unused-programs` 只读建议（review，不进清理） | `test/programs-usage.js` | **v0.14 注入**：破坏 `parsePrefetchName` / 去掉 no-evidence 候选 / 禁用 UserAssist 回退 / 去掉引擎 push → 均变红 |
| `lib/mftscan.js` | USA fixup（扇区末 2 字节被 USN 覆盖必须还原）；ATTRIBUTE_LIST 扩展 DATA extent 合并（失败保守截断）；full-read 记录号与槽位校验（不符跳过并计数告警）；短读只推进已消费记录并重试；多 extent VCN 跳变映射 | `test/mft-cache.js`（§9/§11） | **v0.15 注入**：跳过 `applyFixup` / 去掉槽位校验 / 短读退回 break / 不合并扩展 extent → 见 CHANGELOG |
| `lib/mftscan.js` | 盘符形态统一（P1-1）：`scan()` 入口 `drive = driveKeyOf(drive)`（`C:`），openVolume/usn/deriveResult/meta 全链路一致；`topDirs`/`dirsFull` 复用 `topFilePath`（跨 `D:`/`D:\` 命中缓存且无双反斜杠） | `test/mft-cache.js`（§5b 带尾斜杠盘符缓存命中） | **v0.16 注入**：去掉入口归一 → §5b 变红 |
| `lib/recyclebin.js` | `restore` 拒绝非 `$I` 前缀且不在回收站列表的 key（P3-6） | `test/recyclebin.js`（6d 等行为夹具） | **D1 注入**：去掉前缀校验 → `test/recyclebin.js` 变红 |
| `lib/recyclebin.js` | fallback `restorable:false`、非绝对原路径拒绝；`$I/$R` 解析与重名改名 | `test/recyclebin.js`（夹具） | 行为断言（不触碰真实回收站） |
| `lib/restore.js` | `restore.ps1` 唯一临时名 + 执行后清理；还原点失败告警不阻断 | `test/restore.js` | **D1 注入**：不清理 ps1 → 创建后存在断言变红 |
| `lib/organize.js` | 批次内容摘要绑定（同数量不同内容拒绝）；partial 回滚保留失败项为原批次 | `test/organize-plan.js`（§4/§5） | 行为断言 |
| `lib/organize.js` | apply 全链（移动+快捷方式+审计）与 rollback 全程持 `organize-map` 锁；异步锁可重入 | `test/organize-plan.js`（§6）、`test/statefile.js`（嵌套 withLock） | **D2 注入**：去掉异步重入/绕过 rollback 锁 → 变红（子进程探测 `ACQUIRED`） |
| `lib/dedup.js` | 近似重复组拒绝硬链接；扫描根受保护/非目录拒绝；跨卷组拒绝 | `test/safety-gates.js`（A1/A2）、`test/dedup-cross-volume.js`（§3/§4） | 行为断言 |
| `lib/dedup.js` | PowerShell 回退用 JSON 数据文件 + `-File`（特殊字符文件名不注入） | `test/dedup-cross-volume.js`（§5） | **D1 注入**：改回 `-Command` 拼接 → 测试变红 |
| `lib/dedup.js` | 全局 IO 信号量上界（≤16）；重复检测/硬链接/回滚结果 | `test/dedup-cross-volume.js`（§6）、`test/task-runner.js` | **D5 注入**：绕过信号量 → 峰值 64 > 16 变红 |
| `lib/oddities.js` | `lstat` 不跟随链接；maxFiles 停止遍历；目录级 guard（普通文件词法检查仍排除 `windows` 等） | `test/oddities.js`（§1/3b/5/6/7） | **D5 注入**：改回逐文件 guard → 调用 38 次变红 |

## 2. 状态、缓存与锁

| 模块 | 关键分支 / 决策 | 触发测试 | 注入验证 / 备注 |
|---|---|---|---|
| `lib/statefile.js` | 跨进程锁（`wx`）、过期/死进程破锁、代际校验、可重入、心跳不改他人锁、超时；v0.33.0：`open('wx')`/`unlink` 瞬时 `EPERM/EACCES/EBUSY` 视为占用并重试（持续错误到 `timeoutMs` → `LOCK_TIMEOUT`） | `test/statefile.js`（并发/锁/嵌套 + 4b 确定性 EPERM 注入）、`test/organize-plan.js` | **D2 注入**：嵌套 withLock 超时、防删他人锁均变红；**v0.33.0 注入**：EPERM 分支改回 throw → 重试断言红；releaseLock 去重试 → 锁残留断言红 |
| `lib/statefile.js` | 原子写（临时文件+rename 重试；v0.33.0：open/write/close 瞬时重试、失败保留错误码）、CAS 冲突、损坏 JSON 拒绝覆盖 | `test/statefile.js` | 行为断言；**v0.33.0 注入**：原子写失败丢 `code` → 断言红 |
| `lib/audit.js` | 锁内追加 + 阈值轮转 + 原子替换；连续追加 stat 缓存 | `test/statefile.js`（§12/§13）、`test/mcp-protocol.js`（A14） | **D5 注入**：禁用快路径 → 20 次 stat 变红 |
| `lib/mftcache.js` | 快照解码校验和/版本/meta/记录数/严格递增；压缩炸弹按 recordCount 限长 | `test/mft-cache.js`（§1/§6） | **D4 注入**：恢复 4GB 上限 → 压缩炸弹断言变红 |
| `lib/mftcache.js` | 失效矩阵：卷序列号/几何/日志 ID/日志回绕/检查点超前/规则变化/脏记录越界/record mismatch | `test/mft-cache.js`（§2/§6） | 行为断言（合成 NTFS 镜像） |
| `lib/mftcache.js` | 命中 `saved:false`；`crossCheckHit` 盘符/记录数/分类合计校验；失败回退全量重建 | `test/mft-cache.js`（§5/§6j） | **D4 注入**：`saved:true`、`crossCheckHit` 恒 null → 变红 |
| `lib/mftscan.js` | `parseRunsInfo` 检测 ATTRIBUTE_LIST/起始 VCN/lastVCN 并持久化告警（全量/增量/命中/配额透出） | `test/mft-cache.js`（§9）、`test/mft-twophase.js` | **D4 注入**：关检测/去持久化 → 变红 |
| `lib/mftscan.js` / `lib/topn.js` | `topFiles` Top100 最小堆与降序输出；两阶段 MFT 概览不参与清理决策 | `test/mft-cache.js`（§10）、`test/mft-twophase.js` | **D5 注入**：禁用堆替换 → TopN 断言变红 |
| `lib/mcp/tools.js` | 报告指纹缓存（size+mtime+ctime 身份）与改写后失效；两阶段 token 绑定/一次性/过期/跨会话 | `test/report-provenance.js`（§5）、`test/mcp-protocol.js`（A9b/A9c/A6c） | **D5 注入**：禁用指纹缓存 → 读取 2 次变红；**D6** A9b 不再条件跳过 |
| `lib/mcp/ledger.js` | 会话内路径账本：clean/organize/dedup/recycle restore 只接受本会话 scan/report/plan/scan/list 返回过的路径/键；自造/跨会话路径拒绝；清理/整理/硬链接的白名单或 guard 拒绝仍先按原文案返回 | `test/mcp-protocol.js`（A6/A9d/A11/A14b）、`test/safety-gates.js`（B4） | **R2 注入**：`missing` 恒返回 `[]` → A6 未扫路径被接受变红 |
| `lib/mcp/tools.js` | 工具级进度流：长工具（scan/clean/organize/dedup/health/quota/mftscan/similar/oddities）带 progressToken 时起始即发进度，无 token 不发 | `test/mcp-protocol.js`（A15/A15b） | **R2 注入**：去掉 oddities 起始进度 → A15b 变红 |
| `lib/mcp/job-store.js` / `TaskRegistry` | 后台任务记录/结果落盘（jobs/<id>.json，原子写）；重启加载已完成任务；运行中残留标 failed+interrupted；TTL 过期返回 `JOB_EXPIRED` 并删文件；`JOB_FINISHED`/`JOB_NOT_FOUND` 区分；maxJobs 容量淘汰清理磁盘 | `test/task-runner.js`（§13/§14）、`test/mcp-protocol.js`（A13） | **R3 注入**：去掉完成回写 → 重启查询变红；禁用中断标记 → crashedjob 变红；跳过 TTL 删文件 → 过期文件断言变红 |

## 3. 服务、任务与 GUI

| 模块 | 关键分支 / 决策 | 触发测试 | 注入验证 / 备注 |
|---|---|---|---|
| `lib/serve.js` | 鉴权（Bearer 头/拒绝 query token/401）、Host 校验 403、方法 405、畸形 URL 400、静态越界 403 | `test/serve-integration.js`（§1–5c/7g）、`test/serve-routes-golden.js` | 行为断言 |
| `lib/serve.js` | 写通道预览绑定（R1，v0.24.0；v0.40.0 补齐 dedup hardlink 与 recycle restore）：`/api/clean`、`/api/organize apply/rollback`、`/api/dedup rollback`、`/api/dedup` 硬链接合并、`/api/recycle/restore` 执行必须回传预览签发的一次性 `planId`（TTL 10min、`DSK_PREVIEW_TTL_MS` 可注入）；按登记参数重算并比对计划指纹/组签名/keys；拒绝单请求直发/伪造/复用/过期；GUI 对应流程先预览再带 `planId` 执行 | `test/serve-integration.js`（7g/7m/7p）、`test/remediation-a/c/d/f.js`、`test/gui-e2e.js`（R1 断言）、`test/gui-smoke.js` | **v0.24.0 注入**：跳过 clean 绑定 / organize apply 接受任意 items / dedup rollback 忽略 dryRun → 3 组均红；**v0.40.0 注入**：跳过 dedup hardlink planId / 跳过 recycle restore planId → 2 组均红 |
| `lib/recyclebin.js` / `lib/dedup.js` / `lib/schedule.js` / `lib/clean.js` / `lib/statefile.js` / `lib/safety.js` / `lib/mcp/*` / `bin/disk-clean.js` | 边界修复（v0.41.0）：`$I` 大小写统一；硬链接回滚复制失败删半成品还原备份；MCP 排队取消跳过执行；organize/dedup 账本先于 token 消费；`disk_clean` partial 走结构化结果；`disk_safety_check` 对齐 `safety.checkPath`（只读/排除/根/备份）；CLI rollback 部分失败退出 2；`schedule.remove` 区分任务不存在与权限/查询失败；0 字节条目 `hasOwnProperty`；锁自校验清理自有锁；`pathIdentity` 流式哈希 | `test/recyclebin.js`、`test/remediation-d.js`、`test/mcp-protocol.js`（A9e/A9f/A11b/A15）、`test/cli-and-config.js`、`test/age-clean.js`、`test/statefile.js`、`test/safety-gates.js` | **v0.41.0 注入**：13 组均红（`$i` 大小写 / 回滚半成品 / 队列取消 / 账本顺序×2 / partial 提前返回 / safety_check 闸门 / CLI 退出码×2 / schedule 权限 / 0 字节 / 锁自校验 / pathIdentity 流式） |
| `lib/serve.js` / `test/*` | 测试加固（R6，v0.28.0）：`mutatingWaitStep` 行为断言（-1 未知不归零、超 60s 仅告警一次、永不 done）；engine-edge 显式 `SKIP-RECORD`（symlink+junction 均不可用即失败，`DSK_ALLOW_SKIP_LINKS=1` 可显式降级）；gui-e2e quickScopeNotice 正负例；remediation-f MCP/HTTP 走真实 worker + preload；capability-matrix 提取 case 前剥注释 | `test/remediation-d.js`、`test/engine-edge.js`、`test/gui-e2e.js`、`test/remediation-f.js`、`test/capability-matrix.js` | **v0.28.0 注入**：不剥注释+ghost case / -1 当已归零 / 无条件渲染 notice / worker 丢 recoveryUnverified / 强制链接失败 → 5 组均红 + ghost 探针绿（详见 CHANGELOG） |
| `lib/ps.js` / `lib/clean.js` / `lib/guard.js` | 架构收敛（R9，v0.31.0）：PowerShell 执行统一（UTF-8 前缀/超时/maxBuffer；programs 补前缀）、收据字段 `resultReceipt` 单源（MCP/HTTP）、路径键 `guard.normKey` 单源（safety/clean/engine-core） | `test/remediation-f.js`（F3 ps 行为+接线）、`test/remediation-c.js`（R9） | **v0.31.0 注入**：ps.js 去 UTF-8 前缀 / resultReceipt 丢 logicalRemovedBytes / normKey 不去尾斜杠 → 3 组均红 |
| `lib/engine-core.js` / `lib/guard.js` / `lib/clean.js` | UNC 根与逃生审计（R7，v0.30.0）：`splitSegs` 剥 `\\server\share` 前缀、`rootPathOf` 保留 UNC 前缀；`guard.canonKey` 对 UNC 走词法归一（不做可能阻塞/触网的 realpath）；`safety.checkPath` UNC 根内外判定；junk-temp 临时段逃生 `escapedWhitelist` 写入审计 | `test/engine-edge.js`（R7）、`test/remediation-c.js`（R7 审计） | **v0.30.0 注入**：splitSegs 不剥前缀 / rootPathOf 丢前缀 / canonKey UNC 不归一 / 审计不写 escapedWhitelist → 4 组均红 |
| `lib/serve.js` / `gui/web/*.js` | GUI 快扫与无报告清理中心（R4，v0.26.0）：`/api/scan` 透传 `quick:true` → `--quick`，多根 + quick 400；GUI 快扫开关（多盘拦截、确认弹窗提示不覆盖全盘）；无报告启动 `renderNoReport` 展示清理中心（回收站可用、其他禁用） | `test/serve-integration.js`（7q）、`test/gui-e2e.js`（3b/9b） | **v0.26.0 注入**：不透传 `--quick` / 去掉多根 400 / GUI 不发 `quick` / 无报告回收站仍禁用 → 4 组均红 |
| `lib/serve.js` | 扫描单飞 409；报告指纹/roots 归属；旧报告被覆盖后 `report:null/reportOverwritten`；失败不回落旧报告 | `test/serve-integration.js`（7o） | **D3 注入**：去掉单飞/无条件读报告 → 变红 |
| `lib/serve.js` | 进度/取消临时文件完成即删；启动清理过期残留；`/api/oddities` 走 worker + maxFiles 校验 | `test/serve-integration.js`（7n/7o） | **D3 注入**：跳过清理、去掉 maxFiles、改坏 worker 接线 → 变红 |
| `lib/serve.js` | 回收站恢复只允许工具清理集合；报告归档只接受历史目录内文件名 | `test/serve-integration.js`（7g/7h） | 行为断言 |
| `lib/serve.js` | shutdown 只杀只读任务、等待 mutating（60s 宽限）+ GUI 关窗通过 `/api/tasks/active` 等待 | `test/serve-integration.js`（静态锁 + 行为兜底）、`test/task-runner.js`（§9） | 语义由 task-runner §9 行为兜底（只读被杀/mutating 不受 `killReadOnlySync` 影响） |
| `lib/task-runner.js` | mutating 不可取消/不设 kill 定时器；只读可取消/超时；`killReadOnlySync` 不杀 mutating | `test/task-runner.js`（§6/§7/§9） | 行为断言 |
| `lib/task-runner.js` | kill 无响应兜底 settle；AbortSignal 监听移除；陈旧 `dsk-task-*` 清理；TaskRegistry 结果 TTL | `test/task-runner.js`（§11/§12/§10/§13） | **D3 注入**：去掉兜底/不移除监听/禁用清理/禁用 `_prune` → 逐项变红 |
| `lib/engine-core.js` | 全局 IO 信号量上界（≤64）；文件根/非目录根拒绝；`--roots-json` 含分号路径；`--exclude` 尾斜杠 | `test/engine-edge.js`（D1/D5）、`test/engine-smoke.js` | **D5 注入**：绕过信号量 → 峰值 150 > 64 变红；D1 各输入边界注入见 CHANGELOG |
| `gui/web/*.js` / `test/gui-e2e.js` | 首次三步引导（localStorage 记忆）；3 个任务入口卡片（扫描聚焦/去重/整理）；扫描范围确认；回收站不可逆勾选与焦点；历史报告只读禁用破坏性按钮；真实 `/api/clean` dry-run 路径展示；运行时 i18n 抽样；高 DPI/AX | `test/gui-e2e.js`、`test/gui-smoke.js`、`test/gui-i18n.js` | **D6 注入**：stub 拦截 junk dry-run → 确认弹窗无真实路径变红；**R4 注入**：禁掉引导显示 → “首次启动应显示三步安全上手引导”变红 |
| `gui/web/*.js` / `lib/serve.js` | 可执行摘要三接口同源下发（`/api/scan/status`、`/api/report`、`/api/reports?file=`）+ GUI 摘要卡与风险列（P1-2） | `test/serve-integration.js`（7d/7h/7i）、`test/gui-e2e.js`（启动/扫描完成/历史三路径 `#execSummaryCard`） | **v0.16 注入**：`boot.js` 不再传 `execSummary` → gui-e2e 启动断言变红 |
| `gui/web/home-report.js` / `lib/serve.js` | GUI 分批续跑（v0.19）：`/api/clean` 接收 `cursor` 并返回 `truncated/nextCursor/remaining/totalCount/estPartial`；确认弹窗显示剩余，执行后弹「继续清理」以 nextCursor 重新预览下一批 | `test/gui-e2e.js`（4c）、`test/serve-integration.js`（7i-b） | **v0.19 注入**：去掉继续清理弹窗 → gui-e2e 4c 变红 |
| `gui/shell` + installer | `asInvoker`；安装器内嵌引擎哈希 fail-closed；CI 构建/attest | `test/version-consistency.js`、`test/ci-workflow.js`、`test/release-gate-args.js` | **D6 注入**：缺失哈希改回 WARN、删 `.engine.sha256` 写入 → 变红 |
| `scripts/publish-release.ps1` | 拒绝重发已发布版本；tag commit == HEAD；重发 build commit == tag commit；审批门禁参数正确传递 | `test/release-gate-args.js`、`test/approval-gate.js`、`test/release-env.js`、`test/update-release-status.js` | 行为/静态断言（v0.10.0 起的既有证据见 CHANGELOG） |

---

## 维护规则

1. 修改上述任一模块的安全分支时，先找到本表对应行 → 跑对应测试 → 需要时补测试并做**注入验证**
   （把缺陷放回，测试必须变红）；把注入记录写进当次 CHANGELOG。
2. 新增安全关键模块或新分支：在表里加行 + 引用真实测试文件（门禁会检查测试路径存在）。
3. 本表不替代行为测试：表中的“测试”列必须是能独立运行的套件，不是对源码文本的正则检查
   （D6 已把 B3/B4/B6/G7 等关键断言改为行为断言）。
