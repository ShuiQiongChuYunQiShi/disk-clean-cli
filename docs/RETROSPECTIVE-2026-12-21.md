# disk-clean-cli 综合复盘与整改（2026-12-21）

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-22

> 范围：最近 30 次提交（`1b4d678`..`452b867`）+ 架构 / 代码 / 产品 / 功能 UI / 交互五维 +
> 技术债 / 文档债 / 固化缺口 / 未改进项；随后按 P0/P1/P2 执行可闭环整改并验证。
> 标注约定：**[事实]** 本轮直接实测或可复现命令/文件可证 ｜ **[推断]** 基于事实的判断 ｜
> **[建议]** 行动意见。未验证项集中在第十节，不当作事实使用。
> 本轮红线：未执行任何发布/审批/推送/真实数据操作；未改动 `lib/guard.js` 安全规则、
> `scripts/approval.js` 与发布门禁来绕过检查。

---

## 一、执行摘要

1. **[事实]** 基线：`master` HEAD `452b867`（2026-12-16），全仓 143 次提交；最近 30 次为
   `1b4d678`（12-08）→ `452b867`（12-16），其中 12-16（v0.9.0 提交后）有 11 条整改提交。
   `origin/master` 停在 `181fbf4`，本地领先 11 个提交；无 `v0.9.0` tag，最新 tag `v0.8.1`；
   `package.json` 0.9.0；npm 最新 0.7.1。
2. **[事实]** 基线验证：`npm run check` 通过（85 文件）；`node test/all.js` 31/31；
   `npm run coverage:check` 通过（84.10% ≥ 81%，每文件 ≥ 30%，关键模块达标）。
   本轮新增 2 个测试套件后为 33/33（31 套件 + 2 个 T1 自检）。
3. **[事实]** 产品/发布实质问题：`README` 中英文都声称可从 Releases 的 exe 获取 v0.9.0
   能力，但最新 Release 是 v0.8.1、v0.9.0 连 tag 都没有（读者会拿到旧版）；已修正并加门禁。
4. **[事实]** 文档自相矛盾：`CAPABILITY-MATRIX` §2 写“GUI 没有报告历史”，而 §1 已有
   `/api/reports`、§3 已记“已修”；§1「系统还原点」GUI 列漏写实际存在的 `/api/clean`、
   `/api/organize`；「相似图片」GUI 为 `—` 却未在 §2/§3 说明。已修正并加两条机械门禁。
5. **[事实]** 遗留测试隔离缺陷：`scripts/mcp-e2e.js` 失败时 `.catch` 的 `process.exit(1)`
   跳过 Promise `.finally`，会残留 `.dsk-e2e-*`（仓库根现存 `.dsk-e2e-ZWRvu3`，12-16 18:33）
   与 `dsk-e2e-home-*`；已把清理挂到 `process.on('exit')` 并新增注入验证测试。
6. **[事实]** 固化缺口：`.ps1` 全 ASCII 铁律只存在于 `dev verify`（不在 `test/all.js`/CI），
   12-16 `f83bb42` 往两个 `.ps1` 写入中文导致 PS 5.1 解析失败、次日才修；`mcp-e2e` 也不在 CI
   （v0.9.0 token 契约变更长期未被发现）。本轮把 ASCII 检查纳入测试套件、把 MCP E2E 加进 CI。
7. **[事实]** 代码边界加固（本轮顺带发现并修）：`lib/mcp/server.js` stdin 关闭时直接退出，
   会抢在已入队的 `tools/call` 之前（响应丢失/可能打断清理）；`lib/audit.js` 的 `writeJson`
   非原子写，而 dedup-map 现在每组硬链接后落盘，半截 JSON 会静默丢掉全部回滚记录。
   均已修复并做注入验证。
8. **[事实]** 文档版本记录缺口：12-16 的 11 个提交未进入 `CHANGELOG.md` 与
   `docs/RELEASE_NOTES-v0.9.0.md`；`docs/release-guide-v0.9.0.md` 生成于 10:37Z，只覆盖 23 个
   提交（当时 HEAD），实际 `v0.8.1..HEAD` 已有 32 个提交。已补 `[Unreleased]`/发布说明追加节，
   并在最终提交后重新生成 release guide。
9. **[推断]** 当前瓶颈仍不是功能广度而是“发布与被采用”：核心能力（硬链接合并、MFT、
   整理、安全先验）已在，但 v0.9.0 未发布、npm 停在 0.7.1、WinGet PR/截图/attestation/签名
   均未做；同时 12-16 后的整改说明“写完即发布”的流程风险（先补齐文档与门禁再发布更稳）。
10. **[建议]** 人工决策项：① 是否把 `[Unreleased]` 并入 v0.9.0 后发布，或按版本规则发 0.9.1；
    ② 刷新已 401 的 `GH_TOKEN`/`NPM_TOKEN` 由人执行发布；③ 之后按 DIRECTION-REVIEW 推进
    分发（WinGet PR、截图、attestation）与 GUI 相似图片视图。

---

## 二、基线事实

### 2.1 仓库与同步状态（2026-12-21 实测）

| 项 | 实测值 | 命令 / 证据 |
|---|---|---|
| 分支 / HEAD（本次开始时） | `master` / `452b867`（2026-12-16，`fix(build): keep build-installer.ps1 ASCII-only`） | `git log --oneline -5` |
| 全仓提交数 | 143 | `git rev-list --count HEAD` |
| 最近 30 提交范围 | `1b4d678`（2026-12-08）.. `452b867`（2026-12-16） | `git log -30 --oneline --date=short` |
| 领先远端 | 11 个提交（`origin/master` = `181fbf4`） | `git log --oneline origin/master..HEAD` |
| tag | 最高 `v0.8.1`；无 `v0.9.0` | `git tag -l` |
| 版本号 | `package.json` 0.9.0；`lib/version.js` 0.9.0（9 个版本源一致） | `dev.js doctor` / `test/version-consistency.js` |
| 工作区（开始时） | 干净 | `git status --short` |

### 2.2 测试与检查（开始时实测）

```text
> npm run check
PASS syntax check: 85 files

> node test/all.js
==== SUMMARY: 31/31 passed ====
evaluated: 31  blocker: 0

> npm run coverage:check
PASS coverage: 84.10% >= threshold 81% (lines); every measured file >= 30% (key modules >= their own threshold)
```

- **[事实]** `docs/COVERAGE-BASELINE.md:45` 仍记：三次校准运行原始输出缺失，81 的精确来源
  不能独立复核；本轮复跑只能证明当前 84.10% 仍高于阈值，不能补回历史原始输出。
- **[事实]** 本轮整改后：`npm run check` 87 文件；`node test/all.js` 33/33（新增
  `test/e2e-cleanup.js`、`test/ps1-ascii.js`）；`npm run coverage:check` 复跑 84.11%
  （≥ 81%）；因新测试以子进程运行 `scripts/mcp-e2e.js` 使其进入采集，`NOT_MEASURED_ALLOW`
  的过期条目被既有门禁拦下并已移除。
- **[事实]** 环境（`node scripts/dev.js doctor`，2026-12-21）：Node v22.21.1、esbuild/postject/
  .NET 10.0.403/Inno Setup/gh 均就绪；`GH_TOKEN` HTTP 401（凭据文件）、`NPM_TOKEN` 401（环境变量）；
  GitHub Release 最新 v0.8.1（v0.9.0 未发布）；npm 最新 0.7.1（落后于 v0.9.0）；
  发布审批目录有 2 份记录；git 仅代理可用。
- **[事实]** `npm view disk-clean version` → `0.7.1`（与 doctor 一致）。

### 2.3 已知线索核实结果

| # | 线索 | 核实 | 结论 |
|---|---|---|---|
| 1 | 12-16 的 11 个提交未进入 CHANGELOG / RELEASE_NOTES | `git log -1 -- CHANGELOG.md` 与 `-- docs/RELEASE_NOTES-v0.9.0.md` 均为 `181fbf4`（12-12） | **属实**，本轮已补 |
| 2 | 本地领先 11 提交、无 v0.9.0 tag | §2.1 | **属实**；push 仍需人工确认 |
| 3 | CAPABILITY-MATRIX §2 与 §3 自相矛盾；相似图片 GUI 无理由 | `docs/CAPABILITY-MATRIX.md`（改前 §2 第 5 行 vs §1 `/api/reports`） | **属实**；另查出系统还原点 GUI 列漏写，本轮已修并加门禁 |
| 4 | README.zh-CN:342 指向 ROADMAP §18 后继章节 | 改前 `README.zh-CN.md:342` 与 `README.md:342` 均如此；ROADMAP 文首声明为历史 | **属实**，本轮已修并加门禁 |
| 5 | ROADMAP:200 未完成 health 摘要 | `ROADMAP.md:200` 仍为“未完成” | **属实**，属历史未完成项（见 §8） |
| 6 | 仓库根被忽略的 `.dsk-e2e-ZWRvu3/` | `scripts/mcp-e2e.js:33` 的 `makeTree()`；目录形状与生成树一致；时间 12-16 18:33 | **属实**；失败路径不清理是根因，已修脚本并新增测试；现存目录未删除（删除需确认） |
| 7 | COVERAGE-BASELINE 未解决项 | `docs/COVERAGE-BASELINE.md:43-45` | **属实**，仍为证据缺口（见 §10） |
| 8 | DIRECTION-REVIEW 未落地项 | 详见 §8 | **属实**（多数未做/部分） |
| 9 | 12-16 复盘无书面报告 | 仓库无对应文件；本次新建本报告 | **属实**，本报告补齐 |
| 10 | 全仓无 TODO/FIXME/HACK | `grep -rnE 'TODO|FIXME|HACK' lib bin scripts gui/shell installer` 无命中（docs 一句 “XXX” 是文案） | **属实**；债只能主动挖掘，见 §5–§8 |

---

## 三、最近 30 次提交复盘表

> 区间：`1b4d678..452b867`（30 条）。证据列依据提交说明与仓库内现有测试/文档；标注“本轮未独立复跑”
> 的注入声明来自提交正文，本轮仅对当前 HEAD 全量套件与新增用例做了独立复跑。表中
> “文档同步”指该提交是否同步了 CHANGELOG / RELEASE_NOTES / 文档。

| commit | 主题 | 验证证据 | 遗留问题 | 文档同步 |
|---|---|---|---|---|
| `1b4d678` | fix: address prism review findings（审批 artifact 必须存在、dedup 风险分级、RunNative 引号转义） | `approval-gate` 28 项断言（提交说明；本轮未独立复跑） | wharf 前缀匹配限制仍在（已在 WHARF-APPROVAL 记录） | 未单列 CHANGELOG（随 v0.9.0 区间） |
| `940174d` | test(gates): 统一语法检查 + 配置悬空引用门禁 | 提交说明：损坏 workflow 引用 / gui/web 文件各使门禁 exit 1（未复跑）；`repo-refs.js` 在套件中 | 无 | README 计数、docs 注释同步 |
| `e914ce2` | test(release): 窄 PATH 下证明发布脚本可运行（`-EnvCheck`） | 提交说明：删 PATH 注入行套件失败（未复跑）；`release-env.js` 在套件中 | 仅覆盖 `-EnvCheck` 早退路径，真实发布仍待发布时验证 | PLAYBOOK/README 同步 |
| `b8abfaf` | test(coverage): 行覆盖率阈值成为可执行门禁 | 提交说明：83.70% 通过、`--min 99` exit 1（未复跑） | 80% 为初估，后由 `23db3a8` 校准到 81 | PLAYBOOK 同步 |
| `40d3e33` | docs: 关闭已知漂移并锁住扫描范围声明 | 提交说明：恢复旧 `—` 行使 capability-matrix 失败（未复跑）；行为断言在套件中 | 散文矛盾未盖全（GUI 报告历史等本轮才修） | README/ROADMAP/CAPABILITY-MATRIX/AGENTS 同步 |
| `5e64685` | test: category-coverage 显式断言仓库路径假设 | 提交说明：TEMP worktree 报可行动错误（未复跑） | 无 | PLAYBOOK 规则 43 |
| `23db3a8` | test(coverage): 三次运行校准阈值 81 | 提交说明：三次 83.70%（原始输出未保存） | 原始输出缺失成为证据缺口 | 后续 `fe4be4b` 记录进 COVERAGE-BASELINE |
| `35a0fd1` | fix(release): 恢复审批门禁参数（P0 回归） | 提交说明：重新粘连使两套件失败，恢复后 29/29（未复跑）；`release-gate-args.js` 在套件中 | 无 | README 计数同步 |
| `13eb201` | test(coverage): 每文件底线 + CI 运行 + capability-matrix 正则自检 | 提交说明：`--min-file 99` 失败、改写条件使 capability-matrix 失败（未复跑） | 无 | 无 |
| `8859502` | docs(wharf): 风险表与 manifest 对齐并加门禁 | 提交说明：dedup 改回 write 套件失败（未复跑）；`wharf-doc-consistency.js` 在套件中 | 无 | WHARF-APPROVAL/README 同步 |
| `29092a8` | fix(dev): 版本 bump 成为受检发布事件 + wharf EnvCheck | 提交说明：doctor 标签告警手动验证；EV-20261211-003 | doctor 只比较 Release 与版本 → 后由 `5450b66` 分渠道修 | PLAYBOOK 同步 |
| `fe4be4b` | docs: 记录覆盖率基线 + 校验 winget checksum | 提交说明：check/30 套件/coverage 通过（本轮基线已复跑同类检查） | 三次校准原始输出缺失未解决 | 新建 COVERAGE-BASELINE；winget README 同步 |
| `e289f81` | docs: 方向复盘（竞品、MCP 生态、下一步） | 文档内列出事实来源与未验证项 | 方向建议多数未落地（§8） | 新建 DIRECTION-REVIEW（docs/README 后登记） |
| `789cdf8` | feat(mcp): disk_clean 两阶段确认 token | 提交说明：禁用 token 检查使 A8 失败（未复跑）；`mcp-protocol.js` 在套件中 | 仅 disk_clean；后续 `8f63fff` 扩展到 organize/dedup | README/CAPABILITY-MATRIX 同步 |
| `8f63fff` | feat(mcp): organize/dedup token 化 + report 分页 | 提交说明：禁用 organize token 检查使 A11 失败（未复跑） | 无（P2 边界由 `a17cbf0` 继续收口） | 工具描述/README 部分同步 |
| `fda428e` | fix(scan): MFT 预扫可取消 + 可重测基准 | 提交说明：删除取消检查使 `mft-twophase` 失败（未复跑）；bench 脚本在库中 | 同机竞品性能对比未做 | 由 181fbf4 补 CHANGELOG/发布说明 |
| `d675e86` | feat(similar): 感知哈希相似图片（CLI + MCP） | 提交说明：删除距离检查使 `similar-images` 失败（未复跑）；测试生成 PNG/JPEG fixture | 仅 JPEG/PNG；无 GUI 入口（本轮登记 §3 欠债） | README/CAPABILITY-MATRIX 同步 |
| `569f29e` | chore(ci): pin Actions + zizmor + exports + doctor 新版本提示 + winget 0.8.1 | 提交说明：`uvx zizmor` 0 findings、`winget validate` 通过（本轮未复跑） | WinGet 只更新清单、未提 PR；无 attestation | 部分（CHANGELOG 见 181fbf4） |
| `181fbf4` | release: v0.9.0（版本 bump + CHANGELOG/RELEASE_NOTES/release-guide） | 提交说明：31/31；版本源一致性 | **发布未发生**（无 tag/Release/npm）；之后 11 提交文档未同步；release-guide 只到当时 HEAD | CHANGELOG/发布说明/指南已写（但不含后续 11 提交） |
| `214bf09` | test(e2e): MCP E2E 对齐两阶段 token 契约 | 提交说明：E2E PASS、去 token 必失败（未复跑）；本轮 `e2e-cleanup` 覆盖失败清理 | 失败路径清理缺陷（本轮修）；未进 CI（本轮加） | 无 |
| `5450b66` | fix(dev): doctor 分渠道报告 Release 与 npm | 提交说明：doctor 输出两渠道状态（本轮 `dev.js doctor` 复现同类输出） | 无自动化断言（仅人工输出） | 无 |
| `4d19589` | docs(release): 标注 v0.9.0 已提交待发布 | 文件头状态文字 | 生成时间早于后续 9 个提交，区间/清单过期（本轮重生成） | release-guide 更新 |
| `f192e5a` | fix(gates): 关闭复盘发现的四个盲区（dev verify 语法源、similar 文件根准入、organize rollback 批次摘要、coverage 未采集 fail-closed） | 提交说明：各注入使测试失败、coverage 注入双错（未复跑）；测试在套件中 | `guard.isCloudSyncPath` 大小写归一也在本提交 | COVERAGE-BASELINE 同步 |
| `57fde60` | fix(dedup): 回滚记录逐组持久化 + 真实 keep/size | 提交说明：A6b 模拟崩溃断言记录落盘、移回循环外必红（未复跑）；`mcp-protocol` 在套件中 | 写入走 `audit.writeJson` 非原子（本轮修） | 未进 CHANGELOG/RELEASE_NOTES（本轮补） |
| `de8bc9d` | docs: 修正当前状态声明并加门禁（README/SECURITY/skills/docs-consistency） | 提交说明：改 15→14、加回 app.js 引用使门禁失败（未复跑）；本轮 docs-consistency 通过 | 漏掉 README 的 Releases 能力声明、ROADMAP 指针、PLAYBOOK UAC、矩阵 §2（本轮修） | README/skills/SECURITY/CONTRIBUTING 同步 |
| `5e9687f` | chore: Dependabot 分组 + 每条 CLI 命令风险分级 | 提交说明：移走 similar 使 wharf 新断言失败（未复跑） | 无 | WHARF-APPROVAL/注释同步 |
| `a17cbf0` | fix: 加固复盘发现的 P2 边界（token 清理/上限、报告指纹内容哈希、config set、similar clamp、MFT 取消可测、进度临时文件、parseDrive、process.execPath） | 提交说明：逐项回退使对应测试失败（未复跑）；相关测试在套件中 | 未覆盖 `server.js` close 队列与 `audit.writeJson` 原子性（本轮补） | 未进 CHANGELOG/RELEASE_NOTES（本轮补） |
| `f83bb42` | chore: 构建链与仓库治理 fail closed（installer/bundle/build-sea/CI/docs map/AGENTS） | 提交说明：ci-workflow/build-fingerprint 通过（含无 commit 用例）；本轮全量通过 | 向 `.ps1` 引入中文违反 ASCII 铁律 → 下两提交修复；ASCII 规则未进测试套件 | AGENTS/docs/README 同步 |
| `22bb374` | fix(build): build-sea.ps1 保持全 ASCII（PS 5.1） | 提交说明：英文文本 + 先赋值再比较 | 同类修复还有下一个提交 | 无 |
| `452b867` | fix(build): build-installer.ps1 全 ASCII | 提交说明：英文注释 | 无 | 无 |

**复盘结论**（事实 + 推断）：
- **[事实]** 30 个提交中带“注入验证”描述的占多数，形式上符合 AGENTS 规则；但**证据主要保存在
  commit message 中，本轮无法逐条独立复核**（见 §10）。
- **[推断]** 12-16 的 11 条整改质量整体高（每条修类并带测试），但“文档同步”是系统性薄弱环节：
  11 条无一更新 CHANGELOG/RELEASE_NOTES，`3` 处文档现状声明（README 发布状态、PLAYBOOK UAC、
  MATRIX §2）仍与实现矛盾——说明门禁覆盖不到“散文中的现状声明”。
- **[事实]** 两次 `/tmp` 之外的真实缺陷（PS 1 中文导致解析失败、MCP E2E 失效）都源于
  门禁只在 `dev verify`/本地，不在必跑的 `node test/all.js`/CI。本轮已补齐这两处。

---

## 四、五维复盘

### 4.1 架构侧

**事实**
- 三形态薄壳同源：业务逻辑在 `lib/`（24 个模块），CLI `bin/disk-clean.js:49` 声明 20 个命令；
  MCP `lib/mcp/`（`server.js`、`tools.js` 15 个工具、`token.js` 两阶段 token）；GUI
  `gui/shell` + `lib/serve.js`（`ROUTES` 分发表 `lib/serve.js:515`）+ `gui/web/` 13 个零依赖 JS 模块。
- 安全单一事实源：`lib/guard.js:13` 的 `PROTECTED_SEGMENTS`（16 段）；清理白名单在 `lib/clean.js`；
  版本单一事实源 `lib/version.js`（9 个派生源由 `test/version-consistency.js` 校验）。
- MCP 会话/Token：每连接一个 `session`，token 绑定 tool/action/payload/报告指纹，10 分钟过期、
  成功作废（`lib/mcp/token.js:14-16`），单会话上限 100 条（`token.js:16,57`）。
- 依赖白名单：运行期仅 `jpeg-js`、`pngjs`，CI 在 `.github/workflows/build.yml` 断言；
  `exports` map 在 `package.json` 暴露 `.` / `./rules` / `./guard` / `./mcp/server` / `./mcp/tools`。
- 新增能力流程：`CAPABILITY-MATRIX` §4 给出四步，`test/capability-matrix.js` 双向守门。

**问题（带证据）**
- **[事实]** `lib/mcp/server.js:147-153`：stdin 关闭时原先直接 `process.exit(0)`，不等已入队的
  `tools/call`；慢工具可能丢响应或被半途打断。**本轮已修**（先等 `queue` 再退出，新增
  `test/mcp-protocol.js` B2 注入验证）。
- **[事实]** `lib/audit.js:95` 原 `writeJson` 为裸 `writeFileSync`；`57fde60` 后 dedup-map 每组
  硬链接落盘，半截 JSON 会被 `readJson` 吞成 null 导致回滚记录全丢。**本轮已修**为临时文件+rename
  原子写（`test/safety-gates.js` B3 注入验证）。
- **[事实]** `lib/serve.js` 被 `scripts/coverage.js` 的 `NOT_MEASURED_ALLOW` 豁免（长驻子进程被
  kill 无法 flush，`docs/COVERAGE-BASELINE.md:37`），GUI 服务层是覆盖率盲区。
- **[事实]** GUI 无相似图片端点/视图（`docs/CAPABILITY-MATRIX.md` §3 当前未修复项 1）。
- **[事实]** MCP 无 job id / 流式进度，仍同步 `tools/call`（`RELEASE_NOTES-v0.9.0.md:68`）。
- **[推断]** 状态目录 `~/.disk-clean` 无进程间锁：CLI/GUI/MCP 并发写 `report.json`/`dedup-map.json`
  仍可能互相覆盖（`audit.writeJson` 已原子化解决“半截文件”，但不解决丢更新）。

**影响**：服务层盲区与缺失的并发锁不影响当前安全不变量（guard/dry-run），但会限制后续 GUI
能力扩展与多人/多进程并发使用；相似图片 GUI 缺口是功能矩阵唯一未修项。

**建议**：① 保持 `lib/` 单源原则，补 GUI 视图先加 `/api/similar`；② 为 `lib/serve.js` 增加
子进程端到端覆盖率采集（不走 V8 flush 而用覆盖探针/独立测试）；③ 评估状态目录锁文件或
“最新报告版本号 + CAS”之后再并发写入；④ MCP 流式进度作为协议层独立工作，不在 v0.9.x 混入。

### 4.2 代码侧

**事实**
- `npm run check`（`scripts/check-syntax.js`）发现式检查 85 → 87 个文件；`node test/all.js` 31 → 33 套件全绿。
- 关键不变量有测试：dry-run 默认（`clean-safety`/`mcp-protocol`）、guard 单源（`safety-gates`）、
  硬链接安全（`safety-gates`）、token 两阶段（`mcp-protocol` → 含 no-token/tampered/reuse/跨会话/过期）、
  路径归一化（`canonKey`）、junction 防重复计数（`junction-guard`）。
- 本轮发现并修复的代码缺陷：`scripts/mcp-e2e.js` 失败清理（`process.on('exit')`）；
  `lib/mcp/server.js` close 队列；`lib/audit.js` 原子写。
- 测试自身修复：`test/release-env.js` 不再硬编码 `0.8.1`（改读 `VERSION`）；`test/docs-consistency.js`
  扩展防漂移门禁（发布状态、README 指针、PLAYBOOK asInvoker）；`test/capability-matrix.js` 补
  §2 矛盾与 `—` 解释门禁。
- **错误处理/退出码**：CLI 用法错误给可行动提示（本轮全量测试输出实测 `clean` 缺类型列选项、
  `junk`/`emty-dirs` 给出建议、`scna` 建议 `scan`）。
- **资源**：`scripts/mcp-e2e.js` 的隔离树与临时 HOME 失败路径泄漏（本轮修）；MFT 预扫取消已
  在 `fda428e` 接入并在 `a17cbf0` 抽出可测 `readChunksWithCancel`；scan 的 `dsk-progress` 临时文件
  由 `a17cbf0` 清理。
- **覆盖率盲区**：`NOT_MEASURED_ALLOW` 7 项均有原因（`scripts/coverage.js:64-72`）；`lib/serve.js`
  是最重要的未采集模块；关键模块阈值（organize 85 / clean 80 / guard 65 / engine-core 85 /
  approval 65）合理但 guard 65 偏低（安全规则变更必须人审，靠测试补不易）。

**问题（带证据）**
- **[事实]** 测试覆盖率通过但存在结构盲区：`lib/serve.js` 未采集；`test/safety-gates.js` B3 旧
  断言只检查 `engine-core.js` 文本并手写文件，未验证 `audit.writeJson`（本轮补）。
- **[事实]** `scripts/mcp-e2e.js` 失败清理缺陷（见架构侧）；`.dsk-e2e-ZWRvu3` 证明真实发生。
- **[事实]** `test/release-env.js:30` 旧硬编码版本 `0.8.1`（不影响断言，但属于版本漂移来源；已修）。
- **[推断]** `lib/dedup.js` 的 `hardlinkGroupsPersisting` 每组 read+write 全量 dedup-map，组数很大时
  O(n²) I/O；当前有 5000 条上限，实际影响有限，但可作为后续优化点。
- **[事实]** 无 TODO/FIXME/HACK 标记（§2.3 #10），问题全部靠主动审计发现——已列入固化缺口。

**影响**：已修缺陷直接影响测试/清理中断安全与回滚可靠性；剩余问题多为性能与覆盖度。

**建议**：① 给 `lib/serve.js` 建独立子进程覆盖方案；② 为 dedup-map 大组场景做批量写或分段；
③ 保持“注入验证”作为新门禁默认要求（本轮 5 处注入均有记录，见 §9）。

### 4.3 产品侧

**事实**
- 定位（`docs/DIRECTION-REVIEW-2026-12-12.md`）：护城河来自 Windows 深度（硬链接合并、MFT、
  目录整理+快捷方式、安全设计密度），不是 MCP 本身；MCP 赛道已有多个 0–2 star 的新秀。
- 发布状态（2026-12-21 实测）：`package.json`/`lib/version.js` 0.9.0；无 v0.9.0 tag/Release；
  最新 Release v0.8.1；npm 最新 0.7.1；`GH_TOKEN`/`NPM_TOKEN` 均 401；本地领先 origin 11 提交。
- 安全承诺：dry-run 默认、受保护路径/云同步/扫描根归属单源、MCP 两阶段 token、审计日志、
  回收站恢复、回滚；本轮未触碰 `lib/guard.js` / `approval.js` / 发布门禁。
- 文档入口：README 中英均修正了“Releases 提供 v0.9.0 能力”的错误说法，并指向 DIRECTION-REVIEW；
  docs/README.md 文档地图新增本报告；`AGENTS.md` 与 `skills/release-sop` 日期/状态更新至 2026-12-21。

**问题（带证据）**
- **[事实]** 发布状态与文档曾不一致：README 原文诱导用户去 v0.8.1 的 Release 找 v0.9.0 能力
  （已修 + 门禁）；CHANGELOG/RELEASE_NOTES 落后 11 提交（已补）；release-guide 区间过期（本轮重生成）。
- **[事实]** 采用瓶颈仍在：仓库 2 star / 0 fork（DIRECTION-REVIEW 2026-12-12 数据，本轮未复核）、
  无截图/GIF、无 WinGet PR、无 build attestation、无代码签名。
- **[事实]** `docs/COVERAGE-BASELINE.md:45` 证据缺口仍未解决。
- **[推断]** 在发布凭据失效且未打 tag 的情况下，当前最该做的是“完成一次可信发布”，而不是继续堆功能。

**建议**：① 人工决定 0.9.0 合并发布或 0.9.1，并刷新 token；② 发布后回填 release-guide；
③ 同步做 WinGet PR、README 截图/GIF、attestation（DIRECTION-REVIEW P0 第 3 项）。

### 4.4 功能 / UI 侧

**事实**
- 能力矩阵（`docs/CAPABILITY-MATRIX.md`）当前 27 条能力 × CLI/MCP/GUI；`test/capability-matrix.js`
  实测 20 个 CLI 命令、15 个 MCP 工具、18 个 GUI 端点均已登记；§3 当前 1 项未修复欠债：
  GUI 没有相似图片检测。
- GUI 结构：`gui/web/index.html` 加载 13 个 JS 模块；主页 + 8 个高级 Tab（organize/health/
  dedup/quota/mft/schedule/config/audit）；双语 i18n；清理/整理走预览→确认弹窗，清理确认框默认
  勾选“创建系统还原点”（`gui/web/home-report.js:136`）；GUI 支持 `/api/reports` 报告历史。
- Windows 集成：manifest `asInvoker`（按需提权；MFT/SMART/配额缺权限明确提示）；
  C# 壳选空闲回环端口 + Guid token，关闭时 KillEngine；安装器检查 .NET 8 Desktop Runtime /
  WebView2（`installer/disk-clean-ui.iss`，本轮未实跑构建）。
- 能力不对称（有理由）：MCP 无定时扫描/快捷方式修复/系统还原点/扫描进度；CLI/GUI 无决策级
  `disk_explain_usage`/`disk_safety_check`；`build-info`/`doctor`/`mcp`/`serve` 仅 CLI（§2 已逐条解释）。
- 系统还原点 GUI 列已修正为 `/api/clean`、`/api/organize`（代码 `lib/serve.js:294,318` 接收
  `restorePoint`，`gui/web/home-report.js:136,293` 透传）。

**问题（带证据）**
- **[事实]** 矩阵旧文两处错误：GUI 报告历史写成“没有”；系统还原点 GUI 列写成 `—`（实际代码
  支持）；相似图片 GUI `—` 无说明。本轮全部修正并加机械门禁（§2 反向矛盾检查 + `—` 解释检查）。
- **[事实]** GUI 无相似图片视图/端点（§3 未修复项），与 CLI/MCP 不对称。
- **[推断]** 可访问性/高 DPI/键盘导航、空态/错误态/加载态覆盖率未系统验证（无 GUI 自动化深测，
  只有 `gui-smoke.js` 静态资源与基础烟测）。
- **[推断]** 安装器/升级/卸载未在本轮实跑（.NET/Inno 已安装，但未构建安装包）；无自动更新提示
  以外的更新机制，属已知限制。

**建议**：① 下轮补 `/api/similar` + GUI Tab（同步删 §3 欠债）；② 做一次真实 GUI 构建 +
静默安装验收并记录证据；③ 增加截图与可访问性核对清单。

### 4.5 交互侧

**事实**
- CLI：中文输出为主，含可行动错误建议（实测 `scna` → 建议 `scan`，`junk` → `junk-temp`）；
  `--help` 列出命令与 `--restore-point` 等选项（`bin/disk-clean.js:915`）；多根扫描需 `--yes`
  （能力矩阵行为断言守着）；`report --history` 看归档。
- MCP：工具描述写清 dry-run + token 契约与下一步 `next`；错误返回 `fail(msg, hint)`；
  `disk_report` 数组 section 支持 `offset` 并返回 `total`/`nextOffset`；协议版本 `2024-11-05`
  （`lib/mcp/server.js:10`）；工具调用串行排队避免引擎状态竞争。
- GUI：清理/整理双确认（预览→确认执行），清理默认勾选系统还原点；坏响应 toast 错误提示；
  设置/审计/回收站等页有读取失败提示。
- 跨入口语义：CLI 与 MCP 共用 `lib/clean.js` 白名单与 `lib/guard.js`；MCP 多一层 token；
  GUI 默认 dryRun `true`（`lib/serve.js` 各 API），wharf 风险表把 dedup 保守列为 destructive。

**问题（带证据）**
- **[事实]** MCP 无流式进度/job id，长扫描只能等待同步返回（已知限制）。
- **[事实]** stdin 关闭时 server 直接退出曾可能丢失最后响应/打断在途工具（本轮修，B2 测试）。
- **[推断]** CLI 仍以中文输出为主、英文仅报告结构标签（README 已诚实声明），对英文用户仍是
  采用摩擦；属于 DIRECTION-REVIEW P2 第 9 项。
- **[推断]** 致命操作防护总体好（dry-run、token、回收站、回滚、确认弹窗），但“清理不可回滚”
  的 recycle-bin 清空仍靠文案提示，没有二次输入/额外确认；可评估是否在 GUI 加显式确认词。

**建议**：① MCP 协议层规划 job id/流式进度（独立版本）；② 给空回收站加更醒目的不可恢复确认；
③ 若要面向英文市场，做真正的 CLI 英文输出或明确放弃（二选一写入路线图）。

---

## 五、技术债清单

| ID | 等级 | 证据 | 影响 | 修复建议 | 验收 |
|---|---|---|---|---|---|
| T-01 | P1 | `scripts/mcp-e2e.js` 旧 `.catch` 的 `process.exit(1)` 跳过 `.finally`；仓库根 `.dsk-e2e-ZWRvu3`（12-16） | 失败 E2E 残留隔离树与临时 HOME，污染工作区/CI | 已修：清理挂 `process.on('exit')`；新增 `test/e2e-cleanup.js` | 测试通过；去掉 exit 钩子必红（已验证） |
| T-02 | P1 | README.md:24 / README.zh-CN.md:20 旧文称 Releases exe 提供 v0.9.0 能力；实际最新 Release v0.8.1 | 用户下载到旧版，误解当前能力 | 已修文案；`docs-consistency` C4 门禁 | 恢复旧文必红（已验证） |
| T-03 | P1 | `docs/CAPABILITY-MATRIX.md` §2 与 §1/§3 矛盾；系统还原点 GUI 漏写；相似图片 GUI 无解释 | 文档误导安装/决策 | 已修文档；`capability-matrix` §2 反向检查 + `—` 解释检查 | 注入旧行/删欠债必红（已验证） |
| T-04 | P1 | README 两语言 Roadmap 段落指向 ROADMAP §18 后继章节（不存在） | 读者找不到后续方向 | 已改为指向 DIRECTION-REVIEW；`docs-consistency` 断言 | 恢复旧指针必红（已配门禁） |
| T-05 | P1 | `CHANGELOG.md` / `docs/RELEASE_NOTES-v0.9.0.md` 最后修改停在 `181fbf4`（12-12），12-16 有 11 提交 | 发布记录与实际不符 | 已补 `[Unreleased]` 与发布说明“发布前追加整改”节 | 文档存在对应条目；全量测试通过 |
| T-06 | P1 | `.ps1` ASCII 铁律只在 `scripts/dev.js:365`（`dev verify`），不在 `test/all.js`/CI；`f83bb42` 引入中文致 PS 5.1 解析失败 | 提交前门禁抓不到，破坏构建脚本 | 已新增 `test/ps1-ascii.js` 并注册进套件（CI 跑 `node test/all.js`） | 临时放入非 ASCII `.ps1` 必红（已验证） |
| T-07 | P1 | `mcp-e2e` 不在 CI（仅 `dev verify`）；v0.9.0 token 契约变更因此长期未被发现 | 协议契约漂移无门禁 | 已加 CI 步骤 `MCP E2E (source form)`（build.yml:98） | CI 配置含步骤；`ci-workflow` 结构测试通过 |
| T-08 | P1 | `lib/mcp/server.js:147` 旧 close 直接退出 | stdin 关闭时丢响应/打断在执行操作 | 已修：等 `queue` 再退出；`mcp-protocol` B2 | 换回直接退出必红（已验证） |
| T-09 | P1 | `lib/audit.js:95` 旧 writeJson 非原子；dedup-map 每组落盘（`57fde60`） | 崩溃留半截 JSON → 回滚记录全丢 | 已修：临时文件 + rename；`safety-gates` B3 | 换回裸写必红（已验证） |
| T-10 | P2 | `docs/release-guide-v0.9.0.md:16` “共 23 个提交”，实际 `v0.8.1..HEAD` 已 32（本轮后更多） | 发布指南区间与清单过期 | 最终提交后 `dev.js release-guide --force` 重生成并补状态头 | 区间计数与 `git rev-list --count v0.8.1..HEAD` 一致（生成时） |
| T-11 | P2 | `test/release-env.js:30` 硬编码 `0.8.1` | 版本漂移隐患 | 已修：读 `lib/version.js` 的 `VERSION` | `test/release-env.js` 通过 |
| T-12 | P2 | `lib/serve.js` 在 `NOT_MEASURED_ALLOW`（`scripts/coverage.js:65`） | GUI 服务层覆盖率盲区 | 后续加独立覆盖采集；短期保持人工/集成测试 | 覆盖率报告出现 `lib/serve.js` 数据且 gate 通过 |
| T-13 | P2 | `docs/RELEASE-PLAYBOOK.md:140,268,276` 旧文写 `requireAdministrator`/UAC 提权/8 个工具 | 与 asInvoker 现状矛盾 | 已修；`docs-consistency` FORBIDDEN_CLAIMS 新增 | 写回旧表述必红（已验证） |
| T-14 | P2 | `lib/dedup.js:385` 每组 `appendDedupEntries` 读+写全量 map | 组数大时 O(n²) I/O | 可改批量/分段；当前 5000 条上限下影响有限 | 基准测试前后对比；回归通过 |
| T-15 | P2 | `ROADMAP.md:200` health 摘要未完成 | 规划项长期欠账 | 记录为未做；如要做需明确验收 | 文档状态更新或能力实现 |
| T-16 | P2 | `.dsk-e2e-ZWRvu3/` 残留（ignored） | 工作区卫生 | 清理动作需确认；新失败不再产生 | 目录不存在（人工确认后执行） |
| T-17 | P2 | 无代码签名 / attestation / WinGet PR / 截图 | 信任与分发缺口 | 见 §8/§9（需人工/外部账号） | 发布资产带 attestation、winget 提交记录、README 截图 |
| T-18 | P2 | `lib/mcp/server.js` 协议仍是同步、无 job id/流式 | 长扫描体验 | 独立协议层版本设计 | 客户端可轮询 job/收到进度通知 |

---

## 六、文档债清单

| ID | 等级 | 证据 | 影响 | 修复建议 | 验收 |
|---|---|---|---|---|---|
| D-01 | P1 | README 两语言（旧 :24 / :136-137）声称 Releases exe 提供 v0.9.0 能力；最新 Release v0.8.1 | 用户预期错误 | 已修；docs-consistency C4 | 注入旧文必红 |
| D-02 | P1 | README 两语言 :342 指向 ROADMAP §18 | 死指针 | 已修指向 DIRECTION-REVIEW；C4 断言 | 注入旧指针必红 |
| D-03 | P1 | CAPABILITY-MATRIX §2 “GUI 没有报告历史”、§1 系统还原点 GUI `—`、相似图片无说明 | 文档自相矛盾 | 已修；新增两条矩阵门禁 | 注入必红 |
| D-04 | P1 | CHANGELOG/RELEASE_NOTES 缺 12-16 的 11 提交 | 版本记录不完整 | 已补 `[Unreleased]` / 发布说明追加节 | 文档含对应条目 |
| D-05 | P1 | `RELEASE-PLAYBOOK` UAC/requireAdministrator/8 工具旧文 | 与 asInvoker 现状矛盾 | 已修；FORBIDDEN_CLAIMS 门禁 | 注入必红 |
| D-06 | P2 | `release-guide-v0.9.0.md:16` 23 提交过期 | 发布清单不全 | 重生成并补“待发布（2026-12-21）”状态头 | 清单覆盖至当前 HEAD |
| D-07 | P2 | `docs/README.md:36` 与 `AGENTS.md:12` / `skills/release-sop:57` 日期停在 12-16 | 状态时效 | 已更新至 2026-12-21 | 全仓 grep 状态日期 |
| D-08 | P2 | `docs/COVERAGE-BASELINE.md:45` 三次校准原始输出缺失 | 81% 无法独立复核 | 保留“未解决”；CI artifact 已持久化摘要（build.yml） | 下次阈值变更附原始输出 |
| D-09 | P2 | `docs/README.md` 未登记 12-16 复盘产物（当时无文件） | 文档地图缺口 | 本轮新增本报告并登记进 docs/README 现行表 | 文档地图含本报告 |
| D-10 | P2 | `docs/DIRECTION-REVIEW-2026-12-12.md:125` 仍写“14 个工具”（历史快照，合理） | 读者若当现状会误解 | 文档地图已标为快照；可加一句“v0.9.0 起 15 个”但会破坏快照性质，保留现状 + 地图说明 | 文档地图状态标注即可 |
| D-11 | P2 | `README.md` 与 `README.zh-CN.md` 工具/依赖/受保护段等由 docs-consistency 守门，已通过 | — | 保持现状 | `docs-consistency` 通过 |

---

## 七、固化缺口清单

| 规则 / 教训 | 现有门禁 | 缺口 | 建议门禁（本轮） | 注入验证方法 |
|---|---|---|---|---|
| `.ps1` 必须全 ASCII（铁律 28；12-16 两次违反） | `scripts/dev.js:365`（仅 `dev verify`） | 不在 `node test/all.js` / CI | **已加** `test/ps1-ascii.js` 并注册进 `test/all.js`（CI 自动跑） | 新建含中文的 `.ps1` → 测试 exit 1（已验证） |
| MCP 两阶段 token 契约不变 | `test/mcp-protocol.js`（token 单元） | `mcp-e2e` 仅在本地 `dev verify` | **已加** CI 步骤 `node scripts/mcp-e2e.js`（build.yml:98） | 删 dry-run token / 回退契约 → CI 步骤失败（与现有 e2e 负例一致） |
| 失败路径也要清理隔离目录 | 无 | `mcp-e2e` `.catch` 的 `process.exit` 跳过 `.finally` | **已加** `test/e2e-cleanup.js` + `process.on('exit')` | 去掉 exit 钩子 → 测试报残留 `.dsk-e2e-*`（已验证） |
| 文档“当前状态”不得与发布事实矛盾 | `docs-consistency`（计数/依赖/死链/旧名） | 未覆盖“Releases 是否提供当前版本”与 ROADMAP 指针 | **已加** `docs-consistency` C4（基于 release-guide 头部“待发布”） | 恢复旧 README 句子 → 测试失败（已验证） |
| 能力矩阵散文不得与矩阵/实现矛盾；`—` 必须解释 | `capability-matrix`（入口名双向 + 1 条行为断言） | §2 散文矛盾、空单元格无理由 | **已加** §2 反向检查 + `—` 解释检查 + §3 欠债登记 | 恢复“GUI 没有报告历史”/删相似图片说明 → 测试失败（已验证） |
| 现行文档不得保留旧架构结论 | `docs-consistency` FORBIDDEN_CLAIMS | 只覆盖 app.js/windowClear，漏 requireAdministrator/UAC | **已加** PLAYBOOK `requireAdministrator|UAC 提权` 禁用 | 恢复旧行 → 测试失败（已验证） |
| 状态 JSON 写入需原子（回滚记录不能因半截文件消失） | `safety-gates` B3（只查 engine-core 文本） | `audit.writeJson`（dedup-map 使用）未覆盖 | **已加** B3 静态+行为断言 | 换回裸 `writeFileSync` → 测试失败（已验证） |
| stdin 关闭不得打断在途 `tools/call` | `mcp-protocol` A13（只查 process.exit 数量） | 未测队列排空 | **已加** B2 慢工具子进程测试 | 换回直接退出 → B2 失败（已验证） |
| 12-16 后 CHANGELOG 未同步 | 无 | 提交后无自动提醒 | **候选（未做）**：`dev.js verify`/docs-consistency 对比“最近一次 CHANGELOG 修改之后的 feat/fix 提交”要求有 `[Unreleased]` 条目（或明确豁免） | 删除 `[Unreleased]` 对应条目 → 门禁失败 |
| release-guide 与实际提交区间一致 | 无 | 生成后继续提交会过期 | **候选（未做）**：`dev.js doctor` 提示 guide 的“共 N 个提交”与 `git rev-list --count v<prev>..HEAD` 不一致（本地 git 可用时） | 手工把计数改错 → doctor 告警 |
| 破坏性操作默认 dry-run、guard 单源、白名单单源 | `clean-safety`/`safety-gates`/`mcp-protocol`/`approval-gate` | 已覆盖 | 保持；新增破坏性入口必须补同类测试（AGENTS 规则） | 逐项禁用检查/回退 guard 规则 → 对应套件红 |
| 测试套件注册完整、真实状态目录隔离 | `docs-consistency` A、`test/all.js` T1 前后快照 | 已覆盖 | 保持 | 写一个未注册 `test/x.js` 或去掉 `_isolate` → 失败 |

---

## 八、未改进项清单

| 来源 | 项 | 状态 | 原因 / 说明 | 建议 |
|---|---|---|---|---|
| DIRECTION-REVIEW P0-1 | MCP 两阶段确认 token + 组织/去重 token 化 + 分页 | 已做（789cdf8/8f63fff；本轮补 GUI/文档边界） | 已验证于 mcp-protocol / E2E；无 job id/流式 | 后续独立协议层规划 |
| DIRECTION-REVIEW P0-2 | MFT 默认化 | 未做 | 仍需显式 `mftscan`；只有 bench 可测（fda428e） | 评估在 NTFS 盘 scan 默认先 MFT 概览并保留“不作清理决策”限制 |
| DIRECTION-REVIEW P0-3 | WinGet PR | 未做（清单更新到 0.8.1 + validate，569f29e） | 需外部账号/人工提交 | 人工发起 PR |
| DIRECTION-REVIEW P0-3 | 截图 / 15 秒 GIF | 未做 | 无素材 | 发布后补 README |
| DIRECTION-REVIEW P0-3 | build attestation | 未做 | 未接 `actions/attest-build-provenance` | CI 增加 attestation（只读构建） |
| DIRECTION-REVIEW P1-4 | 相似图片 | 已做（CLI/MCP）；GUI 未做 | §3 已登记为当前未修复欠债 | 加 `/api/similar` + GUI 视图 |
| DIRECTION-REVIEW P1-5 | 自动更新提示 | 已做只读提示（569f29e；本轮 doctor 仍按渠道显示） | 不做下载器 | 保持 |
| DIRECTION-REVIEW P1-6 | 增量扫描缓存 / 同机性能对比 | 部分（bench 可重测；无缓存/无竞品对照） | 环境相关不纳入 CI | 设可复现基准脚本与样本盘 |
| DIRECTION-REVIEW P1-7 | 跨卷重复报告 | 未做 | 优先级低于发布 | 后续做只读报告 |
| DIRECTION-REVIEW P2-8 | 空文件/坏文件/无效链接小工具 | 未做 | — | 复用 scan 框架 |
| DIRECTION-REVIEW P2-9 | 真正英文 CLI 输出 | 未做（README 已诚实声明限制） | 工作量大 | 明确做/不做并写路线图 |
| DIRECTION-REVIEW P2-10 | SAFETY.md | 部分（SECURITY.md 已加 de8bc9d；无 SAFETY.md） | SECURITY 讲报告渠道，不是安全模型文档 | 从 CAPABILITY/PLAYBOOK 汇总 SAFETY.md |
| DIRECTION-REVIEW 其他 | MCP job id/流式进度 | 未做 | 协议同步 `tools/call` | 独立设计 |
| DIRECTION-REVIEW 其他 | 无代码签名 | 未做 | 需证书/发布流程 | 人工决定 |
| COVERAGE-BASELINE 未解决 | 三次校准原始输出缺失 | 未解决 | 历史输出不可恢复；CI 现已上传摘要 artifact | 下次阈值变更附原始输出并保留 artifact |
| ROADMAP:200 | scan 报告包含 health 摘要 | 未做 | 原计划 v1.1，长期未排期 | 明确取消或排期 |
| 12-16 复盘遗留 | 书面复盘报告缺失 | 已补齐（本文件） | 12-16 只有 commit message | 今后复盘必须落盘并登记 docs/README |
| 12-16 复盘遗留 | release-guide 过期 / 11 提交未进 CHANGELOG | 已补齐（本轮） | 见 D-04/D-06 | 保持发布前更新 |
| 12-16 复盘遗留 | README/PLAYBOOK/MATRIX 现状矛盾 | 已补齐（本轮） | 见 D-01/03/05 | 已加门禁 |
| PROCESS-REVIEW | 历史错误教训 | 大部分已有对应测试/门禁 | 见 docs/PROCESS-REVIEW.md；本轮新增 ASCII/E2E CI/文档声明门禁 | 保持注入验证文化 |
| 本轮发现 | `lib/serve.js` 覆盖率盲区 | 未做 | 长驻子进程 V8 无法 flush | 设独立采集方案 |
| 本轮发现 | 状态目录并发无锁 | 未做 | 单用户场景风险低 | 评估锁/CAS |
| 本轮发现 | `.dsk-e2e-ZWRvu3` 目录残留 | 未删 | 删除需确认；已修产生根因 | 人工确认后删除 |

---

## 九、整改计划（P0 / P1 / P2）

> 等级定义：P0 = 安全/发布门禁/已发布产物事实错误/数据损坏；P1 = 用户可见缺陷、发布与文档
> 一致性、关键门禁缺口；P2 = 打磨/重构/体验/小事。本轮无新 P0（审批门禁 P0 已在 `35a0fd1`
> 修复且本轮未触碰发布门禁）。

### 已完成（本轮，改代码/文档并提交）

> 本轮整改提交：`15ed1a4`（代码/测试/门禁/现状文档）、`5faad52`（CHANGELOG/发布说明）、
> `127cdd7`（本复盘报告与文档地图）、`6607276`（release guide 刷新）。

| # | 项 | 等级 | 改动面 | 验收标准 | 状态 / 证据 |
|---|---|---|---|---|---|
| R-01 | mcp-e2e 失败路径清理 + 测试 | P1 | `scripts/mcp-e2e.js`、`test/e2e-cleanup.js`、`test/all.js`、README 套件数 | 失败后无 `.dsk-e2e-*`/`dsk-e2e-home-*` 残留；注入去掉 exit 钩子必红 | ✅ 已完成；测试通过，注入 exit=1（见 §9.2） |
| R-02 | `.ps1` ASCII 铁律进套件 + MCP E2E 进 CI + release-env 版本源 | P1 | `test/ps1-ascii.js`、`.github/workflows/build.yml`、`test/release-env.js`、`test/all.js`、README 套件数 | 非 ASCII `.ps1` 必红；CI 含 MCP E2E；无硬编码版本 | ✅ 已完成；注入 exit=1 |
| R-03 | README 发布状态与 ROADMAP 指针修复 + 门禁 | P1 | `README.md`、`README.zh-CN.md`、`test/docs-consistency.js` | 恢复旧文必红；两语言均声明 v0.9.0 未发布并指向 DIRECTION-REVIEW | ✅ 已完成；注入 exit=1 |
| R-04 | CAPABILITY-MATRIX §2/§1/§3 修复 + 门禁 | P1 | `docs/CAPABILITY-MATRIX.md`、`test/capability-matrix.js` | §2 不得与 §1 矛盾；每个 `—` 有解释；§3 登记相似图片 GUI 欠债 | ✅ 已完成；两处注入均 exit=1 |
| R-05 | RELEASE-PLAYBOOK asInvoker/数量修正 + 门禁 | P2 | `docs/RELEASE-PLAYBOOK.md`、`test/docs-consistency.js` | 不再出现 requireAdministrator/UAC 提权；注入必红 | ✅ 已完成；注入 exit=1 |
| R-06 | 补 CHANGELOG `[Unreleased]` 与发布说明追加节 | P1 | `CHANGELOG.md`、`docs/RELEASE_NOTES-v0.9.0.md` | 覆盖 12-16 的 11 提交 + 本轮整改；不伪造已发布 | ✅ 已完成 |
| R-07 | MCP server 关闭等待队列 + 测试 | P1 | `lib/mcp/server.js`、`test/mcp-protocol.js` | 慢工具在 stdin 关闭后仍写出响应；注入直接退出必红 | ✅ 已完成；注入 exit=1 |
| R-08 | audit.writeJson 原子写 + 测试 | P1 | `lib/audit.js`、`test/safety-gates.js` | 临时文件+rename；无残留；注入裸写必红 | ✅ 已完成；注入 exit=1 |
| R-09 | 状态日期同步（AGENTS/docs README/skills） | P2 | `AGENTS.md`、`docs/README.md`、`skills/release-sop/SKILL.md` | 日期与发布状态为 2026-12-21、无 tag/Release | ✅ 已完成 |
| R-10 | 本复盘报告 + docs 地图登记 | P1 | `docs/RETROSPECTIVE-2026-12-21.md`、`docs/README.md` | 11 节齐全、结论带标注与来源；docs 地图可见 | ✅ 已完成（本次提交） |
| R-11 | 刷新 `release-guide-v0.9.0.md` 到当前 HEAD | P2 | `docs/release-guide-v0.9.0.md` | 区间/提交清单与当前 HEAD 一致、状态头标注待发布 | ✅ 已完成（最终提交前执行，见该文件头部生成说明） |

### 待人工决策 / 待做（不在本轮擅自执行）

| # | 项 | 等级 | 理由 | 下一步 / 验收 |
|---|---|---|---|---|
| R-12 | 版本策略：把 `[Unreleased]` 并入 v0.9.0 发布，还是另发 0.9.1 | P1 | 版本号规则（patch/minor）与未发布事实都支持讨论；发布动作属人工 | 人工决定后：合并 CHANGELOG 到对应版本、生成/更新 guide、审批与发布 |
| R-13 | 推送 `master` 到 origin（本地领先 11+ 本轮提交） | P1 | 外发操作需确认（AGENTS 红线） | 人工确认后 `git push origin master`（不含 tag） |
| R-14 | 刷新 `GH_TOKEN` / `NPM_TOKEN`（现均 401）并完成发布 | P1 | 凭据与人审批不可由代理代劳 | 人重新签发 PAT、`approvals.json` confirm、`publish-release.ps1` |
| R-15 | 清理 `.dsk-e2e-ZWRvu3/`（ignored 残留） | P2 | 删除需确认；不影响测试 | 人工确认后删除 |
| R-16 | GUI 相似图片视图 + `/api/similar` | P2 | 能力扩展非本轮修复；已登记欠债 | 实现后删 `CAPABILITY-MATRIX` §3 第 1 行并更新 §1 |
| R-17 | `lib/serve.js` 覆盖率采集 | P2 | 需要独立覆盖方案 | 覆盖率报告出现 `lib/serve.js` 数据且 gate 绿 |
| R-18 | 状态目录并发锁/CAS | P2 | 需求未明确、单用户风险低 | 设计评审后实施 |
| R-19 | WinGet PR / 截图 / attestation / 代码签名 | P2 | 外部账号/证书/人工 | 按 DIRECTION-REVIEW P0-3 推进 |

### 9.2 本轮注入验证记录（放回缺陷必须变红）

| 门禁 | 注入方式 | 结果 |
|---|---|---|
| `test/ps1-ascii.js` | 在 `scripts/__inject_nonascii.ps1` 写入中文注释后运行 | `Error: FAIL: .ps1 必须全 ASCII ... scripts/__inject_nonascii.ps1 (12 个非 ASCII 字节)`，exit 1；删除后通过 |
| `test/e2e-cleanup.js` | 临时删除 `scripts/mcp-e2e.js` 的 `process.on('exit', cleanup)` | `FAIL: mcp-e2e 失败后残留了仓库内隔离树：.dsk-e2e-0oGv3I`，exit 1；恢复后通过 |
| `test/capability-matrix.js`（§2） | 恢复 “GUI 没有报告历史” 行 | exit 1（矛盾断言）；恢复后通过 |
| `test/capability-matrix.js`（§3/空单元格） | 把 “GUI 没有相似图片检测” 改成别的内容 | exit 1（欠债/解释断言）；恢复后通过 |
| `test/docs-consistency.js`（发布状态） | 恢复旧 README 的 “to get v0.9.0 capabilities” 句子 | `FAIL: README.md 声称可从 Releases 获取 v0.9.0 的能力...`，exit 1；恢复后通过 |
| `test/docs-consistency.js`（PLAYBOOK） | 恢复 `app.manifest requireAdministrator` 行 | `FAIL: docs/RELEASE-PLAYBOOK.md 仍引用旧表述...`，exit 1；恢复后通过 |
| `test/mcp-protocol.js` B2 | 把 server close 改回直接 `process.exit(0)` | `FAIL: B2 已入队的慢 tools/call 必须在退出前写出响应...`，exit 1；恢复后通过 |
| `test/safety-gates.js` B3 | 把 `audit.writeJson` 改回裸 `writeFileSync` | `FAIL: B3 writeJson 必须原子写...`，exit 1；恢复后通过 |

> 说明：注入操作均按“临时改 → 跑门禁 → 立即还原 → 复跑通过”执行；一次命令行短路导致
> `/tmp` 同名备份误覆盖 `lib/mcp/server.js`，已从 `HEAD` 恢复并重放改动，最终 diff 已核对（仅 close 块）。

### 9.3 最终验证（整改后实测）

```text
> npm run check
PASS syntax check: 87 files

> node test/all.js
==== SUMMARY: 33/33 passed ====
evaluated: 33  blocker: 0

> npm run coverage:check
PASS coverage: 84.11% >= threshold 81% (lines); every measured file >= 30% (key modules >= their own threshold)
```

- **[事实]** `node test/all.js` 中 T1 自检通过：“真实状态目录未被改动（C:\Users\Administrator\.disk-clean）”。
- **[事实]** 本次未执行 `scripts/approval.js confirm`、`scripts/publish-release.ps1`、`git push`、
  `gh release`、`npm publish`；未读写真实 `~/.disk-clean`（除只读 doctor 探测外，测试全部隔离）。

---

## 十、无法验证清单

| 项 | 原因 | 验证方法 |
|---|---|---|
| 历史 30 个提交中“改回 bug 必红”的逐条注入声明 | 本轮未对历史提交逐个回退复跑（只在当前 HEAD 复跑全量套件与新增门禁） | 逐个 `git show <commit>` 取改动到临时 worktree 回退运行对应套件 |
| 12-12 DIRECTION-REVIEW 的竞品 star/推送时间/最新版本 | 当时来自本机 `gh api`；本轮未重新查询 | `gh api repos/<owner>/<repo>` 重新取样并记录日期 |
| MFT 约 8x 加速 / 同机竞品性能对比 | 本轮未运行 `npm run bench`（需真实盘/样本），也无竞品对照数据 | 同一 SSD、同一数据集运行 `npm run bench` 与 czkawka/dua 对照并保存原始输出 |
| 真实 GUI 构建、静默安装、WebView2 人工验收、高 DPI/可访问性 | 本轮未构建安装包/未运行 GUI | 运行 `build-sea.ps1` + `build-installer.ps1`，静默安装并逐 Tab 验收；补可访问性清单 |
| `uvx zizmor .`、`winget validate` 当前结果 | 本轮未运行（依赖外部工具/网络） | 本地运行并把输出附到发布指南 |
| 真实 GitHub Release / npm 发布端到端与资产回下载校验 | 红线禁止执行发布；凭据当前 401 | 人工刷新 token 后在发布窗口执行并回填 release-guide |
| GitHub Release 完整列表（除 latest）与远端 tag 列表 | 本轮只通过 doctor 匿名查询了 latest（v0.8.1） | `gh release list` / `git ls-remote --tags` 复核 |
| 代码签名现状 | 未检查证书/签名配置；仓库无相关流程 | 检查 `publisher`、构建产物 Authenticode 与 Release 说明 |
| `.dsk-e2e-ZWRvu3/` 的精确产生命令（哪一次运行） | 只有目录时间 12-16 18:33 与结构匹配 `makeTree()`，无命令日志 | 当时 shell history / CI 日志（不可得）；通过脚本代码与命名判定为 `mcp-e2e` |
| COVERAGE-BASELINE 81% 的三次原始输出 | 历史未保存，不可恢复 | 无法恢复；下次阈值变更保存原始输出（CI artifact 已开启） |
| 覆盖率整改后精确数值（若与 84.10% 有差） | 需最终复跑确认；本报告以最终命令输出为准 | 见 §9.3 最终实测行 |
| GUI 对相似图片缺失的“计划时间表” | 未排期（§3 只记待办） | 产品决策后排期 |

---

## 十一、来源索引

### 11.1 文件:行（本轮核实时）

- `scripts/mcp-e2e.js:31-42`（`cleanup` + `process.on('exit')`）、`:33`（`.dsk-e2e-*` 创建）、`:265-271`（catch/exit）
- `.dsk-e2e-ZWRvu3/`（仓库根，ignored；12-16 18:33）
- `.github/workflows/build.yml:98`（`MCP E2E (source form)`）
- `test/e2e-cleanup.js`（新增）、`test/ps1-ascii.js`（新增）、`test/all.js:41-42`
- `test/release-env.js:18`（读 `VERSION`）
- `docs/CAPABILITY-MATRIX.md:52`（系统还原点 GUI 入口）、`:62-68`（§2 理由）、`:76`（§3 未修复欠账）、`:83-87`（§3 已修复）
- `test/capability-matrix.js:103-108`（DEBT_PATTERNS）、`:115-135`（§2 矛盾）、`:137-148`（`—` 解释）
- `test/docs-consistency.js:137-148`（FORBIDDEN_CLAIMS）、`:150-191`（C4 发布状态/指针）
- `README.md:24`、`:134-137`、`:343`；`README.zh-CN.md:20`、`:136-137`、`:343`
- `docs/RELEASE-PLAYBOOK.md:140`、`:268`、`:276`（asInvoker）
- `lib/mcp/server.js:147-153`（close 等队列）、`test/mcp-protocol.js` B2
- `lib/audit.js:95-109`（原子 writeJson）、`test/safety-gates.js` B3
- `lib/guard.js:13`（`PROTECTED_SEGMENTS`）；`lib/mcp/token.js:14-16`、`:57`；`lib/serve.js:294,318,515`
- `bin/disk-clean.js:49-51`（命令表）、`:915`（`--restore-point` 帮助）
- `scripts/coverage.js:64-72`（`NOT_MEASURED_ALLOW`）
- `docs/COVERAGE-BASELINE.md:37`、`:43-45`
- `ROADMAP.md:200`；`docs/README.md:14-15`、`:36`；`AGENTS.md:12`；`skills/release-sop/SKILL.md:57`
- `docs/release-guide-v0.9.0.md:3`（待发布状态头）、`:16`（区间 23 提交，待本轮刷新）
- `CHANGELOG.md:12`（`[Unreleased]`）、`docs/RELEASE_NOTES-v0.9.0.md`（新增第六节）

### 11.2 提交

- 最近 30 提交：`1b4d678` .. `452b867`（详见 §三）
- 关键历史：`f83bb42`（构建 fail-closed 引入中文）、`22bb374`、`452b867`（ASCII 修复）；
  `57fde60`（dedup 逐组持久化）；`f192e5a`（四盲区）；`a17cbf0`（P2 加固）；`181fbf4`（v0.9.0 提交）；
  `35a0fd1`（P0 审批门禁回归修复）；`214bf09`（MCP E2E token 契约）

### 11.3 命令（本轮可复现）

```bash
cd /d/deepseekHerness/disk-clean-cli
git log --oneline -5; git status --short; git log -30 --oneline --date=short --format="%h %ad %s"
git log --oneline origin/master..HEAD; git tag -l; git rev-list --count HEAD
npm run check
node test/all.js
npm run coverage:check
node scripts/dev.js doctor
npm view disk-clean version
node test/capability-matrix.js
node test/docs-consistency.js
node test/mcp-protocol.js
node test/safety-gates.js
node test/ps1-ascii.js
node test/e2e-cleanup.js
```

### 11.4 文档

- `docs/DIRECTION-REVIEW-2026-12-12.md`（方向与未验证项）
- `docs/COVERAGE-BASELINE.md`（阈值与证据缺口）
- `docs/WHARF-APPROVAL.md`（风险分级与前缀匹配限制）
- `docs/RELEASE-PLAYBOOK.md`（发布 SOP / 编码铁律）
- `AGENTS.md`（权限边界与工作规则）
