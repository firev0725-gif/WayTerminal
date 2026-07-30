# 分离持久 Session 与临时 Run

状态：Accepted on `main`; ADR-0012 在 `feat/ephemeral-session-shell` 上仅取代
Session 跨完整应用重启持久的部分。单次 Main 生命周期内的 Session／Run 分离、
单活跃 Run 与 cleanup-before-delete 边界继续有效。

WayTerminal 将 Session 定义为跨应用重启保持身份的用户工作槽位，将 Run 定义为该 Session 的一次 PTY 执行；停止或退出 Run 不会删除 Session，再次启动会创建新 Run，且 V1 中每个 Session 最多只有一个活跃 Run。该边界避免把已经死亡的 PID、可恢复的用户上下文和布局引用混在同一生命周期中，并使退出记录与重新启动行为可以被准确追踪。
