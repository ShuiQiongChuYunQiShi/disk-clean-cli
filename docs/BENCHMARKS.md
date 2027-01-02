# 性能基准库（BENCHMARKS）

> 文档状态：现行 ｜ 最后校验 2026-12-27

> 目标（L3）：把“MFT 更快 / 引擎够快”从说法变成**可复现的命令与留档数据**。
> **不是 CI 计时门禁**：耗时受机器、磁盘、缓存与后台负载影响；CI 只验证脚本结果正确性
>（`test/bench-scan.js` 检查合成数据集的计数一致），不比较毫秒数。

## 1. 工具：`scripts/bench-scan.js`

脚本在隔离的临时 HOME 下运行（`USERPROFILE/HOME` 指向临时目录），不会触碰真实扫描报告。

### 1.1 合成数据集模式（任何机器可复现、无需管理员）

```powershell
node scripts/bench-scan.js --dataset --files 400 --dirs 40 --dup-groups 20 --json --out logs/bench-dataset.json
```

- 在隔离临时目录生成确定性合成树：`files` 个文件分布到 `dirs` 个子目录，前 `dup-groups*2` 个文件两两同内容（供 dedup 分组），约 5% 为空文件（供 oddities）；生成后立即测量 `walk` / `dedup` / `oddities`，结束后删除临时目录。
- 输出：`dataset`（文件/目录/字节/生成耗时）、`walk`（耗时/文件/目录/字节/峰值 RSS）、`dedup`（耗时/组数/扫描文件/可省字节）、`oddities`（耗时/文件/空文件）、`mft: skipped`（目录不是 NTFS 卷根）、`env`（Node/平台/CPU/工具版本）。
- 用途：同机前后对比（例如改动 walk/dedup/oddities 的并发或缓存前后各跑一次），以及回归时确认结果计数一致。

### 1.2 真实盘符模式（需要管理员 + NTFS 卷根）

```powershell
node scripts/bench-scan.js D:\ --json --out logs/bench-d.json
# 可选：--with-dedup --with-oddities 追加对应只读阶段；--cancel 验证 MFT 立即取消
```

- 对比同机同卷的 **walk（`--suggest --no-mft`）** 与 **MFT 直读**：耗时、文件/目录/字节数差异百分比、`topFilesPathOk`（Top 文件必须是完整盘符路径）、峰值 RSS、`speedup`（walk/mft，仅时间口径，不代表覆盖率）。
- MFT 只适用于 NTFS 卷根且需要管理员；不满足条件时脚本输出 `skipped/error` 原因，不编造数字。
- 注意：MFT 是粗分类且约 98%+ 覆盖（碎片化/ATTRIBUTE_LIST 会给出 `runlistTruncated` 告警），只用于首屏概览，不替代 walk 的最终结果。
- **用户约束**：真实盘符基准会读取整盘元数据，不在用户本机随意运行；需要在隔离测试机/VM 或用户明确同意后执行，输出留档到 `logs/`（已忽略）或本文件表格。

### 1.3 竞品对比（不自动下载/不自动执行）

脚本**不会**下载或运行任何第三方二进制（WizTree/Everything/TreeSize 等）。要做同机竞品对比：

1. 先取得用户明确批准（下载来源、版本、许可、运行命令）；
2. 在同一台机器、同一卷/同一合成数据集、相近缓存状态（冷/热缓存分别说明）下运行；
3. 记录工具名+版本、命令行、耗时、峰值内存（若有）、文件/字节计数口径；
4. 在下方表格追加一行，并注明“不可直接横比”的差异（MFT 覆盖、跳过系统目录、是否统计硬链接等）。

### 1.4 MCP 固定对话基准（v0.35.0，只读口径基准）

```powershell
node scripts/mcp-dialog-bench.js --json --out logs/mcp-dialog-bench.json
node scripts/mcp-dialog-bench.js --only g11,g18   # 只跑指定组（夹具报告组，快速）
```

- **18 组固定对话「占用解释 → 可释放量」**：合成树 + 隔离 HOME + 调低 thresholds；只调只读/预览工具
  （`disk_scan` / `disk_report` / `disk_explain_usage` / `disk_clean` dry-run），**不执行 confirm**、
  不删除/移动任何文件；合成树建在仓库内 `.dsk-dialog-*`（避免落在 `...\Temp\` 被 junk 规则吞掉）并自清理。
- **口径（基准逐组锁定）**：
  - 占用解释（`totalBytes` / `categories` / `junk` / `uncategorizedTop`）与可释放量（`reclaim` 分层）分开：
    `clean`（可走 `disk_clean` 的建议：junk-temp/empty-dirs/duplicates/stale-large/old-files）计入 `cleanTotal`；
    `irreversible`（清空回收站）单列且不计入；`organize` 是移动不删除；`review`
    （unused-programs/manual-cleanup/created-old 等只读提示）不计入可清理量。
  - `junkTotal` 是报告 junk 段（垃圾匹配）的字节和，含回收站/Windows.old/扩展名垃圾等，
    **不等于安全可清理量**（`junkTotalNote` 明示）。
  - 三层数字不等价：建议级 `estBytes`（未经本批过滤）→ `disk_clean` dry-run `estBytes`
    （白名单/安全过滤后的本批逻辑量）→ 执行后 `space.deltaBytes`（卷可用空间前后差；移入回收站不立即释放）。
    基准逐组对照前两层；不执行 confirm。
  - `stale-large` >50 项时：建议 `estBytes` 是全量、`items` 只列前 50；dry-run 默认只取前 50 项（基准记录该差异）。
  - 拒绝/未知：无报告、总大小为 0、非法 section、无 token 执行、篡改 paths 均被拒并给出下一步；拒绝后可重新 dry-run。
- **不是计时门禁**：只看口径与计数（耗时仅记录）；跨机/跨数据集不可直接比较耗时。

## 2. 参考数据（仅留档，不是门槛）

### 2.1 合成数据集快照（2026-12-26，R5 基线）

- 环境：13th Gen Intel Core i7-13700K / 24 逻辑核；Windows x64；Node v22.21.1；disk-clean 0.11.0（基线提交 `2786d9c` 工作树）。
- 数据：`--dataset --files 400 --dirs 40 --dup-groups 20` → 400 文件 / 40 目录 / 267,110 字节 / 20 组重复 / 20 空文件；数据集生成 82 ms。
- 结果（单次运行，仅作量级参考）：

| 阶段 | 耗时 | 结果 |
|---|---|---|
| `walk`（--suggest --no-mft） | 416 ms | 400 文件 / 41 目录（含根）/ 267,110 字节；峰值 RSS 108.8 MB；exit 0 |
| `dedup scan`（minBytes=1） | 20 ms | 20 组重复；扫描 380 文件（空文件跳过）；理论可省 47,030 字节 |
| `oddities scan` | 40 ms | 400 文件；20 个空文件；未截断 |
| `mft` | skipped | 合成目录不是 NTFS 卷根（不伪造数字） |

### 2.2 微基准快照（2026-12-26，D5 前后，合成树 4096 文件；见 D5 条目）

| 场景 | 改造前 | 改造后 | 说明 |
|---|---|---|---|
| `oddities.scan` 4096 文件 | 1797.5 ms | 407.9 ms | 目录级 guard（普通文件不再逐文件 realpath） |
| `reportFingerprint` ×100（2 MB 报告） | 196.1 ms | 9.7 ms | 按 size+mtime+ctime 缓存内容哈希 |
| `mft.deriveResult` 40k 记录 | 44.3 ms | 43.0 ms | Top100 最小堆（大目录下复杂度更优） |
| `audit.appendAudit` ×300 | 1838.6 ms | 1817.0 ms | stat 缓存消除；耗时主要在锁文件 fsync |
| `engine.scan` 4096 文件 | 461.1 ms | 477.5 ms | 全局 IO 信号量（≤64）后的吞吐取舍 |
| `dedup.scan` 4096 文件（无候选） | 41.7 ms | 59.1 ms | 全局信号量（≤16）替代嵌套 pool |

> 这些数字来自隔离临时树，不代表所有磁盘/目录结构；需要新的对比时按 §1 的方法重跑并追加记录。

### 2.3 微基准快照（2026-12-27，v0.15：walk 去掉每目录 realpath）

环境：同 §2.1（Windows x64 / Node v22.21.1）；真实目录 `C:\Windows\WinSxS`（107,503 文件 / 72,197 目录 / 13.76 GB）。`engine.run(['--roots', dir, '--no-mft'])` 实测（同一进程两次）：

| 场景 | 改造前 | 改造后 | 说明 |
|---|---|---|---|
| `walk` WinSxS（两次） | 4838 ms / 4793 ms | 4328 ms / 4353 ms | 约 −10%：`processDir` 不再每目录调用 `fsp.realpath` 做 visited 键（junction/symlink 已按 `dirent.isSymbolicLink()` 跳过，不会成环；多根/重复入队仍按归一化字符串去重） |

另记（只读实测，2026-12-27，C: 盘）：
- `mftscan C: --refresh`（应用 USA fixup 后）：25.3s，2,467,218 文件 / 1,004,472 目录 / 292 GB，无 warnings、`runlistTruncated=false`；随后 `mftscan C:` 走增量（重放 3,559 条变更）15.5s，再跑 15.9s——不再出现旧版 743 万条 `header-record-number-mismatch` 回退。
- 同机 `walk` `AppData\Local`：968,293 文件 / 646,242 目录 / 158.6s——小文件密集目录的吞吐远低于 WinSxS（磁盘/目录结构差异），不作为回归门禁。

### 2.4 微基准快照（2026-12-28，v0.21：MFT 派生聚合 / 程序证据落盘缓存）

环境：同 §2.1（Windows x64 / Node v22.21.1）。合成数据，隔离临时 HOME。

| 场景 | 改造前 | 改造后 | 说明 |
|---|---|---|---|
| `mft.deriveResult` 40,041 记录（20 层深目录链 + 40,000 文件） | 43.2 ms | 26.3 ms | 路径解析沿途祖先一并写 `nameCache` + 目录按深度逆序聚合（旧实现每文件逐级上溯全部祖先）；同脚本同进程 3 次取最好值；30 棵随机合成树（含环/断链/系统目录）新旧输出逐字段相等（0 diff） |
| 程序使用证据采集（每次未缓存 scan 的同步 PowerShell 开销） | 注册表 ~758 ms + UserAssist ~257 ms（约 1.0 s/次） | 24h 内命中落盘缓存 ≈ 0 ms（只读一个 JSON）；`--refresh` 强制重采 | 本机实测 207 个卸载项 / 60 个 UserAssist 记录；旧实现只靠 60s 进程内缓存，CLI/GUI 每次 scan 都是新进程 → 每次都要付约 1 s |

> `staleFiles` 收集即按 `STALE_LARGE_MIN` 过滤是内存上界优化（避免老旧小文件无界进数组），行为等价，不单独给耗时对比。
>
> **为什么定向快速扫描（v0.22）不用 MFT 驱动**：MFT 只按扩展名粗分类、没有目录语境、对碎片化 `$MFT` 覆盖约 98%+，不能作为清理白名单来源（SAFETY「MFT 不参与清理决策」不变量保持不变）。`--quick` 改为按规则锚点枚举现存垃圾根（每 profile Temp/开发缓存/浏览器 profile 缓存 + Windows Temp·Prefetch·Update 缓存）后交给现有 walk 产出正常 schema 报告；清理仍须走白名单/guard/token/回收站。

### 2.5 合成数据集快照（2027-01-01，v0.29.0 R3：100 万文件级）

- 环境：同 §2.1（13th Gen Intel Core i7-13700K / 24 逻辑核；Windows x64；Node v22.21.1；disk-clean 0.12.0）。
- 命令：`node scripts/bench-scan.js --dataset --files 1000000 --dirs 10000 --dup-groups 20 --json --out <temp>`（隔离临时 HOME，结束后自清理）。
- 数据：1,000,000 文件 / 10,000 目录 / 487,895,960 字节（约 465 MB 逻辑）/ 20 组显式重复 / 50,000 空文件；数据集生成 **486,073 ms（约 8.1 min）**。
- 结果（单次运行，仅作量级参考；不是 CI 门禁）：

| 阶段 | 耗时 | 结果 |
|---|---|---|
| `walk`（--suggest --no-mft） | **311,239 ms（约 5.2 min）** | 1,000,000 文件 / 10,001 目录 / 487,895,960 字节；exit 0；峰值 RSS **169.9 MB** |
| `dedup scan`（minBytes=1） | **123,979 ms（约 2.1 min）** | 225,920 组（合成内容按 (size,fill) 周期性重复所致）/ 扫描 950,000 文件 / 理论可省 371,849,280 字节 |
| `oddities scan` | **30,000 ms（触达默认 30s 时间预算）** | 检查 149,368 文件 / 空文件 7,470；`truncated=true`（结果不完整，符合时间预算设计） |
| `mft` | skipped | 合成目录不是 NTFS 卷根（不伪造数字） |

- 说明：`oddities` 自 v0.12.0 起有默认 `maxMs=30000` 时间预算，100 万文件时 30s 内只检查约 15% 文件并明确标 `truncated`（有界抽样而非全量）；`walk` 峰值 RSS ~170 MB 表明引擎在 100 万文件下内存有界。数据来自合成树（每目录 100 文件），不代表真实卷或目录深度分布；跨机/跨数据集不可直接比较。
- 对照（同日 50k 试跑，仅用于估算）：`--files 50000 --dirs 500`：生成 15,519 ms / walk 12,657 ms / dedup 1,839 ms / oddities 4,749 ms（truncated）/ walk 峰值 RSS 173.8 MB。

### 2.6 MCP 固定对话基准快照（2027-01-02，v0.35.0）

- 环境：同 §2.1（13th Gen Intel Core i7-13700K；Windows x64；Node v22.21.1；disk-clean 0.12.0 源码形态）。
- 命令：`node scripts/mcp-dialog-bench.js --json --out <temp>`（18 组，约 20 秒）。
- 结果：**18/18 passed**；覆盖口径见 §1.4（junkTotal ≠ 可清理量、reclaim 分层、建议级 estBytes vs dry-run、
  review 不计入 cleanTotal、OneDrive/只读保留排除、quick 范围、无报告/零字节/无 token/篡改被拒且可重试）。
- 说明：合成树（每文件 10 B–8 KB；thresholds 调低：stale 30 天/100 B、old 10 天/50 B、dup 1 B），
  不代表真实盘；耗时受机器影响，不是门禁。

## 3. 与安全/发布的关系

- 基准脚本不参与清理/整理决策，只读；输出文件写 `logs/`（git 忽略）或用户指定 `--out`。
- 自动化测试 `test/bench-scan.js` 只断言合成数据集下 walk/dedup/oddities 的**计数一致**与 `--json/--out` 可用，不设耗时阈值。
- 自动化测试 `test/mcp-dialog-bench.js` 断言 18 组固定对话的**口径与计数一致**（只读、不执行 confirm），不设耗时阈值。
- 真实 MFT/回收站/安装器等结果另见 `docs/REAL-ENVIRONMENT-CHECKLIST.md` 与 CHANGELOG 中对应版本的实测记录。
