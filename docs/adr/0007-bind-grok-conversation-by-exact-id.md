# 用精确 ID 绑定和恢复 Grok 对话

WayTerminal 为一个 Session 的首次 Grok Run 生成并持久化 UUID，再执行 `grok --session-id <uuid>`；该 WayTerminal Session 的后续 Run 只使用 `grok --resume <uuid>` 恢复同一对话。“新建 Grok 对话”必须由用户显式触发，并为新绑定生成新的 UUID。

WayTerminal 禁止使用裸 `grok --resume` 或 `grok -c`，因为它们会按当前目录选择最近会话，可能连接到 WayTerminal 之外创建的对话。精确恢复失败时必须显示可诊断错误，不能静默启动新对话。这个方案需要持久化 Agent Conversation Binding，并验证 Hook 上报的 Grok `sessionId` 与绑定一致；作为交换，它提供确定、可追踪且不会串会话的恢复语义。
