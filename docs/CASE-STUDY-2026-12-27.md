# 真实案例：2026-12-27 C 盘清理复盘（97.1% → 82.1%，释放约 75 GB）

> 文档状态：历史归档 ｜ 最后校验 2026-12-27

> 范围：本机 Windows（管理员账户）C 盘的一次真实清理。数字来自当次命令输出；
> 推断会明确标注。本文同时把这次清理暴露的 4 个产品缺口映射到后续版本
> （v0.12.0 起，见 [ROADMAP-REVIEW-2026-12-26.md](ROADMAP-REVIEW-2026-12-26.md) 之后的计划）。

## 一、执行摘要

- 清理前：C 盘 485 GB / 499 GB 已用（97.1%），可用 14.4 GB。
- 清理后：C 盘 410 GB / 499 GB 已用（82.1%），可用 89.3 GB。
- 净释放约 **75 GB**；清理项以「可重建缓存」与「移入回收站」为主，没有清空回收站。
- 关键结论（事实）：真正的大头不在工具自带的垃圾规则里——Temp 遗留约 42 GB、
  规则外应用缓存约 30 GB 是主力；当次工具预览的 junk-temp 只报了 92 项约 3.4 GB。

## 二、已清理清单（事实）

| 项目 | 释放 | 方式 |
|---|---|---|
| uv 缓存（`AppData\Local\uv\cache`） | 9.4 GB（109,577 个文件） | `uv cache clean` |
| LGHUB 下载缓存（`ProgramData\LGHUB\cache`） | 6.37 GB | 清空目录内容 |
| NVIDIA 更新包（`ProgramData\NVIDIA Corporation\NVIDIA app\UpdateFramework\ota-artifacts`） | 4.78 GB + 重启后重下 0.86 GB（再清） | 清空目录内容 |
| Chrome 本地模型（`OptGuideOnDeviceModel`） | 3.98 GB | 清空目录内容 |
| D3DSCache | 3.06 GB | 清空目录内容 |
| NVIDIA DXCache | 2.57 GB | 清空目录内容 |
| C 盘旧 npm-cache（`AppData\Local\npm-cache`；`npm config get cache` 实际指向 `D:\cache\npm`） | 2.26 GB | 清空目录内容 |
| Temp 24 小时前的遗留（`AppData\Local\Temp`） | ~42 GB | 按 mtime+创建时间删除顶层旧项：首轮成功 257,875 个目录 + 14,260 个文件，二轮再清 616 项；6 个旧目录因占用/拒绝访问保留 |

补充事实：

- Temp 清理前有 301,908 个顶层目录；MFT 缓存解析口径 40.63 GB / 2,950,779 个文件 /
  2,287,603 个子目录；PowerShell 全量递归口径 64.37 GB（两个口径未完全对齐，MFT 结果带
  runlist 截断告警）。真正被删除的是「修改/创建时间都在 24 小时前」的顶层项。
- 按前缀聚合的前几名：`sop*` 8.75 GB（140,419 个目录）、`wharf*` 5.77 GB（108,231 个目录）、
  `guanlan*` 5.02 GB，另有 `asr_venv` 1.98 GB、`WinGet` 1.47 GB、若干 0.3–0.5 GB 的 `tmp*` 目录。
- `C:\Windows\LiveKernelReports` 已为空；DISM 分析显示 WinSxS 有 9.34 GB「备份和已禁用的功能」
  可回收、推荐组件清理，但当前 shell 未提权（错误 5 拒绝访问），本次未做。
- 未动（用户明确保留/未授权）：Docker WSL `docker_data.vhdx` 30.03 GB（docker-desktop 已停止）、
  `.cache` 9.72 GB、`ms-playwright` 2.69 GB、`AppData\Roaming\Tencent` 17 GB、
  桌面「办公」14.1 GB、`opencode.db` 2.86 GB。

## 三、暴露的 4 个产品缺口

1. **全盘 scan 跑不动真实大 C 盘（事实）**：`scan C:` 30+ 分钟未完成（520 万文件 / 275 万目录，
   期间还有并发 IO 竞争），最终中止；`mftscan C:` 60 秒完成但只报 351 GB（实际已用 485 GB），
   告警指向 `$MFT` 的 DATA 属性跨 ATTRIBUTE_LIST 扩展记录 / 基础 runlist 截断，以及增量路径
   743 万条 `header-record-number-mismatch`。
2. **junk-temp 覆盖不了真实大头（事实）**：预览 92 项 3.4 GB，实际 Temp 40–64 GB。候选是
   每 label 采样 60 条目录（全量上限 300）、混合文件级/目录级、没有时间字段、依赖旧报告。
3. **应用缓存规则空白（事实）**：本次约 30 GB 全部在规则外（uv / LGHUB / NVIDIA 更新包 /
   Chrome 本地模型 / D3DSCache / DXCache / C 盘 npm-cache）。现有 JUNK_RULES 只认 6 类
   tempLabels + 回收站/Windows.old。
4. **时间/使用维度太薄（事实）**：只有 `stale-large`（730 天 / 500 MB）与 `created-old`（730 天）；
   `timeBuckets` 只按年且只进 GUI；无 duration 解析；清理不能按年龄筛；没有任何「程序上次使用」分析。

## 四、后续版本映射

| 版本 | 针对缺口 | 内容 |
|---|---|---|
| **v0.12.0** | 缺口 2、4 | `lib/age.js`（duration + mtime/birthtime 判定，atime 不参与）；`old-files` 建议 + 年龄分桶；`clean --older-than`（junk-temp 按子树年龄展开、stale-large/old-files 过滤）；junk-temp 候选改「垃圾根目录」；CLI/MCP/GUI 接入 |
| **v0.13.0** | 缺口 3 | 应用缓存规则包：AppData 下 5 类（Chrome 本地模型 / D3DSCache / NVIDIA DXCache / uv / npm 缓存）精确段匹配 + 反例测试；ProgramData 下的 LGHUB / NVIDIA 更新包因 guard 保护 `\programdata\` 不纳入可清理规则（留作人工清理） |
| **v0.14.0** | 缺口 4 | 程序使用证据（只读）：注册表卸载项 + Prefetch 最后运行时间，另加 UserAssist 回退（本机 Prefetch 目录为空时仍可用）→ `unused-programs` 建议（只列不删；无数据 ≠ 未使用） |
| **v0.15.0** | 缺口 1 | **真凶是 NTFS USA fixup 未应用**（$MFT record 0 的 runlist 长度字段压在 510–511，被 USN 覆盖成 8034，真实 4352 → 映射偏移 3682 簇）：新增 fixup 还原 + ATTRIBUTE_LIST 扩展 DATA extent 合并 + 记录号/短读校验告警 + 缓存格式升 v2；walk 去掉每目录 `realpath`（WinSxS 实测 −10%） |

## 五、方法与证据

- 只读：`disk-clean drives`、`disk-clean report --history`、`disk-clean mftscan C:`、
  PowerShell 目录大小统计、`Dism /Online /Cleanup-Image /AnalyzeComponentStore`、`vssadmin list shadowstorage`（0 字节）、
  `uv --version`、`npm config get cache`。
- 破坏性：用户确认后执行；Temp 用「只删 24 小时前的顶层项」脚本（`CreationTime`/`LastWriteTime`
  任一较新均保留），逐项失败跳过并计数。
- 验证：每步后用 `drives` / `Get-PSDrive` 复核可用空间；清理后重启复核空间保留（44.0 GiB 保持）。

## 六、可复用的设计结论

- 「按年龄清理」的关键不是阈值本身，而是：只认 mtime + birthtime 都早于 cutoff（atime 在 Windows
  上默认关闭/延迟更新，不作为删除依据）；目录要整棵子树都旧才整目录收，否则最多看直接子项；
  其余仍走白名单 + guard + 回收站 + 预览。
- 「无数据 ≠ 未使用」：Prefetch 可能被禁用/未记录，InstallDate 只证明装过；只能作为 review 依据，不能自动删。
- 外部依据（调研）：Storage Sense 回收站默认 30 天、Downloads 默认不碰（需显式开启）；
  cleanmgr 文档口径「未修改超过一周的临时文件可安全删除」；systemd-tmpfiles 任一时间戳较新即保留。
