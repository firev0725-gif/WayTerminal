# Workspace Root 约束的文件浏览与默认应用打开

状态：Accepted on `feat/ephemeral-session-shell`（2026-07-30）

## Context

早期右侧 FILES 只是 Renderer 内写死的 WayTerminal 项目树。切换 Workspace 后它
仍显示应用源码，既不是 Active Workspace 的内容，也不能打开文件。用户明确要求
它跟随当前 Workspace，并以系统默认应用打开双击的文件。

直接把任意绝对路径或 Electron `shell` 能力暴露给 Renderer，会破坏 Workspace
所有权边界：被注入或失控的 Renderer 可以枚举、打开 Workspace 外的路径；符号
链接和 junction 还可能让一个字面上位于 Root 下的路径逃逸到 Root 外。

## Decision

新增独立的 `WorkspaceFilesApi`，只暴露两个类型化操作：

1. `listDirectory({ workspaceId, relativePath })`；
2. `openFile({ workspaceId, relativePath })`。

Renderer 只能提交 Workspace UUID 和规范化的相对路径。Main 必须从 Persistence
读取该 Workspace 的精确 Root，不接受 Renderer 提供 Root，也不回退到 Active
Workspace、`process.cwd()` 或其他目录。Main 在访问前执行以下校验：

- 拒绝绝对路径、空段、`.`、`..` 和 null byte；
- 对 Workspace Root 和目标执行 `realpath`；
- 同时检查词法路径与 canonical target 均位于 canonical Root 内；
- 因此通过符号链接或 junction 逃逸 Root 的目标也会失败；
- 列目录只返回一层条目，由 Renderer 按展开动作懒加载；
- 打开前必须确认 canonical target 是文件，目录不能走文件打开通道。

文件打开由 Main 调用 Electron `shell.openPath()`。空字符串表示成功；返回的错误
文本、Promise rejection、不可访问 Root、越界、类型不符和无默认应用都映射为
显式类型化失败。不得静默吞错或换用另一个打开方式。

Renderer 在 Active Workspace ID 变化时清空已加载目录、展开状态、过滤文本和旧
错误，并用 generation 丢弃上一个 Workspace 的迟到响应。文件行以双击为主要
鼠标交互，同时允许聚焦后按 Enter；单击只选择／聚焦，不启动外部应用。

Main 用结构化日志记录 channel、sender、Workspace、相对路径、条目数量、耗时和
类型化错误，但绝不读取或记录文件内容。

## Consequences

- FILES 显示 Active Workspace 的真实目录，而不是 WayTerminal 仓库快照。
- Renderer 没有任意文件系统或任意 `shell.openPath` 权限；Workspace ownership
  在 Main 中逐请求重建并验证。
- 大型目录不会启动时递归扫描；只有用户展开的目录才读取。
- Root 不可用、权限不足、断裂链接、链接逃逸、不支持的特殊文件类型和默认应用
  错误都会在 FILES 区域可见，且可显式重试。
- 双击会启动 Windows 默认应用，属于用户直接触发的外部效果；测试用注入 opener
  验证精确 canonical path，真实 Electron 矩阵不自动弹出外部应用。
- 该能力不把 WayTerminal 扩大为 IDE：它没有内置编辑器、文件内容读取、保存、
  删除、重命名、拖放或项目索引。
