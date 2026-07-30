# Git Diff Review Mode 第二切片验证

日期：2026-07-31
分支：`feat/git-diff-review-mode`
基线：`8a48ead0ffeb7dc4fc25efc223180f33ccecd9b5`
状态：第二切片与用户确认的 rail A 可读性 pass 均通过源码及聚焦 Electron 验收；
已纳入本分支交接提交，未运行 packaged matrices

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

## 自动化门禁

在 `D:\Work\WayTerminal` 执行：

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
- focused source Electron：20/20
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

最终结果：20/20。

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
`C:\Users\Admin\AppData\Local\Temp\wayterminal-git-workbench-3nd8aZ\report.json`

1690 × 931 rail A 目视证据：

- `docs/design/2026-07-31-git-workbench-rail-a-reference.png`
- `docs/implementation/git-workbench-rail-a-pass1.png`
- `docs/implementation/git-workbench-rail-a-comparison-full-pass1.png`
- `docs/implementation/git-workbench-rail-a-comparison-focus-pass1.png`

截图确认终端仍占主区域，basename／parent path 在深层目录下可读，filter、groups、
bottom commit 区与效果图保持同一层级；inline／side-by-side 仍使用全高内容区，长内容
只扩大 overlay-owned scroll surface，没有扩大 document 或改变 terminal grid。

### 验收中发现并修复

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

## Packaged matrix 决定

未执行 `win-unpacked` 或 installed Preview matrices。本切片只修改 Renderer 状态机、
presentation、UI 与源码 Electron 验收脚本，没有触及 package 配置、native module、
SQLite migration 或 Application Data Profile。未来生成新 Preview 时仍由完整 packaged
matrices 覆盖该实现。
