# disk-clean v0.12.0 发布说明

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2027-01-02

> 发布状态：**已发布**（2027-01-02 GitHub Release v0.12.0，tag `v0.12.0` → `0349d54`；码头审批 `AR-20270102-0001-f851` / job `J-20270102-000212-3383`）
> 上一已发布版本：v0.11.0（2026-12-26） ｜ npm 渠道：0.7.1（滞后，本次不发）；WinGet：0.9.0（pending-pr，分发暂停）

## 一句话

v0.12.0 合并 v0.11.0 之后的全部内部迭代（v0.12.0–v0.34.0）：按年龄清理、清理计划与 500 项续跑、
程序使用证据（只读）、开发/AI 缓存规则与只读手动处理清单、定向快速垃圾扫描 `--quick`、
MFT 正确性（USA fixup / ATTRIBUTE_LIST / 边界）与性能优化、执行边界与收据语义收口（预览绑定/收据/状态锁）、
GUI 快扫与无报告清理中心、文案诚实化与只读能力分级，以及安全/门禁/测试/文档的系统性收口。

## 安全与正确性

- **5 条 P1 收口**：MFT 缓存命中（盘符统一 `C:`，修复命中在主路径必失败与 `C:\\Users` 双反斜杠）；
  GUI 可执行摘要三接口同源（`/api/scan/status`、`/api/report`、`/api/reports?file=`）；
  无报告清空回收站在 CLI/MCP/GUI/worker 四层契约一致；垃圾规则改为位置锚定（不再误伤
  `D:\projects\d3dscache` 等项目目录，并纳入标准 Edge 缓存）；清理度量同源（目录递归统计
  `measurePathBytes`、`freedBytesPartial`、junk-temp `pathItems` 与 `estBytes` 同源）。
- **MCP 两阶段确认时序**：`confirmToken` 记录绑定 `cutoffMs` 与游标；confirm 先 `peek` 取
  `cutoffMs` 复算展开（避免 `Date.now()` 漂移），**会话账本校验先于 `consume`**（账本拒绝白耗
  token 的缺陷已修）；`cursor` 进 payload 绑定。

## 按年龄清理与清理计划

- `--older-than <dur>`（24h / 7d / 2w / 1y；mtime 与 birthtime 都旧才算旧，atime 不参与）：
  `junk-temp` 按子树年龄展开（子树全旧才收整个目录），`stale-large` / `old-files` 按文件年龄过滤；
  报告与 GUI 新增 `ageBuckets` 5 桶年龄分布。
- `buildPlan` 不可变计划（`cutoffMs` 快照、候选排序、`estBytes`/`estPartial`/`truncated`/`nextCursor`）；
  `execute` 复用计划；每批仍上限 500，路径游标 `nextCursor` 续跑：CLI `clean --continue`、
  MCP `disk_clean cursor`、GUI 清理后「继续清理」。

## 规则包、只读清单与程序证据

- 开发缓存进入可清理规则（位置锚定）：Playwright `AppData\Local\ms-playwright`、
  pip `AppData\Local\pip\Cache`、PyTorch `~/.cache/torch/hub`。
- **只读手动处理清单** `manual-cleanup`（永不进入任何清理类型）：Ollama / HuggingFace / LM Studio
  模型缓存、WSL/Docker `.vhdx`（建议压缩不是删除）、ProgramData 更新包（NVIDIA App
  `ota-artifacts`、G HUB `depots`、`Package Cache`）；CLI 摘要、Markdown 表格与 GUI 卡片可见。
- 程序使用证据（只读）：Prefetch / UserAssist 回退 / 注册表卸载项 → `unused-programs` 建议
  （四值 evidence，「无数据 ≠ 未使用」）；证据采集 24h 落盘缓存（`--refresh` 强制重采，
  `DSK_PROGRAMS_CACHE=0` 可关闭）。

## 定向快速垃圾扫描

- `scan <根> --quick`（MCP `disk_scan quick:true`）按规则锚点枚举现存垃圾根（每 profile Temp /
  开发缓存 / 浏览器 profile 缓存 + Windows Temp·Prefetch·Update 缓存）并只遍历这些目录，
  报告标 `quick:true` 与 `quickScope`、`summary.roots`=垃圾根；不做 MFT 驱动清理；clean 仍走
  既有白名单/guard/token/回收站。

## MFT 正确性、边界与性能

- USA fixup（修复 351GB vs 485GB 与 743 万条 header-record-number-mismatch）、ATTRIBUTE_LIST
  扩展 DATA extent 合并、缓存格式 v2（旧快照首次回退全量一次）、全量读取记录号/槽位校验；
  边界加固：`zeroReads` 进 warnings、ATTRIBUTE_LIST 超限标截断、`clusterSize < 1024` 显式拒绝、
  属性头/len 越界保护、`applyFixup` 越界返回 false。
- 性能：walk 去掉每目录 realpath；`deriveResult` 路径缓存 + 目录逆序聚合（4 万记录 43.2→26.3 ms）；
  `staleFiles` 收集即按 `STALE_LARGE_MIN` 过滤；程序证据 24h 落盘缓存（未缓存 scan 原每次约 1.0 s
  同步 PowerShell 开销）。

## GUI / CLI / MCP

- GUI：历史报告只读、确认弹窗列出实际路径/剩余项、一键全清回传同一 paths、回收站不可逆勾选、
  久未使用程序与手动处理清单只读卡、年龄分布图、MFT/配额警告展示、可执行摘要与风险列。
- MCP：17 个工具不变；`disk_clean` 新增 `cursor`；`disk_scan` 新增 `quick`；`disk_report`
  支持 `ageBuckets`；`disk_explain_usage` stale 含 `old-files`；`disk_audit` note 口径修正。
- CLI：`clean --continue`、`scan --quick`、`--refresh` 同时刷新程序证据缓存；`duplicates` 建议
  摘要计数/大小修正；英文文案补齐。

## 执行边界、收据与稳定性（v0.24–v0.31 / v0.33）

- **HTTP 写通道预览绑定（v0.24）**：`/api/clean`、`/api/organize apply/rollback`、`/api/dedup rollback` 的执行必须回传预览签发的一次性 `planId`（10 分钟 TTL、服务端登记计划）；单请求直发/伪造/复用/过期/预览后候选变化均 400 拒绝；GUI 对应流程改为先预览→确认→带 planId 执行。
- **收据语义 4 点（v0.25）**：无逐项行不再强标前 N 项成功；`recycledConfirmedBytes` 只计有 `recoveryKey` 的 moved 项，未确认部分单列 `recycledUnverifiedBytes`；`currentUserSid` 失败不缓存（下次重试，whoami 走 `%SystemRoot%\System32\whoami.exe` 绝对路径）；恢复归属只取成功项并排除 `*:\$RECYCLE.BIN` 通配符。
- **UNC 根与逃生白名单审计（v0.30）**：`splitSegs`/`rootPathOf` 保留 `\\server\share` 前缀；`guard.canonKey` 对 UNC 走词法归一；普通清理审计写入 `escapedWhitelist`。
- **架构收敛（v0.31）**：新增 `lib/ps.js` 统一 PowerShell 执行（UTF-8 前缀/超时/maxBuffer 归一）；`clean.resultReceipt` 统一三端收据字段；`guard.normKey` 统一路径键。
- **状态文件锁瞬时 EPERM 加固（v0.33）**：`lib/statefile.js` 对 `open('wx')`/`unlink`/原子写临时文件的瞬时 `EPERM/EACCES/EBUSY`（Windows delete-pending/扫描占用）做有限重试，持续错误到 `timeoutMs` 返回 `LOCK_TIMEOUT`；原子写失败保留错误码。

## GUI 与只读能力分级（v0.26–v0.27 / v0.32）

- **GUI 快扫与无报告清理中心（v0.26）**：首页新增快扫开关（`/api/scan` 透传 `quick:true`，仅单根）；无报告启动时展示清理中心（回收站清空不需要报告，其余清理类型禁用并提示先扫描）。
- **文案诚实化（v0.27）**：删除首页「微信/QQ 缓存」夸大；`~8x` 改为单机实测口径；风险列与日程视图本地化；`--help` 补退出码语义/`--quick` 单根限制/无报告清空回收站说明。
- **只读能力分级（v0.32）**：`unused-programs` 只读建议 `risk` 由 `low` 改为 `unknown`（「使用情况未知，仅提示，不代表低风险」）；GUI 计划任务页新增常驻提示（仅扫描+报告、不清理；新增/删除会注册/删除 Windows 计划任务）；`disk_scan` 描述改为「不修改用户文件（会写报告与本地缓存）」并列出只读建议；`disk_similar_images`/`disk_oddities` 只读注解显式断言；能力矩阵补 `unused-programs` 行与 M5 口径。

## 测试与验证补证（v0.28–v0.29）

- **测试加固（v0.28）**：`engine-edge` 链接/长路径失败改显式 SKIP 记录；`mutateWaitStep`/`waitForMutatingDrain` 行为化；GUI `quickScope` 正负例；`remediation-f` MCP/HTTP `recoveryUnverified` 改真实 worker 子进程；`capability-matrix` 提取前剥注释 + 自检。
- **验证补证（v0.29）**：`waitForMutatingDrain` 行为断言（`-1` 未知不当作归零、超 60s 只告警一次、超时永不 done）；100 万级合成基准（隔离临时 HOME 自清理）：walk 311,239 ms / 1,000,000 文件 / 峰值 RSS 169.9 MB，dedup 123,979 ms，oddities 30s 预算截断（详见 `docs/BENCHMARKS.md` §2.5）。

## 升级与兼容

- 数据目录 `~/.disk-clean/` 向后兼容。行为变化：垃圾规则更窄（非标准位置的同名目录不再命中）；
  `overview.drive` 为 `C:` 形态；目录型清理 `freedBytes` 为实测（可能并带 `freedBytesPartial`）；
  `uninstall-orphans` 空占位移除；旧 MFT 快照首次回退全量并重建；旧报告无 `pathItems` 时回退旧估算。
- MCP 工具集不变（17）；破坏性工具仍需 `confirm:true` + dry-run 签发的 `confirmToken`。
- 无新增运行期依赖（仍只有 `jpeg-js`、`pngjs`）；`engines.node >= 18.15`，CI 兼容矩阵
  Node 18.15 / 20 / 22（compat 矩阵通过；全量 59/59）。

## 质量

- 56 个测试套件 + 3 项 T1/状态目录自检（59/59）；覆盖率 85.47% 行 / 87.01% 函数（1132/1301）；
  v0.24–v0.34 共 33 组旧行为注入验证（均变红→恢复绿），记录见 CHANGELOG 内部迭代条目与 `docs/BRANCH-MATRIX.md`。

## 已知限制 / 未做

- **发布状态**：已于 2027-01-02 通过码头审批发布 GitHub Release **v0.12.0**（tag `v0.12.0` → `0349d54`；本次仅 GitHub Release，不带 `-PublishNpm`）。
- npm 渠道仍为 0.7.1（`NPM_TOKEN` 当前失效，本次不发）、WinGet 清单仍为 0.9.0（pending-pr，分发暂停）。
- 新候选（最终 HEAD 构建）真机/Sandbox 复验状态见 [REAL-ENVIRONMENT-CHECKLIST.md](REAL-ENVIRONMENT-CHECKLIST.md)；
  长写关窗 >60s、GUI 高 DPI/200%/读屏仍待真人；真机全盘 `duplicates`/`stale-large`/`old-files` 建议、
  `oddities` 性能、R12（沙箱后 C 盘 1.5GB 变化）未做。
- 真实 GitHub runner 上的安装器构建/attest 未在本机重跑；`gui-e2e` 依赖本机 Edge/Chrome。
