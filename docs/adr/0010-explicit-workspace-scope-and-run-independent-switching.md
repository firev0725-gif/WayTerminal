# 使用显式 Workspace 作用域，并让切换独立于 Run 生命周期

WayTerminal 支持多个持久 Workspace 后，不再保留隐式 Primary Workspace：针对既有 Workspace、但没有 Session 等所属实体的命令必须显式携带 `workspaceId`；`create` 由 Main 分配新 ID，是唯一例外。带 Session ID 的命令由 Main 解析并校验其 Workspace 所有权，任何跨 Workspace 引用都明确失败。Active Workspace 只是可恢复的 Renderer 选择；切换它不会停止、重启或复制其他 Workspace 的 Main-owned Run，Renderer 重载时也必须对账所有 Workspace 的活跃 Run。

选择显式作用域而不是 Main 全局“当前 Workspace”，会让部分请求多一个标识并要求完整的跨 Workspace 重连测试，但它消除了环境状态导致的误写布局、错误 CWD 和多窗口扩展障碍。新 Session 默认继承精确 Workspace Root；Root 不可用时失败并记录，不得回退到 `process.cwd()`、其他 Workspace 或隐式默认目录。

Workspace-scoped push 也遵守同一原则：成功 hydration 把该 sender 的订阅 scope 原子替换为请求中的 `workspaceId`，Main-owned 状态模型通过内部 `{ workspaceId, snapshot }` change envelope 提供路由 authority，IPC 只向 scope 匹配的 sender 推送。共享 Renderer Snapshot 不携带 `workspaceId`，Renderer/Pinia 不负责过滤 foreign Workspace 状态，也不得为每次 push 回查 SQLite。Destroyed sender cleanup 必须先于 scope filter，以免一个已销毁但订阅安静 Workspace 的 Renderer 被无限保留。
