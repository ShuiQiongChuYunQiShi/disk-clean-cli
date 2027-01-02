---
name: release-sop
description: disk-clean 的制作与发布速查。加载时机：做/改 CLI、MCP server、GUI、打包、发 npm、上传 GitHub、或问"这套流程怎么复用"时。本技能只放速查与指针，权威内容永远以仓库 docs/ 为准。
---

# release-sop —— disk-clean 制作与发布流程（速查 + 指针）

> 维护元数据：适用版本 v0.11.x ｜ 最后校验 2026-12-26 ｜ 维护人：仓库维护者
> 完整权威流程：`docs/RELEASE-PLAYBOOK.md`。GUI 专项细节：`skills/gui-development/SKILL.md`。
> 历史归档（**不是当前待办**）：`docs/OPTIMIZATION-PLAN.md`、`docs/PROCESS-REVIEW.md`、`docs/GUI-PLAN.md`。

## 第一步：以命令为准，不凭记忆

```powershell
node scripts/dev.js doctor      # 环境、凭据、版本发布状态（Release 与 npm 分渠道）
node scripts/dev.js verify      # 一键验证链（退出码即门禁）
node scripts/approval.js check --wharf-approval <f>  # 发布审批门禁（只校验码头审批；发布脚本内部已调用）
```

仓库：`ShuiQiongChuYunQiShi/disk-clean-cli`（master）。npm 包：`disk-clean`（两个 bin：`disk-clean`、`disk-clean-mcp`）。

## 四环节速查

### A. MCP server（AI 接入，v0.5.0 起）
- `lib/mcp/server.js`（协议核心，手写 JSON-RPC，无 SDK 依赖，stdio NDJSON）
  + `lib/mcp/tools.js`（**全部工具**，全是 `lib/*` 薄封装）+ `lib/mcp/token.js`（两阶段确认 token）。
  入口 `bin/disk-clean-mcp.js`；CLI 侧 `disk-clean mcp` 起同一个 server。
- **stdout 只允许协议消息**，诊断走 stderr（`test/mcp-protocol.js` 守门）。
- `tools/call` 在 `lib/mcp/server.js` 里用 Promise 队列**串行**（引擎有模块级状态）。
- **破坏性工具两阶段**：dry-run 返回一次性 `confirmToken`；执行必须 `confirm:true` + 原样 token。
  token 绑定工具、动作、规范化 type/paths、报告指纹与会话，10 分钟过期、成功即作废。
- 业务失败返回 `isError:true`（带 `fail(msg, hint)`），不是 JSON-RPC error。
- 运行期依赖只有 `jpeg-js` / `pngjs`（相似图片解码）；CI 用白名单断言，新增依赖必须同步
  `README`、`docs/CAPABILITY-MATRIX.md` 与 `.github/workflows/build.yml`。

### B. CLI
- `bin/disk-clean.js` + `lib/` 引擎 + `scripts/build-sea.ps1`（全 ASCII，SEA 打包）。
- 版本单源：`lib/version.js` 的 `VERSION`；bump 用 `node scripts/bump-version.js <from> <to>`
  （同步 9 个版本源并自校验）。
- 子进程自我调用 `--internal-*`，按 IS_SEA 分派；`engines.node >= 18.15`。
- 语法检查：`npm run check`（`scripts/check-syntax.js` 自动发现 `bin/lib/scripts/test/gui/web`）。
- 回归：`node test/all.js`（套件清单以 `test/all.js` 为准，不在文档里写死数量）。
- 制品指纹：打包注入 commit/脏树标记，`disk-clean build-info` 输出，
  发布前 `node scripts/fingerprint.js check` 断言“制品 == 源码”。

### C. GitHub 上传与发布门禁（v0.7.1 起为硬性）
- 凭据走 `scripts/credentials.js`：环境变量优先，回退 `~/.disk-clean/credentials.json`
  （Windows 用户级环境变量只在进程启动时快照，已在运行的会话读不到）。
  fine-grained PAT 需 **Contents: Read and write**；npm 需 **Read and write** 包权限。
- **发布审批只走码头审批（wharf）**：`publish-release.ps1` 第 0 步执行 `approval.js check --wharf-approval <f>`；必须带 `-ApprovalFile`（无则拒绝）。
  流程：`wharf release disk-clean --version v<v>` 生成待审批 → 码头看板「审批」→「通过并执行」→ job 调 `publish-release.ps1 <v> -ApprovalFile <wharf-approval.json>`。
  审批绑定 version + commit == HEAD、confirmed、30 分钟 TTL；带 artifacts 时逐件比 sha256，否则 commit 级 + fingerprint 补字节级。本机 `approval.js confirm` 已停用。
- **CI 不创建 Release**：tag 推送只构建、断言指纹、上传 workflow artifact。
  有 tag 没 Release = 忘了跑发布脚本。
- 发布前置文档：`docs/RELEASE_NOTES-v<ver>.md` 与 `docs/release-guide-v<ver>.md` 缺一即拒。
  指南：`node scripts/dev.js release-guide --version <ver>` 生成后人工补齐。
- 发布状态（2027-01-02）：v0.12.0 已发布 GitHub Release（tag `v0.12.0` → `0349d54`，6 资产，码头审批 `AR-20270102-0001-f851` / job `J-20270102-000212-3383`）；npm 最新 0.7.1（未发布，分发暂停）。当前状态以 `docs/RELEASE-STATUS.json` 为准。
- 看板 provider 当前不带 `-PublishNpm`：码头审批发布只发 GitHub Release；npm 渠道需单独决定与执行并回写文档。
- 发布后收尾：`node scripts/sync-winget.js --version <v> --sha-file gui/dist/disk-clean-setup-<v>.exe.sha256 --date <YYYY-MM-DD>` → `--check` → 临时目录 `winget validate`（目录里只放 YAML）→ 记录 `microsoft/winget-pkgs` PR 状态；npm 发布或明确跳过也必须回写 README/Release Notes/release-sop。

### D. 打包发布
- 资产（6 个）：`disk-clean-setup-<ver>.exe` + `disk-clean-win-x64.exe` + 两个 `.sha256`
  + `SHA256SUMS.txt` + `checksums.txt`。`SHA256SUMS.txt` 由 `publish-release.ps1` 自动生成，
  不需要手工组装。
- Release 非 draft；哈希由脚本回下载核对；CI 最新 run 成功。
- 大文件上传用后台任务 + `--clobber`；上传期间不动源文件。
- npm：`npm publish`（`prepublishOnly` 跑全量测试），OTP 需人手动。

### E. GUI 桌面端（WebView2）
- 三进程：C# 壳 → `engine.exe serve --port <p> --token <t> --web <dir>` → 前端加载 127.0.0.1。
  **位置参数是 `serve`，不是 `--serve`。**
- C# 壳 manifest 是 **`asInvoker`**（不再恒定提权）；需要管理员的 MFT/SMART/配额在缺权限时明确提示。
- serve 层仅绑 127.0.0.1 + Bearer 鉴权（health 除外）；静态托管用 `path.relative` 判定越界。
- 前端零依赖、多模块（`gui/web/` 的 JS 模块由 `index.html` 按序加载，`boot.js` 最后；数量以 `index.html` 为准）。
- 安装器构建顺序：`build-sea.ps1` → `build-installer.ps1`（安装器内嵌引擎 exe）。

## 编码与 PowerShell 铁律

1. UTF-8 **无 BOM** 写文件（PS 5.1 `-Encoding UTF8` 会写 BOM 并按 ANSI 读入）。
2. 跨进程输出严格 UTF-8 解码，失败回退 GBK。
3. `.ps1` 文件全 ASCII（CI pwsh7 下中文会破坏字符串）。
4. PS 5.1 无 `&&`、无三元 `? :`；`ProcessStartInfo` 无 `ArgumentList`；构造调用写单行或 `::new()`。
5. 硬链接回滚必须原子序列（rename 到备份 → 从保留副本复制 → 校验大小 → 删备份），
   禁止整文件读入内存或“先删后写”。
6. **安全闸门单源**：受保护路径/OneDrive 判定只在 `lib/guard.js`，清理白名单只在 `lib/clean.js`。
7. **拒绝要带下一步**：`ok:false + error + hint`，MCP 场景尤其重要（模型会把 error 当指令）。

## 发布前检查清单

- [ ] `node scripts/dev.js doctor`（token、工具链、审批目录、Release/npm 渠道状态）
- [ ] `node scripts/dev.js verify` 全绿（**跳过的步骤不算通过**）
- [ ] `git status` 干净，本地与 `origin/master` 一致
- [ ] `node test/all.js` 全绿
- [ ] `npm run coverage:check` 通过
- [ ] `docs/RELEASE_NOTES-v<ver>.md` + `docs/release-guide-v<ver>.md` 已写并回填状态
- [ ] 两侧产物已构建：`build-sea.ps1` → `build-installer.ps1`
- [ ] `node scripts/fingerprint.js check --require-clean-worktree` 通过
- [ ] **码头审批通过**：`wharf release disk-clean --version v<ver>` 生成待审批 → 看板「审批」→「通过并执行」（job 带 `-ApprovalFile` 调 `publish-release.ps1`）
- [ ] Release 非 draft、6 个资产齐全、哈希一致、CI 绿
- [ ] MCP：`node bin/disk-clean-mcp.js` 起一次，`tools/list` 与能力矩阵 §1 的工具入口一致
- [ ] GUI：serve API 冒烟、headless 零 JS 错误、静默安装 + 下载校验通过

## 完成前验证铁律

> **没有新鲜的验证证据，不许声称完成。**

- 禁用“应该/大概/似乎/看起来正常”；要么给命令与输出，要么说“未验证”。
- 构建类结论必须来自真实产物（`build-info`、`fingerprint.js check`），不能来自“脚本里写了这个参数”。
