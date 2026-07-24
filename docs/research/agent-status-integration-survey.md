# Agent 状态集成调研

日期：2026-07-24

## 结论

| Agent | 本机版本 | 保留原生 TUI | Activity `working` | Approval Attention | Activity `turn_finished` | 建议 |
|---|---:|---|---|---|---|---|
| Grok Build | 0.2.111 | 是 | `UserPromptSubmit` 能确认开始，但之后可能进入不可见的等待审批状态 | 官方 Hooks 没有 Permission Request 事件 | `Stop`；API 错误为 `StopFailure` | V1 第一个一等 Adapter；明确展示 Attention 不可观测 |
| Codex | 0.145.0 | 是 | Prompt Submit Hook | Permission Request Hook | Stop Hook | V1 一等 Adapter，覆盖 Activity 与审批 Attention |
| OpenCode | 1.18.4 | 是 | `session.status = busy` | `permission.asked` 到对应 `permission.replied` | `session.idle` / `session.status = idle` | V1 一等 Adapter，覆盖最完整的三轴状态 |
| Pi | 0.80.10 | 是 | 扩展事件 `agent_start` | 默认没有通用权限弹窗；只有 WayTerminal 自己提供权限门时才能精确上报 | 扩展事件 `agent_settled` | V1 状态 Adapter，可可靠覆盖工作中与本轮结束 |

以上状态都表示当前交互轮次，不表示用户的业务任务已经完成。

V1 一等 Agent Adapter 范围已固定为 Codex、OpenCode、Pi 和 Grok Build。四者都必须提供版本检测、capabilities、Integration Health、结构化事件契约测试和显式降级；“一等”不要求状态能力完全对齐。Claude Code 只作为普通终端命令运行，不进入本轮结构化集成。

产品实现顺序固定为 Grok Build → Codex → OpenCode → Pi。该顺序按用户实际使用频次决定，并不表示 Grok Build 的结构化状态能力比 OpenCode 更完整；首个 Adapter 必须先验证“能力受限但健康”的 UI 和诊断路径。

## Codex

推荐保留原生 CLI TUI，并通过稳定 Hooks 把结构化生命周期事件旁路发送给 WayTerminal：

- Prompt Submit：映射为 `activity=working`
- Stop：映射为 `activity=turn_finished`
- Permission Request：在请求打开到结构化响应结束期间映射为 `attention=approval_required`

Adapter 必须校验实际安装版本支持的 Hook 事件；未确认的 Input Attention 保持 `unknown`。`codex app-server` 能提供更深层的协议集成，但当前仍作为后续路线，不进入保留原生终端体验的 V1。

官方资料：

- [Codex Hooks](https://learn.chatgpt.com/docs/hooks)
- [Codex App Server](https://learn.chatgpt.com/docs/app-server)

## OpenCode

推荐在 PTY 中以固定 loopback 端口启动原生 TUI：

```text
opencode --hostname 127.0.0.1 --port <allocated-port>
```

WayTerminal Main Process 订阅同一进程公开的 `GET /event` SSE，并用事件中的 OpenCode `sessionID` 做关联。无需解析终端输出，也无需额外启动 `serve + attach` 两个进程。

本机 1.18.4 暴露的 OpenAPI 3.1 schema 已核验：

- `SessionStatus` 是 `idle | retry | busy`
- `session.status` 和 `session.idle` 可确认工作中与交还控制权
- `permission.asked` / `permission.replied` 以及 v2 对应事件可确认审批等待区间
- `session.error` 提供结构化错误
- `question.asked` 是等待用户回答，应映射为 `input_required`，不能伪装成权限审批

官方资料：

- [OpenCode Server](https://opencode.ai/docs/server/)
- [OpenCode CLI](https://opencode.ai/docs/cli/)
- [OpenCode Plugin Events](https://opencode.ai/docs/plugins/)
- [OpenCode Permissions](https://opencode.ai/docs/permissions/)

## Pi

本机安装的是 `@earendil-works/pi-coding-agent`。推荐继续运行原生交互模式，并用显式参数加载 WayTerminal 自带的桥接扩展：

```text
pi -e <wayterminal-status-bridge.ts>
```

扩展通过 loopback IPC 旁路发送结构化事件，不能把 JSON 写入 PTY stdout，以免破坏 TUI。关键事件：

- `agent_start`：开始处理
- `agent_settled`：Pi 明确保证此时不会再自动重试、压缩后重试或处理排队 continuation，适合映射 `turn_finished`
- `auto_retry_*`、`compaction_*`、`extension_error`：用于诊断和集成健康度

Pi 官方设计默认没有通用权限弹窗。任意第三方扩展自己的 `ctx.ui.confirm()` 在原生 TUI 模式下也没有统一的外部观察事件。因此：

- Pi 的 Approval Attention capability 默认为 `false`，对应 Attention 保持 `unknown`
- 如果以后由 WayTerminal 提供自己的 `tool_call` 权限门，该扩展可在打开和关闭确认 UI 时精确上报等待状态
- `--mode rpc` 有完整 JSONL 与 extension UI request/response，但会让 WayTerminal 接管 UI，不符合当前“保留原生终端体验”的边界

官方资料：

- [Pi README 与 CLI/设计边界](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md)
- [Pi Extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
- [Pi RPC Protocol](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)

## Grok Build

保留原生 TUI 时可使用 command 或 HTTP Hook，将事件旁路发送给 WayTerminal。官方 Hook 包含：

- `UserPromptSubmit`
- `PreToolUse` / `PostToolUse` / `PostToolUseFailure`
- `PermissionDenied`
- `Stop` / `StopFailure`
- Session、Notification、Subagent 和 Compaction 事件

Grok 可以从用户目录、项目目录或已启用插件发现 Hooks，并支持用 `--plugin-dir <PATH>` 为单次 CLI 启动加载插件。V1 因此选择随 WayTerminal 发布只读插件，并只在 WayTerminal 发起的 Grok Run 上追加 `--plugin-dir`：

- 不写入 `%USERPROFILE%\.grok\config.toml` 或 `%USERPROFILE%\.grok\hooks\`
- 不写入项目 `.grok`，因此不需要替用户授予 `/hooks-trust`
- 不覆盖或禁用用户已有 Hooks
- 插件 Hook 通过每个 Run 独立的本地旁路和随机令牌上报
- 只有 WayTerminal 发起的 Grok Run 被观测，不建立全局监听

官方 Hook JSON 会向 command Hook 的 stdin 提供 `hookEventName`、`sessionId`、`cwd` 和 `workspaceRoot`。Adapter 必须用这些字段与 WayTerminal Run ID 做关联，并拒绝令牌、Run 或 Session 不匹配的事件。

Grok 自动把对话保存在 `~/.grok/sessions/`，并支持：

- `grok --session-id <uuid>`：用调用方提供的 UUID 创建新会话，不恢复已有会话
- `grok --resume <session-id>`：精确恢复指定会话
- 裸 `grok --resume` 或 `grok -c`：恢复当前目录最近的会话

V1 选择由 WayTerminal 为首次 Grok Run 生成并持久化 UUID，之后只按该 ID 精确恢复。禁止使用“当前目录最近会话”，避免串接用户从其他终端创建的 Grok 对话。精确恢复失败必须显式报错，不能偷偷开始新对话。

但 Hook 列表没有“权限请求已经显示、正在等待用户”的事件。Grok 自带 Dashboard 能显示 `Needs input / Working / Idle / Completed / Failed`，说明产品内部知道该状态；目前官方没有把 Dashboard/leader socket 的状态协议作为稳定外部 API 发布。因此不得依赖未文档化 socket，也不得根据 TUI 文本猜测。

可选的 ACP 模式面向 IDE/工具集成，使用 JSON-RPC 而非原生终端会话。它可作为未来的深度集成路线，但不应替换终端优先的 V1。

官方资料：

- [Grok Build Hooks](https://docs.x.ai/build/features/hooks)
- [Grok Build Skills, Plugins and Marketplaces](https://docs.x.ai/build/features/skills-plugins-marketplaces)
- [Grok Build Settings](https://docs.x.ai/build/settings)
- [Grok Build Sessions](https://docs.x.ai/build/features/sessions)
- [Grok Build Permissions](https://docs.x.ai/build/features/permissions)
- [Grok Build Agent Dashboard](https://docs.x.ai/build/features/dashboard)
- [Grok Build Headless and ACP](https://docs.x.ai/build/cli/headless-scripting)

## 共同约束

- V1 一等 Adapter 固定为 Codex、OpenCode、Pi 和 Grok Build；Claude Code 仅为普通终端命令。
- Adapter 必须声明自己的状态能力，不能假设所有 Agent 都支持同一组事件。
- Agent Status 拆为 Activity、Attention 和 Integration Health；例如 Grok 可以是 `activity=working`、`attention=unknown`、`integrationHealth=healthy`。
- 不支持某种观测能力时，对应状态轴保持 `unknown`，但健康的 Adapter 不因此自动变成 `degraded`。
- 事件链失联时，受影响的状态轴必须立即变为 `unknown`，并记录 adapter、版本、session/run、最后事件和失败原因。
- PTY Run State 与 Agent Status Snapshot 必须分开；进程退出和退出码不能替代轮次状态。
- 终端文本、ANSI、静默时长和 CPU 使用率只能用于诊断，不能成为 Agent Activity 或 Agent Attention 的事实来源。
