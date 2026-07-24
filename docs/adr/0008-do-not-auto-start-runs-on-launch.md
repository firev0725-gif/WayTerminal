# 应用启动时不自动创建 Run

WayTerminal 重新打开时只恢复 Workspace、Pane 布局、Session 身份、启动配置和 Agent Conversation Binding，不自动创建 PTY、Shell、Hook 接收器或 Agent 进程。所有 Session 初始显示为未运行；用户显式点击启动或恢复后，才创建新的 Run。

如果持久数据中仍有 `starting`、`running` 或 `stopping` 的旧 Run，启动恢复事务将其标记为 `interrupted`，记录未清洁关闭原因，但不伪造退出码或 Agent `turn_finished`。这个方案牺牲一键恢复全部运行现场，换取没有意外命令执行、并发启动或 API 消耗的可预测启动行为。
