# 退出应用前确认并停止活跃 Run

WayTerminal V1 不提供托盘或后台守护进程。没有活跃 Run 时窗口可直接关闭；存在活跃 Run 时必须拦截关闭并显示数量，用户只能取消，或确认“停止全部并退出”。

确认后，应用停止接受新 Run，先等待所有已经进入 `starting` 的 Run 完成创建或显式失败，再执行 persistence / ownership / PtyManager 三方对账。随后把每个仍活跃 Run（包括此前已经 `stopping` 的 Run）统一改记为 `stopReason=app-shutdown`，并行请求优雅中断，在统一的有限期限内保留 Agent Observation Bridge；随后终止仍存活 PTY 的完整 Windows 进程树。只有进程退出得到确认后，才能清理 Adapter、令牌、IPC 和数据库，再通过一个只允许在协调器完成态调用的 Main 进程终止边界结束进程。Bridge teardown 开始时必须同步停止对应 pipeline 接收事件，但不能在异步 `dispose()` 成功前记录 clean close；成功只记录 `agent.bridge.closed`，同步抛错或异步拒绝只记录 `agent.bridge.failed`，同一 Bridge 恰有一个终态。`app.quit()`、`app.exit()` 或 `will-quit` 不能提前拥有 fallible cleanup；显式终止也不能绕过协调器。Persistence 初始化失败发生在普通运行期资源成立之前：错误框和部分资源清理完成后使用独立 fatal-startup 终止边界，不能路由到尚不可用的 SessionRuntime。清理失败必须中止正常退出，保持 Run-start gate 关闭，显示仍存活的 PID 并写入结构化日志，且允许用户重试。持久 Agent Conversation Binding 不随 Run 停止而删除。
