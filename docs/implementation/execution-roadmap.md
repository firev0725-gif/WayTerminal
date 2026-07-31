# WayTerminal 执行交接路线图

状态：WP0–WP6 与 Preview 基线保持已验证；`feat/git-workbench` 在 `feat/ephemeral-session-shell` 上完成并推送用户批准的 Git 工作台第一切片，包括多 Workspace Repository 发现、FILES／CHANGES 右栏、整文件 stage／unstage、类型化全高 Diff 与 Commit Set 校验。源码与聚焦 Electron 门禁见 `docs/implementation/git-workbench-validation.md`。用户于 2026-07-31 再次确认 WP7–WP10 继续延期，因为四个 CLI 已可直接从终端启动，而快速 Diff 当前更能提升工作效率；后继分支 `feat/git-diff-review-mode` 的第二切片、用户确认的 rail A 可读性 pass、Diff header 原生 caption safe-area follow-up 及用户选择的 two-tier header 已实现，合并门禁为 543/543 tests 与 22/22 聚焦源码 Electron，证据见 `docs/implementation/git-diff-review-mode-validation.md`。
更新日期：2026-07-31

本文是执行模型的起点。它规定实施顺序和阶段门禁；详细接口、数据结构和设计依据仍以根目录实施方案、领域词汇和 ADR 为准。

## 1. 当前仓库事实

- 当前交接工作目录：`D:\Work\WayTerminal`
- 远端目标：`git@github.com:firev0725-gif/WayTerminal.git`
- 本地 `main` 已在 `e7afb9f` 包含 WP1–WP4.5、Preview Distribution 与主题系统；`origin/main` 仍在 `6f17dcd`，后续 push、PR 或安装包发布仍需当次明确授权
- WP2 已在 `feat/wp2-shell-profiles` 完成并验证；设计见 `docs/design/2026-07-24-wp2-shell-profiles-design.md`；证据见 `docs/implementation/wp2-validation.md`
- WP3 已完成并验证；设计见 `docs/design/2026-07-24-wp3-session-persistence-design.md`；证据见 `docs/implementation/wp3-validation.md`
- WP4 已完成、review hardening 并验证；证据见 `docs/implementation/wp4-validation.md`（分支 `feat/wp4-split-layout`）
- WP4.5 Multi-Workspace 已合入 `main` 并完成自动化与隔离真实 Electron 双 Workspace 验收；证据见 `docs/implementation/wp45-validation.md`，设计见 `docs/design/2026-07-25-wp45-multi-workspace-design.md`，决策见 ADR-0010
- `feat/preview-packaging` 完成的 Windows x64 Preview Distribution 与 light/dark 主题系统已在 `a40606b` 合入本地 `main`：隔离数据 Profile、单实例、官方原生预构建校验、ASAR、`win-unpacked`、NSIS 安装器、事务化原生/Renderer 主题同步，以及可机器检索的清理和产物锁失败；证据见 `docs/implementation/preview-packaging-validation.md`，决策见 ADR-0011。它不关闭 WP11
- `feat/wp5-interaction-state` 已从本地 `main` 创建并完成 WP5 实现与验证；设计见 `docs/design/2026-07-26-wp5-interaction-state-design.md`，证据见 `docs/implementation/wp5-validation.md`
- `apps/desktop` 在当前实验分支包含 durable Workspace、Main-lifetime Session／Run、Session-owned PTY 生命周期、fullscreen glass 三栏 UI、受 Main containment 保护的 live FILES，以及已验证的可选 Git 工作台第一、第二切片
- 当前没有 `.codegraph`
- 已建立 pnpm workspace、锁文件、Electron/Vue/TypeScript 构建和测试入口
- WP1 的证据以 `docs/implementation/wp1-validation.md` 为准；OTTY 证据见 `design-qa.md`；WP2 证据见 `docs/implementation/wp2-validation.md`
- 未经当次任务明确授权，不得 push、创建 PR、发布安装包或修改远端

## 2. 执行前阅读顺序

执行模型必须按顺序阅读：

1. `AGENTS.md`
2. 本文
3. `agent-terminal-implementation-plan.md`
4. `CONTEXT.md`
5. 与当前 Work Package 相关的 `docs/adr/*.md`
6. 执行 WP4.5 前阅读 `docs/design/2026-07-25-wp45-multi-workspace-design.md` 和 ADR-0010
7. 修改 Preview 打包或数据 Profile 前阅读 ADR-0011 和 `docs/implementation/preview-packaging-validation.md`
8. 修改 WP5 交互状态层前阅读 `docs/design/2026-07-26-wp5-interaction-state-design.md` 和 `docs/implementation/wp5-validation.md`
9. 开始 Agent Adapter 前阅读 `docs/research/agent-status-integration-survey.md`
10. 在 `feat/ephemeral-session-shell` 或其后继分支修改启动、Session、布局或 Prompt 行为前阅读 ADR-0012 和 `docs/implementation/ephemeral-session-shell-handoff.md`
11. 修改 Git 工作台前阅读 `docs/design/2026-07-30-git-workbench-design.md`、ADR-0015 和 `docs/implementation/git-workbench-validation.md`
12. 修改 Git Diff Review Mode 前阅读 `docs/design/2026-07-31-git-diff-review-mode-design.md` 与 `docs/implementation/git-diff-review-mode-validation.md`
13. 修改 Git Workspace rail 的宽度、Change Entry 层级、filter 或 collapse 前阅读 `docs/design/2026-07-31-git-workbench-rail-a-design.md`

如果实现需要改变已经锁定的产品或架构方向，先停止编码，更新实施方案、`CONTEXT.md`、`AGENTS.md` 和相应 ADR，再继续。

## 3. 不可越过的约束

- Windows-first；正式目标为 Windows 11 x64，当前 Windows 10 22H2 x64 是尽力兼容门禁
- Electron + Vue 3 + TypeScript + Vite + Pinia + xterm.js + node-pty；Preview Distribution 使用 Electron Builder
- 在 `main` 历史基线中 Session 跨重启持久；在 ADR-0012 实验分支中 Session 只在当前 Main 生命周期保持身份。两者都保持 Session／Run 分离和 cleanup-before-delete
- 不解析 PTY 文本、ANSI、静默时间或退出码来推断 Agent 状态
- Agent Status 使用 Activity、Attention、Integration Health 三轴和显式 capabilities
- Adapter 顺序固定为 Grok Build → Codex → OpenCode → Pi
- Claude Code V1 仅作为普通终端命令
- ADR-0012 实验分支的完整启动原子清空旧 Session 状态，并在 Pane 挂载后自动创建一个 `Shell 1` Run；Renderer-only reload 仍禁止自动创建或复制 Run
- V1 不做托盘或后台运行
- Workspace 是绑定精确本地根目录的持久范围；新 Session 默认使用该根目录，不得回退到 `process.cwd()` 或其他 Workspace
- Active Workspace 只是可恢复的 Renderer 选择；切换不得停止、重启或复制其他 Workspace 的 Main-owned Run
- 打包 Preview、源码开发和显式验收使用相互隔离的 Application Data Profile；同一 Profile 只允许一个 Main 实例
- Preview 原生模块只使用构建前验证过的依赖官方 `win32-x64` 预构建，必须在 ASAR 外；不得复制本机 native build 输出
- 错误必须显式失败并可观察；不得用隐藏 fallback 掩盖失败
- 大规模或实验性工作必须在功能分支进行
- Git 工作台第一切片虽已在 `feat/git-workbench` 实现，仍是 V1 可选能力，不阻塞 V1 门禁，也不得加入 AI、push／PR、hunk staging、冲突编辑、历史／rebase 或把产品扩展成通用 IDE

## 4. 依赖关系

```text
WP0 仓库基线
  ↓
WP1 单终端纵向切片（硬门禁）
  ↓
WP2 Shell 与原生 TUI 兼容
  ↓
WP3 Workspace / Session / Run 持久化
  ↓
WP4 分屏与布局恢复
  ↓
WP4.5 Multi-Workspace（硬门禁）
  ↓
Preview Distribution（自用安装门禁，不关闭 WP11）
  ↓
WP5 Composer / Run 状态 / 未读 / 通知
  ↓
WP6 Adapter 基础设施与三轴状态
  ↓
WP7 Grok Build + 精确 Resume
  ↓
WP8 Codex
  ↓
WP9 OpenCode
  ↓
WP10 Pi
  ↓
WP11 Windows 打包与发布门禁
```

当前实验分支只暂停 WP5 Composer 的可见 UI，不删除其安全契约；这不是重新排序
WP6–WP11。若 ADR-0012 进入生产，必须先把历史 Electron／packaged 矩阵改写为新
启动语义，再宣称发布门禁恢复闭合。

任何 Work Package 未通过验收，不得把其下游任务标记为开始或完成。

## 5. Work Package 0：仓库基线

完成记录：2026-07-24 本地完成。`main` 规划提交为 `ec4ea4d`；实现位于 `feat/terminal-vertical-slice` 及后续 `feat/otty-inspired-shell`。`feat/otty-inspired-shell` 已 push；`main` / WP1 分支的远端拓扑仍待显式决策。

目标：建立可追踪但不包含产品代码的基线。

执行：

1. 确认远端仍是预期仓库，且没有需要保留的远端提交
2. `git init -b main`
3. 配置 `origin`
4. 提交当前规划文档，提交信息建议：`docs: define WayTerminal v1 architecture`
5. 创建 `feat/terminal-vertical-slice`
6. 在功能分支上开始脚手架

验收：

- `git status` 干净
- `main` 只包含规划基线
- 当前分支是 `feat/terminal-vertical-slice`
- 没有未经授权的远端写入

停止条件：

- 远端不是空仓库或出现未知历史
- 工作区出现不属于本计划的未解释改动
- 无法确认远端身份

出现任一条件时停止并报告，不得强推、reset 或覆盖。

## 6. Work Package 1：单终端纵向切片

完成记录：2026-07-24 已实现并通过自动化与真实窗口门禁。详见 [`wp1-validation.md`](wp1-validation.md)。

这是硬门禁。只实现一个可继续演进的 PowerShell 7 终端，不实现产品外围功能。

### 范围

- pnpm workspace
- `apps/desktop`
- Electron Main、Preload、Vue Renderer
- xterm.js → Typed IPC → node-pty
- 默认启动 `pwsh.exe`
- 输入、输出、Resize、Ctrl+C
- PTY 创建失败的明确 UI
- 窗口关闭时清理完整进程树
- PTY 创建、写入、Resize、退出、清理和 IPC 失败的结构化日志

### 明确禁止

- SQLite、Workspace、Session 列表
- 分屏
- WSL
- Grok、Codex、OpenCode 或 Pi Adapter
- Agent Status
- Prompt Composer
- 安装包
- 为以后可能需要而提前抽取 `packages/*`

### 建议内部边界

```text
Renderer TerminalPane
  ↕ narrow preload API
Typed IPC handlers
  ↕ validated request/event contracts
PtyManager
  ↕
node-pty / pwsh.exe
```

- Renderer 不得直接获得 Node 或 Electron 全量能力
- `contextIsolation` 必须开启，`nodeIntegration` 必须关闭
- IPC payload 在边界校验；未知 PTY ID、非法尺寸和非法状态转换立即报错
- 每个关键日志至少带 `runId`、操作、阶段、耗时和错误链；不得记录终端内容或凭证
- 进程清理必须验证子进程树，不以“调用过 kill”代替“确认已退出”

### 自动化验收

执行模型应提供统一脚本，并确保至少通过：

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

必须覆盖：

- spawn 成功与 spawn 失败
- 输入写入和输出转发
- Resize 合法值及非法值
- 重复关闭和未知 ID
- PTY 退出只发布一次
- IPC handler 抛错能到达 Renderer 错误 UI
- 关闭窗口后测试子进程树不再存活

### 手工验收

```text
1. pnpm dev 打开 Electron
2. 自动显示一个 pwsh.exe 终端
3. cd、dir、git、node、java 可执行
4. 中英文输入不丢失、不重复
5. 窗口连续缩放后行列正确
6. Ctrl+C 能中断一个持续运行的前台命令
7. PTY 启动失败时 UI 显示根因
8. 关闭窗口后没有残留测试进程
9. 日志能按 runId 还原创建到清理的完整路径
```

交付证据：

- 自动化命令及结果
- 手工验收记录
- 失败路径日志样例，移除敏感信息
- 对应源文件和测试文件列表

只有以上全部通过，才能开始 WP2。

## 7. Work Package 2：Shell 与原生 TUI 兼容

完成记录：2026-07-24 在 `feat/wp2-shell-profiles` 完成自动化与真实窗口验收。详见 [`wp2-validation.md`](wp2-validation.md)。

范围：

- Shell Profile：PowerShell 7、Windows PowerShell、CMD、WSL Ubuntu
- CWD、环境变量、参数和可执行文件检测
- 复制粘贴、中文路径、中文输入、大量输出
- Vim、tmux、top/htop
- Grok Build、Codex、OpenCode、Pi 只做原生 TUI 兼容测试，不接入结构化状态

验收：

- 不丢字符、不重复字符
- Resize 后 TUI 不错位
- Shell 或 CLI 不存在时显示精确诊断
- 任一 CLI 失败不影响普通终端
- 兼容性结果记录版本、平台和复现命令

## 8. Work Package 3：Workspace、Session、Run 与持久化

完成记录：2026-07-24。自动化、真实 Electron、Renderer reload 重连、多 Session 重启、不洁退出与迁移失败矩阵均通过；证据见 `docs/implementation/wp3-validation.md`。

范围：

- better-sqlite3 初始化和显式 schema migration
- Workspace、Session、Run repositories
- 一个 Session 同时最多一个活跃 Run
- 停止 Run 不删除 Session
- `starting / running / stopping / exited / failed / interrupted`
- 启动事务把没有可靠终态的旧 Run 标记为 `interrupted`
- 应用启动只 hydrate 元数据，不创建任何进程

验收：

- migration 失败时应用明确失败并保留诊断，不自动重建或丢库
- 重启后 Workspace 和 Session 存在，所有 Session 初始未运行
- 仅刷新 Renderer 时，Main-owned 活跃 Run 保持同一 Run ID/PID、重新可控且不会重复创建
- Run 历史含时间、退出信息和停止原因
- 不持久化终端全文、凭证或陈旧 Agent Status 作为当前事实

## 9. Work Package 4：分屏和布局

完成记录：2026-07-25 已实现、完成 review hardening，并通过自动化与真实 Electron 门禁。详见 [`wp4-validation.md`](wp4-validation.md)。分支：`feat/wp4-split-layout`。

范围：

- Split Tree
- 水平/垂直分屏
- 二分屏和四分屏
- 比例调整、关闭 Pane、激活 Pane
- 持久化和恢复布局

验收：

- 布局只引用持久 Session，不引用短暂 Run
- 重启后布局一致但不自动启动进程
- 输入和 Composer 目标始终是当前激活 Pane

## 10. Work Package 4.5：Multi-Workspace

完成记录：2026-07-26 已实现、完成 review hardening，并通过自动化与隔离真实 Electron 双 Workspace 门禁。详见 [`wp45-validation.md`](wp45-validation.md)。分支：`feat/wp45-multi-workspace`。

设计：[`2026-07-25-wp45-multi-workspace-design.md`](../design/2026-07-25-wp45-multi-workspace-design.md)

架构决策：[`ADR-0010`](../adr/0010-explicit-workspace-scope-and-run-independent-switching.md)

范围：

- Workspace catalog，以及创建、重命名、打开和切换
- 自定义名称与精确 Workspace Root；等价 Windows 路径不得重复注册
- schema migration 3：规范化路径键与持久 Active Workspace
- 新 Workspace 原子创建 idle Session 和单 Pane 布局，不创建 PTY 或 Run
- 新建与分屏创建的 Session 默认使用所属 Workspace Root
- 每个 Workspace 独立 Session 列表和 Split Tree
- 移除所有 Primary Workspace / `getPrimaryWorkspace()` 隐式作用域
- Renderer reload 对账并重连所有 Workspace 的 Main-owned Run
- 切换 Workspace 时保留后台 Run 的原 Run ID、PID、输入、输出和控制能力
- Workspace selector、创建空态、根目录不可用警告和结构化日志

明确不做：

- Workspace 删除或 Root 编辑
- Git 状态、Diff、暂存或提交
- 创建/打开 Workspace 时自动启动进程
- 把本地文件侧栏扩展成文件管理器

验收：

- 创建 `AllInOne → C:\Users\11918\work\AllInOne` 与 `Deploy → D:\work\deploy`
- 两个 Workspace 的名称、Session 和布局独立持久
- 新建、分屏以及这些新 Session 的重新启动，其 `Get-Location` 精确等于所属 Workspace Root，无需手动 `cd`
- 重命名不改变 Root、Session、布局、Run ID 或 PID
- 带活跃 Run 切换后返回，仍控制同一 Run，且没有重复 Run
- Renderer reload 时两个 Workspace 的活跃 Run 全部重连，任何三方状态不一致都明确失败
- 已保存根目录缺失或不可访问时仍可查看该 Workspace 元数据，但新建 Session 与启动 Run 明确失败；创建时根目录无效或路径重复也明确失败。所有路径都不得改变 CWD 或回退到其他 Workspace
- 旧 schema-v2 数据原身份迁移；新空数据库不自动创建 Workspace、PTY 或 Run
- 自动化和隔离真实 Electron 双 Workspace 矩阵通过

## 10.1 Preview Distribution：提前自用安装门禁

目的：允许从固定提交安装并日常使用当前产品雏形，同时保证后续源码开发和数据库实验不会影响已安装 Preview。

范围：

- 固定 `appId=com.wayterminal.desktop`、产品名 `WayTerminal` 和预发布版本
- 打包 Preview 默认 `%APPDATA%\WayTerminal`，源码开发默认 `%APPDATA%\WayTerminal Dev`
- 显式 `--user-data-dir` 仅用于可追踪的隔离启动，并始终优先
- 每个数据 Profile 单实例；第二实例聚焦现有窗口，不打开第二个数据库
- Electron Builder 生成 Windows x64 `win-unpacked` 与 NSIS 辅助安装器
- 构建前验证 `better-sqlite3` 与 `node-pty` 官方 `win32-x64` N-API 预构建，并将其放在 ASAR 外
- 卸载保留 Application Data Profile；旧开发数据库不静默导入
- 使用 Phosphor `TerminalWindow` 体系生成应用图标

验收：

- lint、typecheck、全部自动化测试和生产构建通过
- `win-unpacked` 和真实安装后的 EXE 均通过 SQLite、PTY、双 Workspace、reload、restart 与单实例矩阵
- 一次性目录完成静默安装和卸载，未修改项目目录
- 安装包有稳定文件名、版本和 SHA-256；未签名状态明确记录
- 验收只使用显式一次性数据目录，不打开日用 Preview 或开发数据库

该门禁不包含代码签名、自动更新、正式发布兼容承诺和尚不存在的 Grok observer plugin 资源；这些仍属于 WP11。

## 11. Work Package 5：交互状态层

设计：[`2026-07-26-wp5-interaction-state-design.md`](../design/2026-07-26-wp5-interaction-state-design.md)

状态：2026-07-26 已在 `feat/wp5-interaction-state` 实现并验证。Application Shutdown 具备 Run-start gate、in-flight `starting` Run drain、全局 Run 对账、统一 `app-shutdown` 停止原因、并行 Ctrl+C、共享截止时间、Windows 进程树捕获/强制终止/残留 PID 验证、跨失败阶段保留的进程树重试状态、逐阶段可观测 fallible teardown 与仅在完成态调用的显式 Main 终止边界。Main-owned revisioned Run/unread state、严格 readable-pane 确认、交互状态失败的可见 Renderer 通知、migration 4、Typed IPC/Preload、Pinia store、每 Session Prompt Draft/History、精确单次交付和无 PTY producer 的 Main-only NotificationService 均已完成。门禁为 240 项测试、lint、typecheck、生产构建，以及源码、`win-unpacked`、已安装 Preview 各 19 项 Electron 检查；证据见 [`wp5-validation.md`](wp5-validation.md)。

范围：

- Prompt Composer、草稿和历史
- Run State 展示
- 未读状态
- 通知服务基础
- 应用退出确认与活跃 Run 有界清理

验收：

- 长 Unicode 多行 Prompt 只发送到唯一可读 Active Pane 一次；原文进入相关 Run 的历史且可复用
- Draft 在 Session / Workspace 切换和应用重启后保持隔离；保存失败阻止上下文切换
- 隐藏 Session 输出置 unread，精确选择并渲染后清除；PTY 内容不进入 SQLite
- 非零退出码只显示为 Run 诊断；PTY 输出、静默或退出不生成 Agent 完成通知
- 可信结构化通知去重并把点击路由到精确 Workspace / Session；首个 Adapter 前没有生产 producer
- 有活跃 Run 时关闭窗口必须确认；一个共享期限覆盖全部 Run
- 残留 PID 或 teardown / SQLite 失败中止正常退出并显示、记录精确阶段，显式重试后才能完成

## 12. Work Package 6：Adapter 基础设施

在此之前不得实现任何 Agent 专属 Adapter。

状态：2026-07-29 已按依赖序完成 #2–#8；最终验收见 [`wp6-validation.md`](wp6-validation.md)。

- **WP6-01 共享 Adapter 契约（PR #9，已合入 `main`）**：`AgentKind`（持久化 `AgentType` 的一等子集）、能力声明、类型化 probe/降级原因、严格 `AdapterAgentEvent` 信封（只承载事实，不健康 health 事件必须带类型化 reason 与 detail；wire reason 排除 `run_ended`）、revisioned `AgentStatusSnapshot`、`agentStatus:snapshot`/`agentStatus:updated` 通道、`SessionStartRequest` 可选 agent hint。
- **WP6-02 Registry 与参考 Adapter（PR #10，已合入 `main`）**：Main 持有的 `AdapterRegistry`（重复 kind 抛错、`probe` 将每种结果映射为类型化 reason、失败探测保留已检测版本）、`AgentAdapter` 生命周期契约与运行时冻结的 launch input、仅测试的参考 Adapter（不进入生产组装）。
- **WP6-03 事件流水线（PR #11，已合入 `main`）**：每个被观测 Run 一条 `AdapterEventPipeline`，事件进入状态的唯一路径；六阶段有序校验，每次拒绝都以类型化 reason 记入 `agent.event.rejected`，且不跨 bridge 抛异常。契约要点：per-Run token 位于提交包装层而非事件信封内；序列自 0 起步进 1，使 gap 从首个事件即可检测；拒绝只记录丢失、不卡死流（位置前进过本流出现过的任何序号且永不回退）；重复事件不降级。五个契约用例（断连、缺失、乱序、重复、版本不兼容）通过参考 Adapter 的 bridge 脚本化驱动。
- **WP6-04 状态模型（PR #13，已合入 `main`）**：Main 持有的 `AgentStatusModel`，实现 `AdapterEventConsumer`，由流水线直接喂入，轴上不存在第二条写入路径。组合策略：能力门控在**组合时**施加而非存储时，已记录的值不会被后来的能力变更复活；两个 attention 能力都未声明时 `none` 无轴可描述，组合为 `unknown`；未观测形态为 kind/capabilities/source 全 null、两轴 `unknown`、health `healthy`（health 表达"链路正常"而非"存在链路"）；`bridge_disconnected`/`contract_version_mismatch` → `unavailable`，`authentication_failed`/`event_stream_violation` → `degraded`；`run_ended` 只动轴不动 health，且**不覆盖**链路故障自身的诊断；Run 退出只清**待定**轴（`turn_finished`/`none` 由真实事件落定）。revision 按 Session 跨 Run 单调；Snapshot 及嵌套状态冻结、capabilities 复制而非接管，任何状态变化都必须经过 revision 递增、日志与推送。同时关闭 WP6-03 延期的 #12。
- **WP6-05 Run 生命周期接缝与 Main 组装（PR #15，已合入 `main`，`b726e63`）**：`SessionRuntime` 仅新增一个可选 `AgentLaunchSeam`，以运行时自身的词汇（一次启动、一个 Run、一个 Session）表述，因此运行时始终不知道 Adapter 为何物；Main 组装根把 Registry → 流水线 → 模型接到 `AgentLaunchCoordinator` 上。两处接缝调用都有守卫：Adapter 失败既不能阻止 Run 启动，也不能破坏 Run 关闭。未注册 Adapter 时接缝只是一次 `undefined` 判断，既有测试套件原样通过，即 bit-identical 保证。`runFinished` 是可观察的幂等契约，运行时有意从退出回调和启动回滚两条路径通知。
- **WP6-06 Typed IPC 与 Renderer AgentStatus store（PR #17，已合入 `main`，`f73ce60`）**：Main 用共享 Zod schema 校验 Workspace-scoped `agentStatus:snapshot` 请求和自身输出，成功 hydration 后才订阅该 Renderer，并把每个 `AgentStatusModel.onChanged` 结果再次校验后通过 `agentStatus:updated` 推送；坏请求、未知 Workspace 与 Main 输出缺陷分别归入正确的类型化失败。Preload 在 sandbox 边界验证请求、响应与 push。Pinia store 不包含 capability/health 策略，以完整 Snapshot list 替换 hydration scope、保留已到达的更高 revision，并丢弃重复或陈旧 push。Renderer 只在 WP5 Workspace bootstrap 完成全局 Run ownership 对账后 hydrate Active Workspace；reload 从 Main runtime 恢复，完整应用重启从空状态开始。无新 UI chrome、无持久化变更。门禁：384/384 tests、lint、typecheck、production build。
- **WP6-06 自动审核延期项 #18（PR #21，已合入 `main`，`65ca59c`）**：修复 Main subscriber 原先只保存 sender、丢失最后一次成功 hydration 的 Workspace scope，导致 Workspace 切换后把旧 Workspace Snapshot 推入 Active Workspace store 的缺陷。修正后的 `AgentStatusModel.onChanged` 发出冻结的 Main-internal `{ workspaceId, snapshot }` envelope，每个 sender 用下一次成功 hydration 原子替换订阅 scope，并且只接收匹配 Workspace 的变化；共享 Renderer wire Snapshot 不扩张，也不在 push 路径读取 SQLite。Destroyed sender cleanup 先于 scope filter，skip/failure log 同时携带 update/subscriber Workspace。双 Workspace 合约测试钉住 matching delivery、foreign suppression 和 scope replacement。门禁：392/392 tests、lint、typecheck、production build。
- **WP6-07 blocker #14（PR #19，已合入 `main`，`72bd297`）**：在 `fix/wp6-health-reason-policy` 选择“wire narrows”而非让模型静默覆盖 Adapter 声明。共享契约按 reason 分组，只允许 `bridge_disconnected` / `contract_version_mismatch` 配 `unavailable`，`authentication_failed` / `event_stream_violation` 配 `degraded`；同一分组导出 `integrationHealthByDegradationReason`，Main 的 pipeline degradation 直接复用。矛盾 pair 在 validate stage 以 `schema_invalid` 拒绝并按 `event_stream_violation` 降级。桥接事件路径和 pipeline 路径的四种 reason 已用同一组字面量期望钉住。门禁：385/385 tests、lint、typecheck、production build。
- **WP6-07 blocker #16（PR #20，已合入 `main`，`92b6b2d`）**：在 `fix/wp6-dispose-terminal-log` 把“停止事件入口”与“声明 clean close”拆开。Run teardown 一开始即同步 `stopAccepting()`，但只有 `dispose()` 成功才由 pipeline 记录 `agent.bridge.closed`；同步抛错、异步拒绝、2 秒超时和 `observe()` 建桥失败只记录一个 `agent.bridge.failed`。pipeline 统一拥有终态和完整 Adapter/Run/Session 关联，并阻止 clean/failed 双终态。自动审核 P2 揭示 fire-and-forget disposal 会被 `process.reallyExit()` 截断；修正后的 `runFinished` 返回同一 in-flight bounded Promise，SessionRuntime 从同步 exit callback 追踪它，并在 stop、rollback 和 Application Shutdown 成功完成前 drain。Adapter failure 仍被守卫和记录，不会让 Run shutdown reject。门禁：389/389 tests、lint、typecheck、production build。
- **WP6-07 已完成**：聚焦契约 56/56、全量 392/392（48 files）、lint、typecheck、production build 与隔离 fresh-Profile 的源码 Electron 矩阵 19/19 全绿。两次失败点漂移的裸 `waitFor` 时序假红均先检查 `report.json` 与 Main 日志后才复跑，未放宽任何 assertion。WP6 无生产 Adapter、UI chrome、持久化或打包配置变化，故 packaged matrices 按票据明确不在范围内。逐行验收矩阵与报告路径见 [`wp6-validation.md`](wp6-validation.md)。

范围：

- Adapter Registry
- `prepareLaunch`、`observe`、`dispose`
- capabilities 和版本兼容检查
- Activity、Attention、Integration Health Store
- 事件去重、顺序校验、Run/Agent Session 关联
- 断连、缺失、乱序、重复和不兼容版本契约测试

验收：

- 状态事实只来自官方结构化协议
- capability 缺失与集成故障可区分
- Adapter 失效时受影响状态为 `unknown`，基础 PTY 继续
- `turn_finished` 不显示成业务任务成功
- 来源、版本、最后事件和降级原因可追踪

## 13. Work Package 7：Grok Build

排期状态（2026-07-31）：用户确认 WP7–WP10 继续暂停。四个 CLI
已经能作为普通终端命令使用，当前优先投入能直接缩短代码审阅循环的 Git Diff
工作台。该暂停不表示任何 Adapter 已验收，也不调整 Grok → Codex → OpenCode → Pi
的顺序。Preview 证据见
[`preview-0.1.0-preview.2-validation.md`](preview-0.1.0-preview.2-validation.md)。

必须首先阅读 ADR-0006、ADR-0007 和 Agent 状态调研。

范围：

- 检测 Grok 版本及 `--plugin-dir`/Hook 契约
- 随应用发布只读 observer plugin
- 每个 Run 注入 `--plugin-dir`
- 不写用户或项目 Grok 配置
- Run 级本地旁路、随机令牌、事件关联和清理
- `UserPromptSubmit → working`
- `Stop → turn_finished`
- `StopFailure → turn_finished + lastError`
- Attention capability 为 false，UI 显示 `unknown`
- 首次 `--session-id <uuid>`
- 后续精确 `--resume <uuid>`
- 显式“新建 Grok 对话”

验收：

- 用户已有 Hooks、插件和权限规则不被修改或禁用
- 令牌、Run ID 或 Grok sessionId 不匹配的事件被拒绝并记录
- 不依赖未公开 Dashboard/leader socket
- 不使用裸 `--resume` 或 `-c`
- 精确 Resume 失败时不静默新建
- observer 失败会显式降级，但 Grok TUI 和普通终端仍可运行

## 14. Work Package 8–10：其余 Adapter

顺序不可调整：

1. Codex：稳定 Hooks；Activity 和 Approval Attention
2. OpenCode：固定 loopback 端口的原生 TUI + `/event` SSE；Activity、Approval、Input
3. Pi：`pi -e <bridge>`；`agent_start` 和 `agent_settled`，Attention 保持不可观测

每个 Adapter 单独交付、单独契约测试、单独记录支持版本。前一个未验收，不开始下一个。Codex app-server、Grok ACP 和 Pi RPC 不进入 V1。

## 15. Work Package 11：Windows 打包

WP11 在 Preview Distribution 基础上完成正式发布加固，而不是重新引入第二套打包路径。

范围：

- Windows 11 x64 正式目标
- 当前 Windows 10 22H2 x64 尽力兼容验证
- node-pty 与 better-sqlite3 原生模块打包
- 内置 Grok observer plugin 资源
- 安装、升级、卸载和日志位置
- 代码签名、正式版本/升级通道和干净 Windows 11 x64 门禁

验收：

- 干净环境可安装和启动
- 开发版与打包版的 PTY、Preload 和插件资源行为一致
- 卸载不删除用户项目或 Grok 配置
- 打包失败不得通过复制开发环境二进制等临时补丁掩盖

## 16. 可选后续：Git 工作台

它不是 V1 硬门禁。用户已明确在 WP7–WP10 延期期间把快速 Diff 设为当前开发优先项；
这不把任何 Adapter 标记为完成，也不改变其恢复后的固定顺序。

状态（2026-07-31）：用户批准的第一切片已在 `feat/git-workbench` 实现、review
hardened，并以 `8a48ead` 推送。架构见
ADR-0015，完整设计见 `docs/design/2026-07-30-git-workbench-design.md`，可复现证据见
`docs/implementation/git-workbench-validation.md`。

已实现的第一切片：

- 在 Workspace Root 自身和直接子目录中发现多个 Workspace Repository，并由 picker
  显式选择操作目标
- 按未跟踪、未暂存和已暂存分组显示变更文件
- 右栏以 FILES／CHANGES 分段切换；FILES 单击只跟随已发现的包含仓库
- 点击 Change Entry 显示全高行内统一 Diff；untracked 文件经新鲜 status 再确认后
  显示为整文件新增，空文件与其他无文本行变化显示 metadata-only 诊断
- 多选整文件进行 stage / unstage
- 明确展示 Commit Set，并由 Main 在提交前重新读取 staged 集合、拒绝漂移
- 六个 `git:*` channel 通过窄 Preload API；Git 命令只经 `execFile` 参数数组 runner
- 现存文件执行 canonical containment，pathspec 固定 literal；rename mutation 同时
  处理 current／original path，损坏仓库探测不得伪装成“无仓库”
- Git 失败、仓库缺失、二进制或超大 Diff 明确显示诊断
- Git 状态不持久化、不轮询；只在 CHANGES 打开、显式刷新和 mutation 后更新，并以
  generation 丢弃 prior-Workspace 迟到响应

第二切片（`feat/git-diff-review-mode`，2026-07-31 已实现并验证）：

- 以一次 status 投影形成 transient Diff Review Queue，身份为精确
  `(Staging Group, path)`，partially staged 文件保留两个不同方向的审阅项
- 覆盖层持续打开，通过 Previous／Next、位置指示和覆盖层内键盘操作连续审阅
- 复用现有 typed Diff，在 Renderer 增加 inline／side-by-side 呈现
- 当前项可 whole-file Stage & Next／Unstage & Next；rename 继续处理双 path
- 外部改动只通过显式 Refresh 重建队列；不加 watcher、polling、window-focus refresh
  或后台 Diff 预取
- 复用现有六个 `git:*` channel，不新增 Main／Preload 能力、持久化或 native dependency
- mutation 不确定时进入 stale，只允许 Refresh／Close，绝不自动重放
- 完整设计见 `docs/design/2026-07-31-git-diff-review-mode-design.md`；538/538 tests、
  lint、typecheck、production build 与 14/14 聚焦源码 Electron 证据见
  `docs/implementation/git-diff-review-mode-validation.md`

Rail A 可读性 pass（2026-07-31 已实现并验证）：

- Workspace rail 默认 `420px`，Renderer-local pointer／keyboard resize 限制在
  `300px`–`520px`；现有 `1120px` collapse boundary 保持
- Change Entry 以 basename 为主行、parent path 为 quiet 次行，typed kind 收口为
  单字符 marker，hover／focus 才显 Diff affordance
- UNSTAGED 默认展开；UNTRACKED／STAGED count-visible collapsed；本地 filter
  临时展开匹配并在清空时恢复先前 collapse
- title bar 只保留一个 icon-only Workspace rail toggle，rail 内不重复 collapse
- Diff Review header 的 Stage／Close 与其他 controls 必须避开 Electron 原生
  `142px × 54px` caption rectangle；最终 two-tier 方案在 `54px` document row
  放置 Close／file identity，并在下方 `56px` review toolbar 居中
  navigation／layout／Refresh、独立右置 Stage／Unstage & Next，不缩窄 Diff body
- 不改变 status／Review Queue／Commit Set／selection authority，不新增 IPC、刷新、
  polling、watcher 或 persistence
- 设计见 `docs/design/2026-07-31-git-workbench-rail-a-design.md` 与
  `docs/design/2026-07-31-git-diff-review-mode-design.md`；合并门禁为 543/543 tests、
  lint、typecheck、production build、whitespace check、22/22 聚焦源码 Electron 与
  无 P0／P1／P2 的 density-matched design QA

继续不做：

- 行级或 hunk 级暂存
- Changelist
- Merge Conflict 编辑器
- 历史图、rebase、cherry-pick 或 IDEA 功能对齐
- 自动修改用户 Git 配置
- push、PR／`gh` 集成或任何 AI 能力

## 17. 每个 Work Package 的完成定义

只有同时满足以下条件才能标记完成：

- 范围内实现和测试完成
- lint、typecheck、test、build 全部通过
- 手工门禁有可复现记录
- 错误路径有结构化日志
- 没有吞错、隐藏 fallback 或已知残留进程
- 没有夹带下游功能
- 相关文档和 ADR 与代码一致
- 工作树没有无法解释的改动

接手模型不得仅凭“应用能打开”或“happy path 跑通”宣布完成。

## 18. 给第一个执行模型的任务文本

```text
阅读 AGENTS.md、docs/implementation/execution-roadmap.md、
agent-terminal-implementation-plan.md、CONTEXT.md 和 ADR-0001/0002/0008/0009。

只执行 WP0 和 WP1：建立规划基线与 feat/terminal-vertical-slice，
实现一个可演进的 PowerShell 7 单终端纵向切片。不得实现 Workspace、
SQLite、分屏、WSL、Agent Adapter、Agent Status 或 Prompt Composer。

完成后运行 lint、typecheck、test、build 和手工门禁，提交证据。
发现远端非空、未知工作区改动、原生模块构建失败或进程树无法确认清理时，
停止并报告根因，不得隐藏 fallback、强推或绕过测试。
未经明确授权不得 push 或创建 PR。
```
