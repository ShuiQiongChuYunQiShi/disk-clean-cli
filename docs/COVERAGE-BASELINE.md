# 覆盖率基线

> 阈值不只是一个数字：它必须能追溯到具体运行。本文记录全局阈值、每文件底线与关键模块阈值的依据。

## 当前阈值（2026-12-21，统计器修正后重校准）

| 门禁 | 阈值 | 位置 |
|---|---|---|
| 全局行覆盖率 | 67% | `scripts/coverage.js` 的 `MIN_LINES_PCT` |
| 每文件底线 | 25% | `MIN_FILE_PCT`（`--min-file` 可覆盖，用于注入验证） |
| 关键模块 | `lib/organize.js` 55 / `lib/clean.js` 80 / `lib/guard.js` 90 / `lib/engine-core.js` 70 / `scripts/approval.js` 55 | `KEY_FILES` |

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

> 67% = `floor(69.09) - 2`（沿用"实测最小值向下取整再留 2pp 缓冲"的规则）。旧 81% 不再使用。
> 本次只做了一次重校准运行；后续三次稳定运行后若数值变化，再按下方规则追加记录。

## 规则

- 任何阈值变更必须同时在本表追加一行，并附**原始输出**（命令 + 关键行），不能只写结论。
- 全局 67% 对单个未测分支不敏感（2.1pp 余量约 160 行）；每文件底线与关键模块阈值才是兜住“一个模块整体没测”的那层。
- 注入验证（阈值真的会红）：`npm run coverage:check -- --min-file 99` 必须失败并列出每文件。
- 覆盖率只统计 `lib/`、`bin/`、`scripts/`；`node:internal/*` 与 `node_modules` 不计入分母。

## 未采集文件门禁（2026-12-16）

“未采集”不记 0 分，但也不能从门禁里消失（否则关键模块可能长期绿灯却完全没有数据）：

- `KEY_FILES` 中的模块如果没有采集到数据 → `--check` 失败。
- 其他文件必须在 `scripts/coverage.js` 的 `NOT_MEASURED_ALLOW` 登记原因，否则失败。
- 登记项一旦被实际采集到 → 按“登记过期”失败，避免白名单变成永久借口。

当前登记（5 项）：`lib/serve.js`（长驻 serve 子进程被测试 kill，V8 无法 flush），以及 4 个
以子进程运行或人工入口的 `scripts/*`（`bench-scan`、`bump-version`、`check-syntax`、`dev`）。
`scripts/mcp-e2e.js` 因 `test/e2e-cleanup.js` 以子进程运行失败路径而进入采集，已按"登记过期"
规则从白名单移除（2026-12-21）；`scripts/coverage.js` 因 `test/safety-gates.js` 直接 require
做算法单测进入采集，同样已移除（2026-12-21）。

注入验证（2026-12-16 实测）：临时把 `lib/serve.js` 加入 `KEY_FILES` 并从白名单删除，`--check` 输出
`FAIL coverage: key module(s) have no coverage data at all: lib/serve.js` 与
`FAIL coverage: file(s) not measured and not registered in NOT_MEASURED_ALLOW: …`，exit 1。

## 未解决

- 旧统计器下 2026-12-10 三次校准运行的原始输出已不可恢复，且数值作废；已用修正后的 69.09% 重校准。
- `lib/serve.js`（617 行有效行）仍未被采集，是当前最大的覆盖率盲区；GUI 前端 JS 不在统计范围。
