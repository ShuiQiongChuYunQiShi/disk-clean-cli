# 真实环境验证清单

> 文档状态：现行 ｜ 最后校验 2027-01-02

> 自动套件在合成镜像、注入执行器和隔离临时目录上验证逻辑；本清单管的是另一件事：
> **在真实 Windows 环境里，工具是否真的可用**。每项都写清命令、预期、证据保存方式，
> 以及需要什么环境。
>
> 标注：**[只读]** 不改用户数据 ｜ **[写操作]** 会移动/删除（先在测试 VM 或隔离目录做）
> ｜ **[管理员]** 需要管理员会话 ｜ **[VM]** 建议在测试虚拟机执行。
>
> 本机实测（2026-12-23，管理员会话，Windows 10.0.26300）：带 ✅ 的项已实际跑过，
> 输出摘要见第一节；未在本机执行的项在第二节“本机状态”列标注原因。
> 2026-12-26：写操作类项在笔记本的一次性 Windows Sandbox 中用 v0.11.0 Release 产物补齐
> （见第二节末尾“Windows Sandbox 实测环境”）；未触碰笔记本主机数据。

## 一、本机已实测（2026-12-23）

| 项 | 命令 | 实测结果 |
|---|---|---|
| 盘符与真实容量 ✅ | `disk-clean drives` | `C: 477 GB / 499 GB（95.7%，⚠ 剩余不足 10%）`、`D: 630 GB / 704 GB（89.5%）` |
| MFT 直读（管理员）✅ | `disk-clean mftscan C:` | 成功：Top 目录含 `C:\ProgramData 14.0 GB / 33455 文件`、`C:\Windows\System32\DriverStore 13.8 GB / 2521 文件`；脚本自带“实验功能，与常规扫描可能有少量差异”提示 |
| 报告 + 只读体检 ✅ | `disk-clean report --oddities` | 在最近真实报告范围上完成：`空文件 3974 ｜ 不可读 3 ｜ 失效链接 0`（列表按上限截断，counts 为全量统计）；**注意：`report` 会重写 `~/.disk-clean/report.md`**（正常产品行为） |
| 环境自检 | `disk-clean doctor` | 版本一致性、发布状态、语法、套件等分项输出（长输出，按需查看） |
| MFT 增量 vs 全量 ✅ | `mftscan D:` 多次 + `mftscan D: --refresh` | 增量：2,147,822 文件 / 311,835 目录 / 2,459,947 记录；全量：2,147,850 / 311,853 / 2,459,993；总大小均为 479 GB。差异为个位数且与两次运行之间的持续变更方向一致（活跃卷），**不据此判定缓存错误** |
| 回收站往返 ✅ | `clean empty-dirs --yes` → `recycle list` → `recycle restore <完整 $I 路径> --yes` | 2 个空目录移入真实回收站并被恢复到原路径。**注意**：restore 必须传列表里的完整 `$I` 路径，只传短名（`$I2T6VNQ`）会被拒绝 |
| 硬链接合并与回滚 ✅ | `dedup <dir> --min 1 --hardlink --yes` → `dedup rollback --yes` | 合并后两文件 nlink=2，回滚后 nlink=1 |
| SMART / SSD 健康 ✅ | `disk-clean health` | 3 块盘：JZ-SSD2T 39°C、WDC HDD 31°C（166h）、J.ZAO SSD 56°C 标「注意」（仅温度超阈值） |
| 每用户配额 ✅ | `disk-clean quota C:` | 57.5s / 7,135,660 条 MFT 记录；Administrator 232 GB（67.2%，其中 AppData 179 GB），CodexSandboxOnline 184 MB |

## 二、需要管理员或写操作的项

| # | 项 | 命令 / 做法 | 预期 | 证据 | 环境 | 本机状态 |
|---|---|---|---|---|---|---|
| 1 | **MFT 增量与全量一致** | `mftscan D:` → 制造变更 → `mftscan D:` → `mftscan D: --refresh` | 增量与全量逐字段相等；缓存模式行显示 命中/增量/全量 | 三次输出 | [管理员] | ✅ 已实测（差异个位数，见上） |
| 2 | **真实回收站恢复** | 测试目录 → `clean ... --yes` → `recycle list` → `recycle restore <key> --yes` | 文件回到原路径；同名冲突改名不覆盖 | 命令输出 + `dir` | [写操作] | ✅ 已实测（测试目录） |
| 3 | **清空回收站** | `clean recycle-bin --yes` | 显示条目数，执行后下降；失败非 0 退出 | 前后计数 | [写操作] | ✅ 已在笔记本 Windows Sandbox 实测（2026-12-26）：回收站 1 项 → `clean recycle-bin --yes` exit 0 → 0 项；2026-12-30 笔记本主机实测 111 项 → exit 0、可用空间 +1.4 GB、`recycle list` 为空 |
| 4 | **硬链接合并与回滚** | `dedup <dir> --hardlink --yes` → `dedup rollback --yes` | nlink 2→1 | 输出 + nlink | [写操作] | ✅ 已实测（测试文件） |
| 5 | **目录整理与快捷方式** | `organize plan/apply --yes/rollback --yes` | 移动 + 快捷方式重写 + 回滚 | 输出 | [写操作] | ✅ 已在笔记本 Windows Sandbox 实测（2026-12-26）：`organize plan` → `apply` 移动 2/2 项、自动重写 1 个快捷方式 → `rollback` 2/2 项、恢复快捷方式 1 个 |
| 6 | **SMART / SSD 健康** | `disk-clean health` | 等级/温度/寿命/通电 | 输出 | [管理员] | ✅ 已实测（2026-12-23 本机）；2026-12-30 笔记本主机真实物理盘复测：SAMSUNG MZVL2512HCJQ-00BL2 40°C、Samsung SSD 980 1TB 33°C，均 Healthy、寿命已用 0%（补齐沙箱无 WMI 缺口） |
| 7 | **每用户配额** | `disk-clean quota C:` | 用户排行与明细 | 输出 | [管理员] | ✅ 已实测 |
| 8 | **安装器安装/升级/卸载** | 构建 → 静默安装 → 启动 GUI → 卸载 | 安装成功、可启动、卸载干净 | 日志 + 截图 | [VM] | ✅ 已在笔记本 Windows Sandbox 实测（2026-12-26，v0.11.0 安装器）：先装 .NET 8 Desktop Runtime，`/VERYSILENT` 安装 exit 0；`disk-clean-ui.exe` 启动 8 秒后仍存活（子进程 engine.exe、msedgewebview2.exe）；静默卸载 exit 0，安装目录消失、注册表 0 条（WebView2 bootstrapper exit -2147219198，但沙箱内 WebView2 已存在，安装器仍成功） |
| 9 | **GUI 高 DPI / 读屏** | 960×640、200% 缩放、键盘全流程 | 无溢出；焦点可见；读屏可读 | 截图 | [VM/桌面] | ⚠ 未做：需要真人桌面会话与读屏软件；自动化套件 `gui-e2e`/`gui-i18n` 仅覆盖静态/无头部分 |
| 10 | **计划任务** | `schedule add` → `schtasks /run` → `schedule remove --yes` | 归档生成；删除后消失 | `schtasks /query` | [管理员] | ✅ 已在笔记本 Windows Sandbox 实测（2026-12-26）：`schedule add` → `schtasks /query` 存在 → `schedule run` exit 0 → `schtasks /run` exit 0 → `schedule remove --yes` → `schtasks /query` exit 1（任务消失）。**发现并修复**：v0.11.0 的 `schedule run` 未传 `--report`，导致“扫描完成”但报告/归档为 null（`lib/schedule.js` 修于 D1，待下一版验证） |

### 2026-12-30 Windows Sandbox 候选 v0.12.0 实测（commit `2186763`）

- 新增一次性任务 `dsk-sbx-rem-20261230` 与共享目录 `C:\dsk-sandbox-rem-20261230`（未删除旧目录/旧任务）。
- 通过：候选身份哈希/构建指纹、A1 保留边界+真实回收恢复、B2 重复件改写拒绝、B3 空目录漂移拒绝、回收站清空 1→0、硬链接合并/回滚、计划任务 `schedule add/run/remove`（report.json 写出，验证 D1 修复）、MFT 增量/全量 exit 0、配额、真实 MCP E2E/hardlink E2E、候选安装器覆盖升级 0.11.0→0.12.0 + GUI 启动存活 + 卸载干净。
- 环境限制/未验证：`health` 在 Sandbox 无物理盘 WMI（exit 1）；高 DPI/读屏仍待真人；长写关窗 >60 秒未自动验证；100k 合成树 3 复跑 full 107.6–108.3s / quick 29.8–31.7s / peakRSS ≈33MB（沙箱 VM I/O 慢，1M 未跑）。
- 最终候选 `d3575b2`（SHA-256 `cca3bbad…`）在第二次一次性 Sandbox（`dsk-sbx-rem-20261230b`）用 `run2.ps1` 复验：身份/指纹、A1 保留边界、B2 重复改写拒绝、空回收站 noop、整理快捷方式改写（目标变为整理区）与回滚全部 PASS；完整日志 `logs/sandbox-20261230/result.remote.txt` 与 `result2.remote.txt`。
- 完整日志：`logs/sandbox-20261230/result.remote.txt`（本机忽略目录）。

### 2026-12-30 笔记本主机实测（非沙箱，`wb_duzejun-1`，Windows 11 10.0.26300，SQCYQS 管理员）

- **背景**：C: 200 GB，初始可用 12.83 GB（6.4%；残留清理前另一次采样 12.75 GB）。
- **测试残留清理**：注销 4 个 `dsk-sbx-*` 计划任务并删除精确路径 `C:\dsk-sandbox`、`C:\dsk-sandbox-rem-20261230`（合计约 635 MB），可用 → 13.34 GB；之后本阶段任务/工作目录 `C:\dsk-host-verify-20261230` 全部清理，主机 `dsk-*` 任务/目录为 0。
- **候选身份与基础**：`build-info` `0.12.0+d3575b2 dirty=false`（后修复版 `32ab696`，SHA-256 `7db43355…`）；`doctor` 管理员=True、状态目录可写、回收站可访问；`drives` C: 187/200 GB（93.3%）、D/F/G 正常；`health` 两块 SSD Healthy（40°C / 33°C，寿命已用 0%）。
- **MFT 与配额**：`quota C:` 17.9s / 1,243,854 条记录（wb_duzejun 54.6 GB、SQCYQS 16.5 GB）；`mftscan C:` 增量 #1（重放 39 条变更，13.0s）/#2（重放 26 条，12.6s）与 `--refresh` 全量（16.9s）完全一致：**972,760 文件 / 267,508 目录 / 1,243,856 记录 / 153 GB**。
- **真实回收位往返（交互 Session 1）**：合成 Temp 排除 keep 的 `scan` 只出 a.bin/b.tmp（10 B）→ `clean junk-temp --yes` 2/2 → `recycle list` 匹配 2 个 `$I` → `recycle restore --yes` 2/2；keep 保留。**重要环境发现**：SSH 会话在 Session 0，Shell 删除退化为永久删除且 `recoveryKey` 为 null，需在交互 Session（或真实桌面）执行清理才是移入回收站。
- **快速扫描**：`scan C: --quick --no-mft` 枚举 35 个垃圾根 / 5 个 profile，10,050 文件 / 2.0 GB / 571 空目录，触发 E 的浏览器 profile 截断告警（2 处，`truncated=true`）。修复前 637.7s，修复后（`37f4a29`）14.4s / 4.5s。全盘 `scan C: --oddities` 的 oddities 阶段因逐文件 open 约 60 次/秒、20 万上限需时过久，中途终止未完成（未取得 full 建议）。
- **真实清理（用户确认范围：junk-temp + empty-dirs + 清空回收站）**：
  - `clean junk-temp --yes`（交互 Session 1，修复版 `32ab696`）：107/111 成功、逻辑量 1.72 GB、退出码 2（部分）；失败 4 项中 1 项为扫描自身进度文件（`71b90bd` 已修），其余 3 项为被占用对象：`SQCYQS\AppData\Local\NVIDIA\DXCache`（160.8 MB）、`Temp\BE39…\swap.vhdx`（36 MB，WSL 运行中）、`Temp\~$KC6D3.tmp`（252 KB）；重试 `0/3` exit 1，保留原状。
  - `clean empty-dirs --yes`（交互 Session 1）：4/4 成功、退出码 0（刻意保留 `Administrator` / `wb_duzejun` 的空 Temp 根目录，避免删系统 Temp 目录本身）。
  - 孤立旧账户 SID（`S-1-5-21-2564635362-2982989232-1758174225-191698`）回收站 132 个 `$I/$R` 条目、1.31 GB 手工清理（工具 `Clear-RecycleBin` 只作用于当前用户；该 SID 不在本机账户列表）。
  - `clean recycle-bin --yes`（交互 Session 1，工具）：111/111 项删除，退出码 0，卷可用空间 +1.4 GB；`recycle list` 返回空。
  - **最终 C 盘可用 15.86 GB（7.9%）**；保留 `C:\Users\SQCYQS\.disk-clean`（审计/状态，属于产品运行数据，非测试目录）。
- 完整日志：本机 `logs/laptop-20261230/`（已被 `.gitignore` 忽略）。

### 2026-12-30 复验：最终候选 `4ac2620`（主机 + Windows Sandbox）

- **修复提交 `7e9dd9f`**：修复 4 个真机发现——Session 0 未验证移入回收站 `recoveryUnverified`（CLI exit 2、MCP/HTTP 未验证）、回收站快照按当前用户 SID 过滤、PowerShell 统一 UTF-8 输出、`oddities` 30s 时间预算（`timedOut/truncated`）。
- **主机（SSH Session 0）复测**：合成 Temp 排除 keep 的 `clean junk-temp --yes` → **exit 2**、输出“无法确认已移入回收站（可能已永久删除）”、审计 `recoveryUnverified=True keys=0`、keep 保留（PASS）；`oddities C:\Users --max-ms 3000 --json` → exit 0、`timedOut=true`、`truncated=true`、耗时 4.1s / `filesChecked=392`（PASS）。
- **最终候选**：引擎 SHA-256 `2214b07170e193224e5794de3d20994b382a27ba2ba1a86e0b069f25e0b473a9`（fingerprint `0.12.0+4ac2620`，dirty=false）；安装器 SHA-256 `c9f657d3490fae4fcf4ff4f4182e5443fc3feab49a43609caa451624c015d401`（内嵌引擎哈希一致）；`scripts/fingerprint.js check` PASS。
- **Windows Sandbox（一次性任务 `dsk-sbx-final-20261230`）**：identity hash/build-info/version、A1 scan/clean/真实回收往返（keys=2、restore 2/2）、B2 重复改写拒绝、oddities `--max-ms 0` 返回 `timedOut/truncated`、MCP E2E 与 hardlink E2E（新 exe）、安装器 0.11.0→0.12.0 覆盖升级 + GUI 启动存活（engine.exe、msedgewebview2.exe）+ 卸载干净（reg=0）、全新安装/卸载全部 PASS。
- **100k 合成树 3 复跑**：full `56,438 / 58,534 / 58,655 ms`（旧候选 `107,632–108,299 ms`，约 1.9× 加速），peakRSS `32.9–33.4 MB`；quick `18,828 / 18,535 / 17,325 ms`（旧 `29,772–31,695 ms`），peakRSS `33.0–33.3 MB`；首个 quick 计划 `4,211 ms / 57 MB`（旧 `13,676 ms / 56 MB`）。100 万级仍未跑。
- **未验证**：长写关窗 >60s（`UNVERIFIED`）；GUI 高 DPI / 200% / 读屏需真人桌面会话。
- **清理**：本轮临时任务 `dsk-sbx-final-20261230`、共享目录 `C:\dsk-sbx-final-20261230`、主机验证目录 `C:\dsk-host-verify-20261230b` 已删除，主机 `dsk-*` 任务/目录为 0；保留 `C:\Users\SQCYQS\.disk-clean` 与 3 个被占用失败项。沙箱运行后 C 盘可用 `14.32 GB（7.2%）`，较沙箱前 `15.86 GB` 低约 1.5 GB（疑为 Windows Sandbox/系统缓存，未进一步排查）。
- 完整日志：本机 `logs/laptop-20261230/result-final-sandbox.txt`、`host-verify-new.out`（已被 `.gitignore` 忽略）。

### Windows Sandbox 实测环境（2026-12-26）

- 笔记本 `wb_duzejun-1`（192.168.3.240，Windows 11 专业版，管理员 SQCYQS）；在一次性
  Windows Sandbox（WDAGUtilityAccount，admin=True，启用 `Containers-DisposableClientVM`）中
  使用 **v0.11.0 Release 产物**（引擎 SHA-256 `2d72eded…` / 安装器 `39459ed6…`）执行本节写操作项，
  不触碰笔记本主机数据。
- MCP 端到端（得用 `scripts/mcp-e2e.js --exe` 与 `hardlink-e2e`，隔离测试树）：`mcp-e2e` PASS
  （17 工具；token 缺失/篡改/复用拒绝；`disk_clean` 清除 temp 后 `disk_recycle` 匹配 2 项并恢复 2 项）；
  `hardlink-e2e` PASS（`disk_dedup cmd=hardlink confirm:true` 返回 `results` 非空，nlink 1→2→1）。
- 与自动套件结论一致；未覆盖：#9 读屏/真人桌面；真实外接设备的 SMART/配额（仅本机 2026-12-23 已做）。

### 2026-12-31/2027-01-01 R3 验证补证（v0.29.0：长写等待行为 + 100 万级基准）

- **长写等待行为（serve 层）**：`lib/serve.js` 抽出 `mutatingWaitStep` 与 `waitForMutatingDrain`（shutdown 使用）；`test/remediation-d.js` 行为断言覆盖：`count=0` 才结束等待、`-1`（查询失败/未知）不得当作已归零、超过 60s 只告警一次、超时永不 `done`（不杀 mutating 子进程）。**仍待真人**：真实交互式关窗超过 60 秒的 C# 壳场景（`MainForm.cs`/`Program.cs`）只能静态断言 + 手工验证，自动化不覆盖。
- **100 万级合成基准（本机，隔离临时 HOME，自清理）**：`node scripts/bench-scan.js --dataset --files 1000000 --dirs 10000 --dup-groups 20 --json` → 数据集生成 486,073 ms；walk 311,239 ms（1,000,000 文件 / 10,001 目录 / 487,895,960 字节，exit 0，峰值 RSS 169.9 MB）；dedup 123,979 ms（950,000 文件，225,920 组——合成内容周期性重复所致）；oddities 30,000 ms 触达默认 30s 预算（149,368 文件，`truncated=true`）；MFT skipped。详见 `docs/BENCHMARKS.md` §2.5。
- **仍待真人**：GUI 高 DPI / 200% 缩放 / 读屏（#9）与真实交互式关窗长写场景（未变）。

### 2027-01-02 候选重建（`7f55e94`，v0.24–v0.31 整改后）

- **推送**：`40ec815..f21d8c3` → `origin/master`（18 提交：复盘快照 + v0.24–v0.31 八组 fix+记录）；随后 `7f55e94`（修复 `remediation-f` SID 重试测试的宿主依赖）推送，CI build/codeql/zizmor 全绿。
- **重建**：`scripts/build-installer.ps1`（make-icon → dotnet publish → build-sea → stage → ISCC → checksums），EXIT=0，工作树 `dirty=false`。
  （`f21d8c3` 上首次重建后因 CI 修复提交 `7f55e94` 前进 HEAD，又在 `7f55e94` 重建为最终候选。）
- **引擎**：`dist/disk-clean-win-x64.exe`（86,892,544 字节）SHA-256 `9a685e7a57a2deb24b910df748214dac81072233441ff5b43b4aa8b5c4b0a55c`；`build-info` `0.12.0+7f55e94`（dirty=false，builtAt `2027-01-01T18:02:47Z`）；`--version` = `disk-clean v0.12.0 (build 7f55e94)`。
- **安装器**：`gui/dist/disk-clean-setup-0.12.0.exe`（26.0 MB）SHA-256 `471acaa5f7b7740b34481d2ea532fe21df267b4a05c005ea1c0ae516cfec0fbb`；`.engine.sha256` == 引擎哈希（内嵌一致）。
- **验证**：`node scripts/fingerprint.js check --require-clean-worktree` PASS（7/7 项，commit == HEAD）；`node scripts/mcp-e2e.js --exe dist/disk-clean-win-x64.exe` PASS（22 行响应 / 非协议行 0）；构建后 `git status` 干净。
- **未做**：新候选的主机/Sandbox 真机复验（静默安装、真实回收往返、升级/卸载等证据仍来自 `4ac2620`；产品代码差异为 v0.24–v0.31）；长写关窗 >60s、GUI 高 DPI/读屏仍待真人。

### 2027-01-02 续推后候选重建（`454008b`，v0.32–v0.34 后，最终候选）

- **重建**：推送 `b72b8e0..454008b` 后在 `454008b` 重建（`scripts/build-installer.ps1`，EXIT=0，工作树 `dirty=false`；v0.32 M5 展示语义 + v0.33 statefile 瞬时 EPERM 加固 + v0.34 R11 注释）。`294e52e` 曾先重建一版（`5b0d44ff…`/`6cc7be24…`），记录提交后 HEAD 前进，遂在 `454008b` 重建为最终候选。
- **引擎**：`dist/disk-clean-win-x64.exe`（86,894,592 字节）SHA-256 `bfeed64c764b93b1e4bb8fc507b5c12bc3928e2f45916ca7273d6d127cc0f38c`；`build-info` `0.12.0+454008b`（dirty=false，builtAt `2027-01-02T04:10:07Z`）；`--version` = `disk-clean v0.12.0 (build 454008b)`。
- **安装器**：`gui/dist/disk-clean-setup-0.12.0.exe`（26.0 MB）SHA-256 `6c1ebc65e98cc52e4f9b30b2302008a488b8b51d3a94ccbbc423cc2ecddb8502`；`.engine.sha256` == 引擎哈希（内嵌一致）。
- **验证**：`node scripts/fingerprint.js check --require-clean-worktree` PASS（7/7）；`node scripts/mcp-e2e.js --exe dist/disk-clean-win-x64.exe` PASS（22 行响应 / 非协议行 0）；构建后 `git status` 干净。
- **未做**：新候选的主机/Sandbox 真机复验；长写关窗 >60s、GUI 高 DPI/读屏仍待真人。

### 2027-01-02 最终候选 `0349d54` 发布前 Sandbox 复验（v0.12.0）

- **候选**：引擎 `dist/disk-clean-win-x64.exe` SHA-256 `6dcc32b69db750872a21a146d5e9d8d20fe557ac44841ca175408dfbbae2158e`（`build-info` `0.12.0+0349d54`，dirty=false）；安装器 `2b61f8b410e360285414140bd208b378c4c088784a3bf3c847b4246c903aafc7`；tag `v0.12.0` → `0349d54`；码头审批 `AR-20270102-0001-f851` / job `J-20270102-000212-3383`。
- **环境**：笔记本 `wb_duzejun-1` 一次性 Windows Sandbox（WDAGUtilityAccount，admin=True；共享目录 `C:\dsk-sbx-20270102`，一次性任务 `dsk-sbx-20270102`）。
- **结果（18 项 PASS）**：identity hash / build-info / version（`0.12.0+0349d54`）、A1 扫描候选 + 清理保留排除目录 + 真实回收往返、B2 重复文件改写拒绝、B3 空目录漂移拒绝、C 回收站清空 1→0 + 空回收站 noop、hardlink 合并/回滚、organize 快捷方式改写/回滚、schedule 往返、MFT 退出、quota、MCP E2E、hardlink E2E、安装器 0.11.0→0.12.0 升级 + GUI 存活（engine.exe/msedgewebview2.exe）+ 卸载干净（reg=0）。
- **环境限制/未验证**：`health` 在 Sandbox 无物理盘 WMI（exit 1，已记录）；`D.long-write-window-close` UNVERIFIED（需真人交互）；100k/1M 基准本轮未在沙箱重跑（1M 已在本机记录）。
- **残留（按用户规则未删除，待用户决定）**：笔记本 `C:\dsk-sbx-20270102`（共享目录，含候选/安装器/node 等）、计划任务 `dsk-sbx-20270102`；本机 `logs/sandbox-20270102/`（gitignored）。旧候选 `0c3b383` 亦曾复验一次（18 项 PASS，同一环境限制），最终候选 `0349d54` 复验日志为 `logs/sandbox-20270102/result2.remote.txt`。
- 完整日志：本机 `logs/sandbox-20270102/result2.remote.txt`（已被 `.gitignore` 忽略）。

### 2027-01-02 B 阶段真机只读验证 + R12 结论（笔记本主机，SSH 只读）

- **环境**：笔记本 `wb_duzejun-1`（192.168.3.240，SSH 端口 22，用户 SQCYQS，Session 0；22 可达，2222 端口 banner 超时）。候选 exe：`C:\dsk-sbx-20270102\disk-clean-win-x64.exe`（SHA-256 `6dcc32b6…`，build-info `0.12.0+0349d54` dirty=false，与 v0.12.0 已发布候选一致）。**全部命令只读**（不清理/不移动/不删除）；脚本经 `powershell -EncodedCommand` 传入，不在主机落脚本文件；产品自身报告写入 `~/.disk-clean/readonly-20270102.json`（及 .md，见残留清单）。
- **drives**：C: 186 GB / 200 GB，可用 13.9 GB（93%）；D/F/G 正常（88.2% / 70.9% / 68.7%）。
- **R12 对照（有解释）**：
  - 当前 C 盘可用 13.9 GB（12-30 沙箱后为 14.32 GB、沙箱前 15.86 GB；3 天正常系统活动再降约 0.4 GB）。
  - `C:\ProgramData\Microsoft\Windows\Containers` 合计 **17.2 GB**（94,988 文件）：`Layers` 14,596.8 MB（94,971 文件，2026-12-26 11:47 创建——首次 Windows Sandbox 实测）、`ContainerStorages` 2,265.0 MB（4 个 GUID 容器目录：12-26 ×2、12-28、2027-01-02 14:38）、`Snapshots` 375.6 MB（12-26 12:11）、`BaseImages` 0。
  - 其他重点目录：`C:\Windows\Installer` 3,015.0 MB；`C:\Windows\WinSxS` 12,320.7 MB；`C:\Users\SQCYQS\AppData\Local\Packages` 410.1 MB；`C:\Users\SQCYQS\AppData\Local\Temp` 17.4 MB；`C:\Windows\Temp` 0.4 MB；`C:\Windows\SoftwareDistribution\Download` 0；`C:\dsk-sbx-20270102`（既有残留共享目录）274.3 MB；`C:\$Recycle.Bin` 516 B；pagefile/hiberfil/swapfile 不存在。
  - **结论**：沙箱运行会在 `C:\ProgramData\Microsoft\Windows\Containers` 下创建/增长容器层存储（Layers/ContainerStorages/Snapshots），12-30 沙箱前后 1.5 GB 的可用空间下降与这些容器存储/系统缓存一致，**不是产品清理造成**（产品在 Sandbox 内运行，不写主机这些目录）；验收口径「有解释或确认为系统缓存」满足。
- **mftscan C:**：25.9s，缓存全量（journal-wrapped），`C: 总大小 153 GB / 文件 966,338 / 目录 315,988 / 记录 1,285,785`（exit 0）；top 目录：`C:\Users` 70.3 GB（wb_duzejun 53.2 GB、SQCYQS 16.5 GB）、`C:\Windows` 21.9 GB、`C:\Program Files` 19.2 GB、`C:\ProgramData` 12.7 GB（Microsoft 8.1 GB）。对照 12-30（972,760 文件 / 267,508 目录 / 1,243,856 记录 / 153 GB）：总大小一致；文件/目录数差异来自系统/应用变更与 MFT 缓存状态（journal-wrapped 全量）。
- **oddities 性能**：`oddities C:\Users --max-ms 3000 --json` → exit 0、`timedOut=true`、`truncated=true`、`elapsedMs=3000`、`filesChecked=5,712`（12-30 同命令为 4.1s / 392 文件——性能显著改善，时间预算生效）。
- **全盘只读 scan（suggestions）**：`scan C: --no-mft --report ~/.disk-clean/readonly-20270102.json` → exit 0，964.5s，`179 GB / 981,230 文件 / 234,079 目录 / 43,478 空目录`；报告 264,233 字节（generatedAt 2027-01-02T10:54:44Z）。
  - `duplicates`：estBytes 259,643,082（247.6 MB），groups=50（报告最多 50 组；样本：Quicker IntelliTools5.09.exe 1.8 MB、壁纸 jpg 1.5 MB/1.1 MB 等）。
  - `stale-large`：estBytes 538,157,056（513 MB），items=1：`C:\Users\SQCYQS\xwechat_files\...\mysql-installer-community-5.7.34.0.msi`（2021-11-15）。
  - `old-files`：estBytes 5,032,313,957（4.7 GB），items=28（Top：wb_duzejun `pull_system_process_finance.sql` 1.0 GB 2025-07-17、WXWork message_index 等）。
  - `junk-temp`：1,211,056,724（1.1 GB，7 个 label 汇总）；`empty-dirs` 100 项；`organize-folders` 12 项 20.0 GB；`created-old` 50 项 8.8 GB；`manual-cleanup` 1 项 58.8 MB；`recycle-bin` 1 项 516 B；`unused-programs` 50 项。
  - 说明：`scan` 属产品正常行为（写报告/归档/缓存到 `~/.disk-clean`）；本轮未执行任何 clean/dedup/organize。
- **残留（按用户规则未删除，待用户决定）**：笔记本 `C:\Users\SQCYQS\.disk-clean\readonly-20270102.json`、`readonly-20270102.md`（及 `reports/` 新增归档、`cache/` 可能新增 MFT/程序证据缓存）；既有 `C:\dsk-sbx-20270102`（274 MB）与任务 `dsk-sbx-20270102` 仍保留。本机 `logs/laptop-20270102/`（gitignored，脚本与输出）。
- 完整日志：本机 `logs/laptop-20270102/`（`r12.out`、`containers.out`、`containers-detail.out`、`oddities-mftscan.out`、`scan.out`、`report-summary.out`）。

## 三、执行约定

- 写操作一律先在测试目录 / 测试用户 / VM，**不要**对真实文档目录执行。
- 每项的证据（命令 + 完整输出）保存到 `logs/`（已被 `.gitignore` 忽略）或粘贴进发布指南。
- 本机实测项可随时重跑；`report` 与 `scan` 会更新 `~/.disk-clean/` 下的报告与归档，这是产品行为。
- 发现与自动套件不一致时，先记录原始输出，再排查；不要用“合成环境是绿的”推断真实环境一定正确。
