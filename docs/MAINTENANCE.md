# 维护清单

> 文档状态：现行 ｜ 最后校验 2026-12-28

本文件是仓库维护的周期检查表（L5 用户反馈闭环）：把"发布前必须看一眼、定期必须回访"的
事项写成可执行命令与判定口径，避免只靠记忆。它不引入新的发布渠道，也不授权任何自动外发动作。

## 周期与检查项

| 频率 | 检查项 | 命令 / 入口 | 判定与动作 |
|---|---|---|---|
| 每次发布前 | 发布状态机与渠道 | `node scripts/dev.js doctor`；`docs/RELEASE-STATUS.json` | `currentVersion`、GitHub/npm/WinGet 状态与 README/指南一致；渠道滞后保持如实标注 |
| 每次发布前 | 门禁全绿 | `npm run check`；`node test/all.js`；`npm run coverage:check`；`node scripts/dev.js verify` | 任一失败不发布；失败原因按"类"修复并补回归 |
| 每次发布前 | CI 兼容矩阵（Node 18.15.0/20/22） | GitHub Actions `build` + `compat` job；本地可用 Node 18/20/22 分别跑 `node test/all.js` | 三版本语法 + 全量测试必须通过；`engines.node >= 18.15` 与矩阵一致（v0.23 起有 CI 实测） |
| 每次发布前 | 文档一致性 | `node test/docs-consistency.js` | 套件清单、命令/脚本引用、配置项、状态块、链接全部通过 |
| 每月 | CI 健康 | `gh run list --limit 20`；GitHub Actions | 连续失败或长期跳过（如真实回收站步骤）要查明原因，不靠重跑掩盖 |
| 每月 | 依赖与供应链告警 | GitHub Dependabot / CodeQL / zizmor 告警（仓库 Security 页与工作流结果） | 运行期依赖白名单不变（仅 `jpeg-js`、`pngjs`）；告警逐条处置或记录理由 |
| 每月 | 问题与反馈回访 | GitHub Issues（`bug` / `enhancement` / `question`） | 每条 issue 标状态；涉及安全/数据丢失的转 [SECURITY.md](../SECURITY.md) 私下渠道，不在公开 issue 追问细节 |
| 每月 | 规则缺口 | `node scripts/analyze-report.js <report.json>`（使用脱敏/用户自愿提供的报告，不在维护者本机对真实盘做全盘验证） | 「其他」占比记录趋势；新建议规则先补 `test/rules-calibration.js` 再改 `lib/rules.js` |
| 每季度 | 基准复测 | `node scripts/bench-scan.js --dataset --json --out <file>`；参考 [BENCHMARKS.md](BENCHMARKS.md) | 结果追加到 `logs/`（已忽略）；只记录变化，不设耗时门禁 |
| 每季度 | 安全叙事与分支矩阵复核 | [SAFETY.md](SAFETY.md)、[BRANCH-MATRIX.md](BRANCH-MATRIX.md) | 新增文件写入/删除路径必须进安全不变量；关键模块新增分支要补矩阵行与注入证据 |
| 每季度 | 分发渠道状态复核 | `docs/RELEASE-STATUS.json`；[RELEASE-PLAYBOOK.md](RELEASE-PLAYBOOK.md) | npm/WinGet 是否恢复由维护者明确决定；未决定前保持"暂停"状态，不自行提交 WinGet PR 或 npm 发布 |
| 每个内部迭代（fix/feat 提交后） | 发布指南新鲜度 | `node scripts/dev.js doctor`（看「发布指南新鲜度」项） | 若 warn（基线后出现非指南提交）→ 在整改记录/计划登记，发布准备阶段重生成 release-guide；不等到发布前才发现（SELF-REVIEW §4 固化） |
| 改动涉及 whoami/PATH/子进程解析/临时目录形状的测试或代码 | 双宿主检查 | `node scripts/dev.js host-check`（`dev.js verify` 已含该步） | Git Bash 宿主与 PowerShell 宿主都必须通过；套件不存在/失败必须非 0（不静默跳过） |
| 每次发布前 | 候选重建只做一次 | 见 [RELEASE-PLAYBOOK.md](RELEASE-PLAYBOOK.md)「候选重建规则」 | 所有准备/整改提交完成后在最终 HEAD 重建一次；候选哈希放发布后回填；重建后 HEAD 再前进必须重建 |

## 已知 flaky 登记

> 规则（2027-01-02 固化）：任何偶发失败/环境相关失败**一旦出现就登记**（不等"再复现"）；
> 修复前不得靠重跑掩盖；修复必须配**确定性注入测试**（把旧行为放回，测试必须变红）；
> 已修复项保留记录（不删除），未修复项在发布前必须说明风险。登记表由 `test/host-check.js` 守门。

| 日期 | 套件 | 现象 | 根因 / 判断 | 确定性注入 | 状态 / 提交 |
|---|---|---|---|---|---|
| 2026-12-29 | `test/statefile.js` | 并发自增子进程偶发 `EPERM`（CI `compat (20)` 再复现） | Windows delete-pending / 共享冲突 / 扫描占用下 `openSync(lock,'wx')` 瞬时 `EPERM/EACCES/EBUSY`；旧实现直接抛出 | `test/statefile.js` 4b（open/unlink/rename 瞬时 EPERM → 成功；持续 EPERM → LOCK_TIMEOUT；原子写失败保留 code） | ✅ 已修复 v0.33.0（`b205349`） |
| 2027-01-01 | `test/remediation-f.js` | `currentUserSid` 重试测试 Git Bash 通过、CI PowerShell 失败 | 测试依赖 `whoami` 的宿主解析（Git Bash Unix `whoami` vs PowerShell Windows `whoami.exe`） | 改为 `spawnSync` 替身注入（第一次模拟失败、第二次恢复真实执行器）；双宿主通过 | ✅ 已修复 `7f55e94` |
| 2027-01-02 | `test/task-runner.js` | 全量首跑「TTL 持久化任务应完成」超时失败一次；单独重跑与全量重跑通过 | 未复现；疑为高负载下 worker 子进程超过 15s 等待窗口 / 全局 TMP 扫描干扰（`leftoverTaskFiles` 扫整个 `os.tmpdir()`） | 待补（观察；若再复现需确定性注入） | ⚠ 观察（未复现） |
| 2027-01-02 | `test/remediation-d.js` | CI `compat (18.15.0)` 超时一次（all.js 300s 上限 `spawnSync ETIMEDOUT`；套件已打印 PASS 但子进程未退出）；同提交重跑与下一提交（`689a12c`）通过（compat 18.15 耗时约 9.7s） | 未复现；疑为 Node 18.15 + CI 负载下子进程残留句柄未退出/收尾慢 | 待补（观察；若再复现需确定性注入） | ⚠ 观察（未复现） |
| 2027-01-02 | `test/gui-e2e.js` | `npm run coverage:check` 中 9b（无报告启动 navigate）`waitFor` 超时一次；随后重跑 `coverage:check` 与全量 `test/all.js` 均通过（61/61） | 未复现；疑为 coverage 插桩 + 高负载下 CDP 导航超时（该步与 v0.41 改动无关） | 待补（观察；若再复现需确定性注入） | ⚠ 观察（未复现） |

## 反馈处理口径

1. **安全 / 数据丢失**：不公开讨论，按 [SECURITY.md](../SECURITY.md) 私下处理；修复发布后再公开。
2. **可复现 bug**：要求提供版本、命令、脱敏后的报告 `summary`/`category`/`uncategorizedTop` 与预期/实际；缺安全关键信息（是否误删/误移）先问清再复现。
3. **功能建议**：对照 [ROADMAP-REVIEW-2026-12-26.md](ROADMAP-REVIEW-2026-12-26.md) 与 CHANGELOG，归入已有阶段或标注"待评估"；不承诺时间表。
4. **无法复现 / 信息不足**：说明还缺什么，保留 14 天无回应后标 `stale`；不凭猜测关闭安全类 issue。
5. **隐私**：issue/PR 中不得要求用户上传完整报告、审计日志或包含用户名的真实路径。

## 维护记录（追加）

| 日期 | 检查范围 | 结果 / 链接 |
|---|---|---|
| 2026-12-26 | R7 建立清单；issue 模板补 question + 安全私下渠道入口；README 支持段 | 本次提交 |
| 2026-12-28 | v0.16–v0.22 实施（P1 收口、门禁/文档、呈现、清理计划/续跑/token 时序、规则包/只读清单、MFT 边界/性能、`--quick` 定向扫描）：每版 `npm run check` + `node test/all.js` + `npm run coverage:check` + 注入验证；本地 Node 18.16.0 / 20.18.0 / 22.21.1 全量测试通过 | 见 CHANGELOG 各版条目 |
| 2026-12-28 | v0.23 治理加固（M4）：CI 兼容矩阵（Node 18/20/22）、GUI smoke 关键文本锁迁 e2e、docs-consistency O/P 结构化 + `testFiles` 递归、发布脚本覆盖率阈值、`COVERAGE-BASELINE.md` 原始汇总证据入 `docs/` | 见 CHANGELOG v0.23.0；证据 `docs/coverage-baseline-2026-12-28.json` |
| 2027-01-02 | v0.35.0 MCP 固定对话基准 + `disk_explain_usage` reclaim 分层；v0.36.0 流程改进（双宿主检查、flaky 登记、发布指南同步、候选重建规则） | 见 CHANGELOG `[Unreleased]` 与 `docs/REMEDIATION-2027-01-02.md` §8–§9 |
