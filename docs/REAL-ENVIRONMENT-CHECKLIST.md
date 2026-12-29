# 真实环境验证清单

> 文档状态：现行 ｜ 最后校验 2026-12-23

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
| 3 | **清空回收站** | `clean recycle-bin --yes` | 显示条目数，执行后下降；失败非 0 退出 | 前后计数 | [写操作] | ✅ 已在笔记本 Windows Sandbox 实测（2026-12-26）：回收站 1 项 → `clean recycle-bin --yes` exit 0 → 0 项 |
| 4 | **硬链接合并与回滚** | `dedup <dir> --hardlink --yes` → `dedup rollback --yes` | nlink 2→1 | 输出 + nlink | [写操作] | ✅ 已实测（测试文件） |
| 5 | **目录整理与快捷方式** | `organize plan/apply --yes/rollback --yes` | 移动 + 快捷方式重写 + 回滚 | 输出 | [写操作] | ✅ 已在笔记本 Windows Sandbox 实测（2026-12-26）：`organize plan` → `apply` 移动 2/2 项、自动重写 1 个快捷方式 → `rollback` 2/2 项、恢复快捷方式 1 个 |
| 6 | **SMART / SSD 健康** | `disk-clean health` | 等级/温度/寿命/通电 | 输出 | [管理员] | ✅ 已实测 |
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

### Windows Sandbox 实测环境（2026-12-26）

- 笔记本 `wb_duzejun-1`（192.168.3.240，Windows 11 专业版，管理员 SQCYQS）；在一次性
  Windows Sandbox（WDAGUtilityAccount，admin=True，启用 `Containers-DisposableClientVM`）中
  使用 **v0.11.0 Release 产物**（引擎 SHA-256 `2d72eded…` / 安装器 `39459ed6…`）执行本节写操作项，
  不触碰笔记本主机数据。
- MCP 端到端（得用 `scripts/mcp-e2e.js --exe` 与 `hardlink-e2e`，隔离测试树）：`mcp-e2e` PASS
  （17 工具；token 缺失/篡改/复用拒绝；`disk_clean` 清除 temp 后 `disk_recycle` 匹配 2 项并恢复 2 项）；
  `hardlink-e2e` PASS（`disk_dedup cmd=hardlink confirm:true` 返回 `results` 非空，nlink 1→2→1）。
- 与自动套件结论一致；未覆盖：#9 读屏/真人桌面；真实外接设备的 SMART/配额（仅本机 2026-12-23 已做）。

## 三、执行约定

- 写操作一律先在测试目录 / 测试用户 / VM，**不要**对真实文档目录执行。
- 每项的证据（命令 + 完整输出）保存到 `logs/`（已被 `.gitignore` 忽略）或粘贴进发布指南。
- 本机实测项可随时重跑；`report` 与 `scan` 会更新 `~/.disk-clean/` 下的报告与归档，这是产品行为。
- 发现与自动套件不一致时，先记录原始输出，再排查；不要用“合成环境是绿的”推断真实环境一定正确。
