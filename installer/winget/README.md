# WinGet 清单：disk-clean

三份 manifest 遵循 WinGet 的 multi-file manifest 规范：

| 文件 | 作用 |
|---|---|
| `ShuiQiongChuYunQiShi.disk-clean.yaml` | 版本与包标识（`PackageVersion`） |
| `ShuiQiongChuYunQiShi.disk-clean.installer.yaml` | 安装包 URL / SHA256 / 安装方式 |
| `ShuiQiongChuYunQiShi.disk-clean.locale.en-US.yaml` | 英文展示信息 |

## 提交前必须核对（当前清单为 v0.8.1；v0.9.0 已提交但截至 2026-12-16 尚未发布）

1. **InstallerUrl 必须是已发布的 Release 资产地址**。当前三份 manifest 指向 v0.8.1。
   发布后要验证它真的能下载（`curl -I`）——WinGet 的自动校验会拉这个 URL，404 会让 PR 直接失败。
2. **InstallerSha256 必须与 Release 上那份文件一致**。当前值在
   `ShuiQiongChuYunQiShi.disk-clean.installer.yaml` 里，取自 v0.8.1 Release 的 `SHA256SUMS.txt`。
   - 不在本文件复制哈希：清单才是唯一事实源，文档里的副本每次都会漂移（本文件曾长期写着 v0.7.2 的值）。
   - 提交 PR 前若 Release 有变动，以 Release 的 `SHA256SUMS.txt` 为准重核。
   - **v0.9.0 发布后**：同步更新三份 manifest 的 `PackageVersion`、`InstallerUrl` 与 `InstallerSha256`，
     再跑 `winget validate`。发布脚本不会自动改这里。
3. **PackageIdentifier 的 publisher 段**（`ShuiQiongChuYunQiShi`）需要与 GitHub 账号一致，
   否则 `winget validate` 不会报错，但提交后会被审阅者要求改。

## 本地校验

```powershell
winget validate installer/winget
winget install --manifest installer/winget
```

## 为什么这条值得做

对比报告 `docs/COMPETITIVE-ANALYSIS-2026-11-12.md` 第四节记录：czkawka / bleachbit /
dua-cli 三家都在 WinGet/Scoop/brew/包管理器有条目，本项目此前只有 GitHub Releases +
自建 Inno Setup。WinGet 是 Windows 用户发现工具的主要入口之一，而提交成本只有一个 PR。

**本目录不自动提交 PR**——对外发布动作需要人工确认。
