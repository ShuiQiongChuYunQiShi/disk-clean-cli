
<!-- WHARF:MEMORY:BEGIN -->
## 长期记忆（归忆）—— 由码头 `wharf memory contract` 写入，请勿删除标记

- **项目 id：`disk-clean`**。调用记忆工具时必须带这个 project；省略会写成全局记忆，之后按项目检索查不到。
- 会话开始 / 切换任务时：调用 `wharf_memory_context`（或 `wharf cap run memory --project disk-clean -- context`）取回项目记忆。
- 需要沉淀时：调用 `wharf_memory_remember`，type 取 `fact|preference|decision|gotcha|procedure`；正文写「结论 + 为什么 + 怎么用」。
- 检索经验：`wharf_memory_search`（默认项目作用域；全局检索需显式说明）。
- **不记**：凭据/token/密码、客户数据、一次性临时状态、能从代码直接读到的事实。
- 工具不可用时先跑 `wharf memory doctor`；不要改写成全局记忆绕过项目作用域。
<!-- WHARF:MEMORY:END -->
