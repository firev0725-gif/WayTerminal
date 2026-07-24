# V1 一等 Agent Adapter 范围及实现顺序

WayTerminal V1 的一等 Agent Adapter 固定为 Codex、OpenCode、Pi 和 Grok Build。OpenCode 覆盖 Activity、Approval Attention 和 Input Attention；Codex 覆盖 Activity 和 Approval Attention；Pi 与 Grok Build 只承诺官方结构化旁路能够可靠确认的 Activity，无法确认的 Attention 保持 `unknown`。Claude Code 仍可作为普通命令运行，但不进入 V1 的结构化状态、Resume 和专项兼容测试范围。

“一等 Adapter”表示必须提供版本检测、capabilities、Integration Health、结构化事件契约测试和显式降级，不表示四个 Agent 拥有相同能力。这个决定以诚实暴露差异为代价，换取固定的 V1 范围，并避免用终端文本或未公开协议填补官方能力缺口。

通过单终端 PTY 开工门禁后，Adapter 实现顺序固定为 Grok Build → Codex → OpenCode → Pi，以实际使用频次而非协议完整度决定优先级。Grok Build 作为第一个 Adapter，也必须正确表现 `activity=working`、`attention=unknown`、`integrationHealth=healthy` 这种能力受限但集成健康的组合。
