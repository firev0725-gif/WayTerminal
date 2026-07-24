# Agent Status 采用正交状态轴

WayTerminal 不使用 `running / waiting / completed / error` 这样的单一 Agent 状态枚举，而把 Agent Status Snapshot 拆为 Agent Activity、Agent Attention 和 Agent Integration Health 三个正交维度，并由 Adapter capabilities 声明每个维度是否可观测。这样可以同时表达“Grok Turn 仍在进行但审批需求不可观测”“Pi 集成健康但默认没有统一权限事件”以及“OpenCode 同时确认 Turn 活跃且正在等待审批”，避免为了统一 UI 而丢掉已知事实或伪造未知事实；代价是 Store、IPC 和 UI 必须组合多个维度。
