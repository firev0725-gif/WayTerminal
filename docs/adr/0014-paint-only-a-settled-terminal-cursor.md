# 只绘制沉淀后的终端光标

状态：Accepted on `feat/ephemeral-session-shell`（2026-07-30）

## Context

用户报告在 WayTerminal 里运行 Codex 时，Agent 状态行末尾（`… Context 7% used`
之后）总有一个东西在闪。放大用户截图确认：那是一个 `rgb(69,184,127)` 的空心
方框，等于暗色 pane palette 的 `cursor: '#45b87f'`，形状是 xterm 默认的
`cursorInactiveStyle: 'outline'`，即"窗格未聚焦时画的光标"。

用 node-pty 抓取 Codex v0.146.0 的真实 ConPTY 字节流（120x30，10 秒）并原样回放
进本仓库使用的 xterm 内核后测得：

- ConPTY 把每次重绘包在 `ESC[?25l … ESC[?25h` 里，捕获段内 115 对完全配对；
- 132 次"显示光标"边界中有 15 次落在状态行末尾（`x=53`／`x=57`），其余落在
  Composer 输入位；
- 每次停放持续 9–20 ms，动画期间每 60–100 ms 复现一次；按 60 fps 采样，整段
  捕获有 3.7%–4.7% 的帧在状态行末尾画出光标，动画最密的两秒达到 12%–19%；
- 这不是 WayTerminal 的配置问题：整段回放中 xterm 的 `cursorStyle` 始终是
  `bar`，Codex 发出的 `ESC[0 q` 没有把它改成 block；
- 换用 node-pty 自带的新版 ConPTY（`useConptyDll: true`）反而更差：等价捕获里
  停放次数从 15 升到 30。

成因在 ConPTY 侧：它按自己的节奏把 console buffer 重新渲染成 VT，可能在应用画
到一帧中间时取样，于是那一遍渲染以"在它最后写过的那个格子显示光标"收尾，而不是
应用真正的光标位置。流里没有任何可靠特征能把这种停放和真实光标区分开——两者都
是"CUP 然后 `ESC[?25h`"。

无条件延迟显示可以消灭停放，但会伤到正常输入：以 70 ms/字符打字的 PowerShell
捕获上，平铺 50 ms 延迟把"无光标帧"从 14.4% 抬到 43.3%。

## Decision

Renderer 侧定两条规则，都不解析 PTY 内容。

1. 未聚焦的窗格不拥有光标：xterm 选项固定 `cursorInactiveStyle: 'none'`。
   ConPTY 的停放因此无法在用户没有输入的窗格里显形为空心方框。

2. 只绘制沉淀后的光标可见性（`terminal/terminal-cursor-settling.ts`）：
   - `ESC[?25h` 不立即生效，改为等数据流静默 `settleMs`（默认 50 ms）后由本
     模块重新写入一次；
   - 期间若收到 `ESC[?25l`，挂起的显示直接作废；
   - 距离该窗格上一次用户输入 `inputGraceMs`（默认 400 ms）以内的显示一律立即
     生效，用户驱动的光标绝不允许延迟；
   - 只有"恰好只带 DECTCEM"的序列可以被延迟；任何同时携带其他 DEC private mode
     的序列原样交回 xterm，本模块不接管 DEC 私有模式语义；
   - deferred／settled／cancelled 走每秒采样一次的结构化 Renderer 日志，含
     `settleMs`、`pendingMs` 和采样计数，不含任何 PTY 内容；
   - 控制器随窗格 `dispose()` 释放，挂起的定时器绝不能写进已销毁的终端。

沉淀阈值来自实测：停放活 9–20 ms，而真实帧尾的光标位置停留远长于此；50 ms 是
捕获段上把停放清零的最小值（32 ms 仍残留 0.3% 的帧）。

## Consequences

- Agent 单方面重绘窗格时，状态行末尾不再出现闪烁光标；用户输入时的光标行为与
  修复前完全一致（同一捕获上仍是 14.4% 无光标帧）。
- Agent 持续重绘期间本就不画光标（ConPTY 在帧内也是隐藏的），窗格安静下来后光标
  出现在应用真正的位置。这是本决定接受的代价，不是缺陷。
- 用户正在 Agent 的 Composer 里打字时处于输入宽限期内，停放仍可能短暂显形。这
  是刻意的取舍：宁可短暂多画一次，也不让用户自己的光标滞后。
- 这不修 ConPTY 的上游行为，也不试图从 PTY 文本、静默或退出码推断任何状态；它
  只推迟一个可见性决定。
- 证据：`docs/implementation/ephemeral-session-shell-handoff.md` 的 "ConPTY
  cursor park follow-up"；回归测试 `apps/desktop/tests/terminal-cursor-settling.test.ts`
  以实测帧形状驱动真实 xterm 内核；真实 Electron 矩阵新增 "unfocused pane
  paints no cursor" 检查（聚焦时画 bar，失焦后同一格既无外观 class 也无
  box-shadow／outline）。
