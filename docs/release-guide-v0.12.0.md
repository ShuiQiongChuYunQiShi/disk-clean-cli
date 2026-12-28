# 发版指南 v0.12.0

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-28

> 发布状态：**待发布**（2026-12-28 本地定版准备完成；尚未打 tag、尚未创建 GitHub Release；push / tag / 发布 / 审批 / 分发均未执行，须由维护者人工批准后按本文执行）
>
> 由 `node scripts/dev.js release-guide` 生成，**发布前必须人工补齐并勾选**。
> 通用流程见 `docs/RELEASE-PLAYBOOK.md`；本文件只讲"这一次"。
> 生成时间：2026-12-28T07:49:09.823Z

## 一、本次上线内容

- 区间：`v0.11.0..HEAD`（previous tag），共 64 个提交
- 生成基线：`6a5f04e`
- 净变更：10562 行（+11421 / -859），变更级别 **L**
- 产品代码（bin/lib/gui）净变更：3202 行
- 变更级别要求的验证深度：dev verify + GUI 重建 + 安装器静默安装 + 人工界面验收 + 审批

| 类别 | 数量 | 说明 |
|---|---|---|
| feat | 12 | 新能力 |
| fix | 10 | 缺陷修复 |
| 其他 | 42 | 文档/测试/构建等 |

### 提交明细

- `6a5f04e` chore(release): prepare v0.12.0 (version bump, changelog merge, release notes, pending status)
- `459541b` docs(changelog): record the v0.23 testing and governance hardening work
- `6ab9bd2` test(gates): add Node 18/20/22 CI matrix, structure docs gates and migrate mutable GUI locks to e2e (v0.23)
- `25eaea7` docs(changelog): record the v0.22 quick junk-root scan work
- `2163ffd` feat(scan): add quick junk-root scan (--quick / quick:true) (v0.22)
- `c636ea4` docs(changelog): record the v0.21 MFT boundary hardening and performance work
- `aff7463` perf(mft): harden MFT boundary parsing, speed up deriveResult and cache program-evidence signals (v0.21)
- `c1d6f3e` docs(changelog): record the v0.20 cache rules and read-only cleanup list work
- `e89c78c` feat(rules): add developer cache rules and a read-only manual-cleanup list (v0.20)
- `430fe4b` docs(changelog): record the v0.19 cleanup plan, cursor continuation and token ordering work
- `0577025` feat(clean): share an immutable cleanup plan, add cursor continuation and fix MCP token cutoff/ledger ordering (v0.19)
- `12de150` docs(changelog): record the v0.18 presentation and copy work
- `c635447` feat(gui): surface unused-programs/ageBuckets/warnings, list paths in confirms, regenerate demo samples (v0.18)
- `88501d7` docs(changelog): record the v0.17 gates and documentation work
- `443c2a8` fix(gates): harden CI bypass checks, extend KEY_FILES, add AGENTS doc-map gate and doc/dead-ref fixes (v0.17)
- `446fb62` docs(changelog): record the v0.16 security and correctness fixes
- `cfbd490` fix(core): unify MFT drive key, wire GUI execSummary, allow no-report recycle-bin, anchor junk rules, measure dir cleanup (v0.16)
- `a501ca5` docs(review): add the 2026-12-27 comprehensive review and health audit
- `337bfc2` docs(changelog): record the v0.15 MFT fixup fix and walk optimization
- `3ccbf49` fix(mft): apply NTFS USA fixup, merge ATTRIBUTE_LIST DATA extents, verify record slots (v0.15)
- `03b9009` docs(changelog): record the v0.14 unused-programs evidence work
- `09f02ad` feat(programs): add read-only unused-programs suggestion with usage evidence (v0.14)
- `f8e76da` docs(changelog): record the v0.13 app cache rules work
- `221823a` feat(cache): add app cache junk rules with precise segment matching (v0.13)
- `ab19a07` docs(changelog): record the v0.12 age-based cleanup work
- `70fd88c` feat(age): add age-based cleanup with --older-than and old-files suggestion (v0.12)
- `95fe224` docs(case-study): add the 2026-12-27 C-drive cleanup case study
- `7c78318` docs(changelog): record the repo-refs clean-checkout fix and workspace cleanup
- `59bdb9a` fix(ci): exempt build output directories in clean checkouts from repo-refs
- `e587d15` docs(changelog): record the CI failure diagnostic output fix
- `08135ea` fix(ci): print failing test output when coverage gate aborts
- `70da06b` docs(changelog): record the R8 distribution readiness work
- `f73f26d` docs(distribution): add channel restart checklist, signing options and winget dry-run (R8)
- `056d8bf` docs(changelog): record the R7 feedback loop work
- `876397b` docs(feedback): add issue templates, maintenance checklist and support entry points (R7)
- `de8b327` docs(changelog): record the R6 classification calibration work
- `c8f09f6` feat(rules): add report gap analyzer and calibrate classification rules (R6)
- `91c7b43` docs(changelog): record the R5 benchmark library work
- `62c1748` feat(bench): add deterministic dataset benchmark suite and docs (R5)
- `2786d9c` docs(changelog): record the R4 GUI task home and onboarding work
- `2263ae4` feat(gui): add task-oriented home cards, onboarding and audit/config details (R4)
- `a8d87e3` docs(changelog): record the R3 disk_job persistence work
- `5463ed7` feat(mcp): persist disk_job tasks with restart recovery and TTL pruning (R3)
- `10e84ef` docs(changelog): record the R2 MCP session ledger and progress work
- `6ca29ca` feat(mcp): enforce session path ledger and emit tool-level progress (R2)
- `ff7883a` docs(changelog): record the R1 safety narrative and branch matrix
- `3f559d0` docs(safety): add SAFETY.md and the branch verification matrix (R1)
- `2b5653a` docs(roadmap): add the 2026-12-26 roadmap review and R1-R8 version plan
- `2be00e0` docs(changelog): record the D6 gates, contract and docs cleanup work
- `34f4560` chore(gates): evaluate suite list at runtime, fail closed on installer, tighten CI and contracts
- `98ba619` docs(changelog): record the D5 performance and resource discipline work
- `32441fb` perf(io): bound traversal concurrency, use TopN heap and cache hot-path checks
- `1bc5797` docs(changelog): record the D4 MFT cache correctness work
- `a463bac` fix(mft): bound record inflate, cross-check cache hits and warn on runlist truncation
- `1f5a174` docs(changelog): record the D3 service and task lifecycle work
- `84952c5` fix(lifecycle): serialize scans, bind scan reports to jobs and harden task lifecycle
- `06dc150` docs(changelog): record the D2 lock and organize work
- `9989809` fix(state): make async locks reentrant and hold organize-map lock end to end
- `239b353` docs(checklist): record the Windows Sandbox real-environment results and D1 changelog
- `0ec1f67` fix(security): harden input boundaries, temp files and scheduled report writing
- `74ab677` docs(changelog): record the post-release CI fixes
- `0ffaade` fix(ci): refresh codeql-action pins flagged by zizmor
- `f9da065` test(usn): cover queryJournal fallback and readChanges deterministically
- `3565bde` chore(release): backfill v0.11.0 status and docs

## 二、测试状态

| 项 | 结果 | 证据 |
|---|---|---|
| `node scripts/dev.js verify` | ✅ | 2026-12-28 本机：7 步通过（语法 134 文件 / 全量 53/53 / ps1 ASCII / 版本 0.12.0 / 发布文档门禁 / 清单一致 / 源码 MCP E2E），2 步跳过（dist/ 无 exe） |
| `docs/RELEASE_NOTES-v0.12.0.md` 已写 | ✅ | 见该文件（待发布状态） |
| `CHANGELOG.md` 已补本版条目 | ✅ | `## [0.12.0] - 2026-12-28`（合并 v0.12.0–v0.23.0 内部迭代） |
| CI 最新 run 绿 | ☐ | 尚未 push，尚无对应 CI run |

## 三、上线前准备清单

- [ ] `git status` 干净，本地与远端一致（脏树会被指纹断言拒绝）
- [ ] 版本号已在 `lib/version.js` bump，`test/version-consistency.js` 通过
- [ ] 已提交并打 tag：`git tag v0.12.0` 且已推送
- [ ] 引擎已构建：`powershell -File scripts\build-sea.ps1`
- [ ] GUI 安装器已构建：`powershell -File scripts\build-installer.ps1`
- [ ] 指纹断言通过：`node scripts\fingerprint.js check`
- [ ] **人已批准**：`node scripts\approval.js confirm --version 0.12.0 --by "<名字>"`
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
node scripts/approval.js request --version 0.12.0
node scripts/approval.js confirm --version 0.12.0 --by "你的名字"

# 4) 发布（内部再次校验审批 + 指纹 + 哈希；发布后回下载校验）
#    GitHub Release 为默认渠道。npm 渠道当前暂停；确实要发 npm 时再加 -PublishNpm。
powershell -ExecutionPolicy Bypass -File scripts\publish-release.ps1 0.12.0
```

## 五、上线后验证清单

- [ ] GitHub Release 非 draft，6 个资产齐全（引擎 / 安装器 / 两个 .sha256 / SHA256SUMS.txt / checksums.txt）
- [ ] `checksums.txt` 里的 sha256 与下载下来的 exe 实测一致
- [ ] 下载 exe 后 `disk-clean.exe build-info` 的 commit 等于本次 tag 指向的 commit
- [ ] （仅当本次发布 npm）`npm view disk-clean version` 等于 0.12.0
- [ ] 静默安装安装器成功，GUI 能启动并扫描出结果
- [ ] CI 在 tag 上的 run 绿（CI 只构建与上传 artifact，不创建 Release）

## 六、风险与回滚

| 风险 | 影响 | 处置 |
|---|---|---|
| 产物与源码不一致 | 用户拿到不含本次修复的 exe | 已被 `fingerprint.js check` 拦下（发布前） |
| 发布后才发现严重缺陷 | 用户已下载 | GitHub Release 改为 draft 或删除该 Release；npm 用 `npm deprecate`（版本号不可回收） |
| 审批被绕过 | 未经确认的发布 | 本机文件门禁无法阻止有写权限的代理；发布凭据不应出现在代理可达环境（见 PLAYBOOK） |
| 只推了 tag、忘了跑发布脚本 | 有 tag 没有 Release，用户拿不到产物 | CI 不再自动创建 Release（那是绕过审批的口子）；`gh release view v0.12.0` 为空即为此情况 |

回滚命令：

```powershell
# 撤回 GitHub Release（保留 tag，供追溯）
gh release delete v0.12.0 --yes

# 撤回 npm 版本（已发布的版本号不能重用，只能标记弃用）
npm deprecate disk-clean@0.12.0 "本次发布有问题，请使用 <正确版本>"
```
