# disk-clean v0.8.1 发布说明

> 文档状态：版本快照（当时事实，不代表现状） ｜ 最后校验 2026-12-22

> 主题：**发布审批接入码头看板**。此前发布审批只能用命令行手工签发；
> 现在看板点「通过并执行」也能驱动同一个发布脚本。两层门禁都保留。

---

## 一、两种签发方式

| 方式 | 入口 | 绑定强度 |
|---|---|---|
| 命令行 | `node scripts/approval.js confirm --version <v> --by "<名字>"` | **字节级**：每个产物的 sha256 |
| 码头看板 | 看板「审批」页点「通过并执行」 | **commit 级**：版本 + commit + confirmed |

分工说清楚：

- **码头管「人点没点」**：看板界面、待办留痕、审批记录。
- **`approval.js` 管「批的是不是这份字节」**：命令行审批逐件比对 sha256；
  码头审批校验版本、`confirmed:true`、TTL、commit == 当前 HEAD，
  若审批带 `artifacts` 也同样逐件比对。

**诚实说明**：码头 release 审批通常不带 `artifacts`（发版预检时产物未必存在），
所以它只能证明「人批准了这个 commit」。产物字节由 `scripts/fingerprint.js`
（产物 `build-info` 的 commit == HEAD）补上。这不是本项目能单方面加强的部分。

## 二、看板怎么触发

`wharf.project.json` 声明了：

```json
"providers": {
  "release": {
    "cmd": "powershell",
    "args": ["-ExecutionPolicy", "Bypass", "-File", "scripts/publish-release.ps1",
             "{version}", "-ApprovalFile", "{approvalFile}"]
  }
}
```

看板或 `wharf release disk-clean --version 0.8.1` 发起时，码头校验工作区干净、
测试证据、审批，然后把 `{version}`/`{approvalFile}` 替换进参数并执行。
`publish-release.ps1` 的第 0 步门禁仍会再校验一次审批。

## 三、风险分级

清单的 `commands[]` 让 `wharf run` 区分只读与破坏性命令：
`scan`/`health`/`doctor`/`report`/`drives`/`audit` 等为 read；
`clean`/`organize apply|rollback`/`dedup --hardlink|rollback`/`fix-shortcuts` 为 destructive；
未登记命令仍按 write（fail-closed）。

## 四、对使用者的影响

本次仍是 **GitHub Release only**，npm 渠道未更新（最新版仍为 0.7.1）。
本版没有改变扫描/清理行为，只改变发布工具链与权限分级。

## 五、证据

```text
清单校验：通过
approval-gate：27 项断言（放行 2 项、拦截 25 项）
无审批负例：Release blocked: no valid human approval for v0.8.1.  [exit=1]
码头审批正例：✓ 发布审批有效：v0.8.0 by 杜泽军（码头看板审批）
commit 不匹配负例：✗ 发布被拦截：码头审批的 commit 与当前 HEAD 不一致  [exit=1]
全量测试：26/26 passed
```

完整说明见 [WHARF-APPROVAL.md](WHARF-APPROVAL.md)。
