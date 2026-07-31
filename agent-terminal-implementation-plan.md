# WayTerminal 实施方案

> 一个专门用于同时运行和管理 Codex、OpenCode、Pi、Grok Build 等 Coding Agent 的本地桌面终端。
>
> 执行模型从 [`docs/implementation/execution-roadmap.md`](docs/implementation/execution-roadmap.md) 开始；本文保存完整设计依据。

实施状态（2026-07-31）：WP0–WP6、Windows x64 Preview Distribution、主题/终端可用性加固均已实现并验证；基线证据见 [`wp45-validation.md`](docs/implementation/wp45-validation.md)、[`preview-packaging-validation.md`](docs/implementation/preview-packaging-validation.md)、[`wp5-validation.md`](docs/implementation/wp5-validation.md)、[`terminal-tui-scroll-validation.md`](docs/implementation/terminal-tui-scroll-validation.md) 与 [`wp6-validation.md`](docs/implementation/wp6-validation.md)。WP6 按 issues #2–#8 逐票交付并经自动审核：PR #9、#10、#11、#13、#15、#17 建立共享契约、Registry、事件流水线、三轴状态模型、Run 生命周期接缝和 Workspace-scoped IPC/Renderer store；follow-up #14 / PR #19 固化 degradation reason 的唯一 health 映射，#16 / PR #20 使 Bridge teardown 具备唯一、有界且可等待的终态，#18 / PR #21（`65ca59c`）阻止跨 Workspace 状态推送。WP6-07 最终门禁为 56/56 聚焦契约、392/392 全量测试、lint、typecheck、production build 与 19/19 源码 Electron 矩阵；无生产 Adapter、UI chrome、持久化或打包配置变化，因此 packaged matrices 按范围不执行。`0.1.0-preview.2` 已通过源码门禁、`win-unpacked` 19/19、临时安装版 19/19 与卸载，证据见 [`preview-0.1.0-preview.2-validation.md`](docs/implementation/preview-0.1.0-preview.2-validation.md)。用户于 2026-07-31 再次确认 WP7–WP10 的 Agent 专属适配继续延期：四个 CLI 已可作为普通终端命令启动，当前优先投入能直接缩短代码审阅循环的 Git Diff 工作台。这不改变 Grok → Codex → OpenCode → Pi 的恢复顺序或验收边界；Git 工作台仍不属于 V1 门禁。

实验状态（2026-07-30）：分支 `feat/ephemeral-session-shell` 继承珍珠白毛玻璃全面屏原型，恢复 light／dark 应用主题，并实现用户确认的终端优先布局和 ephemeral Session 生命周期。Workspace 跨完整重启保留；Session、Run、Layout 和 Prompt 数据在 Main 启动事务中永久删除，随后挂载并自动启动唯一 `Shell 1`。终端标题行、AGENTS 路线图、Start／Stop／Restart、Prompt 和底部 Dock 不再出现在 UI；Split、Repaint 和 Close 位于精确 Session 的右键菜单；FILES 通过受 Workspace Root 约束的窄 IPC 懒加载真实目录，双击只用系统默认应用打开已验证的 Root 内文件。暗色 follow-up 将 active Session、`New session`、Files search、rail highlight 与 dialog 的共享毛玻璃填充收口为当前主题的语义 surface，实机校验其 achromatic fill 合成后只比 rail 高 4–16 RGB levels，不再出现浅色原型白块。决策见 [ADR-0012](docs/adr/0012-ephemeral-sessions-and-automatic-shell-on-launch.md) 与 [ADR-0013](docs/adr/0013-scope-workspace-files-and-default-application-open.md)，交接与验证见 [`ephemeral-session-shell-handoff.md`](docs/implementation/ephemeral-session-shell-handoff.md)。既有 WP 与 Preview 文档仍是 `main` 的历史证据。

Git 工作台状态（2026-07-31）：用户批准的第一切片已在 `feat/git-workbench` 实现、review hardened，并以 `8a48ead` 推送。一个 Workspace 可发现并显式选择 Root 自身或直接子目录中的多个 Workspace Repository；右栏以 FILES／CHANGES 分段切换，支持按 Staging Group 展示 Change Entry、整文件 stage／unstage、全高行内统一 Diff，以及由 Main 重新读取并验证 Commit Set 后提交。Git 只经 `execFile` 参数数组 runner 执行，不走 PTY，不持久化或轮询状态；切换 Active Workspace 清空状态并以 generation 丢弃迟到响应。该切片不含 AI、push／PR、hunk staging、冲突编辑、历史或 rebase。决策见 [ADR-0015](docs/adr/0015-discover-workspace-repositories-and-verify-the-commit-set.md)，设计与证据见 [`2026-07-30-git-workbench-design.md`](docs/design/2026-07-30-git-workbench-design.md) 和 [`git-workbench-validation.md`](docs/implementation/git-workbench-validation.md)。

Git Diff Review Mode（2026-07-31）：后继分支 `feat/git-diff-review-mode` 已完成
第二切片。一次 status 投影形成 transient Diff Review Queue，以精确
`(Staging Group, path)` 连续导航，复用现有 typed Diff 增加 inline／side-by-side，
并在覆盖层提供显式 Refresh 与 whole-file Stage & Next／Unstage & Next；mutation
不确定性进入 stale 且不会自动重放。它没有增加 Main／Preload channel、polling、
watcher、后台预取、持久化、全局终端快捷键、hunk staging、push／PR 或 AI。门禁为
538/538 tests、lint、typecheck、production build 与 14/14 聚焦源码 Electron。设计与
证据见 [`2026-07-31-git-diff-review-mode-design.md`](docs/design/2026-07-31-git-diff-review-mode-design.md)
和 [`git-diff-review-mode-validation.md`](docs/implementation/git-diff-review-mode-validation.md)。

Git rail A 可读性 pass（2026-07-31）：用户基于当前全屏终端确认效果图后，CHANGES
rail 改为默认 `420px`、可在 `300px`–`520px` 内 pointer／keyboard 调整；Change
Entry 以 basename 为主行、parent path 为 quiet 次行，并加入本地 filter、默认聚焦
UNSTAGED 的可折叠分组、单字符 typed marker 与 hover／focus Diff affordance。顶栏只
保留一个图标式 Workspace rail 开关，删除栏内重复 collapse。它只改变 Renderer
presentation，不增加 Git refresh、IPC 或持久化；合并门禁为 543/543 tests 与
22/22 聚焦源码 Electron。用户实机发现的 Diff header 原生 caption 遮挡也已修复：
Renderer 只为 header 与 `142px × 54px` caption rectangle 的实际交集保留右侧空间，
不缩窄 Diff body。后续用户从三案中选择 two-tier header：Close／file identity 位于
`54px` document row，navigation／layout／Refresh 在下方 `56px` toolbar 居中，
Stage／Unstage & Next 作为唯一绿色 action 独立靠右；同密度 full／focused design QA
无 P0／P1／P2。设计见
[`2026-07-31-git-workbench-rail-a-design.md`](docs/design/2026-07-31-git-workbench-rail-a-design.md)
与
[`2026-07-31-git-diff-review-mode-design.md`](docs/design/2026-07-31-git-diff-review-mode-design.md)。

---

## 1. 项目定位

本项目不是另一个功能庞杂的 Warp，也不是远程控制平台，更不是多 Agent 自动编排系统。

核心目标是：

- 在一个桌面应用中同时打开多个终端型 Coding Agent 会话
- 在不同 Agent 能力不一致时，仍然诚实展示可确认的活动、注意力和集成健康信息
- 支持多项目、分屏，以及同一应用运行期内的快速切换
- 保留完整原生终端能力
- 保留原生终端输入；独立长 Prompt Composer 暂时不进入当前 shell
- 保持本地优先、结构简单、方便长期维护

第一版不做：

- 远程服务器管理
- 多 Agent 自动协作
- Agent 之间自动传递消息
- 内置 AI Chat
- 浏览器、文件编辑器、PDF 预览
- 团队协作
- 云同步
- 账号体系
- 插件市场
- 无限画布
- 自定义终端协议

### V1 平台边界

V1 采用 Windows-first 策略：

- 正式支持 Windows 11 x64
- 当前 Windows 10 22H2 x64 开发环境必须通过开工门禁，但只提供尽力兼容
- 暂不支持 macOS、Linux、Windows ARM64 和 Windows x86
- Main Process 中允许存在必要的 Windows 平台实现
- Renderer 和共享类型保持平台中立，但不提前建设跨平台抽象、CI 和安装包

### V1 Agent 集成边界

- Claude Code 不进入 V1 的一等 Agent Adapter、结构化状态、Resume 和专项兼容测试范围
- Claude Code 仍可作为普通命令运行在通用终端中，但 UI 不承诺识别其 Agent Status
- V1 一等 Agent Adapter 范围固定为 Codex、OpenCode、Pi 和 Grok Build
- 通过单终端 PTY 开工门禁后，Adapter 实现顺序固定为 Grok Build → Codex → OpenCode → Pi，以实际使用频次优先
- Grok Build 仍只能使用 WayTerminal 管理的精确 UUID，绝不使用“当前目录最近会话”；当前 ephemeral Session 分支只保证同一 Main 生命周期内的绑定，跨完整启动恢复需要单独的 Workspace-owned durable binding 决策
- OpenCode 覆盖 Activity、Approval Attention 和 Input Attention；Codex 覆盖 Activity 和 Approval Attention
- Pi 与 Grok Build 只承诺可靠的 Activity；其当前官方原生 TUI 旁路无法确认的 Attention 必须保持 `unknown`
- “一等 Adapter”表示具备版本检测、capabilities、Integration Health、结构化事件契约测试和显式降级，不表示四个 Agent 功能完全对齐
- Agent Status 必须拆分为 Activity、Attention 和 Integration Health，并显示 Adapter capabilities
- 未纳入一等集成的任何 CLI 都不得通过终端文本解析伪造状态
- 通用 Shell Run 只声明终端能力（`TERM`/`COLORTERM`/`TERM_PROGRAM`），不替任何 Agent 预选渲染模式。曾经的 `GROK_SCREEN_MODE=minimal` 默认值已于 2026-07-28 撤除（会静默盖掉用户自己的 Grok 配置，且其配色动机随 light shell 撤下而消失）；渲染模式交回用户或后续 Grok Adapter 决定

---

## 2. 最终技术路线

采用：

```text
Electron
Vue 3
TypeScript
Vite
Pinia
xterm.js
node-pty
better-sqlite3
```

整体结构：

```text
Vue Renderer
    ↓ Typed IPC
Electron Main Process
    ↓
node-pty
    ↓
PowerShell / CMD / WSL / Bash
    ↓
Codex / OpenCode / Pi / Grok Build / 其他 CLI
```

### 为什么不直接 Fork Wave

Wave 更适合作为架构和交互参考，而不是本项目的长期底座。

主要原因：

- 功能范围远超本项目需求
- 包含大量 SSH、文件、浏览器、AI Chat、远程系统等模块
- React、Go、Electron 混合架构较重
- 删除功能的成本可能大于重新实现产品层
- 后续同步上游更新会产生大量冲突

建议：

- 阅读 Wave 的布局、Block、PTY 和持久化设计
- 参考交互和状态模型
- 不以 Wave 仓库作为主分支

### 为什么不从零开发终端核心

终端底层存在大量复杂问题：

- ANSI 转义序列
- 光标和屏幕缓冲区
- Unicode、Emoji、中文
- 输入法
- 鼠标事件
- Vim、tmux、htop 等全屏程序
- Windows ConPTY
- Shell Resize
- 大量输出性能
- 子进程树管理

因此直接复用：

- `xterm.js`：负责终端显示
- `node-pty`：负责创建和管理真实 PTY

本项目只开发产品层。

---

## 3. 产品核心模型

当前方向围绕一个跨重启持久对象、三个 Main 生命周期对象，以及一个聚合状态读模型设计：

```text
Workspace
Session
Run
Split
Agent Status Snapshot
├── Agent Activity
├── Agent Attention
└── Agent Integration Health
```

### 3.1 Workspace

一个 Workspace 是用户命名并跨完整应用重启保留的本地项目范围，对应一个精确 Workspace Root。当前 Main 可以在其下拥有独立的 Session 与 Split Tree；Active Workspace 只表示 Renderer 当前可见和接收新建操作的 Workspace，不会停止其他 Workspace 在同一 Main 中的 Run。

```ts
export interface Workspace {
  id: string;
  name: string;
  rootPath: string;
  defaultShellProfileId?: string;
  defaultAgentType?: AgentType;
  createdAt: string;
  updatedAt: string;
}
```

示例：

```text
ksybl-saas-server
ksybl-saas-web
noteflow-server
noteflow-web
```

WP4.5 基线锁定规则仍作为历史证据；ADR-0012 对当前实验分支作如下覆盖：

- Workspace 名称可修改；Root 在 WP4.5 创建后固定
- 等价的 Windows 路径只能注册一次；名称可以重复，UI 同时显示路径
- 创建 Workspace 时原子创建一个 `Shell 1` Session 和单 Pane 布局；Renderer 等 Pane 挂载后自动启动精确的该 Session
- 新建和分屏创建的 Session 默认把 Workspace Root 保存为 Session Launch Directory
- 完整应用启动先原子清空所有 Workspace 的旧 Session 状态，再在 Active Workspace 挂载并自动启动唯一 `Shell 1`
- `New session`、Split 和打开空 Workspace 都在权威 Session/Layout 提交且 Pane 挂载后自动启动精确的新 Session
- Renderer reload 不属于完整启动；它只对账并重新附着同一 Main 已拥有的 Run，不执行清理或自动创建
- Root 缺失或不可访问时明确失败，不回退到 `process.cwd()`、其他 Workspace 或应用启动目录
- 新安装允许零 Workspace，并显示显式创建/选择目录空态
- 旧数据库保留原 Workspace 身份，并一次性迁移为 Active Workspace

### 3.2 Session 与 Run

一个 Session 是用户在 Workspace 中、仅于当前 Electron Main 生命周期内保持身份的工作槽位。SQLite 支持 Renderer reload 与 Workspace switching，但下一次完整应用启动会永久删除该身份。

一个 Run 表示 Session 的一次 PTY 运行。内部生命周期仍把 Run 与 Session 分开；用户关闭 Session 时，Main 必须先停止并验证 Run 的完整进程树，再删除 Session。

```ts
export type AgentType =
  | 'codex'
  | 'opencode'
  | 'pi'
  | 'grok'
  | 'generic'
  | 'none';

export interface Session {
  id: string;
  workspaceId: string;
  title: string;
  /** Persisted Session Launch Directory, not the live Shell cwd after `cd`. */
  cwd: string;

  shellProfileId: string;
  command?: string;
  args?: string[];

  agentType: AgentType;

  createdAt: string;
  updatedAt: string;
}

export interface TerminalRun {
  id: string;
  sessionId: string;

  processId?: number;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number;
  signal?: number;

  createdAt: string;
}
```

V1 约束：

- 一个 Session 同时最多有一个活跃 Run
- Main 内部的停止与删除仍是有顺序的两个操作，但 UI 只提供一次 `Close session`
- 任何 cleanup failure 都保留 Session 并返回类型化错误
- 布局引用 Session，不引用某次短暂的 Run
- Session 始终属于一个 Workspace，跨 Workspace 布局或 Session 引用必须失败
- 切换 Active Workspace 不停止、重启或复制 Run
- 完整应用重启不恢复 Session、Run 或布局，也不保留 Prompt Draft／History

### 3.3 Split

不要使用自由拖动的无限画布。

使用树形布局：

```ts
export type LayoutNode =
  | {
      type: 'pane';
      sessionId: string;
    }
  | {
      type: 'split';
      direction: 'horizontal' | 'vertical';
      ratio: number;
      first: LayoutNode;
      second: LayoutNode;
    };
```

优势：

- 数据结构简单
- 容易保存
- 容易恢复
- 容易调整比例
- 容易实现二分屏和四分屏
- 不容易出现布局错乱

### 3.4 Run State 与 Agent Status Snapshot

Run State 只描述 PTY 执行生命周期：

```text
starting  正在创建进程
running   进程仍在运行
stopping  已请求停止，等待进程退出
exited    进程已经退出
failed    进程创建失败
interrupted 历史 schema 状态；当前分支完整启动会删除旧 Run，不再生成该恢复记录
```

Agent Status Snapshot 不是单一枚举，而是三个正交状态轴：

```ts
export type AgentActivity =
  | 'unknown'
  | 'working'
  | 'turn_finished';

export type AgentAttention =
  | 'unknown'
  | 'none'
  | 'approval_required'
  | 'input_required';

export type AgentIntegrationHealth =
  | 'healthy'
  | 'degraded'
  | 'unavailable';

export interface AgentAdapterCapabilities {
  activity: boolean;
  attention: {
    approval: boolean;
    input: boolean;
  };
}

export interface AgentStatusSnapshot {
  activity: AgentActivity;
  attention: AgentAttention;
  integrationHealth: AgentIntegrationHealth;
  capabilities: AgentAdapterCapabilities;
  source?: string;
  sourceVersion?: string;
  observedAt?: string;
  reason?: string;
  lastError?: {
    code: string;
    message: string;
    observedAt: string;
  };
}
```

语义约束：

- `working` 表示当前 Turn 尚未结束，不等于进程正在消耗 CPU；Attention 轴负责说明是否在等待用户
- `turn_finished` 只表示当前 Turn 已交还控制权，不表示业务任务成功；失败结果保存在结构化错误信息中
- Attention capability 不受支持时使用 `unknown`，不能写成 `none`
- Adapter 能力不完整但运行正常时，Integration Health 仍可为 `healthy`
- Run State 与 Agent Status Snapshot 不互相推断；PTY 静默和 Shell 退出码都不是 Agent 状态证据

建议 UI 组合表现：

```text
旋转指示器    activity = working
黄色圆点      attention = approval_required / input_required
绿色勾号      activity = turn_finished，且没有结构化错误
灰色问号      activity 或 attention = unknown
链路警告      integrationHealth = degraded / unavailable
红色标记      Run failed、结构化 Agent 错误或非零退出诊断
```

---

## 4. 推荐主界面

```text
┌────────────────────────────────────────────────────────────────┐
│ WayTerminal                         ◐  Session  Files  [native]│
├──────────────────┬─────────────────────────────────────────────┤
│ Workspace selector │ Root  ▶  Shell 1   Shell / Palette / UTF │
│ New Workspace      ├─────────────────────────────────────────────┤
│                    │                                             │
│ SESSIONS           │                                             │
│ ● Shell 1       ×  │            terminal output...               │
│ + New session      │                                             │
│                    │                                             │
│ AGENTS             │                                             │
│ Grok / Codex / ... │                                             │
└────────────────────────────────────────────────────────────────┘
```

核心区域：

1. 左侧同一毛玻璃 rail 内的 Workspace selector、Workspace 创建／重命名和 Session 列表
2. 中间从紧凑 heading 一直延伸到底部的终端分屏区域
3. 顶部右侧靠近 native window controls 的主题、Session rail 和 Files 开关
4. 精确 Session 的右键菜单：Split H、Split V、Repaint、Close session

不显示底部 command dock、Prompt Composer、Prompt toggle 或独立 Start／Stop／Restart。WP4.5 的 Workspace selector 仍必须显示自定义名称和 Root，支持创建、重命名、打开与切换；它现在属于左侧 rail。每个 Workspace 显示活跃 Run 数量；切换后中间区域使用该 Workspace 的权威 Session/Layout 快照，隐藏 Workspace 的 Main-owned Run 继续运行。

左侧 Session 列表是整个产品最重要的部分。

它需要快速回答：

- 哪个 Agent 的 Turn 仍在进行
- 哪个 Agent 明确需要批准或输入
- 哪个 Agent 的当前 Turn 已交还控制权
- 哪个 Run、Agent 或 Adapter 出错
- 哪些状态维度当前不可观测
- 这个会话属于哪个项目
- 是否有未读输出
- 是否需要用户立即处理

---

## 5. 项目目录结构

推荐使用单仓库结构：

```text
WayTerminal/
├─ apps/
│  └─ desktop/
│     ├─ src-main/
│     │  ├─ main.ts
│     │  ├─ window/
│     │  │  └─ create-main-window.ts
│     │  ├─ ipc/
│     │  │  ├─ terminal-ipc.ts
│     │  │  ├─ workspace-ipc.ts
│     │  │  └─ session-ipc.ts
│     │  ├─ pty/
│     │  │  ├─ pty-manager.ts
│     │  │  ├─ pty-session.ts
│     │  │  ├─ shell-detector.ts
│     │  │  └─ process-tree.ts
│     │  ├─ agents/
│     │  │  ├─ agent-adapter.ts
│     │  │  ├─ adapter-registry.ts
│     │  │  ├─ agent-status-store.ts
│     │  │  ├─ generic-adapter.ts
│     │  │  └─ adapters/
│     │  ├─ persistence/
│     │  │  ├─ database.ts
│     │  │  ├─ workspace-repository.ts
│     │  │  ├─ session-repository.ts
│     │  │  └─ layout-repository.ts
│     │  └─ notifications/
│     │     └─ notification-service.ts
│     │
│     ├─ src-preload/
│     │  ├─ index.ts
│     │  └─ terminal-api.ts
│     │
│     └─ src-renderer/
│        ├─ main.ts
│        ├─ App.vue
│        ├─ components/
│        │  ├─ workspace/
│        │  ├─ session/
│        │  ├─ terminal/
│        │  ├─ layout/
│        │  ├─ composer/
│        │  └─ common/
│        ├─ composables/
│        ├─ stores/
│        ├─ views/
│        ├─ styles/
│        └─ types/
│
├─ packages/
│  ├─ shared-types/
│  ├─ agent-protocol/
│  └─ terminal-core/
│
├─ docs/
│  ├─ adr/
│  ├─ implementation/
│  └─ research/
│
├─ agent-terminal-implementation-plan.md
├─ AGENTS.md
├─ CONTEXT.md
├─ package.json
├─ pnpm-workspace.yaml
└─ README.md
```

第一版也可以先不拆 `packages`，等代码稳定后再抽取。

---

## 6. 核心依赖

推荐依赖：

```json
{
  "dependencies": {
    "@xterm/xterm": "latest",
    "@xterm/addon-fit": "latest",
    "@xterm/addon-search": "latest",
    "@xterm/addon-web-links": "latest",
    "@xterm/addon-webgl": "latest",
    "better-sqlite3": "latest",
    "electron": "latest",
    "node-pty": "latest",
    "pinia": "latest",
    "vue": "latest",
    "zod": "latest"
  }
}
```

可选依赖：

```text
electron-vite
nanoid
dayjs
vue-router
monaco-editor
```

说明：

- `electron-vite`：简化 Electron、Preload、Vue 的构建配置
- `electron-builder`：已用于 Windows x64 Preview 的 `win-unpacked` 与 NSIS 安装包
- `nanoid`：生成 ID
- `dayjs`：显示会话持续时间
- `monaco-editor`：后期用于 Prompt Composer，不建议第一天就引入

### 6.1 Preview Distribution 与数据 Profile

WP5 前允许从固定预发布版本生成可独立安装的 Windows x64 Preview，供日常自用。它使用 `appId=com.wayterminal.desktop` 和产品名 `WayTerminal`，但保持未签名、无自动更新的 Preview 语义；正式发布加固仍属于 WP11。

应用必须在 Electron `ready` 前确定 Application Data Profile：

```text
打包 Preview    %APPDATA%\WayTerminal
源码开发        %APPDATA%\WayTerminal Dev
验收/诊断       显式 --user-data-dir=<absolute path>
```

每个 Profile 独占 `userData`、`sessionData`、日志位置和 SQLite 文件，并只允许一个 Main 实例。第二实例只聚焦已有窗口，不得初始化第二个 PersistenceGateway。旧 `%APPDATA%\@wayterminal\desktop` 数据不会被静默复制；未来若需要导入，必须提供显式备份和可诊断迁移。

Preview 固定为 Windows x64。`better-sqlite3` 与 `node-pty` 的当前版本随 npm 包提供官方 `win32-x64` N-API 预构建；打包前必须逐项验证，并显式放在 ASAR 外。不得从本机 `build/Release` 或开发目录复制 native 文件来绕过失败。

---

## 7. PTY Manager 设计

PTY 必须只运行在 Electron Main Process 中。

Renderer 不允许直接访问：

- Node.js
- `node-pty`
- 文件系统
- 子进程
- 数据库

### 7.1 PTY 接口

```ts
export interface CreatePtyOptions {
  sessionId: string;
  shell: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  cols: number;
  rows: number;
}

export interface PtyOutputEvent {
  sessionId: string;
  data: string;
}

export interface PtyExitEvent {
  sessionId: string;
  exitCode: number;
  signal?: number;
}
```

### 7.2 PTY Manager 示例结构

```ts
import * as pty from 'node-pty';

export class PtyManager {
  private sessions = new Map<string, pty.IPty>();

  create(options: CreatePtyOptions): void {
    if (this.sessions.has(options.sessionId)) {
      throw new Error(`PTY session already exists: ${options.sessionId}`);
    }

    const process = pty.spawn(options.shell, options.args, {
      name: 'xterm-256color',
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: {
        ...process.env,
        ...options.env
      }
    });

    this.sessions.set(options.sessionId, process);

    process.onData((data) => {
      this.emitOutput({
        sessionId: options.sessionId,
        data
      });
    });

    process.onExit(({ exitCode, signal }) => {
      this.sessions.delete(options.sessionId);

      this.emitExit({
        sessionId: options.sessionId,
        exitCode,
        signal
      });
    });
  }

  write(sessionId: string, data: string): void {
    const process = this.requireSession(sessionId);
    process.write(data);
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const process = this.requireSession(sessionId);
    process.resize(cols, rows);
  }

  kill(sessionId: string): void {
    const process = this.requireSession(sessionId);
    process.kill();
  }

  private requireSession(sessionId: string): pty.IPty {
    const process = this.sessions.get(sessionId);

    if (!process) {
      throw new Error(`PTY session not found: ${sessionId}`);
    }

    return process;
  }

  private emitOutput(event: PtyOutputEvent): void {
    // 通过 IPC 发送给 Renderer
  }

  private emitExit(event: PtyExitEvent): void {
    // 通过 IPC 发送给 Renderer
  }
}
```

必须坚持：

- 不吞错误
- Session 不存在时直接报错
- 启动失败时通知 Renderer
- PTY 意外退出时保存 exit code
- 应用退出时清理所有子进程
- 不通过字符串兜底隐藏异常

---

## 8. Typed IPC 设计

Preload 只暴露最少能力。

WP4.5 在同一窄接口上管理 Workspace catalog；创建、重命名和打开都返回 Main 权威快照，Renderer 不自行拼补 Workspace、Session 或布局状态：

```ts
export interface WorkspaceInterface {
  bootstrap(): Promise<WorkspaceCatalogResult>;
  create(input: {
    name: string;
    rootPath: string;
  }): Promise<WorkspaceCatalogResult>;
  rename(input: {
    workspaceId: string;
    name: string;
  }): Promise<WorkspaceCatalogResult>;
  open(input: {
    workspaceId: string;
  }): Promise<WorkspaceCatalogResult>;
}
```

针对既有 Workspace、但没有 Session 等所属实体的请求显式携带 `workspaceId`；`create` 由 Main 分配新 ID，是唯一例外。带 Session ID 的命令由 Main 推导并校验所有权。`setRatio` 等只有布局路径的命令必须携带 `workspaceId`。任何 IPC handler 都不得读取 ambient Primary Workspace。

```ts
export interface TerminalApi {
  create(options: CreatePtyOptions): Promise<void>;
  write(sessionId: string, data: string): Promise<void>;
  resize(sessionId: string, cols: number, rows: number): Promise<void>;
  kill(sessionId: string): Promise<void>;

  onData(callback: (event: PtyOutputEvent) => void): () => void;
  onExit(callback: (event: PtyExitEvent) => void): () => void;
}
```

在 Renderer 中：

```ts
window.terminalApi.create({
  sessionId,
  shell,
  args,
  cwd,
  cols,
  rows
});
```

禁止：

```ts
window.require('child_process');
window.require('node-pty');
window.require('fs');
```

Electron 推荐设置：

```ts
new BrowserWindow({
  webPreferences: {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true
  }
});
```

---

## 9. xterm.js 组件

一个终端 Pane 对应一个 xterm.js 实例。

```vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

const props = defineProps<{
  sessionId: string;
}>();

const containerRef = ref<HTMLDivElement>();

const terminal = new Terminal({
  cursorBlink: true,
  convertEol: false,
  scrollback: 10000,
  fontFamily: 'JetBrains Mono, Cascadia Mono, monospace',
  fontSize: 14
});

const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);

let removeDataListener: (() => void) | undefined;
let resizeObserver: ResizeObserver | undefined;

onMounted(() => {
  if (!containerRef.value) {
    throw new Error('Terminal container is unavailable');
  }

  terminal.open(containerRef.value);
  fitAddon.fit();

  terminal.onData((data) => {
    window.terminalApi.write(props.sessionId, data);
  });

  removeDataListener = window.terminalApi.onData((event) => {
    if (event.sessionId === props.sessionId) {
      terminal.write(event.data);
    }
  });

  resizeObserver = new ResizeObserver(() => {
    fitAddon.fit();

    window.terminalApi.resize(
      props.sessionId,
      terminal.cols,
      terminal.rows
    );
  });

  resizeObserver.observe(containerRef.value);
});

onBeforeUnmount(() => {
  removeDataListener?.();
  resizeObserver?.disconnect();
  terminal.dispose();
});
</script>

<template>
  <div ref="containerRef" class="terminal-container" />
</template>

<style scoped>
.terminal-container {
  width: 100%;
  height: 100%;
  overflow: hidden;
}
</style>
```

需要重点测试：

- 中文输入法
- 中文路径
- Ctrl+C
- Ctrl+V
- Shift+Insert
- 鼠标选择
- Vim
- tmux
- Codex、OpenCode、Pi、Grok Build TUI
- 大量日志
- 窗口缩放
- 多分屏缩放

---

## 10. Shell Profile

用户可以配置不同 Shell。

```ts
export interface ShellProfile {
  id: string;
  name: string;
  executable: string;
  args: string[];
  icon?: string;
  environment?: Record<string, string>;
}
```

Windows 默认 Profile：

```ts
const profiles: ShellProfile[] = [
  {
    id: 'powershell-7',
    name: 'PowerShell 7',
    executable: 'pwsh.exe',
    args: ['-NoLogo']
  },
  {
    id: 'windows-powershell',
    name: 'Windows PowerShell',
    executable: 'powershell.exe',
    args: ['-NoLogo']
  },
  {
    id: 'cmd',
    name: 'Command Prompt',
    executable: 'cmd.exe',
    args: []
  },
  {
    id: 'wsl-ubuntu',
    name: 'WSL Ubuntu',
    executable: 'wsl.exe',
    args: ['-d', 'Ubuntu']
  }
];
```

V1 不使用 `-NoProfile`，以便用户 profile 与区域设置生效。可执行文件与 ID 的唯一目录在 `apps/desktop/src-shared/shell-profiles.ts`。

Agent Profile：

```ts
export interface LaunchProfile {
  id: string;
  name: string;
  shellProfileId: string;
  command: string;
  args: string[];
  cwd?: string;
  agentType: AgentType;
}
```

示例：

```ts
const codexProfile: LaunchProfile = {
  id: 'codex-wsl',
  name: 'Codex · WSL',
  shellProfileId: 'wsl-ubuntu',
  command: 'codex',
  args: [],
  agentType: 'codex'
};
```

第一版可以直接启动：

```text
wsl.exe -d Ubuntu --cd /mnt/c/Users/11918/IdeaProjects/ksybl-saas-server codex
```

但需要验证不同 Windows 和 WSL 版本对 `--cd` 的支持。

---

## 11. Agent Adapter

Agent 支持必须是增强层，而不是终端运行的前提。

```ts
export interface AgentAdapter {
  readonly type: AgentType;
  readonly capabilities: AgentAdapterCapabilities;

  detect(context: AgentDetectionContext): boolean;

  prepareLaunch?(
    context: AgentRunContext,
    baseCommand: LaunchCommand
  ): Promise<LaunchCommand>;

  observe(
    context: AgentRunContext,
    sink: AgentObservationSink
  ): Promise<AgentAdapterHandle>;

  getResumeCommand?(
    session: Session
  ): Promise<LaunchCommand | undefined>;
}

export interface AgentAdapterHandle {
  dispose(reason: 'run-exited' | 'run-stopped' | 'app-shutdown'): Promise<void>;
}
```

Adapter 生命周期：

```text
1. 根据显式 Launch Profile 和最终命令选择 Adapter
2. prepareLaunch 校验版本，并注入建立旁路所需的参数或环境变量
3. 创建 PTY Run
4. observe 只监听官方结构化旁路，把观测发布到 Agent Status Store
5. Run 结束或应用关闭时显式 dispose
6. PTY 输出只进入终端渲染与 unread 逻辑，不进入 Agent 状态判定
```

即使 Agent Adapter 失效，终端也必须仍然能正常使用。

### 状态来源原则

Agent Activity 和 Agent Attention 只能来自目标 CLI 官方提供的结构化 Hooks、事件协议或 SDK。Adapter 必须记录 capabilities、状态来源、来源版本、最后事件 ID 和观测时间。

当 Hook 未配置、未受信任、被禁用、事件接收器不可用或协议版本不兼容时：

- 受影响的 Activity 或 Attention 必须明确变为 `unknown`
- Integration Health 必须变为 `degraded` 或 `unavailable`
- UI 必须显示集成失效原因
- 必须记录结构化诊断日志
- 通用终端和 Run State 仍须正常工作

能力缺失与集成故障必须区分：

- capability 为 `false` 表示该 Adapter 官方协议不提供此观测，Integration Health 仍可为 `healthy`
- capability 为 `true` 但事件源中断、拒绝连接或协议校验失败，才是 `degraded` 或 `unavailable`
- Agent 自身的 API/工具错误记录为结构化 `lastError`，不能误标为 Adapter 不健康
- Run 退出时清理 Adapter，并把无法继续确认的状态轴设为 `unknown`；不得因此生成 `turn_finished`

禁止：

- 根据 PTY 是否持续输出推断 Agent 是否工作
- 使用静默超时推断 Agent 是否空闲
- 根据 Shell/PTY 退出码推断 Agent Turn 是否完成
- 解析 ANSI 文本、提示文案或输出语言识别审批状态

### 已锁定的 V1 Adapter 能力

| Agent | Activity | Approval Attention | Input Attention | 原生 TUI 路线 |
|---|---|---|---|---|
| Codex | stable Hooks：Prompt Submit / Stop | Permission Request | 以实际稳定 Hook 能力为准 | CLI TUI + Hooks；app-server 延后 |
| OpenCode | SSE：`busy / idle` | `permission.asked / replied` | `question.asked / replied` | 固定 loopback 端口运行 TUI并订阅 `/event` |
| Pi | 扩展：`agent_start / agent_settled` | 默认不支持 | 第三方扩展 UI 不统一观测 | `pi -e <bridge>`，扩展通过旁路上报 |
| Grok Build | Hooks：Prompt Submit / Stop | 官方 Hooks 不提供 | 官方 Hooks 不提供 | TUI + Hooks；不依赖未公开 leader socket |
| Claude Code | V1 不集成 | V1 不集成 | V1 不集成 | 只作为普通终端命令 |

完整证据和本机版本见 [`docs/research/agent-status-integration-survey.md`](docs/research/agent-status-integration-survey.md)。V1 一等 Adapter 范围已固定为 Codex、OpenCode、Pi 和 Grok Build，实现顺序为 Grok Build → Codex → OpenCode → Pi。

V1 不重写任何 Agent UI。Codex app-server、Grok ACP 和 Pi RPC 都只作为后续深度集成候选。

### Grok Build V1 隔离方案

Grok Build Adapter 不安装用户级 Hook，也不写入项目 `.grok`。WayTerminal 随应用发布一个只读的内置 Grok 插件，并仅在由 WayTerminal 发起的 Grok Run 上追加：

```text
grok --plugin-dir <wayterminal-grok-observer-plugin>
```

`prepareLaunch` 必须先验证当前 Grok 版本支持 `--plugin-dir` 和所需 Hook 事件，然后创建本 Run 专属的本地旁路接收器与随机令牌，并通过仅对子进程可见的环境变量交给插件 Hook。Hook 从 stdin 读取官方事件 JSON，附带 WayTerminal Run ID 后转发；不得向 PTY stdout 写入协议数据，也不得在日志中记录令牌。

该方案必须满足：

- 不修改 `%USERPROFILE%\.grok\config.toml`、`%USERPROFILE%\.grok\hooks\` 或项目 `.grok\`
- 不覆盖、不禁用用户已有的 Grok 插件、Hooks、权限规则或信任设置
- 只接收匹配 Run ID、Grok `sessionId` 和随机令牌的事件
- `UserPromptSubmit` 映射为 `activity=working`
- `Stop` 映射为 `activity=turn_finished`
- `StopFailure` 同时写入结构化 `lastError`，不能显示成业务任务成功
- 官方没有 Permission Request Hook，因此 Grok Attention capability 为 `false`，状态保持 `unknown`
- 插件加载、Hook 进程、旁路认证或事件校验失败时，Integration Health 显式降级，Activity 变为 `unknown`，但 PTY Run 继续
- Run 结束时关闭接收器、撤销随机令牌并等待 Hook 子进程清理

这样，只有从 WayTerminal 启动的 Grok Run 具备结构化观测；用户从其他终端启动的 Grok 不会被全局监控。

### Grok Build V1 会话绑定

一个 WayTerminal Session 同一时间绑定一个当前 Grok Conversation ID：

- 第一个 Grok Run 启动前生成 UUID，先持久化绑定，再执行 `grok --session-id <uuid>`
- 后续 Run 只执行 `grok --resume <uuid>`，并继续追加 WayTerminal 内置插件参数
- Hook 上报的 Grok `sessionId` 必须等于持久化 ID；不一致时拒绝事件并把集成标为 `degraded`
- “新建 Grok 对话”是显式用户操作：生成并持久化新 UUID，旧绑定仍保留在历史 Run 中用于追踪
- 禁止使用裸 `grok --resume` 或 `grok -c`；它们会选择当前目录最近会话，可能串到 WayTerminal 之外的对话
- 精确恢复目标不存在、损坏或版本不兼容时，显示可诊断错误并让用户选择新建；不得静默创建新对话
- Resume 创建的是原 WayTerminal Session 的新 Run，不会复活已经退出的 PTY 进程

---

## 12. Prompt delivery infrastructure（Composer UI 暂停）

WP5 已实现下列 Prompt 存储和精确交付契约，但 `feat/ephemeral-session-shell` 不挂载底部 Composer、Prompt toggle 或任何发送入口。完整应用启动会随 ephemeral Session 删除 Draft 与 History；本节保留为未来重新启用 UI 时的安全边界，而不是当前可见功能。

第一版功能：

- 多行输入
- `Ctrl+Enter` 发送
- Prompt 草稿
- 最近历史
- 发送到当前 Pane
- 清空输入框
- 保留换行

发送逻辑：

```ts
PromptComposerController.send(expectedRunId)
  → prompt:send({
      submissionId,
      sessionId,
      runId: expectedRunId,
      content
    })
  → Main 验证 connected Renderer、可见聚焦窗口、
    persisted Active Pane、Run ownership 和 PtyManager liveness
  → 一次 PTY write
  → append Prompt History + delete Prompt Draft（同一事务）
```

注意：

- 不要第一版就广播到多个 Agent
- 不要做 Agent 自动路由
- 不要自动修改用户 Prompt
- Renderer 不得绕过 Prompt IPC 直接调用 terminal write
- 当前 Pane 必须是 Main 确认可读的精确 Active Pane
- Submission ID 在历史成功落库后提供幂等性；不确定交付不得自动重试
- PTY 已写入但历史事务失败时显示 `delivery=delivered`，不得再次发送
- Draft 保存按 Session 串行、debounce，并在 Session / Workspace / Pane 上下文变化前 flush
- 结构化日志只记录 ID、UTF-8 byte length、line count、phase 和 duration，不记录 Prompt 内容

后续功能：

- Prompt 收藏
- Prompt 模板
- Prompt 历史搜索
- Markdown 预览
- 文件拖入并插入路径
- Prompt Queue

---

## 13. 持久化

第一版使用 SQLite，同时明确区分跨完整重启的 durable 数据和仅服务当前 Main 的 runtime-authority 数据。

跨完整应用重启保存：

- Workspace catalog、精确 Root 与 Active Workspace
- Shell／Launch Profile 与 UI 设置

只在当前 Main 生命周期内保存，并在下一次完整启动事务中永久删除：

- Session 描述与 Session terminal appearance
- Run
- Layout
- Prompt Draft 与 Prompt History

不要保存：

- API Key 明文
- 登录 Token 明文
- 完整终端输出
- 用户隐私数据
- Agent 内部凭证
- 上一次运行的 Agent Status Snapshot 作为当前事实

可以保存有限的最后观测事件用于诊断，但应用重启后 Activity 与 Attention 必须先回到 `unknown`，直到新的结构化事件源完成连接和校验。

### 数据表建议

```sql
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- V1-v2 的 cwd 列在 WP4.5 语义上保存 Workspace Root。
  cwd TEXT NOT NULL,
  root_path_key TEXT NOT NULL UNIQUE,
  default_shell_profile_id TEXT,
  default_agent_type TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE app_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  active_workspace_id TEXT,
  FOREIGN KEY (active_workspace_id) REFERENCES workspaces(id)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  cwd TEXT NOT NULL,
  shell_profile_id TEXT NOT NULL,
  command TEXT,
  args_json TEXT,
  agent_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE terminal_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  process_id INTEGER,
  started_at TEXT,
  ended_at TEXT,
  exit_code INTEGER,
  signal INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE layouts (
  workspace_id TEXT PRIMARY KEY,
  layout_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE prompt_drafts (
  session_id TEXT PRIMARY KEY NOT NULL,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE prompt_history (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (run_id) REFERENCES terminal_runs(id) ON DELETE CASCADE
);
```

WP4.5 使用 schema migration 3 新增 `root_path_key` 和 `app_state`。规范化路径键由 Main 中唯一的 Windows 路径规范化实现生成并在迁移事务内回填；运行时不得在 Active Workspace 丢失时重新选择“最早 Workspace”来隐藏损坏。

WP5 使用 schema migration 4 事务化新增 `prompt_drafts` 和与原始 Run 相关的 `prompt_history`。Migration 失败必须完整回滚并保留 schema-v3 身份；Session 关闭通过外键级联删除两类 Prompt 数据。Unread 和 PTY 输出不持久化。

ADR-0012 增加启动语义而不增加 schema migration：Persistence 初始化在一个事务中统计并按外键安全顺序删除 Prompt History、Prompt Draft、Layout、Run 和 Session，保留 Workspace catalog 与 Active Workspace。任何删除失败必须回滚并阻止启动；成功后 Main 记录每类删除数量。Renderer 随后只为 Active Workspace 创建、挂载并自动启动唯一 `Shell 1`。

---

## 14. 启动与重新附着策略

需要严格区分完整应用启动和 Renderer-only reload。

### 14.1 完整应用启动

完整启动只恢复：

- Workspace catalog 与上次 Active Workspace
- Workspace 名称、精确 Root 和 Workspace-level 设置
- 应用主题等 UI preference

Session、Run、Pane Layout、Session Launch Directory、Session palette、Prompt Draft 与 Prompt History 不恢复。Persistence 在 SessionRuntime 创建前原子删除这些旧记录；Renderer bootstrap 和 Shell Profile 加载成功后，创建 `Shell 1`、提交单 Pane 布局、等待 xterm Pane 挂载，再自动启动一个新的 Run。旧 Session ID 不得复用，旧活跃 Run 不得被解释成正常退出、失败或 Agent `turn_finished`。

如果 Active Workspace 不存在，显示 Workspace 创建空态；创建 Workspace 后同样自动挂载并启动其 `Shell 1`。打开另一个没有 Session 的 Workspace时也执行这一规则。

### 14.2 Renderer-only reload

Renderer-only reload 不执行完整启动清理。如果 Electron Main 仍拥有活动 PTY，Renderer bootstrap 必须对账所有 Workspace 的持久化 active Run、Run ownership 与 PtyManager，重新绑定原 Run 和事件发送目标；不得显示为 idle、创建第二个 Run，或额外创建 `Shell 1`。三方状态不一致时明确失败并记录诊断。

### 14.3 Agent conversation recovery

ephemeral Session 不提供跨完整应用重启的 WayTerminal Session identity。具备精确 Resume 的 Adapter 仍可在同一 Session 生命周期内维护绑定，但如果产品未来需要跨启动恢复 Grok 等 Agent conversation，必须另行设计 Workspace-owned durable conversation binding；不得重新借用已删除的 Session row，也不得使用裸 `--resume`／`-c` 或静默创建新对话。

### 14.4 关闭应用

V1 不提供系统托盘或后台守护进程。窗口关闭就是应用退出：

- 没有活跃 Run 时不显示确认，但仍先执行 fallible application teardown
- 存在活跃 Run 时拦截关闭，显示数量，并只提供“取消”和“停止全部并退出”
- 用户确认后禁止创建新 Run，等待已经进入 `starting` 的 Run 完成或失败，再完成 persistence / ownership / PtyManager 对账
- 把全部活跃 Run（包括此前已 `stopping` 的 Run）的停止原因统一改记为 `app-shutdown`，并行发送优雅中断
- 在统一的有限清理期限内保持 Agent Observation Bridge 可用，以接收最终结构化事件
- 期限到达后终止每个 PTY 的完整 Windows 进程树，不能只杀顶层 Shell
- 进程确认退出后再 dispose Adapter、撤销旁路令牌、撤销 IPC 并关闭数据库
- 只有协调器到达完成态后，才通过显式 Main 进程终止边界退出；`app.quit()` / `app.exit()` 不拥有 fallible cleanup
- 记录每个 Run 的停止原因 `app-shutdown`、各清理阶段耗时、最终退出信息和强制终止结果
- 任一进程树确认清理失败时中止正常退出，显示仍存活的 PID 和可重试错误；不得静默留下进程
- Persistence 初始化失败发生在普通运行期资源成立前；报告并关闭部分数据库资源后直接使用 fatal-startup 终止边界，不进入 SessionRuntime 协调器

当前实验分支不会在完整应用重启后保留 Grok Conversation ID；跨启动恢复需要上述独立的 durable binding 决策。

---

## 15. 开发阶段

### 开工门禁：可演进的单终端纵向切片

在完成完整的阶段 0 之前，先交付一个可以继续演进、而非一次性丢弃的端到端技术切片，用它验证风险最高的终端主链路。

范围仅包括：

- `pnpm dev` 启动 Electron 窗口
- 默认启动 `pwsh.exe`
- 打通 `xterm.js → Typed IPC → node-pty`
- 支持终端输入、输出和 Resize
- 支持 `Ctrl+C` 中断前台进程
- 关闭窗口时清理 PTY 子进程
- PTY 启动失败时在 UI 显示明确错误
- 为 PTY 创建、Resize、退出和 IPC 失败提供结构化日志

明确不包括：

- Windows 安装包
- WSL 和任何 Agent CLI 验证
- SQLite、Workspace 和 Session 列表
- 分屏
- Agent Status Snapshot
- Prompt Composer

通过这个门禁后，再扩展 Shell 和 Agent 兼容性，并在终端主链路稳定后完成 Windows 安装包验证。

## 阶段 0：仓库初始化

目标：

- 创建 Electron + Vue 3 + TypeScript 项目
- 配置 pnpm
- 配置 ESLint
- 配置 TypeScript
- 配置开发构建
- 创建基础 IPC

验收标准：

- Windows 10 正常启动
- Renderer 正常显示 Vue 页面
- Main 和 Preload 可通信
- 开发模式支持热更新

---

## 阶段 1：终端基础能力

只做一个终端 Pane。

任务：

- 接入 xterm.js
- 接入 node-pty
- 启动 PowerShell 7
- 启动 Windows PowerShell
- 启动 WSL Ubuntu
- 支持输入
- 支持 Resize
- 支持复制粘贴
- 支持关闭进程
- 支持进程退出事件

验收测试：

```text
PowerShell 7
CMD
WSL Ubuntu
Codex
OpenCode
Pi
Grok Build
Vim
tmux
top/htop
mvn test
pnpm build
中文目录
中文输入
大量日志输出
Ctrl+C
```

通过标准：

- 不丢字符
- 不重复字符
- 中文输入法正常
- 终端缩放正常
- Codex、OpenCode、Pi 和 Grok Build 的 TUI 不错位
- 大量输出时 UI 不明显卡顿
- 关闭 Session 后子进程被正确清理
- 有活跃 Run 时关闭窗口会先确认，并清理完整进程树
- V1 不会最小化到托盘继续运行

---

## 阶段 2：Workspace 和 Session

任务：

- 创建和列出多个 Workspace
- 选择本地目录
- Workspace 自定义名称与重命名
- 打开和切换 Active Workspace
- 创建 Session
- 选择 Shell Profile
- 选择 Agent Profile
- Session 重命名
- Session 一步关闭（Main 先停止并验证进程树，再删除）
- 左侧 Session 列表与 Run 标识
- 保存 Workspace
- 保存 Active Workspace
- 在当前 Main 生命周期内保存 Session 描述和布局

验收标准：

- 可以注册两个不同 Root 的 Workspace，并跨完整重启恢复名称和 Root
- 一个 Workspace 可以打开多个 Session
- Session 有明确标题
- 新 Session 和分屏 Session 的默认启动目录精确等于所属 Workspace Root
- 切换 Workspace 不停止、重启或复制其他 Workspace 的活跃 Run
- Root 无效或重复时明确失败，不使用隐式 CWD fallback
- 应用重启后 Workspace 仍存在
- 应用重启后恢复上次 Active Workspace
- 完整应用重启永久删除旧 Session、Run、Layout、Prompt Draft 与 Prompt History
- 完整应用重启后只创建一个新 `Shell 1`、一个单 Pane Layout，并在 Pane 挂载后自动启动一个 Run
- Renderer-only reload 保留并重新附着同一 Main 的精确 Run，不执行上述清理

---

## 阶段 3：分屏布局

任务：

- 水平分屏
- 垂直分屏
- 调整比例
- 关闭 Pane
- 激活 Pane
- 保存布局
- 恢复布局

验收标准：

- 支持二分屏
- 支持四分屏
- 拖动比例后可保存
- 应用重启后布局一致
- 激活 Pane 有清晰视觉反馈
- Prompt 只发送给激活 Pane

---

## Preview Distribution 门禁：可独立安装且不影响开发

任务：

- 固定 Preview app ID、产品名、预发布版本和 Windows x64 NSIS 目标
- 隔离 Preview、开发和显式验收数据 Profile
- 为每个 Profile 建立单实例所有权
- 校验并打包 `better-sqlite3`、`node-pty` 官方预构建
- 生成 `win-unpacked` 和 assisted NSIS 安装器
- 使用一次性目录验证安装、真实 PTY/SQLite、重启、卸载

验收标准：

- 后续源码构建不会打开或迁移 Preview 数据库
- 打包 EXE 与真实安装 EXE 均通过完整 Electron 矩阵
- 第二实例不创建窗口、数据库或 PTY
- 卸载不删除 Workspace 元数据或用户项目
- 未签名状态、artifact SHA-256 和剩余 WP11 范围有明确记录

---

## 阶段 4：Run State、未读与通知基础

状态：WP5 已实现并验证。NotificationService 当前只有可信结构化意图入口和精确点击路由，没有生产 producer；第一个 Adapter 才补真实事件到 OS 的端到端证据。ADR-0012 在当前分支上撤下跨启动 `interrupted` 恢复展示，但保留同一 Main 中的 Run 状态边界。

任务：

- 实现 `starting / running / stopping / exited / failed` Run State；`interrupted` 仅保留为历史 schema 值
- 完整启动事务删除旧 Run 与所属 Session，并记录删除数量，不伪造退出码或 Agent 状态
- 在 Session 列表中区分“存在活跃 Run”和“当前未运行”
- 保存退出时间、退出码和信号作为 Run 诊断信息
- 未读状态
- 建立系统通知服务，但不从 PTY 事件生成“Agent 完成”通知

允许的规则：

```text
PTY 创建成功                    Run State = running
请求停止                       Run State = stopping
PTY 退出                       Run State = exited，并记录 exitCode/signal
PTY 创建失败                    Run State = failed
完整启动发现任何旧 Run            与所属 Session 原子删除，不伪造 exitCode
非当前 Pane 产生终端输出         unread = true
```

本阶段不产生 Agent Activity 或 Agent Attention。静默时间、输出频率和退出码都不能生成 `working`、`turn_finished` 或 Attention。

验收标准：

- 左侧 Run 标识与进程生命周期一致
- 非零退出码显示为 Run 诊断，不显示为 Agent Turn 失败或完成
- PTY 退出不会触发“Agent 已完成”通知
- 未清洁关闭后的旧活跃 Run 在下一次完整启动与所属 Session 一起删除，并有结构化计数
- 点击通知可以聚焦对应 Session
- 非活动 Session 有未读提示

---

## 阶段 5：Prompt Composer

状态：WP5 的 migration 4、每 Session Draft、相关 Run History、上下文切换前 flush、精确 Active Pane 发送和 typed uncertain-delivery handling 已实现并有历史验证；当前实验 shell 暂停 Composer UI，启动清理会删除 Draft／History。以下任务与验收仅在重新启用 Composer 时适用。

任务：

- 多行输入
- `Ctrl+Enter` 发送
- Prompt 历史
- 自动保存草稿
- 清空
- 当前 Session 标识

验收标准：

- 长 Prompt 不需要在终端单行编辑
- 换行内容可以完整发送
- 只能发送到当前激活 Pane
- Session 切换后草稿不会错误串线
- 历史 Prompt 可重新使用

---

## 阶段 6：结构化 Agent Adapter 与三轴状态

任务：

- 建立 Adapter Registry、capabilities 和版本兼容检查
- 建立 Activity、Attention 和 Integration Health Store
- 把 Codex、OpenCode、Pi 和 Grok Build 的官方事件映射为各自可观测的状态轴
- 保存来源、版本、最后事件 ID、观测时间和结构化错误
- 事件源失联时显式降级，且不影响 PTY
- 仅为具备精确 Resume 支持的 Adapter（V1 中仅 Grok Build）保存 Agent Session ID 和生成 Resume 命令；Resume 是启动路径职责，不是 capabilities 中的声明轴
- 为 Grok 首次 `--session-id <uuid>`、后续精确 `--resume <uuid>`、显式新建与恢复失败编写集成测试
- 为正常事件、乱序、重复、缺失、断连和不兼容版本编写契约测试

验收标准：

- 状态不依赖终端文本解析
- 同一时刻可以表达 `activity=working` 与 `attention=unknown`
- 不支持某项 capability 与 Adapter 故障在 UI 和日志中可区分
- `turn_finished` 不被展示成业务任务成功
- Agent 升级后终端仍能使用
- Adapter 异常不会导致 PTY 崩溃
- 状态来源、健康变化和降级原因可观测、可记录

---

## 16. MVP 功能边界

第一版必须完成：

```text
Workspace
Session
PowerShell / WSL
Codex / OpenCode / Pi / Grok Build 可作为终端命令启动
xterm.js 终端
分屏
Run State、未读状态
四个一等 Adapter 的 Activity / Attention / Integration Health 与 capabilities
Grok Build 同一 ephemeral Session 内的精确 ID 绑定与 Resume
当前 Main 生命周期内的会话布局保存
Prompt delivery infrastructure（Composer UI 暂停）
仅由结构化 `turn_finished` 触发的通知
```

第一版禁止增加：

```text
远程 SSH
SFTP
文件编辑器
内置浏览器
AI Chat
Agent 自动编排
多人协作
账号登录
云同步
插件市场
主题市场
终端录制
工作流引擎
```

当第一版稳定后，再评估新需求。

---

## 17. UI 原则

### 17.1 信息密度

界面需要清晰，但不能拥挤。

左侧 Session 每一行最多展示：

```text
状态图标
Session 名称
Agent 类型
运行时间或未读数
```

不要在列表中塞入大量描述。

### 17.2 状态优先

视觉层级顺序：

```text
明确需要批准或输入
Run、Agent 或 Adapter 异常
Turn 正在进行
Turn 已交还控制权
未知或当前未运行
```

`approval_required`、`input_required` 和错误必须最容易被发现。Integration Health 的告警不能伪装成 Agent 执行错误。

### 17.3 不花哨

避免：

- 过度渐变
- 动态粒子
- 大面积毛玻璃
- 复杂背景
- 无意义动画
- 大量彩色图标
- 每个区域不同颜色

建议：

- 深色和浅色主题
- 统一边框
- 适度圆角
- 清晰字体层级
- 微弱状态动画
- 终端区域尽量纯净

### 17.4 键盘优先

推荐快捷键：

```text
Ctrl+Shift+T       新建 Session
Ctrl+Shift+W       关闭 Session
Ctrl+Shift+D       垂直分屏
Ctrl+Shift+E       水平分屏
Ctrl+1..9          切换 Session
Ctrl+K             Command Palette
Alt+方向键         切换 Pane
```

快捷键必须允许用户修改。

---

## 18. 错误处理原则

项目必须遵守：

### Fail Fast

错误不能静默通过。

错误示例：

- PTY 启动失败
- Shell 路径不存在
- CWD 不存在
- SQLite 写入失败
- IPC 参数不合法
- Session ID 不存在

都必须：

- 明确抛出
- 输出结构化日志
- 在 UI 显示可理解的信息
- 保留诊断信息

### Fix the Cause

不要使用临时字符串判断和随机延迟掩盖问题。

错误实现：

```ts
setTimeout(() => {
  fitAddon.fit();
}, 1000);
```

正确方向：

- 找到布局完成的真实时机
- 使用 ResizeObserver
- 明确记录尺寸变化
- 对异常尺寸抛出日志

### Make It Observable

至少记录：

```text
Session 创建
PTY 启动命令
PTY PID
PTY Resize
PTY Exit Code
应用退出确认、Run 停止阶段、进程树清理结果
Agent Activity / Attention 变化
Agent Integration Health 与 capabilities
Agent 事件来源、版本、事件 ID 和观测时间
IPC 调用失败
数据库写入失败
布局恢复失败
```

不要记录：

- API Key
- Token
- 完整 Prompt
- 用户终端完整输出
- 敏感环境变量

---

## 19. 建议的第一个开发任务

### Issue #1：实现单终端原型

目标：

在 Electron 窗口中启动一个可交互的 PowerShell 7 终端。

范围：

- Electron Main
- Preload
- Vue Renderer
- xterm.js
- node-pty
- 输入输出
- Resize
- Exit
- 基础日志

不包含：

- Workspace
- Session 列表
- 分屏
- SQLite
- Agent Status Snapshot
- Prompt Composer
- 设置页

验收条件：

```text
1. 应用启动后显示一个终端
2. 默认启动 pwsh.exe
3. 可以正常输入命令
4. 可以执行 cd、dir、git、node、java
5. 调整窗口大小后终端尺寸正确
6. Ctrl+C 能中断前台进程
7. 关闭窗口后 PTY 子进程被清理
8. 启动失败时 UI 显示明确错误
9. PTY 创建、Resize、退出和 IPC 失败都有结构化日志
```

---

## 20. 推荐开发顺序

```text
1. Electron + Vue 项目启动
2. 单个 xterm.js 组件
3. node-pty 启动 PowerShell
4. Typed IPC
5. ResizeObserver
6. 进程清理、错误 UI 与结构化日志
7. 通过单终端开工门禁
8. Shell Profile 与 WSL
9. Grok Build / Codex / OpenCode / Pi TUI 兼容性实测
10. Session / Run Store
11. 单 Workspace 与左侧 Session 列表
12. Split Tree
13. SQLite
14. Multi-Workspace catalog、精确 Root 与 live-Run 安全切换
15. Preview Distribution、数据 Profile 隔离和真实安装验收
16. Prompt delivery infrastructure（Composer UI 当前暂停）
17. Run State、未读与通知基础
18. Adapter Registry 和三轴状态 Store
19. 按 Grok Build → Codex → OpenCode → Pi 的顺序实现 V1 Agent Adapter
20. Grok Build 同一 Session 生命周期内的精确 ID 绑定与 Resume
21. Windows 正式发布加固
```

不要跳过第一阶段直接开始做 UI。

---

## 21. 项目成功标准

项目第一阶段成功，不是因为 UI 像 Wave 或 Otty。

而是因为：

- 同时开十个 Agent 仍然容易找到目标会话
- 能快速发现哪个 Agent 在等待输入
- 不需要打开十个独立终端窗口
- 分屏和切换稳定
- 关闭重开后工作区可以恢复
- 长 Prompt 输入明显优于直接在终端中编辑
- 任一 Agent Adapter 升级、降级或失效后，基础终端仍然可用
- 产品没有变成另一个复杂的 Agent 平台

---

## 22. 一句话架构原则

```text
终端能力使用成熟组件，
Agent 能力作为可选增强，
产品价值集中在会话管理和状态可视化。
```

---

## 23. 后续可选功能

MVP 稳定后，可以考虑：

```text
WSL tmux 保活
Codex / OpenCode / Pi 原生 Resume（核验后逐项决定）
Git 工作台后续切片（第一切片已实现）
Session 搜索
Prompt 收藏
Prompt Queue
文件路径拖入
工作区模板
任务完成声音
Session 运行耗时
全局 Command Palette
主题和字体设置
导出诊断日志
```

Git 工作台不属于 V1 门禁。2026-07-30 批准并实现的第一切片只做：Root 下多
Workspace Repository 发现与显式选择、FILES／CHANGES 分段、Change Entry 分组、整
文件多选 stage／unstage、全高行内 Diff（含把重新确认过的 untracked 文件显示为
整文件新增，并显式呈现空文件／metadata-only 变化），以及 Main 重新验证 Commit Set
后提交。现存文件逐请求执行 canonical containment，Git pathspec 固定 literal，rename
mutation 同时处理 current／original path，仓库探测失败不会降级成“无仓库”。Git
命令只使用 `execFile` 参数数组和明确 pathspec，不拼接 Shell 字符串、不走 PTY、不修改
用户 Git 配置；状态不持久化、不轮询。第一切片明确不做 hunk staging、Changelist、
冲突编辑、历史图、rebase、push／PR／`gh`、AI 或 IDEA 功能对齐。后续任何一项都需要
新的范围批准；发送 Workspace 内容到外部 AI 服务还需要独立信任边界 ADR。

2026-07-31 已实现并验证的第二切片只优化逐文件 Diff 审阅：transient Diff Review Queue、
Previous／Next、inline／side-by-side、覆盖层显式 Refresh、modal keyboard/focus，
以及整文件 Stage & Next／Unstage & Next。它逐文件 lazy 读取，不新增 wire contract、
仓库级聚合 Diff、后台预取、polling、watcher 或持久化。该范围已批准实施，详细
interface、游标重定位和完成门禁见
[`2026-07-31-git-diff-review-mode-design.md`](docs/design/2026-07-31-git-diff-review-mode-design.md)；
538/538 tests 与 14/14 聚焦源码 Electron 证据见
[`git-diff-review-mode-validation.md`](docs/implementation/git-diff-review-mode-validation.md)。

用户随后批准的 rail A pass 只深化现有 CHANGES presentation：420px 默认 rail、
300–520px resize、filename-first two-line rows、本地 filter、focused collapse 与
单一 title-bar rail toggle。它不改变本节任何 Git authority／security／scope
边界；详细设计见
[`2026-07-31-git-workbench-rail-a-design.md`](docs/design/2026-07-31-git-workbench-rail-a-design.md)，
合并门禁更新为 543/543 tests 与 20/20 聚焦源码 Electron。
用户随后报告 Stage／Close 被 Electron 原生 caption buttons 覆盖；动态 header
safe-area 修复与真实几何回归将聚焦源码 Electron 门禁更新为 21/21，Diff body 宽度和
高度保持不变。用户再选择的 two-tier header 将 document identity 与 review actions
分成固定 `54px + 56px` 两层，保持 navigation 几何居中、file action 独立靠右；新增
row／centering／containment 回归后聚焦源码 Electron 门禁更新为 22/22，视觉 QA 通过。

仍然不建议扩展成：

```text
远程运维平台
团队协作平台
Agent 自动编排平台
IDE
浏览器
文件管理器
```

这里的“可选 Git 工作台”是围绕 Workspace 的受限提交工具，不改变“不把 WayTerminal 做成通用 IDE”的产品边界。

---

## 24. 最终决策

本项目采用以下路线：

```text
参考 Otty 的产品设计
参考 Wave 的状态和布局
参考 Tabby 的终端交互
使用 xterm.js 作为终端渲染层
使用 node-pty 作为 PTY 层
使用 Electron + Vue 3 实现产品层
使用显式 Workspace 作用域管理多个精确本地 Root
切换 Active Workspace 不改变其他 Workspace 的 Run 生命周期
使用 Electron Builder 生成固定版本的 Windows x64 Preview
隔离 Preview、源码开发与显式验收的 Application Data Profile
```

不直接 Fork Wave。

不从零实现终端核心。

先完成稳定、轻量、适合 Coding Agent 的本地多会话终端。
