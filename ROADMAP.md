# disk-clean-cli — 开发路线图（ROADMAP）

> **状态说明（2026-12-16）**：下方 Phase 记录覆盖到 v0.7.1（Phase 18）。v0.8、v0.9 的交付见
> `CHANGELOG.md`；**后续方向不看本文件**，请看 `docs/DIRECTION-REVIEW-2026-12-12.md`
> （P0/P1/P2 建议）与 `docs/README.md` 的文档地图。本文件保留为能力建设史。

> 目标：把磁盘清理与分析引擎做成**可发布 GitHub/npm、可独立使用**的开源工具，
> 并以标准 **MCP** 协议把能力开放给任意 AI 客户端。
> 定位：Windows 磁盘扫描 / 分类 / 智能建议 / 安全清理 / 目录整理（含快捷方式修复）。
> 差异化卖点：① 快捷方式自动修复+可回滚（业界首创）② 审计日志+完整回滚 ③ Markdown 可读报告 ④ **MCP 接入 AI（任意客户端通用）**。

---

## 0. 总体策略

- **单一仓库、三形态薄壳**：CLI（`bin/disk-clean.js`）+ MCP server（`bin/disk-clean-mcp.js`）
  + GUI（`gui/`）都只是 `lib/` 的壳，业务逻辑与安全规则只有一份。
- **零 npm 运行时依赖**（历史目标；v0.9.0 起有 `jpeg-js`/`pngjs` 两个纯 JS 图片解码依赖，其余仍为零）：引擎使用 Node 内置模块 + PowerShell（仅快捷方式 COM 修复需要），保证 `pkg` 打包后单文件 exe 可跑。
- **安全默认**：所有破坏性操作默认 `--dry-run`（MCP 侧默认 dry-run，需 `confirm:true`），
  必须显式 `--yes` 才执行；目录移动写 undo 映射可回滚。
- **安全闸门/版本号/规则表各自只有一个事实源**：`lib/guard.js` / `lib/version.js` / `lib/rules.js`。
- **输出双格式**：JSON（机器可读）+ Markdown（人类可读），为 AI 集成与报告渲染留接口。
- **分阶段**：P0 先让"有人愿意试"，P1 补可用性，P2 补场景，P3 补保险与国际化。每阶段有明确验收标准，完成再进下一阶段。

---

## 1. 阶段总览（对应"可优化空间"全部 10 项）

| 阶段 | 内容 | 对应优化项 | 状态 |
|---|---|---|---|
| Phase 0 | 仓库初始化 + 本计划 | — | ✅ 完成 |
| Phase 1 | 独立 CLI（子命令、安全默认、无第三方运行时依赖） | 优化① 独立 CLI | ✅ 完成 |
| Phase 2 | 单文件 EXE 打包 + 演示素材 | 优化① 单文件 EXE | ✅ 完成 |
| Phase 3 | 英文 README + MIT + CI + 发布 | 优化② 英文 README/截图/demo | ✅ 完成 |
| Phase 4 | 规则配置文件（白/黑名单、阈值、保留策略） | 优化④ | ✅ 完成 |
| Phase 5 | 定时任务（schtasks 注册 + 报告归档） | 优化⑤ | ✅ 完成 |
| Phase 6 | MFT 直读快速扫描（WizTree 思路） | 优化③ | ✅ 完成 |
| Phase 7 | SMART / SSD 健康检查 | 优化⑥ | ✅ 完成 |
| Phase 8 | 全盘哈希 dedup（指纹+硬链接去重） | 优化⑦ | ✅ 完成 |
| Phase 9 | 每用户/每目录配额分析 | 优化⑧ | ✅ 完成 |
| Phase 10 | 移动前自动建系统还原点 | 优化⑨ | ✅ 完成 |
| Phase 11 | i18n 多语言（报告模板可扩展） | 优化⑩ | ✅ 完成 |
| Phase 12 | 最终验证 + GitHub 发布 | — | ✅ 完成 |

> 本表是 Phase 0–12 的历史总览，状态以 §17 状态追踪为准（Phase 13–18 也记录在那里）。

---

## 2. Phase 0 — 仓库初始化

- [x] 建目录结构：`bin/ lib/ docs/ test/ .github/workflows/`
- [x] 本 ROADMAP.md
- [ ] `package.json`（name/version/bin/license MIT/scripts）
- [ ] `.gitignore`（node_modules、*.exe、测试产物）
- [ ] 引擎入仓：`dsk-helper.js` → `lib/engine.js`（保持行为不变）

**验收**：`node bin/disk-clean.js --help` 能输出用法。

---

## 3. Phase 1 — 独立 CLI（优化① 独立 CLI）

### 3.1 子命令设计

```
disk-clean <command> [options]

Commands:
  scan [roots]          扫描磁盘/目录，生成报告（JSON + Markdown）
  report <file>         读取已有报告，重新渲染（JSON→Markdown / 终端摘要）
  organize plan|apply|rollback   目录整理（含 includeProgram / fixShortcuts）
  clean                 垃圾清理（回收站/临时文件/空目录/重复文件）
  fix-shortcuts         单独修复指向旧路径的快捷方式
  audit                 查看审计日志
  config                查看/编辑规则配置文件（Phase 4 启用）
  schedule              定时任务管理（Phase 5 启用）
  health                SMART/SSD 健康（Phase 7 启用）
  quota                 每用户配额分析（Phase 9 启用）
```

### 3.2 安全默认（所有破坏性命令）

- 默认 `--dry-run`：只输出将要执行的操作 + 预估释放空间，不真正执行。
- 必须 `--yes` 才执行。
- 每次实际执行写审计日志 `~/.disk-clean/audit.jsonl`（时间/类型/路径/结果）。
- 目录移动写 undo 映射 `~/.disk-clean/organize-map.json`，`rollback` 可恢复。
- 系统关键目录硬禁止：`\windows\` `\program files*\` `\programdata\` `\winsxs\` `\system volume information\` `\$recycle.bin\`。

### 3.3 实施步骤

1. ✅ 复制 `dsk-helper.js` → `lib/engine.js`，模块化改造：`run(argv)` 可重入、状态可重置、直接执行兼容原输出。
2. ✅ 写 `bin/disk-clean.js`：子命令分发 + 安全默认（无 `--yes` 一律 dry-run 预览）+ 终端人类可读摘要 + 进度轮询。
3. ✅ 输出增强：终端摘要（类别比例条/智能建议/散落候选）+ 报告路径回显 + 自动生成 Markdown。
4. ✅ 错误处理：非零退出码 + stderr 错误信息；audit 审计日志 JSONL。

**Phase 1 已发现并修复的关键 bug：**
- `fsp.mkdir('D:\\', {recursive:true})` 对已存在盘根抛 EPERM → `ensureParent()` 先 stat 已存在则跳过（影响 rollback 到盘根目录）。
- PowerShell `Set-Content -Encoding UTF8` 写 BOM → `readJson` 容忍 BOM。
- 引擎在 moved=0 时仍 push 空回滚记录污染最后一批 → 仅 moved>0 时写 map。
- 移动瞬时锁（Defender 扫描）→ movePath 4 次阶梯重试 + rename 失败 fallback copy。

**验收结果（2026-08-16 实测）：**
- ✅ `node bin/disk-clean.js scan D:\` 全盘扫描 60.4s，报告 JSON+MD 落盘，终端摘要完整。
- ✅ `organize plan --include-program` 输出 12 loose + program 候选（⚠ 标注）。
- ✅ `organize apply --yes`（D:\_dsk_cli_test 隔离测试目录）移动 1/1 → `rollback --yes` 回滚 1/1，目录回原位。
- ✅ `clean` 三类型 dry-run 预览 + 系统目录保守过滤；`audit` 日志展示。
- ✅ 修复已同步回 DSH 插件权威引擎 `dsk-helper.js`（预设 + 产品目录，49,382 B）。

---

## 4. Phase 2 — 单文件 EXE + 演示（优化① 单文件 EXE）

1. ✅ ~~pkg~~ 尝试：`@yao-pkg/pkg` 在 Windows 需 GNU patch + 从源码编译 node（缺 NASM）→ **改用 Node 官方 SEA**（`node:sea` + esbuild bundle + postject，离线可用，零外部二进制下载）。
2. ✅ 单文件 `dist/disk-clean-win-x64.exe`（82 MB，内嵌 node 22 运行时）。
3. ✅ Windows 自测：`--help` / `--version` / `scan`（内部子进程 `--internal-scan` 自我调用，`node:sea.isSea()` 区分环境）。
4. ✅ 演示素材：`docs/demo-scan.txt`（终端输出）+ `docs/demo-report.md`（Markdown 报告样例）。
5. ✅ Release 资产：`scripts/build-sea.ps1`（bundle → blob → 注入 → sha256 + checksums.txt）。

**验收（2026-08-16 实测）**：
- ✅ 纯净 PATH（无 node）下 `dist\disk-clean-win-x64.exe --version` / `scan` 均 exit 0。
- ✅ 已知限制：postject 注入会使 exe 的 Authenticode 数字签名失效（SmartScreen 可能提示"未知发布者"，属 SEA 固有行为，发布时在 Release 说明中提示）。

## 5. Phase 3 — 发布准备（优化② 英文 README/截图/demo）

1. ✅ 英文 README.md（对比表 + 安装 + 快速开始 + 安全模型 + 示例输出）。
2. ⬜ 中文 README.zh-CN.md（可选，低优先级）。
3. ✅ MIT LICENSE。
4. ✅ GitHub Actions `.github/workflows/build.yml`（check + smoke + 构建 exe + Release 资产）。
5. ⬜ `CONTRIBUTING.md` + issues 模板。
6. ⬜ git init + 首次提交（本地仓库就绪）。

**验收**：README 英文可读，CI 全绿，Release 资产完整。

---

## 6. Phase 4 — 规则配置文件（优化④）

- ✅ 配置文件 `~/.disk-clean/config.json`（或 `--config <file>`）：
  - `exclude`：白名单（永不清理/移动，扫描时跳过）
  - ~~`blacklist`：黑名单（预留；CLI clean 自动附加候选）~~ —— **v0.7.0 已移除**：
    该字段从未被任何引擎代码读取（配置里写的是"预留"），但 MCP 工具描述一度把它当作
    已有功能对外承诺，属对调用方的假承诺。本仓库原则：要么实现，要么从描述里删掉。
  - `thresholds`：可调阈值（looseMinBytes/looseMinDays、staleMinBytes/staleMinDays、dupMinBytes）
  - `retention`：保留策略（审计行数、日志保留份数）——**auditLines 自 v0.7.0 起真正生效**
  - `junkRules` / `organizeRules`：自定义规则（配置结构已就绪，引擎接入 v1.1）
- ✅ 引擎读取配置（默认值兜底）：`lib/config.js`（deepMerge 默认）+ engine `run()` 加载覆盖阈值与 exclude。
- ✅ `disk-clean config` 子命令：show / set <json路径> <值> / reset / path。
- ✅ `scan --config <file>` 透传（修 cmdScan 未传 --config 的 bug）。

**验收（2026-08-16 实测）**：
- ✅ `config set thresholds.looseMinBytes 10485760` 后，20MB 测试目录被识别为散落候选（默认 100MB 不识别），报告 organizeCandidates=1 + 终端"散落目录候选"均正确；默认阈值对照为 0。

---

## 7. Phase 5 — 定时任务（优化⑤）

- ✅ `disk-clean schedule add <name> --when once|daily|weekly --time HH:MM --roots "C:\;D:\" [--day SUN] [--config <file>]`
- ✅ schtasks 注册（`disk-clean-<name>`），任务触发 `cmd /c ""<exe>" "<entry>" schedule run <name>"`（整体引号包裹，符合 cmd /c 剥离规则）
- ✅ `schedule run <name>`：读任务配置 → scan → 报告归档到 `~/.disk-clean/reports/<ts>-<name>.json/.md`
- ✅ `schedule list`（schtasks CSV 解析 + GBK/UTF-8 自动解码，状态"就绪"）+ `schedule remove`
- ✅ 安全：schedule run 仅扫描+报告，拒绝破坏性操作（`--clean` 直接报错）

**验收（2026-08-16 实测）**：
- ✅ node 环境 + SEA exe 双环境：add → `schtasks /run` 触发 → Last Result 0 → 报告归档生成。
- ✅ 修复 3 个 bug：`__filename` 指向 lib 而非 bin；cmd /c 引号剥离导致任务 exit 1；schtasks GBK 输出解码。

---

## 8. Phase 6 — MFT 直读快速扫描（优化③）

- 调研：解析 NTFS MFT（`$MFT`）直接枚举文件元数据，绕过逐目录遍历。
- 实现方案（选一）：
  a. 纯 Node 读取 MFT（需要解析 MFT 记录格式，复杂但无外部依赖）✅ 已实现
  b. PowerShell 调用 `fsutil` / 卷影 API（受限）
  c. 原生模块/外部工具调用（如 fsutil、Everything SDK）——优先级最低，违背零依赖
- 目标：全盘扫描从分钟级 → 秒级（参考 WizTree）。
- 降级：MFT 不可用（非 NTFS / 无权限）时回退到现有目录遍历。

**验收（2026-08-16 实测）**：
- ✅ `disk-clean mftscan D:`：5.5-8.4s（常规遍历 43.1s，~8x 提速，WizTree 思路）。
- ✅ `lib/mftscan.js`：引导扇区 → $MFT runlist（D 盘 8 个碎片 run，含物理回跳）→ FILE 记录解析（FILE_NAME 长名优先 ns0/3、parentRef 链重建路径、DATA alloc/real 合理性规则）。
- ✅ 一致性抽查：文件数 1,362,274 vs 常规 1,381,931（99%）、目录 196,450 vs 196,460（100%）、总大小 496-532GB vs 630GB（差异来自缺失记录与 alloc/real 口径）。
- ✅ 需管理员权限 + NTFS；非 NTFS/无权限时错误提示（后续接自动降级回遍历）。
- ⚠️ 已知：MFT 碎片 run 读取遗漏 ~1.9 万记录（98%+ 覆盖）；部分系统文件 allocated 字段异常（已用合理性规则兜底）。

---

## 9. Phase 7 — SMART / SSD 健康（优化⑥）

- `disk-clean health`：读取各盘 SMART 数据：
  - HDD：Reallocated Sectors、Pending Sectors、Power-On Hours、温度（wmic / PowerShell Get-PhysicalDisk）
  - SSD：SSD Wear（Percent Lifetime Used，Get-PhysicalDisk 的 Wear）
- 输出：健康等级（健康/注意/警告/危险）+ Markdown/JSON 报告。
- 集成：scan 报告可选包含 health 摘要。

**验收（2026-08-16 实测）**：
- ✅ `disk-clean health`：读取所有物理盘 SMART（Get-PhysicalDisk + Get-StorageReliabilityCounter：温度/Wear/通电小时/读写错误），健康分级（健康/注意/警告/危险 + 具体问题列表）。
- ✅ 本机两块 SSD 实测：JZ-SSD2T-XW 健康（39°C/寿命 0%）、J.ZAO KP SERIES 2TB SSD 注意（57°C 超 55°C 阈值，提示"温度 57°C"）。
- ✅ 结果落盘 `~/.disk-clean/health.json`；PS 脚本走临时 .ps1（`-File` 避免多行 `-Command` 传参问题）。
- ⬜ **未排期 / 未做**：scan 报告可选包含 health 摘要（原计划 v1.1；仍未实现，已从“Phase 0–18 完成”的交付声明中拆出）。

---

## 10. Phase 8 — 全盘哈希 dedup（优化⑦）

- 现状：重复检测仅限用户数据目录（Downloads/Documents/Desktop/Pictures/Videos/Music/OneDrive）且 ≥1MB。
- 升级：
  a. 可选 `--full-dedup`：扩展到全盘（排除系统/程序目录）。
  b. 哈希策略：head/tail 两阶段（已实现）+ 大文件抽样哈希优化。
  c. 硬链接去重（`fsutil hardlink` 或 Node 无直接 API → PowerShell）：重复文件可选转换为硬链接（省空间，需谨慎 + 默认关闭）。
- 报告：重复文件分组 + 可释放空间预估。

**验收**：测试树构造重复文件，全盘模式检测到；硬链接去重可选开启且可回退。

---

## 11. Phase 9 — 每用户/每目录配额分析（优化⑧）

- `disk-clean quota`：按用户（`C:\Users\*`）+ 按目录聚合占用。
- 输出：各用户占用排行、`Users/<u>/Downloads|Documents|...` 各目录占用、可释放空间建议。
- 企业场景：同事间"谁的磁盘占用最多"一目了然。

**验收**：真实机器输出用户级与目录级占用排行表。

---

## 12. Phase 10 — 系统还原点（优化⑨）

- 破坏性操作（organize apply / clean）前可选 `--restore-point`：先创建系统还原点。
- 实现：PowerShell `Checkpoint-Computer`（需管理员 + 系统保护开启），失败则警告但不中止（降级为继续 + 日志记录）。
- 回滚增强：还原点信息写入审计日志/undo 文件。

**验收**：开启系统保护的环境下创建还原点成功；未开启时给出明确提示。

---

## 13. Phase 11 — i18n 多语言（优化⑩）

- 报告模板与 CLI 文案支持多语言：
  - `LANG=zh|en` 环境变量或 `--lang` 参数。
  - 报告模板抽成 `lib/i18n/<lang>.json`（类别名、建议文案、表格头、CLI 帮助）。
- 默认跟随系统语言（`chcp` / `$env:LANG`），兜底英文。
- 保持 JSON 数据字段不变（机器可读层不因语言变化）。

**验收（2026-09-12 修正）**：`--lang en|zh` 切换的是**报告的结构性标签**（Markdown 标题、
字段名、"生成时间/耗时/状态"那一行）。**CLI 自身的控制台输出与建议标题始终是中文**。

> ⚠️ 本项原验收写的是"`--lang en` 输出全英文报告与帮助"，与实现不符：帮助与建议标题从未翻译。
> v0.7.1 按"如实说明"处理——英文 README 顶部明确写出"CLI 输出为中文、`--lang` 只影响报告结构标签"，
> 不再让人以为存在英文界面。**验收条件写宽了，就会长期显示为"已完成"却与事实不符**，
> 这正是本仓库反复出现的"文档比实现更乐观"；可机器判定的部分现已由
> `test/docs-consistency.js` 守门，但"这句话是否夸大"仍需人来判断。

---

## 14. 安全红线（贯穿所有阶段）

1. 永不删除/移动：系统关键目录、`C:\Windows` 家族、Program Files、ProgramData、winsxs、卷影/回收站。
2. 所有破坏性操作：dry-run 默认 + `--yes` 显式确认 + 审计日志 + 可回滚。
3. 快捷方式修复：仅改 TargetPath/Arguments/WorkingDirectory/IconLocation，先备份旧值到 undo 文件。
4. 跨盘移动失败：目标存在 / 权限不足时**跳过并记录**，不强制覆盖。
5. 退出码规范：0 成功 / 1 用户取消或参数错误 / 2 运行时错误 / 3 扫描被取消。

---

## 15. 里程碑

| 里程碑 | 内容 | 预计 |
|---|---|---|
| M1 | Phase 0-1 完成（可独立运行的 CLI） | 第 1-2 天 |
| M2 | Phase 2-3 完成（exe + 英文文档 + CI） | 第 3-4 天 |
| M3 | Phase 4-5 完成（配置 + 定时任务） | 第 5-6 天 |
| M4 | Phase 6-7 完成（MFT 秒扫 + SMART） | 第 7-9 天 |
| M5 | Phase 8-11 完成（dedup + 配额 + 还原点 + i18n） | 第 10-13 天 |
| M6 | Phase 12 发布 GitHub | 第 14 天 |

---

## 16. 测试策略

- **测试树**：`test/tree/` 预置固定结构（含散落大目录、程序目录、重复文件、空目录、垃圾文件），扫描/建议/整理回归。
- **单元级**：规则函数（分类、垃圾匹配、散落判定）——纯函数直接断言。
- **集成级**：完整 `scan → report → organize plan → apply → rollback` 在测试树执行。
- **真实盘抽查**：每阶段在 D 盘（或 C 盘用户区）执行一次扫描，对比前后报告关键数字。
- **安全测试**：构造系统目录路径样本，断言被拒绝。

---

## 17. 状态追踪

每完成一个阶段，更新本表（勾选 + 日期 + 备注）。

| 阶段 | 完成日期 | 备注 |
|---|---|---|
| Phase 0 | 2026-08-16 | 目录结构 + ROADMAP + package.json/.gitignore |
| Phase 1 | 2026-08-16 | 独立 CLI 全命令验证通过；修复 mkdir-EPERM/BOM/空批次/瞬时锁 4 个 bug；同步回插件 |
| Phase 2 | 2026-08-16 | SEA 单文件 exe（82MB，零外部二进制）；无 Node 环境验证通过；demo 素材 + build-sea.ps1 |
| Phase 3 | 2026-08-16 | 英文 README + MIT + CI(SEA) + CONTRIBUTING + issues 模板 + git 首次提交；zh-CN README 待补 |
| Phase 4 | 2026-08-16 | 规则配置文件 config.json：阈值覆盖 + exclude 白名单 + `config` 子命令(show/set/reset/path)；阈值生效对照验证通过 |
| Phase 5 | 2026-08-16 | 定时任务 schedule：add/run/list/remove + schtasks 注册 + 报告归档；node 与 SEA exe 双环境端到端触发验证通过 |
| Phase 6 | 2026-08-16 | MFT 直读快速扫描（实验）：runlist 解析 8 个碎片 run + FILE_NAME 长名优先 + 路径重建 + alloc/real 合理性 size 规则；`mftscan` 命令 5.5-8.4s vs 常规 43.1s（~8x），文件数 99%/目录 100% 一致 |
| Phase 7 | 2026-08-16 | SMART/SSD 健康：`health` 命令（Get-PhysicalDisk + StorageReliabilityCounter：温度/Wear/通电/读写错误），健康分级（健康/注意/警告/危险）；两块 SSD 实测通过 |
| Phase 8 | 2026-08-16 | 全盘哈希 dedup：`dedup [roots]`（排除系统/程序目录，head/tail 两阶段 + 小文件全哈希确认）；`--hardlink --yes` 硬链接合并 + `dedup rollback` 回滚（LinkType 验证通过）；D 盘实测 35s / 1503 组 / 可释放 17.3GB（微信备份/安装包/torch 跨环境重复） |
| Phase 9 | 2026-08-16 | 每用户配额：`quota [盘符]`（MFT 目录聚合按 C:\Users\* 分组 + Downloads/Documents/Desktop 等子目录明细）；C 盘实测 administrator 1.1TB/74.9%（AppData 875GB/Desktop 77.8GB）；修复稀疏 journal 文件 size 超卷兜底 |
| Phase 10 | 2026-08-16 | 系统还原点：organize apply / clean 支持 `--restore-point`（Checkpoint-Computer，.ps1 文件模式）；本机系统保护已开启（1 个还原点），创建受 Windows 24h 频率限制时明确提示且不中断（验收通过）；失败降级写日志 |
| Phase 11 | 2026-08-16 | i18n 多语言：lib/i18n.js（en/zh 字典 + 自动检测：--lang > DSH_LANG/LANG > 系统语言）；scan Markdown 报告标题/表格双语（# Disk Scan Report / ## Summary 等），`--lang en|zh` 实测通过 |
| Phase 12 | 2026-08-16 | **GitHub 发布完成** ✅：仓库 https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli（Public）；Release v0.2.0（disk-clean-win-x64.exe 82.1MB + SHA256SUMS.txt）；CI build workflow 绿（syntax check 全 lib → smoke test → esbuild → SEA build → checksums → artifact → release）；修复 smoke test 绝对路径、build-sea.ps1 编码（ASCII-only，pwsh7 兼容）+ 版本自动读取 |
| Phase 13 | 2026-08-21 | v0.4.0：架构单源化（`lib/engine-core.js` 唯一核心 + `lib/engine.js` 薄壳 + `lib/rules.js` 规则表）；GUI 报告 Tab 化；MFT 直读 / 全盘去重 / 配额 / 健康 / 计划任务落地（**npm 当时未发布，实际首发尚未执行**） |
| Phase 14 | 2026-08-25 | v0.4.1：OneDrive 云同步安全（不哈希/不清理，显著提示）；一键全清（仅低风险）；健康趋势 sparklines；回收站恢复（审计匹配）；GUI 细节修复（默认选盘/容量误读/图标） |
| Phase 15 | 2026-09-11 | v0.5.0（**架构转向**）：删除 DSH 专有插件形态（~3400 行），改用标准 **MCP** 协议接入 AI；**12 个 MCP 工具**；`lib/guard.js` 安全闸门单源（受保护段 8→16）；`lib/version.js` 版本单源（6 处散落 → 1 处可写 + 自动守门）；清除锐评全部 10 项技术债（0 项误报成功、回收站真实规模、硬链接回滚原子化、静态托管越界、query token、危险测试门控）；测试 5→**10** 套件全绿；端到端实测通过；GitHub 发布完成 |
| Phase 16 | 2026-09-11 | v0.6.0（**安全加固**）：修复独立锐评发现的 1 个 P0 + 6 项安全/正确性缺陷 —— 硬链接合并拒绝 `approx` 抽样组（P0，曾致不可逆内容破坏）、硬链接过安全闸门 + 扫描根校验、保护名单 4 份副本收敛为真单源、整理目标防路径穿越、`dedup-map` schema 统一、回收站 `canonKey` 单源、`partial` 部分成功上报、回滚映射原子写、畸形 URL 兜底、`checksums.txt` 发布一致性（G53/G54）；新增 `test/safety-gates.js`，测试 **11** 套件全绿 |
| Phase 17 | 2026-09-12 | v0.7.0（**质量周**）：清除"工具在骗你"的三类问题 —— 假承诺（`config.blacklist` 从未被读取却被工具描述承诺，已删）、口径不一（`retention.auditLines` 配置写了没人读，现惰性生效）、夸大数字（锐评原估"上千重复文件需 30–50 分钟"实测仅 2.4 分钟，据此重排优先级）；另修 CLI 缺 `stale-large`、`dedup rollback` 统一要求 `--yes`、跨盘"双份副本"显隐式上报；`drives` 抽为单源；硬链接合并由 PowerShell 改 `fs.linkSync`（144ms/个 → 0.66ms，**218x**）、dedup 的 `stat` 并发化（1 万文件 292→71ms）；测试 11→**12** 套件 |
| Phase 18 | 2026-09-12 | v0.7.1（**可信数据 + 脚本级门禁**）：①**流程** S3–S10 全部从"文档约定"升级为"脚本级拦截"——发布审批绑定**每个产物的 sha256**、制品指纹断言 build==source、文档一致性闸门（含"测试写了却没注册"与死配置）、声明式发布清单、变更分级、CHANGELOG/发版指南生成器、完成前验证铁律；**CI 不再在 push tag 时自动发 Release**（那等于绕过审批）②**产品** T1–T5——测试不再写用户真实 `~/.disk-clean`（两层守卫：静态 + 内容哈希快照）、报告溯源（生成时间/范围进 CLI+MCP+GUI，>24h 提示）与报告历史（实现 `retention.reports`，gzip 归档）、删除最后两个死配置键、CLI 建议显示修复；`--lang en` 改为诚实说明；测试 12→**17** 套件（+2 项 runner 自检 = **19 项检查**）；已发布 GitHub Release（6 资产）+ npm（`latest=0.7.1`）|

---

## 18. 后续方向（v0.8 起）

Phase 0–18 是**已完成的能力建设史**（health 摘要一项未排期）。后续整改方向以
`docs/DIRECTION-REVIEW-2026-12-12.md` 与最新复盘 `docs/RETROSPECTIVE-2026-12-21-POST-RELEASE.md` 为准
（`docs/PRODUCT-REVIEW.md` 已归档为历史快照）：

| 优先级 | 项 | 目标 / 验收 |
|---|---|---|
| P2 | **T6 分类重建** | 真实盘上最大分类是"其他"（**76.6%**，Top 22 扩展名里 12 个未分类）→ 目标 **< 30%**，并输出"未分类 Top N 扩展名" |
| P2 | **T7 能力矩阵** | 能力下沉 `lib/`，三个协议壳（GUI+CLI 共用同一 exe / MCP）只做转换；用测试守住三处一致 |
| P2 | **T8 错误消息与 doctor** | 缺参数/拼错给出下一步；`disk-clean doctor` 自检（E1–E5） |
| P3 | **T9–T13** | 进度 ETA + 非 TTY 降级、CLI 扫描范围确认、**GUI 去恒定提权**、HTML 报告导出 |

> **为什么不再往本文件追加 Phase**：Phase 列表记录"做完了什么"，而待办会随实测数字变化
> （T6 的目标就是从真实扫描结果里量出来的）。放在 DIRECTION-REVIEW / 复盘里可以带着证据一起更新，
> 也避免"同一件事两处写、然后各自漂移"——本仓库已经因为这类重复吃过多次亏。
