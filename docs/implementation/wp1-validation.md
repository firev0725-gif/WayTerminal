# WP1 单终端纵向切片验证记录

状态：通过
日期：2026-07-24
分支：`feat/terminal-vertical-slice`
远端写入：无

## 1. 验证范围

本次只完成 WP0 与 WP1：

- pnpm workspace 与 `apps/desktop`
- Electron Main、沙箱 Preload、Vue Renderer
- xterm.js → 窄 Preload API → Zod 校验的 Typed IPC → node-pty
- 固定启动 `pwsh.exe -NoLogo -NoProfile`
- 输入、输出、UTF-8、Resize、Ctrl+C
- PTY/IPC 错误的可见 UI 与结构化日志
- 原生窗口关闭确认与完整 Windows 进程树清理

未实现 Workspace、Session 持久化、SQLite、分屏、WSL、Prompt Composer、Agent Status 或任何 Agent Adapter。

## 2. 验证环境

- Microsoft Windows 10 专业版 22H2，`10.0.19045`，x64（V1 正式目标 Windows 11 x64 尚未验证）
- Node.js `v24.18.0`
- pnpm `11.10.0`
- PowerShell `7.6.3`
- Electron `43.2.0`
- node-pty `1.1.0`
- Git `2.55.0.windows.2`
- Java `1.8.0_491`

Electron 官方二进制下载在当前网络环境中长时间无进度。本机验证仅在安装阶段临时使用 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 执行 Electron 自带的 `install.js`；该镜像没有写入仓库或产品运行逻辑。`pnpm-workspace.yaml` 已明确允许 `electron`、`esbuild` 和 `node-pty` 的必要构建脚本。

## 3. 自动化门禁

以下命令在最终源状态上全部返回退出码 0：

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

测试结果：

```text
Test Files  6 passed (6)
Tests       21 passed (21)
```

覆盖内容：

- 真实 PowerShell spawn 成功、输入、输出和 UTF-8
- spawn 失败的 typed error、错误链和结构化上下文
- Ctrl+C 中断前台 `Start-Sleep` 后继续执行命令
- 初始尺寸和 Resize 非法值
- 合法 Resize
- shell 与嵌套 PowerShell 子进程树清理并确认 PID 消失
- PTY exit 只发布一次并保留退出码
- 重复 stop 和未知 Run 立即返回 `UNKNOWN_RUN`
- 不记录终端内容，只记录输入字节数和生命周期元数据
- Renderer 不能选择任意 executable
- Preload 不暴露原始 `ipcRenderer`，订阅可精确注销
- IPC payload/response 校验、真实数据转发和可达 Renderer 的 typed failure
- Renderer 将 IPC 启动失败写入可见错误状态
- 关闭确认期间失去最后窗口时，状态机升级为强制清理而非留下无窗口后台进程
- 清理失败会中止 quit 并上报，不会吞错

## 4. 真实窗口验证

### 4.1 `pnpm dev`

首次运行发现 Vite 只监听 `::1`，当前 Windows 对 IPv6 loopback 连接返回拒绝，Electron Renderer 无法加载。根因修复为开发服务器显式绑定 `127.0.0.1`。

修复后：

```text
Local: http://127.0.0.1:5173/
pty.start.succeeded pid=30176 cols=135 rows=27
pty.resize.succeeded cols=135 rows=26
```

Electron、Vue、Preload、IPC 和 PowerShell 均启动；使用原生关闭确认退出后，dev server、Electron 和 PTY PID 全部消失。

### 4.2 命令、中文与 Ctrl+C

在真实 xterm 窗口中通过键盘事件执行并观察到：

```text
Get-Location
Get-ChildItem
git --version       → git version 2.55.0.windows.2
node --version      → v24.18.0
java -version       → java version "1.8.0_491"
Write-Output 中文烟测
```

随后执行 `Start-Sleep -Seconds 30`，发送真实 Ctrl+C 键事件，再执行标记命令，观察到 `WAY_CTRL_RECOVERED`，证明终端仍可继续交互。

### 4.3 Resize

连续改变真实 Renderer viewport 后，xterm 可见区域和 PTY 日志同步变化：

```text
135x26 → 103x20 → 139x25 → 135x26
```

没有发现错位、进程退出或 IPC 错误。

### 4.4 启动失败 UI

以不包含 PowerShell 7 的精简 `PATH` 启动同一 production build，真实 Renderer 显示：

```text
PTY_SPAWN_FAILED
PowerShell could not continue
Failed to start PTY executable pwsh.exe in ...: File not found
Retry
```

Main 同时记录 `pty.start.failed` 和 `ipc.request.failed`，包含 executable、cwd、尺寸、耗时以及完整 cause chain；没有隐藏 fallback。

### 4.5 原生关闭与进程树

真实 production 窗口中的 shell PID 为 `37752`，并从终端启动嵌套 PowerShell PID `35448`。向窗口发送原生 `WM_CLOSE` 后，系统对话框显示：

```text
Stop the active terminal?
Stop and exit
Cancel
```

选择 `Stop and exit` 后验证 Electron PID、shell PID `37752` 和子进程 PID `35448` 均不存在。结构化日志顺序为：

```text
pty.stop.started
pty.exit.observed
pty.stop.succeeded
app.shutdown.succeeded
```

该次完整清理耗时约 `1.30s`。

## 5. 实现期间定位并修复的根因

1. node-pty 在 Windows 上直接调用 `.kill()` 会与 ConPTY 关闭竞争，触发 `conpty_console_list_agent` 的 `AttachConsole failed`。Windows 清理改为 `taskkill.exe /PID <pid> /T /F`，并等待真实 node-pty exit 事件且设置 5 秒硬超时。
2. Preload 最初把 `zod` 外部化；Electron sandbox 不能 `require('zod')`，导致 Preload 加载失败和空白 Renderer。构建配置现将 Zod 打进 Preload，同时继续外部化 Main 的原生依赖。
3. 当前机器的 Vite IPv6 loopback 不可达。Renderer dev server 现固定绑定 `127.0.0.1`。
4. 脚本级关闭可能在异步确认期间造成“最后窗口已失去”的竞争。关闭状态机现在能把该状态升级为完整清理，确保 V1 不留下无窗口后台 PTY。

## 6. 当前边界

- WP1 验证壳会在 mount 时启动唯一 PowerShell，用于满足单终端硬门禁；引入持久 Session/Run UI 时必须恢复 ADR-0008 的“用户显式启动”行为。
- Windows 11 x64 尚未在本机验证。
- 没有安装包；原生模块打包属于 WP11。
- 没有任何 Agent 专属逻辑。下一阶段仍应从 WP2 开始，不得跳到 Grok Adapter。
