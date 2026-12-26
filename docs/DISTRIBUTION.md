# 分发渠道与恢复清单

> 文档状态：现行 ｜ 最后校验 2026-12-26

本文是分发渠道（GitHub Release / npm / WinGet）与代码签名的恢复准备清单（L1）。它**不是自动执行脚本**：
所有外发动作（npm 发布、WinGet PR、购买证书）都必须由维护者明确决定并人工执行，遵守 `AGENTS.md` 的权限边界。

## 当前状态（快照，权威源见 `docs/RELEASE-STATUS.json`）

| 渠道 | 本文校验日状态 | 说明 |
|---|---|---|
| GitHub Release | v0.11.0 已发布（2026-12-26） | 唯一活跃发布渠道；资产与哈希见状态文件与对应 release guide |
| npm | 0.7.1（lagging） | 暂停发布；包名 `disk-clean`，当前仓库版本 0.11.0 |
| WinGet | 0.9.0（pending-pr） | 清单在 `installer/winget/`，尚未向 `microsoft/winget-pkgs` 提交 PR |
| 代码签名 | 未采购 | 见 [CODE-SIGNING.md](CODE-SIGNING.md) |

状态变更以 `docs/RELEASE-STATUS.json` 为唯一机读源：修改后运行 `node scripts/dev.js doctor` 与 `node test/all.js`。

## 恢复前统一准备（任何渠道）

1. **先由维护者明确决定恢复哪个渠道**；未决定前保持上表的暂停状态，不预填哈希、不提交 PR、不发布 npm。
2. 确认工作树干净、当前版本与 `docs/RELEASE-STATUS.json` 一致，且 GitHub Release 资产可下载并哈希一致：
   ```powershell
   git status --short
   node scripts/dev.js doctor
   npm run check
   node test/all.js
   npm run coverage:check
   node scripts/dev.js verify
   ```
3. 任何一步失败即停下报告原因并按"类"修复；**不得绕过发布门禁、审批脚本或安全规则**。
4. 发布/外发动作使用本仓库既有的审批与发布流（`docs/RELEASE-PLAYBOOK.md`），审批与发布命令只能由人执行。

## GitHub Release（现状渠道）

- 不覆盖已发布 tag/资产；修复必须发新版本号（见 `docs/RELEASE-PLAYBOOK.md`）。
- 发布后核对：`gh release view v<ver>` 非 draft、资产齐全、下载后 `build-info` 的 commit 与 tag 一致。
- 回滚：按 release guide 的失败处理步骤执行，删除 Release/tag 属于外发不可逆动作，必须人工确认。

## npm 恢复清单（人工）

1. 确认包名 `disk-clean` 的主维护者权限与登录状态：`npm whoami`、`npm owner ls disk-clean`。
2. 确认 `package.json` 版本等于本次要发布的版本（仓库当前为发布版本号；`prepublishOnly` 会再跑全量测试）。
3. 先做零写入预演：`npm publish --dry-run`，确认包内容与警告（PLAYBOOK 要求零 warn）。
4. 人工执行发布：`powershell -ExecutionPolicy Bypass -File scripts/publish-release.ps1 <ver> -PublishNpm`（或在 2FA/OTP 提示时按脚本要求人工运行 `npm publish`）。
5. 发布后核验：`npm view disk-clean@<ver> version`；确认 `dist-tags.latest` 正确。
6. 同一提交回填 `docs/RELEASE-STATUS.json` 的 npm 渠道（`version`、`status: "published"` 或如实状态）并跑 doctor/全量测试。
7. 失败/回退：npm 撤回有配额与时间限制且不可逆；默认策略是发布修复版本而不是 `npm unpublish`。任何撤回操作须人工确认并记录。

## WinGet 恢复清单（人工）

当前清单停留在 0.9.0（已发布的旧版本）。恢复到最新 GitHub Release（当前 0.11.0）的步骤：

1. 从 `docs/RELEASE-STATUS.json` 的 GitHub 资产哈希或 Release 的 `SHA256SUMS.txt` 取得 `disk-clean-setup-<ver>.exe` 的 SHA-256；不要手抄旧哈希。
2. **只读预览**（完整改写校验但不写盘）：
   ```powershell
   node scripts/sync-winget.js --version <ver> --sha256 <64位hex> --date <YYYY-MM-DD> --dry-run
   ```
   确认输出的 URL 指向 `https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases/download/v<ver>/disk-clean-setup-<ver>.exe`。
3. 人工确认后去掉 `--dry-run` 执行同步，然后严格校验：`node scripts/sync-winget.js --check`。
4. 同一提交更新 `docs/RELEASE-STATUS.json` 的 winget 渠道（`version: "<ver>"`、`status: "pending-pr"`）——`test/winget-manifest.js` 要求清单版本与状态文件一致；跑全量测试。
5. 在只放 YAML 的临时目录运行 `winget validate <dir>`（`README.md`/`PR-CHECKLIST.md` 不能放进该目录）；核对 Release 资产 URL 可下载（`curl -I -L` 返回 200）。
6. 人工按 [installer/winget/PR-CHECKLIST.md](../installer/winget/PR-CHECKLIST.md) 向 `microsoft/winget-pkgs` 提交 PR（fork 账号 `ShuiQiongChuYunQiShi`）；本仓库不自动提交 PR。
7. 合并后更新 `docs/RELEASE-STATUS.json` 的 winget 渠道为 `status: "published"`，并在 CHANGELOG/维护记录里留下 PR 链接。
8. 回退：未合并的 PR 直接关闭；已合并则由上游流程处理。本地清单与状态文件用 `git revert` 回退（本地操作，不自行外发）。

## 代码签名

- 方案、成本量级、接入与验证流程见 [CODE-SIGNING.md](CODE-SIGNING.md)。
- 未采购证书前保持现状（SHA-256 + `build-info` + GitHub attestation 的既有范围限制）；不要在没有证书时伪造签名或放宽发布校验。

## 停止条件

出现以下任一情况立即停止并报告：审批/凭据失败（如 401/OTP 无法完成）、哈希或资产不匹配、测试或 `winget validate` 失败、需要覆盖已发布资产、上游要求与 `SECURITY.md` 冲突。
