---
name: gui-development
description: 开发/修改 disk-clean 桌面端 GUI（WebView2 原生窗口：C# 壳、引擎 serve 层、零依赖多模块前端、Inno Setup 安装器）。当用户要求修改 GUI 界面、加前端功能、改安装器、构建 GUI 安装包、排查 GUI 启动/渲染/安装问题，或问 GUI 架构/验收点时使用。与 release-sop（发布流程）互补。
---

# gui-development —— disk-clean GUI 桌面端开发 SOP（专项技能）

> 维护元数据：适用版本 v0.9.x ｜ 最后校验 2026-12-21 ｜ 维护人：仓库维护者
> 权威文档（以仓库为准，本文件只放速查）：`docs/RELEASE-PLAYBOOK.md §3.5`（制作 SOP）、
> `docs/GUI-PLAN.md`（设计/验收点，**历史归档**）、`docs/PROCESS-REVIEW.md §7`（GUI 错误清单，**历史**）。
> 新会话先读上述文档 + 本次任务相关源码，再动工。

## 零、架构速记

```
disk-clean-ui.exe（C# WinForms+WebView2 壳，.NET 8 框架依赖单 exe，manifest = asInvoker）
  ├─ TcpListener(IPAddress.Loopback, 0) → 空闲端口 + Guid token
  ├─ spawn engine.exe serve --port <p> --token <t> --web <dir>   ← 位置参数 serve，不是 --serve！
  ├─ 轮询 /api/health 就绪（30s 超时 / 300ms 间隔）
  └─ WebView2 加载 http://127.0.0.1:<port>/（关闭窗口 → KillEngine 进程树）

lib/serve.js（引擎 HTTP 层）
  ├─ 仅绑 127.0.0.1；除 /api/health 外全要求 Authorization: Bearer <token>
  ├─ /api/scan spawn 子进程 --internal-scan + --progress 文件轮询
  ├─ /api/clean 空 paths 自动提取候选（extractCleanPaths，宁拒勿删）
  └─ 静态托管：STATIC_EXT 白名单 + path.resolve 前缀防穿越

gui/web/（零依赖、无打包步骤：index.html 按序加载全部 JS 模块）
  ├─ core.js        共享状态 window.DC、API、i18n、导航、DOM helper（token 由壳注入 window.__DSK_TOKEN__）
  ├─ home-scan.js / home-report.js   首页扫描、进度、报告与清理中心
  ├─ view-*.js      organize / health / dedup / similar / oddities / quota / mft / schedule / config / audit 高级页
  └─ boot.js        最后加载：初始化 i18n、盘符，并拉取最近报告
installer/disk-clean-ui.iss + scripts/build-installer.ps1（框架依赖 + 缺则引导 bootstrapper）
  ├─ 图标三处：csproj ApplicationIcon(app.ico) / iss SetupIconFile / web favicon.svg
  └─ 构建链 step 0 = scripts/make-icon.ps1（System.Drawing → 多尺寸 PNG → PNG-in-ICO）
```

## 一、目录与角色

| 路径 | 角色 | 构建产物 |
|---|---|---|
| `gui/shell/` | C# 壳（DiskCleanUi.csproj / Program.cs / MainForm.cs / app.manifest） | `gui/stage/disk-clean-ui.exe` |
| `lib/serve.js` | 引擎 HTTP 服务层 | 打进 SEA 引擎 |
| `gui/web/` | 前端多模块（改 UI 只动这里） | 原样复制到安装器 `web\` |
| `installer/` | Inno Setup 脚本（版本号由构建链传入/同步） | `gui/dist/disk-clean-setup-<ver>.exe` |
| `scripts/build-installer.ps1` | 全链构建（publish→SEA→组装→ISCC→sha256） | 一键出包 |

## 二、高频坑速查（详见 PROCESS-REVIEW §7，历史清单）

1. **位置参数 vs flag**：spawn 写 `serve --port …`，不是 `--serve …`。
2. **C# Nullable disable**：不写 `?` 注解（CS8632）；`GetArg` 返回 `string.Empty`；
   `??` 对空串无效 → 用 `IsNullOrEmpty`。
3. **C# 引擎重定向**：`StandardOutputEncoding = Encoding.UTF8`；读日志用 `-Encoding UTF8`。
4. **PS 5.1 限制**：无 `&&`、无三元 `? :`、`ProcessStartInfo` 无 `ArgumentList`。
5. **Inno Setup PascalScript**：
   - 函数先声明后使用（无前向引用）；
   - `DownloadTemporaryFile(Url, BaseName, RequiredSHA256OfFile, OnDownloadProgress): Int64`（失败 -1）；
     `BaseName` 只传裸文件名；
   - 运行时检测用文件夹探测 `DirExists + FindFirst('8.0.*')`，不是注册表；
   - 缺 `ChineseSimplified.isl` 时向导英文（程序内双语不受影响）。
6. **Edge headless 验证**：必须 `--headless=new --disable-gpu --user-data-dir=<独立临时目录>`；
   校验 `Uncaught|ReferenceError|TypeError` 为零。
7. **版本单源**：唯一的可写源是 `lib/version.js`；`scripts/bump-version.js` 同步全部派生源，
   `test/version-consistency.js` 守住漂移。不要手改单个文件。
8. **构建顺序铁律**：改 serve.js/web → 重建 SEA → `build-installer.ps1`；
   上传 Release 期间不要重建源文件；`gui/stage|publish|dist` 全部 gitignore。
9. **盘符容量唯一解 = `fs.statfsSync`**；`fs.statSync(root).blocks*512` 是根目录自身块数，严禁。
10. **范围型操作三要件**：默认只选数据盘 + `localStorage` 记忆 + 操作前范围确认；
    服务端缺省 roots 只回退最近报告 `summary.roots`，禁止静默全盘。
11. **PS 5.1 构造调用**：`New-Object Type(` 跨行解析失败 → 单行或 `::new()`；脚本注释全 ASCII。
12. **PS 发中文 JSON**：`-Body ([Text.Encoding]::UTF8.GetBytes($json))` + `charset=utf-8`。
13. **取消与校验**：`POST /api/scan/cancel {job}`；取消测试用临时 report 路径防覆盖。
    `SHA256SUMS.txt` 现由 `publish-release.ps1` 自动生成，不再手工组装。
14. **安装验证两坑**：① 同 AppId 已注册时 Inno 沿用旧目录 —— 正式安装显式
    `/DIR="C:\Program Files\disk-clean"`；② `Start-Process -ArgumentList` 数组按空格拆参，
    传整体字符串含引号。
15. **前端模块化后的静默失效**：新增 `gui/web/*.js` 必须同步 `index.html` 的 script 标签
    与 `test/gui-smoke.js` 的静态资源列表；漏一个就“点了没反应”。

## 三、开发工作流（改前端为例）

1. 改 `gui/web/*` → `node scripts/check-syntax.js`（与 CI 同一份发现式检查）。
2. 快速迭代后端：`node bin\disk-clean.js serve --port <p> --token <t> --web gui\web` → 冒烟 API。
3. 前端渲染验证：Edge headless（见 #6）带 `?token=<t>` 打开，查 DOM 标志与 JS 错误。
4. 改 C# 壳：`dotnet build gui\shell\DiskCleanUi.csproj` 快速失败。
5. 完整回归：`scripts\build-installer.ps1` → 静默安装到测试目录 → 启动 → 健康 + 页面 200。
6. 发布判据：GitHub 下载 setup → 哈希一致 → 静默安装 → 启动 → 健康 → 页面 200。

## 四、验收点（对应 GUI-PLAN.md ①–⑤，历史文档）

- ① 原生窗口、无黑框、引擎 health OK、静态页 200
- ② API：无 token 401 / 带 token 200 / scan 全程 / 静态托管 200
- ③ 前端完整渲染：nav/盘符/真实容量/默认选盘 + 零 JS 错误
- ④ 数据正确性三重断言：`roots==所选`、`totalBytes ≤ 卷容量`、`categorySum==totalBytes`
- ⑤ 安装器：静默安装 EXIT=0、产物齐全、启动即用、缺运行时引导
- ⑥ GitHub 下载 → 校验 → 安装 → 启动全链路

## 五、关键文件指针

| 想看什么 | 读哪个 |
|---|---|
| GUI 制作 SOP | `docs/RELEASE-PLAYBOOK.md §3.5` |
| GUI 设计/验收点（历史） | `docs/GUI-PLAN.md` |
| GUI 错误清单（历史） | `docs/PROCESS-REVIEW.md §7` |
| 壳源码 | `gui/shell/Program.cs`、`MainForm.cs`、`DiskCleanUi.csproj`、`app.manifest` |
| 服务层 | `lib/serve.js` |
| 安装器 | `installer/disk-clean-ui.iss`、`scripts/build-installer.ps1` |
| 图标 | `scripts/make-icon.ps1`、`gui/shell/app.ico`、`gui/web/favicon.svg` |
| 前端 | `gui/web/index.html`（加载顺序/挂载点）、`core.js`（共享状态/API/i18n）、`view-*.js`、`style.css` |
