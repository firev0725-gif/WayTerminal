# 退出应用前确认并停止活跃 Run

WayTerminal V1 不提供托盘或后台守护进程。没有活跃 Run 时窗口可直接关闭；存在活跃 Run 时必须拦截关闭并显示数量，用户只能取消，或确认“停止全部并退出”。

确认后，应用停止接受新 Run，并行请求活跃 Run 优雅中断，在统一的有限期限内保留 Agent Observation Bridge；随后终止仍存活 PTY 的完整 Windows 进程树。只有进程退出得到确认后，才能清理 Adapter、令牌和数据库并完成退出。清理失败必须中止正常退出，显示仍存活的 PID 并写入结构化日志，不能静默遗留进程。持久 Agent Conversation Binding 不随 Run 停止而删除。
