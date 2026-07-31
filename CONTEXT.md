# WayTerminal

WayTerminal 管理本地终端型 Coding Agent 的工作槽位及其执行生命周期，使用户能够在多个项目和任务之间持续定位工作上下文。

## Experimental UI and lifecycle branch (2026-07-30)

`feat/ephemeral-session-shell` 继承 `prototype/fullscreen-glass-shell` 的珍珠白半透明全面屏原型，并实现用户确认的终端优先布局与生命周期：Workspace 控件进入左侧栏，顶部右侧只保留主题／Session／Files 并贴近原生窗口按钮，Session 右键菜单承载 Split、Repaint 和 Close，终端标题行、AGENTS 路线图、底部 Dock 与 Prompt Composer 均不再出现。FILES 懒加载 Active Workspace 的真实目录，并只允许 Main 在精确 Root 内调用默认应用打开文件。Workspace 跨应用重启保留；Session、Run、Layout、Prompt Draft 与 Prompt History 在完整启动时原子清除，Renderer 随后创建并启动唯一 `Shell 1`。light／dark 应用主题和 Session 独立面板配色都保留；共享毛玻璃填充必须从当前主题的 `--raised`／`--border-pane` 派生，不能把浅色专用白色透明值泄漏进暗色 Session、Workspace、Files 或 Dialog。该实验不改写 `main` 与 Preview 的既有验证证据；决策见 ADR-0012／ADR-0013，交接见 `docs/implementation/ephemeral-session-shell-handoff.md`。

## Git workbench first slice (2026-07-30)

`feat/git-workbench` 在上述 shell 上实现用户批准的受限 Git 提交工具：右栏以
FILES／CHANGES 分段切换，一个 Workspace 可发现并显式选择 Root 自身或直接子目录中的
多个 Workspace Repository；Change Entry 按 Staging Group 展示，可多选整文件
stage／unstage、打开全高行内统一 Diff，并以 Main 重新验证过的精确 Commit Set 提交。
Git 只经 Main 的参数数组 runner 执行，不走 PTY，不持久化或轮询状态，也不记录 Diff、
文件或提交信息内容。未跟踪文件的 Diff 是 Main 经新鲜 status 再确认后，以
`git diff --no-index` 对空文件生成的整文件新增；仅该命令把退出码 1 视为
“发现差异”。没有文本行的新增空文件或 mode／rename-only 变化使用独立
`metadata-only` Diff，不能冒充“该方向无 Diff”。现存路径必须通过 canonical
symlink／junction containment，删除路径则保留 literal lexical pathspec。该切片不含
AI、push／PR、hunk staging、冲突编辑、历史或 rebase，
不改变“不把 WayTerminal 做成通用 IDE”的边界。决策见 ADR-0015，设计见
`docs/design/2026-07-30-git-workbench-design.md`。

## Git Diff Review Mode (2026-07-31)

用户决定继续延期 WP7–WP10 的 Agent 专属 Adapter：四个 CLI 已可作为普通终端命令
使用，当前更高价值是缩短「Agent 改代码 → 用户查看 Diff」循环。后继分支
`feat/git-diff-review-mode` 已完成 Git 第二切片：一次 status 读取形成 transient
Diff Review Queue，按精确 `(Staging Group, path)` 连续导航 Change Entry，并在现有
typed Diff 上提供 inline／side-by-side、显式 Refresh 和 whole-file
Stage & Next／Unstage & Next。mutation 不确定时 Review 进入 stale，只能 Refresh
或关闭，不会自动重放。它复用现有六个 `git:*` channel，不新增 Main 能力、持久化、
polling、watcher、后台预取或终端全局快捷键。门禁为 538/538 tests、lint、
typecheck、production build 与 14/14 聚焦源码 Electron；设计和证据见
`docs/design/2026-07-31-git-diff-review-mode-design.md` 与
`docs/implementation/git-diff-review-mode-validation.md`。

同日用户基于当前全屏终端确认 rail A 可读性方案：Workspace rail 默认 `420px`，
可在 `300px`–`520px` 内调整；Change Entry 第一行只显示文件名，第二行以 quiet
小字显示 parent path；UNSTAGED 默认展开，UNTRACKED／STAGED 保留 count 并折叠；
本地 filter 只过滤现有投影，hover／focus 才显示 Diff affordance。顶栏以唯一图标
开关整个 FILES／CHANGES rail，栏内不再重复关闭动作。该 pass 不改变 Git authority、
Review Queue 或 wire boundary；合并后的门禁为 543/543 tests 与 20/20 源码
Electron。用户实机随后发现全高 Diff header 的 Stage／Close 进入 Electron 原生
caption 区；Renderer 现复用 `142px × 54px` caption geometry，只为居中 header 与该区
实际相交的部分留白，不缩窄 Diff body。加入真实几何回归后合并门禁更新为 543/543
tests 与 21/21 源码 Electron。用户再从三案中选择 two-tier header：`54px` document
row 放置 Close／file identity，`56px` review toolbar 在 native caption 高度以下将
navigation／layout／Refresh 居中，并让 Stage／Unstage & Next 成为独立的唯一绿色
action；Diff body 与 Git 行为不变。固定行高、工具居中、action containment 与 caption
回归将最终门禁更新为 543/543 tests 与 22/22 源码 Electron，同尺寸 full／focused
design QA 无 P0／P1／P2。设计见
`docs/design/2026-07-31-git-workbench-rail-a-design.md` 与
`docs/design/2026-07-31-git-diff-review-mode-design.md`。

## Language

**Workspace**:
由稳定 UUID 标识、用户命名并持久保留的本地项目范围；它绑定一个精确 Workspace Root。当前 Main 进程可在 Workspace 下拥有 Session 和 Pane 布局，但这些子项不跨完整应用重启保留。
_Avoid_: Project、Repository、Primary Workspace

**Workspace Root**:
Workspace 绑定的精确本地目录；它是该 Workspace 中新建 Session 的默认 Session Launch Directory。
_Avoid_: 当前目录、应用启动目录、隐式 `process.cwd()`

**Active Workspace**:
当前在 Renderer 中可见并接收新建 Session、分屏和交互目标的 Workspace；其他 Workspace 可以同时拥有仍在运行的 Run。
_Avoid_: Primary Workspace、唯一运行中的 Workspace、Current Working Directory

**Workspace File View**:
右侧 FILES 中对精确 Active Workspace Root 的按层懒加载视图。Renderer 只持有 Workspace UUID、规范化相对路径和条目元数据；Main 每次从 Persistence 解析 Root，并拒绝绝对路径、`..`、Root 外 canonical target 与符号链接／junction 逃逸。切换 Workspace 会清空旧树及迟到响应。
_Avoid_: Project Snapshot、应用仓库树、递归索引、Renderer 文件系统权限、隐式 Active Workspace 回退

**Default Application File Open**:
用户双击 Workspace File View 中的文件或聚焦后按 Enter，Main 在重新验证 canonical target 位于精确 Workspace Root 且为文件后调用 Electron `shell.openPath()`。任何 OS 返回文本或异常都是可见的类型化失败；目录、Root 外路径和无关联应用不得静默回退。
_Avoid_: 内置编辑器、单击即打开、任意绝对路径打开、Renderer `shell` 能力、错误时改用其他应用

**Workspace Repository**:
Workspace Root 自身或其直接子目录中被发现的 Git 工作树；一个 Workspace 可以同时拥有多个（用户已确认的实际布局是前端、后端与 App 在同一个 Root 下各自独立管理），因此 Root 本身通常不是仓库。它由 Root 相对路径标识；发现要求候选目录存在 `.git`（目录或文件形态皆可——worktree 与 submodule 的 `.git` 是文件），且以该目录为 cwd 执行 `git rev-parse --show-toplevel` 的 realpath 恰好等于该目录的 canonical 路径。第二步不可省略：`rev-parse` 会向上查找，单独使用会在 Root 位于某个外部仓库内部时返回 Root 之外的父仓库，那种情形必须报告为「仓库根在 Workspace 之外」而不是「没有找到仓库」。它不持久化，切换 Active Workspace 时与选中项一并清空。
_Avoid_: Repository（见 **Workspace** 的 _Avoid_）、Workspace Root、Project、当前仓库、把 Root 当作唯一仓库、只用 `rev-parse` 判定

**Change Entry**:
某个 Workspace Repository 在一次读取中报告的单个变更文件，携带仓库相对路径、Staging Group 与 rename 的双路径。它只来自 `git status --porcelain=v2 -z` 的机器可读输出，不来自任何终端文本或 PTY 通道；它是工作树的瞬时投影，不持久化，也不表示 Run State 或 Agent Activity 发生了变化。
_Avoid_: Change（该词在本项目泛指 Run 状态变化）、Diff、Workspace File View 条目、持久化变更列表、从 `git status` 人类可读输出解析

**Staging Group**:
Change Entry 在 Git index 中的归属：untracked、unstaged 或 staged。它是 index 的事实而非 WayTerminal 的推断。同一个文件被部分暂存时会同时拥有 unstaged 与 staged 记录，此时按 Git 的报告分别列出，不折叠成单一状态——第一切片不做 hunk 级暂存，因此不得用一个合成状态掩盖这种情况。
_Avoid_: Changelist、单一文件状态枚举、把部分暂存折叠成一个状态、按修改时间推断

**Commit Set**:
用户在 CHANGES 中确认要提交的那一组 staged Change Entry。Renderer 提交时必须一并上报它向用户展示过的集合；Main 在写入提交前重新读取实际 staged 集合并要求两者一致，不一致就拒绝且不提交——同一个 Workspace 里正在运行的 Agent 或外部进程可能在用户确认的间隙改动 index，此时按新集合提交就等于提交了用户没看过的内容。它永不由 `-a` 隐式扩大，不支持 `--amend`，也不触发 push。
_Avoid_: staged 集合的镜像、隐式全部暂存、amend、静默按最新 index 提交、由 AI 直接决定并执行的提交范围

**Diff Review Queue**:
用户开始连续 Diff 审阅时，由当前 Workspace Repository 的一次 status 投影形成的 Renderer-only 有序 Change Entry 快照。它按 untracked、unstaged、staged 分组和确定性路径顺序排列，只保存元数据、逐项 lazy 读取 Diff；显式 Refresh 才重建，stage／unstage 只修剪已处理身份。它不持久化、不缓存文件内容、不是 Commit Set，也不能直接驱动提交。
_Avoid_: Review Session、Changelist、Commit Set、仓库级聚合 Diff、后台预取队列、持久化审阅状态

**Diff Review Cursor**:
Diff Review Queue 中当前审阅项的精确 `(Staging Group, repository-relative path)` 身份。只用 path 或 staged boolean 都不充分，因为同一 partially staged 文件会同时拥有 unstaged 与 staged 两个不同方向的 Change Entry。Workspace／Repository 改变必须清空它；显式 Refresh 后只能按精确身份或原 ordinal 显式重定位。
_Avoid_: 文件选择、path-only identity、staged flag、Session、跨 Workspace 游标

**Session**:
Workspace 中由用户命名、仅在当前 Electron Main 生命周期内保持身份的工作槽位；SQLite 为 Renderer reload、Workspace 切换和 Main 权威关系提供支持，但完整应用重启会永久删除该身份及其 Run、Layout 和 Prompt 数据。
_Avoid_: 跨重启会话、TerminalSession、PTY Session、终端进程

**Session Launch Directory**:
Session 创建 Run 时交给 PTY 的固定启动目录；Shell 内执行 `cd` 只改变当前 Run 的进程目录，不会改写这个值。它随该 ephemeral Session 一起删除。
_Avoid_: Workspace Root、Shell 当前目录、实时 CWD

**Run**:
Session 的一次执行生命周期，从发起终端进程创建开始，到该进程退出或被停止为止；V1 中一个 Session 同时最多有一个活跃 Run。
_Avoid_: Session、PTY Session

**Run State**:
Run 自身的执行生命周期状态，与其中运行的 Coding Agent 是否完成当前工作无关。
_Avoid_: Agent Status、Session Status

**Application Shutdown**:
一次由 Main 统一拥有、可失败并可重试的应用退出生命周期；它先关闭 Run-start gate，等待已经进入 `starting` 的 Run 完成或失败，再对账所有 Workspace 的活跃 Run，统一把停止原因改记为 `app-shutdown`，在一个共享期限内并行优雅中断，再强制并验证完整 Windows 进程树，最后才撤销 IPC、关闭 SQLite，并通过显式进程终止边界结束已完成清理的 Main 进程。Persistence 初始化失败发生在 SessionRuntime 成立前，因此在报告并清理部分数据库资源后直接跨越 fatal-startup 终止边界，不能进入普通退出协调器。
_Avoid_: Electron 直接退出、清理前调用 `app.quit()` / `app.exit()`、逐 Run 累加超时、只杀顶层 Shell、在 `will-quit` 中吞掉清理错误

**Interrupted Run**:
`main` 历史基线中，应用启动时发现没有可靠终态、且无法重新附着的旧 Run。ADR-0012 在当前实验分支上取代这条恢复路径：完整启动事务直接删除全部旧 Run 与所属 Session，不再向产品暴露 `interrupted` 记录；这仍不得被解释成正常退出、失败或 Agent Turn 完成。
_Avoid_: 当前分支启动恢复对象、exited、failed、turn_finished、假造退出码

**Full Application Launch Cleanup**:
Electron Main 新进程在建立 SessionRuntime 之前执行的单一 SQLite 事务：保留 Workspace catalog 与 Active Workspace，按外键安全顺序计数并删除 Prompt History、Prompt Draft、Layout、Run 和 Session。任一步失败就整体回滚并阻止启动；成功后以结构化日志记录各类删除数量，Renderer 挂载 Active Workspace 的唯一 `Shell 1` 后才自动创建 Run。
_Avoid_: Renderer reload、逐表尽力删除、隐藏回退、恢复旧 Session、清理前自动启动 PTY

**Renderer Reattachment**:
Renderer 刷新但 Electron Main 与 PTY 仍存活时，把新 Renderer 重新绑定到所有 Workspace 中原有的 Main-owned Run；绑定前必须核对持久化活跃 Run、Run ownership 与 PtyManager 三者一致。它不会创建新 Run，也不是应用重启后的进程恢复。
_Avoid_: auto-resume、restart、从数据库 PID 猜测进程仍存活、静默修正不一致

**Unread Output**:
Main 进程内按 Session 保存的布尔交互状态；只有输出发生时该 Session 不是同一已连接 Renderer 中已提交、已渲染且窗口可见聚焦的 Active Pane，才从 false 变为 true。它不持久化终端内容，也不表示 Agent Activity 或 Attention。
_Avoid_: 未读行数、PTY 文本状态推断、应用重启后恢复 unread、Renderer 自行清除

**Session Terminal Appearance**:
按 Session 保存至 SQLite 的终端面板配色意图（`follow-app`／`dark`／`light`，migration 5 的 `sessions.terminal_appearance`，默认 `follow-app`）。它只在该 ephemeral Session 的 Main 生命周期内保留，只影响 xterm 调色板，不改写应用自己发出的 ANSI 序列，也不需要停止 Run 即可生效。它存在是因为部分 Agent CLI 硬编码自身配色并忽略终端通过 OSC 10/11 报告的颜色（已验证：Codex v0.145.0），此时只能由 Session 反过来钉住面板配色。当前实验分支交付 light 与 dark 两个应用主题和两种显式 Pane 配色。
_Avoid_: 全局主题、Workspace 主题、改写应用 ANSI、`NO_COLOR` 兜底、按 Agent 类型自动猜测

**Shipped Theme**:
当前构建实际交付给用户的应用主题集合（`AVAILABLE_THEMES`）。`feat/ephemeral-session-shell` 交付 `light` 与 `dark`，fresh profile 默认 light；选择写入 localStorage，Main 的原生 title-bar overlay 同步切换。`main` 曾因 Agent TUI 硬编码深色配色而撤下 light；实验分支的 xterm 4.5:1 minimum contrast floor 修复了不可读灰字，独立 Pane Dark pin 继续处理硬编码深色块与浅色 shell 的接缝。共享 glass alpha recipe 解析当前主题的语义 surface；暗色 active Session、`New session` 与 Files search 只比 rail 高 4–16 RGB levels，既保留层级又不形成白色贴片。主题选择仍不得改写应用自己的 ANSI 或按 Agent 类型自动猜测。
_Avoid_: 删除任一主题实现、用 CSS 覆盖应用自己的 RGB、按 Agent 猜测主题、把 Pane palette 与 App theme 合并

**Host Scrollback**:
xterm 自身持有、可回滚重放的历史行。只有应用真正把行推出视口时才会增长；在固定视口内原地重绘的全屏 TUI（已验证：Codex v0.145.0 在 ConPTY 下 `baseY` 恒为 0）不产生任何 Host Scrollback，其历史由应用自身拥有并用应用自己的按键浏览。WayTerminal 不得声称可以滚动它并不持有的历史。
_Avoid_: 终端历史 = 会话历史、从 PTY 文本重建 transcript、把滚轮翻译成应用按键、假装 `Shift+wheel` 总能回滚

**Delivered Pane Geometry**:
Renderer 为每个 Pane 记录的"Main 已经知道的当前 Run 终端尺寸"。fit 会立即改变 xterm 网格,因此这个记录只允许在 resize 真正交付给 Main 之后前进；没有活跃 Run 时必须清空,交付失败时必须撤销。它不是 xterm 当前尺寸,也不是 PTY 尺寸的镜像,而是"已通知"这一事实本身。记录被污染后,后续每次 fit 都会按一个 Main 从未见过的尺寸去重,PTY 停在旧几何上,而差分重绘的 TUI(已验证:Codex v0.145.0 正常输出时零 erase-display,只用绝对 CUP 加逐行擦除,仅在 resize 时发一次 `ESC[2J` 全清)会一直照错误行数作画,直到某次无关的尺寸变化偶然打破去重。
_Avoid_: 当作 xterm 尺寸缓存、fit 之后无条件写入、没有 Run 时保留记录、resize 失败后继续保留、靠用户改窗口大小自愈

**Pane Repaint**:
Session 右键菜单 `Repaint` 触发的刻意重绘：对该精确 Session Pane 的 Run 把 PTY 尺寸下调一行再弹回（bounce），xterm 网格、布局和 `Delivered Pane Geometry` 全程不动。它利用的是已验证的事实——Codex v0.145.0 持有完整 transcript 且在每次真实 resize 时从源头 reflow，从而修复 openai/codex#27644 与 #30745 两个上游缺陷造成的丢行拼接。bounce 任何一段失败后必须恢复几何交付（`forgetDeliveredDimensions` + 重新 deliver），因为 PTY 可能停在 `lastDimensions` 声称未交付过的尺寸上。它是用户显式请求的重绘，不是状态推断，也不是内容解析。
_Avoid_: 改动 xterm 网格或布局、触碰 `lastDimensions`、解析 PTY 输出决定何时重绘、改写字节流、自动定时 bounce、对不足三行的 Pane 下调

**Prompt Draft**:
历史 WP5 Prompt Composer 中由 Session 独占的可编辑用户输入；Main 的 migration 4 存储和精确交付契约仍保留，但当前 shell 不挂载 Composer。完整应用启动会随 ephemeral Session 永久删除 Draft；若未来重新启用 UI，仍只允许精确可读的 Active Pane 和已验证 running Run 发送。
_Avoid_: Renderer-only 草稿、Workspace 共享草稿、切换 Session 时复制文本、保存失败后继续切换

**Prompt Submission**:
Renderer 为一次发送生成的稳定 UUID，以及精确 `sessionId`、预期 `runId` 和原始 Prompt 内容。Main 验证目标后只执行一次 PTY write；换行仅为终端交付规范化。交付不确定时禁止自动重试，PTY 已写入但历史事务失败时必须明确报告 `delivery=delivered`。
_Avoid_: 广播、自动路由、重写 Prompt、隐式重试、按当前 Run 猜目标

**Prompt History**:
成功交付后由 Main 在同一事务中追加的 Session/Run 相关记录；存储契约仍保留，但当前 shell 没有生产入口，完整应用启动会随 ephemeral Session 永久删除历史。它不是终端 transcript，且内容不得进入结构化日志。
_Avoid_: PTY 输出历史、无 Run 关联的文本列表、记录失败或不确定交付、日志中的完整 Prompt

**Structured Agent Notification Intent**:
由未来 First-class Agent Adapter 的可信结构化事件产生、携带来源事件 ID、Workspace、Session 和通知种类的 Main-only 通知意图。WP5 只建立验证、去重、OS 通知适配和精确点击路由基础，没有生产 producer。
_Avoid_: Renderer 通知 IPC、PTY 输出/静默/退出触发通知、根据 exit code 推断 Agent 完成

**Application Data Profile**:
一个 Electron 运行通道独占的持久数据命名空间，包含 `userData`、`sessionData`、日志位置和 `wayterminal.sqlite`。打包 Preview、源码开发和显式验收目录互相隔离；同一 Profile 同时只允许一个 WayTerminal 主实例。
_Avoid_: 共用 Electron 默认目录、开发版直接打开 Preview 数据库、按失败情况回退到其他 Profile

**Preview Distribution**:
从固定预发布版本生成、可独立安装和自用的 Windows x64 WayTerminal 构建。它通过真实安装版的 SQLite、PTY 和生命周期验收，但尚未承诺代码签名、自动更新或最终 WP11 发布兼容性。
_Avoid_: V1 正式版、开发服务器、仅复制 `out` 目录

**Agent Activity**:
由健康、可信的结构化事件源确认的当前 Turn 生命周期，取值为 `unknown`、`working` 或 `turn_finished`；`working` 只表示 Turn 尚未结束，可能同时正在等待用户操作，`turn_finished` 也不表示业务任务成功。
_Avoid_: Agent State、Run State、completed、idle

**Agent Attention**:
由结构化事件确认的用户介入需求，取值为 `unknown`、`none`、`approval_required` 或 `input_required`；Adapter 不具备相应事件能力时必须为 `unknown`，不能把“不支持观测”写成 `none`。
_Avoid_: waiting、根据终端提示文案猜测的审批状态

**Agent Integration Health**:
Agent Adapter 及其结构化事件源的健康度，取值为 `healthy`、`degraded` 或 `unavailable`；它描述集成链路，不描述 Agent Turn 或 PTY 进程是否成功。每个类型化 degradation reason 只允许对应一个非健康等级：建立失败、桥接断开和契约不兼容为 `unavailable`，认证失败和事件流违规为 `degraded`；共享 bridge schema 拒绝矛盾的 `(health, reason)`，Main 的 pipeline degradation 复用同一映射。`run_ended` 只描述事实缺失，不改变 Integration Health。
_Avoid_: Agent Error、Run State

**Agent Status Snapshot**:
面向 UI 的聚合读模型，由 Agent Activity、Agent Attention、Agent Integration Health、Adapter capabilities、来源版本和最后观测时间组成；它不是单一状态枚举。
_Avoid_: Agent State、Session Status、PTY Status、根据终端输出猜测的状态

**Agent Status Change**:
Main 内部从 `AgentStatusModel` 发给 IPC 路由层的冻结 envelope，形状为 `{ workspaceId, snapshot }`。`workspaceId` 是路由 authority，只用于把更新发给最后一次成功 hydrate 同一 Workspace 的 Renderer；它不进入共享 `AgentStatusSnapshot` wire contract，也不要求每次 push 查询 SQLite。同一 sender 的下一次成功 hydration 原子替换旧 scope，foreign Workspace 更新必须被 Main 丢弃。
_Avoid_: 把 Workspace 路由责任交给 Pinia、向所有 Renderer 广播、把 `workspaceId` 塞进 UI Snapshot、按 push 查询 Session ownership、失败 hydration 改写订阅 scope

**First-class Agent Adapter**:
V1 明确支持的结构化 Agent 集成，必须具备版本检测、capabilities、Integration Health、结构化事件契约测试和事件源失效时的显式降级；它不表示每个 Agent 都能观测相同状态轴。V1 范围固定为 Codex、OpenCode、Pi 和 Grok Build。
_Avoid_: 功能完全对齐、通过终端文本猜测状态、把普通 CLI 启动等同于一等集成

**AgentKind**:
Adapter 可寻址的一等 Agent 种类，取值为 `codex`、`opencode`、`pi`、`grok`，是 Session 持久化 `AgentType` 的一等子集；`generic` 与 `none` 可启动但永不可观测，因此没有对应 Adapter。字面量沿用既有持久化值（Grok Build 为 `grok`），Adapter 注册、probe、事件信封与启动 hint 共用同一词表。
_Avoid_: `grok-build` 新字面量、把 `AgentType` 直接当注册键、为 `generic`/`none` 注册 Adapter

**PTY Capability Environment**:
WayTerminal 为每个 Run 声明的终端能力集（`TERM=xterm-256color`、`COLORTERM=truecolor`、`TERM_PROGRAM=WayTerminal`），它只回答"这是什么终端"，不替任何子进程挑选渲染模式。继承自父进程的值和显式的 per-Run 覆盖都原样透传。曾经存在的 `GROK_SCREEN_MODE=minimal` 进程级默认值已于 2026-07-28 撤除：它会静默盖掉用户自己为 Grok 配置的模式，而它当初的主要动机——Grok 硬编码的深色帧与浅色 shell 冲突——随 light shell 撤下（见 **Shipped Theme**）已经消失。Agent 的渲染模式属于用户或 First-class Adapter 的决定。
_Avoid_: 替 Agent 预选渲染模式、自动改写用户命令、ANSI 颜色替换、用兼容默认值代替 Grok Adapter

**Agent Observation Bridge**:
由 First-class Agent Adapter 为单个 Run 建立的本地结构化事件旁路；它必须能把事件绑定到明确的 Run 和 Agent Session，并与 PTY 输出通道完全分离。Grok Build V1 通过每次启动注入的内置插件连接该旁路。
_Avoid_: PTY 文本解析、全局监控、修改用户或项目 Agent 配置

**Agent Observation Teardown**:
Agent Observation Bridge 的两阶段终止。Run teardown 开始时先同步封住对应 Adapter Event Pipeline 的事件入口并释放流状态，但此时不声称成功；`dispose()` 成功后才记录唯一的 `agent.bridge.closed`，同步抛错、异步拒绝或超过 Main 强制的 2 秒上限则记录唯一的 `agent.bridge.failed`。`observe()` 在保留事件 sink 后失败也遵守同一终态规则。终态由 pipeline 统一落盘，因此始终携带 Adapter、Run、WayTerminal Session、Agent Session 和最后事件关联信息，且同一 Bridge 不会同时出现 clean 与 failed 结论。`runFinished` 返回可等待且幂等的 Promise；SessionRuntime 即使从同步 PTY exit callback 发起也会追踪它，并在 stop、rollback 与 Application Shutdown 成功完成前 drain 全部 teardown。
_Avoid_: dispose 完成前记录 clean close、`closed + failed` 双终态、等待 dispose 才停止接收事件、fire-and-forget teardown、让无界 Adapter Promise 阻塞退出、由多个模块分别猜测终态

**Adapter Event Pipeline**:
Main 持有、每个被观测 Run 一条的事件通道，是 Adapter 事件进入状态的**唯一**路径。它按序执行认证、校验、版本闸门、关联、去重、排序六个阶段，任一阶段拒绝都以类型化 reason 记入 `agent.event.rejected`（阶段、reason、Run、Agent Session、最后接受的 eventId），并且从不跨 bridge 抛异常。拒绝只记录"丢失了什么"，不会卡死流：流位置会前进过本流出现过的任何序号且永不回退，恢复交给下一个按序事件。重复事件只丢弃计数，不降级。
_Avoid_: 把 PTY 输出或退出码送进流水线、在 Adapter 内做校验、让拒绝抛异常、用静默丢弃代替类型化拒绝

**Agent Conversation Binding**:
WayTerminal Session 与目标 Agent 原生对话 ID 之间的持久关联；它用于在新的 Run 中精确恢复同一段对话，不表示旧 PTY 进程仍然存活。Grok Build V1 首次运行使用 WayTerminal 生成的 UUID，后续只按该 UUID 恢复。
_Avoid_: Run ID、根据 CWD 选择最近对话、把 Resume 描述成进程恢复
