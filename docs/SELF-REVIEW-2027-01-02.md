# disk-clean-cli 自我复盘（2027-01-02）

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2027-01-02
>
> 范围：12-31 复盘基线 `40ec815` → HEAD `2277322`（29 提交）；方法：只读核对 git/测试/CI/发布文档与 `dev.js doctor`，不改行为。
> 目的：在发布 v0.12.0 前，对 v0.24–v0.34 整改、发布准备度与工作方式做一轮诚实复盘，作为下一步计划的依据。

## 1. 核心结论

- **整改闭环**：12-31 复盘的 R1–R9（v0.24–v0.31）、M5（v0.32）、statefile 偶发 EPERM 加固（v0.33）、R11 注释（v0.34）全部落地并推送；
  每版带行为测试与注入验证（合计 **33 组**：v0.24–v0.31 26 组 + v0.32–v0.33 7 组）；CI（`2277322`）build/compat 18.15/20/22/codeql/zizmor 全绿。
- **候选**：`454008b` 上重建并验证（引擎 `bfeed64c…` / 安装器 `6c1ebc65…`，fingerprint + mcp-e2e PASS）；但 HEAD `2277322` 已再前进一格（只改文档）。
- **剩余未做**：R10 分发/签名/采用数据（外部）、R12 真机 C 盘对照、真机只读验证（duplicates/stale-large/old-files、oddities 性能）、
  GUI 高 DPI/读屏（真人）、长写关窗 >60s（真人/决定接受为限制）、新候选真机/Sandbox 复验。
- **发布准备度**：版本/构建/指纹/测试/CI 就绪；**缺口**：① release-guide 已过期（基线 `6a5f04e` 后 51 个非指南提交）；
  ② RELEASE_NOTES-v0.12.0 仍只覆盖 v0.12–v0.23，质量数字过期（50 套件/53/53/83.42%）；③ `NPM_TOKEN` 401（doctor 计 1 项阻塞；GitHub-only 发布脚本不依赖它，但 npm 渠道仍 0.7.1）；
  ④ 候选与 HEAD 差一格（发布前需在最终 HEAD 重建）；⑤ 真机证据仍基于旧候选 `4ac2620`。
- **自评**：执行与验证扎实（注入文化、每版全量门禁、CI 失败当轮修复、候选多轮核指纹、未越发布红线）；但流程有 4 类反复成本（见 §4）。

## 2. 12-31 复盘条目闭环验收

| 编号 | 主题 | 状态 | 证据 / 提交 |
|---|---|---|---|
| R1 | HTTP 写通道预览绑定（clean/organize/dedup） | ✅ v0.24.0 | `0ab7245` + `93db535`；注入 3 组；`serve-integration` 7p、`gui-e2e` planId 断言 |
| R2 | 收据语义 4 点（无逐项行不假成功/确认量分列/SID 重试/恢复归属） | ✅ v0.25.0 | `0ae4547` + `35a5a83`；注入 4 组 |
| R3 | 验证补证：长写等待行为 + 1M 基准 | ✅ v0.29.0（长写真人未做） | `de96dfe` + `e6d28b5`；`waitForMutatingDrain` 行为测；1M：walk 311s / RSS 169.9MB（`BENCHMARKS.md` §2.5） |
| R4 | GUI 快扫开关 + 无报告清理中心 | ✅ v0.26.0 | `6035aa0` + `5175107`；注入 4 组；`serve-integration` 7q、`gui-e2e` 3b/9b |
| R5+R8 | 文案诚实化 + 帮助/退出码 | ✅ v0.27.0 | `f76c5bb` + `ed7fed4`；注入 2 组 |
| R6 | 测试加固（显式 SKIP/行为化/真实 worker/剥注释） | ✅ v0.28.0 | `60b2ec1` + `9bfc2d2`；注入 5 组 + ghost 探针 |
| R7 | UNC 根前缀 + escapedWhitelist 审计 | ✅ v0.30.0 | `0456422` + `92f1b98`；注入 4 组 |
| R9 | 架构收敛（lib/ps.js、resultReceipt、guard.normKey） | ✅ v0.31.0 | `f5786b4` + `705b8d7`；注入 3 组 |
| R10 | 分发/签名/采用数据 | ⏸ 未做（外部约束） | 待人工决定恢复分发 |
| R11 | 备份树/只读目录空目录窄缝已知取舍 | ✅ v0.34.0（仅注释） | `294e52e` |
| R12 | 沙箱后 C 盘 15.86→14.32 GB 未解释 | ⏸ 未做（需真机） | 仅记录 |
| M5 | 名义与只读能力分级 | ✅ v0.32.0 | `5230198` + `713a406`；注入 4 组 |
| 新增 | statefile 并发瞬时 EPERM（CI `compat (20)` 暴露） | ✅ v0.33.0 | `b205349` + `6c3a829`；注入 3 组；`test/statefile.js` 4b 确定性注入 |
| 新增 | `remediation-f` SID 重试测试宿主依赖（首推 CI 失败） | ✅ 修复 | `7f55e94`；改为 `spawnSync` 替身注入，双宿主通过 |

## 3. 本轮数据

- 提交：`40ec815..2277322` 共 **29** 个——fix 6 / feat 1 / test 3 / refactor 1 / **docs 18**；54 文件 +2206 / −307。
  累计 `v0.11.0..HEAD` 共 **117** 提交（feat 14 / fix 22 / docs 66 / test 8 / chore 4 / perf 2 / refactor 1）。
- 测试：`node test/all.js` **59/59**（56 套件 + 3 T1 自检）；覆盖率 **85.47% 行 / 87.01% 函数**（1132/1301）；每文件 ≥25%。
- 注入：本轮 **33 组**（v0.24–v0.31 26 + v0.32 4 + v0.33 3）全部变红→恢复绿。
- CI：`2277322` build + compat 18.15.0/20/22 + codeql + zizmor 全 success；`454008b` 的 build 被新推送 concurrency 取消（记录在案）。
- 候选：`454008b` 引擎 SHA-256 `bfeed64c764b93b1e4bb8fc507b5c12bc3928e2f45916ca7273d6d127cc0f38c`（86,894,592 B，fingerprint `0.12.0+454008b`，dirty=false）、
  安装器 `6c1ebc65e98cc52e4f9b30b2302008a488b8b51d3a94ccbbc423cc2ecddb8502`（26.0 MB，内嵌一致）；`fingerprint.js check --require-clean-worktree` 与 `mcp-e2e --exe` PASS。

## 4. 做得好与不足（自我批评）

**做得好的**
1. 注入验证文化延续：每个修复都有“旧行为放回必须变红”的证据（33 组），不是只证明“这次绿了”。
2. 每版全量门禁 + 覆盖率 + docs 门禁，未出现“改坏别的”；提交粒度按版本可追溯（CHANGELOG 含 hash）。
3. CI 失败当轮定位修复：`remediation-f` 宿主依赖一次修到与宿主无关，并补注入验证。
4. 候选多轮重建均核 fingerprint/内嵌哈希/mcp-e2e，未把旧产物当新候选。
5. 守住红线：未自行审批/发布/tag/推送（本轮 push 由用户明确指示）；未删主机文件。

**不足（按影响排序）**
1. **发布文档未随整改同步**：release-guide 生成于 12-28（基线 `6a5f04e`），此后 51 个非指南提交未纳入；RELEASE_NOTES 只写到 v0.23，质量数字（50 套件/53/53/83.42%）过期；到发布前才暴露。
   → 固化：发布准备作为独立版本/清单，整改期每完成一个内部迭代检查一次 `dev.js doctor` 的“发布指南新鲜度”。
2. **候选重建循环（4 次：`f21d8c3`→`7f55e94`→`294e52e`→`454008b`）**：每次记录候选哈希的 docs 提交使 HEAD 前进一格，与 `fingerprint commit == HEAD` 冲突；每次重建 + 验证约 3–4 分钟。
   → 固化：发布前只在“发布准备全部提交之后”重建一次；候选哈希记录放到 tag/发布之后（或发布脚本回填），不在发布前反复“重建→记录”。
3. **host-dependent 测试首推才暴露**：`currentUserSid` 重试用例在 Git Bash 下通过、在 CI PowerShell 下失败（`whoami` 是 Windows 版）；本地只跑了一个宿主。
   → 固化：涉及 `whoami`/PATH/子进程解析的测试，本地至少在 PowerShell 宿主也跑一次；新测试设计不依赖宿主差异。
4. **flaky 未复现即放过**：`statefile.js` 并发 `EPERM` 在 12-29 已记录、本轮 CI 再复现才加固（已补确定性注入）。
   → 固化：已知 flaky 登记到 `BRANCH-MATRIX`/复盘清单并配确定性注入测试，不等“再复现”。
5. **NPM_TOKEN 401 长期未处理**：npm 渠道停在 0.7.1；`doctor` 计 1 项阻塞。若本次只发 GitHub Release，发布脚本不带 `-PublishNpm` 不依赖它，但“doctor 全绿”清单无法满足。
   → 决策：修 token 或明确“本次仅 GitHub Release / npm 暂停”并在文档写明。
6. **真机证据与候选脱节**：安装器升级/卸载、真实回收往返、Session 0、100k 三复跑等证据仍来自 `4ac2620`；`v0.24–v0.34` 产品代码未在真机/Sandbox 复验。
   → 发布前需一次新候选 Sandbox 复验，或由人明确接受“以本地测试+旧候选真机证据发布”。
7. **记录提交碎片化**：本轮 29 提交中 docs 18 个（8 个 CHANGELOG 记录 + 3 个重建记录 + 复盘/整改记录等）；CHANGELOG 覆盖门禁要求 fix hash 出现在 CHANGELOG，天然迫使“fix → 记录”两次提交。
   → 低优先：可评估门禁允许 fix 提交自带 CHANGELOG 改动，或接受为固定成本；不在发布前动门禁。

## 5. 发布准备度（v0.12.0，对照 Playbook §4.5 / doctor）

| 项 | 状态 | 说明 |
|---|---|---|
| 版本一致（9 源） | ✅ | `test/version-consistency.js` PASS（0.12.0） |
| 全量测试 / 覆盖率 | ✅ | 59/59；85.47% 行 / 87.01% 函数 |
| CI（`2277322`） | ✅ | build + compat 18.15/20/22 + codeql + zizmor |
| 候选构建 / 指纹 / E2E | ✅（差一格） | `454008b` 已建并验证；HEAD `2277322` 只多 docs 提交，发布前需在最终 HEAD 重建 |
| RELEASE_NOTES-v0.12.0 | ⚠ 需更新 | 未覆盖 v0.24–v0.34；质量数字过期；已知限制仍写“尚未发布” |
| release-guide-v0.12.0 | ⚠ 已过期 | `dev.js release-guide --force` 重生成 + 补状态头/测试状态 |
| RELEASE-STATUS.json | ✅ | github 0.12.0 pending / npm 0.7.1 lagging / winget 0.9.0 pending-pr（发布后脚本回写） |
| GH_TOKEN / gh / git | ✅ | 可读目标仓库；git 远端仅代理（127.0.0.1:7890） |
| NPM_TOKEN | ❌ 401 | 仅影响 npm 渠道；GitHub-only 脚本不依赖；doctor 计阻塞 |
| 人工审批 | ❌ 待人工 | `approval.js confirm --version 0.12.0 --by "..."`（当前 4 份旧审批记录） |
| tag / GitHub Release | ❌ 待人工 | `publish-release.ps1 0.12.0`（默认 GitHub Release；npm 需 `-PublishNpm`） |
| 新候选真机/Sandbox 复验 | ⚠ 未做 | 旧证据基于 `4ac2620` |
| 长写关窗 >60s / 高 DPI / 读屏 | ⚠ 未验证 | 需真人或明确接受为已知限制 |
| 本地构建残留 | ⚠ 警告 | 旧安装器 `0.11.0` 等（不参与发布；按用户规则不删除） |

## 6. 后续方向与优先级

**P0 · 发布 v0.12.0（本轮先做）**
1. 发布准备（可自动）：更新 RELEASE_NOTES（补 v0.24–v0.34 + 最新质量/限制口径）；`dev.js release-guide --force` 重生成并补状态头/测试状态；最终 HEAD 重建 + `fingerprint.js check --require-clean-worktree` + `mcp-e2e --exe` + `dev.js verify`/`doctor`（NPM_TOKEN 项由人决定）。
2. 人工闸门（AGENTS.md 红线，agent 不执行）：`approval.js confirm`（人）→ `publish-release.ps1 0.12.0`（人/批准后）；默认 GitHub Release only；npm/WinGet 是否恢复由人决定。
3. 发布后：回下载校验（脚本内）+ 回填 `RELEASE-STATUS.json`/guide 状态 + 提交。

**P1 · 发布后代码侧**
1. **MCP 固定对话基准**（10–20 组“占用解释 → 可释放量”）：验证证据层口径（复盘 §10 候选 3 的前置）。
2. **真机只读验证**：全盘 `duplicates`/`stale-large`/`old-files` 建议、`oddities` 性能（需外部环境/真人）。
3. **R12**：真机 `drives`/`dir` 对照解释沙箱后 1.5GB 变化。
4. **流程改进**：发布前只重建一次；宿主敏感测试本地双宿主验证；flaky 登记 + 确定性注入；发布文档随整改同步检查。

**P2 · 低优先 / 暂不做**
- R9 可选大函数拆分（`clean.execute` 回收站段、`engine-core.main` 分支）；CHANGELOG 门禁流程债评估。
- 暂不做：新清理类型、新平台、MCP 协议扩展、界面重写、竞品跑分（复盘 §10 已放弃）；恢复分发后再做渠道/签名/采用数据（R10）。

## 7. 未验证与局限

- 本复盘为只读核对 + 既有实跑数据；未新跑全量（最近一次全量 59/59 与覆盖率在 `454008b` 之后的最终验证链通过，其后仅 docs 提交）。
- 未连接笔记本/外部主机；Sandbox 复验未做；npm/WinGet/Release 状态来自 `RELEASE-STATUS.json` 与 `doctor`。
- 发布准备缺口与 NPM_TOKEN 状态可能随人工操作变化，以执行时的 `doctor`/`verify` 输出为准。
