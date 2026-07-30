# 应用启动时不自动创建 Run

状态：Accepted on `main`; superseded by ADR-0012 on
`feat/ephemeral-session-shell`。以下内容仍是已验证基线和 Renderer-only reload
边界，不是当前实验分支的完整应用启动行为。

WayTerminal 重新打开时只恢复 Workspace catalog、Active Workspace、各 Workspace 的 Pane 布局、Session 身份、启动配置和 Agent Conversation Binding，不自动创建 PTY、Shell、Hook 接收器或 Agent 进程。所有 Session 初始显示为未运行；用户显式点击启动或恢复后，才创建新的 Run。

如果持久数据中仍有 `starting`、`running` 或 `stopping` 的旧 Run，启动恢复事务将其标记为 `interrupted`，记录未清洁关闭原因，但不伪造退出码或 Agent `turn_finished`。这个方案牺牲一键恢复全部运行现场，换取没有意外命令执行、并发启动或 API 消耗的可预测启动行为。

仅刷新 Renderer 不属于“应用启动”。只要同一个 Electron Main 仍然存活并确实拥有 PTY，`workspace:bootstrap` 就应在核对所有 Workspace 的持久化活跃 Run、Run ownership 和 PtyManager 后，把 Renderer 重新绑定到原 Run；不得把隐藏 Workspace 中仍存活的 Run 显示成 idle，也不得创建重复 Run。三方状态不一致时必须明确失败并记录诊断。多 Workspace 的显式作用域与切换语义见 ADR-0010。

实施说明：WP1 的单终端硬门禁尚无 Workspace、Session 或启动按钮，为完整验证 `xterm.js → Typed IPC → node-pty`，其验证壳在 Renderer mount 时临时启动唯一的 `pwsh.exe`。这不是产品行为先例；引入持久 Session/Run UI 时必须删除该临时入口，并按本 ADR 要求改为用户显式启动。
