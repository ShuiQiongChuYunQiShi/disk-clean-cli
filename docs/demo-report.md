# 磁盘扫描报告

> 文档状态：历史归档（示例输出，不代表现状） ｜ 最后校验 2026-12-27
> 生成方式：隔离临时合成目录 + 当前构建（engine.run --roots <合成树> --suggest --no-mft），不读取真实磁盘。

> 生成时间：2026-12-27T14:24:08.333Z ｜ 耗时：0.0 秒 ｜ 状态：done

## 概览

| 项目 | 数值 |
|---|---|
| 扫描范围 | C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC |
| 总大小 | 56.3 MB |
| 文件数 | 11 |
| 目录数 | 26 |
| 空目录 | 1 |
| 应用/游戏库 | 0 B（0 个文件，仅统计不深度分析） |

## 类别统计

| 类别 | 文件数 | 大小 | 占比 |
|---|---|---|---|
| 压缩包 | 1 | 51.0 MB | ███████████░ 90.6% |
| 图片 | 2 | 2.5 MB | █░░░░░░░░░░░ 4.4% |
| 媒体 | 1 | 1.5 MB | ░░░░░░░░░░░░ 2.7% |
| 应用数据 | 5 | 962 KB | ░░░░░░░░░░░░ 1.7% |
| 临时 | 1 | 300 KB | ░░░░░░░░░░░░ 0.5% |
| 文档 | 1 | 80.0 KB | ░░░░░░░░░░░░ 0.1% |

## 文件年龄分布（按修改时间）

| 年龄 | 大小 | 文件数 |
|---|---|---|
| <30d | 5.3 MB | 10 |
| 30-90d | 0 B | 0 |
| 90-365d | 0 B | 0 |
| 365-730d | 0 B | 0 |
| >730d | 51.0 MB | 1 |

## 大文件 Top 10

| # | 文件 | 大小 |
|---|---|---|
| 1 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Documents\old-archive.zip` | 51.0 MB |
| 2 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Videos\demo.mp4` | 1.5 MB |
| 3 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Pictures\photo-a.jpg` | 1.3 MB |
| 4 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Pictures\photo-b.jpg` | 1.3 MB |
| 5 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\$Recycle.Bin\S-1-5-21-1\old.bin` | 600 KB |
| 6 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\AppData\Local\Temp\demo-cache\a.tmp` | 300 KB |
| 7 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\AppData\Local\uv\cache\archive-v0\pkg.bin` | 150 KB |
| 8 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\AppData\Local\D3DSCache\f.bin` | 120 KB |
| 9 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\AppData\Local\Microsoft\Edge\User Data\Default\Cache\Cache_Data\x.bin` | 90.0 KB |
| 10 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Documents\report.docx` | 80.0 KB |

## 大目录 Top 10

| # | 目录 | 大小 | 文件 |
|---|---|---|---|
| 1 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC` | 56.3 MB | 11 |
| 2 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo` | 55.7 MB | 10 |
| 3 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users` | 55.7 MB | 10 |
| 4 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Documents` | 51.1 MB | 2 |
| 5 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Pictures` | 2.5 MB | 2 |
| 6 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Videos` | 1.5 MB | 1 |
| 7 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\AppData\Local` | 660 KB | 4 |
| 8 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\AppData` | 660 KB | 4 |
| 9 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\$Recycle.Bin\S-1-5-21-1` | 600 KB | 1 |
| 10 | `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\$Recycle.Bin` | 600 KB | 1 |

## 可执行摘要

| 项目 | 可释放 | 风险 | 建议动作 |
|---|---|---|---|
| 清理老旧文件（用户区） | 51.0 MB | medium | 清理（移入回收站） |
| 删除重复文件 | 1.3 MB | medium | 清理（移入回收站） |
| 清理临时与缓存文件 | 660 KB | low | 清理（移入回收站） |
| 删除空文件夹 | 0 B | low | 清理（移入回收站） |

## 智能建议（4 类）

### 1. 清理老旧文件（用户区）（风险：medium）

修改时间超过 365 天且 ≥ 50.0 MB（用户区，不含云同步；可用 clean old-files --older-than <时长> 进一步筛选）

- 涉及大小：51.0 MB

| 路径 | 大小 |
|---|---|
| `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Documents\old-archive.zip` | 51.0 MB |

### 2. 删除重复文件（风险：medium）

保留路径最短者，其余移入回收站（范围：用户区 + 扫描根浅层）

- 涉及大小：1.3 MB

| 保留 | 可删除数 | 每组大小 |
|---|---|---|
| `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\Pictures\photo-b.jpg` | 1 个 | 1.3 MB |

### 3. 清理临时与缓存文件（风险：low）

临时文件/浏览器缓存/预读取等，删除后可重新生成

- 涉及大小：660 KB

| 项目 | 大小 |
|---|---|
| 用户临时目录 | 300 KB |
| uv 缓存 | 150 KB |
| DirectX 着色器缓存 | 120 KB |
| 浏览器缓存 | 90.0 KB |

### 4. 删除空文件夹（风险：low）

共 1 个空文件夹

- 涉及大小：0 B

| 路径 | 大小 |
|---|---|
| `C:\Users\ADMINI~1\AppData\dsk-demo-tree-KEThWC\Users\Demo\EmptyFolder` | — |

---
*由磁盘分析助手生成。完整 JSON 建议明细见同目录 .json 报告文件。*