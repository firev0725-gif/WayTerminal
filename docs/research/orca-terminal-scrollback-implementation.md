# Orca 终端滚动与恢复实现调研

日期：2026-07-27

调研对象：`stablyai/orca` commit [`7dab1e86e227e5e441f374fddc64ee2c685b1fc2`](https://github.com/stablyai/orca/tree/7dab1e86e227e5e441f374fddc64ee2c685b1fc2)。

## 结论

Orca 并不是通过某个 xterm.js 配置项解决 Codex/Grok 一类 TUI 的滚动问题。它仍使用 xterm.js，但在应用层补了四层能力：

1. 普通终端输出继续使用 xterm 的 normal buffer scrollback；Orca另外记录 `followOutput` / `pinnedViewport`，使用户滚动位置在持续输出、Pane 重挂载、窗口 reflow 和快照重放后仍然稳定。
2. TUI 开启 mouse tracking 时，Orca 接管物理滚轮，把像素/滚轮距离换算为终端行数，并重放为 line-mode wheel event，由 xterm 立即生成 SGR mouse report 发送给 TUI。此时滚动的是 TUI 自己的语义历史，不是 xterm 的 normal-buffer 历史。
3. Main/daemon 内长期维护一份 `@xterm/headless` 权威终端模型，保存 normal/alternate buffer、模式、光标、未完成 escape tail 和 output sequence；Renderer 只是可重建的视图。
4. PTY 输出不直接无条件 `terminal.write(data)`，而是经过前后台队列、分块、解析确认、同步输出帧合并、积压上限和 stall 检测，避免快速 TUI 重绘、隐藏 Pane 恢复与用户输入互相争用。

这四层解决的是不同问题。尤其需要注意：headless xterm 和快照只能忠实恢复“终端当前拥有的状态”，不能凭空恢复被 TUI 用 cursor-home/erase 覆盖、且从未进入 scrollback 的旧对话。Orca 自己也明确写明 alternate screen 没有 scrollback，不能对它做普通 scroll restore。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-split-scroll.ts#L153-L171)

## 1. 两种滚动所有权

### 1.1 普通 normal-buffer 输出：xterm 拥有滚动

Orca 固定了 renderer/headless xterm 的版本，并用契约测试明确依赖 xterm 的 `BufferService.isUserScrolling` 行为：

- 用户向上滚动后，新输出不能移动当前 viewport。
- viewport 在底部时应跟随输出。
- 用户滚回底部后重新进入 follow 模式。
- 应用层只在快照重放、重挂载、fit/reflow 等结构变化时恢复滚动，不在每次 PTY write 后强行纠正。

这些约束直接写在 [`xterm-user-scrolling-contract.test.ts`](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/xterm-user-scrolling-contract.test.ts#L1-L12)，对应测试覆盖“滚起后持续输出不移动 viewport”和“到底部后继续跟随”行为。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/xterm-user-scrolling-contract.test.ts#L36-L89)

Orca 在此之上维护显式的两态模型 `followOutput | pinnedViewport`，并记录 buffer 类型、`viewportY`、`baseY` 与 revision；结构重建前后可按绝对行或距底部偏移恢复。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/terminal-scroll-intent.ts#L10-L53) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/terminal-scroll-intent.ts#L249-L330)

DOM 层只把真实 wheel、滚动条拖动和真实用户输入计入 intent；它还专门区分 mouse report 与键盘输入，避免 TUI mouse report 被 xterm 当成普通用户输入后把阅读位置错误拉回底部。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/terminal-scroll-intent-dom-tracking.ts#L43-L100) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/terminal-scroll-intent-dom-tracking.ts#L117-L125)

这不是理论代码。Orca 有一个 Codex-like fixture：先生成 scrollback，再持续输出行并用 DEC 2026 synchronized output 重画 `Working…` 状态；测试要求用户 pin 后切换 Worktree 再回来仍位于原位置附近，而不是掉到顶部。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/tests/e2e/terminal-pinned-viewport-streaming-switch.spec.ts#L22-L45) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/tests/e2e/terminal-pinned-viewport-streaming-switch.spec.ts#L143-L205)

### 1.2 Mouse-reporting TUI：TUI 拥有滚动

Orca 在每个 terminal open 时安装 `attachTerminalMouseWheelMultiplier`，同时安装 scroll-intent tracking。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-lifecycle.ts#L25-L59)

自定义 wheel handler 只在两个条件同时满足时接管：

- `terminal.modes.mouseTrackingMode !== 'none'`
- xterm DOM 已带 `enable-mouse-events`

它用 `attachCustomWheelEventHandler` 拦截原事件，计算应该产生多少行滚动，然后在 microtask 中重放 line-mode wheel events；源码明确说明这样做是因为 xterm 会衰减小像素 delta，而全屏 TUI 需要收到完整滚动距离。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-mouse-wheel.ts#L106-L120) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-mouse-wheel.ts#L122-L219)

距离算法分别处理：

- 传统有刻度滚轮与 Chromium 暴露的小像素 delta；
- trackpad 像素流，按 cell height 换算终端行并保留小数余量；
- 快速 burst 加速、惯性尾部、方向切换和单事件上限；
- 1–10 倍 TUI scroll multiplier。

[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-tui-wheel-reports.ts#L1-L19) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-tui-wheel-reports.ts#L115-L143) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-tui-wheel-reports.ts#L193-L255)

端到端测试证明：

- 一个被 xterm 原生逻辑积累/衰减的小滚轮 tick，Orca 会立即产生一个 SGR report；
- 更大的物理滚动会让全屏 TUI 移动更远；
- 高密度 trackpad 输入不会在手指停止后继续逐条回放数秒。

[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/tests/e2e/terminal-tui-wheel-reports.spec.ts#L61-L99) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/tests/e2e/terminal-tui-wheel-reports.spec.ts#L287-L390) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/tests/e2e/terminal-tui-wheel-drain.spec.ts#L18-L31) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/tests/e2e/terminal-tui-wheel-drain.spec.ts#L155-L180)

这个路径对当前问题最关键，但它不是无条件兜底：如果某个 Codex/Grok 版本没有开启 mouse tracking，Orca 的 handler 会返回给 xterm 原生路径，不能让 TUI 获得语义滚动。因此 WayTerminal 必须先观测运行时 buffer/mouse mode，不能假定所有 Agent 都走同一路。

## 2. Headless xterm 是权威状态，不是第二个可见终端

Orca daemon 为每个 PTY 维护 `@xterm/headless`，加载 `SerializeAddon` 和与 renderer 对齐的 Unicode provider。每个 PTY chunk 在进入可见 renderer 之外，也被这份无界面 terminal 解析。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/headless-emulator.ts#L1-L16) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/headless-emulator.ts#L50-L100)

它的 snapshot 不只是屏幕文本，包含：

- 当前 `snapshotAnsi` 与独立的 normal-buffer `scrollbackAnsi`；
- terminal modes 与 rehydrate sequences；
- cols/rows、cwd、title、scrollback line count；
- output sequence；
- parser 内尚未完成、普通 serialize 会丢失的 escape tail。

[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/terminal-snapshot.ts#L4-L20) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/headless-emulator.ts#L235-L269)

当 active buffer 是 alternate screen 时，Orca 把 normal scrollback 与 alternate 当前帧分开保存，恢复时由 mode rehydrate 负责重新进入 alternate screen。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/terminal-snapshot-ansi-buffers.ts#L3-L20)

Renderer 重新 attach 时，Main 返回 `scrollback + rehydrate + snapshot`；按需获取权威快照时还要求存在绝对 `outputSequence`，用于把快照与另一条 socket 上排队中的 live bytes 对齐。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/daemon-pty-adapter.ts#L644-L685) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/daemon-pty-adapter.ts#L957-L988)

Orca 还把 full snapshot 与增量 output records 做周期 checkpoint；增量日志出现洞时重新用 full snapshot 锚定，checkpoint 有并发上限和冷却时间。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/daemon-pty-adapter.ts#L1565-L1611) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/daemon-pty-adapter.ts#L1625-L1700)

这层主要解决隐藏 Pane、Renderer reload、daemon crash 和应用重启后的终端保真；它不会把 TUI 曾经覆盖掉的屏幕帧自动变成可滚动对话。

## 3. 输出调度避免“缓冲区正确、画面却错”

Orca 的输出 scheduler 把 foreground/background terminal 分开调度，以 16 KiB 为主要 chunk，使用 MessageChannel 避免 Chromium 对嵌套 `setTimeout(0)` 的钳制，并限制每轮写入量与时间预算。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-output-scheduler.ts#L74-L105) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-output-scheduler.ts#L131-L153)

对 Codex 常见的 DEC 2026 synchronized-output redraw，它会把瞬态 cursor show 延迟到 frame end，并处理 PTY 在 end marker 与最终 cursor restore 中间拆包的情况。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-output-scheduler.ts#L410-L449) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-output-scheduler.ts#L1075-L1114)

队列有明确积压上限；一旦丢弃数据会写可见警告并记录 dropped chars/cap breadcrumb，而不是静默丢失。每个 write callback 还承担 parse progress、ACK credit 与 stall watch 的收敛信号。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-output-scheduler.ts#L698-L767) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/lib/pane-manager/pane-terminal-output-scheduler.ts#L865-L879)

这层解决的是快速重绘、输入延迟、隐藏输出积压和视觉撕裂，不会增加终端语义历史。

## 4. xterm 版本和 patches 不是核心答案

Orca 当前固定 `@xterm/xterm` 与 `@xterm/headless` 为 `6.1.0-beta.287`，同时使用 serialize、fit、search、Unicode 11、web links、ligatures 和 WebGL addons。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/package.json#L110-L122) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/package.json#L164-L177)

它确实 patch 了 xterm core、serialize 与 WebGL addon。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/package.json#L280-L285) 但逐个 patch 看，可读 source hunks 分别集中在 IME/composition 与 SortedList 清理、serialize 的 bold/dim round-trip、WebGL glyph atlas 页预算/失效；没有修改 xterm 的 normal-buffer wheel ownership 或替代上面的 TUI wheel handler：

- [xterm core patch](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/config/patches/%40xterm__xterm%406.1.0-beta.287.patch)
- [serialize patch](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/config/patches/%40xterm__addon-serialize%400.15.0-beta.287.patch)
- [WebGL patch](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/config/patches/%40xterm__addon-webgl%400.20.0-beta.286.patch)

因此，“升级到 Orca 的 xterm 版本”可能带来 bugfix，但不会自动获得 Orca 的滚动体验。

### 4.1 终端身份与 capability replies 也保持一致

Orca 的 daemon/local PTY 都显式设置 `TERM=xterm-256color`、`COLORTERM=truecolor`、`TERM_PROGRAM=Orca` 和版本号，使 TUI 能按一致的能力集选择渲染协议，而不是继承启动 Orca 的外层终端环境。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/pty-subprocess.ts#L554-L578) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/providers/local-pty-provider.ts#L640-L660)

它还为 DA1、OSC color、pixel-size 等查询安装明确 responder；ConPTY 使用专门的 DA1 response，并限制 query reply 只在携带该查询的 live chunk 内回到 PTY，避免 snapshot/replay 中的旧查询污染新 shell 输入。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/renderer/src/components/terminal-pane/terminal-capability-replies.ts#L10-L18) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/main/daemon/headless-emulator.ts#L103-L130)

这些设置本身不会制造 scrollback，但会降低 Agent 因能力探测不一致而选择错误键盘、颜色或重绘路径的概率。

## 5. Codex/Grok 启动参数的纠正

Orca 的默认 Agent catalog 对 Codex 使用裸 `launchCmd: 'codex'`，对 Grok 使用裸 `launchCmd: 'grok'`。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/shared/tui-agent-config.ts#L78-L85) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/shared/tui-agent-config.ts#L280-L287)

默认附加参数来自 permission/yolo 配置：Codex 是 `--dangerously-bypass-approvals-and-sandbox`，Grok 是 `--permission-mode bypassPermissions`，没有默认注入 `--no-alt-screen`。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/shared/tui-agent-launch-defaults.ts#L1-L13) [来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/shared/tui-agent-permissions.ts#L6-L30)

`--no-alt-screen` 在 Orca 源码中是 Codex command classifier 认识的一个合法全局 flag，也出现在若干 subprocess/SSH 测试中；这说明 Orca 能正确转发它，不代表默认启动会注入它。[来源](https://github.com/stablyai/orca/blob/7dab1e86e227e5e441f374fddc64ee2c685b1fc2/src/cli/codex-command-classification.ts#L60-L69)

## 6. 与 WayTerminal 当前实现的差距

WayTerminal 当前：

- 使用 xterm `6.0.0`、FitAddon `0.11.0` 和 node-pty `1.1.0`，没有 SerializeAddon、Headless 或 WebGL addon。[本地来源](../../apps/desktop/package.json#L19-L27)
- 创建 terminal 时设置 `scrollback: 10_000`，但只加载 FitAddon。[本地来源](../../apps/desktop/src-renderer/composables/session-pane-registry.ts#L102-L113)
- PTY output 校验 Run/Session 关联后直接调用 `pane.terminal.write(data)`，没有 output sequence、parse ACK、调度队列、stall watch 或权威 snapshot。[本地来源](../../apps/desktop/src-renderer/composables/session-pane-registry.ts#L370-L396)
- 没有 `attachCustomWheelEventHandler` 的 TUI 路径，也没有 `followOutput/pinnedViewport` 的显式状态模型。

所以当前现象不是“xterm 与 Codex/Grok 天生不兼容”，而是 WayTerminal 目前只实现了最基础的 xterm normal-buffer scrollback。若 Agent 在 normal buffer 内反复 home/erase/repaint，旧帧根本不会进入 scrollback；若 Agent 开启 mouse tracking，则滚轮又应交给 TUI 自己处理。单纯把 `scrollback` 从 10,000 调大，两个问题都不会消失。

## 7. 建议的落地顺序与成本

### A. 先解决当前可复现问题：小到中等工作包

1. 增加不记录内容的结构化诊断：`buffer.active.type`、`mouseTrackingMode`、`viewportY/baseY`、wheel `deltaMode/deltaY`、xterm `onData` 是否产生 mouse report、write parse completion 与 resize/reparent generation。
2. 按 Orca 的边界实现 TUI-aware wheel handler：仅在 mouse tracking 真正开启时接管，按物理距离产生即时 line-mode reports；mouse mode 为 `none` 时保持原生 xterm 路径，不做隐藏兜底。
3. 添加两类真实契约测试：小像素滚轮必须即时产生 report；normal-buffer 用户 pin 后持续输出不得移动 viewport。
4. 明确暴露“Agent 未开启 mouse tracking 且没有产生真实 scrollback”的诊断结论。此时应使用 Agent 自带的历史导航/scrollback-native 模式，或后续接入结构化 transcript；不能伪装成终端已经保存了旧帧。

这部分不需要先复制 Orca daemon，成本不算高，但必须先通过日志确认 Codex/Grok 实际运行时走的是哪条路径。

### B. 解决 Split、切 Workspace、resize 后位置跳动：中等工作包

实现独立的 scroll-intent 模块，保存 follow/pin 与 revision，在 fit/reflow、DOM reparent、Pane 切换、Renderer reattach 前后按逻辑位置恢复，并固定 xterm 版本契约测试。

### C. 达到 Orca 的隐藏/重载/重启保真：大型架构工作包

把 terminal state 权威从 Renderer 提升到 Main/独立 daemon：每个 PTY 配一份 headless xterm、单调 output sequence、snapshot/live-byte 对账、normal/alternate buffer 分离、parser tail、增量日志和原子 checkpoint。此项会影响 PTY、IPC、Run 生命周期、持久化与 cleanup，必须单独开分支并写 ADR，不应混入 WP5 的小修。

## 最终判断

Orca 的好用不是一个 flag 或一处 CSS，而是明确区分了三种所有权：

- 普通 scrollback 由 xterm buffer 拥有；
- 全屏 mouse-reporting TUI 的历史由 TUI 自己拥有；
- 跨 Renderer/进程生命周期的终端状态由 daemon/headless xterm 拥有。

WayTerminal 当前最值得先移植的是“可观测性 + TUI wheel forwarding + scroll intent 契约”，而不是一开始照搬完整 daemon。只有确认问题来自 reload/隐藏 Pane 状态丢失时，才进入 headless snapshot 架构。

## 8. 2026-07-27 implementation outcome

首轮实现验证了 normal-buffer 在持续输出与 resize 下已经保持阅读位置，因此没有再造一套 viewport 所有权。实现重点落在物理滚轮距离回放与 Windows PTY 能力环境，证据见
[`terminal-tui-scroll-validation.md`](../implementation/terminal-tui-scroll-validation.md)。

实际实现比上面的初始 Phase A 建议多覆盖了一条经过测试的边界：当 xterm 处于 alternate buffer 且 mouse tracking 为 `none` 时，xterm 的滚轮转方向键路径同样会衰减小像素 delta，因此 WayTerminal 也在该路径重放 line-mode wheel event。normal buffer + `mouseTrackingMode=none` 仍完全交还 xterm，不做隐藏接管。

## 9. Grok Windows fullscreen follow-up

真实 `grok.exe` PTY 抓取解释了为什么首轮 wheel handler 没有命中截图中的 Grok：

- Grok fullscreen 在 Windows ConPTY 下保持 normal buffer；
- 没有输出 `?1049h`，也没有输出 `?1000h` / `?1002h` /
  `?1003h` mouse tracking；
- 它用 `?2026h/l` 同步重绘、`2J + H` 清屏归位，并主动输出
  `48;2;20;20;20m` 黑色背景。

因此 xterm 看到的状态与普通 normal-buffer 程序相同，只能滚动宿主
scrollback；顶部黑线是当前 Grok 重绘帧与旧 buffer 的真实边界。把这个
组合硬猜成 TUI 并发送 PageUp/鼠标字节会破坏普通 Shell，CSS 覆盖真实
RGB 又会破坏应用配色，都不是根因修复。

本机 Grok 提供的 scrollback-native renderer 同时解决两个所有权问题。
`grok --minimal` 和进程级 `GROK_SCREEN_MODE=minimal` 都不再输出显式
背景，并让最终内容进入终端原生历史。WayTerminal 采用后者作为通用
Shell Run 的子进程默认值，不修改 `~/.grok` 或项目配置，也不把普通
`grok` 命令冒充为 First-class Adapter。后续 Grok Adapter 仍必须按既定
方案注入观察插件并绑定精确 Session UUID。
