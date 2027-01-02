# 发布审批：码头审批（唯一路径）

> 文档状态：现行 ｜ 最后校验 2027-01-02

> 自 2027-01-02 起，发布审批**只走码头审批（wharf）**：本机人工审批（`approval.js confirm` /
> `--session` / `request` / `list` / `revoke`）已停用；`publish-release.ps1` 必须带 `-ApprovalFile`
> （码头审批文件），否则直接拒绝。

## 唯一路径：码头审批

1. 发起待审批（AI/执行者可做）：
   ```powershell
   wharf version start disk-clean --version v<ver> --title "..."   # 活动版本（若已启动可跳过）
   wharf test disk-clean                                           # 当前 commit 的有效测试证据（EV-...）
   wharf release disk-clean --version v<ver>                       # 无审批时自动生成待审批 AR-...
   ```
2. 人签发（只能由人）：码头看板「审批」→ 待审批 → 点「通过并执行」（渠道 `ui`、`method=ui-click`；代理不得代点/代签）。
3. 码头 job 调用 `providers.release`：
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\publish-release.ps1 <ver> -ApprovalFile <wharf-approval.json>
   ```
4. `publish-release.ps1` 第 0 步执行 `scripts/approval.js check --version <ver> --wharf-approval <file>`（唯一接受的门禁形态）：
   - 校验 version 精确匹配、`confirmed:true`、批准人、TTL、`commit == 当前 HEAD`；若码头审批带 `artifacts`，逐件比对 sha256；
   - 不带 `artifacts` 时是 **commit 级绑定**；字节级由 `scripts/fingerprint.js`（产物 `build-info` 的 commit == HEAD）与安装器内嵌引擎哈希断言补上；
   - 没有 `--yes` / `--force` / `--skip-approval`；`approval.js confirm` 等本地命令一律输出"已停用"并退出 1。
5. 发布后脚本回写 `docs/RELEASE-STATUS.json`（github released + tag/commit/资产 sha256）；回下载校验在脚本内。

## 看板怎么触发

`wharf.project.json` 声明了 `providers.release`（`{version}` 与 `{approvalFile}` 由码头替换）。看板/CLI 发起（`wharf release disk-clean --version <版本>`）时，码头校验工作区干净、当前 commit 有有效测试证据、审批；把 `{version}` 与 `{approvalFile}` 替换进 args 后执行 `publish-release.ps1`，项目自己的门禁再校验一次审批。

前置条件（码头侧）：工作区干净 + 当前 commit 有有效测试证据 + 审批未过期（待审批 TTL 24h；批准记录 TTL 由 `disk-clean.config.json` 的 `approvalTtlMinutes`=30 控制）。

## 分工：谁证明什么

- **码头负责「人点没点」**：看板界面、待办留痕、审批记录（`confirmed:true`、批准人、时间、commit）。
- **`approval.js` 负责「批的是不是这份源码/字节」**：校验 version + commit == HEAD、TTL、confirmed；带 artifacts 时逐件比对 sha256；无 artifacts 时 commit 级 + `fingerprint.js` 补字节级。
- **诚实说明**：码头 release 审批通常没有 `artifacts` 字段（预检时产物未必存在），因此绑定强度是 commit 级 + fingerprint 的 commit 断言；安装器字节绑定依赖"同一 commit 的构建流程"（`build-installer.ps1` 写 `.engine.sha256`，发布脚本 fail-closed 校验）。

## 风险分级（commands）

`wharf.project.json` 的 `commands[]` 让 `wharf run` 不再把只读命令按 write 处理：

- `read`：`scan` / `report` / `drives` / `health` / `audit` / `doctor` / `build-info` /
  `mftscan` / `quota` / `similar` / `oddities` / `organize plan` / `schedule list` / `config show` /
  `recycle list` / `approval.js check`
- `write`：`schedule` / `config` / `serve` / `mcp` / `recycle` / `recycle restore`
- `destructive`：`clean` / `organize apply|rollback` / `dedup` / `dedup --hardlink` /
  `dedup rollback` / `fix-shortcuts`

未登记的命令仍按 write（fail-closed）。`approval.js` 的本地签发命令（`request`/`confirm`/`list`/`revoke`）已停用并从清单移除；`approval.js check` 只接受 `--wharf-approval`。

## 已知限制：前缀匹配

`wharf.project.json` 里 `dedup --hardlink` / `dedup rollback` 的专门条目，对
`dedup <root> --hardlink` 这种参数顺序**不生效**：匹配只看 argv 前缀，根目录参数一插进来，
前缀就断了。因此 `dedup` 基础条目必须按最坏情况（destructive）登记。

- 代价：只读的查重也会要求审批。
- 反面（不这么做）：`dedup <root> --hardlink` 会落到 write 条目，一次会合并文件的操作用
  write 级审批就能过。
- 上游改进请求：已向 wharf 提交（希望按 flag 集合而不是前缀匹配）。在它实现之前，
  这里保持保守分类；修改前请先重读本节与 `wharf.project.json` 的 commands。

## 实测证据

- v0.8.1（2026-12-08）经看板走通：待审批 `AR-20261208-0010-9898` → job `J-20261208-000155-2dc9` 成功（127 秒），GitHub Release 6 个资产，`checksums.txt` 与本地产物 sha256 一致（commit `2298b0e`）。
- v0.9.0（2026-12-21）经看板走通：待审批 `AR-20261221-0006-4f85`（批准人 杜泽军）→ job `J-20261221-000178-f872` succeeded；证据 `EV-20261221-001`（34/34）；tag `v0.9.0` → `5af7f1a`，GitHub Release 6 个资产。
- **v0.12.0（2027-01-02）经看板走通**：`wharf test` 证据 `EV-20270102-002`（绑定 `0349d54`）→ 待审批 `AR-20270102-0001-f851` → 看板「通过并执行」→ job `J-20270102-000212-3383` succeeded（149s）；tag `v0.12.0` → `0349d54`，GitHub Release 6 个资产；`RELEASE-STATUS.json` 回写 engine `6dcc32b6…` / installer `2b61f8b4…`。
- v0.10.0 / v0.11.0（2026-12-23 / 2026-12-26）曾走本地审批（`approval.js confirm --session`）——**这是被纠正的漂移**：2027-01-02 起本地审批已停用，只保留码头审批。
- 环境问题记录（历史）：wharf job 的 PATH 比交互式 shell 窄 → node/git/gh 显式解析并注入 PATH（脚本已内置）。

## 边界

- `approval.js` 的能力上限不变：本机文件门禁拦不住"能任意写文件"的代理；真正的边界是发布凭据不出现在该代理可达的环境里。
- 本地 `approval.js confirm`/`--session` 不再可用；历史审批文件（`~/.disk-clean/approvals`）仅保留，不参与发布门禁。
