# 覆盖率基线

> 阈值不只是一个数字：它必须能追溯到具体运行。本文记录全局阈值、每文件底线与关键模块阈值的依据。

## 当前阈值（2026-12-11）

| 门禁 | 阈值 | 位置 |
|---|---|---|
| 全局行覆盖率 | 81% | `scripts/coverage.js` 的 `MIN_LINES_PCT` |
| 每文件底线 | 30% | `MIN_FILE_PCT`（`--min-file` 可覆盖，用于注入验证） |
| 关键模块 | `lib/organize.js` 85 / `lib/clean.js` 80 / `lib/guard.js` 65 / `lib/engine-core.js` 85 / `scripts/approval.js` 65 | `KEY_FILES` |

## 校准记录

| 日期 | 运行 | 结果 | 证据 |
|---|---|---|---|
| 2026-12-10 | `node scripts/coverage.js`（本地连跑 3 次） | 三次均为 83.70%（4944/5907 行，notMeasured=6，28 套件）→ 取 `floor(83.70) - 2 = 81` | commit `23db3a8` 正文；**三次原始输出未保存（证据缺口）** |
| 2026-12-11 10:00 +08 | wharf `coverage` 链 | 通过 | `logs/sop-audit.jsonl` 的 `2026-12-11T02:00:27Z` |
| 2026-12-11 10:04 +08 | wharf `coverage` 链 | 通过 | `logs/sop-audit.jsonl` 的 `2026-12-11T02:04:05Z` |
| 2026-12-11 | `npm run coverage:check` | `PASS coverage: 83.70% >= threshold 81% (lines); every measured file >= 30%` | commit `13eb201` 的验证；可重跑 |

## 规则

- 任何阈值变更必须同时在本表追加一行，并附**原始输出**（命令 + 关键行），不能只写结论。
- 全局 81% 对单个未测分支不敏感（2.7pp 余量约 159 行）；每文件底线与关键模块阈值才是兜住“一个模块整体没测”的那层。
- 注入验证（阈值真的会红）：`npm run coverage:check -- --min-file 99` 必须失败并列出每文件。
- 覆盖率只统计 `lib/`、`bin/`、`scripts/`；`node:internal/*` 与 `node_modules` 不计入分母。

## 未采集文件门禁（2026-12-16）

“未采集”不记 0 分，但也不能从门禁里消失（否则关键模块可能长期绿灯却完全没有数据）：

- `KEY_FILES` 中的模块如果没有采集到数据 → `--check` 失败。
- 其他文件必须在 `scripts/coverage.js` 的 `NOT_MEASURED_ALLOW` 登记原因，否则失败。
- 登记项一旦被实际采集到 → 按“登记过期”失败，避免白名单变成永久借口。

当前登记：`lib/serve.js`（长驻 serve 子进程被测试 kill，V8 无法 flush），以及 5 个以子进程运行或人工入口的 `scripts/*`（`bench-scan`、`bump-version`、`check-syntax`、`coverage`、`dev`）。`scripts/mcp-e2e.js` 因 `test/e2e-cleanup.js` 以子进程运行失败路径而进入采集，已按"登记过期"规则从白名单移除（2026-12-21）。

注入验证（2026-12-16 实测）：临时把 `lib/serve.js` 加入 `KEY_FILES` 并从白名单删除，`--check` 输出
`FAIL coverage: key module(s) have no coverage data at all: lib/serve.js` 与
`FAIL coverage: file(s) not measured and not registered in NOT_MEASURED_ALLOW: …`，exit 1。

## 未解决

- 三次校准运行的原始输出缺失：无法独立复核 81 的精确来源，只能用当前复跑结果（83.70%）验证它仍然成立。下一次阈值变更必须保存输出。
