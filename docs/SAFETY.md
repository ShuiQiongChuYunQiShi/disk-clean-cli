# SAFETY.md — 安全模型、威胁模型与边界

> 文档状态：现行 ｜ 最后校验 2026-12-28

> 面向用户、维护者与审计者：回答“为什么敢让这个工具在整盘上跑”、它守住了哪些不变量、
> 以及**它不担保什么**。实现细节与代码位置以本文件引用为准；分支级验证矩阵见
> [BRANCH-MATRIX.md](BRANCH-MATRIX.md)，覆盖率与分支评估见 [COVERAGE-BASELINE.md](COVERAGE-BASELINE.md)。

---

## 威胁模型

### 我们在防什么

| 威胁 | 典型场景 | 防线（代码/测试） |
|---|---|---|
| **误删系统/用户关键数据** | 扫描根是盘根、路径在 `C:\Windows` / `Program Files` / `ProgramData` 等；用户没看清就点执行 | `lib/guard.js` 受保护段 16 项；所有清理/整理/硬链接/恢复动作默认 **dry-run**，CLI 需 `--yes`、MCP 需 `confirm:true` + 一次性 `confirmToken`、GUI 二次确认并列出路径 |
| **特殊文件名/参数注入命令** | 文件名含 `$`、反引号、`&`、`;`、引号、空格；PowerShell `-Command` 字符串拼接被当成变量/命令求值（P1-15 曾真实存在） | 所有 PowerShell 调用走 `-File`/`-EncodedCommand` 或 **JSON 数据文件 + `-File` 位置参数**（`lib/dedup.js` 硬链接回退、`lib/restore.js` 还原点）；路径传参改 JSON 数组（`--roots-json`）；`test/dedup-cross-volume.js` 用特殊字符文件名做真实硬链接回归 |
| **重解析点/联接点借道** | `C:\Documents and Settings` junction 抢占 `visited` 让真实 `C:\Users` 被跳过；根内 junction 指向根外；链接伪装成普通目录/文件 | 遍历用 `dirent.isSymbolicLink()` 直接跳过（不跟随）；`guard.checkDestructivePath` 同时校验词法路径与 `canonKey`（realpath 归一、8.3 短名/别名）；`oddities` 用 `lstatSync` 不跟随；`test/junction-guard.js`、`test/safety-gates.js` A4/A7、`test/oddities.js` 守门 |
| **路径穿越/任意文件读写** | HTTP 查询串 `?file=../../config.json`、静态托管 `..%2f` 越界；`/api/scan` 的 `report` 覆盖任意文件；整理目标 `C:\整理区\..\boot\x` | `path.relative` 语义判断包含关系（拒绝前缀兄弟目录）；`/api/scan` 报告路径限制在状态目录内；`/api/reports?file=` 只接受历史目录内文件名；`checkOrganizeDest` 拒绝 `.`/`..` 段并二次校验真实路径（`test/serve-integration.js`、`test/serve-routes-golden.js`、`test/safety-gates.js` A4） |
| **云同步误伤/隐式下载** | 对 OneDrive 占位文件做哈希触发下载；清理/整理/去重触碰同步目录 | `guard.isCloudSyncPath`（精确段匹配）在清理/整理/硬链接/相似图片/去重/整理候选全链路过滤；报告只统计不哈希；`test/safety-gates.js` G4、`test/engine-edge.js`、`test/safety-gates.js` 行为断言 |
| **两阶段确认被绕过/重放** | 只传 `confirm:true`、伪造 paths、旧 token 重放到新报告、跨会话复用、过期 token | `lib/mcp/token.js`：一次性、10 分钟 TTL、绑定工具/动作/规范化 payload/当前报告内容指纹/会话；报告变化（含同大小改写）即失效；每会话 token 上限防内存膨胀；`test/mcp-protocol.js` A9b/A9c、A6c |
| **并发/崩溃损坏状态** | 两进程同时清理导致审计/回滚映射丢更新；整理移动后快捷方式落到错误批次；扫描报告串号；临时文件残留 | `lib/statefile.js` 锁 + 原子写（临时文件 + fsync + rename 重试）+ CAS；锁心跳/代际校验/可重入；`/api/scan` 单飞并按报告指纹/roots 绑定任务；`organize` 全程持 `organize-map` 锁；`test/statefile.js`、`test/organize-plan.js`、`test/serve-integration.js` 7o 守门 |
| **半完成/误判成功** | `clean` 0 项成功却返回 `ok:true`；3/5 成功当全部成功；mutating 任务被硬杀 | `clean.execute` 0 成功 `ok:false`、部分成功 `partial:true` + 非 0 退出码；MCP 把 `ok:false` 映射 `isError`；mutating 子进程不可取消/不设 kill 定时器，serve 关闭与 GUI 关窗等待 `activeMutatingCount` 归零（60s 宽限后才兜底并记日志） |
| **缓存把旧数据当现状** | 旧报告/旧 MFT 快照/旧 token 被当成当前磁盘；缓存损坏/压缩炸弹/ATTRIBUTE_LIST 截断 | 报告带 `generatedAt`/provenance 与过期标记；MFT 快照含校验和/meta 失效矩阵/`crossCheckHit` 与 `ATTRIBUTE_LIST` 告警（结果可能偏小会明示）；临时文件唯一名 + `wx` + 失败告警；`test/mft-cache.js`、`test/report-provenance.js`、`test/statefile.js` |

### 我们不防什么（明确不在威胁模型内）

- **已取得同等/更高权限的本机恶意进程或管理员**：本工具不是沙箱/杀毒软件；它只约束“本工具自己的动作”，
  不能阻止其他程序修改/删除文件、篡改状态目录、在 guard 检查后替换路径（TOCTOU）。
- **远程网络攻击面**：GUI 服务只绑定 `127.0.0.1` 且默认要求 `Authorization: Bearer <token>`（query token 默认拒绝），
  但本工具不是抗恶意浏览器的 Web 服务；本机其他进程若窃取 token 可调用 API。
- **代码签名/供应链**：发布资产尚无 Authenticode 签名；CI attestation 只覆盖 CI 产物，不代表本机构建的 Release 资产。
  构建工具链（Node 22、Inno Setup、.NET）自身漏洞不在本项目控制范围。
- **用户主动要求的高风险动作**：清空回收站不可逆；`--yes`/confirmToken 确认后的清理/硬链接按用户意图执行；
  备份/还原点由 PowerShell `Checkpoint-Computer` 提供，系统关闭系统保护时可能不可用（会明确告警）。

---

## 安全不变量

1. **安全规则单源**：受保护段、云同步、扫描根归属、整理区目标校验只在 `lib/guard.js`；
   任何入口（CLI/MCP/GUI/引擎）都必须调用同一实现。`test/safety-gates.js` A3/A5、`test/docs-consistency.js` D 守门。
2. **默认安全**：所有破坏性操作默认 dry-run；CLI 执行需 `--yes`；MCP 执行需 `confirm:true` + dry-run 签发的
   `confirmToken`（一次性、10 分钟过期、绑定 payload/报告指纹/会话）；GUI 二次确认并展示实际路径/不可逆提示。
3. **扫描根归属与白名单**：清理候选必须来自报告建议清单/空目录清单/重复组（近似重复组 `approx` 一律拒绝硬链接），
   或显式指定且位于扫描根内；受保护路径/云同步/越界路径在 `validate` 层拒绝。
4. **不可逆操作显式化**：清空回收站是唯一永久删除动作，dry-run 展示真实条目数/大小、GUI 要求勾选确认、
   MCP 标注 `irreversible:true` 并在无报告时也允许预览；GUI 无报告启动时同样展示清理中心（回收站可用，
   其他清理类型禁用并提示先扫描）。快扫（`--quick`）只缩小扫描范围（单根），不改变任何清理白名单/guard/token。
5. **可追溯与可回滚**：清理/整理/硬链接/恢复写审计（JSONL，锁内追加 + 原子轮转）；整理与硬链接写撤销映射
   （原子写 + 锁）；`organize rollback` 按批次内容摘要校验，`dedup rollback` 只回滚记录内条目。
6. **执行隔离与并发边界**：长任务/写任务走子进程；只读任务可取消/超时硬杀，mutating 任务不可取消/不可硬杀；
   全局 IO 信号量限流；状态锁带心跳/代际校验/可重入；扫描单飞且报告归属经指纹与 roots 校验。
7. **失败诚实**：不把失败/取消/超时/截断说成成功（0 项成功 `ok:false`、`partial` 显式、`report:null` 不回落到旧报告、
   MFT 截断 `runlistTruncated+warning`、缓存损坏回退全量并如实标注 `saved`/`reason`）。
8. **状态目录隔离**：测试永不触碰真实 `~/.disk-clean`（静态预检 + 运行期探针 + 内容哈希快照三道防线）；
   维护者本机真实状态目录在测试前后逐字节一致（`test/all.js` T1 自检）。
9. **只读清单与清理类型隔离（v0.20）**：AI 模型缓存（Ollama `~/.ollama/models`、HuggingFace `~/.cache/huggingface/hub`、
   LM Studio `~/.lmstudio/models`）、WSL/Docker 虚拟磁盘（`.vhdx`）、`ProgramData` 更新包（NVIDIA App `ota-artifacts`、
   G HUB `depots`、`Package Cache`）只出现在 `manual-cleanup` 只读建议中（`lib/rules.js` 的 `READONLY_RULES`，与
   `JUNK_RULES` / `JUNK_TEMP_LABELS` 互斥）；`clean.validate` 不接受 `manual-cleanup` 类型，`pathsFromReport` 不会提取
   这些路径。虚拟磁盘建议压缩（`wsl --manage <发行版> --set-sparse true` / `Optimize-VHD -Mode Full` /
   `diskpart compact vdisk`）而非删除。`test/app-cache-rules.js`（2c/4b）守门。
10. **保留边界与对象级执行校验（A 整改，2026-12-29）**：扫描报告记录 `summary.excludes`；`lib/safety.js` 统一校验
    路径本身（受保护/云同步/扫描根外/排除保留/只读保留/备份树）与整棵目录子树（任一否决项、符号链接/联接点、
    读失败或超 50 万项即拒绝整目录并说明原因）。含保留项的祖先目录不整收，引擎改为展开安全叶子；
    旧报告缺 `summary.excludes`、`roots=[]` 异常报告一律拒绝整目录。MCP/HTTP/CLI/worker 共用同一校验。
11. **确认绑定实际对象（B 整改）**：清理计划记录每个候选的身份（文件大小+mtime、重复件全量摘要、空目录状态、
    目录子树签名、回收站快照 keysHash）与 `planId`；执行前重新核验，任何变化（空目录增项、重复件改写、报告替换、
    回收站增项、无法枚举）零写入拒绝并要求重新预览。游标内嵌 `cutoffMs`；上游候选不再静默截断；
    部分失败只重试 `failedPaths/retryPaths`。
12. **收据与空间分列（C 整改）**：逐项记录 `status/reason/recoveryKey` 并写入审计；严格区分 `estBytes`（预估）、
    `logicalRemovedBytes`（原路径消失的逻辑量）、`recycledConfirmedBytes`（确认移入回收站量）与 `space`
    （同卷可用空间前后采样差；无法测量为 `unknown`，允许 0/负，不凭成功推算净增）。清空回收站区分
    noop/部分/失败/未知，不得 0 次执行报成功；审计写入失败必须显式 `auditFailed`。`test/remediation-a/b/c.js` 守门。
13. **长写与关窗保护（D-b，2026-12-30）**：GUI 壳查询在途 mutating 任务失败/非 2xx 时返回 `-1`（未知），
    关窗确认与等待循环不把未知当 0；超过 60 秒只告警并继续等待，不在写入中途终止进程树；`serve` shutdown
    只清理只读任务，不再对 mutating 调用 `killActiveSync`。`test/remediation-d.js`、`test/serve-integration.js` 守门。
14. **恢复索引（D-c）与快捷方式期望数（D-a）**：清理成功且拿到回收 key 的项写入独立 `recycle-index.json`
    （锁 + 原子写），CLI/MCP/HTTP 的 `recycle list/restore` 统一从审计 + 索引并集匹配（排除恢复审计反污染），
    审计轮转后仍可恢复；快捷方式恢复逐条核对期望数，部分失败 `partial:true` 并保留待办映射；
    硬链接/整理映射写入失败显式返回告警而非静默。`test/remediation-d.js` 守门。
15. **回收站范围与未验证诚实（2026-12-30 真机发现）**：普通清理在真实/可映射路径下若 `moved` 项拿不到
    `recoveryKey`（如非交互 Session 0 下 Shell 退化永久删除），结果与审计标 `recoveryUnverified:true`，
    CLI 退出 2、MCP/HTTP 报未验证，不再声称“已移入回收站”；`snapshotRecycle` 只统计当前用户 SID
    （无 sid 条目兼容 Shell fallback/测试替身），与 `Clear-RecycleBin` 只清当前用户的范围一致；
    PowerShell 脚本统一 `[Console]::OutputEncoding=UTF8`，避免本地化异常消息在审计里乱码；
    `oddities` 默认 30s 时间预算，超时置 `timedOut/truncated` 并明确结果不完整。`test/remediation-f.js` 守门。
16. **HTTP 写通道预览绑定（R1，v0.24.0；v0.40.0 补齐）**：`/api/clean`、`/api/organize apply/rollback`、`/api/dedup rollback`、
    `/api/dedup` 硬链接合并、`/api/recycle/restore` 的执行请求必须回传 dry-run 预览签发的一次性 `planId`
    （TTL 10 分钟、上限 200、`DSK_PREVIEW_TTL_MS` 可注入）；服务端按预览登记的参数/内容重算并核对计划指纹
    （文件、报告、回收站或重复组自预览后变化即 400 拒绝），单请求直发、伪造、复用、过期均 400；
    `/api/clean` 执行仍须原样回传预览候选 `paths`。GUI 的清理/整理/去重回滚/硬链接合并/回收站恢复流程均为
    “先预览 → 确认 → 带 `planId` 执行”。`test/serve-integration.js`（7g/7m/7p）、`test/remediation-a/c/d/f.js`、
    `test/gui-e2e.js`、`test/gui-smoke.js` 守门。
17. **收据语义收口（R2，v0.25.0）**：无逐项行时不得凭执行器总数 `OK N` 把前 N 项标为已移走（不能证明即
    `failed`）；`recoveryUnverified` 时 `recycledConfirmedBytes` 只计拿到 `recoveryKey` 的 moved 项，
    未确认部分单列 `recycledUnverifiedBytes`；`currentUserSid` 失败不缓存（下次重试，whoami 用 System32
    绝对路径优先）；恢复归属 `cleanedPathSet/cleanedKeySet` 只认 `status==='moved'` 的项，排除失败项、
    error 条目与清空回收站通配符。`test/remediation-c.js`、`test/remediation-f.js` 守门。
18. **边界修复（v0.41.0）**：回收站恢复 `$I` 前缀判定大小写统一（小写 `$i` key 按 `$R` 解析，不得把 `$I`
    元数据当文件恢复）；硬链接回滚复制失败时先删半成品再还原备份；MCP 排队中被取消的调用轮到时跳过执行；
    `disk_organize apply` / `disk_dedup hardlink` 的会话账本校验先于 token 消费（账本拒绝不消耗 token）；
    `disk_clean` 部分失败（`ok:false + partial:true`）走结构化错误/收据；`disk_safety_check` 与执行侧
    `safety.checkPath` 对齐（只读保留对象/扫描排除项/扫描根归属/备份树，可选 `roots`/`excludes`，省略回退
    报告 summary）；`schedule remove` 仅在明确“任务不存在”时清理本地配置；CLI `organize rollback` /
    `dedup rollback` 部分失败退出 2；0 字节清单条目用 `hasOwnProperty` 判定；状态文件锁自校验失败清理自有锁；
    `pathIdentity` 改流式哈希（>2GiB）。`test/recyclebin.js`、`test/remediation-d.js`、`test/mcp-protocol.js`、
    `test/cli-and-config.js`、`test/age-clean.js`、`test/statefile.js`、`test/safety-gates.js` 守门。

---

## 为什么敢全盘扫描

- **扫描本身只读**：`scan` 只读目录表/文件元数据（以及可选 MFT 只读卷设备），不改任何文件；
  报告写入仅发生在状态目录（或显式 `--report` 路径），并采用原子写。
- **整盘只是分析范围，不是自动清理范围**：报告里的垃圾/空目录/重复/陈旧大文件只是“建议”；
  真正清理必须再次通过白名单 + guard + dry-run 确认链；默认不会对任何路径执行写操作。
- **受保护与云同步在发现阶段就被排除**：`C:\Windows`、`Program Files`、`ProgramData`、`$Recycle.Bin`、`boot`、`efi`、
  OneDrive 等不会进入清理/整理/硬链接候选；即使被显式传入也会在 `validate` 被拒绝。
- **最坏情况可回滚**：清理移到回收站（可恢复，除清空回收站）；整理/硬链接有撤销映射与 `rollback`；
  可选系统还原点；每步写审计。
- **长任务可取消、可超时、可观测**：扫描/相似图片/oddities/MFT/配额/健康等有上限、取消检查或进度回调；
  GUI 关窗前等待在途写任务；serve 退出时只硬杀只读任务。
- **性能能力不改变决策路径**：MFT 概览与增量缓存只是首屏加速（`test/mft-twophase.js` 守门），
  walk 与 clean/organize/dedup 的决策绝不读缓存；缓存任何不确定都回退全量。
- **定向快速扫描不绕过闸门**（v0.22）：`scan --quick` / `disk_scan quick:true` 只是按规则锚点把
  扫描范围缩小到枚举出的现存垃圾根（每 profile Temp/开发缓存/浏览器 profile 缓存 + Windows
  Temp·Prefetch·Update 缓存），报告仍走同一 schema 与白名单/guard/token/回收站；不做 MFT 驱动清理。

---

## 边界与不担保

- **TOCTOU**：guard 在动作前校验路径，但校验与 PowerShell/文件操作之间存在时间窗；同机高权限进程可在这期间替换目标。
  本工具通过 `canonKey`、`wx`/唯一临时文件、锁内校验、拒绝 `.`/`..`、逐项 `try/catch` 降低风险，但不承诺对抗同权限恶意进程。
- **审计不可篡改**：`audit.jsonl` 是本地追加文件（锁 + 原子轮转），不是防篡改账本；能写状态目录的人可改它。
- **GUI HTTP 服务**：仅限本机回环 + token；token 泄漏等同于本地 API 权限；不设计为跨机器/多用户服务。
- **MCP 客户端责任**：本工具提供 dry-run + token + 标注（`readOnlyHint`/`destructiveHint`），
  但模型/客户端是否按流程先 dry-run 再确认、是否理解 `isError` 与 `partial`，不由本工具保证。
- **PowerShell 依赖**：回收站、快捷方式 COM、SMART、任务计划、还原点依赖 Windows PowerShell 5.1；
  受限环境/被杀软拦截时可能失败（会返回明确错误，不假成功）；GUI 安装器框架依赖 .NET 8 Desktop + WebView2（缺失时引导安装）。
- **MFT 结果口径**：MFT 直读可能因碎片/ATTRIBUTE_LIST 覆盖不全（会给出 `runlistTruncated` 告警）；概览分类只按扩展名，
  与 walk 的目录语境分类不同，不能作为清理决策依据。
- **不做的范围**：注册表清理、系统文件强删、跨平台、TUI、云端清理、视频压缩等（见 README/ROADMAP）；
  这些不是遗漏，而是避免与 Windows 深度清理的定位冲突或风险过高。
- **安装器/签名**：Release 资产未签名；CI attestation 仅覆盖 CI 构建产物，不代表本机发布资产；
  `publish-release.ps1` 对安装器内嵌引擎哈希是 fail-closed 的（缺失/不一致拒绝发布），但未校验 Inno Setup 自身来源。

---

## 如何验证

- 全量：`npm run check`、`node test/all.js`（61/61 = 58 套件 + 3 项 T1/状态目录自检）、`npm run coverage:check`
  （阈值与关键模块见 [COVERAGE-BASELINE.md](COVERAGE-BASELINE.md)）。
- 分支级：见 [BRANCH-MATRIX.md](BRANCH-MATRIX.md)（关键模块的决策分支 → 触发测试 → 注入验证记录）。
- 真实环境：`docs/REAL-ENVIRONMENT-CHECKLIST.md`（Windows Sandbox 实测记录；高 DPI/读屏仍需真人）。
- 发布链：`docs/RELEASE-PLAYBOOK.md`（审批、指纹、安装器绑定、attestation、回写状态）。
