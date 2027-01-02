# 发版指南 v0.12.0

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2027-01-02

> ## ✅ 已发布（2027-01-02 回填）
>
> - GitHub Release：**v0.12.0**（非 draft / 非 prerelease），tag `v0.12.0` → commit `0349d54ce959b840bdf0127319ea95d4b3bbb273`，6 个资产齐全（引擎 / 安装器 / 两个 `.sha256` / `SHA256SUMS.txt` / `checksums.txt`）：https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases/tag/v0.12.0
> - 校验：引擎 sha256 `6dcc32b69db750872a21a146d5e9d8d20fe557ac44841ca175408dfbbae2158e`；安装器 sha256 `2b61f8b410e360285414140bd208b378c4c088784a3bf3c847b4246c903aafc7`；`publish-release.ps1` 回下载断言通过。
> - 审批/执行：**码头审批** `AR-20270102-0001-f851`（看板「通过并执行」）→ job `J-20270102-000212-3383` succeeded（149s）；测试证据 `EV-20270102-002`（commit `0349d54`）；发布前 Sandbox 复验 18 项 PASS（见 `docs/REAL-ENVIRONMENT-CHECKLIST.md`）。
> - npm：**仍为 0.7.1**（未带 `-PublishNpm`，本次仅 GitHub Release）；WinGet：清单 0.9.0，待提 PR（分发暂停）。

> 由 `node scripts/dev.js release-guide` 生成，**发布前必须人工补齐并勾选**。
> 通用流程见 `docs/RELEASE-PLAYBOOK.md`；本文件只讲"这一次"。
> 生成时间：2027-01-02T06:22:16.439Z

## 一、本次上线内容

- 区间：`v0.11.0..HEAD`（previous tag），共 125 个提交
- 生成基线：`3cd8901`
- 净变更：17733 行（+19023 / -1290），变更级别 **L**
- 产品代码（bin/lib/gui）净变更：5120 行
- 变更级别要求的验证深度：dev verify + GUI 重建 + 安装器静默安装 + 人工界面验收 + 审批

| 类别 | 数量 | 说明 |
|---|---|---|
| feat | 14 | 新能力 |
| fix | 23 | 缺陷修复 |
| 其他 | 88 | 文档/测试/构建等 |

### 提交明细

- `3cd8901` test(env): make engine-smoke and T1 probe independent of TMP location
- `0c3b383` docs(release-guide): record dev verify 9/9 result
- `a9b138b` docs(release-guide): add pending header and test status placeholders
- `dd6c31a` docs(changelog): record v0.12.0 dev verify fix (2be87a6)
- `2be87a6` fix(dev): keep exe e2e tree outside TEMP so mcp-e2e negative cases stay meaningful
- `fc71be8` docs(release-guide): add pending status header for v0.12.0
- `bc30bd3` docs(release): prepare v0.12.0 notes and changelog merge
- `5f7db84` docs(review): add 2027-01-02 self-review snapshot (release readiness and process retro)
- `2277322` docs(remediation): record final rebuilt candidate (454008b) hashes and verification
- `454008b` docs(remediation): record final coverage numbers at HEAD
- `93b87a6` docs(remediation): record rebuilt candidate (294e52e) after v0.32-v0.34
- `294e52e` docs(rules,remediation): document R11 known trade-offs and v0.32-v0.34 record (v0.34.0)
- `6c3a829` docs(changelog): record v0.33.0 statefile EPERM hardening (b205349)
- `b205349` fix(statefile): retry transient Windows EPERM on lock and atomic-write paths (v0.33.0)
- `713a406` docs(changelog): record v0.32.0 M5 (5230198)
- `5230198` fix(programs,gui,docs): grade read-only capabilities and schedule system-change notice (M5, v0.32.0)
- `b72b8e0` docs(remediation): record final rebuilt candidate (7f55e94) hashes and verification
- `7f55e94` test(remediation-f): make currentUserSid retry test host-independent
- `6f2f5be` docs(remediation): record rebuilt v0.12.0 candidate (f21d8c3) hashes and verification
- `f21d8c3` docs(remediation): record v0.24-v0.31 (R1-R9) implementation, tests and injection evidence
- `705b8d7` docs(changelog): record v0.31.0 R9 (f5786b4)
- `f5786b4` refactor(ps,clean,guard): unify PowerShell runner, receipt fields and path keys (v0.31.0, R9)
- `92f1b98` docs(changelog): record v0.30.0 R7 (0456422)
- `0456422` fix(engine,guard,clean): keep UNC share prefix and audit escapedWhitelist (v0.30.0, R7)
- `e6d28b5` docs(changelog): record v0.29.0 R3 (de96dfe)
- `de96dfe` test(serve): add waitForMutatingDrain behavior test and 1M dataset benchmark (v0.29.0, R3)
- `9bfc2d2` docs(changelog): record v0.28.0 R6 (60b2ec1)
- `60b2ec1` test(gates): harden assertions and remove silent skips (v0.28.0, R6)
- `ed7fed4` docs(changelog): record v0.27.0 R5+R8 (f76c5bb)
- `f76c5bb` fix(docs,gui): honest copy, i18n risk/schedule labels and CLI help exit codes (v0.27.0, R5+R8)
- `5175107` docs(changelog): record v0.26.0 R4 (6035aa0)
- `6035aa0` feat(gui,serve): add quick-scan toggle and no-report clean center (v0.26.0, R4)
- `35a5a83` docs(changelog): record v0.25.0 R2 (0ae4547)
- `0ae4547` fix(clean,recycle): close four receipt semantics gaps (v0.25.0, R2)
- `93db535` docs(changelog): record v0.24.0 R1 (0ab7245)
- `0ab7245` fix(serve): bind HTTP write channels to one-time preview planId (v0.24.0, R1)
- `2a9de38` docs(review): add 2026-12-31 comprehensive review snapshot
- `40ec815` docs(host-verify): record 4ac2620 final candidate, host re-test and sandbox results
- `4ac2620` docs(changelog): record four real-host finding fixes 7e9dd9f
- `7e9dd9f` fix(clean): flag unverified recycle moves, scope recycle stats to current SID, force UTF-8 PS output, bound oddities
- `90f9f71` docs(host-verify): record laptop real-device validation, C-drive cleanup and findings
- `32ab696` docs(changelog): record self progress file fix 71b90bd
- `71b90bd` fix(engine): never scan own progress temp file into junk-temp candidates
- `b7dd816` docs(changelog): record safety performance fix 37f4a29 and host validation findings
- `37f4a29` fix(safety): reuse scan roots and cache safety context to avoid per-file realpath amplification
- `a7c049c` docs(remediation): final candidate hashes, run2 sandbox results and residual host inventory
- `d3575b2` docs(changelog): record F2 18.15 matrix, CI evidence and Windows Sandbox candidate validation
- `8131908` test(gates): follow recycle-index indirection for A7 canonical path matching
- `2186763` test(ci): pin compat matrix to Node 18.15.0 engines lower bound
- `18d366c` docs(changelog): record E quickScope remediation and D/E branch/capability/safety docs
- `bcdb3f3` feat(quick-scan,report): E remediation — quickScope propagation, browser profile truncation flag, CLI/MCP/GUI/Markdown scope readback
- `b0f7f73` docs(changelog): record D-b/D-c fixes (667caba)
- `667caba` fix(lifecycle,recycle): D-b query-failure unknown/continue waiting and D-c persistent recycle index
- `e3f0f42` docs(changelog): record D-a fixes (82a534f) and previous remediation commits
- `82a534f` fix(dedup,organize,clean): D-a shortcut expected count/timeout, hardlink map warnings, rollback map write errors, PS array parsing
- `4682e11` test(i18n): cover explicit zh/en assertions for age-clean and programs-usage
- `86bf5e1` fix(clean): A/B/C remediation — retention boundary, object-bound plans, receipts
- `a04d202` docs(review): add 2026-12-29 comprehensive review snapshots
- `98832ed` chore(lease): 接入默认租约标准并调整内存预算到 3840MB
- `deaeb0b` docs(release): record local verification evidence in the v0.12.0 guide
- `6a8caa5` docs(release): add v0.12.0 release guide (pending, not published)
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
| `node scripts/dev.js verify` | ✅ | 2027-01-02 本机（`a10fc9d`）：**9/9 步通过**（语法 144 文件 / 全量 59/59 / ps1 45 脚本 / 版本 0.12.0 / 发布文档门禁 / 清单 6 资产 / 指纹 commit=a10fc9d / 源码 MCP E2E / exe 形态 MCP E2E）；wharf-TMP 模拟环境全量 59/59 |
| `docs/RELEASE_NOTES-v0.12.0.md` 已写 | ✅ | 2027-01-02 更新：补 v0.24–v0.34、质量数字（59/59、85.47%/87.01%）与已知限制 |
| `CHANGELOG.md` 已补本版条目 | ✅ | `## [0.12.0]` 已合并 v0.12.0–v0.34.0 内部迭代、候选重建与发布验证链修复 |
| CI 最新 run 绿 | ✅ | 发布准备提交 `0349d54`：run 53260229454（build + compat 18.15/20/22 全绿）；tag `v0.12.0` 的 CI run 同样全绿 |

## 三、上线前准备清单

- [x] `git status` 干净，本地与远端一致（脏树会被指纹断言拒绝）
- [x] 版本号已在 `lib/version.js` bump，`test/version-consistency.js` 通过
- [x] 已提交并打 tag：`git tag v0.12.0` 且已推送（tag → `0349d54`）
- [x] 引擎已构建：`powershell -File scripts\build-sea.ps1`（经 `build-installer.ps1` 内嵌）
- [x] GUI 安装器已构建：`powershell -File scripts\build-installer.ps1`
- [x] 指纹断言通过：`node scripts\fingerprint.js check`（`0349d54 == HEAD`，dirty=false）
- [x] **人已批准**：码头审批 `AR-20270102-0001-f851`（看板「通过并执行」；未走本地 `approval.js confirm`）
- [x] 环境自检通过：`node scripts/dev.js doctor`（GH_TOKEN 可读仓库、git 代理可用；`NPM_TOKEN` 401 仅影响 npm 渠道，本次不发）
- [x] 回滚预案已知悉（见第六节）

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

# 3) 码头审批（唯一发布审批路径；agent 不代签）
#    wharf version start disk-clean --version v0.12.0 --title "..."
#    wharf test disk-clean                         → 证据 EV-20270102-002（绑定 0349d54）
#    wharf release disk-clean --version v0.12.0   → 生成待审批 AR-20270102-0001-f851
#    码头看板「审批」→ 待审批 → 「通过并执行」→ 码头 job 调用：
#    powershell -File scripts\publish-release.ps1 0.12.0 -ApprovalFile <wharf-approval.json>（不带 -PublishNpm）

# 4) 发布（内部再次校验审批 + 指纹 + 哈希；发布后回下载校验）
#    GitHub Release 为默认渠道。npm 渠道当前暂停；确实要发 npm 时再加 -PublishNpm。
powershell -ExecutionPolicy Bypass -File scripts\publish-release.ps1 0.12.0 -ApprovalFile <wharf-approval.json>
```

## 五、上线后验证清单

- [x] GitHub Release 非 draft，6 个资产齐全（引擎 / 安装器 / 两个 .sha256 / SHA256SUMS.txt / checksums.txt）
- [x] `checksums.txt` 里的 sha256 与下载下来的 exe 实测一致（`publish-release.ps1` 回下载断言通过）
- [x] 下载 exe 后 `disk-clean.exe build-info` 的 commit 等于本次 tag 指向的 commit（`0349d54`）
- [x] （仅当本次发布 npm）`npm view disk-clean version` 等于 0.12.0 —— 本次未发 npm（仍 0.7.1）
- [x] 静默安装安装器成功，GUI 能启动并扫描出结果（Sandbox：0.11.0→0.12.0 升级 + GUI 存活 + 卸载 reg=0）
- [x] CI 在 tag 上的 run 绿（CI 只构建与上传 artifact，不创建 Release）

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
