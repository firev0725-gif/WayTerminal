# WayTerminal 实施方案

> 一个专门用于同时运行和管理 Codex、OpenCode、Pi、Grok Build 等 Coding Agent 的本地桌面终端。
>
> 执行模型从 [`docs/implementation/execution-roadmap.md`](docs/implementation/execution-roadmap.md) 开始；本文保存完整设计依据。

实施状态（2026-07-29）：WP0–WP5、Windows x64 Preview Distribution、主题/终端可用性加固均已实现并验证；基线证据见 [`wp45-validation.md`](docs/implementation/wp45-validation.md)、[`preview-packaging-validation.md`](docs/implementation/preview-packaging-validation.md)、[`wp5-validation.md`](docs/implementation/wp5-validation.md) 与 [`terminal-tui-scroll-validation.md`](docs/implementation/terminal-tui-scroll-validation.md)。WP6 按 GitHub issues #2–#8 逐票交付：WP6-01～WP6-04 已通过 PR #9、#10、#11、#13 合入 `main`；WP6-05 已通过 PR #15 合入 `main`（`b726e63`）；WP6-06 Typed IPC 与 Renderer AgentStatus store 已通过 PR #17 合入 `main`（`f73ce60`），门禁为 384 项测试以及 lint、typecheck、production build。其审核 P2 已延期为 #18，并原生阻塞 #8。WP6-07 blocker #14 已通过 PR #19 合入 `main`（`72bd297`）：共享 wire schema 只接受每个类型化 degradation reason 唯一合法的 Integration Health 等级，并导出 Main pipeline degradation 复用的同一映射，矛盾配对在 schema edge 失败而非被静默覆盖；门禁为 385 项测试以及 lint、typecheck、production build。Follow-up #16 已通过 PR #20 合入 `main`（`92b6b2d`）：pipeline 在 Run teardown 开始时同步停止接收事件，等 `dispose()` 成功后才记录唯一 clean close，同步抛错、异步拒绝或 2 秒超时只记录携带完整关联信息的 failure；建桥失败遵守同一终态规则；`runFinished` 是可等待且幂等的 bounded Promise，由 SessionRuntime 在 stop、rollback 与 Application Shutdown 成功完成前追踪并 drain；门禁为 389 项测试以及 lint、typecheck、production build。Follow-up #18 已在 `fix/wp6-agent-status-workspace-scope` 实现并于 PR #21 审核中：Main-internal `{ workspaceId, snapshot }` change envelope 保留模型 ownership，每个 Renderer 的下一次成功 hydration 原子替换订阅 scope，foreign Workspace push 在 Main 被抑制；共享 wire Snapshot 不扩张，destroyed sender cleanup 先于 scope filter，失败日志携带 update/subscriber 双 Workspace；门禁为 392 项测试以及 lint、typecheck、production build。WP6-07 尚待最终验收与文档收口，#18 合入后开始。设计见 [`2026-07-29-wp6-adapter-infrastructure-design.md`](docs/design/2026-07-29-wp6-adapter-infrastructure-design.md)。IDEA 风格 Git 工作台仍是可选后续，不阻塞 V1。

---

## 1. 项目定位

本项目不是另一个功能庞杂的 Warp，也不是远程控制平台，更不是多 Agent 自动编排系统。

核心目标是：

- 在一个桌面应用中同时打开多个终端型 Coding Agent 会话
- 在不同 Agent 能力不一致时，仍然诚实展示可确认的活动、注意力和集成健康信息
- 支持多项目、分屏、会话恢复和快速切换
- 保留完整原生终端能力
- 提供适合长 Prompt 的输入体验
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
- Grok Build V1 使用 WayTerminal 持久保存的精确 Grok Session ID 恢复对话，不使用“当前目录最近会话”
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

第一版围绕四个持久或运行时对象，以及一个聚合状态读模型设计：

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

一个 Workspace 是用户命名并持久保留的本地项目范围，对应一个精确 Workspace Root。它拥有独立的 Session 与 Split Tree；Active Workspace 只表示 Renderer 当前可见和接收新建操作的 Workspace，不会停止其他 Workspace 的 Run。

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

WP4.5 锁定规则：

- Workspace 名称可修改；Root 在 WP4.5 创建后固定
- 等价的 Windows 路径只能注册一次；名称可以重复，UI 同时显示路径
- 创建 Workspace 时原子创建一个 idle `Shell` Session 和单 Pane 布局，但不创建 PTY 或 Run
- 新建和分屏创建的 Session 默认把 Workspace Root 保存为 Session Launch Directory
- 用户通过 `New session` 或 Split 显式创建的 Session，在权威 Session/Layout 提交且 Pane 挂载后自动启动精确的新 Session；Workspace 的初始 idle Session、应用启动、Renderer reload、Workspace open 和选择已有 idle Session 都不得触发自动 Run
- Root 缺失或不可访问时明确失败，不回退到 `process.cwd()`、其他 Workspace 或应用启动目录
- 新安装允许零 Workspace，并显示显式创建/选择目录空态
- 旧数据库保留原 Workspace 身份，并一次性迁移为 Active Workspace

### 3.2 Session 与 Run

一个 Session 是用户在 Workspace 中持久保留的工作槽位。关闭应用、PTY 退出或重新启动命令都不会改变 Session 的身份。

一个 Run 表示 Session 的一次 PTY 运行。启动或重新启动 Session 时创建新的 Run；停止 Run 不等于删除 Session。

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
- 停止 Run 后仍可从原 Session 再次启动
- 删除 Session 与停止 Run 是两个不同操作
- 布局引用 Session，不引用某次短暂的 Run
- Session 始终属于一个 Workspace，跨 Workspace 布局或 Session 引用必须失败
- 切换 Active Workspace 不停止、重启或复制 Run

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
interrupted 上次没有记录到终态，且当前版本无法重新附着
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
│ Workspace: ksybl-saas                         ＋  Ctrl+K  设置 │
├──────────────────┬─────────────────────────────────────────────┤
│ PROJECTS         │                                             │
│                  │       Codex · Issue #7                      │
│ ksybl-saas       │       工作中 · 2m 18s                       │
│  ● Codex #7      │                                             │
│  ? Grok Research │       terminal output...                    │
│  ! Backend Test  │                                             │
│                  ├─────────────────────────────────────────────┤
│ noteflow         │       OpenCode · Review                     │
│  ! Review        │       需要批准                              │
│  ○ Frontend      │                                             │
│                  │       Allow command?                        │
│                  │                                             │
├──────────────────┴─────────────────────────────────────────────┤
│ Prompt Composer                                      Send  ⏎   │
└────────────────────────────────────────────────────────────────┘
```

核心区域：

1. 左侧 Workspace 和 Session 列表
2. 中间终端分屏区域
3. 底部默认折叠、由 `Prompt` 按钮展开的长 Prompt Composer
4. 顶部工作区和命令入口

WP4.5 的 Workspace selector 必须显示自定义名称和 Root，支持创建、重命名、打开与切换。每个 Workspace 显示活跃 Run 数量；切换后中间区域使用该 Workspace 的权威 Session/Layout 快照，隐藏 Workspace 的 Main-owned Run 继续运行。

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

## 12. Prompt Composer

底部提供长 Prompt 编辑区域。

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

第一版建议使用 SQLite。

保存：

- Workspace
- Session 描述
- Layout
- Shell Profile
- Launch Profile
- Prompt 历史
- UI 设置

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

---

## 14. 会话恢复策略

需要区分：

### 14.1 恢复布局

应用重新打开时恢复：

- Workspace catalog 与上次 Active Workspace
- Pane 布局
- 原有 Session 身份和标题
- Session Launch Directory
- Shell Profile
- Agent 类型
- 启动命令

第一版优先完成这个，但 hydration 阶段不得创建 PTY、Shell、Hook 接收器或 Agent 进程。所有恢复的 Session 初始显示为“未运行”；即使应用退出前存在活跃 Run，也必须等待用户显式操作。

Active Workspace 的恢复不限制其他 Workspace 的运行能力。Renderer-only reload 时，Main 必须先对账所有 Workspace 中持久化活跃 Run、Run ownership 与 PtyManager，再返回 Active Workspace 快照和后台 live-Run hydration；不能只检查当前可见 Workspace。

### 14.2 恢复进程

Electron 退出后，PTY 子进程通常也会结束。

应用重启不会把旧进程冒充为仍在运行，也不会自动启动新进程。用户重新启动原 Session 时才创建新的 Run，并保留旧 Run 的退出或中断信息用于诊断。

如果启动时数据库中仍有 `starting`、`running` 或 `stopping` 的旧 Run，说明上次没有记录到可靠终态。启动恢复事务必须把它标记为 `interrupted`，记录 `reason=unclean-shutdown` 和发现时间；不能伪造退出码，也不能因此生成 Agent `turn_finished`。

Renderer-only reload 不执行上述启动恢复事务。如果 Electron Main 仍拥有活动 PTY，Renderer bootstrap 必须对账持久化 Run、Run ownership 与 PtyManager，重新绑定原 Run 和事件发送目标；不得显示为 idle 或创建第二个 Run。

可选路线：

#### 路线 A：重新启动命令

第一版采用。

应用重新打开后：

- 显示上次 Session
- 标记为未运行
- 不自动执行 Shell、Agent 命令或原生 Resume
- 用户点击后为原 Session 创建新 Run
- 用户选择“恢复”且存在精确 Resume 命令时才执行 Resume

#### 路线 B：WSL + tmux

后续可实现：

```text
Electron
    ↓
wsl.exe
    ↓
tmux attach/create
    ↓
选定的 Agent CLI
```

这样关闭桌面 UI 后，Agent 仍可继续运行。

#### 路线 C：Agent 原生 Resume

由具备精确 Resume 支持的 Agent Adapter（V1 中仅 Grok Build）生成恢复命令并保存对应 Agent Session ID。Resume 不属于观测能力轴，不在 `AgentAdapterCapabilities` 中声明；它由 Adapter 的启动路径负责——从持久化绑定构造 `--session-id`/`--resume` 启动参数。Grok Build 在 V1 中使用 WayTerminal 生成的 UUID：首次运行执行 `grok --session-id <uuid>`，后续新 Run 执行 `grok --resume <uuid>`。精确恢复失败时不得静默退回新会话。其他 Agent 的原生 Resume 只有在协议核验并单独确认范围后才进入 V1。

### 14.3 关闭应用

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

Grok Conversation ID 属于持久 Session，不随 Run 停止而删除；下次用户可显式精确恢复。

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
- Session 关闭
- 左侧 Session 列表与 Run 标识
- 保存 Workspace
- 保存 Active Workspace
- 保存 Session 描述

验收标准：

- 可以注册两个不同 Root 的 Workspace，并独立恢复名称、Session 和布局
- 一个 Workspace 可以打开多个 Session
- Session 有明确标题
- 新 Session 和分屏 Session 的默认启动目录精确等于所属 Workspace Root
- 切换 Workspace 不停止、重启或复制其他 Workspace 的活跃 Run
- Root 无效或重复时明确失败，不使用隐式 CWD fallback
- 应用重启后 Workspace 仍存在
- 应用重启后恢复上次 Active Workspace
- 应用重启后 Session 描述仍存在
- 应用重启只恢复布局和 Session，不自动创建 Shell 或 Agent Run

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

状态：WP5 已实现并验证。NotificationService 当前只有可信结构化意图入口和精确点击路由，没有生产 producer；第一个 Adapter 才补真实事件到 OS 的端到端证据。

任务：

- 实现 `starting / running / stopping / exited / failed / interrupted` Run State
- 实现启动恢复事务：把没有可靠终态的旧 Run 标记为 `interrupted`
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
启动发现旧 Run 没有可靠终态      Run State = interrupted，不伪造 exitCode
非当前 Pane 产生终端输出         unread = true
```

本阶段不产生 Agent Activity 或 Agent Attention。静默时间、输出频率和退出码都不能生成 `working`、`turn_finished` 或 Attention。

验收标准：

- 左侧 Run 标识与进程生命周期一致
- 非零退出码显示为 Run 诊断，不显示为 Agent Turn 失败或完成
- PTY 退出不会触发“Agent 已完成”通知
- 未清洁关闭后的旧活跃 Run 会变为 `interrupted`
- 点击通知可以聚焦对应 Session
- 非活动 Session 有未读提示

---

## 阶段 5：Prompt Composer

状态：WP5 已实现并验证，包括 migration 4、每 Session Draft、相关 Run History、上下文切换前 flush、精确 Active Pane 发送和 typed uncertain-delivery handling。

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
Grok Build 精确 Session ID 绑定与 Resume
会话布局保存
Prompt Composer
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
Ctrl+Enter         发送 Prompt
Ctrl+Shift+P       聚焦 Prompt Composer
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
16. Prompt Composer
17. Run State、未读与通知基础
18. Adapter Registry 和三轴状态 Store
19. 按 Grok Build → Codex → OpenCode → Pi 的顺序实现 V1 Agent Adapter
20. Grok Build 精确 Session ID 绑定与 Resume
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
可选 Git 工作台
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

可选 Git 工作台不属于 V1 门禁。若后续批准，第一切片只做变更文件分组、整文件多选、staged/unstaged、点击查看 Diff 和提交明确选择；不做 hunk staging、Changelist、冲突编辑、历史图或 IDEA 功能对齐。Git 命令必须使用参数数组和明确 pathspec，不拼接 Shell 字符串，也不修改用户 Git 配置。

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
