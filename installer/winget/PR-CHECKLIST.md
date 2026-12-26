# WinGet PR 提交包（人工）

本文件不自动提交 PR；仅在维护者明确决定恢复 WinGet 分发后使用。流程背景见
[docs/DISTRIBUTION.md](../../docs/DISTRIBUTION.md)。

## 提交前核对

- [ ] 目标版本 `<ver>` 的 GitHub Release 已发布且资产 `disk-clean-setup-<ver>.exe` 可下载（`curl -I -L` 为 200）。
- [ ] 已用 Release 的 `SHA256SUMS.txt`（或 `docs/RELEASE-STATUS.json` 的 installer sha256）运行
      `node scripts/sync-winget.js --version <ver> --sha256 <hex> --date <YYYY-MM-DD> --dry-run` 预览并人工确认。
- [ ] 已执行同步（去掉 `--dry-run`）并跑过 `node scripts/sync-winget.js --check`（严格模式通过）。
- [ ] `docs/RELEASE-STATUS.json` 的 winget 版本与清单一致（`status: "pending-pr"`），`node test/all.js` 全绿。
- [ ] 只把三份 YAML 拷到临时目录运行过 `winget validate <tmp>`（临时目录里不要放 README.md 或本文件）。
- [ ] 未包含任何凭据、token、个人路径或未公开的安全细节。
- [ ] 没有在维护者主机的真实安装上做破坏性验证；如需 `winget install` 验证，只在一次性虚拟机/沙箱进行。

## PR 信息模板

**标题**（尚未提交过时应为 `Add`；已有旧版本条目时为 `Update`）：

```text
Add ShuiQiongChuYunQiShi.disk-clean <ver>
```

**正文**：

```markdown
## Summary
Add disk-clean <ver> (Windows disk cleanup & analysis CLI with a WebView2 GUI).

- PackageIdentifier: ShuiQiongChuYunQiShi.disk-clean
- PackageVersion: <ver>
- Installer type: Inno Setup (silent, per-user asInvoker)
- Release: https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases/tag/v<ver>
- Release notes: https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases/tag/v<ver>

## Validation
- `node scripts/sync-winget.js --check` → PASS
- `winget validate <tmp-manifest-dir>` → PASS
- `curl -I -L <InstallerUrl>` → HTTP 200
- InstallerSha256 verified against the published release asset.

## Notes
Manifests are generated from the published release asset (no guessed hashes).
The tool defaults to dry-run; destructive CLI paths require `--yes` and MCP requires
`confirm:true` plus a confirmToken. See docs/SAFETY.md.
```

## 提交路径

三份清单放入 `microsoft/winget-pkgs` 的：

```text
manifests/s/ShuiQiongChuYunQiShi/disk-clean/<ver>/
```

（如果上游已经存在同包旧版本目录，则按上游仓库当时的目录规则放置；以 PR 审核意见为准。）

## 提交后

1. 记录 PR 链接到维护记录/发布说明；把 `docs/RELEASE-STATUS.json` 的 winget 状态保留为 `pending-pr` 直到合并。
2. 合并后更新 `docs/RELEASE-STATUS.json` 为 `status: "published"`，跑 `node scripts/dev.js doctor` 与全量测试。
3. 上游要求修改时只改清单与对应状态，不回改已发布 GitHub 资产。
4. 不自动合并、不代填上游表单、不绕过审核；任何外发提交都必须由维护者人工完成。
