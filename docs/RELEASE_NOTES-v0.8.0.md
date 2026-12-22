# disk-clean v0.8.0 发布说明

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-22

> **未单独发布**：v0.8.0 没有对应的 tag 或 GitHub Release（本地与远端均只有 v0.8.1）。
> 它的内容已并入 v0.8.1，于 2026-12-08 发布。本文件保留为当时的变更记录。

> 主题：**把已经发出去的缺陷收回来，并把前端拆成能维护的形状**。
> v0.7.0–v0.7.2 有三个缺陷跟着版本发出去了，两个是 P0；本版一并修复。
> 同时完成 `PLAN-v0.7.md` §3 登记已久的 `gui/web/app.js` 拆分。

---

## 一、三个带着版本发出去的缺陷

### 1. `organize plan` 自 v0.7.0 起 100% 崩溃（P0）

`lib/organize.js` 里 `const BS` 被删掉，但 `plan()` 的两处 dst 拼接仍在引用它。
只要计划非空就抛 `ReferenceError: BS is not defined`，CLI / MCP / GUI 三条入口全部受影响。

测试没抓到，是因为 A11 用的是空计划报告（提前 return），而 organize-safety 只测引擎层。
本版新增 `test/organize-plan.js`，强制走**非空计划**分支。

### 2. 扫描器跟随 NTFS 联接点，用户文件路径被整体错标（P0）

`C:\Documents and Settings`（junction → `C:\Users`）按字母序先被访问并占用 realpath 去重，
真正的 `C:\Users` 随后被判成 cycle 跳过。实测报告里 1422 处文件路径全标成
`C:\Documents and Settings\...`（`C:\Users` 出现 0 次），且该联接点被列为
「可整理的散落目录」标称 304 GB —— 照做会去 rename 系统联接点。

现在 reparse point 一律不进入遍历，单独计入 `skipped.junction`。
新增 `test/junction-guard.js`：真建一个目录联接点，断言数据只统计一次、且路径用真实路径。

### 3. `health` 读写错误永远显示 `undefined`

CLI 读 `d.readErr` / `d.writeErr`，而 `lib/health.js` 产出的是
`readErrCorr/readErrUncorr/writeErrCorr/writeErrUncorr`。字段不存在 → `!== null` 恒真 →
打印 undefined，真正的不可纠正错误计数被吞掉。

另外 `/api/health-check` 等管理员路由每次请求都 spawn 一次 `net session`：
`let adminCache = null` 声明在 `handleApi` 函数体内，缓存从未命中。已提到模块级。

---

## 二、MFT 两阶段扫描

单盘根 + `--suggest` 时，先用 MFT 直读出概览（实测 C 盘 2.9 秒），再照常跑目录遍历
补全 junk / 空目录 / 建议 / 整理候选。概览写进进度文件（`phase: 'mft'`），
CLI 状态行与 GUI 轮询都能立刻看到「空间去哪了」。

这也补上了 `ROADMAP.md` 早已声明但一直缺失的**降级**：非 Windows / 非管理员 / 非 NTFS /
多根 / MFT 抛错 → 静默跳过并写入 `mftSkippedReason`（不静默缺失）。

**诚实说明**：实测同一块 C 盘，MFT 报 291 GB、walk 报 383 GB（差 24%）。根因不是记录遗漏
（文件数只差 5%），而是 MFT 只按扩展名粗分类，而 walk 的 `DIR_CAT_RULES` 按目录语境细分。
因此概览带 `granularity: 'coarse'` 与说明文案，绝不把两份不同粒度的分类并排展示而不加标注。
`--no-mft` 可显式关闭。

---

## 三、MCP 从「命令封装」升级为「决策工具」（12 → 14）

两个只读工具：

| 工具 | 回答的问题 |
|---|---|
| `disk_explain_usage` | 「这 47 GB 是什么、能不能删」——每个类别的占比、代表路径、可释放量、风险等级与建议动作 |
| `disk_safety_check` | 批量判断路径是否可安全操作——判定直接复用 `lib/guard.js`，与实际执行时的闸门完全一致 |

MCP 现在是三个入口里唯一独立的那个（CLI 与 GUI 共用同一个引擎产物），也是三家对标项目
都没有的差异化位置。

---

## 四、安全与分发

- **CodeQL code scanning**（`security-extended` 查询集）：对「会删除用户文件」的工具，
  路径拼接 / 注入类缺陷价值极高，而 `npm audit` 只管依赖、不管自己的代码。
- **依赖审计 + 零运行期依赖断言**：`dependencies` / `peerDependencies` /
  `optionalDependencies` 必须为空 —— README 以此作为产品卖点，没有断言就会静默违约。
- **WinGet manifest**：三件套已生成在 `installer/winget/`，**尚未提交上游 PR**。

---

## 五、GUI 前端拆分（1155 行 → 13 个模块）

| 文件 | 内容 |
|---|---|
| `core.js` | 共享状态 `DC.state`、工具函数、i18n、导航、弹窗 |
| `home-scan.js` | 磁盘选择、扫描、进度、报告头与报告子 Tab |
| `home-report.js` | 清理中心、重复文件、整理建议、两步确认清理 |
| `view-organize/health/dedup/quota/mft/schedule/config/audit.js` | 8 个高级页 |
| `boot.js` | 启动逻辑（最后加载） |

关键约束：**共享状态只有一份**。`lastScanRoots`、`lastDrives`、`selectedDrives`、`modalCb`
此前分散在 5 处读写，拆成多份副本会让跨 Tab 功能静默失效（例如「深度查重」拿到空范围）。
每个模块只挂 `window.DC.*`，加载顺序由 `index.html` 显式决定。

验证：`test/gui-smoke.js` 覆盖全部 15 个静态资源与关键元素；另做了浏览器逐 Tab 冒烟
（8 个高级页 + 4 个报告子 Tab + 中英切换 + 全选磁盘），无运行时错误。

---

## 六、对使用者的影响

| 渠道 | 版本 |
|---|---|
| GitHub Releases | **v0.8.0**（引擎 exe、GUI 安装器、校验和） |
| npm | 本次**未发布**，`disk-clean` 的 npm 最新版仍是 **0.7.1** |

升级建议：如果你在用 GUI 的「整理」功能，v0.7.x 的整理计划是不可用的（会直接崩溃），请升级。

校验下载物：

```powershell
# 与 Release 页的 checksums.txt 对照
Get-FileHash .\disk-clean-win-x64.exe -Algorithm SHA256
.\disk-clean-win-x64.exe build-info   # commit 应等于 v0.8.0 tag 指向的提交
```

---

## 七、对贡献者

- 行覆盖率基线（零新依赖，`npm run coverage`）：**83.75%**，5563 行。
  5 个只被长驻子进程 require 的文件单列在 `notMeasured`，**不计入分母** ——
  「未测量」与「未覆盖」不能混为一谈。
- `test/serve-routes-golden.js`：10 条只读 API 路由的响应形状快照，用来证明
  `handleApi` 拆分是行为零变更的重构。
- `test/all.js` 末尾输出机器可读汇总 `evaluated: N  blocker: N`。
- MCP 工具数与文档一致由 `docs/CAPABILITY-MATRIX.md` 与 `test/capability-matrix.js` 双向守门。
