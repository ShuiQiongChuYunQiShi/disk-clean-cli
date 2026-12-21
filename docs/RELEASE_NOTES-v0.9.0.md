# disk-clean v0.9.0 发布说明

> 主题：**AI 接入从"命令封装"变成"可审计的两阶段代理协议"，并补上相似图片检测。**
> 本版有一个 breaking change（MCP 执行契约），也是第一个带运行期依赖的版本。

---

## 一、Breaking change：MCP 破坏性工具需要两阶段确认

此前 `confirm:true` 只证明"调用方想执行"，不证明"调用方看过要执行什么"。现在：

1. 先以默认参数（dry-run）调用 `disk_clean` / `disk_organize` / `disk_dedup`；
2. 返回结果里带 `confirmToken`；
3. 再以 `confirm:true` + 该 token 调用，且**原样传回** dry-run 展示的 type/paths。

token 的性质：

| 性质 | 实现 |
|---|---|
| 绑定内容 | 工具、动作、规范化后的 type/paths、最近报告指纹 |
| 作用域 | 单个 MCP 连接（`lib/mcp/server.js` 的 session） |
| 时效 | 10 分钟 |
| 次数 | 成功使用一次即作废 |
| 篡改检测 | 任何绑定字段变化都会拒绝，并提示重新 dry-run |

**为什么值得 breaking**：执行的内容由 token 决定，而不是由第二次调用的参数决定。
AI 客户端常见的失误是"预览 A、执行 B"，这个契约在协议层消除了它。

## 二、新能力

- **相似图片检测**：`disk-clean similar [roots...]` 与 MCP `disk_similar_images`（只读）。
  解码 JPEG/PNG → 9×8 灰度 → dHash → 8 段索引预筛 → 并查集分组。
  **相似 ≠ 完全相同**，结果只列组和路径，不删除任何文件。
- **渐进式读取**：`disk_report` 的数组 section 支持 `offset`，返回 `total` / `nextOffset`；
  `disk_scan` 在返回里给出分页指引，避免一次把整份建议清单塞进上下文。
- **`npm run bench`**：同一根目录下对比 walk 与 MFT 的耗时，环境相关，不纳入 CI。
- **`exports` map**：第三方或 AI 可以直接 `require('disk-clean/mcp/tools')`，
  不必深入 `lib/`。

## 三、修复

- **发布门禁参数丢失（P0）**：`publish-release.ps1` 里一行粘连的 PowerShell
  (`Write-Output ... $gateArgs = @(...)`) 让 `$gateArgs` 永远为空，本地与码头审批都无法
  通过门禁，而且错误信息误报成"没有审批"。新增 `release-gate-args` 回归测试。
- **MFT 预扫不响应取消**：同步读取循环现在检查取消信号，SIGTERM 不再需要等整盘读完。
- **进度阶段跳变**：walk 阶段也写 `phase:'walk'`。
- **覆盖率门禁**：每文件底线 + 关键模块阈值，并接入 CI。
- **语法检查单一来源**：`scripts/check-syntax.js` 发现式检查，CI 与本地不再各维护一份清单。

## 四、工程与供应链

- Actions 全部 pin 到 commit SHA；`checkout` 关闭凭据持久化，`setup-node` 关闭包缓存。
- 新增 `zizmor` workflow（Actions 安全审计）与 `dependabot.yml`（7 天冷却）。
- 运行期依赖：`jpeg-js`、`pngjs`（纯 JS）。CI 从"零依赖"断言改为白名单断言。
- WinGet 清单更新到 0.8.1 并通过 `winget validate`；**尚未提交 PR**。
- `doctor` 增加"新版本可用"只读提示。

## 五、验证

- 全量套件：31/31（29 个套件 + 2 个 T1 自检）。
- 行覆盖率：84.45%（全局阈值 81%，每文件底线 30%）。
- `uvx zizmor .`：0 findings（此前 13 个，7 个 high）。
- `winget validate`：三份清单在临时目录中联合校验通过。
- 每个新门禁都做了注入验证（放回缺陷必须变红），见对应提交说明。

## 六、发布前追加整改（2026-12-16，同属 v0.9.0）

> `181fbf4` 之后还有 11 个发布前整改提交；v0.9.0 尚未打 tag/Release，发布时应一并包含。

- **dedup 回滚记录逐组落盘**：每组硬链接成功后立即写入 `dedup-map.json`，中途崩溃仍可回滚；
  CLI 记录真实 keep/size。
- **MCP E2E 对齐两阶段 token 契约**：覆盖无 token / 篡改 paths / 复用 token 负例。
- **doctor 分渠道显示发布状态**：GitHub Release 与 npm 分别报告，不再把未发布显示成“已是最新”。
- **若干门禁与边界加固**：organize rollback token 绑定批次摘要；similar 文件根准入与目录一致；
  coverage 未采集文件 fail-closed；token 会话清理与上限；config set 只接受已声明标量键；
  报告指纹改内容哈希；构建链 fail-closed；两个 `.ps1` 恢复全 ASCII。
- **文档与实现对齐**：README（v0.9.0 未发布、npm 0.7.1、依赖白名单）、CAPABILITY-MATRIX、
  RELEASE-PLAYBOOK（asInvoker）、SECURITY.md、skills。

### 2026-12-21 复盘复核

- 全量套件：33/33（31 个套件 + 2 个 T1 自检，新增 `e2e-cleanup` 与 `ps1-ascii`）。
- 行覆盖率：84.11%（全局阈值 81%，每文件底线 30%）。
- 新增门禁均做注入验证（放回缺陷必红）；runner 不触碰真实 `~/.disk-clean`（T1 通过）。

## 七、已知限制

- MCP 仍是同步 `tools/call`，没有流式进度或 job id；渐进式读取是分页，不是推送。
- 相似图片只支持 JPEG/PNG；HEIC/WebP 等未支持。
- 发布脚本的 `-ApprovalFile` 路径目前只有伪造审批文件的测试，
  真实端到端发布仍是发布时的最终验证。
- WinGet PR、build attestation 均未做。
