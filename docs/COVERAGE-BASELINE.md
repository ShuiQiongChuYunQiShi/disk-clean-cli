# 覆盖率基线

> 文档状态：现行 ｜ 最后校验 2026-12-22

> 阈值不只是一个数字：它必须能追溯到具体运行。本文记录全局阈值、每文件底线与关键模块阈值的依据。

## 当前阈值（2026-12-22 版本 L 后重校准）

| 门禁 | 阈值 | 位置 |
|---|---|---|
| 全局行覆盖率 | 76% | `scripts/coverage.js` 的 `MIN_LINES_PCT` |
| 每文件底线 | 25% | `MIN_FILE_PCT`（`--min-file` 可覆盖，用于注入验证） |
| 关键模块 | `lib/organize.js` 55 / `lib/clean.js` 80 / `lib/guard.js` 90 / `lib/engine-core.js` 70 / `lib/serve.js` 75 / `lib/statefile.js` 70 / `lib/task-runner.js` 70 / `lib/mftcache.js` 90 / `lib/mftscan.js` 85 / `lib/usn.js` 80 / `lib/mcp/token.js` 90 / `lib/dedup.js` 80 / `lib/recyclebin.js` 55 / `lib/restore.js` 80 / `lib/audit.js` 90 / `bin/disk-clean.js` 50 / `scripts/approval.js` 55 | `KEY_FILES` |

## 统计器修正（2026-12-21）

旧统计器（2026-12-10 起）有两个缺陷，导致此前的 81% / 83.70% / 84.41% **系统性虚高、不可作为覆盖率证据**：

1. **V8 range 并集错误**：直接把所有 `count>0` 的 range 并集，忽略了嵌套语义。模块包装函数的
   `count=1` 覆盖整份脚本，于是只要文件被 `require` 就几乎全文件算覆盖；未调用函数/分支的
   `count=0` range 从不生效。
2. **偏移单位错误**：按 `Buffer.byteLength(..., 'utf8')` 与固定 `+1` 换行计算行起点；V8 的
   `startOffset/endOffset` 是 UTF-16 字符单位，且仓库是 CRLF，含中文的行号全程错位。

修正：按最内层 V8 range 的 count 判定执行（同跨度取较小 count，保守）；行起点按 UTF-16
字符与真实换行计算。新增 `test/safety-gates.js` G5 对算法做单测（含中文 + CRLF 样例）。

## 校准记录

| 日期 | 运行 | 结果 | 证据 |
|---|---|---|---|
| 2026-12-10 | `node scripts/coverage.js`（旧统计器，连跑 3 次） | 三次均为 83.70%（4944/5907 行，notMeasured=6，28 套件）→ 阈值 81 | **已作废**：基于有缺陷的统计器；原始输出亦未保存 |
| 2026-12-11 | wharf `coverage` 链 / `npm run coverage:check` | PASS 83.70% ≥ 81% | **已作废**（同上） |
| 2026-12-21 | 修正统计器后 `node scripts/coverage.js --check --quiet` | `FAIL coverage: 69.09% < threshold 81% (lines)`；6 个文件低于旧阈值 | 本机 34 套件全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-21 重校准 | 同上，阈值调为 67% / 每文件 25% / 关键模块见上 | `PASS coverage: 69.09% >= threshold 67%`（5309/7684 行） | 见本文件顶部阈值与 `scripts/coverage.js` |
| 2026-12-22 | `test/serve-integration.js` / `test/serve-routes-golden.js` 改为**进程内启动** serve（`server.close()` 正常退出），`NOT_MEASURED_ALLOW` 移除 `lib/serve.js`，新增 `statefile`/`gui-i18n` 套件 | `PASS coverage: 73.84% >= threshold 71% (lines)`（6460/8749 行；40 个受测文件；`lib/serve.js` 82.75%，`lib/statefile.js` 78.96%） | 本机 36 项检查全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 版本 R | mutating 任务隔离、MCP 进度/取消、回收站/还原点/健康/MFT 聚合测试后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 76.70% >= threshold 74% (lines)`（7616/9929 行；40 个受测文件；`lib/restore.js` 85.0%、`lib/health.js` 85.0%、`lib/task-runner.js` 86.9%） | 本机 40 项检查全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 功能版本 | 跨卷重复报告、问题文件、分类小修、CLI 英文输出后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 77.45% >= threshold 75% (lines)`（8122/10487 行；41 套件 / 43 项检查；`lib/i18n.js` 98.56%、`lib/oddities.js` 93.55%、`bin/disk-clean.js` 57.44%） | 本机全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 版本 L | MFT 增量缓存（`lib/usn.js`、`lib/mftcache.js`、`mftscan` 重构、合成 NTFS 镜像套件）后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 78.41% >= threshold 76% (lines)`；每文件 ≥25%，关键模块达标（`lib/mftcache.js` 99.57%、`lib/mftscan.js` 93.22%、`lib/usn.js` 88.78%） | 本机 42 套件 / 44 项检查全绿；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 版本 V3 | 关键模块纳入 `token`/`dedup`/`recyclebin`/`restore`/`audit`/`bin/disk-clean` 后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 78.95% >= threshold 76% (lines); every measured file >= 25% (key modules >= their own threshold)` | 本机全量通过；`coverage/coverage-summary.json` 为原始汇总 |
| 2026-12-22 版本 V13 | 新增**函数覆盖率**指标（V8 `functions[].ranges[0].count > 0`，按函数去重；不改变行覆盖阈值）后 `node scripts/coverage.js --check --quiet` | `PASS coverage: 78.80% >= threshold 76% (lines); functions 80.04% (762/952); every measured file >= 25% (key modules >= their own threshold)` | 本机全量通过；`coverage/coverage-summary.json` 的 `total.functions` / `functions` 为原始汇总 |

> 76% = `floor(78.41) - 2`（沿用"实测最小值向下取整再留 2pp 缓冲"的规则）。旧 81%/67%/71%/74%/75% 不再使用。
> 关键模块阈值为实测值向下取整再留缓冲：serve 82.24→75，statefile 78.96→70，task-runner 86.93→70，mftcache 99.57→90，mftscan 93.22→85，usn 88.78→80；`lib/health.js` 85.0% 已高于每文件 25% 底线（真实 SMART 路径仍需管理员环境，已用可注入执行器覆盖解析/失败/清理分支）。
> 每次运行数值有几个分支的抖动（并发/环境分支）；阈值按最近一次实测校准并留 2pp 缓冲。

## 规则

- 任何阈值变更必须同时在本表追加一行，并附**原始输出**（命令 + 关键行），不能只写结论。
- 全局 76% 对单个未测分支不敏感（2.4pp 余量）；每文件底线与关键模块阈值才是兜住“一个模块整体没测”的那层。
- 注入验证（阈值真的会红）：`npm run coverage:check -- --min-file 99` 必须失败并列出每文件。
- 覆盖率只统计 `lib/`、`bin/`、`scripts/`；`node:internal/*` 与 `node_modules` 不计入分母。

## 未采集文件门禁（2026-12-16）

“未采集”不记 0 分，但也不能从门禁里消失（否则关键模块可能长期绿灯却完全没有数据）：

- `KEY_FILES` 中的模块如果没有采集到数据 → `--check` 失败。
- 其他文件必须在 `scripts/coverage.js` 的 `NOT_MEASURED_ALLOW` 登记原因，否则失败。
- 登记项一旦被实际采集到 → 按“登记过期”失败，避免白名单变成永久借口。

当前登记（4 项）：以子进程运行或人工入口的 `scripts/*`（`bench-scan`、`bump-version`、`check-syntax`、`dev`）。
`lib/serve.js` 已于 2026-12-22 通过进程内 HTTP 套件进入采集（82.75%）并从白名单移除——
旧根因是测试用 `proc.kill()` 硬杀长驻 serve 子进程，Windows 下 V8 来不及 flush 覆盖率；
改为 `require('../lib/serve.js').start()` + `server.close()` 后同一进程自然退出即可采集。
`scripts/mcp-e2e.js` 因 `test/e2e-cleanup.js` 以子进程运行失败路径而进入采集，已按"登记过期"
规则从白名单移除（2026-12-21）；`scripts/coverage.js` 因 `test/safety-gates.js` 直接 require
做算法单测进入采集，同样已移除（2026-12-21）。

## 未解决

- 旧统计器下 2026-12-10 三次校准运行的原始输出已不可恢复，且数值作废；已用修正后的 69.09%（12-21）与 73.84%（12-22）重校准。
- GUI 前端 JS（`gui/web/*.js`）仍不在运行时覆盖率统计范围（V8 只跑 Node 进程）；其正确性由 `test/gui-smoke.js`（资源/API/关键元素/静态锁）与 `test/gui-i18n.js`（双语键一致与硬编码中文门禁）守门，真实浏览器 E2E 仍待下一轮。
- `lib/health.js` 49.7%：`check()` 依赖真实 PowerShell/管理员环境，自动套件只覆盖 `grade`/历史并发与守卫分支。
