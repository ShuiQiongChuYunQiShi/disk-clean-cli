# 方向复盘：disk-clean 的现状、竞品与下一步

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-22

> 调研时间：2026-12-12 ｜ 范围：本轮 v1–v5 落地复盘 + 同类开源项目横向对比 + 方向建议
> 数据来源：本机 GitHub REST API（`gh api`，2026-12-12 取得）、lookout 网页搜索、仓库内文件与 git 历史
> 结论标注：**[事实]** 可直接验证 ｜ **[推断]** 基于事实的判断 ｜ **[建议]** 行动意见
> 无法验证的内容集中在第十一节，不当事实使用。

---

## 一、执行摘要

1. **[事实]** 本轮复盘拆出的 5 个版本已全部落地并本地提交（`35a0fd1`、`13eb201`、`8859502`、`29092a8`、`fe4be4b`），其中最关键的是修复了一个 P0：`publish-release.ps1` 的审批门禁参数从未被赋值，HEAD 上两种审批方式都无法通过门禁。
2. **[事实]** 2026-11-12 的旧竞品报告里“MCP/AI 接入是我们独有”的结论**已经过期**：现在至少能找到 5 个通过 MCP 提供磁盘扫描/清理能力的项目（`cleanmcp`、`diskscope`、`agentdisk`、`diskclean-mcp`、`spacesentinel-mcp`）。
3. **[事实 + 推断]** 这些 MCP 新秀目前都很小（GitHub 上 0–2 star），但它们在**交互协议**上比我们新：两阶段确认 token、渐进式目录返回、只读默认 + 显式 `--allow-delete`、会话内路径白名单、长任务 job + 审计。我们的后端能力更厚，协议层反而更旧。
4. **[事实]** 三大对标仍在活跃维护：czkawka 36,065 star（12.0.2）、bleachbit 7,753（v6.0.6）、dua 6,668（v3.1.1）。我们的仓库是 2 star。
5. **[建议]** 下一步优先做三件事：把 MCP 升级成“安全代理协议”、让 MFT 快扫成为默认路径、把分发与被发现补上（WinGet PR + 截图/录屏 + 构建证明）。功能广度不是当前瓶颈。

---

## 二、本轮 v1–v5 的综合复盘

| 版本 | commit | 做了什么 | 验证证据 |
|---|---|---|---|
| v1 | `35a0fd1` | 修复 `publish-release.ps1:169` 语句粘连导致 `$gateArgs` 永不赋值；新增 `test/release-gate-args.js` | 注入验证：改回粘连写法后新测试与 approval-gate 都变红；修复后 29/29 |
| v2 | `13eb201` | coverage 增加每文件底线（30%）与关键模块阈值，接入 CI；capability-matrix 先断言正则匹配 | `--min-file 99` 注入必红；改写多根条件后 capability-matrix 必红；30/30 |
| v3 | `8859502` | WHARF 风险表与 manifest 对齐并加一致性门禁；wharf 反馈 `FB-20261211-001`；v0.8.0 远端复核 | 把 dedup 改回 write 后新测试必红；`gh release list` 与远端 tag 均无 v0.8.0 |
| v4 | `29092a8` | doctor 增加版本事件警告；wharf `release-env` 链实测；playbook 更新 | `EV-20261211-003`：wharf 环境 `-EnvCheck` exit 0，PATH[0]=node 目录、PATH[1]=git 目录 |
| v5 | `fe4be4b` | `docs/COVERAGE-BASELINE.md`；winget SHA 与 v0.7.2 Release 校验和核对一致 | 本地 check/30 套件/coverage 全绿；wharf `default` 与 `coverage` 链审计记录均 `ok=true` |

**过程复盘（要点）**

- **[事实]** wharf 的两条链在本机审计日志里都成功了：`2026-12-11T14:26:47Z chain=default ok=true ms=71490`、`2026-12-11T14:28:59Z chain=coverage ok=true ms=87103`（`logs/sop-audit.jsonl`）。MCP 调用本身在 60 秒时超时，是工具调用层的限制，不代表任务失败。
- **[事实]** 本轮 5 个提交的注入验证都是真的：每个新门禁都先证明“放回 bug 会变红”。
- **[推断]** 这轮的方法论（先复盘找根因、再按版本拆、每版带注入验证）是有效的；它把之前“修一个实例”的模式换成了“修一类”。
- **[事实]** 仍未闭环的：`publish-release.ps1` 的门禁现在虽然能收到参数，但**完整发布流程没有被端到端重跑**（没有真实审批，也没有新版本要发）。`release-env` 测试只覆盖 `-EnvCheck` 早退路径。

---

## 三、竞品最新事实（2026-12-12）

| 项目 | Star | Fork | 最近推送 | 最新版本 | 定位 |
|---|---|---|---|---|---|
| [qarmin/czkawka](https://github.com/qarmin/czkawka) | 36,065 | 1,305 | 2026-12-07 | 12.0.2 | 重复/相似文件清理，14 个工具，多平台 |
| [bleachbit/bleachbit](https://github.com/bleachbit/bleachbit) | 7,753 | 496 | 2026-12-11 | v6.0.6 | 系统/隐私清理，规则库最全 |
| [Byron/dua-cli](https://github.com/Byron/dua-cli) | 6,668 | 200 | 2026-12-09 | v3.1.1 | CLI/TUI 磁盘占用分析与交互删除 |
| [bootandy/dust](https://github.com/bootandy/dust) | 12,899 | 340 | 2026-11-25 | — | 磁盘占用可视化 |
| [dundee/gdu](https://github.com/dundee/gdu) | 6,271 | 281 | 2026-12-11 | — | 交互式磁盘占用 |
| [pkolaczk/fclones](https://github.com/pkolaczk/fclones) | 3,036 | 132 | 2025-03-03 | — | 高性能重复文件查找（已停滞） |
| [sahib/rmlint](https://github.com/sahib/rmlint) | 2,495 | 161 | 2026-11-12 | — | 重复/垃圾文件检测脚本 |
| [Errantial/cleanmcp](https://github.com/Errantial/cleanmcp) | 0 | 0 | 2026-11-06 | — | Windows/Linux 磁盘分析 CLI + MCP，只读工具 + 可选回收站删除 |
| [11Godlike11/diskscope](https://github.com/11Godlike11/diskscope) | 2 | 0 | 2026-10-12 | — | Windows NTFS 渐进式分析 + 受控清理，EXE/JSON CLI/MCP |
| [laaielichter/Agentdisk](https://github.com/laaielichter/Agentdisk) | 2 | 7 | 2026-12-11 | — | AI coding agent 残留（worktrees、node_modules）清理，CLI + MCP |
| **disk-clean** | **2** | 0 | 2026-12-11 | v0.8.1 | Windows 清理/整理/去重/健康，CLI + GUI + MCP |

**[事实]** 上表 star/推送时间全部来自本机 `gh api repos/<owner>/<repo>`，2026-12-12 取得。
**[事实]** `diskclean-mcp`（PyPI，macOS）与 `spacesentinel-mcp`（npm，Windows）不在 GitHub 表内，来源是 lookout 搜索结果的包页面。
**[推断]** MCP 磁盘工具已经是一个存在的赛道，但都处于“个人项目早期”阶段，尚无成熟头部。

---

## 四、他们是怎么做的（可迁移的模式）

### czkawka

- **[事实]** 单一核心 `czkawka_core`，多个前端复用：Krokiet（Slint GUI，当前推荐）、`czkawka_cli`（来源：czkawka FAQ 页面，lookout 读取）。
- **[事实]** 查重是两段式：先算首尾采样的 prehash，再对幸存者算全量强哈希（Blake3）（同上）。
- **[事实]** 14 个工具：重复文件、空文件夹、大文件、空文件、临时文件、相似图片、相似视频、同音乐、无效符号链接、损坏文件、错误扩展名、错误文件名、EXIF 清理、视频优化（来源：czkawka 12.0.2 的 Instruction_Krokiet.md）。
- **[事实]** 有二次扫描缓存加速（旧报告 `docs/COMPETITIVE-ANALYSIS-2026-11-12.md:61`，当时依据其 README）。
- **[推断]** 它的强项不是单点算法，而是“核心库 + 多前端 + 工具广度 + 社区翻译”的组合。

### bleachbit

- **[事实]** 规则库驱动的系统/隐私清理，多平台，8 个 workflow（旧报告 `docs/COMPETITIVE-ANALYSIS-2026-11-12.md:68-69`）。
- **[事实]** 用 CodeQL 与 zizmor 做代码与 Actions 供应链扫描（同上）。**这一点我们在 2026-11-12 之后已经补上了 CodeQL**（`2bc9b62`）。

### dua-cli

- **[事实]** TUI 交互浏览 + 删除，默认并行，跨平台（旧报告 `docs/COMPETITIVE-ANALYSIS-2026-11-12.md:49,145`）。
- **[事实]** 分发渠道覆盖 Scoop/WinGet/brew/pacman/dnf/nix，并有 GitHub attestation（旧报告 `:70-72`）。
- **[推断]** 它的启示是“发现入口 + 可信构建”与功能同样重要。

### MCP 新秀（2026 年出现）

- **[事实]** `cleanmcp`：默认全部只读；`--allow-delete` 才加 `move_to_trash`，且只接受本会话工具返回过的路径，拒绝盘根/系统目录/家目录/其他用户目录，记录每次尝试；HTTP 非回环地址时禁用删除（来源：其 README 摘要）。
- **[事实]** `diskscope`：渐进式返回——一次只揭示一层目录，避免把百万文件列表塞进模型上下文；有 job 与持久审计；13 个工具（只读模式 9 个）（来源：其 README 摘要）。
- **[事实]** `agentdisk`：面向 AI coding agent 留下的 worktrees/checkpoints/node_modules；MCP 工具只读 + plan，**没有移动或删除工具**；提供 explain/advise/check/quarantine（来源：其 README 摘要）。
- **[事实]** `diskclean-mcp`：两阶段——`prepare_cleanup` 返回 `confirmation_token` 与警告但什么都不删，`execute_cleanup` 一次性消费 token（来源：PyPI 页面摘要）。
- **[推断]** 这套模式正在成为“AI 能安全碰磁盘”的默认协议：**只读优先、计划与执行分离、会话内能力约束、渐进式上下文、全程审计**。

---

## 五、能力对比（2026-12 更新）

| 能力 | disk-clean | czkawka | bleachbit | dua | MCP 新秀 |
|---|---|---|---|---|---|
| 磁盘占用分析 | ✅ 分类 + Top 文件/目录 | ✅ | ❌ | ✅ | ✅ 多数量化 |
| 精确重复文件 | ✅ 大小→采样→哈希 | ✅ 多模式 | ❌ | ❌ | 部分 |
| **硬链接去重合并（保留所有路径 + 回滚）** | ✅ **独有** | ❌ | ❌ | ❌ | ❌ |
| **MFT 直读** | ✅ **独有** | ❌ | ❌ | ❌ | ❌（diskscope 读 NTFS 元数据，非 MFT） |
| **目录整理 + 快捷方式修复** | ✅ **独有** | ❌ | ❌ | ❌ | ❌ |
| SMART 健康 / 配额 / 计划任务 | ✅ | ❌ | 计划任务 | ❌ | ❌ |
| 相似图片 / 视频 / 音乐 | ❌ | ✅ | ❌ | ❌ | ❌ |
| 空文件 / 损坏文件 / 错误扩展名 / 无效链接 | ❌ | ✅ | ❌ | 空目录 | 部分 |
| EXIF / 注册表 / 隐私清理 | ❌ | EXIF | ✅ 强项 | ❌ | ❌ |
| TUI 交互删除 | ❌ | GUI | GUI | ✅ 最佳 | ❌ |
| MCP 接入 | ✅ 14 工具 | ❌ | ❌ | ❌ | ✅ 但工具更少 |
| 两阶段确认 token | ❌ | — | — | — | ✅ diskclean-mcp |
| 渐进式上下文返回 | ❌ | — | — | — | ✅ diskscope |
| 会话内路径约束 | 部分（guard 段） | — | — | — | ✅ cleanmcp |
| 跨平台 | ❌ Windows only | ✅ | ✅ | ✅ | 部分 |
| 包管理器分发 | 仅 listing（未提交 PR） | ✅ 多 | ✅ 多 | ✅ 多 | npm/PyPI 部分 |
| 构建证明 | 自建指纹 + sha256 | prebuilt | 多平台打包 | ✅ attestation | 未验证 |

**[推断]** 我们的独特组合仍然是“Windows 深度 × 安全设计 × 清理/整理/去重全套 × MCP”，但这个组合的护城河来自**后端能力**，不是 MCP 本身。

---

## 六、我们的优势（应继续加强）

1. **硬链接去重合并**：合并重复文件而不是删除，所有路径保留，可回滚（`lib/dedup.js`；旧报告 `:79-87`）。三家对标都没有。
2. **MFT 直读**：NTFS 元数据直接解析，实测约 8x 加速（旧报告 `:89-94`；`lib/mftscan.js`）。已有两阶段预扫（`lib/mftscan.js:152` 注释）。
3. **目录整理 + 快捷方式修复**：移动后自动重写桌面/开始菜单/任务栏快捷方式（旧报告 `:51`）。
4. **安全设计密度**：16 段受保护路径、OneDrive 排除、JSONL 审计、回收站恢复、还原点、dry-run 默认、审批门禁（`docs/CAPABILITY-MATRIX.md`、旧报告 `:103-109`）。
5. **零运行期依赖**：CI 有断言（`.github/workflows/build.yml`），下载即用。
6. **MCP 工具面最宽**：14 个工具，含 `disk_explain_usage`、`disk_safety_check` 两个决策级工具（`lib/mcp/tools.js`）。
7. **真实盘分类校准**：真实 588GB 盘“其他”从 76.6% 降到 11.8%（README v0.7.2 段）。

---

## 七、我们的劣势与自身问题

| 问题 | 证据 | 性质 |
|---|---|---|
| 采用度极低 | 仓库 2 star / 0 fork（`gh api`，2026-12-12） | 市场/分发 |
| Windows only | `package.json` 的 `os: ["win32"]`；旧报告 `:129-135` | 结构性选择 |
| 功能广度不如 czkawka | 第五节矩阵 | 定位取舍 |
| 无自动更新 | 旧报告 `:137-141`；`capabilities` 无 updater | 产品缺口 |
| 分发包管理器未落地 | winget 清单已在 `installer/winget/`，但未提交 PR | 分发 |
| 无截图/录屏 | 旧报告 `:183-188`；README 无图片 | 营销 |
| 英文界面名不副实 | `README.md:7` 自述：CLI 输出仍是中文 | i18n |
| 扫描性能未与同类同机对比 | 旧报告 `:143-149`、未验证项 `:206` | 证据缺口 |
| MCP 协议层偏旧 | 第五节：无 token、无渐进返回 | 产品缺口 |
| 单一维护者 | git 作者集中（`git log --format=%an`） | 可持续性 |
| 无代码签名（未验证） | 旧报告 `:211` | 信任 |

---

## 八、缺少的功能（按“是否服务于定位”排序）

**与清理直接相关（建议补）**
- 相似图片（感知哈希；可复用 dedup 框架）——手机相册是最大的重复源。
- 跨卷重复**报告**（不合并，只提示“可移盘再合并”）。
- 空文件、无效符号链接、损坏文件（低风险，czkawka 已有）。

**与 AI/交互相关（建议优先补）**
- 两阶段确认 token（scan → plan → execute）。
- 渐进式返回（目录一层一层，或强制分页/上限）。
- 会话内路径约束（只允许操作本次扫描/计划返回过的路径）。
- job 化长任务 + 进度查询（MCP 已部分有 partial，但没有 job id）。

**分析/性能**
- 增量扫描缓存（二次扫描加速）。
- 相似图片/视频之外的“占用归因”（哪个进程/安装占用）。

**分发/运维**
- 自动更新提示（只读，doctor 里提示新版本）。
- WinGet PR、GitHub attestation、代码签名。

**不建议做**：跨平台（会稀释 MFT/快捷方式/配额这些 Windows 特有优势）、注册表清理、防取证隐私清理、视频压缩。

---

## 九、可以学习他们的什么

| 来源 | 做法 | 我们怎么落地 | 成本 |
|---|---|---|---|
| czkawka | 核心库 + 多前端 | `lib/engine-core.js` 已经是核心；补 `exports` map 让第三方/AI 直接复用 | S |
| czkawka | 首尾 prehash → 全量强哈希 | 我们已有 head+tail 抽样；可把 prehash 作为所有大小的第一阶段，减少全哈希 | S-M |
| czkawka | 14 工具广度 | 只抄相似图片；其余不做 | M |
| bleachbit | CodeQL + Actions 扫描 | CodeQL 已加；zizmor 尚未 | S |
| dua | TUI 交互 | 不做 TUI；GUI 已有 WebView2 | — |
| dua | 多包管理器 + attestation | WinGet PR + `actions/attest-build-provenance` | S-M |
| diskscope | 渐进式返回 | MCP 返回加 `offset/limit` 与“下一层”建议 | S |
| diskclean-mcp | 计划/执行两阶段 token | `disk_clean` 先返回 plan + token，执行需 token + confirm | S-M |
| cleanmcp | 只读默认 + 路径白名单 | 我们已有 dry-run；补“只允许删本会话返回过的路径” | S |
| agentdisk | 面向 AI agent 的残留清理 | 分类规则已有 build/AI 目录；可加“agent 残留”专项报告 | M |

---

## 十、往哪个方向推进（建议排序）

**P0：把已有的差异化变成“默认可用 + 可被发现”**

1. **MCP 安全代理协议**（成本 S-M，收益最高）：两阶段 token、渐进式返回、会话内路径约束、job id。理由：后端能力我们已经最厚，协议层是唯一被新秀反超的地方（第四、五节）。
2. **MFT 默认化**：`scan` 在 NTFS 上先走 MFT 概览、再遍历补全；保留“MFT 结果不当清理决策”的限制。理由：8x 加速已有代码，却要显式调用。
3. **被看见**：WinGet PR + 3 张截图/15 秒 GIF + GitHub build attestation。理由：2 star 说明瓶颈是采用，不是能力；这三项旧报告就建议过，仍未做。

**P1：补最值钱的缺口**

4. 相似图片（复用 dedup + 感知哈希）。
5. 自动更新**提示**（只读，不做下载器）。
6. 增量扫描缓存 / 性能基准（与 czkawka、dua 同机同盘对照，把“可能落后”变成数据）。
7. 跨卷重复报告。

**P2：打磨与表达**

8. 空文件/坏文件/无效链接等小工具。
9. 真正的英文 CLI 输出（或明确放弃英文市场）。
10. SAFETY.md：把“为什么敢在全盘上跑”写成可验证的文档。

---

## 十一、未验证项

| 项 | 状态 | 怎么验证 |
|---|---|---|
| MCP 竞品的实际成熟度与用户量 | 只看了 README 摘要与 star | 安装试用、看 issue/发布 |
| 同机扫描性能对比 | **未验证** | 同一 SSD、同一数据集跑 benchmark |
| czkawka/dua 是否也有 MCP 分支或插件 | **未验证** | 搜索它们的 issue/插件生态 |
| 本项目的二进制体积、是否签名 | **未验证** | 检查构建产物与证书配置 |
| 各竞品最新功能列表 | 部分来自一个月前旧报告 | 重读各自最新 README |
| `diskclean-mcp` / `spacesentinel-mcp` 的维护状态 | **未验证** | 看包页面发布时间与下载量 |
| 我们的 star 数是否被搜索索引低估 | 不适用（API 值是权威） | `gh api repos/ShuiQiongChuYunQiShi/disk-clean-cli` |

---

## 十二、结论

**[推断]** 我们不是“缺少功能”，而是“能力很强、接口偏旧、几乎没人知道”。最值得投入的不是再造一个工具，而是：

1. 把 MCP 从“命令封装”升级为**可审计、可约束、渐进式的安全代理协议**；
2. 让**最快路径（MFT）成为默认**；
3. 把**分发与被看见**补上。

这三件事都直接建立在已有代码上，成本低于新增功能，收益高于追赶 czkawka 的工具数量。

---

**来源**
- 本机 `gh api`：各仓库 `stargazers_count/forks_count/pushed_at/pushed_at/releases/latest`，2026-12-12
- lookout 搜索：MCP 磁盘工具（cleanmcp、diskscope、agentdisk、diskclean-mcp、spacesentinel-mcp）、czkawka/Krokiet 文档
- 仓库内：`README.md`、`ROADMAP.md`、`docs/CAPABILITY-MATRIX.md`、`docs/COMPETITIVE-ANALYSIS-2026-11-12.md`、`lib/dedup.js`、`lib/mftscan.js`、`lib/mcp/tools.js`、`logs/sop-audit.jsonl`
