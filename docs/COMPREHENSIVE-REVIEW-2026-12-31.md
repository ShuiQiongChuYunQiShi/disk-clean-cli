# disk-clean-cli 综合复盘、健康度审计与未来战略规划（2026-12-31）

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-31
>
> 审查基线：`master` @ `40ec815c7b5f3ec82fea3942761819c60d51ad3f`（2026-12-30 20:44，工作树 clean）。
> 历史基线：[COMPREHENSIVE-REVIEW-2026-12-29-2.md](COMPREHENSIVE-REVIEW-2026-12-29-2.md)（同日两次复盘的第二份，基线 `98832ed`）
> 与 [COMPREHENSIVE-REVIEW-2026-12-27.md](COMPREHENSIVE-REVIEW-2026-12-27.md)。
> 本文为新增快照，不覆盖任何历史报告。用户指令文件：`C:\Users\Administrator\Desktop\项目综合复盘与未来战略规划.md`。
>
> 方法：主审通读基线/整改记录/代码，实跑本地门禁与测试；另派 4 个只读子代理独立审查
> （安全与执行边界、架构与代码质量、产品/UX/GUI、测试与质量保障），并对子代理结论做二次源码复核
> （发现并更正了 1 条误读，见 §5.1）。未修改业务代码、未执行发布/审批/推送、未删除任何文件。

## 1　执行摘要与核心结论

**[事实] 12-29-2 提出的 A–G 七项承诺，已有 A/B/C/D/E/F 六项的代码修复落地；G 未做。** 这轮整改是 12-27 以来
质量密度最高的一次：2 天内从“只在纸面上的约束”推进到“共享引擎层统一校验 + 对象绑定计划 + 逐项收据 +
真机/沙箱/安装器证据”。本地实跑：`npm run check` 143 文件 PASS，`node test/all.js` **59/59** PASS，
`npm run coverage:check` **85.33% 行 / 87.03% 函数** PASS（历史记录 83.42%/85.08%）。

**[事实] 上次 25 条历史问题的状态更新为：已验证解决 11、部分解决 12、仍存在 2、证据不足 0**（12-29-2 为
7 / 15 / 2 / 1）。转“已验证解决”的是 P1-4 锚定规则、P1-6 统一大小、P2-10 最低版本、P2-12 实际对象；
P3-5 真实环境由“证据不足”转为“部分解决”。仍存在的是 P3-2 UNC 与 P3-4 易用性（两项本轮未启动）。

**[事实] 关键残留（本轮新发现或复核确认，按严重度）：**

| # | 级别 | 问题 | 位置 |
|---|---|---|---|
| R1 | P1 | HTTP 写通道缺跨请求预览绑定：`/api/dedup {rollback:true}` 直接执行回滚；`/api/organize apply` 接受任意 `items`（dryRun 默认 true 但可显式关）；`/api/clean` 无 token/账本 | `lib/serve.js:443-485,547-560,619-635` |
| R2 | P1/P2 | 收据语义残留：`recycledConfirmedBytes` 在 `recoveryUnverified` 时仍计入 moved 项逻辑量；`okCount` 回退会把前 N 项强标 `moved`；`currentUserSid` 一次失败整进程缓存 null（退化为全 SID）；`cleanedPathSet` 收审计全部 `paths`（含失败项） | `lib/clean.js:1041-1045,1084`；`lib/recyclebin.js:175-189`；`lib/recycle-index.js:96-104` |
| R3 | P1（发布前） | D 的“长写关窗 >60s”仍 UNVERIFIED；E 的 100 万级基准未跑；GUI 高 DPI/读屏需真人；全盘 `scan C: --oddities` 未完成（walk 约 25 分钟） | `docs/REMEDIATION-2026-12-29.md` §6.4/§7.4 |
| R4 | P2 | GUI 无快扫入口（`serve` 无 `quick`，`index.html` 无开关）；GUI 无报告时不渲染清理中心 → 无报告清空回收站的 GUI 侧仍不可用（后端 CLI/MCP/HTTP/worker 已通） | `gui/web/boot.js:14-19`；`gui/web/home-report.js:121` |
| R5 | P2 | 宣称与实现不一致：`index.html:48`“一键安全清理微信/QQ 等缓存”（rules 无 Tencent/QQ 规则）；README `~8x faster` 为旧机自测口径；`Markdown report (EN/ZH)` 与 README 自述模板中文矛盾 | `gui/web/index.html:48`、`README.md:147,155` |
| R6 | P2 | 测试强度不均：D-b 关窗、E 的 GUI 通知、F3 引擎 UTF-8 仍是源码正则断言；`engine-edge.js` 链接/长路径创建失败静默 `skipped`；部分 MCP/HTTP 用宽 mock 覆写 `runTask` | `test/remediation-d.js:207-215`、`remediation-e.js:114`、`remediation-f.js:106`、`test/engine-edge.js:22-42` |

**[建议] v0.12.0 继续保持“本地定版、pending、未发布”状态，不进入人工发布评审。** 与 12-29-2 的判断相比，
阻塞项已从“A/B/C 未修”缩小为“R1/R2 收口 + R3 三项验证补证（或明确接受为发布限制）”。是否接受
长写关窗/1M/高 DPI 作为已知限制、是否恢复分发与签名采购，仍应由人决定。

**[推断] 项目方向已回到“大盘扫描与清理准确性”主线上，且走对了。** 30 次提交里没有新增功能，全部是修复、
验证与记录；投入最高的是真机测试暴露的 4 个缺陷（`37f4a29`、`71b90bd`、`7e9dd9f`）。对照 12-29-2 §8.3
“一人 20 人日、首月 18 日”的估算，实际 2 天完成了代码+测试主体，**但验证深度未同步跟上**——这正是
R3 仍悬的原因。S 型压缩工期在单人小仓库可行，代价是“证过”与“证全”之间的缺口。

## 2　项目现状与健康度评估

### 2.1 定位、目标用户与长期目标

- **[事实]** 定位：Windows 磁盘清理与分析工具，三端同源——CLI（`bin/disk-clean.js`）、MCP server
  （`bin/disk-clean-mcp.js`，17 工具）、WebView2 GUI（`gui/shell` + `lib/serve.js` + `gui/web`）。
  差异化是 Windows 深度（MFT 直读、回收站语义、COM 快捷方式、SMART、配额），不是“有 MCP”（`AGENTS.md`、`docs/DIRECTION-REVIEW-2026-12-12.md`）。
- **[事实]** 目标用户：盘紧的 Windows 用户及协助者（案例：C 盘 499 GB 可用 14.4→89.3 GB，
  `docs/CASE-STUDY-2026-12-27.md`）；以及用 MCP 接 AI 客户端的自动化维护者。
- **[事实]** 长期目标（12-29-2 §8.3）：让 Windows 用户和助手用同一套证据回答“空间在哪里、哪些不能动、
  我同意了什么、处理后能否恢复、多了多少可用空间”。
- **[事实]** 当前阶段：v0.12.0 本地定版准备完成（`docs/RELEASE-STATUS.json` = pending，未打 tag/未发布），
  上一发布版 v0.11.0（2026-12-26，GitHub Release）；npm 0.7.1、WinGet 0.9.0 因用户暂停分发而搁置。

### 2.2 能力与成熟度盘点

| 能力域 | 已完成/可验证 | 成熟度判断 | 缺口 |
|---|---|---|---|
| 扫描与分类（walk / quick / MFT） | `--quick` 定向垃圾根；MFT 正确性（USA fixup、ATTRIBUTE_LIST、缓存 v2）；真机 `scan C: --quick` 637.7s→14.4s | 较强（真机 + 合成镜像） | 100 万级未测；全盘 `--oddities` 仍慢；全盘 duplicates/stale-large/old-files 建议未在真机完成 |
| 清理（junk-temp/empty-dirs/duplicates/stale-large/old-files/recycle-bin） | A/B/C 整改：统一 `safety.js`、对象身份计划、逐项收据、卷空间采样、退出码 0/2/1 | 较强（合成 + 真机 + 沙箱） | R1 HTTP 写通道绑定；R2 收据残留；长写关窗未验 |
| 只读建议（unused-programs / manual-cleanup / ageBuckets） | 四值证据、只读清单不进清理类型、年龄桶 | 中（展示契约测了；真机全盘数据未得） | 程序证据冷读同步；标题/低风险暗示仍可能误导 |
| 整理 / 快捷方式 / 硬链接 | `organize apply/rollback`、快捷方式逐条 `RESTORE OK/FAIL`、硬链接回滚映射告警 | 中（沙箱 + 真机） | 回滚/apply 的 HTTP 绑定（R1）；长写关窗未验 |
| 回收站与恢复 | 当前 SID 过滤、recoveryKey 映射、`recoveryUnverified`、独立恢复索引 `recycle-index` | 中（真机 PASS；Session 0 发现已修） | R2 的 SID 缓存/索引归属残留；`forgetRestored` 改名/回退路径可漏删 |
| 健康/配额/相似/oddities | SMART（真机双 SSD）、quota（17.9s 124 万条）、similar、oddities 30s 预算 | 中（真机 + 单测） | oddities 全盘未完成；相似仅只读无处置 |
| 入口与协议（MCP token/ledger/job-store、GUI、HTTP） | 17 工具、两阶段 token、会话账本、任务持久化、历史只读、批量失败停止 | 中（协议 + 无头浏览器） | GUI 无快扫、无报告回收不可用；HTTP 无两阶段；WebView2/安装版真人未验 |
| 分发与信任 | 发布门禁、指纹/内嵌哈希校验、attestation 准备、WinGet 清单、签名方案文档 | 弱（主动暂停） | 无签名、npm/WinGet 落后、无采用数据 |

### 2.3 健康度维度（相对 12-29-2，不打新总分）

| 维度 | 变化 | 判断与依据 |
|---|---|---|
| 安全与执行边界 | **显著改善** | A/B/C 统一到 `safety.js`/`clean.js` 共享层；真机与沙箱 A1/B2/B3/回收往返 PASS；残留 R1/R2 |
| 可交付性 | **改善但仍未过关** | 候选引擎/安装器有哈希、指纹、升级/卸载/全新安装 PASS、CI 全绿（记录）；D 长写关窗 & 1M 未验、未发布 |
| 代码质量 | 持平略升 | 复杂度热点仍在大函数（`tools()` 1281 行、`main()` 393 行、`execute()` 305 行）；重复 PS 调用/结果整形未收敛 |
| 测试有效性 | **改善** | 56 套件、59/59、注入验证 30+ 组；但 R6 的静态断言/静默 SKIP/宽 mock 仍在 |
| 产品与 UX | 基本持平 | 清理中心的收据/空间未知提示已进 GUI；GUI 快扫/无报告回收/文案诚实化未动（R4/R5） |
| 文档与治理 | 改善 | 索引/能力矩阵/SAFETY/BRANCH-MATRIX 同步；README 仍有 3 处夸大（R5） |
| 分发与采用 | 无变化 | 主动暂停；无授权样本（G） |

## 3　最近 30 次提交复盘

**[事实] 窗口**：`c636ea4..40ec815`（2026-12-28 至 2026-12-30），30 次提交，81 文件、+7048/−559。
对照：`v0.11.0..HEAD` 88 提交、149 文件、+16748/−1130；`98832ed..HEAD`（12-29 复盘基线）60 文件、+5368/−480。
所有提交均为单父提交（无 merge/revert）。

| # | 提交 | 意图 | 实际变化 | 价值 | 问题/遗留 |
|---:|---|---|---|---|---|
| 1 | c636ea4 | 记 v0.21 | CHANGELOG 20 行 | 追溯 | 纯记录 |
| 2 | 2163ffd | v0.22 快扫 | `--quick`/`quick:true`、`quick-roots.js`；15 文件 +382 | 高（真机 637.7s→14.4s 的底座） | 初版缺范围回读与内层截断（E 补） |
| 3 | 25eaea7 | 记 v0.22 | CHANGELOG | 追溯 | 纯记录 |
| 4 | 6ab9bd2 | v0.23 治理 | CI 18/20/22 矩阵、docs 门禁结构化、GUI 锁迁 e2e；8 文件 +912 | 中（门禁变实） | 首跑暴露 4 job 同错 |
| 5 | 459541b | 记 v0.23 | CHANGELOG | 追溯 | 纯记录 |
| 6 | 6a5f04e | v0.12.0 定版准备 | 版本号、CHANGELOG 合并、RELEASE-STATUS pending、截图 | 中（一次本地准备） | 无同版制品（D 补） |
| 7 | 6a8caa5 | v0.12.0 指南 | 162 行指南 | 中 | 勾选与线上有时差 |
| 8 | deaeb0b | 指南补本机结果 | 4 行 | 低 | 需后续补证 |
| 9 | 98832ed | 租约内存 3840MB | wharf.project.json | 低（运维） | 无引擎证据 |
| 10 | a04d202 | 复盘快照入库 | 12-29 两份报告 + 索引 | 中（历史基线） | — |
| 11 | 86bf5e1 | **A/B/C 整改** | 41 文件 +2877/−336：`safety.js` 新增、`clean.js` 大改（计划身份/收据/空间）、三端与 worker 绑定、remediation-a/b/c | **最高**（核心不变量落地） | 改动面大；后续靠真机继续补 |
| 12 | 4682e11 | F1 双语测试 | age-clean / programs-usage 显式 zh/en | 中（修 CI 红） | 需 18.15 矩阵验证 |
| 13 | 82a534f | D-a 收口 | 快捷方式期望数/120s、硬链接告警、映射写失败、PS5.1 数组展平；13 文件 +386 | 高（真机/CI 暴露） | — |
| 14 | e3f0f42 | 记 D-a | CHANGELOG | 追溯 | 纯记录 |
| 15 | 667caba | D-b/D-c | 查询失败=未知/继续等待、`recycle-index.js`；10 文件 +323 | 高 | C# 仅静态断言 |
| 16 | b0f7f73 | 记 D-b/D-c | CHANGELOG | 追溯 | 纯记录 |
| 17 | bcdb3f3 | E 快速扫描回读 | 浏览器 profile 截断、quickScope 全链回读（Markdown/CLI/MCP/HTTP/GUI）；12 文件 +213 | 中 | GUI 只有提示无开关 |
| 18 | 18d366c | 记 E + 文档 | 4 文件 +23 | 追溯 | — |
| 19 | 2186763 | F2 精确 18.15 | CI 矩阵 `[18.15.0,20,22]`；5 文件 | 高（下限首次实测） | — |
| 20 | 8131908 | 修 A7 静态断言 | safety-gates 跟随 recycle-index | 中（门禁适配） | 反映静态断言脆弱 |
| 21 | d3575b2 | 记 F2 + 沙箱 | CHANGELOG/指南 73 行 | 追溯 | — |
| 22 | a7c049c | 记候选哈希 | 复验结果与残留清单 | 追溯 | — |
| 23 | 37f4a29 | **安全性能放大修复** | 复用安全上下文、预计算 canonRoots、不重复 realpath；+76/−12 | **高**（真机发现：637.7s→14.4s，清理预览 >4min→12.9s） | 暴露合成测试未测性能放大 |
| 24 | b7dd816 | 记性能修复 | CHANGELOG | 追溯 | — |
| 25 | 71b90bd | **自扫描进度文件** | walk/expandSafe 跳过 `dsk-progress-<pid>.json`；+31 | 高（真机 107/111 必然 partial 的根因） | — |
| 26 | 32ab696 | 记该修复 | CHANGELOG | 追溯 | — |
| 27 | 90f9f71 | 记真机验证 | CHECKLIST/REMEDIATION 59 行 | 追溯 | — |
| 28 | 7e9dd9f | **真机四发现修复** | `recoveryUnverified`、当前 SID 过滤、PS UTF-8、oddities 30s 预算；16 文件 +365/−30 | 高（Session 0 退化永久删除等） | 仍有 R2 残留 |
| 29 | 4ac2620 | 记四发现 | CHANGELOG | 追溯 | 纯记录 |
| 30 | 40ec815 | 记最终候选复验 | CHECKLIST/REMEDIATION 55 行 | 追溯 | 纯记录 |

**[事实] 统计**：30 次中纯文档/CHANGELOG 提交 12 次（#1,3,5,7,8,10,14,16,18,21,22,24,26,27,29,30 中的记录类，
按“代码+测试”以外的口径约 12–16 次）；代码修复 9 次（#2,4,6,9,11,12,13,15,17,19,20,23,25,28 中的实现类约 9 次）。
最高投入：#11（2877 插入）与 #28（365 插入/16 文件）。

**做对了什么**
1. 把 12-29-2 的 A/B/C 反例当验收条件直接写进 `remediation-a/b/c.js`（精确值断言，如 A1 10 B、B 的 `PLAN_STALE` + 零执行器调用、C 的 2→1/2→2/未知/审计失败）。
2. 真机优先：在笔记本主机跑真实回收/清理/扫描，发现 4 个合成环境抓不到的缺陷，并都在 1–3 次提交内修复 + 回归断言。
3. 候选制品可核：引擎/安装器哈希 + fingerprint + 内嵌哈希一致 + 沙箱安装升级/卸载 PASS，形成可复核的证据链。
4. 发布门禁继续守住：无 tag/发布/审批，CI 只在构建/测试/attest 层面。

**做错了什么 / 遗漏了什么**
1. **验证深度与代码速度不匹配**：首月 18 人日的计划 2 天写完代码，但长写关窗 >60s、1M 基准、高 DPI 三项直接标 UNVERIFIED 留在当前候选周期（R3）。
2. **性能问题靠真机才发现**：`37f4a29` 的 realpath 放大是结构性缺陷（每文件对每个根 realpath），合成测试的根少/文件少未暴露；说明需要“多根 × 大文件数”性能回归（已加，但只在 remediation-a 一处）。
3. **静态断言被当真**：D-b 关窗/查询失败是 C# 行为，本轮只加了源码正则断言（`test/remediation-d.js:207-215`）；E 的 GUI 只断言字符串存在。注入后能“变红”，但只证明字符串在。
4. **文档/陈述追记多且分散**：30 次里逾半是 CHANGELOG/CHECKLIST/REMEDIATION 的追记；可读，但一次真机验证被拆成“修复 + 记 CHANGELOG + 记 CHECKLIST + 记 REMEDIATION”4 次提交，历史可读性与噪声需要权衡。
5. **GUI 侧的“该做未做”**：GUI 仍无快扫开关、无报告回收不可用（12-29-2 §6.1 已点出，本轮未动），与后端能力不对称扩大。

**过去 30 次提交让项目距离最终目标近了多少**：定性判断——在“安全准确性”（最终目标的信任底座）上近了一大步：
从“合成反例存在、任何入口都可能越界”到“共享层闭合、三端+worker 有正反证据、真机可核”；在“可交付性”
上从“四 job 同红、无制品”到“CI 全绿、候选制品+沙箱安装链路可核”；在“用户价值可被感知”（GUI 快扫、
收据展示、采用）上几乎没动。

## 4　历史验收

### 4.1 12-29-2 的 A–G 七项承诺

| 编号与承诺 | 12-29-2 状态 | 现状 | 证据 | 剩余 |
|---|---|---|---|---|
| A · P0 保留边界 | 仍存在（未实现） | **已关闭（合成+真机+沙箱）** | `86bf5e1` + `safety.js`（`:63-99` 单路径、`:105-141` 整子树）；`remediation-a.js` A1/A2 精确值；真机 A1 PASS（keep 保留、只出 10 B）；沙箱 A1 PASS | 只读目录树的空目录窄缝（`readonlyInfoForPath` 不判目录自身）；留作 P3 |
| B · P0 确认范围 | 仍存在（未实现） | **已关闭（合成+真机+沙箱）** | `86bf5e1` + `verifyPlanFresh`（`clean.js:788`）；`remediation-b.js`（499/500/501/1203、跨页插入、重复件改写、报告替换、回收增项、零执行器调用）；真机 B2/B3 PASS | HTTP 缺跨请求绑定（R1）；`clean.js:1041` okCount 回退（R2） |
| C · P1 可信结果 | 仍存在（未实现） | **已关闭（合成+真机）** | `86bf5e1` + `7e9dd9f`；`remediation-c.js`/`remediation-f.js`（2→0/2→1/2→2/枚举失败/noop/审计失败/空间 0/负/未知）；真机回收往返与清空 111/111 | `recycledConfirmedBytes` 在 unverified 时夸大；SID 缓存（R2） |
| D · P1 发布前 | 仍存在（部分） | **部分解决（D-a/b/c 已修；长写关窗未验）** | `82a534f`、`667caba`；`remediation-d.js`；沙箱安装器 0.11.0→0.12.0 升级 + GUI 存活 + 卸载 reg=0；全新安装/卸载 PASS | 长写关窗 >60s UNVERIFIED；D-b 仅静态断言 |
| E · P2 首结果 | 部分 | **部分解决（quickScope 回读 + 100k 1.9×；1M 未跑）** | `bcdb3f3` + `remediation-e.js`；沙箱 100k full 56.4–58.7s / quick 17.3–18.8s / RSS 33MB；真机 `scan C: --quick` 14.4s | 1M 未跑；全盘 `--oddities` 未完成（walk 约 25 分钟） |
| F · P1 当前门禁 | 仍存在 | **已关闭** | `4682e11`（显式 zh/en）；`2186763`（18.15.0 精确矩阵）；`ci-workflow` 同步；REMEDIATION 记录 run `52568000072` / `52746620556` 全绿 | 无 |
| G · P3 方向验证 | 证据不足 | **未做（主动暂缓）** | 无授权样本/采用记录 | 恢复分发后按同窗任务成功复评 |

### 4.2 12-27 的 25 条问题：本轮更新

| 集合 | 分母 | 已验证解决 | 部分解决 | 仍存在 | 证据不足 |
|---|---:|---:|---:|---:|---:|
| 12-29-2 盘点 | 25 | 7 | 15 | 2 | 1 |
| **本次（12-31）** | 25 | **11** | **12** | **2** | **0** |

转为“已验证解决”的 4 条：**P1-4** 备份树否决（`rules.isBackupTreePath` + `remediation-a` 断言）；
**P1-6** 统一大小（四类量分列、父子去重、`measurePathBytes` complete:false）；**P2-10** Node 18.15.0
精确下限（CI run 实测）；**P2-12** 批量`空数组`与失败入队（HTTP 400 + GUI 批量失败停止）。
**P3-5** 真实环境由“证据不足”转为“部分解决”（主机/沙箱/安装器证据已相当充分，高 DPI/读屏/长写仍缺）。
仍存在 2 条不变：**P3-2** UNC/审计（未启动）、**P3-4** 易用性（未启动）。

剩余 12 条部分解决（按残留性质）：P1-3（GUI 无报告入口）、P1-5（百万级/全盘 oddities）、P2-1（跨进程重算）、
P2-4（百万级内存）、P2-5（冷路径同步）、P2-8（部分文案）、P2-9（YAML 语义覆盖）、P2-11（函数无阈值）、
P2-14（未发布，待人工）、P3-1（三端复算/多套翻译）、P3-3（行为测试不均）、P3-5（三项未验）。

### 4.3 对 12-29-2 规划的偏差验收

- **[事实] 明天第一件事**（复建 A1、写最小保护逻辑、三端+worker 零调用、撤保护再红）：已于 `86bf5e1` 当天完成，
  且扩展为 A/B/C 三套行为测试与 12 组注入，超出原计划“A1 单点”范围。
- **[事实] 首月 20 人日（A 5 / B 7 / C 6 / 机动 2）**：实际 2 天完成 A/B/C + D/E/F 主体（合计 30+ 组注入、
  6 个 remediation 套件、约 4000 行测试+代码），偏差 = **工期压缩 10 倍，验证深度未同步**（R3 三项未验）。
- **[事实] 90 天建议（D/F 硬条件 → E/G → 5 名同意体验者）**：D/F 已进入最后一项（长写关窗）；E 部分；
  G 未开始；体验者招募因分发暂停未做。
- **[事实] 原本说“暂停加清理标签、界面重写、新协议迁移、平台扩展、竞品跑分”**：本轮遵守——30 次提交里没有任何
  上述工作，方向纪律良好。
- **[未验证] 12-29-2 §7.4 的实机欠账**：候选在获准实机/VM 重做 #1–#10——本轮 12-30 完成了 #1（MFT 增量 vs 全量真机一致）、
  #2（真实回收往返）、#3（清空与失败）、#4（硬链接）、#5（整理+快捷方式+回滚）、#6（SMART 真机）、#7（配额）、
  #8（安装器升级/卸载/全新）、#10（计划任务）；**#9 高 DPI/读屏仍缺**；另加长写关窗/1M 未验。

## 5　专项审计

### 5.1 架构与技术设计

- **[事实] 分层主线清晰且单源**：`rules.js`（纯规则）→ `guard.js`（路径安全规则）→ `safety.js`（对象/子树
  闸门 + 身份指纹）→ `clean.js`（计划/校验/执行）→ 三端（`bin/disk-clean.js`、`lib/mcp/tools.js`、
  `lib/serve.js`）→ `worker-tasks.js`（子进程执行）。`createEngine` 用闭包隔离状态（`engine-core.js:34`），
  进程内可并发。
- **[事实] 主要复杂度热点**（按行数/嵌套）：`tools()` 单函数 1281 行（`lib/mcp/tools.js:150-1430`，18 工具与
  schema 同文件）；`main()` 393 行（`engine-core.js:1393-1785`，内嵌 `movePath` 约 307 行）；`execute()`
  305 行（`clean.js:858-1162`，recycle-bin 分支约 120 行）；`buildPlan()` 292 行；`walk()` 247 行。
- **[事实] 重复实现**：PowerShell 调用 9 文件 11 处（clean:1169、engine-core:1213、dedup:375、health:142、
  i18n:402、programs:78、recyclebin:164、restore:23/61、usn:199、win:28），flags/编码/超时口径各自维护；
  路径键规范化 `low()` 至少 8 份；clean 结果整形在 CLI（`bin:582-700`）、serve（`443-536`）、MCP（`588-700`）
  各写一遍，MCP 与 worker 还各自 `buildPlan` 一次。
- **[事实] 分层倒置/历史注释**：`worker-tasks.js:4-7` 注释仍称“用子进程而不是把 engine-core 重构为实例化
  上下文”，与现状矛盾；`mftscan.js` require `engine.js`（包装层）。
- **[推断]** 最值得做的架构收敛（按 ROI）：① 统一 `lib/ps.js` 执行器（超时/编码/错误归一）；② 清理结果
  整形单源（`clean.js` 提供 resultView，三端只映射协议）；③ 路径键统一 `guard.normKey`；④ 把 `main()` 的
  整理/快捷方式/移动分支移出 `engine-core.js`；⑤ 拆 `buildPlan/execute` 的 recycle-bin 与 per-type planner。
  不建议现在大重构——A/B/C 刚落地，先让不变量稳定。

### 5.2 代码与工程质量

- **[事实] 错误处理总体诚实**：`verifyPlanFresh` + `planId` 执行前二次校验；`partial`/`unknown`/`auditFailed`
  显式；`measurePathBytes` 顶层不可读返回 `complete:false`。
- **[事实] 已知边界缺陷（本轮复核确认）**：
  - `clean.js:1041-1045`：无逐项行且 `okCount>0` 时把前 N 项强标 `moved`（为测试替身兼容；真实脚本若
    逐项解析失败会假成功）。
  - `clean.js:1084`：`recycledConfirmedBytes` 计入全部 moved 项，即使 `recoveryUnverified`（无恢复键）。
  - `recyclebin.js:175-189`：`currentUserSid` 首次失败即缓存 null（长驻 serve 进程退化为全 SID 统计）。
  - `recycle-index.js:96-104`：`cleanedPathSet` 收审计全部 `paths`（含失败项/`*:\$RECYCLE.BIN`）。
  - `serve.js:443-485,547-560,619-635`：HTTP 写通道无跨请求预算绑定（R1）。
  - `readonlyInfoForPath(p, isFile=false)` 不判目录自身规则（`rules.js:355-367`），只靠子树内文件兜底。
- **[事实] 并发**：`statefile.js` 锁带 nonce/代际/过期隔离；`audit.js` 追加+轮转同锁；但 `recordMoved` 与
  审计分属两锁（非原子），锁不可用时审计在锁外追加（可与轮转并发丢行）。
- **[事实] 资源**：`execFileSync` 阻塞最长 120s（`engine-core.js:1213` 等）；CLI 同步清理在 serve/MCP
  已由 task-runner 子进程隔离；`clean.js:159-174` 子树年龄递归同步 `readdirSync`，重复件计划阶段对每对
  做全量 digest——大目录会有可感知延迟（与 E 的 1M 未知相关）。

### 5.3 产品与功能

- **[事实] 宣称与实现不一致 7 处**（产品子代理核对）：最实质的是 `gui/web/index.html:48` “一键安全清理
  微信/QQ 等缓存与大文件”（无 Tencent/QQ 规则）、`README.md:147` “~8x faster”（旧机自测口径）、
  `README.md:155` “Markdown report (EN/ZH)”与 README 自述模板中文矛盾、“UI strings fully bilingual”
  （风险列 `x.risk` 未 i18n）、退出码 0/1/2/3 文档 vs `fail()` 恒 1、截图说明自相矛盾、GUI 无快扫入口。
- **[事实] 低价值/半成品候选**：`unused-programs`（只读无卸载、标题与“低风险”暗示卸载）、`similar-images`
  （只读无处置）、`oddities`（默认关且慢）、`schedule`（仅扫描）、`manual-cleanup`（只列不删，与 stale-large 的
  冲突已在 A 整改中按“只读否决”处理）、`quota`（需管理员）。这些不是都要删——建议分级：保留但明示
  “只读/仅提示”，从“低风险一键清”的视觉语义中剥离。
- **[事实] 高价值欠缺**：GUI 快扫（大 C 盘 30+ 分钟全盘扫描的唯一出路）、清理后的持久收据与“去恢复”跳转
  （现在仅 toast，失败项只取前 3 个）、保留/排除项的“在执行中仍然生效”说明（A 整改已做了行为，但用户可见
  说明缺）、占用的“多少是真正可释放”解释。
- **[推断]** 产品仍处“给懂行的人/助手用”的阶段：CLI 与 MCP 证据链完整，GUI 面向新手的第一米仍缺（快扫/
  无报告入口/收据）。

### 5.4 UI/UX 与交互

- **[事实] 已做好的**：模态框焦点陷阱、`inert`、Esc、焦点恢复、`aria-live` 状态区、tablist/tabpanel、
  `focus-visible`、历史报告只读横幅、风险/年龄/程序证据/手动清单卡片、批量预览失败即停、部分成功待核
  对象与空间未知提示（`home-report.js:16-24,455`）。
- **[事实] 仍存在的问题**：GUI 无快扫开关（`serve.js` 无 `quick`，`index.html` 无开关）；GUI 无报告时
  `boot.js:14-19` 不渲染报告 → `renderCleanCenter` 不被调用 → `rbBtn.disabled = !rb || hist`
  （`home-report.js:121`）使无报告清空回收站在 GUI 侧不可用，用户难以区分“空/未扫描/枚举失败”；
  清理成功/部分失败以短暂 toast 呈现，无持久收据/无“去恢复”；首页副标题夸大（R5）；未见
  `prefers-reduced-motion`；风险列英文环境可能残留中文。
- **[未验证]** 真实安装版 WebView2、200% 缩放、读屏、键盘全流程——仍需真人桌面会话。

### 5.5 测试与质量保障

- **[事实] 套件与门禁**：56 套件 + 3 项 T1 自检（静态隔离/运行期探针/真实状态目录哈希）= 59；
  `node test/all.js` 本机 **59/59**；`npm run coverage:check` 本机 **85.33% 行 / 87.03% 函数**（阈值 76%，
  每文件 25%，25 个 `KEY_FILES`）；CI `build`（Node 22，含覆盖率、真实回收站 `DSK_TEST_REAL_DELETE=1`、
  构建/指纹/内嵌哈希）与 `compat`（`18.15.0/20/22`）。
- **[事实] 已知跳过点**：`clean-safety.js:16,197-201` 仅 `DSK_TEST_REAL_DELETE=1` 真删（CI build 有）；
  `engine-edge.js:22-42` 链接/长路径创建失败仅打印 `skipped`（**静默**）；`junction-guard.js:25,55` 无联接点
  权限整套 SKIP；`mft-twophase.js:138-146` 无管理员时取消用例跳过；`docs-consistency.js:743-752` 需显式
  `DSK_ALLOW_SHALLOW_GIT=1` 才跳过 CHANGELOG 门禁（CI `fetch-depth:0` 强制）；`_cdp.js` 找不到 Edge/Chrome
  直接抛错（fail-closed，好）。
- **[事实] 断言强度**：remediation-a/b/c 强（精确字节/planId/零调用/全分支）；d 中（D-b 为源码正则）；
  e 偏静态（GUI 仅查字符串）；f 中（引擎 UTF-8 只查源码、clean.runPS 有行为测试）。注入 30+ 组均变红，
  但静态类注入只证明“字符串在”，不证明行为回归。
- **[事实] 覆盖盲区**（相对 12-29-2 §7.3）：跨页插入有、同名替换部分、失败重试核心有（CLI 端到端未见）、
  回收增项有、超期部分、并发写部分（执行中竞态未测）、同卷 0/负增有、**长写关窗无行为测**、**安装版/
  WebView2 无自动化**、MCP 客户端行为无、双语/路径组合部分、Node 18.15 有（仅全量测试）、100k/1M 无自动化。
- **[事实] 门禁可被绕过的小缝**：`capability-matrix.js:62-65` 从源码直接正则提取 `case '...'`，不剥注释/
  字符串；`docs-consistency.js` 1059 行大量文本匹配，与 `capability-matrix`/`repo-refs` 有重叠。
- **[未验证]** 本轮本地实跑了 `node test/all.js` 与 `coverage:check`（上次 12-29-2 因审查约束未跑，本轮
  任务允许安全验证故已实跑），但未复核远端 CI 在 HEAD `40ec815` 的最新 run 原始日志（仅依据 REMEDIATION
  记录与本地结果）。

### 5.6 数据、运维与工程治理

- **[事实] 依赖克制**：runtime 仅 `jpeg-js`、`pngjs`；dev 仅 `esbuild`、`postject`；CI 有 `npm audit
  --audit-level=high` 与运行期依赖白名单步骤、action 固定 SHA、禁用缓存、权限 `contents: read`。
- **[事实] 发布状态机**：`docs/RELEASE-STATUS.json`（github 0.12.0 pending / npm 0.7.1 lagging /
  winget 0.9.0 pending-pr）；`update-release-status.js` 回写；发布脚本有 tag==HEAD、已发布拒绝重发、
  `-Rerelease` 约束、release-docs 门禁等断言（`test/release-gate-args.js` 守门）。
- **[事实] 构建产物**：本地 `dist/disk-clean-win-x64.exe`（SHA-256 `2214b071…`，fingerprint
  `0.12.0+4ac2620 dirty=false`）；`gui/dist/disk-clean-setup-0.12.0.exe`（`c9f657d3…`，内嵌引擎一致）；
  旧 0.11.0 安装器仍在 `gui/dist/`（未删除，按用户规则保留）。
- **[事实] 数据/状态**：`~/.disk-clean/` 下有报告/审计/计划/映射/MFT 缓存/恢复索引/jobs；审计有轮转；
  recycle-index 上限 5000；job-store TTL 30 分钟。真机保留 `C:\Users\SQCYQS\.disk-clean`（产品运行数据）。
- **[未验证/风险]** 沙箱运行后 C 盘可用 `14.32 GB`，较沙箱前 `15.86 GB` 低约 1.5 GB，未进一步排查
  （疑为 Windows Sandbox/系统缓存）；发布后回下载校验未做（未发布）。

### 5.7 业务领域专项（Windows 磁盘清理特有）

- **[事实] 回收站语义是最大领域坑，本轮踩到并修了 3 个**：Session 0（SSH）下 Shell 删除退化为永久删除且
  `recoveryKey=null`（`7e9dd9f` 标 `recoveryUnverified`）；`Clear-RecycleBin` 只清当前用户而快照统计全 SID
  （`7e9dd9f` 按当前 SID 过滤）；PowerShell 本地化异常 GBK 乱码（`7e9dd9f` 统一 UTF-8）。仍有：`currentUserSid`
  失败缓存、`recycledConfirmedBytes` 语义、`cleanedPathSet` 归属。
- **[事实] NTFS/MFT**：USA fixup、ATTRIBUTE_LIST 扩展 extent、缓存 v2、`zeroReads` 告警、512 字节簇拒绝、
  真机 972,760 文件 / 267,508 目录 / 1,243,856 记录 / 153 GB 与增量/全量一致。
- **[事实] 云同步/OneDrive 占位**：去重/清理/整理全链路跳过云同步路径（`guard.isCloudSyncPath` 精确段 +
  `OneDrive - <组织>` 变体已加强）；未对占位文件哈希避免隐式下载。
- **[事实] 文件占用**：真机 3 项被占用（NVIDIA DXCache 160.8 MB、WSL `swap.vhdx` 36 MB、`~$KC6D3.tmp`）
  重试失败，保留原状——符合“宁漏不误伤”。
- **[事实] 系统/权限**：无管理员时 MFT/SMART/配额返回明确提示；UAC 非恒提权（asInvoker）；发布未签名。
- **[未验证]** 真实碎片卷 MFT 全量精度、跨卷硬链接/UNC、长写强停、非管理员真人 GUI 安装流程。

## 6　优势与值得保留的优秀实践

1. **安全规则单源 + 对象级/子树级闸门**：`guard.js` + `safety.js` 不新增第二份名单；A1 10 B 精确断言、
   整子树否决、旧报告缺 excludes 拒绝——这些是同类工具少见的严谨。
2. **默认 dry-run + 一次性绑定凭据 + 会话账本 + 任务持久化**：MCP 的 `confirmToken`（一次性/10 分钟/
   绑定 payload+报告指纹+会话）、ledger 先于 consume、worker 复算 planId——协议层设计成熟。
3. **注入验证文化与“测试绝不碰用户数据”三道防线**：`test/all.js` 的 T1 静态/运行期 probe/真实状态目录
   哈希；REMEDIATION 记录每组注入的变红断言；30+ 组可复现。
4. **真机 + 沙箱 + 安装器证据链**：合成镜像之外，用真机和一次性 Windows Sandbox 验证真实回收、安装
   升级/卸载、MFT 一致、100k 基准，候选身份有哈希/指纹。
5. **发布门禁与状态机**：`RELEASE-STATUS.json` 单源、tag==HEAD、已发布拒绝重发、release-docs 门禁、
   审批人与审批强度分级（`docs/WHARF-APPROVAL.md`）。
6. **诚实失败语义（本轮加强）**：`partial`/`unknown`/`recoveryUnverified`/`auditFailed`/`freedBytesPartial`
   与退出码 0/2/1 三端一致；不把未知当 0。

## 7　问题、风险及综合债务清单

| 编号 | 级别 | 问题 | 证据 | 根因 | 建议最小修复 | 验收 |
|---|---|---|---|---|---|---|
| R1 | P1 | HTTP 写通道缺跨请求预览绑定 | `serve.js:443-485`（apiClean 无 token/ledger；expectedPlanId 同请求自算）、`:547-560`（organize apply 任意 items）、`:619-635`（dedup rollback 无 dryRun 默认） | GUI 模型依赖本地回环 + Bearer + 弹窗确认，未复用 MCP 两阶段 | 至少：`/api/dedup rollback` 加 dryRun 默认与显式 confirm；`/api/organize apply` 只接受服务端保存的 plan+planId；`/api/clean` 执行请求绑定 `planId`（已传 `expectedPlanId`，可要求必须来自前一次预览响应） | 单请求直发被拒或仅 dry-run；跨请求改计划被拒；`serve-integration`/`gui-e2e` 行为断言 |
| R2 | P1/P2 | 收据语义 4 处残留 | `clean.js:1041-1045,1084`；`recyclebin.js:175-189`；`recycle-index.js:96-104` | 兼容测试替身的回退、SID 缓存策略、归属集合过宽 | ① 删除 okCount 强标回退（无逐项行且无法核实 → `recoveryUnverified`）；② unverified 时 `recycledConfirmedBytes` 置 null 或 0 并标 `unverified`；③ SID 失败不置 `resolved`（下次重试）；④ `cleanedPathSet` 只取 `items.status==='moved'` 且排除 `*:\$RECYCLE.BIN` | 注入旧行为变红；新增 4 组行为反例 |
| R3 | P1（发布前） | 长写关窗 >60s、1M 基准、高 DPI/读屏、全盘 oddities | `REMEDIATION` §6.4/§7.4；`REAL-ENVIRONMENT-CHECKLIST` #9 | 未做专门场景/设备 | 长写：假慢 worker + 关窗行为测试；1M：合成生成器 + 3 复跑；高 DPI：真人或自动化缩放；全盘 oddities：预算/采样速率优化或默认关闭保持 | 每项有记录/断言；发布评审前由人决定是否接受为已知限制 |
| R4 | P2 | GUI 无快扫入口；GUI 无报告回收不可用 | `serve.js` 无 quick；`index.html` 无开关；`boot.js:14-19`；`home-report.js:121` | 后端先行、GUI 未跟上 | serve `/api/scan` 透传 `quick`；GUI 扫描区加“快扫”开关与范围提示；无报告时渲染清理中心（至少回收站入口可用） | `gui-e2e` 行为断言：quick 点击发 `quick:true`；无报告时回收站按钮可用 |
| R5 | P2 | 文档/UI 宣称与实现不一致 | `index.html:48`；`README.md:147,155`；风险列 i18n | 文案未跟随规则与口径更新 | 删“微信/QQ”；`~8x` 改“旧机实测约 8×，同机未验证”或删；统一 Markdown 语言说明；风险值走 i18n | `gui-i18n` 覆盖风险列；docs 门禁或人工核对 |
| R6 | P2 | 测试静态断言/静默 SKIP/宽 mock | `remediation-d.js:207-215`、`remediation-e.js:114`、`remediation-f.js:106`、`engine-edge.js:22-42` | 追求“有回归”先写了字符串锁；链接创建权限不可控 | D-b 逻辑抽模块行为测；GUI quickScope 走真实 serve 的 e2e；引擎 runPS 实测一次；engine-edge 失败改显式 SKIP 计数并在 CI 断言关键能力必须执行 | 注入后以行为差异变红；汇总中不再有静默 skipped |
| R7 | P2 | P3-2 UNC 与审计例外未做 | `engine-core.js` 无 UNC 处理 | 一直后排 | 合成 UNC 往返用例 + 例外有审计 | 合成测试通过 |
| R8 | P2 | P3-4 易用性：帮助未列退出码；`--quick` 单根限制只在运行时提示；日程/配置英文 | `bin/disk-clean.js:1261`、`:149` | 未排期 | 帮助补退出码与约束；逐动作帮助测试 | CLI 帮助断言 |
| R9 | P3 | 架构债务：PS 调用 11 处、结果整形 3 份、路径键 8 份、大函数 | §5.1 | 演进累积 | `lib/ps.js`；`clean.resultView`；`guard.normKey`；拆 `main()`/`execute()` | 无行为变更，测试全绿 |
| R10 | P3 | 分发/签名/采用数据 | `RELEASE-STATUS.json`；`docs/DISTRIBUTION.md` | 用户主动暂停 | 恢复分发时按 DISTRIBUTION 清单；G 按同窗任务成功复评 | 由人决定 |
| R11 | 说明 | 备份树保守否决（`backup/backups/...`）与只读目录空目录窄缝 | `rules.isBackupTreePath`；`rules.js:355-367` | 宁漏不误伤 | 保留为已知取舍；可在规则注释写明 | — |
| R12 | 记录 | 沙箱后 C 盘可用 15.86→14.32 GB 未解释 | CHECKLIST 2026-12-30 | 未排查 | 真机复测一次 `drives`/`dir` 对照 | 有解释或确认为系统缓存 |

## 8　历史经验与应固化事项清单

| 经验 | 事实依据 | 应固化动作 |
|---|---|---|
| 合成测试抓不到真实 Windows 语义 | `7e9dd9f` 修 4 个真机才发现的问题（Session 0 永久删除、SID、GBK、oddities 慢） | 真机清单每版必跑；新写路径先写“真机反例”再写代码 |
| 性能问题常在“规模 × 每文件重算”上 | `37f4a29` 637.7s→14.4s 的 realpath 放大；合成根少未暴露 | 把“多根 × 1 万文件”计时回归纳入常规套件；记录在 BENCHMARKS |
| 自己产生的临时文件会污染自己的扫描 | `71b90bd` `dsk-progress-<pid>.json` 被列为 junk-temp → 必然 partial | 任何在 %TEMP% 写临时文件的组件都应有“自排除”测试 |
| 兼容测试替身会造成生产回退 | `clean.js:1041` okCount 强标前 N 项 | 替身兼容逻辑必须注明生产风险；能用显式注入代替就不改生产分支 |
| 文档追记容易“一次验证拆四次提交” | 30 次中逾半为记录类 | 修复+CHANGELOG 可合并一次提交（保持单主题） |
| 规则名字先于边界 | 12-27/29 的多次误伤（backup、OneDrive 变体、D3DSCache） | 新规则必须带“反例路径”单测（`rules-integrity` 已有影子） |
| 门禁静态字符串可被注释/文案绕过 | `capability-matrix.js:62-65` 不剥注释；`docs-consistency` 文本匹配 | 门禁抽取前统一剥注释（已有 `stripJsComments` 模式）；行为优先于文本 |

**仍需人工记忆、适合固化的**：长写关窗/1M/高 DPI 三项验证状态（可进 `REAL-ENVIRONMENT-CHECKLIST` 的
“阻塞发布”列）；发布审批（`approval.js` 已固化）；分发暂停（`RELEASE-STATUS.json` 已固化）。

## 9　产品及现有功能优化建议

1. **GUI 快扫开关 + 范围回执**（P1/P2）：serve `/api/scan` 透传 `quick`；首页加“快扫（只查常见缓存）”；
   结果顶部显示 quickScope 与“未覆盖全盘”。预期：大 C 盘首屏从“等 30 分钟”变成“几十秒出可预览清单”。
2. **清理收据持久化**（P1，依赖 R2）：成功/部分/未知后展示“请求 N / 确认 N / 待核 N、原路径逻辑减少、
   卷可用变化未知/实测”，失败清单可展开，提供“去恢复”入口；不再只靠 toast。
3. **无报告可用的清理中心**（P2）：无报告时渲染清理中心与回收站入口（后端已支持），空态区分“未扫描/
   空/枚举失败”。
4. **文案诚实化**（P2）：删“微信/QQ 缓存”；`~8x` 改为可复现口径；风险列 i18n；`unused-programs` 处
   从“低风险”视觉中剥离，写“使用情况未知”。
5. **低价值能力收口**（P3）：similar/oddities/schedule 明示只读/仅扫描；`manual-cleanup` 与建议页的
   标签互斥；避免“可清理”与“只读保留”在同一屏并列却不解释。

## 10　战略发展方向评估

| 候选路线 | 独特价值与现有依据 | 成本 | 风险/机会成本 | 结论 |
|---|---|---|---|---|
| **主线：大盘扫描与清理准确性**（盘紧的 Windows 用户及助手） | quick 14.4s、100k 1.9×、MFT 真机一致、A/B/C 安全不变量、收据/恢复/回滚 | R1–R3 约 4–6 人日 + 验证 | 少做新入口与采用实验 | **推荐继续**。安全底座刚落地，下一步是把残留收口并让 GUI 用上 |
| 候选 2：桌面体验与交付（新手/非开发） | 任务首页、风险卡、历史、浏览器测试已有；安装器升级/卸载 PASS | GUI 快扫/收据/无报告 2–4 人日；壳与交付另计 | 易点击放大误选，需先 R1/R2 | **并行小步**（只做快扫+收据+无报告），不做界面重写 |
| 候选 3：审计型 MCP（自动化维护者/AI 客户端） | 17 工具、token/账本/持久任务 | 协议扩展 8–12 人日 | 不能补引擎遗漏；客户端忽略字段 | **暂缓**，先用自己的 mcp-e2e + 10–20 组固定对话证伪 |
| 从零重设计会怎么做 | 保留 guard/safety 单源、合成镜像、默认 dry-run、token/账本、逐项收据、注入验证 | — | — | 会省掉：三端各自结果整形、各自 buildPlan、文本锁、手抄计数；计划与执行统一 `planId` |

**放弃其他路线的原因**：新能力（新清理类型/新平台/新协议）在 R1–R3 未收口前增加的是误处理面而不是价值；
竞品跑分/分发恢复受外部约束且无采用数据。**重新考虑的条件**：A–C 不变量在真机连续 2 周零越界且长写/1M
有证据后，若用户反馈主要矛盾是“等太久”则加 E 的优先级；若恢复分发，则先做 D/交付与渠道再考虑 L2。

## 11　分阶段路线图与可执行任务清单

### 短期（本周 / 1–2 周）

| ID | 优先级 | 任务 | 为什么现在 | 实施 | 模块 | 工作量/风险 | 验收 |
|---|---|---|---|---|---|---|---|
| T1 | P1 | 收口 R1 HTTP 写通道绑定 | 唯一仍未闭合的执行边界 | dedup rollback 加 dryRun 默认+confirm；organize apply 只认服务端 plan+planId；clean 执行必须带预览 planId | `lib/serve.js`、`gui/web`、`test/serve-integration.js`/`gui-e2e.js` | 1–2 日 / 改动契约需同步 GUI | 单请求直发被拒/仅预览；跨请求改计划被拒；现有 59/59 保持 |
| T2 | P1 | 收口 R2 收据 4 残点 | 让“可信结果”从 99% 到实打实 | 删除 okCount 强标；unverified 时 recycledConfirmed 置 null；SID 失败不缓存；cleanedPathSet 只取 moved | `lib/clean.js`、`lib/recyclebin.js`、`lib/recycle-index.js` | 1 日 / 低 | 4 组注入变红；`remediation-c/f` 扩展 |
| T3 | P1 | R3 三项验证 | 发布评审前最后的硬条件 | 长写：假慢 worker 关窗行为测；1M：生成器+3 复跑写 BENCHMARKS；高 DPI/读屏：真人或自动化 | `test/remediation-d.js`、`scripts/bench-scan.js`、`docs/BENCHMARKS.md`、CHECKLIST | 2–4 日（含 1M 跑数）/ 中 | 有记录与断言；长写未丢映射；1M 有 RSS/首计划数据 |
| T4 | P2 | GUI 快扫 + 无报告清理中心 | 后端能力已就绪、GUI 仍不可用 | serve `/api/scan` 透传 quick；首页开关与 quickScope；无报告渲染回收站入口 | `lib/serve.js`、`gui/web/home-scan.js`、`home-report.js`、`index.html` | 1–2 日 / 中 | e2e 行为断言；中英文案；quick 触发 `quick:true` |
| T5 | P2 | 文案诚实化 + 帮助补齐 | 文档/UI 与实现不一致会伤信任 | 删微信/QQ；改 `~8x`；风险列 i18n；`--help` 补退出码/`--quick` | `gui/web/index.html`、`README.md`、`bin/disk-clean.js`、`lib/i18n.js` | 0.5–1 日 / 低 | `gui-i18n`、`docs-consistency` 通过 |
| T6 | P2 | 测试加固 R6 | 防止“静态红”冒充行为红 | D-b 逻辑抽模块；GUI quickScope 真实 serve e2e；引擎 runPS 实测；engine-edge 显式 SKIP 计数 | `test/*`、`gui/shell` | 1–2 日 / 中 | 注入变红来自行为差异；CI 汇总无静默 skipped |

### 中期（30–90 天）

| ID | 优先级 | 任务 | 实施 | 验收 |
|---|---|---|---|---|
| M1 | P2 | P3-2 UNC 与审计例外 | 合成 UNC 往返、例外审计 | 合成测试通过 |
| M2 | P2 | 清理结果整形单源 + 路径键统一 | `clean.resultView`、`guard.normKey` | 无行为变化，测试全绿，三端码减少 |
| M3 | P3 | `lib/ps.js` 统一执行器 | 9 文件 11 处收敛 | 编码/超时/错误归一，测试全绿 |
| M4 | P2 | 文档/口径收口（R5 余项、R8） | README/退出码/日程英文 | docs/CLI 套件 |
| M5 | P3 | 名义与只读能力分级 | similar/oddities/schedule/unused-programs 的展示语义 | GUI/文档一致性检查 |
| M6 | P1（如恢复分发） | 分发与签名按 DISTRIBUTION/CODE-SIGNING 决策 | 由人批准；不自行外发 | 渠道对齐/验签/回下载 |

### 长期（一年方向）

让 Windows 用户和助手用同一套证据回答“空间在哪里、哪些不能动、我同意了什么、处理后能否恢复、
多了多少可用空间”——把“安全拒绝”和“如实报告未知”也视为完成任务的结果（延续 12-29-2 的一年方向）。
在 R1–R3 收口后，考虑：① 用 MCP 端做“占用解释 → 可释放量”的固定对话基准；② 若用户恢复分发，按渠道
补齐签名与回下载校验；③ 一年内用同窗任务成功/误授权/恢复成功三项指标评估是否需要更深的自动处置。

## 12　验证证据、审查范围及未验证事项

### 12.1 本轮本机实跑

| 命令 | 结果 | 时间/说明 |
|---|---|---|
| `node scripts/check-syntax.js` | PASS，143 文件 | 语法门禁 |
| `node test/all.js` | **59/59 passed**（56 套件 + 3 T1 自检），`evaluated: 59 blocker: 0` | 全量；真实状态目录未被改动 |
| `node scripts/coverage.js --check --quiet` | PASS：**85.33% ≥ 76% 行**；**87.03% 函数 (1107/1272)**；每文件 ≥25%；关键模块达标 | 本机 HEAD `40ec815`；历史基线 12-28 为 83.42%/85.08% |
| `git status --short` | clean；HEAD `40ec815`（2026-12-30 20:44） | 审查前后未改业务代码 |
| 4 个只读子代理 | 安全边界 / 架构质量 / 产品 UX / 测试质量 | 主审对 R2 的 `recoveryUnverified` 子代理误读做了复核更正：`clean.js:1049-1066` 在 `listed` 非数组时仍计算 moved/keyed 并置 unverified（条件块外），该条不成立 |

### 12.2 审查范围

- 读：`AGENTS.md`、`docs/README.md`、12-29 两份复盘、`REMEDIATION-2026-12-29.md`、`CHANGELOG.md`、
  `REAL-ENVIRONMENT-CHECKLIST.md`、`CAPABILITY-MATRIX.md`、`SAFETY.md`、`COVERAGE-BASELINE.md`、
  `RELEASE-STATUS.json`、`RELEASE_NOTES-v0.12.0.md`、`release-guide-v0.12.0.md`、`ROADMAP-REVIEW-2026-12-26.md`、
  `ROADMAP.md`、`lib/safety.js`、`lib/clean.js`（关键段）、`lib/serve.js`（关键段）、`lib/recyclebin.js`、
  `lib/recycle-index.js`、`lib/engine-core.js`（关键段）、`gui/web/boot.js`、`home-report.js`、`home-scan.js`、
  `index.html`、`test/all.js`、`test/_suites.js`、`test/release-env.js`、`test/release-gate-args.js`、
  `README.md` 关键段；git log/diff 统计；覆盖率输出。
- 4 个子代理分别覆盖：安全（safety/clean/recycle/engine/mcp/serve/worker/bin + remediation-a~f）、架构
  （engine-core/clean/tools/bin/serve/worker/ledger/token/task-runner + package/coverage）、产品 UX
  （README/ROADMAP/CASE/gui/web/*/rules/programs/quick-roots/i18n）、测试（all/_suites/_isolate/remediation/
  clean-safety/safety-gates/quick-scan/age-clean/gui-e2e/mcp-protocol/serve-integration/ci-workflow/
  docs-consistency/capability-matrix + coverage/CI）。
- 未改：`lib/guard.js`、`scripts/approval.js`、发布门禁；未执行审批确认/发布/tag/push/删除；未动真实用户卷
  （本机只跑隔离测试；最后一节“主机”事实全部来自 `REMEDIATION`/`CHECKLIST` 的既有记录，非本轮新造）。

### 12.3 未验证事项（明确）

- 长写关窗 >60s（映射/审计不丢）——无自动化、无真机强停记录。
- 100 万文件级基准（E）——未跑（100k 已有三复跑）。
- 高 DPI / 200% 缩放 / 读屏 / 真实安装版 WebView2 交互——需真人桌面会话。
- 全盘 `scan C: --oddities` 的 oddities 阶段（真机未完成）；真机全盘 duplicates/stale-large/old-files 建议。
- 真实碎片卷 MFT 全量精度；UNC；跨卷硬链接（非 PowerShell 回退路径）。
- 发布相关：tag/Release/npm/WinGet/签名——均未执行（pending/暂停）。
- 远端 CI 在 `40ec815` 的原始 run 日志本轮未取（依据 REMEDIATION 记录与本地实跑）。

### 12.4 反方评审与自我校验

| 结论 | 最强反证 | 更便宜替代 | 置信度与推翻条件 |
|---|---|---|---|
| R1 是 P1 而非 P0 | GUI 是本地回环 + Bearer token + 弹窗确认；单请求直发需要本机其他进程窃取 token | 暂不修 HTTP，只在发布说明中标“GUI 仅防误触不防本机恶意进程” | 中高。若确认部署场景只在本机单人且文档明示，可降为 P2 已知限制 |
| A/B/C 已关闭 | 单测使用合成树与系统替身；真机只覆盖了部分场景（A1/B2/B3/回收往返） | 只信真机证据 → 需要更多真机写入场景 | 中高。若出现任一入口“保留对象进入执行集合”的反例，立即降回未关闭 |
| R3 阻塞发布评审 | 候选已通过沙箱升级/卸载、MFT、回收往返；长写关窗是边界场景 | 明确接受为发布限制，先发布 | 中。若维护者决定接受限制并记录，可解除阻塞；若发布后出现关窗丢映射，则追责该决定 |
| 项目方向正确 | 方向已多次在“准确性 vs 可用性”间摆动；本轮压完 A–F 但用户可感知的 GUI 未变 | 先 GUI 快扫/收据（R4）再做 R1/R2 的余项 | 中。若用户反馈集中在“不会用/找不到”，应把 GUI 提到 R1/R2 之前 |
| 12-29-2 的“25 项 7/15/2/1”可更新为 11/12/2/0 | 状态认定依赖“原失败场景”的严格口径；部分“已验证解决”仅有一个套件覆盖 | 只按真机证据严格计数 | 中高。若按最严口径（须真机），已验证解决为 2–3 项 |

**自我提示**：本轮两个子代理结论与 HEAD 代码不一致（产品代理引用了 12-29-2 的旧结论；安全代理仍有 1 条
误读），所以报告里每一条严重项都回到源码行号复核过。坚持以代码/实跑为准，不把子代理的推断当事实。

## 13　最后直接告诉你

1. **项目做得怎么样？** 核心引擎正在变扎实：安全边界（保留/确认/收据）从 12-29 的“有反例”推进到
   “统一层闭合 + 合成/真机/沙箱都有证据”，本地 59/59、覆盖率 85.33%。但它是“给懂行的人/助手用”的成熟度——
   GUI 面向新手的第一米（快扫、无报告入口、持久收据）还没有；v0.12.0 仍是 pending 候选，未发布。
2. **最值得肯定和保留？** 安全规则单源（guard/safety）+ 默认 dry-run/一次性凭据/会话账本 + “测试绝不碰
   用户数据”的三道隔离防线 + 注入验证文化 + 真机/沙箱/安装器证据链。
3. **最大的问题和隐患？** 新发现是 HTTP 写通道没绑预览（R1）与收据语义残留（R2）；更长期是“验证深度跟不上
   代码速度”导致三项硬验证（长写关窗、1M、高 DPI）还悬着（R3）。
4. **过去做得不好的？** 性能/真机问题只能靠真机撞出来（realpath 放大、自扫描进度文件、Session 0 退化永久
   删除、SID、GBK 乱码）；文档追记太碎；静态断言一度被当成行为回归。
5. **你可能没意识到的问题？** ① GUI 没有快扫开关（大 C 盘 30+ 分钟全盘扫描是常态）；② GUI 没有报告时
   清空回收站仍不可用（后端已支持）；③ README/首页有夸大（“微信/QQ 缓存”、“~8x faster”）；④
   `recycledConfirmedBytes` 在 unverified 时仍计 moved 项；⑤ `currentUserSid` 一次失败整进程退化。
6. **哪些早就该完成却没完成？** P3-2 UNC 与 P3-4 易用性（退出码帮助、英文日程等）从 12-27 一直排到最后；
   GUI 快扫从 12-22 的能力矩阵就有“后端有、GUI 无”的记录；长写关窗从 12-27 挂到现在。
7. **哪些工作可以停止？** 继续暂停分发/签名采购/竞品跑分/新协议扩展/界面重写；停止把“局部断言”扩写成
   “所有入口已保证”；停止为测试替身保留生产分支（okCount 强标）。
8. **只能解决三个问题？** ① R1 HTTP 写通道绑定；② R2 收据语义 4 点；③ R3 三项验证（或明确接受为限制）。
9. **只能再开发一个月？** 上面 T1–T6：R1/R2 + R3 验证 + GUI 快扫/无报告清理中心 + 文案/帮助 + 测试加固
   （约 2 周），余下 2 周做 M1/M2 小收敛与一次 1M 基准记录。
10. **一年后希望它成为什么？** 一个“磁盘空间与安全处置”的可信证据层：Windows 用户和 AI 助手都能用它
    回答“空间在哪、哪些不能动、我同意了什么、能否恢复、多了多少”，并且“拒绝”和“未知”也是被诚实呈现的答案。
11. **明天第一件事？** 打开 `lib/serve.js` 把 `/api/dedup {rollback:true}` 与 `/api/organize apply` 的
    执行路径加上服务端预览绑定（dryRun 默认 + planId 校验），配一条“单请求直发被拒”的 `serve-integration`
    行为断言——这是唯一还敞着的执行边界。
