# WinGet 清单：disk-clean

三份 manifest 遵循 WinGet 的 multi-file manifest 规范：

| 文件 | 作用 |
|---|---|
| `ShuiQiongChuYunQiShi.disk-clean.yaml` | 版本与包标识（`PackageVersion`） |
| `ShuiQiongChuYunQiShi.disk-clean.installer.yaml` | 安装包 URL / SHA256 / 安装方式 |
| `ShuiQiongChuYunQiShi.disk-clean.locale.en-US.yaml` | 英文展示信息 |

## 提交前必须核对（当前值取自本机 v0.7.2 产物，**不要直接照抄**）

1. **InstallerUrl 必须是已发布的 Release 资产地址**。下面是按仓库约定拼的地址，
   发布后要验证它真的能下载（`curl -I`）——WinGet 的自动校验会拉这个 URL，
   404 会让 PR 直接失败。
2. **InstallerSha256 必须与 Release 上那份文件一致**。当前值来自 v0.7.2 构建：
   - `disk-clean-setup-0.7.2.exe` = `353122c3980da3bb60da2d3e28f05e98fadacca8b6cbe07e7bdcf71d2c6d2c19`
   - **2026-12-11 已核对**：v0.7.2 Release 的 `SHA256SUMS.txt` 与
     `disk-clean-setup-0.7.2.exe.sha256` 资产都给出同一个哈希，清单值正确。
     （命令：`gh api repos/ShuiQiongChuYunQiShi/disk-clean-cli/releases/assets/<id> -H "Accept: application/octet-stream"`）
   - 提交 PR 前若 Release 有变动，仍以 Release 的 SHA256SUMS.txt 为准重核。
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
