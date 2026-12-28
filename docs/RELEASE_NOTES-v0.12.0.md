# disk-clean v0.12.0 发布说明

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-28

> 发布状态：**待发布**（2026-12-28 本地定版准备完成；尚未打 tag、尚未创建 GitHub Release，发布须经人工批准）
> 上一已发布版本：v0.11.0（2026-12-26） ｜ npm 渠道：0.7.1（滞后）；WinGet：0.9.0（pending-pr，分发暂停）

## 一句话

v0.12.0 合并 v0.11.0 之后的全部内部迭代（v0.12.0–v0.23.0）：按年龄清理、清理计划与 500 项续跑、
程序使用证据（只读）、开发/AI 缓存规则与只读手动处理清单、定向快速垃圾扫描 `--quick`、
MFT 正确性（USA fixup / ATTRIBUTE_LIST / 边界）与性能优化，以及安全/门禁/文档的系统性收口。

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

## 升级与兼容

- 数据目录 `~/.disk-clean/` 向后兼容。行为变化：垃圾规则更窄（非标准位置的同名目录不再命中）；
  `overview.drive` 为 `C:` 形态；目录型清理 `freedBytes` 为实测（可能并带 `freedBytesPartial`）；
  `uninstall-orphans` 空占位移除；旧 MFT 快照首次回退全量并重建；旧报告无 `pathItems` 时回退旧估算。
- MCP 工具集不变（17）；破坏性工具仍需 `confirm:true` + dry-run 签发的 `confirmToken`。
- 无新增运行期依赖（仍只有 `jpeg-js`、`pngjs`）；`engines.node >= 18.15`，CI 兼容矩阵
  Node 18/20/22（本地实测 18.16.0 / 20.18.0 / 22.21.1 全量 53/53 通过）。

## 质量

- 50 个测试套件 + 3 项 T1/状态目录自检（53/53）；覆盖率 83.42%（函数 85.08%）；
  每版注入验证记录见 CHANGELOG 内部迭代条目与 `docs/BRANCH-MATRIX.md`。

## 已知限制 / 未做

- **尚未发布**：本版只完成本地定版准备；push / tag / GitHub Release / npm / WinGet 分发均未执行，
  须由维护者人工批准并按 [release-guide-v0.12.0.md](release-guide-v0.12.0.md) 操作。
- npm 渠道仍为 0.7.1、WinGet 清单仍为 0.9.0（分发暂停）。
- 真实 GitHub runner 上的安装器构建/attest、真实回收站往返步骤与 GUI 高 DPI/读屏真人验收未在
  本机重跑；`gui-e2e` 依赖本机 Edge/Chrome。
