# 发版指南 v0.10.0

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-23

> ## ✅ 已发布（2026-12-23 回填）
>
> - GitHub Release：**v0.10.0**（非 draft / 非 prerelease），tag `v0.10.0` → commit `7ee83916cd2d381fb9abeec41f777c100d9d1fb2`，6 个资产齐全（引擎 / 安装器 / 两个 `.sha256` / `SHA256SUMS.txt` / `checksums.txt`）：https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases/tag/v0.10.0
> - 校验：安装器 sha256 `1d42a66bf6e0e5bed2654b428867c5ee4df7744caec609a6fd8a058f9e627f13`；引擎 exe sha256 `f84a63002a245871dc6a657420179930949115c3efdd8ba234c9391962c01004`；`publish-release.ps1` 回下载断言通过。
> - 审批/执行：本机审批 `release-0.10.0.json`（批准人 水穷处云起时；渠道 session，即本会话中明确同意）；`publish-release.ps1 0.10.0` 执行成功。
> - npm：**仍为 0.7.1**（未带 `-PublishNpm`，且分发暂停）。
> - WinGet：清单 0.9.0，待提 PR（分发暂停）。
> - 过程记录：首次状态回写失败（脚本传了短 commit），已手动回填 `RELEASE-STATUS.json` 并修正 `publish-release.ps1` 改用完整 tag commit。

> 由 `node scripts/dev.js release-guide` 生成，**发布前必须人工补齐并勾选**。
> 通用流程见 `docs/RELEASE-PLAYBOOK.md`；本文件只讲"这一次"。
> 生成时间：2026-12-23T05:36:34.881Z

## 一、本次上线内容

- 区间：`v0.9.0..HEAD`（previous tag），共 45 个提交
- 生成基线：`41038a3`
- 净变更：12199 行（+14103 / -1904），变更级别 **L**
- 产品代码（bin/lib/gui）净变更：5301 行
- 变更级别要求的验证深度：dev verify + GUI 重建 + 安装器静默安装 + 人工界面验收 + 审批

| 类别 | 数量 | 说明 |
|---|---|---|
| feat | 9 | 新能力 |
| fix | 10 | 缺陷修复 |
| 其他 | 26 | 文档/测试/构建等 |

### 提交明细

- `41038a3` test(release): cover update-release-status and make it testable
- `f5f7959` docs(changelog): record the winget test fix
- `87a7da2` fix(test): winget rollback assertions check internal consistency, not current version
- `05a5b76` chore(release): prepare v0.10.0
- `c08b8d2` docs(changelog): record the V7 contract and capability work
- `efafd8a` fix(contracts): unify partial results, cancellable scan and bounded oddities
- `09bbf0c` docs(changelog): record the V6 GUI fixes
- `251b8be` feat(gui): make the displayed report and the executed plan agree
- `96a4b44` docs(changelog): record the V5 documentation alignment
- `f7414ea` docs: align version-section claims with the released tag and gate the counts
- `1ad8234` docs(changelog): record the V4 release-chain hardening
- `4635e07` fix(release): prevent republishing released versions and bind the installer
- `3882627` docs(changelog): record the V3 test-gate hardening
- `e37569c` test(gates): harden registration/isolation checks and close coverage blind spots
- `aa95a81` docs(changelog): record the V2 execution-isolation fixes
- `86796a7` fix(serve): keep mutating tasks alive on shutdown and GUI close
- `a1b4543` docs(changelog): record the V1 correctness fixes
- `748919d` fix(mcp): repair hardlink confirm success path and add success-path tests
- `e4426aa` docs(review): add comprehensive review, health audit and roadmap (2026-12-22)
- `72af654` docs(changelog): record the MFT incremental cache version
- `80e31c5` feat(mft-cache-surfaces): --refresh across CLI, MCP, serve and GUI
- `4e92652` feat(mft-cache): USN-journal incremental cache for MFT-derived scans
- `1edaa86` docs(changelog): record the feature version
- `99314b6` feat(features): cross-volume report, odd-files tool, classification polish and English CLI
- `301c17a` docs(changelog): record R3-R6 reliability and coverage work
- `446969e` feat(reliability): isolate mutating tasks, add MCP progress/cancel and fix MFT aggregation
- `711bdff` docs(changelog): record R1/R2 engine reliability fixes
- `f374052` fix(engine): reject missing scan roots and serialize in-process runs
- `ced0b21` fix(dev): restore currentVersion in doctor after release-status rework
- `0f49341` docs(changelog): record V4 release tooling and docs hardening
- `946efc3` chore(release): fail-closed release gates, single release-status source and docs gates
- `3f69bd7` docs(changelog): record V3 Windows-depth fixes
- `b7c683a` fix(windows): close system-depth gaps in MFT, recycle bin, config and CLI
- `6b43c41` docs(changelog): record V2 GUI E2E and accessibility
- `81fd120` feat(gui): add real-browser E2E and accessibility hardening
- `357dc61` docs(changelog): record V1 task isolation
- `549c245` feat(tasks): isolate long read-only tasks in child processes
- `52ed5f4` docs: record the reliability and verification iteration
- `a25018c` feat(gui): migrate all UI strings to i18n and add error/a11y states
- `8095e14` fix(serve): measure serve coverage and harden the HTTP contract
- `14397d6` feat(state): add cross-process state locks and atomic transactions
- `2812449` docs: add the post-release retrospective and unreleased changelog
- `edf34e3` fix(audit): close post-release audit findings across safety, state and UX
- `60a837c` docs(release): record the v0.9.0 publication and sync WinGet to 0.9.0
- `de3deb3` chore(dev): treat a published release guide as a historical snapshot

## 二、测试状态

| 项 | 结果 | 证据 |
|---|---|---|
| `node scripts/dev.js verify` | ☐ | 输出粘贴处 |
| `docs/RELEASE_NOTES-v0.10.0.md` 已写 | ☐ | |
| `CHANGELOG.md` 已补本版条目 | ☐ | |
| CI 最新 run 绿 | ☐ | run 链接 |

## 三、上线前准备清单

- [ ] `git status` 干净，本地与远端一致（脏树会被指纹断言拒绝）
- [ ] 版本号已在 `lib/version.js` bump，`test/version-consistency.js` 通过
- [ ] 已提交并打 tag：`git tag v0.10.0` 且已推送
- [ ] 引擎已构建：`powershell -File scripts\build-sea.ps1`
- [ ] GUI 安装器已构建：`powershell -File scripts\build-installer.ps1`
- [ ] 指纹断言通过：`node scripts\fingerprint.js check`
- [ ] **人已批准**：`node scripts\approval.js confirm --version 0.10.0 --by "<名字>"`
- [ ] 环境自检通过：`node scripts/dev.js doctor`（GH_TOKEN / NPM_TOKEN / 代理）
- [ ] 回滚预案已知悉（见第六节）

## 四、上线步骤

```powershell
# 0) 自检与验证（任一失败即停止）
node scripts/dev.js doctor
node scripts/dev.js verify

# 1) 构建两侧产物（顺序不可颠倒：安装器内嵌引擎 exe）
powershell -ExecutionPolicy Bypass -File scripts\build-sea.ps1
powershell -ExecutionPolicy Bypass -File scripts\build-installer.ps1

# 2) 断言制品 == 源码
node scripts/fingerprint.js check

# 3) 人批准（脚本不能代劳）
node scripts/approval.js request --version 0.10.0
node scripts/approval.js confirm --version 0.10.0 --by "你的名字"

# 4) 发布（内部再次校验审批 + 指纹 + 哈希；发布后回下载校验）
#    GitHub Release 为默认渠道。npm 渠道当前暂停；确实要发 npm 时再加 -PublishNpm。
powershell -ExecutionPolicy Bypass -File scripts\publish-release.ps1 0.10.0
```

## 五、上线后验证清单

- [ ] GitHub Release 非 draft，6 个资产齐全（引擎 / 安装器 / 两个 .sha256 / SHA256SUMS.txt / checksums.txt）
- [ ] `checksums.txt` 里的 sha256 与下载下来的 exe 实测一致
- [ ] 下载 exe 后 `disk-clean.exe build-info` 的 commit 等于本次 tag 指向的 commit
- [ ] （仅当本次发布 npm）`npm view disk-clean version` 等于 0.10.0
- [ ] 静默安装安装器成功，GUI 能启动并扫描出结果
- [ ] CI 在 tag 上的 run 绿（CI 只构建与上传 artifact，不创建 Release）

## 六、风险与回滚

| 风险 | 影响 | 处置 |
|---|---|---|
| 产物与源码不一致 | 用户拿到不含本次修复的 exe | 已被 `fingerprint.js check` 拦下（发布前） |
| 发布后才发现严重缺陷 | 用户已下载 | GitHub Release 改为 draft 或删除该 Release；npm 用 `npm deprecate`（版本号不可回收） |
| 审批被绕过 | 未经确认的发布 | 本机文件门禁无法阻止有写权限的代理；发布凭据不应出现在代理可达环境（见 PLAYBOOK） |
| 只推了 tag、忘了跑发布脚本 | 有 tag 没有 Release，用户拿不到产物 | CI 不再自动创建 Release（那是绕过审批的口子）；`gh release view v0.10.0` 为空即为此情况 |

回滚命令：

```powershell
# 撤回 GitHub Release（保留 tag，供追溯）
gh release delete v0.10.0 --yes

# 撤回 npm 版本（已发布的版本号不能重用，只能标记弃用）
npm deprecate disk-clean@0.10.0 "本次发布有问题，请使用 <正确版本>"
```
