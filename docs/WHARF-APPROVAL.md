# 发布审批：命令行与码头看板

> 本文记录 v0.8.1 起的两种签发方式，以及它们**各自**能证明什么。
> 不要把它读成"码头替代了原门禁"——不是事实。

## 两种签发方式

| 方式 | 命令 / 入口 | 审批文件 | 绑定强度 |
|---|---|---|---|
| 命令行 | `node scripts/approval.js confirm --version <v> --by "<名字>"` | `~/.disk-clean/approvals/release-<v>.json` | **字节级**：每个产物的 sha256 |
| 码头看板 | 看板「审批」页点「通过并执行」 | `~/.config/sop/approvals/approval-release-<v>-<ts>-<id>.json` | **commit 级**：版本 + commit + confirmed |

两者都通过 `scripts/approval.js check` 校验，`scripts/publish-release.ps1` 第 0 步的硬门禁不变：

```powershell
# 命令行审批
powershell -File scripts/publish-release.ps1 0.8.0

# 码头看板审批（看板触发时由 {approvalFile} 传入）
powershell -File scripts/publish-release.ps1 0.8.0 -ApprovalFile <wharf-approval.json>
```

没有 `--yes` / `--force` / `--skip-approval`，两种来源都一样。

## 分工：谁证明什么

- **码头负责「人点没点」**：看板界面、待办留痕、审批记录（`confirmed:true`、批准人、时间、commit）。
- **`approval.js` 负责「批的是不是这份字节」**：
  - 本机审批：逐件比对产物 sha256（批准后重新构建 → 哈希变 → 拒绝）。
  - 码头审批：校验版本一致、`confirmed:true`、TTL、**commit == 当前 HEAD**；
    若码头审批带了 `artifacts`，同样逐件比对 sha256。
    没有 `artifacts` 时只到 commit 级，字节级由 `scripts/fingerprint.js`
    （产物 `build-info` 的 commit == HEAD）补上。

**诚实说明**：码头 release 审批通常**没有** `artifacts` 字段——码头发版流程在预检时
产物未必存在。因此码头审批的绑定强度是 commit 级，不是字节级；这不是本项目的实现选择，
而是码头审批文件的实际内容。安装器的字节绑定仍依赖"同一 commit 的构建流程"，无法由码头审批单独证明。

## 看板怎么触发

`wharf.project.json` 声明了 `providers.release`：

```json
"providers": {
  "release": {
    "cmd": "powershell",
    "args": ["-ExecutionPolicy", "Bypass", "-File", "scripts/publish-release.ps1",
             "{version}", "-ApprovalFile", "{approvalFile}"]
  }
}
```

看板/CLI 发起发布（`wharf release disk-clean --version 0.8.0`）时，码头：

1. 校验工作区干净、测试证据（`wharf test disk-clean`）、审批；
2. 把 `{version}` 与 `{approvalFile}` 替换进上面的 args；
3. 执行 `publish-release.ps1`，项目自己的门禁再校验一次审批。

前置条件（码头侧）：工作区干净 + 当前 commit 有有效测试证据 + 审批未过期。
`publish-release.ps1` 内部还有指纹断言与发布后回下载校验。

## 风险分级（commands）

`wharf.project.json` 的 `commands[]` 让 `wharf run` 不再把只读命令按 write 处理：

- `read`：`scan` / `report` / `drives` / `health` / `audit` / `doctor` / `build-info` /
  `mftscan` / `quota` / `organize plan` / `schedule list` / `config show` /
  `approval.js check|request|list`
- `write`：`dedup`（不带破坏性参数时）/ `schedule` / `config` / `serve` / `mcp`
- `destructive`：`clean` / `organize apply|rollback` / `dedup --hardlink|rollback` /
  `fix-shortcuts` / `approval.js confirm|revoke`

未登记的命令仍按 write（fail-closed）。`policy.js` 只做**前缀匹配**：
`dedup C: --hardlink` 这种参数顺序不会命中 `dedup --hardlink` 条目，会落到 `dedup`（write）——
所以 `dedup` 本身登记为 write 而不是 read。

## 实测证据（2026-12-08）

v0.8.1 的发布已经通过看板走通：待审批 AR-20261208-0010-9898 → job
`J-20261208-000155-2dc9` 成功（127 秒），GitHub Release 6 个资产，
`checksums.txt` 与本地产物 sha256 一致（commit `2298b0e`）。

途中暴露并修复的三个环境问题（都是"wharf job 的 PATH 比交互式 shell 窄"）：

1. `node` 找不到 → 脚本显式解析并注入 PATH；
2. `git` 找不到 → 同上；
3. `gh release create` 仍报 "unable to find git executable in PATH" → gh 2.97.0 只在
   **没有 `--repo`** 时调用 `gitTagInfo()`（`create.go:295-296`），因此所有 gh 调用显式带 `--repo`。

```text
# 清单校验
通过

# 风险分级
read         bin/disk-clean.js scan
destructive  bin/disk-clean.js clean
read         bin/disk-clean.js health
read         bin/disk-clean.js doctor
write        bin/disk-clean.js dedup
destructive  bin/disk-clean.js dedup rollback
read         scripts/approval.js check
destructive  scripts/approval.js confirm

# 门禁测试
PASS approval-gate: 27 项断言（放行 2 项、拦截 25 项）

# 负例：无审批
Release blocked: no valid human approval for v0.8.1.  [exit=1]

# 正例 / 负例：码头审批
✓ 发布审批有效：v0.8.0 by 杜泽军（0 分钟前，码头看板审批）
  绑定强度：commit 级（审批绑定 commit；产物字节由 fingerprint.js 断言）
✗ 发布被拦截：码头审批的 commit 与当前 HEAD 不一致  [exit=1]
```

## 边界

- `scripts/approval.js` 的能力上限不变：本机文件门禁拦不住"能任意写文件"的代理；
  真正的边界是发布凭据不出现在该代理可达的环境里。
- 本次没有修改码头仓库（`D:\tool-yunwei`），也没有改动 `~/.config/sop/approvals`
  下的历史审批文件。
