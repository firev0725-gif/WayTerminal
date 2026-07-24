# V1 采用 Windows-first x64 支持策略

WayTerminal V1 正式支持 Windows 11 x64，并在当前 Windows 10 22H2 x64 开发环境中维持尽力兼容；macOS、Linux、Windows ARM64 和 Windows x86 不进入 V1 的实现、CI 与发布范围。虽然 Electron 本身跨平台，但 PTY、Shell 发现、进程树清理和安装包都需要平台专项验证，因此先集中完成 Windows 主链路，同时只要求 Renderer 与共享类型避免不必要的平台耦合。
