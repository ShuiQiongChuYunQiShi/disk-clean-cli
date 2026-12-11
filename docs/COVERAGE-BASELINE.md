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

## 未解决

- 三次校准运行的原始输出缺失：无法独立复核 81 的精确来源，只能用当前复跑结果（83.70%）验证它仍然成立。下一次阈值变更必须保存输出。
