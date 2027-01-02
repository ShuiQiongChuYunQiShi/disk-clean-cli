# disk-clean

**Windows 磁盘清理与分析 CLI** —— 扫描、分类、智能建议、安全整理（自动修复快捷方式）与清理你的磁盘。仅两个纯 JS 运行期依赖（图片解码），可离线使用。

> ⚠️ 安全第一：所有破坏性命令**默认 dry-run（试运行）**。除非传入 `--yes`，否则不会移动或删除任何内容。移动操作均有日志且可回滚。

![disk-clean 界面](docs/images/home.png)

> 截图为真实 GUI 渲染，数据来自演示报告（不是你本机的磁盘）；可用 `node scripts/capture-demo.js` 重新生成。

> 🌐 **语言边界说明（P2-12）**：`--lang en` 覆盖 CLI 壳层文案、帮助与错误；引擎与 `lib/*` 内部提示（clean/organize/oddities note）、分类名、`整理区` 目录名、Markdown/HTML 报告模板与 `lib/report.js` 的相对时间仍为中文——这是明确的边界而非遗漏。`test/cli-i18n.js` 守卫壳层字典与此边界说明。

---

## v0.12.0 更新内容

**执行边界、收据语义、GUI 第一米与只读能力分级。** v0.11.0 之后的内部迭代（v0.12.0–v0.34.0）：

- **按年龄清理**：`--older-than <dur>`（24h / 7d / 2w / 1y；mtime 与 birthtime 都旧才算旧、atime 不参与）覆盖 `junk-temp`（子树年龄展开）、`stale-large`、`old-files`；报告与 GUI 新增 `ageBuckets` 5 桶年龄分布。
- **清理计划与续跑**：`buildPlan` 产出不可变计划（固定 `cutoffMs`）；候选排序、每批仍 ≤500，`nextCursor` 游标续跑；CLI `clean --continue`、MCP `disk_clean cursor`、GUI「继续清理」。MCP confirm 用 token 绑定的 `cutoffMs` 复算展开，会话账本校验先于 `consume`（账本拒绝不耗 token）。
- **程序使用证据（只读）**：Prefetch / UserAssist 回退 / 注册表卸载项 → `unused-programs` 只读建议（四值 evidence，「无数据 ≠ 未使用」）；风险标为 `unknown`（仅提示，不代表低风险）。
- **规则包与只读清单**：Playwright / pip / PyTorch 缓存（位置锚定）进入可清理规则；Ollama / HuggingFace / LM Studio 模型缓存、WSL/Docker `.vhdx`、ProgramData 更新包进入只读 `manual-cleanup` 清单（永不进入任何清理类型）。
- **定向快速垃圾扫描**：`scan <根> --quick` / `disk_scan quick:true` 按规则锚点枚举现存垃圾根并只遍历这些目录（`quick:true` + `quickScope`）；清理仍走白名单/guard/token/回收站。
- **MFT 正确性、边界与性能**：USA fixup（351GB vs 485GB 与 743 万条 mismatch 根因）、ATTRIBUTE_LIST 扩展 extent、缓存格式 v2、盘符统一 `C:`、`zeroReads` 告警、512 字节簇显式拒绝、属性头/len 越界保护、路径缓存 + 目录逆序聚合（4 万记录 43.2→26.3 ms）。
- **其它性能**：walk 去掉每目录 realpath；`staleFiles` 收集即按阈值过滤；程序证据 24h 落盘缓存（`--refresh` 强刷）。
- **治理与文档**：CI 兼容矩阵 Node 18.15.0/20/22；docs-consistency O/P 结构化 + `testFiles` 递归；GUI 行为锁迁 e2e；覆盖率阈值扩展与原始汇总留档（`docs/coverage-baseline-2026-12-28.json`）。

- **HTTP 写通道预览绑定**：`/api/clean`、`/api/organize apply/rollback`、`/api/dedup rollback` 执行必须回传预览签发的一次性 `planId`（10 分钟 TTL、服务端登记计划）；单请求直发/伪造/复用/过期均 400 拒绝，GUI 改为先预览→确认→带 planId 执行。
- **收据语义**：无逐项行不再假成功；`recycledConfirmedBytes` 只计有 `recoveryKey` 的 moved 项（未确认部分单列 `recycledUnverifiedBytes`）；`currentUserSid` 失败后重试；恢复归属只取成功项。
- **状态文件锁加固**：`lib/statefile.js` 对 `open('wx')`/unlink/原子写临时文件的瞬时 Windows `EPERM/EACCES/EBUSY` 做有限退避重试，持续错误到 `timeoutMs` 返回 `LOCK_TIMEOUT`；原子写失败保留错误码。
- **GUI 快扫与无报告清理中心**：首页新增快扫开关（`/api/scan` 透传 `quick:true`，仅单根）；无报告启动展示清理中心（回收站清空仍可用）。
- **文案诚实化与只读分级**：`unused-programs` 风险改为 `unknown`（仅提示）；计划任务页明示仅扫描+报告并注册/删除 Windows 计划任务；`disk_scan` 描述改为「不修改用户文件（会写报告与本地缓存）」；`disk_similar_images`/`disk_oddities` 只读注解显式断言。
- **UNC 根与架构收敛**：扫描根保留 `\\server\share` 前缀；审计写入 `escapedWhitelist`；`lib/ps.js` 统一 PowerShell 执行；`clean.resultReceipt`；`guard.normKey`。
- **测试与证据（v0.12.0 发布快照）**：59/59 项检查，85.47% 行 / 87.01% 函数；33 组注入验证；100 万级合成基准记录（`docs/BENCHMARKS.md` §2.5）。
- **17 个 MCP 工具**（与 v0.11.0 相同）：`disk_scan` / `disk_report` / `disk_explain_usage` / `disk_safety_check` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_similar_images` / `disk_oddities` / `disk_audit` / `disk_recycle` / `disk_config` / `disk_job`。

> 从 [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) 下载 **v0.12.0**（tag `v0.12.0`，2027-01-02 发布）；npm 渠道仍为 **0.7.1**。详见 [docs/RELEASE_NOTES-v0.12.0.md](docs/RELEASE_NOTES-v0.12.0.md)。

## 未发布（工作树）

v0.12.0 tag 之后的内部迭代（v0.35.0–v0.37.0 及后续整改）见 [CHANGELOG.md](CHANGELOG.md) `[Unreleased]`：

- **v0.35.0**：`disk_explain_usage` 可释放量分层（`clean` / `irreversible` / `organize` / `review`）与固定 MCP 对话基准（`scripts/mcp-dialog-bench.js`）。
- **v0.36.0**：双宿主检查（`node scripts/dev.js host-check`）、已知 flaky 登记、发布指南新鲜度检查与候选重建只做一次规则。
- **v0.37.0**：拆分回收站执行段与整理移动大函数；CHANGELOG 门禁评估（保持现状）。
- **当前工作树**：61/61 项检查（58 个套件 + 3 项 T1），86.79% 行 / 88.23% 函数；42 组注入验证。

## v0.11.0 更新内容

**可执行报告、oddities 闭环、跨卷移盘预览与每次 run 独立引擎实例。** v0.10.0 之后的 V9–V14 迭代：

- **可执行摘要单源**：`executiveSummary(rep)` / `actionForType()` 给每类给出标题、风险、可释放字节与建议动作；CLI、Markdown、HTML 与 GUI 概览都只展示它，不再各自推导。
- **预计 vs 实际释放**：`clean.execute` 执行后只累加确实已移走的项并返回实测 `freedBytes`，审计与 GUI 显示实测值而不是预计值。
- **oddities 闭环**：`scan --oddities`（MCP `oddities:true`、GUI 复选框、`schedule add --oddities`）做一次有上限的只读体检并把摘要写入报告 JSON；GUI 问题文件页优先展示最近报告的摘要。
- **跨卷移盘预览（只读）**：`dedup.crossVolumePlan(groups)` 把跨卷组副本集中到文件最多的盘，按目标盘汇总可合并组数/字节与需移动的副本数；CLI、GUI 与 serve 响应均展示。
- **质量与真实环境**：覆盖率新增函数覆盖率指标；`docs/REAL-ENVIRONMENT-CHECKLIST.md` 记录真实 Windows 环境验证（MFT 增量 vs `--refresh`、回收站往返、硬链接回滚、SMART、每用户配额）。
- **引擎实例化**：模块级可变状态收进 `createEngine(argv)` 闭包，删除 `runSerialized`/`runChain`，进程内并发真正并行；`main`/`analyzeLooseDirs` 不再导出；`engine-edge` 并发回归扩为 3 棵树并断言不串号。
- **17 个 MCP 工具**（与 v0.10.0 相同）：`disk_scan` / `disk_report` / `disk_explain_usage` / `disk_safety_check` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_similar_images` / `disk_oddities` / `disk_audit` / `disk_recycle` / `disk_config` / `disk_job`。

> 从 [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) 下载 **v0.11.0**（tag `v0.11.0`，2026-12-26 发布）；npm 渠道仍为 **0.7.1**。详见 [docs/RELEASE_NOTES-v0.11.0.md](docs/RELEASE_NOTES-v0.11.0.md)。

## v0.10.0 更新内容

**v0.9.0 之后的全面复盘与加固。** 复盘拆成七个版本：修掉 MCP 硬链接路径的 P0、让写任务的执行隔离真正成立、收紧发布链、加强测试门禁、对齐文档、重做 GUI 报告流程、统一 CLI/MCP/GUI 契约。

- **P0 修复**：`disk_dedup cmd=hardlink confirm:true` 以前会在硬链接建立后抛错；现在返回真实结果，并有成功路径测试。
- **执行隔离**：serve 关闭与 GUI 关窗会等待在途的清理/整理/硬链接任务，而不是直接杀掉。
- **发布链**：已发布版本禁止重发、校验安装器内嵌引擎哈希、发布后回写 `RELEASE-STATUS.json`。
- **GUI**：历史报告只读、清理确认列出真实路径、进度不再伪造百分比、去重区分同卷与跨卷。
- **契约**：CLI 部分成功返回非 0、清空回收站不再要求先扫描、`disk_scan` 可取消、`oddities` 有上限且可后台执行。
- **17 个 MCP 工具**：`disk_scan` / `disk_report` / `disk_explain_usage` / `disk_safety_check` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_similar_images` / `disk_oddities` / `disk_audit` / `disk_recycle` / `disk_config` / `disk_job`。

> 从 [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) 下载 **v0.10.0**（tag `v0.10.0`，2026-12-23 发布）；npm 渠道仍为 **0.7.1**。详见 [docs/RELEASE_NOTES-v0.10.0.md](docs/RELEASE_NOTES-v0.10.0.md)。

## v0.9.0 更新内容

**MCP 从“命令封装”升级为可审计的两阶段代理协议，并补上相似图片检测。**

- **两阶段确认 token。** 破坏性 MCP 工具的 dry-run 现在返回一次性 `confirmToken`；执行必须传 `confirm:true` **加** 该 token，且 token 绑定工具、动作、规范化后的 type/paths、当前报告指纹与会话（10 分钟过期、成功即作废）。**对只传 `confirm:true` 的 MCP 客户端是破坏性变更。**
- **渐进式读取。** `disk_report` 的数组 section 支持 `offset`，并返回 `total` / `nextOffset`。
- **相似图片。** `disk-clean similar [roots...]`、MCP `disk_similar_images` 与 GUI「相似图片」Tab（`POST /api/similar`），全部只读（dHash + 分段索引；JPEG/PNG）。
- **MFT 概览默认开启。** 单个 NTFS 盘符根扫描会先尝试 MFT 概览预扫（需管理员，失败自动降级）；可用 `--no-mft`、`scan.mftPrepass=false`、MCP `mft:false` 或 GUI 复选框关闭。概览为粗分类，绝不作为清理决策依据。
- **v0.9.0 的 15 个 MCP 工具**：`disk_scan` / `disk_report` / `disk_explain_usage` / `disk_safety_check` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_similar_images` / `disk_audit` / `disk_recycle` / `disk_config`。
- **运行期依赖不再是零。** 仅有 `jpeg-js` 与 `pngjs`（纯 JS 图片解码）；CI 断言白名单。
- `npm run bench` 同根目录对比 walk 与 MFT；`exports` map 暴露稳定 API；GitHub Actions 固定 commit SHA，并接入 zizmor 与 Dependabot。

> npm 渠道仍停留在 **0.7.1**；GitHub Release **v0.9.0** 已于 2026-12-21 发布（tag `v0.9.0`），Windows exe/安装器可从 [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) 下载，npm 包待更新。

## v0.7.2 更新内容

**在真实磁盘上终于有用了。** 在一台 588 GB、塞满游戏资产与 AI 模型权重的真实磁盘上，
分类以前给出的答案是「其他 76.6%」——最大的类别叫"未分类"。现在是 **11.8%**，
而且报告会列出仍然没有规则覆盖的大扩展名，让缺口自己指向自己。

- **分类按真实占用重建**：游戏资产（`.pak` 一个就 296.88 GB）、AI 模型权重、编译产物、
  移动安装包，并为 `.bin` 这类本身不携带含义的扩展名补上**目录语境**判定。
- **GUI 不再每次启动要管理员权限**（扫描/清理/整理/去重本来就不需要）；
  真正需要的三个功能会明确说出来，而不是给你一句晦涩的失败。
- **错误消息会指明方向**：`clean` 缺类型会列出可选值，`junk` 建议 `junk-temp`，
  `scna` 建议 `scan`；完全不像的输入则不给建议。
- **`disk-clean doctor`**（首次使用引导）；**`report --html`**（可分享的单文件报告）；
  **`scan C:\ D:\`** 现在会先确认范围再遍历。

详见 [docs/RELEASE_NOTES-v0.7.2.md](docs/RELEASE_NOTES-v0.7.2.md)。
## v0.7.1 更新内容

**可信数据**。补丁版——不加新能力，只有两批修复。

- **测试不再动你的真实数据**：当时十五个套件里有十二个曾直接读写你真实的 `~/.disk-clean/`——
  扫描报告被覆盖成测试临时树的结果、审计日志被污染、测试文件被丢进你的回收站。
  现已全部隔离，并加三道守卫（静态预检、运行期探针：每个套件必须记录临时 HOME、以及跑测试前后对真实目录做内容哈希比对）。
- **报告有了出处和历史**：生成时间与扫描范围现在会出现在 CLI、MCP 响应与 GUI 界面上，
  超过 24 小时会提示重新扫描。每次扫描还会自动归档（gzip）到 `~/.disk-clean/reports/`，
  按 `retention.reports` 保留最近 N 份——这个配置项存在了好几个版本却一直没有代码读它。
  用 `disk-clean report --history` 查看。
- **`disk-clean build-info`**：输出版本、commit，以及构建时源码树是否干净。
  发布页的 `checksums.txt` 带同一个 commit，因此下载到的 exe 可以对照源码修订核对，而不只是看文件名。
- **建议行修复**：此前输出 `[junk-temp] junk-temp`，因为 CLI 读了一个不存在的字段（真名是 `title`）。
  本 README 记录的示例输出一直是对的，错的是代码。
- **删除两个失效配置项**：引擎从未读取它们，却在 MCP 工具描述里被当作已有功能承诺。
  （具体是哪两个、为什么删，见 CHANGELOG——本文件说明工具**能做什么**，因此不列出已删除的能力。）

详见 [docs/RELEASE_NOTES-v0.7.1.md](docs/RELEASE_NOTES-v0.7.1.md)。

## v0.6.0 更新内容

**安全加固版 —— 建议所有 v0.5.x 用户升级。** 一次针对 v0.5.0 的独立锐评发现 1 个 P0 与若干安全缺陷，全部复现后修复。

- **硬链接合并不再接受"仅头尾抽样"的近似组（P0，不可逆数据破坏）**：>32MB 的文件只比对头 64KB + 尾 64KB 就标 `approx:true`，而 CLI / MCP / GUI 三条路径都不过滤该标志就直接合并。实测复现：两个 33MB 文件（头尾相同、中间不同）被合并成硬链接，第二个文件内容永久消失，且 `.dsk-dup-bak` 备份已删除。现 `hardlinkGroup()` 硬性拒绝 approx 组；精确组照常合并，MCP 侧引导模型改用 `disk_clean duplicates`（回收站，可恢复）。
- **安全闸门真正单源**：README 曾宣称保护名单只在 `lib/guard.js`，实际另有 4 份副本（各 7 段、缺 `windows.old`/`boot`/`efi`/`recovery` 等 9 段），且 `organize.js` 那份缺尾部匹配 —— 同一个 `C:\Users\me\windows` 清理侧拒绝、整理侧放行。
- **硬链接合并过安全闸门**；扫描根自身受保护时（`C:\Windows\System32\drivers`）拒绝而非照常遍历。
- **整理目标不再可穿越**：`C:\整理区\..\boot\x` 此前能通过前缀正则并被解析成 `C:\boot\x`。
- **部分成功不再伪装成成功**：5 项只成功 3 项时返回 `partial:true`，MCP 层上报 `isError`，模型无法据此宣布"清理完成"。
- **`dedup-map.json` 统一 schema**（MCP 写 `entries`、CLI/GUI 写 `merged`，导致 AI 合并的文件在别处回滚不了）；回收站匹配统一 `canonKey`（GUI 此前列不出自己的短名清理项）；回滚映射改原子写；畸形 URL 转义返回 400 而非抛异常。
- **发布完整性**：CI 自己的 `checksums.txt` 曾与本地 exe 一起发布 —— v0.5.0 资产写着 `sha256=72ce9f21…`，而 exe 是 `3cbdc188…`。现发布脚本重算、上传并**下载回来断言哈希**。

新增 `test/safety-gates.js`（套件共 11 个、23 组断言）守住以上每一项，含用**真实 >32MB 文件**做的端到端可达性证明。

## v0.5.0 更新内容

- **AI 接入方式改为 MCP**：新增内置 [MCP](https://modelcontextprotocol.io) server（`disk-clean mcp`，stdio，当时无运行期依赖），把磁盘工具暴露给任意 MCP 客户端 —— DeepSeek Harness、Claude Desktop、Cursor 等都能直接调用。原先的 DSH 专有插件形态（约 3400 行 DSH 专属代码、无法在出货形态提供图表面板）已整体删除。
- **当时的 MCP 工具**：`disk_scan` / `disk_report` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_audit` / `disk_recycle` / `disk_config`。全部带 MCP 注解（`readOnlyHint` / `destructiveHint`），破坏性工具**默认 dry-run**，必须显式 `confirm:true`。
- **安全闸门单源化**：新增 `lib/guard.js` 作为唯一事实源（受保护路径 / OneDrive 云同步 / 扫描根归属），`clean.js`、`organize.js`、`serve.js` 不再各写一份。受保护段扩充到 16 个（新增 `Windows.old`、`$Windows.~BT`、`Recovery`、`PerfLogs`、`MSOCache`、`Config.Msi`、`Boot`、`EFI`）。
- **版本单一事实源**：新增 `lib/version.js`。此前版本号散落在 6 处，现在只有一处可写、其余派生，`bump-version.js` 改完立即自校验，`test/version-consistency.js` 守住漂移。
- **修复的实际缺陷**：清理 0 项时不再误报成功；清空回收站回报真实条目数并标注不可恢复；硬链接回滚改为原子序列（不再整文件读进内存、不再"先删后写"）；静态托管越界判定改用 `path.relative`；query 里的 token 默认不再接受；临时目录判定改精确段匹配（`temporary-report` 不再被误判）。

## v0.4.1 更新内容

- **OneDrive 云端安全**：`\OneDrive\` 文件会计入统计，但不参与哈希/查重与破坏性清理；报告与界面显著提示“OneDrive 云端文件不参与查重与清理”。
- **一键全清（仅低风险）**：清理中心 → “一键全清（低风险）” 合并预览 `临时/缓存 + 空目录`，单次确认顺序执行；中/高风险项仍需逐项确认。
- **健康趋势**：`/api/health-check` 返回 `trend` 迷你趋势线（最近 20 点，60s 节流 + 30s 缓存），UI 展示温度/寿命/错误趋势。
- **回收站恢复（仅本工具项）**：`GET /api/recycle/list` / `POST /api/recycle/restore` + 清理中心“回收站恢复”入口（审计匹配 scope A）。
- **引擎核心单源**：`lib/engine-core.js` 为唯一可编辑核心，`lib/engine.js` 为薄壳，插件侧混合引用 + 生成产物校验。

## 界面截图

> GUI 是原生 WebView2 窗口。下面三个界面最值得先看；样例截图在 `docs/images/`（home.png / clean.png / config.png），跑一次 `disk-clean doctor` 把环境准备好即可直接看到实际界面。

| 界面 | 回答什么 |
|---|---|
| **扫描结果** | 空间去哪了：类别占比、大目录、大文件、垃圾点，以及每条建议附带的风险等级。 |
| **整理计划** | 哪些散落目录会被移到 `<盘>:\整理区\<分类>\`、各自能腾出多少、以及要执行的命令（默认 dry-run、可回滚）。 |
| **磁盘健康** | SMART/SSD 状态：温度、磨损、通电小时、不可纠正读写错误计数，逐盘给出评级。 |

## 为什么选 disk-clean？

| 功能 | disk-clean | WizTree | CCleaner | 360/火绒 |
|---|---|---|---|---|
| 基于 raw NTFS MFT 的快速扫描（管理员） | ✅ **更快**（单机实测约 8×，非逐机保证） | ✅ | ❌ | ✅ |
| 移动目录到 `整理区` 且**可回滚** | ✅ | ❌ | ❌ | ❌ |
| 移动程序目录后**重写桌面/开始菜单快捷方式** | ✅（独有） | ❌ | ❌ | ❌ |
| 重复文件检测（用户区，基于哈希） | ✅ | ❌ | ✅ | ✅ |
| **全盘去重 + 硬链接合并** | ✅ | ❌ | ❌ | ❌ |
| **按用户配额分析** | ✅ | — | ❌ | ❌ |
| **SMART / SSD 健康检查** | ✅ | — | ❌ | ❌ |
| 每项操作的审计日志（JSONL） | ✅ | ❌ | ❌ | ❌ |
| 可读的 **Markdown 报告**（中文模板；快扫范围段中英双语） | ✅ | ❌ | ❌ | ❌ |
| 回收站安全（非直接永久删除） | ✅ | ❌ | ✅ | ✅ |
| OneDrive 云端安全（统计保留，不哈希/不删） | ✅ | ❌ | ❌ | ❌ |
| 一键全清（仅低风险批量） | ✅ | ❌ | ❌ | ❌ |
| 开发/AI 缓存识别（pip / PyTorch / Playwright；Ollama / HuggingFace / LM Studio / WSL vhdx 只读清单） | ✅ | ❌ | ❌ | ❌ |
| 开源、无遥测、无广告 | ✅ | ✅ | ❌ | ❌ |
| **AI 集成（MCP，任意客户端通用）** | ✅ | ❌ | ❌ | ❌ |

> WizTree 的按用户配额 / SMART 支持未核实（仓库内无一手依据），因此标为 `—` 而非 `✅`。

---

## 安装

### 方式 A —— 单个 EXE（推荐）

从 [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) 下载 `disk-clean-win-x64.exe` —— 无需安装 Node.js。

```powershell
.\disk-clean-win-x64.exe scan D:\
```

### 方式 B —— 通过 Node.js（>= 18.15）

```powershell
npm install -g disk-clean    # 或：git clone + npm link
disk-clean scan D:\
```

> npm 渠道停留在 **0.7.1**（最后发布于 2026-09-12），早于 GUI 拆分、MCP 两阶段 token 与相似图片检测。
> GitHub 最新 Release 为 **v0.12.0**（2027-01-02），含 Windows exe 与安装器；`npm install -g disk-clean@latest` 仍只会装到旧的已发布版本。

### 方式 C —— MCP server（AI 驱动，任意客户端通用）

`disk-clean mcp` 启动一个标准 **MCP（Model Context Protocol）** server，通过 stdio 把 17 个磁盘工具暴露给 AI 客户端（含 `disk_similar_images` 相似图片检测、`disk_oddities` 问题文件检测与 `disk_job` 后台只读任务）。不需要额外的 SDK。

> **npm 提示**：npm 上的包仍是 **0.7.1**，早于两阶段 token 与相似图片工具。
> 需要当前工具集请用 v0.12.0 的 Release exe（`disk-clean-win-x64.exe mcp`）或本仓库
> （`node bin/disk-clean-mcp.js`）；下面的 `npx` 写法只对应旧的 npm 包。

```jsonc
// 当前契约（源码/Release exe）；旧 npm 渠道仍可 npx -y disk-clean mcp，但早于 token 与相似图片工具
{
  "mcpServers": {
    "disk-clean": { "command": "node", "args": ["bin/disk-clean-mcp.js"] }
  }
}
```

配置之后可以直接对 AI 说：
> "D 盘快满了，先扫一遍告诉我哪些能清，再帮我把临时文件和空目录清掉。"

AI 的典型调用链是 `disk_drives`（看容量）→ `disk_scan`（扫描出报告）→ `disk_clean`（先 dry-run 预览，再用 `confirm:true` + 预览返回的一次性 `confirmToken` 执行）。**破坏性工具默认只预览**，token 把执行绑定到预览过的内容上（10 分钟过期、只能用一次）；系统目录、OneDrive 云同步目录、扫描范围外的路径一律拒绝。本地开发可直接用 `node bin/disk-clean-mcp.js`。

<details>
<summary><b>在 DeepSeek Harness（DSH）里接入</b></summary>

DSH 用 `@deepseek-ai/dsh-mcp-client` 插件读 MCP server。在你的 agent preset 的 `agent.cordis.yml` 里加一行即可（**零自定义 JS**，工具会以 `mcp__disk-clean__disk_scan` 这样的名字出现）：

```yaml
- name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: disk-clean
    transport: stdio
    command: node
    args: ['D:\\deepseekHerness\\disk-clean-cli\\bin\\disk-clean-mcp.js']
```

全局安装过 npm 包时也可以用 `command: npx` + `args: ['-y', 'disk-clean', 'mcp']`。

> v0.5.0 之前本仓库自带一个 DSH 专有插件预设（`plugin/`）。它已删除：约 3400 行 DSH 专属代码、与 CLI 双份引擎、出货形态下无法渲染面板、且零测试覆盖。上面这一行配置提供同样的能力，且不产生维护面。
</details>

### 方式 D —— 原生 GUI 窗口（WebView2）

从 [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) 下载 `disk-clean-setup-<版本>.exe` —— 原生桌面窗口（WinForms + WebView2），界面文案中英双语（由 `test/gui-i18n.js` 静态门禁守住）：一键扫描、智能建议、一键清理，另含高级页（整理 / 健康 / 去重 / 相似图片 / 问题文件 / 配额 / MFT / 计划任务 / 配置 / 审计）。安装器检测 .NET 8 Desktop Runtime 与 WebView2，缺失时引导下载。详见 [docs/GUI-PLAN.md](docs/GUI-PLAN.md)。

---

## 快速上手

```powershell
# 1. 扫描磁盘（报告：JSON + Markdown）
disk-clean scan C:\ D:\

# 2. 查看报告（终端摘要 + Markdown 渲染）
disk-clean report

# 3. 生成整理计划（散落目录 → <盘符>:\整理区\<分类>\）
disk-clean organize plan

# ……也包含程序/游戏目录（⚠ 移动后会重写快捷方式）
disk-clean organize plan --include-program

# 4. 先预览，再真正移动（默认 dry-run；加 --yes 执行）
disk-clean organize apply
disk-clean organize apply --yes

# 5. 撤销上一批（移动 + 快捷方式一并还原）
disk-clean organize rollback --yes

# 6. 清理垃圾（临时文件 / 空目录 / 重复文件 / 回收站）
disk-clean clean empty-dirs              # 预览
disk-clean clean empty-dirs --yes        # 执行（移入回收站）

# 7. 手动修复失效快捷方式
disk-clean fix-shortcuts pairs.json

# 8. 查看审计日志
disk-clean audit

# 9. MFT 快速扫描（需管理员；raw NTFS MFT 直读，单机实测约快 8 倍）
disk-clean mftscan D:

# 10. 全盘重复文件检测（排除系统/程序目录）
disk-clean dedup D:\

# 11. 将重复文件合并为硬链接以释放空间（可回滚）
disk-clean dedup D:\ --hardlink --yes
disk-clean dedup rollback

# 12. 按用户配额分析（需管理员）
disk-clean quota C:

# 13. SMART / SSD 健康检查
disk-clean health

# 14. 破坏性操作前创建系统还原点
disk-clean organize apply --yes --restore-point

# 15. 英文报告
disk-clean scan D:\ --lang en

# 16. 启动 MCP server（供 AI 客户端接入；stdio 常驻）
disk-clean mcp
```

---

## 命令

| 命令 | 说明 |
|---|---|
| `scan [roots...]` | 全盘扫描并给出智能建议（散落目录、重复文件、陈旧/老旧大文件、垃圾、空目录、久未使用程序（只读））。生成 `report.json` + `report.md`。`--quick`（MCP `quick:true`）是定向快速垃圾扫描：按规则锚点枚举现存垃圾根（每 profile 的 Temp / 开发缓存 / 浏览器 profile 缓存 / Windows Temp·Prefetch·Update 缓存）并只遍历这些目录，报告标 `quick:true` 与 `quickScope`；清理仍走同一套白名单/guard/token 闸门。单个 NTFS 盘符根默认先尝试 MFT 概览预扫（需管理员；任何失败自动降级到纯遍历；概览为粗分类，不作清理决策依据）。可用 `--no-mft`、`scan.mftPrepass=false`、MCP `mft:false` 或 GUI 复选框关闭。 |
| `report [file]` | 渲染已保存的报告（终端 + Markdown）。`--history` 列出历史归档（每次扫描自动归档、保留最近 N 份，可用 `retention.reports` 配置；归档为 gzip，读取时自动解压）。 |
| `organize plan` | 生成整理计划：散落目录 → `<盘符>:\整理区\<分类>\`。`--include-program` 额外加入程序/游戏目录并提示快捷方式修复风险。 |
| `organize apply [file]` | 执行计划。**默认 dry-run，除非加 `--yes`。** 程序目录必须带 `fixShortcuts`；快捷方式会被重写，回滚时还原。 |
| `organize rollback` | 撤销上一批（移动 + 快捷方式）。**默认 dry-run，除非加 `--yes`。** |
| `clean <type> [paths...]` | `junk-temp` \| `empty-dirs` \| `duplicates` \| `stale-large` \| `old-files` \| `recycle-bin`。可加 `--older-than <时长>`（如 `24h` / `7d` / `1y`；仅 `junk-temp` / `stale-large` / `old-files`）：只清理早于该年龄的项（mtime 与 birthtime 都更早才算旧；atime 不参与）。每批最多 500 项；候选超过 500 时用 `--continue`（配 `--yes`）自动分批续跑，MCP/GUI 用返回的 `nextCursor` 继续。**默认 dry-run，除非加 `--yes`。** 项目移入回收站（可恢复）；仅回收站清空为永久删除。 |
| `recycle list` / `recycle restore <key...>` | 列出本工具清理过的回收站项（按审计日志匹配）并恢复到原路径。restore 默认预览，`--yes` 执行；同名冲突自动改名，绝不覆盖。 |
| `fix-shortcuts <pairs.json>` | 重写指向已移动路径的 `.lnk` 文件（桌面 / 开始菜单 / 任务栏）。**默认预览，除非加 `--yes`。** |
| `audit` | 显示 JSONL 审计日志。 |
| `config` | 规则配置：白名单/黑名单、阈值、保留策略，以及 `scan.mftPrepass`（默认 true）。 |
| `schedule` | 通过 Windows 任务计划程序进行定时扫描（`add` 会注册计划任务；仅扫描+报告、不清理；`remove` 默认预览，加 `--yes` 才删除）。 |
| `mftscan <drive>` | **实验性：** raw NTFS MFT 扫描（需管理员）—— 单机实测约快 8 倍；解析分片 $MFT runlist、重建完整路径（`topFiles` 为完整路径），按 alloc/real 规则计算大小；未指定盘符时明确提示并使用默认 `D:`。重复运行默认使用 USN 日志驱动的增量缓存（`%USERPROFILE%\.disk-clean\cache\mft-<D>.cache`），`--refresh` 忽略缓存并重读整个 $MFT。缓存只加速 MFT 派生视图——完整遍历与所有清理/整理/查重决策始终实时执行。任何不确定因素（无管理员、非 NTFS、USN 不可用、日志回绕/重建、校验失败）都会静默回退为全量读取。 |
| `dedup [roots...]` | 全盘重复文件检测（排除系统/程序目录；头部/尾部 + 全量哈希策略）。`--hardlink --yes` 将重复文件合并为硬链接；`dedup rollback` 还原。 |
| `similar [roots...]` | 只读相似图片检测（感知哈希；JPEG/PNG；`--threshold 0-7`、`--min-bytes`、`--max-files`、`--max-file-bytes`（默认 64MB）、`--max-pixels`（默认 40MP）、`--json`）。超大文件/像素计入 `skipped.tooLarge`/`tooManyPixels`；已知未支持格式（webp/gif/bmp/tif/heic）计入 `skipped.unsupportedFormat`。相似 ≠ 完全相同，不删除任何文件；GUI 高级页「相似图片」亦可使用。 |
| `oddities [roots...]` | 只读问题文件检测：空文件、不可读文件（带错误码）、失效符号链接/junction。`--max-items`、`--max-files`、`--min-age-days`、`--json`。跳过受保护/云同步目录，绝不删除。对应 MCP `disk_oddities` 与 GUI「问题文件」页。 |
| `quota [drive]` | 通过 MFT 做按用户配额分析（需管理员；未指定盘符时明确提示并使用默认 `C:`）：用户排名 + 每人 Downloads/Documents/Desktop/… 明细。与 mftscan 共用增量缓存；`--refresh` 强制全量重读。 |
| `drives` | 列出本地驱动器的真实卷容量（总容量 / 已用 / 可用 / 使用率）。与 `disk_drives` MCP 工具及 GUI 磁盘卡片同源。 |
| `health` | SMART / SSD 健康：温度、磨损百分比、通电小时、读写错误并给出健康等级。 |
| `mcp` | 启动 **MCP server**（stdio，17 个工具），供 DeepSeek Harness / Claude Desktop / Cursor 等 AI 客户端接入。stdout 只输出协议消息，诊断信息走 stderr。 |
| `doctor` | 环境自检 + 首次引导：检查 Node 版本、状态目录可写、管理员权限、最近报告是否过期、回收站是否可访问，并给出**下一步该敲什么**。第一次使用先跑它。 |
| `build-info` | 以 JSON 输出本构建的身份信息（`version` / `commit` / `dirty` / `builtAt`）。用于证明下载到的 exe 就是已发布的那个构建：发布页的 `checksums.txt` 携带同一个 commit。 |
| `--restore-point` | 加在 `clean` / `organize apply` 前，先创建系统还原点（系统保护关闭时优雅失败）。 |
| `--lang en\|zh` | CLI 消息/帮助与报告结构标签的语言（默认 zh；`en` 切换为英文；`lib/*` 内部产生的部分提示仍为中文）。 |
| `--no-mft` | 加在 `scan` 后关闭默认的 MFT 概览预扫（单盘符根）。等价配置：`scan.mftPrepass=false`。 |

---

## 安全模型

- **默认 dry-run** —— 每个破坏性命令先打印它将*会*做什么；加 `--yes` 才真正执行。
- **回收站** —— 垃圾/空目录/重复文件先移入回收站，而非直接永久删除。
- **回滚** —— 目录移动追加进 `organize-map.json`；`organize rollback` 还原上一批（含快捷方式）。
- **受保护路径** —— 16 个受保护段永远拒绝操作：`\windows\`、`\windows.old\`、`\program files\`、`\program files (x86)\`、`\programdata\`、`\winsxs\`、`\system volume information\`、`\$recycle.bin\`、`\$windows.~bt\`、`\$windows.~ws\`、`\recovery\`、`\perflogs\`、`\msocache\`、`\config.msi\`、`\boot\`、`\efi\`。名单只有一份（`lib/guard.js`），由 `test/docs-consistency.js` 断言本清单与它逐条一致。
- **OneDrive 云同步** —— 含 `\OneDrive\` 段的路径一并拒绝破坏性操作（删除会同步影响云端；哈希会触发占位文件静默下载）。
- **审计日志** —— 每项操作追加到 `~/.disk-clean/audit.jsonl`（时间 / 类型 / 路径 / 结果 / 真实条目数）。
- **退出码** —— 0 正常 · 1 错误（参数或运行失败）· 2 部分完成或结果未知（有项失败/无法核实，见输出）· 3 扫描被取消。

状态文件位于 `~/.disk-clean/`：
```
audit.jsonl            # 审计日志
report.json / .md      # 最新报告
reports/               # 报告历史（每次扫描一份 gzip 归档，只保留最近 N 份）
organize-map.json      # 回滚映射
organize-plan.json     # 最近一次计划
```

---

## 示例输出

```
▶ 正在扫描: D:\
✔ 扫描完成  (43.1s)
  总大小   : 630.2 GB   文件: 1381931   目录: 196460
  报告     : C:\Users\Administrator\.disk-clean\report.json
  Markdown : C:\Users\Administrator\.disk-clean\report.md

── 智能建议 ──
  [organize-folders] 目录整理建议 — 13 项 (164.0 GB)
  [stale-large] 清理长期未使用的大文件 — 14 项 (15.4 GB)
  [duplicates] 重复文件 — 46 组 (可释放约 110 MB)
  [recycle-bin] 清空回收站 — 67 MB
  [empty-dirs] 删除空文件夹 — 4490 项

▶ MFT 直读扫描: D:
✔ 扫描完成  (5.5s)   ← raw MFT 直读（单机实测约快 8 倍）
  D:  总大小: 532 GB  文件: 1362274  目录: 196450

▶ 全盘重复检测: D:\
✔ 扫描完成  (35.1s)  重复组: 1503  可释放: 17.3 GB

▶ 配额分析: C:
  administrator   1.1 TB  (74.9%)
      ├ Desktop  77.8 GB
      ├ AppData  875 GB
```

完整 Markdown 报告样例见 [docs/demo-report.md](docs/demo-report.md)。

---

## 支持与反馈

- **Bug / 功能建议 / 使用问题**：通过 [issue 选择页](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/issues/new/choose) 提交（bug / feature / question 模板）。请附版本（`disk-clean --version`）、执行的命令或 MCP 调用，以及**脱敏后的**报告片段——不要上传完整报告、审计日志或含用户名的真实路径。
- **安全漏洞或数据丢失**：不要在公开 issue 里描述，改用 [SECURITY.md](SECURITY.md) 的私下渠道。
- **响应说明**：尽力维护，不承诺固定响应时间；周期检查与反馈回访口径见 [docs/MAINTENANCE.md](docs/MAINTENANCE.md)。
- **分类缺口**：可对脱敏报告运行 `node scripts/analyze-report.js <report.json>` 查看「其他」占比与规则建议。

---

## 开发

```powershell
npm run check     # 所有模块语法检查
npm test          # 全量测试（58 个套件，含 MCP 协议 / 规则完整性 / 安全闸门 / 文档一致性 / 真实浏览器 E2E）
npm run mcp       # 本地起一个 MCP server
node scripts/analyze-report.js report.json   # 只读分析报告：「其他」占比、未分类 Top、建议规则
powershell -File scripts\build-sea.ps1   # 构建 exe + sha256（含构建指纹）
```

- 引擎：`lib/engine-core.js`（唯一可编辑核心）→ `lib/engine.js`（薄壳）—— Node 原生 `fs` 加两个纯 JS 图片解码依赖（`jpeg-js` / `pngjs`），仅快捷方式修复使用 PowerShell COM。
- 安全闸门：`lib/guard.js`（单一事实源）；版本：`lib/version.js`（单一事实源）。
- MCP：`lib/mcp/server.js`（协议核心，无 SDK 依赖）+ `lib/mcp/tools.js`（17 个工具，全部是 `lib/*` 的薄封装；只读长任务可由 `disk_job` 后台执行，并支持原生进度/取消）。
- CLI 与 MCP server 都是薄壳，业务逻辑没有第二份。

## 可复用流程

见 [docs/RELEASE-PLAYBOOK.md](docs/RELEASE-PLAYBOOK.md) —— 构建 CLI/GUI、发布到 GitHub 与 npm 并产出 Release 资产的逐步 SOP（可用于新项目复用）。GUI 专项细节见 `skills/gui-development`，发布专项见 `skills/release-sop`。

## Roadmap

见 [ROADMAP.md](ROADMAP.md) —— Phase 0–18 均已完成，本文件保留为能力建设史（health 摘要一项未排期）；后续方向见 [docs/DIRECTION-REVIEW-2026-12-12.md](docs/DIRECTION-REVIEW-2026-12-12.md) 与最新复盘 [docs/COMPREHENSIVE-REVIEW-2026-12-27.md](docs/COMPREHENSIVE-REVIEW-2026-12-27.md)。

## 许可证

[MIT](LICENSE)