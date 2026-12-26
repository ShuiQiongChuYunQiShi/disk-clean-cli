# WinGet 清单：disk-clean

三份 manifest 遵循 WinGet 的 multi-file manifest 规范：

| 文件 | 作用 |
|---|---|
| `ShuiQiongChuYunQiShi.disk-clean.yaml` | 版本与包标识（`PackageVersion`） |
| `ShuiQiongChuYunQiShi.disk-clean.installer.yaml` | 安装包 URL / SHA256 / 安装方式 |
| `ShuiQiongChuYunQiShi.disk-clean.locale.en-US.yaml` | 英文展示信息 |

> 分发恢复前的完整人工 checklist（预览哈希、更新 RELEASE-STATUS、校验、提交、合并后回填）见
> [docs/DISTRIBUTION.md](../../docs/DISTRIBUTION.md)；PR 正文模板见 [PR-CHECKLIST.md](PR-CHECKLIST.md)。
> 当前清单仍是已知的暂停状态（v0.9.0 pending-pr），升级前必须由维护者明确决定，不自动提交 PR。

## 提交前必须核对（当前清单已同步到 v0.9.0，2026-12-21；PR 尚未提交）

1. **InstallerUrl 必须是已发布的 Release 资产地址**。当前三份 manifest 指向 v0.9.0
   （2026-12-21 发布，资产已存在）；验证它真的能下载（`curl -I`）——WinGet 的自动校验会拉这个 URL。
2. **InstallerSha256 必须与 Release 上那份文件一致**。当前值与 v0.9.0 Release 的
   `disk-clean-setup-0.9.0.exe` 一致，由 `scripts/sync-winget.js` 写入。
   - 不在本文件复制哈希：清单才是唯一事实源，文档里的副本每次都会漂移（本文件曾长期写着 v0.7.2 的值）。
   - 提交 PR 前若 Release 有变动，以 Release 的 `SHA256SUMS.txt` 为准重核。
   - **下次发布顺序**（Release 不存在时 SHA/URL 没有真值，占位符 `<ver>` 表示下一个版本）：
     1. 人工完成审批与 `scripts/publish-release.ps1 <ver>`（npm 是否发布是独立决策，不默认带 `-PublishNpm`），确认 Release 资产可下载；
     2. 取 Release 的 `SHA256SUMS.txt`，或本地 `gui/dist/disk-clean-setup-<ver>.exe.sha256`；
     3. 同步三份清单（自动更新版本/日期/URL/SHA）：
        ```powershell
        node scripts/sync-winget.js --version <ver> --sha256 <64位hex> --date <YYYY-MM-DD>
        # 或直接读本地 .sha256 文件：
        node scripts/sync-winget.js --version <ver> --sha-file gui/dist/disk-clean-setup-<ver>.exe.sha256 --date <YYYY-MM-DD>
        ```
     4. 校验：`node scripts/sync-winget.js --check`（发布前清单可加 `--allow-pending` 只查内部一致）；
        正式写入前可加 `--dry-run` 只预览（完整校验、不写盘）；
     5. 临时目录 `winget validate`（目录只放 YAML）；提交 PR 前确认 Release 资产 URL 可下载。
   - 发布前不要预填新版本的占位 SHA；`test/winget-manifest.js` 会检查清单内部自洽，并要求“待发布”时期清单版本与 release-guide 状态一致。
3. **PackageIdentifier 的 publisher 段**（`ShuiQiongChuYunQiShi`）需要与 GitHub 账号一致，
   否则 `winget validate` 不会报错，但提交后会被审阅者要求改。

## 本地校验

```powershell
node scripts/sync-winget.js --check                   # 已发布：内部一致 + 版本匹配
node scripts/sync-winget.js --check --allow-pending   # 发布前：仅内部一致
# winget validate 要求目录里只有 manifest 文件（README.md 会导致校验失败）
$tmp = Join-Path $env:TEMP "winget-validate-disk-clean"
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory $tmp | Out-Null
Copy-Item installer\winget\*.yaml $tmp
winget validate $tmp
Remove-Item $tmp -Recurse -Force
winget install --manifest installer/winget
```

## 提交到 microsoft/winget-pkgs（人工）

1. fork `microsoft/winget-pkgs`（账号 `ShuiQiongChuYunQiShi`）；
2. 把三份 manifest 放到 `manifests/s/ShuiQiongChuYunQiShi/disk-clean/0.9.0/`；
3. 提交 PR（标题如 `Add ShuiQiongChuYunQiShi.disk-clean 0.9.0`），按审核意见修改；
4. 合并后把 PR 链接写进 `docs/RELEASE_NOTES-v0.9.0.md` 或发布记录。

## 为什么这条值得做

对比报告 `docs/COMPETITIVE-ANALYSIS-2026-11-12.md` 第四节记录：czkawka / bleachbit /
dua-cli 三家都在 WinGet/Scoop/brew/包管理器有条目，本项目此前只有 GitHub Releases +
自建 Inno Setup。WinGet 是 Windows 用户发现工具的主要入口之一，而提交成本只有一个 PR。

**本目录不自动提交 PR**——对外发布动作需要人工确认。
