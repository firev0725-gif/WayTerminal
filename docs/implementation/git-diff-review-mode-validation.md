# Git Diff Review Mode 第二切片验证

日期：2026-07-31
分支：`feat/git-diff-review-mode`
基线：`8a48ead0ffeb7dc4fc25efc223180f33ccecd9b5`
状态：第二切片与用户确认的 rail A 可读性 pass 均通过源码及聚焦 Electron 验收；
用户后续选择的 two-tier Diff Review header 也已通过同一源码门禁；未运行 packaged
matrices

## 验证范围

本记录覆盖用户批准的 Git 工作台第二切片：

- 从当前 status 投影建立 transient Diff Review Queue，按
  untracked／unstaged／staged 和确定性 repository-relative path 排序
- 以精确 `(Staging Group, path)` 识别游标；partially staged 文件保留两个方向
- 从第一项或任意 Change Entry 开始连续 Previous／Next 审阅
- 同一份 typed Diff 在 inline 与 side-by-side 呈现之间切换
- 覆盖层内显式 Refresh，并按精确身份或原 ordinal 重定位
- 当前项执行 whole-file Stage & Next／Unstage & Next
- mutation 不确定性进入 `stale`，只允许 Refresh／Close，禁止自动重放
- modal focus trap、`Escape`、`Alt+Left`／`Alt+Right` 和触发元素焦点恢复
- Diff header controls 避开 Electron 原生 `142px × 54px` caption rectangle，同时
  保持 Diff body 全宽
- Diff header 使用 `54px` document row + `56px` review toolbar：Close／file
  identity 在上，navigation／layout／Refresh 居中在下，Stage／Unstage & Next 独立靠右

第二切片没有新增 Main／Preload／shared wire 能力、IPC channel、SQLite migration、
native dependency、Application Data Profile 行为或 packaging 配置。第一切片的
Workspace Repository ownership、canonical containment、Git runner 与 Commit Set
不变量保持不变。

设计：`docs/design/2026-07-31-git-diff-review-mode-design.md`
架构：ADR-0015

同日追加并验证的 rail A pass 覆盖：

- Workspace rail 默认 `420px`，pointer／keyboard resize 限制在
  `300px`–`520px`
- filename-first `12px` 主行与 quiet `10px` parent-path 次行
- 本地 changed-file filter、默认 UNSTAGED 展开及另外两组 count-visible collapse
- compact typed marker、hover／focus Diff affordance
- icon-only title-bar Workspace rail toggle，移除 rail 内重复 collapse
- 不改变 Git status、Review Queue、Commit Set、IPC 或 persistence

Rail 设计：`docs/design/2026-07-31-git-workbench-rail-a-design.md`

## 实现边界

- `GitWorkbenchController` 仍是唯一拥有 Repository selection、Change Entries、
  Review Queue、generation、mutation single-flight 与 reconciliation 的 Renderer
  module；Vue 只表达用户意图。
- Review Queue 只保存 Change Entry 元数据。每次 navigation 只读取当前项的一个
  typed Diff，不预取 previous／next，不缓存文件内容。
- `git-diff-presentation.ts` 是纯 presentation module：按 maximal non-context block
  将 removed／added 行依 ordinal 对齐，并为不等长 replacement 产生明确空 cell。
- Refresh 只有在新 status 与目标 Diff 都成功后才原子替换队列和当前画面；失败保留
  旧成功画面并显示 typed error。
- Stage／Unstage 成功后只修剪原队列中的已处理身份，并移动到原队列里仍存在的第一个
  successor；新产生的 staged 身份不会在同一轮中被静默插入。
- mutation response 失败、correlation 不匹配或 mutation 成功后的 status／Diff
  刷新失败都会进入 `stale`，不会提供 mutation retry。
- `App.vue` 的终端聚焦统一经过 Review-visible guard。Shell 异步启动完成、窗口恢复
  可读或布局 refit 都不能在 Review 打开时让 xterm 抢回焦点。
- `--window-caption-inset`／`--window-caption-height` 是 Renderer chrome 共用的原生
  caption geometry；document row 只补偿其居中边界与 caption 的实际交集，review
  toolbar 从 caption 高度以下开始，不移动或缩窄正文。
- Diff dialog 显式去除非交互 section 的 Chromium 默认 outline；所有 actionable
  buttons 继续使用共享 `:focus-visible` ring，不以视觉稳定性换取键盘可达性。

## 自动化门禁

在仓库根目录执行：

```text
pnpm test
pnpm lint
pnpm typecheck
pnpm build
pnpm validate:git-workbench:electron
git diff --check
```

结果：

- Vitest：61/61 files，543/543 tests
- ESLint：pass
- TypeScript + Vue typecheck：pass
- production Electron/Vite build：pass
- focused source Electron：22/22
- whitespace check：pass

新增 controller 与 presentation 测试覆盖：

- 固定 group/path 顺序和 partially staged 同路径双身份
- Previous／Next 边界、不循环、loading single-flight 与 Workspace late response
- layout 跨 close／Workspace switch 保持、controller recreation 回到 inline
- Refresh exact identity、ordinal fallback 与失败时原子保留旧状态
- Stage／Unstage 精确 current item、rename 双 path、旧 successor、complete
- mutation response failure 和 post-success status failure 的 stale／no-replay
- context、replacement、removed-only、added-only、不等长 block、空 hunk，以及输入
  不被 presentation module 修改
- 深层 Java-style path 的 basename／parent 分层、Repository Root label、rename
  original-path filter 与全部 typed Change Kind marker

## 聚焦源码 Electron 验收

可复现入口：

```text
pnpm validate:git-workbench:electron
```

脚本 `apps/desktop/scripts/validate-git-workbench-electron.mjs`：

1. 在隔离临时目录创建 `frontend` 与 `backend` 两个真实 Git 仓库；
2. frontend 同时包含 untracked、unstaged、staged 与 `MM` partially staged 文件；
3. 用独立 `--user-data-dir` 启动源码 Electron；
4. 经真实 Preload／IPC／Main 操作 UI，不访问 controller 内部状态；
5. 用真实 Git index 断言 Stage／Unstage 结果；
6. 通过真实 `.git/index.lock` 制造 mutation failure，再移除 lock 并显式 Refresh，
   证明 stale 恢复不会重放 mutation。

截图入口还接受可选 viewport width／height／device scale factor，用同一真实产品状态
生成与视觉真值相同物理密度的 QA evidence；默认 `1690 × 931 @ 1x` 保持不变。

最终结果：22/22。

| Check | Result | Evidence |
| --- | --- | --- |
| right rail segmentation | pass | FILES／CHANGES 可见且可往返 |
| dark visual state | pass | 与用户确认效果图一致的 dark shell |
| multi-repository discovery | pass | picker 列出 backend、frontend |
| adaptive Workspace rail | pass | 默认 420px，pointer／keyboard 均调整至 440px，单一 title-bar toggle |
| focused change groups | pass | UNSTAGED 默认展开，UNTRACKED／STAGED count-visible collapsed |
| typed status projection | pass | frontend 显示 6 个三组 Change Entry |
| partial-staging identities | pass | `partial.txt` 同时出现在 Working Tree 与 Commit Set |
| changed-file filter | pass | `partial` 只显示两个 exact partial-staging identity |
| filename-first nested path | pass | `OrderService.java` 与深层 parent path 分行且无横向 overflow |
| deterministic Review Queue | pass | `empty.txt` 从 `1 / 6` 开始，组顺序固定 |
| Diff Review caption safety | pass | 所有 Review controls 避开 `142px × 54px` 原生 caption rectangle |
| Diff Review two-tier hierarchy | pass | `54px` document row + `56px` toolbar，review tools 几何居中，file action 独立靠右 |
| modal keyboard and focus | pass | Alt+Right 到 `fresh.txt`；Escape 关闭并恢复 Review 按钮焦点 |
| full-height inline Diff | pass | whole-file addition，全高 overlay，document 无横向 overflow |
| empty-file metadata Diff | pass | `empty.txt` 显示 `New empty file` |
| side-by-side Diff | pass | `gamma` 与 `gamma working` 同行对齐，滚动限制在 overlay |
| explicit snapshot Refresh | pass | 外部新增文件在 Refresh 前不可见；刷新后 exact identity 保持 |
| Stage & Next | pass | `stage-next.txt` 进入真实 index，只前进到旧 successor |
| Unstage & Next | pass | `partial.txt` 离开真实 index，只前进一次 |
| typed mutation failure recovery | pass | index lock 产生 `GIT_COMMAND_FAILED` stale；Refresh 恢复且不重放 Stage |
| FILES follow and round-trip | pass | FILES 选择继续权威驱动 CHANGES repository |
| Renderer console | pass | 全矩阵无 `console.error` 或未捕获 Renderer exception |

最终报告：
`C:\Users\11918\AppData\Local\Temp\wayterminal-git-workbench-EmEK6f\report.json`

1717 × 916 two-tier Diff Review 目视证据：

- `docs/design/2026-07-31-git-diff-two-tier-reference.png`
- `docs/implementation/git-diff-two-tier-pass4.png`
- `docs/implementation/git-diff-two-tier-pass4-normalized.png`
- `docs/implementation/git-diff-two-tier-comparison-full.png`
- `docs/implementation/git-diff-two-tier-comparison-header.png`

实现以 `1374 × 733 @ 1.25x` 捕获为 `1718 × 916`，只裁去最右一像素后与
`1717 × 916` visual truth 同图比较；没有缩放实现图。full comparison 左为 source、
右为 implementation；focused header comparison 上为 source、下为 implementation。
最终 `design-qa.md` 为 `final result: passed`，无剩余 P0／P1／P2。

1690 × 931 rail A 目视证据：

- `docs/design/2026-07-31-git-workbench-rail-a-reference.png`
- `docs/implementation/git-workbench-rail-a-pass1.png`
- `docs/implementation/git-workbench-rail-a-comparison-full-pass1.png`
- `docs/implementation/git-workbench-rail-a-comparison-focus-pass1.png`

截图确认终端仍占主区域，basename／parent path 在深层目录下可读，filter、groups、
bottom commit 区与效果图保持同一层级；inline／side-by-side 仍使用全高内容区，长内容
只扩大 overlay-owned scroll surface，没有扩大 document 或改变 terminal grid。

### 验收中发现并修复

用户实机截图发现全高 Diff Review 的 `Stage & Next` 与 Close 进入 Windows 原生
caption buttons 区，网页按钮虽然可见却无法可靠点击。新增
真实 Electron 几何断言，计算每个 Review button 与 caption rectangle 的交集；修复前
运行 `node apps/desktop/scripts/validate-git-workbench-electron.mjs` 稳定报告
`["Stage & Next", "Close Diff review"]`，修复后为空。实现只为居中 header 的实际
caption overlap 增加动态右 padding，未缩窄 Diff body。用户随后指出单层右侧按钮簇
仍然视觉过重，并从三案中选择 two-tier header：Close／file identity 移入上层，
review tools 居中在 caption 下方的第二层，file action 独立靠右。矩阵新增固定
`54px + 56px`、工具组中心偏移 `0px` 与 action containment 断言，完整结果为 22/22。

密度对齐的视觉捕获还暴露出 programmatic dialog focus 偶发绘制 Chromium 默认白色
section outline。最终 overlay 显式 `outline: 0`，但没有移除任何 button 的
`:focus-visible` ring；post-fix full／focused combined comparison 通过。

真实 Electron 矩阵发现 Shell 仍在异步启动时，启动完成路径会无条件调用
`terminal.focus()`，从已经打开的 Review dialog 抢走焦点。修正后所有终端聚焦都经过
同一个 Review-visible guard；矩阵明确等待 dialog 获得焦点，并验证 Alt+Right 与
Escape 后的恢复目标。

第一次键盘矩阵还在当前 metadata Diff 仍处于 `loading` 时发送导航。产品按设计正确
拒绝了第二个并行 Diff；验收随后改为先断言 current action enabled，再发送快捷键。
没有放宽 navigation single-flight 或焦点断言。

Rail pass 的第一次截图使用隔离 Profile 的 OS-light 默认，与用户确认的 dark visual
truth 状态不一致；最终 harness 显式应用 dark theme 后再截图。聚焦截图第一次让
Change Entry 保持 keyboard focus，正确出现了无障碍 focus ring，但这不是效果图中的
neutral list state；最终截图先验证 hover／focus affordance opacity，再 blur 并捕获
neutral state。两次都只修正验收状态，没有弱化产品 focus 样式。

## 用户回报修复（2026-07-31）：caption 区色差

用户实机截图发现：窗口宽度小于 1908px 时，右上角原生 caption buttons 区域在
Diff Review document row 上呈现一块更暗的补丁。根因是 Electron 以
`titleBarOverlay.color`（dark `#232323`／light `#f7f8f9`，即 `--chrome` 的镜像值）
在窗口右上角不透明地重绘 142px × 54px 原生矩形，而 document row 当时是
`--raised 24%` 半透明玻璃（合成后约浅 16 个 RGB 层级）。Web 内容永远无法盖住该
原生矩形，任何 z-index 都无效，因此修复只能让相接的 Web 表面与该颜色完全一致：
`.git-diff-document-row` 背景改为不透明的 `var(--chrome)`，原生矩形的左缘与下缘
（仍在 row 内）两侧颜色从此完全相同，视觉上等同弹窗的标题行延伸到按钮下方。
54px + 56px two-tier 几何、动态右 padding 与 toolbar 玻璃层均未改变；light theme
下 `[data-theme='light'] --chrome #f7f8f9` 与 `titleBarOverlays.light.color` 同样
逐一相等。曾评估在 backdrop 角落补一块同色衬底，但该区域在任何视口宽度下都被
原生矩形或 overlay 完全覆盖，属于不可见死代码，未保留。

验证：543/543 vitest、eslint、vue-tsc、production build，以及完整源码 Electron
矩阵 22/22（含 caption-safety 与 two-tier 断言）。按用户窗口宽度 1568 × 931 截图
取样：document row 在原生矩形左缘、下缘与内部均为 rgb(35,35,35)，与
`titleBarOverlays.dark.color` 精确相等；row 最右端的边框像素位于原生矩形内部，
由 OS 重绘，不构成色差。

## 用户回报修复②（2026-07-31）：caption 高度错位

用户随后实机截图发现普通窗口栏右上角仍然存在横向接缝：按钮区偏灰、其下方一条
偏黑，dark 与 light 两主题一致。用一次性 PrintWindow（PW_RENDERFULLCONTENT）
探针逐行量取真实窗口像素后发现根因不是颜色而是高度：当前生效的窗口栏是
48px（`styles.css` 后段 `.window-bar { min-height: 48px }` + 48px grid row），栏下方
紧贴一条 `--canvas` 暗带；而原生 caption overlay 仍按更早的 54px 栏设计以
`titleBarOverlay.height: 54` 绘制。于是 48..54 这 6px 里，按钮区是原生
`#232323`，左侧与下方是 `#1a1a1a` → 按钮区底部多出一截灰色，接缝横贯全宽；light
下为 `#f7f8f9` 对 `--canvas` 的同款错位。

修复：原生高度与 Web 栏对齐为 48px —— `titleBarOverlays[*].height` 54 → 48，
`--window-caption-height` 54px → 48px（该变量本就是 Main 几何的镜像，验收脚本
动态读取）。修复后逐行测量（dark 与 light 各一遍）：按钮条与窗口栏在同一物理行
（y = 60，即逻辑 48px）同步结束，48px 以下的 canvas 暗带在按钮区下方也连续无
补丁。Diff Review 的 54px document row 不受影响：其顶部仍处于 caption 矩形内、
颜色同为 `--chrome`；56px review toolbar 顶边（窗口 y = 66）仍在 caption 底边之下。

验证：543/543 vitest、eslint、vue-tsc、production build；git-workbench 源码 Electron
矩阵 22/22（caption-safety 现按 142 × 48 断言）；wp45 源码 Electron 矩阵
ephemeral-shell 模式全数通过（含 title-bar actions 与原生控件 142.4px 间距断言）。
探针为一次性脚本，留存于 OS 临时目录，未进仓库。

## Packaged matrix 决定

未执行 `win-unpacked` 或 installed Preview matrices。本切片只修改 Renderer 状态机、
presentation、UI 与源码 Electron 验收脚本，没有触及 package 配置、native module、
SQLite migration 或 Application Data Profile。未来生成新 Preview 时仍由完整 packaged
matrices 覆盖该实现。
