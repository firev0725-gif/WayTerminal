# 完整启动清空 Session，并自动创建 Shell 1

状态：Accepted on `feat/ephemeral-session-shell`（2026-07-30）

## Context

早期 WayTerminal 把 Session 定义为跨应用重启保持身份的工作槽位，并按
ADR-0008 在启动时只 hydrate 元数据。实际试用表明，这会把上一次窗口中的
Session 数量、空闲槽位、布局和显式 Start／Stop／Restart 管理带回下一次使用，
占用界面空间，却没有恢复终端进程或 Agent 现场的实际价值。用户明确选择把
Workspace 作为唯一跨重启的工作范围，把 Session 视为本次应用运行中的终端槽位。

## Decision

完整 Electron Main 启动时，Persistence 在创建 SessionRuntime 之前执行一个事务：

1. 保留 Workspace catalog、Workspace Root 和 Active Workspace；
2. 统计并按外键安全顺序删除 `prompt_history`、`prompt_drafts`、`layouts`、
   `terminal_runs` 和 `sessions`；
3. 任一步失败就回滚整个事务并阻止应用继续启动；
4. 成功后用 `app.persistence.initialized` 结构化日志记录各类删除数量。

Renderer bootstrap 完成并加载 Shell Profiles 后，如果 Active Workspace 没有
Session，则创建标题为 `Shell 1` 的单 Pane Session，等 Pane 挂载后自动启动精确
的该 Session。打开一个空 Workspace、显式 `New session` 和 Split 也遵循
“权威 Session／Layout 提交 → Pane 挂载 → 自动启动”的顺序，不得回退到其他
Workspace、Shell 或 `process.cwd()`。

Session 的关闭是单一用户操作。Main 等待该 Session 已经进入的 start 完成，停止
并验证其精确 PTY 进程树，然后才删除 Session 与级联数据。停止、超时或进程树验证
失败时保留 Session，返回类型化错误并记录相关 Session／Run／Workspace 上下文。
Renderer 不提供独立 Start、Stop 或 Restart 控件。

Renderer-only reload 不是完整启动。只要同一个 Main 仍拥有 PTY，原有的持久化
Run ownership 对账与重新附着规则继续有效；不得执行启动清理、不得重复启动
`Shell 1`。同一个 Main 内切换 Workspace 也继续保留其他 Workspace 的活跃 Run。

Prompt 的共享契约、SQLite 表和精确交付实现暂时保留，以免把 UI 决策扩大成协议
删除；当前 shell 不挂载 Prompt Composer，完整启动清理会删除其 Draft 与 History。

## Consequences

- Workspace 是唯一跨完整应用重启保留的用户工作范围。
- Session、Run、Split Tree、Session palette、Prompt Draft 和 Prompt History 只在
  当前 Main 生命周期内保持身份；SQLite 仍用于 Main 权威关系、Renderer reload
  和 Workspace switching。
- 上一次非正常退出留下的 Run 不再作为 `interrupted` 历史展示，而是在下一次完整
  启动事务中与所属 Session 一起删除；这不代表 Run 正常退出或 Agent Turn 完成。
- 启动会主动创建一个 PTY，属于明确的产品行为，因此验证必须覆盖无旧 Session
  复用、唯一 `Shell 1`、单 Pane 布局、自动 Run 和可观察的删除计数。
- 既有 WP1–WP6 与 Preview 验证文档保持历史证据，不回写为新行为。

## Supersedes

本 ADR 在 `feat/ephemeral-session-shell` 上取代 ADR-0008 的“应用启动不自动创建
Run”决策，以及 ADR-0002 中“Session 身份跨应用重启保持”的部分。ADR-0002 的
Session／Run 类型边界在单次 Main 生命周期内继续成立：Run 仍是 Session 拥有的
一次 PTY 生命周期，Session 关闭前仍必须完成 Run 清理。
