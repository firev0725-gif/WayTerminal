# 隔离 Preview、开发与验收数据 Profile

WayTerminal 在 WP5 前提前建立一个可日用但未签名的 Windows x64 Preview Distribution 门禁。打包版固定使用 `appId=com.wayterminal.desktop`、产品名 `WayTerminal` 和预发布语义版本；Electron Builder 生成 `win-unpacked` 与 NSIS 辅助安装器。这个门禁只证明当前产品切片可被独立安装和运行，不等于完成 WP11：代码签名、正式升级通道、干净 Windows 11 门禁和未来 Grok observer plugin 资源仍由 WP11 负责。

应用必须在 Electron `ready` 前选择唯一的 Application Data Profile。打包版默认使用 `%APPDATA%\WayTerminal`，源码开发使用 `%APPDATA%\WayTerminal Dev`，自动化与显式隔离启动继续以 `--user-data-dir` 指定的绝对路径为最高优先级。`userData`、`sessionData`、日志目录和 SQLite 路径都从这一选择确定，不得回退到另一个 Profile。每个 Profile 只允许一个主实例；第二实例不得打开数据库或创建窗口，而是通知并聚焦现有实例。旧的 `%APPDATA%\@wayterminal\desktop` 开发数据库不会被静默复制或导入。

`better-sqlite3 13.0.1` 与 `node-pty 1.1.0` 随包提供官方 `win32-x64` N-API 预构建文件。Preview 打包在构建前逐项验证这些发布物，并将两个依赖显式放在 ASAR 外；任一文件缺失时打包失败。Electron Builder 的源码重编关闭是基于这一可验证的供应物契约，不允许复制本地 `build/Release`、开发环境二进制或其他隐藏 fallback。安装器卸载保留 Application Data Profile。

该隔离让已安装 Preview 的二进制与数据不会被后续源码构建或开发期 schema 实验修改，但也意味着 Preview 与开发版不会自动共享 Workspace catalog。需要迁移时必须设计显式、可备份、可失败的导入或版本升级流程。
