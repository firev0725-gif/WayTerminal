# Agent 状态轴只接受结构化事件

WayTerminal 只根据目标 CLI 官方提供的 Hooks、事件协议或 SDK 更新 Agent Activity 与 Agent Attention，并将 PTY 的 Run State 独立维护；终端文本、ANSI 内容、静默时间和 Shell 退出码不得用于猜测这些状态轴。结构化来源缺失、未受信任、失效或版本不兼容时，受影响的状态轴必须变为 `unknown`，Agent Integration Health 必须暴露原因，而通用终端继续运行；V1 优先采用稳定 Hooks，实验性的 Codex app-server 只作为后续增强。
