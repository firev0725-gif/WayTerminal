# Git Diff Review Mode 设计（第二切片）

状态：Implemented and validated on `feat/git-diff-review-mode`（2026-07-31）

验证：`docs/implementation/git-diff-review-mode-validation.md`

## Context

Git 工作台第一切片已经在 `feat/git-workbench` 完成并通过 524/524 tests、lint、
typecheck、production build 与 6/6 聚焦源码 Electron 矩阵。它建立了正确的
Workspace Repository、Change Entry、Staging Group、Commit Set、路径 containment、
Git runner 与六个 `git:*` channel，但逐文件审阅仍需要反复执行：

1. 在 CHANGES 点一个 Change Entry；
2. 关闭 Diff；
3. 在窄栏找到下一个 Change Entry；
4. 如需 stage／unstage，回到列表勾选并执行 mutation；
5. mutation 刷新后重新定位。

用户于 2026-07-31 明确当前排期：WP7–WP10 的 Agent 专属 Adapter 继续延期。Codex、
Grok Build、OpenCode 与 Pi 已经能作为普通终端命令启动；结构化状态和精确 Resume
暂不如缩短「Agent 改代码 → 用户查看 Diff」反馈循环重要。Git 工作台因此成为当前
开发主线，但仍不得扩张为通用 IDE。

本切片只优化**逐文件 Diff 审阅速度**。ADR-0015 的 Main 所有权、Git 执行与 Commit
Set 不变量保持不变；不新增 IPC channel、Preload 能力、持久化表或原生依赖，因此不
需要新的 ADR。

## 用户结果

用户打开 CHANGES 后，可以从第一项或任意 Change Entry 开始一次连续审阅：

- 覆盖层持续打开，以 Previous／Next 和明确的位置指示逐项移动；
- 行内与并排 Diff 可在同一份 typed Diff 上切换；
- 当前项可以整文件 Stage & Next 或 Unstage & Next；
- 外部 Agent 改盘后，由用户显式 Refresh 重建队列并重新读取当前 Diff；
- `Escape` 关闭，`Alt+Left`／`Alt+Right` 在覆盖层内导航，焦点不会落回 PTY。

一个 20 文件的变更集不再要求打开和关闭 20 次覆盖层。每次只读取当前文件的 Diff，
不会为了“快速”在后台预取整个仓库内容。

## 范围

做：

- `Review changes` 从当前 Workspace Repository 的全部 Change Entry 建立审阅队列
- 点击任意 Change Entry 时，以该项为审阅游标打开同一个队列
- Previous／Next、`current / total`、Staging Group 与 change kind 可见
- `Escape`、`Alt+Left`、`Alt+Right` 和完整的 modal focus 管理
- 行内／并排呈现切换；选择在当前 Renderer 生命周期内跨打开／关闭保持
- 当前 Change Entry 的整文件 Stage & Next／Unstage & Next
- 覆盖层内显式 Refresh；刷新后按精确身份重定位
- loading、typed Diff error、mutation error、review complete、binary、
  metadata-only、too-large 与 no-diff 的可见状态

不做：

- hunk／行级 stage、逐行选择或 Diff 编辑
- 仓库级聚合 Diff、后台 Diff 预取、缓存文件内容
- polling、filesystem watcher、window-focus 自动 refresh 或定时 Git 命令
- 抢占 xterm 的全局快捷键；终端聚焦时任何审阅快捷键都不得生效
- Diff 搜索、word-level highlight、ignore-whitespace 模式
- Changelist、冲突编辑、历史图、rebase、cherry-pick
- push、PR／`gh`、AI 或把 Workspace 内容发送到外部
- Review Queue／游标／Diff 内容持久化

## 决策

### D1. Diff Review Queue 是一次状态读取的临时审阅快照

**Diff Review Queue** 是当前选中 Workspace Repository 的 `entries` 在用户开始审阅
时形成的 Renderer-only 有序快照。它只保存 Change Entry 元数据，不保存 Diff 或文件
内容，不进 SQLite，也不是 Commit Set。

队列身份必须是：

```ts
interface DiffReviewEntryKey {
  group: StagingGroup;
  path: string;
}
```

不能只用 `path` 或当前的 `staged: boolean`。一个 partially staged 文件会同时拥有
unstaged 与 staged Change Entry；两者是不同方向的 Diff，也必须是两个不同审阅项。

顺序固定为：

1. `untracked`
2. `unstaged`
3. `staged`
4. 每组内按 repository-relative `path` 的确定性 code-unit 顺序

这与 CHANGES 的可见分组一致，且不依赖本机 locale。点击任意 Change Entry 以它为
游标；`Review changes` 从第一项开始。Previous／Next 不循环，到边界时禁用。

队列不会因为后台文件变化自行改变。只有用户执行显式 Refresh 才用新 status 重建；
stage／unstage 只会在成功后移除已处理的原身份并刷新面板状态，不能悄悄吸收另一个
进程刚加入的全新文件。

### D2. 现有 GitWorkbenchController 保持唯一 Renderer 模块

`GitWorkbenchController` 已经拥有 Workspace／Repository generation、mutation
single-flight、响应 correlation 与全部瞬时 Git 状态。第二切片不新增另一个持有
Change Entries 的 controller，也不让 `GitDiffOverlay.vue` 自己调用 Preload。

控制器的 interface 以用户意图扩展，并替换第一切片的单文件
`openDiff`／`closeDiff` interface：

```ts
type DiffReviewDirection = 'previous' | 'next';
type GitDiffLayout = 'inline' | 'side-by-side';

openReview(entry?: ChangeEntry): Promise<boolean>;
moveReview(direction: DiffReviewDirection): Promise<boolean>;
refreshReview(): Promise<boolean>;
applyCurrentReviewAction(): Promise<boolean>;
setDiffLayout(layout: GitDiffLayout): void;
closeReview(): void;
```

`applyCurrentReviewAction()` 不接受 `stage`／`unstage` 参数：当前 Staging Group 已经
唯一决定行为，调用方不应有机会传入矛盾操作。控制器实现隐藏：

- 当前项精确身份与 queue position；
- staged／working-tree Diff 方向；
- rename 的 current／original literal path 展开；
- mutation single-flight；
- 新鲜 status、队列修剪和 successor 选择；
- Workspace／Repository／Diff generation；
- typed error 与 late response 丢弃。

这是该模块的 leverage：面板、覆盖层和测试只表达用户意图，不复制 Git 状态机。
`App.vue` 仍只负责创建 module、传入两个 Vue 视图和切换右栏。

Review view state 至少显式携带下列判别信息；`complete` 不能伪造一个不存在的
Change Entry：

```ts
type GitDiffReviewView =
  | {
      phase: 'loading' | 'ready' | 'mutating' | 'failed' | 'stale';
      entry: ChangeEntry;
      position: number; // one-based
      total: number;
      layout: GitDiffLayout;
      value: GitFileDiff | null;
    }
  | {
      phase: 'complete';
      entry: null;
      position: 0;
      total: 0;
      layout: GitDiffLayout;
      value: null;
    };
```

`layout` 是 presentation preference，不是工作树事实。它在当前 Renderer 生命周期内
跨 Review 打开／关闭和 Workspace 切换保持，但 Renderer reload 后回到 `inline`；
不写 localStorage。Workspace 或 Repository 改变必须清空队列、游标、Diff 和错误。

实现落点：`diffLayout` 位于同一个 controller 的 `GitWorkbenchViewState`，而不复制进
`review` union。这样 `review === null` 时 preference 仍有唯一存放位置；overlay 同时
读取两者，语义与上述 union 相同，也没有形成第二状态源。

### D3. 复用现有 typed IPC，不新增 Main 能力

第二切片全部复用：

- `git:status`：显式 Refresh 与 mutation 后面板刷新
- `git:diff`：当前审阅项的 lazy Diff
- `git:stage`／`git:unstage`：当前项整文件 mutation

不修改 `git-workbench-contract.ts` 的 wire schema，不新增 `git:diff-all`，也不把
Review Queue 发给 Main。Main 继续逐请求从 Persistence 解析 Workspace Root，重新
证明 Workspace Repository，并对 exact path 执行 containment。

每次 navigation 最多启动一个 `git:diff`。加载或 mutation 期间禁用进一步导航；不
prefetch previous／next，因此不存在用户看不见的 Git 进程和未展示的文件内容缓存。
现有 timeout、output cap、typed Diff variants 和内容禁记日志规则原样生效。

### D4. 显式 Refresh 是唯一外部改动重读入口

ADR-0015 与 AGENTS.md 禁止 polling、watcher 和后台 refresh，本切片不改变该决定。
覆盖层的 Refresh 是显式用户动作：

1. 读取 selected Workspace Repository 的新 status；
2. 以新 entries 重建 Diff Review Queue；
3. 若 `(group, path)` 仍存在，保持当前项；
4. 若当前项消失，选择原 ordinal 上的新项，超出范围则选择最后一项；
5. 队列为空时进入 `complete`，明确显示没有待审阅变化；
6. 对选中项重新执行 `git:diff`。

status 或 Diff 失败时保留旧队列和当前可见 Diff，显示 typed error；Refresh 只有在
新 status 与目标 Diff 都成功后才原子替换 Review 状态，不得用半套新数据或旧数据伪装
成刷新成功。用户可以 Retry、导航到其他项或关闭。

CHANGES 现有顶栏 Refresh 仍执行 repository discovery + status 并关闭任何旧 Review；
覆盖层 Refresh 只针对当前已验证 Repository，二者含义不能混在一起。

### D5. Side-by-side 是 Renderer presentation module

现有 `GitDiffLine` 同时携带 old／new line number，wire model 无需改变。新增纯
Renderer module：

```text
src-renderer/git/git-diff-presentation.ts
```

其小 interface 接收一个 `GitDiffHunk`，返回 side-by-side presentation rows。实现按
每个 maximal non-context block 分离 removed／added lines，再按 ordinal 配对：

- context line 同时出现在左右；
- removed-only row 右侧为空；
- added-only row 左侧为空；
- replacement block 以 `max(removed.length, added.length)` 行呈现；
- 两侧保留各自 line number 和原始 text，不做 word diff 或内容重写。

这把配对复杂度集中在一个可纯测的 module，Vue 只渲染 presentation。Inline 继续直接
渲染 typed lines。

Side-by-side 在窄 viewport 下使用覆盖层内部横向滚动，不静默切回 inline；长行也只
扩大内部 scroll surface，绝不能制造 document-level horizontal overflow。

### D6. Stage & Next／Unstage & Next 保持 whole-file 与显式失败

当前项为 `untracked` 或 `unstaged` 时，动作是 `Stage & Next`；为 `staged` 时是
`Unstage & Next`。它复用第一切片的 whole-file 语义：

- rename 同时传 current path 与 original path；
- 不做 hunk stage；
- 不修改用户 Git 配置；
- 不从 Diff 文本反推 path；
- 不把 Review Queue 当成 mutation set。

mutation 前记录当前队列中位于游标之后的 identities。成功后读取新 status，从这些
successor 中选择第一个仍存在的项并加载 Diff；不存在 successor 时进入
`complete`，不循环回第一项，也不自动把外部新增文件加入本次队列。面板 selection
继续按第一切片规则清空，避免 mutation 后保留过期选择。

mutation 请求在 Renderer 看来失败或 response correlation 不匹配时，不能断言 index
未变化：命令可能已在 Main 完成而 response 未被 Renderer 接受。保留当前 Diff、queue
position 与焦点，但把 Review 标为 `stale`，显示 stage／unstage typed error，禁用
再次 mutation 和导航，只允许显式 Refresh 或关闭。不得提供“Retry mutation”导致
重复操作。

Main 已明确返回 mutation success、但后续 status 或 successor Diff 失败时，同样进入
`stale`：界面必须说清「index 操作成功，审阅状态刷新失败」，只重试 Refresh，绝不能
重新执行 stage／unstage，也不能让旧 Diff 看起来仍是 authoritative。

### D7. Modal keyboard 只在覆盖层拥有焦点时生效

覆盖层打开时：

- 保存触发元素，等待 Vue mount 后聚焦 dialog；
- `Tab`／`Shift+Tab` 保持在 dialog 内；
- `Escape` 关闭；
- `Alt+Left`／`Alt+Right` 导航；
- 关闭后若触发元素仍连接 DOM，则恢复焦点；否则聚焦 CHANGES rail。

不注册打开 CHANGES 或启动 Review 的全局快捷键。xterm 聚焦时，WayTerminal 不能截获
Agent TUI 的普通键或组合键。mutation 仍要求用户激活可见按钮；本切片不增加单键
stage／unstage。

Previous／Next、layout、Refresh、Stage／Unstage 和 Close 都有可见按钮、accessible
name 与 disabled state；键盘是加速路径，不是唯一入口。

全高覆盖层进入 Electron `titleBarOverlay` 的顶部区域时，所有可交互 controls 还必须
避开原生 caption rectangle。Renderer 复用与 Main overlay 对齐的
`--window-caption-inset`／`--window-caption-height`，并只为居中 Diff header 与该区
实际相交的水平部分增加 safe-area；Diff body、overlay 宽高与 scroll surface 不因此
缩小。原生 caption buttons 位于网页内容之上，提高 CSS z-index 不是修复。

### D8. Diff Review header 分成文件层与审阅层

用户在实机确认 caption-safe follow-up 后指出：把 navigation、layout、Refresh、
Stage & Next 和 Close 排成一个右侧按钮簇虽然可点击，但视觉优先级过高且层级混乱。
用户从三张基于实机截图生成的方向中选择了 two-tier review header；视觉真值保存为
`docs/design/2026-07-31-git-diff-two-tier-reference.png`。

最终 header 固定为两个语义层：

1. `54px` document row：Close 位于最左，随后是当前文件 identity；该层仍为长路径保留
   与 native caption rectangle 对齐的右侧 safe-area。
2. `56px` review toolbar：Previous／position／Next、layout 和 Refresh 作为一组在
   overlay 几何中心；Stage／Unstage & Next 单独靠右，是唯一绿色主操作。toolbar
   已位于 `54px` native caption 高度以下，不为系统按钮额外缩窄正文。

Close 是 document utility，不再与 mutation CTA 争夺右侧视觉权重。Refresh 保持显式、
tertiary，layout 保持一个 grouped control。这个 follow-up 只改变 Renderer
presentation；Review Queue、typed IPC、mutation、Refresh、focus trap 与快捷键语义
不变。

## 错误和并发语义

- 快速切换 Workspace／Repository：增加 generation，清空 Review，旧 status／Diff／
  mutation response 不得落入新范围。
- navigation race：loading 时拒绝第二次 move，不并发启动多个 hidden Diff。
- Refresh race：single-flight；失败保留当前成功画面并明确显示失败。
- mutation race：沿用 `mutating` single-flight；CHANGES reopen／FILES follow 不能
  抢走在途 mutation generation。
- post-mutation refresh failure：进入 `stale`，只允许 Refresh／Close，不能重放
  mutation 或继续使用旧 queue。
- correlation mismatch：继续按 `INTERNAL_ERROR` 可见失败，不挑选“看起来合理”的
  response 字段。
- current entry 在显式 Refresh 后消失：按 D4 重定位或进入 complete。
- current Diff 是 binary／metadata-only／too-large：仍是已成功读取的 typed result，
  可以执行可见 whole-file action；Diff error 时 action 禁用，不能盲目 mutation。

## 实施顺序

### DR-01：Review identity、queue 与 controller interface

- 引入 `(group, path)` identity 和确定性 queue builder
- 用 Review state 替换 `GitWorkbenchDiffView`
- 实现 open／move／close 与 generation
- 更新 controller tests，删除只验证旧 interface 的重复测试

### DR-02：Side-by-side presentation module

- 新增 `git-diff-presentation.ts`
- 覆盖 context、replacement、removed-only、added-only、不等长 block、空 hunk
- 在 overlay 增加 inline／side-by-side 两个渲染分支
- 验证长行仅内部滚动

### DR-03：Review overlay interaction

- CHANGES 增加 `Review changes`
- header 增加位置、Previous／Next、layout、Refresh 与 current action
- 实现 focus trap、Escape、Alt+Left／Alt+Right 和焦点恢复
- 保持 App.vue 只做挂载

### DR-04：Refresh 与 whole-file action reconciliation

- 覆盖层显式 status refresh + current identity 重定位
- Stage & Next／Unstage & Next
- rename path expansion、successor、complete 和 typed failure
- mutation 后面板与 queue 不产生第二状态源

### DR-05：验证和交接

- 扩展 controller 与 presentation tests
- 扩展真实临时仓库 Electron matrix
- 更新实现证据、AGENTS.md、CONTEXT.md、roadmap、implementation plan 与 HANDOFF

## 测试与验收

### 自动化

- queue：group order、path order、partially staged 同路径双身份
- navigation：边界不循环、位置正确、loading 时不启动第二个 Diff
- generation：Workspace／Repository switch 丢弃旧 response
- explicit Refresh：保持 exact identity、ordinal fallback、empty complete、失败保留旧
  成功画面
- mutation：精确 current item、rename 双 path、成功选择旧 successor、response failure
  与 post-success refresh failure 都进入 stale 且不重放 mutation
- presentation：context、replacement、不等长 removed／added block、line number 与文本
  不变
- layout：跨 close／open 与 Workspace switch 保持，Renderer recreation 默认 inline
- focus／keyboard 逻辑通过可抽取纯 helper 或真实 Electron 验证，不在 App.vue 堆状态

### 聚焦真实 Electron

在两个真实临时 Workspace Repository 上至少验证：

- `Review changes` 从确定性第一项打开，并显示 `1 / N`
- Previous／Next 与 `Alt+Left`／`Alt+Right` 打开正确 `(group, path)`
- partially staged 文件能分别显示 Working tree 与 Staged Diff
- inline／side-by-side 切换，replacement 两侧正确且 document 无横向 overflow
- 外部写入不会自动改变 queue；显式 Refresh 后才出现
- Stage & Next／Unstage & Next 实际修改 Git index 并移动到正确 successor
- mutation failure 保持当前项；`Escape` 关闭并恢复焦点
- Stage、Close 与其余 header controls 均不与原生 caption rectangle 相交
- document row 为 `54px`、review toolbar 为 `56px`；navigation 保持 overlay 居中，
  Stage／Unstage & Next 独立靠右
- binary、metadata-only、too-large 与 complete 状态仍可见

### 完成门禁

```text
pnpm test
pnpm lint
pnpm typecheck
pnpm build
pnpm validate:git-workbench:electron
git diff --check
```

本切片不改变 packaging 配置、native dependency、SQLite migration 或 Application
Data Profile。与第一切片相同，只运行源码 Electron 聚焦矩阵；若实现中实际触及上述
任一边界，必须先停止、更新本设计并补 packaged matrix，不能沿用这个豁免。

## 批准记录

用户于 2026-07-31 批准按本文推荐方案实施：

- Review Queue 覆盖 untracked／unstaged／staged 三组；
- inline 为默认布局，side-by-side 进入本切片；
- Stage & Next／Unstage & Next 是整文件操作，不立即插入刚产生的新 staged 身份；
- 继续坚持显式 Refresh，不增加 watcher 或自动轮询；
- 快捷键只在 modal 覆盖层拥有焦点时生效。

## 实施结果

DR-01 至 DR-05 已完成。原始第二切片门禁为 60/60 test files、538/538 tests、lint、
typecheck、production build、14/14 聚焦源码 Electron 与 whitespace check。rail A
与用户实机 caption-safe／two-tier follow-up 后，合并门禁为 61/61 files、
543/543 tests 与 22/22 聚焦源码 Electron。实现未
新增 IPC、持久化、原生依赖或 packaging 配置；可复现证据见
`docs/implementation/git-diff-review-mode-validation.md`。
