# 发版指南 v0.9.0

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-22

> ## ✅ 已发布（2026-12-21 回填）
>
> - GitHub Release：**v0.9.0**（非 draft / 非 prerelease），tag `v0.9.0` → commit `5af7f1abfd88dbe2118f0d6590816bf75f582ebc`，6 个资产齐全（引擎 / 安装器 / 两个 `.sha256` / `SHA256SUMS.txt` / `checksums.txt`）：https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases/tag/v0.9.0
> - 校验：安装器 sha256 `a55bcea2f90c7477db56d5031e900da91a8b5c3c22ef24bc03a72ed22a2f8846`；引擎 exe sha256 `ca91790530b7bbf4f7415dacf86e6c55b42cd7f8c0890534dff1b8bed8494060`；`publish-release.ps1` 回下载断言通过。
> - 审批/执行：码头看板审批 `AR-20261221-0006-4f85`（批准人 杜泽军）；wharf job `J-20261221-000178-f872` succeeded；测试证据 `EV-20261221-001`（34/34）。
> - npm：**仍为 0.7.1**（本次码头 provider 不带 `-PublishNpm`，且 `NPM_TOKEN` 当前 401）；需刷新 token 后另行发布。
> - WinGet：三份清单已同步到 0.9.0（`scripts/sync-winget.js --check` 通过；临时目录 `winget validate` 通过）；`microsoft/winget-pkgs` PR 尚未提交。
> - 过程记录：首次看板审批 job `J-20261221-000177-e290` 因凭据文件里的旧 GH token 401 在 preflight 失败（零副作用、审批已消费）；用 `gh` keyring 的 token 修复凭据文件后，重新生成 `AR-20261221-0006-4f85` 并成功。

> 由 `node scripts/dev.js release-guide` 生成，**发布前必须人工补齐并勾选**。
> 通用流程见 `docs/RELEASE-PLAYBOOK.md`；本文件只讲"这一次"。
> 生成时间：2026-12-21T11:24:15.269Z
>
> **执行说明（发布后回填）**：本次实际走**码头看板审批 + wharf job**（见顶部 `AR-…` / `J-…`），
> 不是下面模板里的命令行 `approval.js confirm`；provider 未带 `-PublishNpm`，所以 npm 未发布。
> 第二/三/四/五节保留为当时的预检模板，实际事实以顶部回填与本节说明为准。

## 一、本次上线内容

- 区间：`v0.8.1..HEAD`（previous tag），共 43 个提交（生成基线 `f0ad003` 时；tag `v0.9.0` 实际包含 44 个提交，多出基线后的 `5af7f1a` 文档收口提交）
- 生成基线：`f0ad003`
- 净变更：4349 行（+5205 / -856），变更级别 **L**
- 产品代码（bin/lib/gui）净变更：851 行
- 变更级别要求的验证深度：dev verify + GUI 重建 + 安装器静默安装 + 人工界面验收 + 审批

| 类别 | 数量 | 说明 |
|---|---|---|
| feat | 6 | 新能力 |
| fix | 12 | 缺陷修复 |
| 其他 | 25 | 文档/测试/构建等 |

### 提交明细

- `f0ad003` docs(release): fold the post-v0.9.0 work into the 0.9.0 docs
- `705e11f` feat(winget): add manifest sync and validation tooling
- `b1c87c8` chore(ci): attest the CI-built engine and assert the workflow gates
- `87ff821` test(gates): check CHANGELOG coverage and release-guide freshness
- `1acea6c` feat(scan): make the MFT overview prepass a configurable default
- `ddd2223` feat(similar): add /api/similar and the GUI similar-images view
- `deb18f1` docs: record the remediation commit range in the retrospective
- `6607276` docs(release): refresh the v0.9.0 guide for the current HEAD
- `127cdd7` docs: add the 2026-12-21 retrospective and register it
- `5faad52` docs: record the post-v0.9.0 remediation in the changelog and release notes
- `15ed1a4` fix: close retrospective findings and gate the regressions
- `452b867` fix(build): keep build-installer.ps1 ASCII-only
- `22bb374` fix(build): keep build-sea.ps1 ASCII-only for PowerShell 5.1
- `f83bb42` chore: make the build chain and repo governance fail closed
- `a17cbf0` fix: harden the P2 edges found by the retrospective
- `5e9687f` chore: group Dependabot updates and classify every CLI command
- `de8bc9d` docs: correct current-state claims and gate them
- `57fde60` fix(dedup): persist rollback records per group, with real keep/size
- `f192e5a` fix(gates): close four blind spots found by the retrospective
- `4d19589` docs(release): mark v0.9.0 as committed but unpublished
- `5450b66` fix(dev): report Release and npm channels separately in doctor
- `214bf09` test(e2e): make MCP E2E follow the two-phase token contract
- `181fbf4` release: v0.9.0 - MCP two-phase tokens, similar images, CI hardening
- `569f29e` chore(ci): pin actions and add zizmor; export a stable API; update winget and doctor
- `d675e86` feat(similar): perceptual image matching (CLI + MCP), with two pure-JS dependencies
- `fda428e` fix(scan): make the MFT prepass cancellable and add a re-measurable benchmark
- `8f63fff` feat(mcp): token-gate organize and dedup, and page report reads
- `789cdf8` feat(mcp): two-phase confirmation tokens for disk_clean
- `e289f81` docs: direction review - current peers, MCP landscape, next steps
- `fe4be4b` docs: record the coverage baseline and verify the winget checksum
- `29092a8` fix(dev): make version bumps a checked release event, and record the wharf EnvCheck
- `8859502` docs(wharf): make the risk table match the manifest, and gate it
- `13eb201` test(coverage): enforce a per-file floor and run the gate in CI
- `35a0fd1` fix(release): restore the approval gate's arguments (P0 regression)
- `23db3a8` test(coverage): calibrate the threshold from three runs
- `5e64685` test: make category-coverage's path assumption explicit
- `40d3e33` docs: close the known drifts and lock the scan-range claim
- `b8abfaf` test(coverage): make the line-coverage threshold an executable gate
- `e914ce2` test(release): prove the release script runs under a wharf job's PATH
- `940174d` test(gates): unify syntax check and catch dangling config refs
- `1b4d678` fix: address prism review findings
- `213df6f` docs: record the successful board-driven v0.8.1 release
- `7f501c9` fix(test): exempt build outputs from the docs dead-ref gate

## 二、测试状态

| 项 | 结果 | 证据 |
|---|---|---|
| `node scripts/dev.js verify` | ✅ 8/8（发布 commit `5af7f1a` 上实测） | 全量套件 34/34 + MCP E2E + 构建指纹 |
| `docs/RELEASE_NOTES-v0.9.0.md` 已写 | ✅ | 已随 tag 提交 |
| `CHANGELOG.md` 已补本版条目 | ✅ | 已随 tag 提交 |
| CI 最新 run 绿 | 未回填 | 发布由本机 `publish-release.ps1` 执行；CI 只构建并上传 artifact |

## 三、上线前准备清单（实际执行回填）

- [x] `git status` 干净，本地与远端一致（发布前 `5af7f1a` 已同步）
- [x] 版本号已在 `lib/version.js` bump，`test/version-consistency.js` 通过
- [x] 已提交并打 tag：`git tag v0.9.0` 已推送（tag → `5af7f1a`）
- [x] 引擎已构建：`powershell -File scripts\build-sea.ps1`
- [x] GUI 安装器已构建：`powershell -File scripts\build-installer.ps1`
- [x] 指纹断言通过：`node scripts\fingerprint.js check`
- [x] **人已批准**：码头看板审批 `AR-20261221-0006-4f85`（命令行 `approval.js confirm` 未走）
- [x] 环境自检通过：`node scripts/dev.js doctor`（GH_TOKEN 修复后可用；NPM_TOKEN 仍 401，已知）
- [x] 回滚预案已知悉（见第六节）

## 四、上线步骤（模板；本次实际路径见顶部执行说明）

```powershell
# 实际执行（码头）：
#   wharf release disk-clean --version v0.9.0 --dry-run  → 生成待审批 AR-20261221-0006-4f85
#   看板「通过并执行」→ wharf job J-20261221-000178-f872 调用：
#   powershell -File scripts\publish-release.ps1 0.9.0 -ApprovalFile <wharf-approval.json>   （不带 -PublishNpm）

# 模板（命令行路径）：
# 0) 自检与验证（任一失败即停止）
node scripts/dev.js doctor
node scripts/dev.js verify

# 1) 构建两侧产物（顺序不可颠倒：安装器内嵌引擎 exe）
powershell -ExecutionPolicy Bypass -File scripts\build-sea.ps1
powershell -ExecutionPolicy Bypass -File scripts\build-installer.ps1

# 2) 断言制品 == 源码
node scripts/fingerprint.js check

# 3) 人批准（脚本不能代劳）
node scripts/approval.js request --version 0.9.0
node scripts/approval.js confirm --version 0.9.0 --by "你的名字"

# 4) 发布（内部再次校验审批 + 指纹 + 哈希；发布后回下载校验）
powershell -ExecutionPolicy Bypass -File scripts\publish-release.ps1 0.9.0
```

## 五、上线后验证清单（实际结果）

- [x] GitHub Release 非 draft，6 个资产齐全（引擎 / 安装器 / 两个 .sha256 / SHA256SUMS.txt / checksums.txt）
- [x] `checksums.txt` 里的 sha256 与下载下来的 exe 实测一致（`publish-release.ps1` 回下载断言通过）
- [x] 下载 exe 后 `disk-clean.exe build-info` 的 commit 等于本次 tag 指向的 commit（发布前 `fingerprint.js check` 通过）
- [ ] `npm view disk-clean version` 等于 0.9.0 —— **未做**：npm 仍为 0.7.1
- [ ] 静默安装安装器成功，GUI 能启动并扫描出结果 —— 发布构建已生成安装器；静默安装/人工界面验收未在发布记录中留证
- [ ] CI 在 tag 上的 run 绿（CI 只构建与上传 artifact，不创建 Release） —— 未核对
- [x] WinGet 三份清单同步到 0.9.0 并通过 `winget validate`（临时目录）；PR 未提交

## 六、风险与回滚

| 风险 | 影响 | 处置 |
|---|---|---|
| 产物与源码不一致 | 用户拿到不含本次修复的 exe | 已被 `fingerprint.js check` 拦下（发布前） |
| 发布后才发现严重缺陷 | 用户已下载 | GitHub Release 改为 draft 或删除该 Release；npm 用 `npm deprecate`（版本号不可回收） |
| 审批被绕过 | 未经确认的发布 | 本机文件门禁无法阻止有写权限的代理；发布凭据不应出现在代理可达环境（见 PLAYBOOK） |
| 只推了 tag、忘了跑发布脚本 | 有 tag 没有 Release，用户拿不到产物 | CI 不再自动创建 Release（那是绕过审批的口子）；`gh release view v0.9.0` 为空即为此情况 |

回滚命令：

```powershell
# 撤回 GitHub Release（保留 tag，供追溯）
gh release delete v0.9.0 --yes

# 撤回 npm 版本（已发布的版本号不能重用，只能标记弃用）
npm deprecate disk-clean@0.9.0 "本次发布有问题，请使用 <正确版本>"
```
