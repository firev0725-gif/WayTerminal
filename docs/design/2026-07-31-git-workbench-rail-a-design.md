# Git Workbench Rail A 方案

日期：2026-07-31
状态：用户已基于当前全屏终端截图确认；已实现
分支：`feat/git-diff-review-mode`

## 目标

在不把 WayTerminal 扩成通用 IDE 的前提下，让窄右栏中的 Git Change Entry
真正可读，尤其是 Java package、monorepo 和其他深层目录。终端仍是主区域，Git
侧栏只在用户需要检查改动时占用更多横向空间。

视觉真值：

- 用户当前界面：`C:\Users\Admin\AppData\Local\Temp\codex-clipboard-S5PWVv.png`
- 用户确认的 A 方案：
  `docs/design/2026-07-31-git-workbench-rail-a-reference.png`

## 已确认布局

- Workspace rail 默认宽度为 `420px`，Renderer 当前生命周期内允许在
  `300px`–`520px` 之间拖拽调整；分隔器也支持方向键、Home 和 End。
- 现有 `1120px` 响应式边界继续隐藏右栏，不引入覆盖式抽屉，也不改变终端最小窗口
  策略。
- 顶栏原文字 `Files` 按钮改为 Phosphor 图标式 Workspace rail 开关，因为该栏同时
  承载 FILES 与 CHANGES；栏内不再保留重复的关闭按钮。
- xterm 宿主仍由现有 `ResizeObserver` 观察。改变 rail track 与改变终端可用尺寸是同一
  个布局变化，不能绕过现有 fit／PTY geometry delivery 路径。

## Change Entry 信息层级

- 第一行只显示 basename，`12px`、较强字重；完整 repository-relative path 保留在
  title／可访问名称中。
- 第二行显示 parent directory，`10px`、quiet 色。Repository Root 文件明确显示
  `Workspace Root`，不重复文件名。
- Change Kind 以右侧单字符 `A/M/D/R/C/T/U/!` 表达；完整 typed kind 保留在 title。
- Diff affordance 平时让位给名称和路径，仅在 row hover／focus 时出现。整行仍是打开
  exact `(Staging Group, path)` Diff 的按钮。
- checkbox、文件图标和 Diff 图标继续使用原生控件与 `@phosphor-icons/vue`，不引入
  自制 SVG、CSS 图标或文本符号替代。

## 筛选与分组

- Repository toolbar 下方提供本地 changed-file filter；匹配 current path 和 rename
  original path，不触发 Git、polling、watcher 或后台刷新。
- 默认展开 UNSTAGED，折叠 UNTRACKED 与 STAGED · COMMIT SET，但折叠组始终显示
  count。
- 开始筛选时临时展开匹配组；清空筛选后恢复用户筛选前的折叠状态。
- 分组折叠、filter 和 rail width 都是 Renderer presentation state，不改变
  Diff Review Queue、Commit Set、selection、Git status authority 或持久化 schema。

## 不在本次范围

- 不增加 hunk staging、conflict editor、history、rebase、push／PR 或 AI
- 不改变六个 `git:*` IPC channel、Main containment、Git runner 或 Commit Set 校验
- 不持久化 rail width、filter 或 group collapse
- 不修改 FILES 的安全边界或打开文件语义

## 验收

- 纯 presentation 测试覆盖深层 Java path、Root path、rename filter 与所有 typed
  Change Kind marker。
- 真实 Electron matrix 覆盖暗色状态、默认 `420px`、键盘／pointer resize、图标式
  顶栏开关、无重复关闭按钮、默认折叠、filter、长 path 两行呈现、hover／focus Diff
  affordance、无横向 overflow，以及原有 Review／mutation／FILES 往返。
- 实现截图：
  `docs/implementation/git-workbench-rail-a-pass1.png`
- 同视口完整与聚焦对比：
  `docs/implementation/git-workbench-rail-a-comparison-full-pass1.png`、
  `docs/implementation/git-workbench-rail-a-comparison-focus-pass1.png`
