# 为每个 Grok Run 注入内置观测插件

WayTerminal 不安装全局 Grok Hook，也不修改用户或项目的 Grok 配置。应用随包发布一个只读 Grok 观测插件，并只在 WayTerminal 发起 Grok Run 时追加 `--plugin-dir <plugin-path>`。Adapter 为每个 Run 创建独立的本地事件旁路和随机令牌，插件 Hook 将官方结构化事件绑定 WayTerminal Run ID 后转发。

这保留了用户既有的插件、Hooks、权限和信任设置，也避免把非 WayTerminal 启动的 Grok 会话纳入监控。代价是启动前必须验证 Grok 版本、`--plugin-dir` 和 Hook 契约，打包必须包含插件资源，并且每个 Run 都需要安全创建和清理旁路。插件或旁路失效时，Adapter 必须显式降级并让受影响状态回到 `unknown`，但不能阻止基础 PTY Run。
