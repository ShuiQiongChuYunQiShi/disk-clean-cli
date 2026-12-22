# v0.9.0 发布后全面复盘与整改（2026-12-21）

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-22

> 范围：`v0.9.0` 发布后（基线 `60a837c`）的架构 / 代码 / 功能 UI / 交互四维 + 固化缺口 + 技术债 / 文档债；
> 随后统一落地可闭环整改并做注入验证。
> 标注约定：**[事实]** 本轮直接实测或代码/文档可证 ｜ **[推断]** 基于事实的判断 ｜ **[建议]** 行动意见。
> 未验证项集中在第十一节，不当作事实使用。
> 本轮未执行任何发布、审批、push、tag、NPM 或 WinGet 外发动作；未触碰真实 `~/.disk-clean`、回收站或用户文件；
> `lib/guard.js` 只**加强**了路径归一化（未削弱任何安全规则）。
> 整改提交：`edf34e3`（外加本报告与 CHANGELOG 的 docs 提交，见 `git log`）。

---

## 一、执行摘要

1. **[事实]** 基线：`master` = `60a837c`（v0.9.0 已发布，tag `v0.9.0` → `5af7f1a`）；全仓 157 次提交；
   `npm run check` 91 文件通过；`node test/all.js` 34/34；**旧统计器**报覆盖率 84.41%。
   本轮整改后：`npm run check` 92 文件；34/34 仍全绿；覆盖率修正统计器后实测 **69.09%**（5309/7684 行），
   阈值重校准为 **67%**（每文件 25%，关键模块见 `scripts/coverage.js`）。
2. **[事实] 最严重的发现是覆盖率门禁本身是假绿**：旧 `scripts/coverage.js` 把 V8 所有 `count>0` range
   直接并集，模块包装函数 `count=1` 覆盖整份文件；偏移还按 UTF-8 字节与固定 `+1` 计算（V8 是
   UTF-16 单位、仓库是 CRLF）。所以 81% / 84.41% 不能代表真实行覆盖。已修正算法（最内层 range 判定 +
   正确行偏移），新增单测（G5），并按 `floor(69.09)-2` 重校准。
3. **[事实] 安全边界有三处真实绕过**：① `guard.isProtectedPath` 只匹配反斜杠字符串，`C:/Windows/...`、
   `C:\Temp\..\Users\...`、8.3 短名/junction 可绕过（`checkDestructivePath` 未做 canonical 归一）；
   ② `organize` 链路（`organize.apply` / 引擎 `--organize` / 候选收集）没有接入 OneDrive 云同步闸门，
   可把 `OneDrive\Documents` 移出同步目录；③ MCP `disk_dedup cmd=hardlink` 信任调用方自造的 `groups`，
   `hardlinkGroup` 不校验内容/大小，任意两个同卷文件会被合并成硬链接（不可逆内容覆盖）。
   三处均已修：guard 归一化 + canonical realpath、organize 全链路 `checkDestructivePath`、硬链接前
   全量 SHA-256/大小校验；`safety-gates` 新增 G1/G2/G3/G4 并在回退注入时全部变红。
4. **[事实] 另有两处“成功假象/数据覆盖”**：MCP `disk_scan` 省略 `roots` 时引擎以 0 个根扫描并写出全 0
   报告，覆盖上一份有效报告；引擎 `report` 写入失败只记 `reportWriteError` 但退出码仍为 0，CLI/MCP
   会展示旧报告。已修：空 roots 显式失败（MCP 回退本地盘并规范化盘符根）、报告原子写且写失败返回
   非零退出码；新增 T16/A3c 注入验证。
5. **[事实] 候选提取/确认/审计三面漂移**：CLI 的 `junk-temp` 只查 `emptyDirSample`（真实报告上常提不到
   候选），MCP 不过滤受保护路径（拿到 `C:\Windows\Temp` 会让 `clean.validate` 整批拒绝），三面上限
   200/300/500 各异；GUI 主页逐组“硬链接”按钮**未传 `dryRun:false` 且服务端忽略 `groups`**，只预览
   却 toast“合并 N 个”；GUI 整理页取消全选反而返回整份计划；回收站清空确认写着“可恢复”且默认勾选
   还原点。已统一为 `clean.pathsFromReport` 单源、`/api/dedup` 服务端校验 groups 子集并真实执行、GUI
   不可逆确认与空选保护；补 `serve-integration` 与 `gui-smoke` 回归锁。
6. **[事实] 状态与并发健壮性**：`config.save`/`report.json`/`report.md`/归档/`health` 历史/`schedule`
   配置原为非原子写或先写后清理；report 归档同秒冲突的 `-2` 后缀排序会被 `pruneArchives` 当更旧；
   serve 的扫描 job 淘汰会删除运行中任务、扫描错误读 stderr 永远只报 `扫描失败(exit 1)`、10s 内仍
   `proc.kill()`（Windows 是 TerminateProcess，拿不到部分报告）；serve 内 `organize`/`schedule run`
   并发调用模块级单例引擎。已修：原子写 + `wx` 占位归档 + 排序键、只淘汰已完成 job + stdout 错误
   解析、取消标记文件（`--cancel-file`，引擎返回 exit 3 + `status:'cancelled'` 部分报告）、serve
   内 engine 调用串行锁、唯一临时文件名；`--cancel-file` 由 T16 测试。
7. **[事实] 错误的“说得对/做得到”**：引擎对 >32MB 重复组只做 head+tail 抽样却未标 `approx`，直接成为
   `clean duplicates` 可删除候选（与 `dedup.js` 的 approx 拒绝策略矛盾）；`health.check` 失败时读旧
   `health.json` 冒充当前 SMART；`quota.analyze` 把 MFT 父子目录合计重复累加且 `C:\UsersOther` 命中
   `C:\Users` 前缀；`recyclebin.list` 空回收站也同步跑 10 秒 PowerShell fallback；CLI `dedup --dry-run`
   被旧解析器吞掉且仅认 `dryRun` 不认 `--dry-run`、`-y` 无效。均已修并有对应断言（G6/G7/T14 等）。
8. **[事实] 文档与发布状态**：v0.9.0 已发布后 CHANGELOG/RELEASE_NOTES/指南正文仍写“尚未打 tag/待发布/
   WinGet 0.8.1”，README Option C 的 `npx` 配置指向 npm 0.7.1（无 token / 无相似图片）却宣称 15 工具；
   `docs/README` 把历史快照放在“现行”；`skills/release-sop` 仍写 13 个 JS 模块（实际 14）；PLAYBOOK
   仍写 8 个高级 Tab（实际 9）。已逐项修正，并新增**发布后状态门禁**（C5）与 **docs 索引登记门禁**（J）。
9. **[事实] 做得好的但尚未固化**：guard 单源、MCP 两阶段 token、报告溯源、测试隔离与真实状态目录指纹、
   `.ps1` ASCII 套件、能力矩阵双向门禁、发布审批/指纹/wharf 链、复盘/方向文档的“事实/推断/建议”
   格式，这些都有效且本轮继续加强；仍缺：契约层（参数/默认值/确认语义/审计落点）自动门禁、
   state 目录锁、engine 可重入/异步化、`lib/serve.js` 与 GUI JS 覆盖率、发布状态单一可机读源。
10. **[建议]** 下一步不要先扩功能广度，先做 **可靠性/状态架构** 与 **GUI 可验证体验** 两条线；
    分发（npm/WinGet/截图/代码签名）按你的决定继续暂停，恢复时再 bump 版本并走码头审批。

---

## 二、基线与方法

- **[事实]** 基线 `60a837c`，`git rev-list --count HEAD` = 157；`package.json`/`lib/version.js` 0.9.0；
  tag `v0.9.0` 指向 `5af7f1abfd88dbe2118f0d6590816bf75f582ebc`；`v0.9.0..60a837c` 有 2 个发布后提交。
- **[事实]** 基线验证：`node scripts/check-syntax.js` 91 文件；`node test/all.js` 34/34（32 套件 + 2 个
  T1 自检；真实 `~/.disk-clean` 指纹未变）；`node scripts/coverage.js --check --quiet` 旧统计器报
  `PASS coverage: 84.41%`。
- **方法**：四个只读审计子代理并行（架构 / 代码与测试 / 功能 UI / 文档与固化）+ 主代理逐文件复核 +
  隔离环境探针（临时目录、`--dry-run`、只读 `node` 调用）。**未**对真实磁盘执行清理/硬链接；**未**触碰
  真实 `~/.disk-clean`（测试统一 `_isolate.js` / T1 指纹守卫）。

---

## 三、做得好的（应继续加强 / 已固化或待固化）

| 实践 | 证据 | 本轮状态 |
|---|---|---|
| 安全闸门单源 `lib/guard.js` + `clean.validate` 白名单 | `lib/guard.js`、`lib/clean.js`、`safety-gates` | 加强归一化与 canonical 校验；未削弱规则 |
| MCP 两阶段 `confirmToken`（一次性/10 分钟/绑定 payload+报告内容哈希/会话隔离） | `lib/mcp/token.js`、`mcp-protocol` | 保持；补强 hardlink 服务端内容校验与 rollback 预览漂移拒绝 |
| 报告溯源与历史归档 | `lib/report.js`，CLI/MCP/GUI 三面 | 修归档原子占位/排序；GUI 增加历史报告入口 |
| 测试隔离 + 真实状态目录指纹守卫 | `test/_isolate.js`、`test/all.js` T1 | 保持 34/34 且真实目录零改动 |
| 门禁文化（能力矩阵双向、文档一致性、版本单源、ASCII、审批、wharf 风险表） | `test/*`、`scripts/*` | 补：CI 必需步骤/SHA pin、发布后状态、docs 索引、GUI 模块全集、覆盖率算法单测 |
| “拒绝要带下一步”的错误契约（CLI/MCP） | `fail(msg,hint)`、工具描述 | 扩展 GUI 错误态/回收站/组织/定时任务确认 |
| 复盘/审计文档格式（事实/推断/建议 + 未验证清单 + 来源） | 上轮 `RETROSPECTIVE-2026-12-21.md` | 本轮沿用并落盘本文件 |

**做得不好但本轮已改进的模式**：候选/默认值/确认语义三面各写一份（统一 candidates + 参数解析单源）；
状态文件裸写（统一原子写关键路径）；测试只覆盖成功路径（补负例/注入）；文档状态写死 8 处（加发布后
门禁 + 索引门禁，但仍建议后续做单一状态源）；只看入口名不看参数/语义（本轮补了部分契约测试，
**完整契约表仍待固化**）。

---

## 四、架构侧

### 4.1 已确认问题（本轮已修）

| 级别 | 问题 | 证据 | 处置 |
|---|---|---|---|
| P0 | 覆盖率统计器假绿（V8 range 并集 + UTF-8/CRLF 偏移） | `scripts/coverage.js` 旧 `executedRanges`/`lineCoverage`；实测真实 69.09% | 修正算法、加 G5 单测、重校准 67% / 25% / 关键模块 |
| P0 | guard 词法校验可被 `/`、`..`、短名、junction 绕过 | `lib/guard.js:49-107`；`C:/Windows/...`、`C:\Temp\..\Users` 探针 | `normalizeLexical` + `protectedHits` + `checkDestructivePath` canonical realpath；G3 注入红 |
| P0 | organize 全链路绕过 OneDrive 云同步 | `organize.apply` 只查 protected；engine `--organize` 也只查 protected；候选收集未排云目录 | 候选/plan/apply/rollback/engine 全走 `checkDestructivePath`；G4、organize-safety 断言 |
| P0 | MCP hardlink 信任客户端 groups（内容不同也可合并） | `tools.js` hardlink 分支；`dedup.hardlinkGroup` 无内容校验 | `validateGroupForHardlink` 全量 SHA-256 + 大小/存在/≤32MB；MCP dry-run 即拒；G1/G8 注入红 |
| P0 | MCP `disk_scan` 省略 roots 扫 0 个根并覆盖报告；空 roots 可写全 0 报告 | `tools.js`/`engine-core` | 空 roots 引擎返回 exit 1 不写报告；MCP 回退本地盘并 `normalizeRoot`；T16/A3c |
| P1 | 引擎/服务层无取消契约（Windows kill 硬杀，exit 3 实际不可达） | `engine-core` 抛 CANCELLED；`serve` proc.kill | `--cancel-file` 协作取消 → 部分报告 exit 3；serve 10s 兜底 kill；T16 |
| P1 | serve 进程内并发调用单例引擎；临时文件名仅 pid | `serve.js` organize/schedule；`organize.js` tmp | `withEngineLock` 串行 + 随机临时文件名 |
| P1 | `lib/serve.js` 未采集（覆盖率盲区） | `NOT_MEASURED_ALLOW` | **未修**（见技术债 T-01） |
| P1 | 状态目录无跨进程锁/CAS | 多处读-改-写 | **未修**（T-02；本轮只原子写/逐组落盘/重读合并） |
| P1 | 同步重任务阻塞事件循环（similar/MFT/health/quota） | `similar-images` 同步读/解码；`serve` 同步 handler | **未修**（T-03；相似组/阈值/文件上限仍待做） |
| P1 | 引擎模块级单例状态与阈值跨 run 残留 / 0 值被忽略 | `engine-core` 全局变量；`if (t.x)` | 修：`resetState` 恢复默认阈值、显式 number 判断（0 生效）；重入未做（T-02） |

### 4.2 架构结论

**[推断]** “`lib/` 单源 + 三面薄壳”在核心安全与共享工具上成立（guard/rules/drives/report/token/audit），
但**执行语义层**（候选提取、确认模型、部分成功、审计落点、参数默认值、取消/并发）仍分散在 CLI/MCP/serve；
本轮把能收口的几类（候选、参数解析、hardlink 校验、状态写）收拢并加测试，但“统一执行网关 + 状态锁 +
引擎可重入”仍是下一阶段最值得做的架构工作。

---

## 五、代码侧

### 5.1 本轮已修（按类收口）

- **路径安全类**：`guard` 统一分隔符/`.`/`..`/裸盘符根、`protectedHits`、`checkDestructivePath` 两层
  （词法+canonical realpath/root 归属）、`checkOrganizeDest` 真实路径检查；`disk_safety_check` 改用
  `protectedHits` 并做 canonical 判断（不再手抄 16 段名单）。
- **硬链接类**：`hardlinkGroup` 前全量校验（存在/普通文件/同大小/≤32MB/内容 SHA-256 一致），拒绝时
  逐 victim 返回 `refused`；`hardlinkGroupsPersisting` 记录真实大小、写回滚记录失败显式 warning；
  备份恢复场景（上次崩溃留下 `.dsk-dup-bak`）不删唯一原件；`rollbackHardlinks` 处理短写、残留备份、
  文件缺失时恢复备份；MCP rollback 执行后重读当前 map 再移除成功项。
- **引擎/CLI/服务契约**：空 roots 拒绝；report 原子写 + 写失败 exit 1 + `reportWriteError` 透出；MCP
  `disk_scan` 失败错误取 `res.error`；`disk_report` 只查自有字段（防 `__proto__`）；`section=markdown`
  返回 `truncated/totalChars/hint`；`history` 不依赖当前报告；`explain_usage` 校验 section；
  `disk_clean` partial 返回 `ok:false` 由 server 统一转 `isError`；dry-run 标 `pathsTruncated`；
  `disk_dedup scan` 返回 `rootsSkipped`；`disk_audit` 类型描述修正并兼容 `type=clean`。
- **CLI 参数/命令**：新建 `lib/cli-args.js` 显式布尔/值表；修 `dedup --dry-run`/`-y`；`scan` 多根
  确认用 `hasYes`；`clean` 候选统一 `pathsFromReport`；`clean junk-temp` 不再忽略 suggestion paths；
  `report <文件名>` 可在 `reports/` 查找归档；`dedup`/`clean` 输出与审计补齐；`recycle list|restore`
  新命令；帮助修正（mcp 文案、不可逆提示、`--help` 子命令）；退出改 `process.exitCode` 防管道截断。
- **清理/回收站**：`clean` 路径清单走 UTF-8 临时文件（不再内联 500 条路径进命令行），每项独立
  try/catch；`Clear-RecycleBin` fail-closed + 枚举二次校验；`recyclebin.list` 无 `$R` 不跑 PowerShell
  fallback；fallback 非绝对路径拒绝恢复；`uniquePath` 上限 1000 并拒绝存在冲突；回收站回退条目不再
  按相对路径恢复到 cwd。
- **健康/配额/定时/归档**：`health.check` 先删旧结果并检查 spawn 错误；`quota.aggregate` 纯函数按顶层
  用户目录/直接子目录精确查表（不再父子重复计费、`C:\UsersOther` 不命中）；`schedule.add` 注册失败
  回滚配置、`remove` 区分“任务不存在”与“删除失败”；`report.archive` `wx` 占位防并发覆盖 + 冲突
  后缀排序修正 + `keep=0` 跳过；`config.save` 原子写 + 有限数字校验；`mftscan.openVolume` 失败关闭 fd。
- **覆盖率**：修正 V8 嵌套 range 与 UTF-16 行偏移；`scripts/coverage.js` 自身进入采集；删过期白名单；
  阈值/关键模块按实测重校准。
- **GUI**：`api()` 带 HTTP 状态；`boot` 不吞 401/5xx；模态框 dialog/aria-modal/Esc/焦点陷阱/焦点恢复；
  盘符卡片可键盘操作并更新计数；清空回收站独立不可逆确认（不再默认还原点）；清理结果读取顶层字段、
  partial 不报“完成”；整理页 0 勾选不执行；主页逐组硬链接传 `groups+tdryRun:false` 并正确渲染
  `f.path`；报告历史 UI；重复表头 i18n；报告 XSS 转义；`view-quota` 盘符选择；`view-health` 刷新
  force=1；计划任务删除确认/状态列；MFT 扫描 loading/错误态；模态框/盘符/toast/进度 live region 等
  可访问性改进；C# 日志 token 脱敏。

### 5.2 未修/已知代码风���

- 见技术债 T-01…T-14；尤其：`lib/serve.js` 未采集；状态目录无锁；引擎单例/同步长任务；MFT 稀疏 run
  与 fd/解析单测；`recyclebin.parseIFile` 启发式；`config.load` 坏 JSON 静默回落；audit 轮转 512KB
  前提；`schedule`/`restore` 等系统级路径缺真实动态测试。

---

## 六、功能 / UI / 交互侧

**已修**：见 §5.1 GUI 条目；能力矩阵补齐 CLI `recycle`、GUI 报告历史界面（缺口清单 #6）；文档不再
宣称 GUI“完全双语”（导航/核心文案双语，部分高级页仍中文硬编码——作为已知债）；`view-similar`
范围标签 i18n；回收站不可逆确认文案/按钮；`clean` partial/失败批量不再 toast 成功。

**仍存在（债/建议）**：
- **[事实]** GUI 部分高级页/报告明细仍中文硬编码；`UIKit.healthCard` 字段标签英文硬编码，中英混排
  （`view-health`）。[建议] 全量 i18n key 迁移 + CI 静态检查 core.js 外 CJK 字面量白名单。
- **[事实]** 无真实浏览器 E2E（`gui-smoke` 只是资源/路由/静态锁）；可访问性仅做了基础语义/键盘/对比度，
  未做读屏/高 DPI/200% 缩放/方向键 Tab 全流程验收。[建议] 用 headless Edge 做关键路径验收（扫描→
  清理→回收站确认→整理空选→历史报告→相似图片空/错误态）。
- **[事实]** 长任务（similar/dedup/MFT/health/quota）在 serve 进程同步执行，期间 `/api/health` 无响应；
  MCP `disk_scan` 等同步 `tools/call` 无 job/进度/取消。[建议] 复用子进程 + progress/cancel 模式，或
  MCP 独立协议版本。
- **[事实]** `view-organize`/`view-dedup`/`view-config` 等失败时多为 toast，缺内联可重试错误态（部分
  本轮已补：health/mft/quota/scan）；`view-audit`/`view-config` 仍只有瞬态 toast。
- **[事实]** `view-similar` 未暴露 `minBytes/maxFiles` 输入（API 支持）；无单文件大小/解码像素上限。
- **[事实]** CLI 仅中文输出（README 已声明）；`--lang en` 仅结构标签。

---

## 七、固化缺口（好实践未固化 / 坏模式未改进）

| 规则/教训 | 现状 | 缺口与建议 |
|---|---|---|
| 覆盖率必须真实测量 | 修算法 + G5 单测 + 重校准 67% | `lib/serve.js`（617 有效行）与 GUI JS 仍未纳入；建议子进程内联启动/拆 handler 采集 |
| 安全闸门单源且规范化 | guard 归一化 + canonical + G3 注入 | 仍缺真实 junction/8.3/UNC/长路径的常态测试矩阵（本轮加了 junction 根外测试） |
| 回归必须注入验证 | 本轮 6 项注入均红（见 §9） | 无自动化模板/PR 模板；证据仍主要在 commit/report |
| 参数/默认值/确认/审计三面契约 | 候选提取、CLI 参数、hardlink 校验已收口 | 仍需一张“能力 × 参数/默认/确认语义”契约表与测试（如 similar threshold/roots 默认） |
| 状态写入原子/并发安全 | 关键路径原子写/逐组落盘/重读合并 | 跨进程锁/CAS 未做；`config`/`dedup-map`/`organize-map` 仍可能丢更新 |
| 文档当前状态不得矛盾 | C5 发布后门禁 + J 索引门禁 + 计数门禁 | Markdown 链接死链、ROADMAP/Release Notes/指南正文、历史快照顶部状态块未覆盖；发布状态仍 8 处重复 |
| Windows/外部工具真实路径 | 本轮修 health 旧缓存/quota 重复/recycle 空 fallback | MFT 成功路径、真实回收站、真实清理/安装器仍未在自动套件里动态覆盖 |
| 引擎可重入/取消 | 取消文件 + 部分报告已可用，serve 串行锁 | 模块级状态仍在；并发/多任务需实例化上下文或子进程化 |
| CI 必需步骤 | `ci-workflow` 断言 4 个必需步骤 + 所有 `uses` 40 位 SHA | 仍无本地 pre-commit；CI 不跑 `dev.js verify`/doctor（仅 test/coverage/mcp-e2e） |

---

## 八、技术债 / 文档债（未清部分）

### 8.1 技术债（优先级从高到低）

| ID | 级别 | 项 | 证据/影响 | 建议 |
|---|---|---|---|---|
| T-01 | P1 | `lib/serve.js` 未采集覆盖率（617 有效行）+ GUI JS 不在统计范围 | `NOT_MEASURED_ALLOW`；coverage 69.09% 不含 serve/GUI | 拆 handler 单元测试或 in-process serve 启停 + 子进程回收 coverage；GUI 静态/浏览器测试计入另表 |
| T-02 | P1 | 状态目录无跨进程锁/CAS；engine 模块级单例 | `config.save` 读改写、`dedup-map`/`organize-map`/`health-history` 多进程并发；serve 并发仍需串行锁 | `lib/statefile.js`（原子写 + 锁/CAS/版本号）；engine 上下文实例化或所有入口子进程化 |
| T-03 | P1 | 同步长任务阻塞事件循环 | `similar.scan` 同步读/解码；MFT/health/quota 同步 handler；MCP 同步 call | similar 子进程/worker + 文件大小/像素上限；serve/MCP job 化、progress/cancel |
| T-04 | P1 | MFT 成功路径/性能证据不足 | 单测多为源码正则/合成；无同机基准对照；MFT 默认化后真实整盘未自动验证 | 可复现 benchmark（同盘 walk vs MFT）+ 大 MFT 内存/取消测试；修复 `topFiles` 只有文件名 |
| T-05 | P2 | 回收站 `$I` 解析启发式/无盘符路径 | `parseIFile` 从 offset 24 找 `:\`；fallback 恢复限制已加提示 | 按版本严格解析 pathLen/offset；UNC/长路径单测 |
| T-06 | P2 | `recyclebin` fallback 条目无法恢复（仅提示） | 回退枚举只给 Name/Path | 用 Shell COM 取原路径或明确只读展示 |
| T-07 | P2 | GUI i18n/可访问性/响应式不完整 | 高级页/报告中文硬编码；UIKit 英文标签；无 E2E/读屏验收；窄屏 media 仅基础 | 全量 i18n + CJK 静态门禁；headless Edge 关键路径；键盘/焦点/E2E |
| T-08 | P2 | 配置坏 JSON 静默回落默认；audit 轮转 512KB 前提 | `config.load`；`audit.rotateAuditIfNeeded` | `load` 返回 warning 并让入口上报；轮转按行数或更低阈值 |
| T-09 | P2 | serve 路由无方法校验；Host 缺失放行；token comparison | `handleApi`/`serve` Host/token | 方法表 + 缺 Host 拒绝 + 常数时间比较 |
| T-10 | P2 | 发布工具链边界 | `sync-winget` 三文件顺序写非原子；`release-docs` git 失败/浅克隆 SKIP 非硬失败；attestation 仅 CI 产物 | 原子写+写后自检；git 错误区分 fail-closed；发布链对齐 attestation/签名（后置） |
| T-11 | P2 | CLI `fix-shortcuts`/`schedule remove` 无 dry-run/--yes；`mftscan/quota` 默认盘符仍隐式 | `bin/disk-clean.js` | 统一确认模型；默认值显式化 |
| T-12 | P2 | similar 无单文件字节/解压尺寸上限；HEIC/WebP 不支持 | `similar-images.js` | maxFileBytes/像素上限 + 新格式评估 |
| T-13 | P3 | `.dsk-e2e-ZWRvu3/` 残留、`gui/dist/` 旧安装器堆积 | 本地 ignored | 人工确认后清理；不自动删除 |
| T-14 | P3 | 代码重复（fmtBytes 多处、规则常量）、MCP 分页仅 report | `lib/*`、`tools.js` | 收敛 util/常量；recycle/audit 分页 |

### 8.2 文档债（本轮已修 / 仍存）

**已修**：CHANGELOG/RELEASE_NOTES/指南/README Option C/WinGet README 的发布状态矛盾；docs 索引拆分
现行/快照并登记本报告；AGENTS 地图；RELEASE-PLAYBOOK 9 Tab、取消机制、发布后 WinGet/npm 步骤；
ROADMAP health 未排期/指针；CONTRIBUTING 运行期依赖；WHARF-APPROVAL v0.9.0 证据与 `<版本>` 占位；
skills 13→14 与日期；COVERAGE-BASELINE 重写；能力矩阵回收站/已修复 #6；CHANGELOG 与发布说明覆盖
修正说明。

**仍存**：历史文档（GUI-PLAN/PROCESS-REVIEW/PRODUCT-REVIEW/SOP-UPGRADE-PLAN/COMPETITIVE-ANALYSIS）
未统一顶部状态块；`docs-consistency` 只查反引号路径不查 Markdown `[]()` 链接与 ROADMAP/Release Notes/
指南/skills 死链；发布状态仍分散 8 处（建议 `docs/RELEASE-STATUS.json` 或指南头部机读字段）；
README 套件数历史段偶有中文数字写法跳过正则；`logs/` 仍在 `.git/info/exclude` 不在 `.gitignore`。

---

## 九、本轮整改清单与注入验证

整改提交 `edf34e3`（63 文件，+2202/-671；新增 `lib/cli-args.js`；62 个既有文件修改）。
覆盖：P0 全部（覆盖率统计、guard 归一化、organize 云同步、MCP hardlink 内容校验、MCP 空 roots/报告
写失败）+ 主要 P1/P2（见 §5.1、§6）。

**注入验证记录（放回缺陷必须变红）**：

| 门禁 | 注入方式 | 结果 |
|---|---|---|
| `test/safety-gates.js` G3 路径归一化 | 把 `lib/guard.js` 的 `normalizeLexical` 改成直接 `return raw`（去掉 `path.resolve`） | exit 1（`FAIL: G3 归一化后不再含 temp 段`）；恢复后 30 组断言通过 |
| `test/safety-gates.js` G1 硬链接内容 | 把 `contains 不一致` 判定改为 `else if (false)` | exit 1；恢复后通过 |
| `test/mcp-protocol.js` G8 hardlink 组校验 | 把 `if (badGroups.length)` 改为 `if (false && badGroups.length)` | exit 1；恢复后通过 |
| `test/cli-and-config.js` T14 参数解析 | 把 `BOOL_FLAGS`/`--no-*` 判定改为 `if (false)` | exit 1；恢复后通过 |
| `test/safety-gates.js` G4 organize 云同步 | 把 `organize.apply` 的 `checkDestructivePath` 改为 `{ok:true}` | exit 1；恢复后通过 |
| `test/safety-gates.js` G5 覆盖率算法 | 把 `if (inner.count > 0)` 改为 `if (true)` | exit 1；恢复后通过 |
| `docs-consistency` C5 发布后状态（提交前人工核对） | 文档原文的「尚未打 tag/待发布」触发失败 | 已修文档后通过 |
| `test/docs-consistency.js` I3 CHANGELOG 覆盖 | 由本轮 docs 提交写入 `[Unreleased]` 短 hash；删除任一 hash 即红 | 见最终验证 |

> 说明：第一次 guard 注入去掉了 `/` 替换，但 `path.resolve` 自身会把 `/` 归一，测试仍绿（不是有效注入）；
> 改为去掉 `path.resolve` 后 G3 变红。记录在此避免误读。

---

## 十、最终验证（整改后实测）

```text
npm run check            → PASS syntax check: 92 files
node test/all.js         → ==== SUMMARY: 34/34 passed ====  evaluated: 34 blocker: 0
                           PASS 真实状态目录未被改动（C:\Users\Administrator\.disk-clean）
npm run coverage:check   → PASS coverage: 69.09% >= threshold 67% (lines);
                           every measured file >= 25% (key modules >= their own threshold)
```

- **[事实]** 覆盖率真实值 69.09%（5309/7684），每文件最低 28.7%（`scripts/mcp-e2e.js`）/29.4%
  （`schedule`）/29.6%（`health`）；关键模块：guard 98.2%、clean 83.9%、engine-core 75.3%、organize 60.6%、
  approval 58.7%。阈值 67%（floor(69.09)-2）、每文件 25%、关键模块 55/80/90/70/55。
- **[事实]** 本轮未执行 `approval.js confirm`、`publish-release.ps1`、`git push`、`gh release`、
  `npm publish`；未触碰真实用户数据；未削弱 `lib/guard.js` 安全规则（仅加强路径归一化）。

---

## 十一、无法验证清单

| 项 | 原因 | 验证方法 |
|---|---|---|
| GitHub tag `v0.9.0` 上的 CI 最新 run 状态 | 本轮未联网/未跑 gh；发布由本机 `publish-release.ps1` | `gh run list --branch v0.9.0` / Actions 页面核对 |
| 真实 GUI 安装/静默安装/WebView2 人工验收 | 本轮未重建安装器/未运行 GUI（分发暂停） | 运行 `scripts/build-sea.ps1` → `build-installer.ps1` → 静默安装到测试目录 → 启动逐 Tab 验收；建议补 headless Edge E2E |
| 真实磁盘上的 MFT 成功路径/耗时/内存 | 需管理员 + 真实 NTFS 卷；本轮仅隔离测试与源码验证 | 管理员机运行 `npm run bench` 与整盘 `scan --suggest`，记录 walk vs MFT 与峰值内存 |
| 管理员路径 `health`/`quota`/真实回收站恢复/清空 | 非管理员或避免触碰真实数据；未执行真实清理 | 在测试 VM/管理员会话用隔离盘与测试回收站执行并保留输出 |
| `winget validate` 当前复核 | 上一轮记录已通过；本轮未重跑外部工具（清单未变；新增测试交叉核对指南 SHA/URL） | 临时目录只放三份 YAML 跑 `winget validate` |
| 外部竞品 star/版本/最新功能 | 本轮未重新联网取样；引用仍是 2026-12-12 快照 | 用 `gh api` 与 lookout 重新取样并标注日期 |
| 旧覆盖率 83.70%/84.41% 的原始三次输出 | 历史未保存且统计器缺陷已作废 | 不可恢复；以修正后的 69.09% 重校准记录为准 |
| 本机 `gui/dist` 旧安装器占用、`.dsk-e2e-ZWRvu3` 残留 | 删除需人工确认 | 人工确认后清理；可先 `dir gui\dist` 核对 |
| npm v0.9.0 / WinGet PR | 用户决定暂停分发；NPM_TOKEN 仍 401 | 恢复时刷新 token（需 `Read and write (publish and stage)`）、走审批发布、提 `microsoft/winget-pkgs` PR |

---

## 十二、往哪个方向优化（建议）

**[推断]** 经过本轮，核心安全底座（guard/token/审计/回滚/发布门禁）已明显扎实；剩余风险与价值最高的
不是“再加功能”，而是**可靠性、可验证性、产品体验**三条线：

1. **P0 — 状态与执行可靠性（最优先）**
   - `lib/statefile.js`：状态目录锁/CAS + 原子写统一所有状态文件（dedup-map/organize-map/config/
     health-history/audit 轮转）；
   - 引擎实例化上下文（或 serve 全子进程化）+ serve 长任务 job 化（similar/dedup/MFT/quota/health）
     带进度/取消；
   - 把 `lib/serve.js` 纳入覆盖率、补 serve 路由契约/并发测试（当前最大门禁盲区）。
2. **P1 — 产品体验可验证**
   - headless Edge 关键路径 E2E（扫描/清理确认/回收站不可逆/整理空选/历史报告/相似图片/错误态）；
   - 全量 i18n（core.js 外中文硬编码清理 + 门禁）、a11y 键盘/读屏/高 DPI 验收；
   - 内联错误/重试态推广到 audit/config/dedup；清理后报告刷新或局部更新；onboarding。
3. **P1 — 差异化能力补强（在可靠性之后）**
   - MFT 真实基准与决策级能力（当前只粗分类；同机 walk vs MFT 对照 + 大卷内存/取消实测）；
   - 跨卷重复报告（只读）、增量扫描缓存、相似图片格式/大小上限；
   - 小工具（空文件/坏文件/无效链接）与 CLI 英文（做/不做写入路线图，二选一）。
4. **P2 — 分发与信任（按你的决定继续暂停，恢复时集中做）**
   - 版本 bump（当前 v0.9.0 已发布，下一轮改动应以 0.9.1/0.10.0 发布）；npm token 刷新与发布；
     WinGet PR；代码签名；将 attestation 对齐实际发布链；截图/GIF 与 README 展示。
5. **固化建议（贯穿）**：发布状态单一可机读源（`docs/RELEASE-STATUS.json` 或指南头部机读字段）；
   能力 × 参数/确认/审计契约表；Markdown 链接与历史快照状态门禁；把本轮“注入验证”步骤写进 PR 模板。

---

## 十三、来源索引

- 代码/测试：`lib/guard.js`、`lib/dedup.js`、`lib/organize.js`、`lib/clean.js`、`lib/engine-core.js`、
  `lib/serve.js`、`lib/mcp/tools.js`、`lib/mcp/server.js`、`lib/cli-args.js`、`bin/disk-clean.js`、
  `gui/web/*`、`gui/shell/Program.cs`、`scripts/coverage.js`、`scripts/release-docs.js`、
  `scripts/sync-winget.js`。
- 测试：`test/safety-gates.js`、`test/mcp-protocol.js`、`test/cli-and-config.js`、
  `test/serve-integration.js`、`test/gui-smoke.js`、`test/clean-safety.js`、`test/organize-plan.js`、
  `test/organize-safety.js`、`test/docs-consistency.js`、`test/capability-matrix.js`、
  `test/ci-workflow.js`、`test/winget-manifest.js`。
- 文档：`docs/COVERAGE-BASELINE.md`、`docs/RELEASE-NOTES-v0.9.0.md`、`docs/release-guide-v0.9.0.md`、
  `docs/README.md`、`docs/CAPABILITY-MATRIX.md`、`docs/RELEASE-PLAYBOOK.md`、`docs/WHARF-APPROVAL.md`、
  `CHANGELOG.md`、`ROADMAP.md`、`README.md`、`README.zh-CN.md`。
- 基线：`60a837c`（v0.9.0 发布后）；整改：`edf34e3`；上一轮复盘：`docs/RETROSPECTIVE-2026-12-21.md`。
- 可复现命令：
  ```bash
  npm run check
  node test/all.js
  npm run coverage:check
  node scripts/dev.js verify
  node scripts/dev.js doctor
  ```
