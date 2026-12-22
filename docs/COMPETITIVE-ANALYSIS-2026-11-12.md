# disk-clean vs GitHub 高星同类项目对比

> 文档状态：历史归档（不代表现状） ｜ 最后校验 2026-12-22

> 调研时间：2026-11-12 ｜ 数据来源：GitHub REST API（星数为当时实时值）+ 各项目 README 原文
> 结论标注：**[事实]** 可直接验证 ｜ **[推断]** 基于事实的判断 ｜ **[建议]** 行动意见
> 未验证项在第六节单独列出——不当事实使用。

---

## 一、选定的三个对标项目

筛选标准：星数最高 + 定位有重叠（磁盘分析 / 清理 / 重复文件）+ 仍在维护。

| 项目 | 星数 | Fork | 语言 | License | 最近推送 | 开放 issue |
|---|---|---|---|---|---|---|
| [qarmin/czkawka](https://github.com/qarmin/czkawka) | **35,113** | 1,261 | Rust | 自定义 (NOASSERTION) | 2026-11-10 | 291 |
| [bleachbit/bleachbit](https://github.com/bleachbit/bleachbit) | **7,464** | 487 | Python | GPL-3.0 | 2026-11-12 | 300 |
| [Byron/dua-cli](https://github.com/Byron/dua-cli) | **6,450** | 181 | Rust | MIT | 2026-11-09 | 0 |

**[事实]** 三个都仍在活跃推送（最近 3 天内），非归档项目。

**为什么选这三个**：
- `dust`（11.7k）、`gdu`（6,196）只做磁盘占用可视化、不做清理，功能面窄于本项目，可比性弱
- WizTree / SpaceSniffer 不开源，无法对比实现
- czkawka 是「重复文件 / 多工具」赛道的绝对头部；bleachbit 是「系统清理」赛道历史最久的开源项目；dua-cli 是「CLI 磁盘分析 + 交互删除」最精致的实现

**未选但值得知道**：`fclones`（查重性能标杆）、`rmlint`、`Krokiet`（czkawka 的新 GUI，同仓库）

---

## 二、功能对比矩阵

| 能力 | disk-clean | czkawka | bleachbit | dua-cli |
|---|---|---|---|---|
| 磁盘占用分析 | ✅ 分类 + Top 文件/目录 | ✅ Big Files | ❌ 不做分析 | ✅ 树状聚合 |
| 重复文件 | ✅ 大小→抽样→哈希 | ✅ 文件名/大小/哈希三模式 | ❌ | ❌ |
| 空文件夹 | ✅ | ✅ | ❌ | ✅ clean 模式 |
| 空文件 | ❌ | ✅ | ❌ | ❌ |
| 临时文件清理 | ✅ | ✅ | ✅ 规则库最全 | ❌ |
| 相似图片 | ❌ | ✅ 感知哈希 | ❌ | ❌ |
| 相似视频 | ❌ | ✅ | ❌ | ❌ |
| 音乐重复（标签/内容） | ❌ | ✅ | ❌ | ❌ |
| 损坏文件检测 | ❌ | ✅ | ❌ | ❌ |
| 错误扩展名 | ❌ | ✅ | ❌ | ❌ |
| 无效符号链接 | ❌ | ✅ | ❌ | ❌ |
| EXIF 清理 | ❌ | ✅ | ❌ | ❌ |
| 视频压缩优化 | ❌ | ✅ | ❌ | ❌ |
| 注册表清理 | ❌ | ❌ | ✅ | ❌ |
| 隐私 / 防取证清理 | ❌ | ❌ | ✅ 强项 | ❌ |
| 交互式浏览删除 | ❌ | GUI | GUI/TUI | ✅ TUI 最佳 |
| **硬链接去重合并** | ✅ **独有** | ❌ | ❌ | ❌ |
| **目录整理 + 快捷方式修复** | ✅ **独有** | ❌ | ❌ | ❌ |
| **MFT 直读加速** | ✅ **独有** | ❌ | ❌ | ❌ |
| SMART 健康检查 | ✅ | ❌ | ❌ | ❌ |
| 每用户配额分析 | ✅ | ❌ | ❌ | ❌ |
| 计划任务 | ✅ | ❌ | ✅ | ❌ |
| **MCP / AI 接入** | ✅ **独有** | ❌ | ❌ | ❌ |
| CLI | ✅ | ✅ | ✅ | ✅ |
| GUI | ✅ WebView2 | ✅ Slint | ✅ GTK | ✅ TUI |
| 跨平台 | ❌ **仅 Windows** | ✅ Lin/Mac/Win/BSD/Android | ✅ Lin/Win/Mac | ✅ 全平台 |
| 多语言 | ✅ 中/英 | ✅ 30+ 语言 | ✅ 多语言 | ✅ 4 语言 |
| 扫描缓存 | ✅ 报告归档（非增量加速） | ✅ 二次扫描加速 | ❌ | ❌ |

### 工程成熟度

| 项 | disk-clean | czkawka | bleachbit | dua-cli |
|---|---|---|---|---|
| 测试 | 25 套件 / 83.75% 行覆盖 | Rust 内建 | 多平台 CI | GitHub Actions |
| CI workflow 数 | 1 | 多个（含 nightly） | **8 个** | 多个 |
| 安全扫描 | `npm audit` + 零依赖断言 | 未验证 | ✅ **CodeQL + zizmor** | 未验证 |
| 发布可验证性 | 构建指纹 + sha256 + 下载回验 | prebuilt + crates.io | 多平台打包 | **GitHub attestation** |
| 运行期依赖 | **0** | 单二进制 | 需 Python 运行时 | 单二进制 |
| 分发渠道 | 自建 exe + Inno Setup | crates.io / Flathub / WinGet | 官网 + 各发行版仓库 | **Scoop/WinGet/brew/pacman/dnf/nix…** |
| 开源协议 | MIT | 自定义 | GPL-3.0 | MIT |

---

## 三、我们做得好的（应继续加强）

### 1. 硬链接去重合并 —— 三家都没有

**[事实]** czkawka / dua 只能「找出重复并删除」，bleachbit 不查重。
**[事实]** `lib/dedup.js` 用 `fs.linkSync` 把重复文件合并为硬链接：磁盘占用归零，**所有路径保留**，任何程序引用不受影响，且写 `dedup-map.json` 可回滚。对 >32MB 的抽样组会硬性拒绝（`approxRefusal`），避免「只抽样就删」的误判。

**[建议]** 这是最强差异化点，但 README 只用两行描述。应：
- 单独做一页文档 + 真实前后对比数据（如「某盘 12GB 重复 → 0 字节占用，1873 个路径不变」）
- 跨卷检测：当前同卷才可硬链接，可先报「跨卷重复 X GB，建议人工移盘」
- 把「硬链接收益预估」放进 scan 阶段，让用户扫描完就知道能省多少

### 2. MFT 直读 —— 三家都没有

**[事实]** `lib/mftscan.js` 直接解析 NTFS `$MFT`（引导扇区 → runlist 处理碎片 → FILE 记录解析 → parentRef 链重建路径）。`ROADMAP.md:174` 记录实测 5.5–8.4s vs 常规遍历 43.1s（约 8x）。`lib/quota.js` 复用它做每用户统计。
**[事实]** 已知限制（`ROADMAP.md:178`）：MFT 碎片 run 读取遗漏约 1.9 万记录（98%+ 覆盖）；部分系统文件 allocated 字段异常（已用合理性规则兜底）。

**[建议]** MFT 目前是需显式调用的实验功能。可做成两阶段扫描：MFT 先出概览、遍历补全建议。**不能**把 MFT 结果直接当最终数据——98% 覆盖率不适用于清理决策。

### 3. MCP / AI 原生接入 —— 三家都没有

**[事实]** 12 个 MCP 工具，全部带 `readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`；破坏性操作默认 dry-run、需显式 `confirm:true`；部分成功返回 `partial` 标记。
**[推断]** 这是 2026 年最稀缺的位置：三家对标项目都只能由人操作。

**[建议]**（最高优先级）当前的 MCP 更像「CLI 命令封装」。真正的 AI-native 应提供**决策级工具**，例如回答「这 47GB 是什么、该不该删」，而不是只返回原始数据。同时 README 里 MCP 篇幅偏少——这是唯一三家都没有的能力，营销价值被低估。

### 4. 安全设计密度

**[事实]** 本项目具备：16 段受保护路径（单一事实源 `lib/guard.js`，段边界匹配防 `C:\UsersX` 命中 `C:\Users`）、OneDrive 云同步排除（不哈希、不清理）、JSONL 审计日志、回收站恢复（审计匹配 + `canonKey` 防 8.3 短名失配）、系统还原点、dry-run 默认、审批门禁（绑定产物 sha256、**无 `--yes` 绕过**）、退出码分级。

**[事实]** 对比：czkawka README 未提安全机制；dua 只说「多阶段删除防误删」；bleachbit 的 `--preserve` 等对系统目录的保护粒度不如段级匹配。

**[建议]** 设计扎实但**没有对外表达**。应写一份 SAFETY.md 说清「为什么敢让用户在全盘上跑」——这是清理类工具最核心的信任资产。

### 5. 零运行期依赖

**[事实]** `package.json` 无 `dependencies`，CI 有断言；devDependencies 只有 esbuild + postject。
**[事实]** bleachbit 需要 Python 运行时；czkawka / dua 是编译型单二进制。

**[建议]** 这是分发优势（下载即用、无依赖地狱）。二进制体积对比见第六节未验证项。

### 6. 分类规则的「真实盘校准」

**[事实]** `lib/rules.js` 含 `.pak`（游戏）、`.safetensors/.gguf/.ckpt/.onnx`（AI 模型）、`models`/`hf_cache`/`huggingface` 等目录上下文规则；`CHANGELOG.md` 记录 v0.7.2 后「其他」从 76.6% 降到 11.8%。
**[推断]** czkawka / bleachbit 的规则偏向「通用垃圾文件夹」，未针对游戏盘 / AI 模型盘这类大容量场景优化。

**[建议]** 把「真实盘校准」做成可验证的卖点：在 README 放一张真实大盘的分类覆盖率数据。

---

## 四、我们做得不好的（应改进）

### P0 — 只支持 Windows（结构性限制）

**[事实]** `package.json` 有 `"os": ["win32"]`；强依赖 NTFS MFT、`schtasks`、`Get-PhysicalDisk`、COM 快捷方式、WinForms/WebView2、Inno Setup。代码里没有 `process.platform` 守卫。
**[事实]** 三家对标项目全部跨平台。
**[推断]** 这是定位选择而非缺陷——差异化能力（MFT、快捷方式、配额）恰是 Windows 特有，但代价是放弃大部分市场。

**[建议]** 不建议现在跨平台（会稀释差异化）。但应：① README 开头明确「Windows only」并说明原因；② 若将来扩展，优先 Linux（`statx`/`getdents` 优化），不做 macOS。

### P0 — 无自动更新机制

**[事实]** 三家都有包管理器分发路径；本项目 `capabilities` 里没有 updater，用户装了 v0.7.2 不会知道 v0.8 存在。

**[建议]** 最低成本方案：`disk-clean doctor` 增加「有新版本可用」提示（只提示不自动下载），复用 GitHub Releases API。比完整 updater 便宜得多，且不违背零依赖。

### P1 — 扫描性能可能落后

**[事实]** czkawka 自称「multithreading + efficient algorithms + cache support」，二次扫描显著更快；dua 自称「parallel by default, will max out your SSD」。
**[事实]** 本项目 `walk()` 实测 C 盘 452 万文件耗时 349 秒（约 2.7 GB/s）。
**[推断]** 架构上可能的瓶颈：① 无增量扫描缓存；② 每个文件都 `fsp.stat` 一次，而 czkawka/dua 可用 `getdents`+`d_type` 跳过大量 stat。

**[建议]** 优先做 MFT 两阶段（已有代码，收益远大于优化 walk）。同机对照 benchmark 见未验证项。

### P1 — 功能广度差距大

**[事实]** czkawka 有 14 个工具；本项目核心是清理 / 整理 / 查重 / 分析四类。
**[推断]** 这是定位差异。盲目补齐会稀释焦点。

**[建议]** 只补「相似图片」——手机照片重复是最大消耗源之一，技术上复用现有 dedup 框架 + 感知哈希即可。其余（视频压缩、音乐标签）不做。

### P1 — 仅中/英双语

**[事实]** czkawka 30+ 语言（Crowdin 社区翻译）；dua 4 语言（POSIX locale）。
**[建议]** 面向国内用户够用。出海再接 Crowdin。低优先级。

### P2 — CI 安全扫描不如 BleachBit

**[事实]** BleachBit 有 8 个 workflow，含 **CodeQL**（代码静态分析）和 **zizmor**（GitHub Actions 供应链安全）。
**[事实]** 本项目只有 1 个 workflow，有 `npm audit` 但无 code scanning。

**[建议]** 加一个 codeql.yml workflow（GitHub 原生、public repo 免费）。对「会删用户文件」的工具，静态分析发现的路径拼接 / 注入问题价值很高。

### P2 — 没有对外可复用的核心库

**[事实]** czkawka 把能力抽成 `czkawka_core` crate，被 CLI / GUI / Android / Python binding 复用，第三方项目 `czkawka-tauri` 依赖它。
**[事实]** 本项目 `lib/engine.js` 是薄壳 + `lib/engine-core.js` 是核心，但 `package.json` 没有 `exports` 字段，`files` 只含 `bin`/`lib`。

**[建议]** 若想让其他 AI 工具直接调用，补 `exports` map 暴露 `lib/`。成本低。

### P2 — 分发渠道只有自建

**[事实]** 三家都在 WinGet/Scoop/Homebrew/包管理器有条目；本项目只有 GitHub Releases + 自建 Inno Setup。

**[建议]** 提交 **WinGet** 清单（成本最低，一个 PR）。这是 Windows 用户发现工具的主要入口之一。

### P3 — 营销表达偏弱

**[事实]** czkawka README 有完整对比表格、多语言、截图、AI Policy、贡献指南；dua README 有 asciinema 录屏、每个平台安装命令、attestation 验证说明。
**[事实]** 本项目 README 21KB / 37 个标题，内容扎实，但无截图、无演示录屏，构建证明只有自建 sha256（非 GitHub attestation）。

**[建议]** 加 3 张截图（扫描结果 / 整理计划 / 健康检查）+ 一个 15 秒 GIF。成本极低，对转化影响大。

---

## 五、最有价值的三个动作

**[建议]** 按「差异化 leverage ÷ 成本」排序：

1. **MFT 两阶段扫描**（成本 S-M，收益高）—— 已有 8x 加速能力，但需显式调用。改成「MFT 先出概览、遍历补全建议」。
2. **MCP 从「命令封装」升级为「决策工具」**（成本 M，收益最高）—— 三家都没有的独占位置。增加解释型工具让 AI 能回答「该不该删」。
3. **补 CodeQL + WinGet**（成本 S+，收益中）—— 前者补安全短板，后者打开 Windows 用户主要发现入口。

---

## 六、未验证项（不当事实使用）

| 项 | 状态 | 怎么验证 |
|---|---|---|
| 三家在同机的扫描性能对比 | **未验证** | 需在同一 SSD 上跑 benchmark；本项目 349s/452 万文件是目前唯一实测数据 |
| czkawka / dua 是否有 CodeQL 等安全扫描 | **未验证** | 本次只查了 bleachbit 的 workflow 目录 |
| 三方二进制体积对比 | **未验证** | 未下载实测 |
| czkawka 查重速度 vs 本项目的抽样策略 | **未验证** | 需同数据集对照 |
| BleachBit 规则库规模 | **未验证** | 只读 README，未统计其 XML 规则条目数 |
| 本项目 exe 是否代码签名 | **未验证** | 需检查 `scripts/build-sea.ps1` 与证书配置 |

---

## 七、结论

**[推断]** 本项目在「**安全性 + Windows 深度 + AI 接入**」三角上有真实且独有的优势——三家高星项目一个都没覆盖这个组合。短板在「跨平台 + 分发 + 功能广度 + 被看见」。

**[建议]** 不要在功能广度上追 czkawka（35k star 是 6 年积累，且定位不同）。把资源集中在：让已有能力**默认开启**（MFT）、**表达能力**（决策级 MCP 工具）、**被发现**（WinGet + 截图）。

---

**数据来源**
- GitHub REST API `GET /repos/{owner}/{repo}`：星数 / Fork / 推送时间 / 开放 issue 数，2026-11-12 11:58 UTC 取得
- `raw.githubusercontent.com` 上的 czkawka、dua-cli README 原文
- `GET /repos/bleachbit/bleachbit/contents/.github/workflows`：workflow 清单（8 个）
- 本项目：`README.md`、`package.json`、`lib/*.js`、`docs/CAPABILITY-MATRIX.md`、`ROADMAP.md`；覆盖率数据由 `npm run coverage` 现场生成（`coverage/coverage-summary.json` 不再入库）
