# 发版指南 v0.11.0

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-26

> ## ✅ 已发布（2026-12-26 回填）
>
> - GitHub Release：**v0.11.0**（非 draft / 非 prerelease），tag `v0.11.0` → commit `78ecd9b9962a6f2cbfdf64b79c3a07eb2e94e0b9`，6 个资产齐全（引擎 / 安装器 / 两个 `.sha256` / `SHA256SUMS.txt` / `checksums.txt`）：https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases/tag/v0.11.0
> - 校验：安装器 sha256 `39459ed6347c52ed7a0fbecc26510eaca847320c29cc2a10c797b7fae57f439d`；引擎 exe sha256 `2d72eded393cbd698c45e9afa2e63f70a1054d741e10e7d3031cd306bf59251c`；`publish-release.ps1` 回下载断言通过。
> - 审批/执行：本机审批 `release-0.11.0.json`（批准人 水穷处云起时；渠道 session，即本会话中明确同意）；`publish-release.ps1 0.11.0` 执行成功。
> - npm：**仍为 0.7.1**（未带 `-PublishNpm`，且分发暂停）。
> - WinGet：清单 0.9.0，待提 PR（分发暂停）。

> 由 `node scripts/dev.js release-guide` 生成，**发布前必须人工补齐并勾选**。
> 通用流程见 `docs/RELEASE-PLAYBOOK.md`；本文件只讲"这一次"。
> 生成时间：2026-12-26T03:01:06.976Z

## 一、本次上线内容

- 区间：`v0.10.0..HEAD`（previous tag），共 17 个提交
- 生成基线：`8c7b684`
- 净变更：820 行（+943 / -123），变更级别 **M**
- 产品代码（bin/lib/gui）净变更：212 行
- 变更级别要求的验证深度：dev verify + 全量测试 + exe 端到端 + 审批

| 类别 | 数量 | 说明 |
|---|---|---|
| feat | 5 | 新能力 |
| fix | 0 | 缺陷修复 |
| 其他 | 12 | 文档/测试/构建等 |

### 提交明细

- `8c7b684` chore(release): prepare v0.11.0
- `5654a7b` docs(checklist): record the real-environment results run on this laptop
- `413d8fa` docs: record the engine instantiation and update AGENTS architecture note
- `4024bc1` refactor(engine): drop the in-process serialization now that runs are isolated
- `feaf4bb` refactor(engine): give every run its own closure-scoped state
- `d732435` refactor(engine): stop exporting internal entry points and widen the concurrency guard
- `1a469e6` docs(changelog): record the V13 coverage and checklist work
- `ed5dcae` feat(coverage): report function coverage and add a real-environment checklist
- `336b61c` docs(changelog): record the V12 move preview
- `48695d8` feat(dedup): preview which drive to move duplicates to before hardlinking
- `3eb2c13` docs(changelog): record the V11 oddities loop
- `300f330` feat(oddities): close the loop from scan to report and GUI
- `88ef00c` docs(changelog): record the V10 summary work
- `aebf103` feat(report): single-source actionable summary and real freed bytes
- `546604c` docs(changelog): record the V9 demo assets
- `250a0a2` feat(demo): add real GUI screenshots to the README
- `9612f0c` chore(release): backfill v0.10.0 status and fix the write-back commit

## 二、测试状态

| 项 | 结果 | 证据 |
|---|---|---|
| `node scripts/dev.js verify` | ☐ | 输出粘贴处 |
| `docs/RELEASE_NOTES-v0.11.0.md` 已写 | ☐ | |
| `CHANGELOG.md` 已补本版条目 | ☐ | |
| CI 最新 run 绿 | ☐ | run 链接 |

## 三、上线前准备清单

- [ ] `git status` 干净，本地与远端一致（脏树会被指纹断言拒绝）
- [ ] 版本号已在 `lib/version.js` bump，`test/version-consistency.js` 通过
- [ ] 已提交并打 tag：`git tag v0.11.0` 且已推送
- [ ] 引擎已构建：`powershell -File scripts\build-sea.ps1`
- [ ] GUI 安装器已构建：`powershell -File scripts\build-installer.ps1`
- [ ] 指纹断言通过：`node scripts\fingerprint.js check`
- [ ] **人已批准**：`node scripts\approval.js confirm --version 0.11.0 --by "<名字>"`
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
node scripts/approval.js request --version 0.11.0
node scripts/approval.js confirm --version 0.11.0 --by "你的名字"

# 4) 发布（内部再次校验审批 + 指纹 + 哈希；发布后回下载校验）
#    GitHub Release 为默认渠道。npm 渠道当前暂停；确实要发 npm 时再加 -PublishNpm。
powershell -ExecutionPolicy Bypass -File scripts\publish-release.ps1 0.11.0
```

## 五、上线后验证清单

- [ ] GitHub Release 非 draft，6 个资产齐全（引擎 / 安装器 / 两个 .sha256 / SHA256SUMS.txt / checksums.txt）
- [ ] `checksums.txt` 里的 sha256 与下载下来的 exe 实测一致
- [ ] 下载 exe 后 `disk-clean.exe build-info` 的 commit 等于本次 tag 指向的 commit
- [ ] （仅当本次发布 npm）`npm view disk-clean version` 等于 0.11.0
- [ ] 静默安装安装器成功，GUI 能启动并扫描出结果
- [ ] CI 在 tag 上的 run 绿（CI 只构建与上传 artifact，不创建 Release）

## 六、风险与回滚

| 风险 | 影响 | 处置 |
|---|---|---|
| 产物与源码不一致 | 用户拿到不含本次修复的 exe | 已被 `fingerprint.js check` 拦下（发布前） |
| 发布后才发现严重缺陷 | 用户已下载 | GitHub Release 改为 draft 或删除该 Release；npm 用 `npm deprecate`（版本号不可回收） |
| 审批被绕过 | 未经确认的发布 | 本机文件门禁无法阻止有写权限的代理；发布凭据不应出现在代理可达环境（见 PLAYBOOK） |
| 只推了 tag、忘了跑发布脚本 | 有 tag 没有 Release，用户拿不到产物 | CI 不再自动创建 Release（那是绕过审批的口子）；`gh release view v0.11.0` 为空即为此情况 |

回滚命令：

```powershell
# 撤回 GitHub Release（保留 tag，供追溯）
gh release delete v0.11.0 --yes

# 撤回 npm 版本（已发布的版本号不能重用，只能标记弃用）
npm deprecate disk-clean@0.11.0 "本次发布有问题，请使用 <正确版本>"
```
