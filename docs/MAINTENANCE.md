# 维护清单

> 文档状态：现行 ｜ 最后校验 2026-12-26

本文件是仓库维护的周期检查表（L5 用户反馈闭环）：把"发布前必须看一眼、定期必须回访"的
事项写成可执行命令与判定口径，避免只靠记忆。它不引入新的发布渠道，也不授权任何自动外发动作。

## 周期与检查项

| 频率 | 检查项 | 命令 / 入口 | 判定与动作 |
|---|---|---|---|
| 每次发布前 | 发布状态机与渠道 | `node scripts/dev.js doctor`；`docs/RELEASE-STATUS.json` | `currentVersion`、GitHub/npm/WinGet 状态与 README/指南一致；渠道滞后保持如实标注 |
| 每次发布前 | 门禁全绿 | `npm run check`；`node test/all.js`；`npm run coverage:check`；`node scripts/dev.js verify` | 任一失败不发布；失败原因按"类"修复并补回归 |
| 每次发布前 | 文档一致性 | `node test/docs-consistency.js` | 套件清单、命令/脚本引用、配置项、状态块、链接全部通过 |
| 每月 | CI 健康 | `gh run list --limit 20`；GitHub Actions | 连续失败或长期跳过（如真实回收站步骤）要查明原因，不靠重跑掩盖 |
| 每月 | 依赖与供应链告警 | GitHub Dependabot / CodeQL / zizmor 告警（仓库 Security 页与工作流结果） | 运行期依赖白名单不变（仅 `jpeg-js`、`pngjs`）；告警逐条处置或记录理由 |
| 每月 | 问题与反馈回访 | GitHub Issues（`bug` / `enhancement` / `question`） | 每条 issue 标状态；涉及安全/数据丢失的转 [SECURITY.md](../SECURITY.md) 私下渠道，不在公开 issue 追问细节 |
| 每月 | 规则缺口 | `node scripts/analyze-report.js <report.json>`（使用脱敏/用户自愿提供的报告，不在维护者本机对真实盘做全盘验证） | 「其他」占比记录趋势；新建议规则先补 `test/rules-calibration.js` 再改 `lib/rules.js` |
| 每季度 | 基准复测 | `node scripts/bench-scan.js --dataset --json --out <file>`；参考 [BENCHMARKS.md](BENCHMARKS.md) | 结果追加到 `logs/`（已忽略）；只记录变化，不设耗时门禁 |
| 每季度 | 安全叙事与分支矩阵复核 | [SAFETY.md](SAFETY.md)、[BRANCH-MATRIX.md](BRANCH-MATRIX.md) | 新增文件写入/删除路径必须进安全不变量；关键模块新增分支要补矩阵行与注入证据 |
| 每季度 | 分发渠道状态复核 | `docs/RELEASE-STATUS.json`；[RELEASE-PLAYBOOK.md](RELEASE-PLAYBOOK.md) | npm/WinGet 是否恢复由维护者明确决定；未决定前保持"暂停"状态，不自行提交 WinGet PR 或 npm 发布 |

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
