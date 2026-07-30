# Git 工作台设计（第一切片）

状态：Accepted and implemented on `feat/git-workbench`（2026-07-30；review hardened 2026-07-31）

用中文写，与本分支新增的 ADR-0012／0013／0014 一致。

## Context

`docs/implementation/execution-roadmap.md` §16 与 `agent-terminal-implementation-plan.md`
§23 早已把「可选 Git 工作台」定为 V1 之后的可选范围，并写明了可批准的第一切片和
明确不做的清单。用户于 2026-07-30 批准开始实现该切片，并确认两处文档未定的形态：

1. 工作台挂在右栏，与 FILES 并列为分段切换（`FILES` / `CHANGES`），点文件时 Diff
   开在全高覆盖层；
2. Diff 第一版用**行内统一**格式（roadmap 允许「并排或行内」）。

本切片不含任何 AI 能力。AI 相关的形态另见文末「后续 AI 接缝」，它只约束本切片的
数据层，不在本次实现。

最接近的现有先例是 ADR-0013 的 `WorkspaceFilesApi`：同样是 Renderer 只提交
Workspace UUID + 相对路径、Main 从 Persistence 重建 Root 所有权、逐请求校验路径
不逃逸。本设计沿用它的边界与错误显式化风格，并复用
`workspace-file-service.ts` 中已验证的路径解析规则。

## 范围

做：

- 发现 Workspace Root 之下的多个仓库，并显式选择当前操作的那一个
- 变更文件按 untracked／unstaged／staged 三组显示，带分组计数
- 点击文件显示行内统一 Diff
- 多选**整文件** stage / unstage
- 明确展示最终提交集合并提交
- Git 缺失、非仓库、命令失败、二进制或超大 Diff 均显式显示诊断

第一版不做（与 roadmap §16 一致）：

- 行级或 hunk 级暂存
- Changelist
- Merge Conflict 编辑器
- 历史图、rebase、cherry-pick、IDEA 功能对齐
- 修改用户 Git 配置
- push / PR / `gh` 集成
- 任何 AI 能力

## 决策

### D1. 新增一个窄 IPC 面，遵循既有四文件模式

```
src-shared/git-workbench-contract.ts     Zod 契约 + GitWorkbenchApi 接口
src-preload/git-workbench-api.ts         请求与响应双向 parse
src-main/ipc/git-workbench-ipc.ts        channel 注册、类型化错误映射、结构化日志
src-main/git/git-workbench-service.ts    Workspace 所有权、分组、Diff 组装
src-main/git/git-command-runner.ts       唯一执行 git 的地方
main.ts                                  注册与注销（沿用现有 unregister 序列）
```

Channel 共六个：`git:repositories`、`git:status`、`git:diff`、`git:stage`、
`git:unstage`、`git:commit`。除 `git:repositories` 外每个请求都带 `repoPath`。

`git-command-runner.ts` 是本子系统里**唯一**执行 git 的位置，与
`pty/pty-manager.ts` 是唯一执行 PTY 的位置同构。Service 只接受注入的 runner，
因此单测可以完全不依赖真实 git 二进制。

### D2. 一个 Workspace 可含多个仓库；Root 之下发现，显式选择其一

用户 2026-07-30 确认实际布局：Workspace Root 是一个**包含多个仓库**的工作目录（前
端、后端、App 各自独立管理），Root 本身通常不是仓库。因此不存在「Workspace Root 就
是工作树根」这个前提，本设计按多仓库建模。

与 ADR-0013 同一条边界：Main 从 Persistence 读该 Workspace 的 `cwd`（Workspace
Root），不接受 Renderer 提供 Root，不回退到 Active Workspace、`process.cwd()` 或
其他目录。路径校验直接复用 `workspace-file-service.ts` 里已验证的规则——拒绝绝对
路径、空段、`.`、`..` 和 null byte；对 Root 与目标各执行 `realpath`；词法路径与
canonical target 双重包含检查，因此经 symlink 或 junction 逃出 Root 的路径同样失败。

**仓库发现**（`git:repositories`）：检查 Root 自身，再检查 Root 的直接子目录
（默认深度 1，跳过点目录与 `node_modules`）。判定分两步：

1. 候选目录存在 `.git`——**必须同时接受目录和文件**两种形态，worktree 与 submodule
   的 `.git` 是文件；
2. 以候选目录为 cwd 执行 `git rev-parse --show-toplevel`，其 realpath 必须**恰好等
   于**候选目录的 canonical 路径。

第 2 步不可省略也不能单独使用：`rev-parse` 会向上查找，单用它会在 Root 位于某个外
部仓库内部时返回 Root 之外的路径。两步合起来既支持 Root 本身就是仓库，也把「Root
在别人仓库里」这种情形干净排除，并以 `REPOSITORY_ROOT_OUTSIDE_WORKSPACE` 区别于
`NO_REPOSITORY_FOUND` 显式报告——这两种是不同处境，不能都说成「没找到仓库」。

发现不维护 `build`／`dist`／`out`／`target` 等猜测性黑名单：它们都可能是用户真实
命名的直接子仓库。只有点目录与 `node_modules` 是本切片批准的排除项。`.git` 不存在
只在明确的 `ENOENT` 下成立；权限错误、损坏候选或已确认 marker 后的
`rev-parse` 失败都必须显式上浮，不能伪装成 `NO_REPOSITORY_FOUND`。

**每次操作都带 `repoPath`**（Root 相对，经上述校验），git 以
`<canonical Root>/<repoPath>` 为 cwd 执行。

由此「展示的集合 = 提交的集合」这条不变量**无条件成立**：仓库根位于 Root 之下，该
仓库的全部文件因此都在 Root 之内，`git status` 报告的就是该仓库的完整状态，不存在
需要静默过滤的 Root 外路径。原先为保住这条不变量而设的硬约束不再需要。

**路径空间：文件路径一律仓库相对，只有 `repoPath` 是 Root 相对。** 仓库相对正是 git
porcelain 的原样输出形式，因此喂回 git 当 pathspec 是恒等变换，没有前缀拼接／剥离的
错误空间——rename 记录带两个路径，任何转换的出错面都会翻倍。校验时对
`Root/repoPath/filePath` 同时做「在 Root 内」与「在仓库内」两次包含检查，复用同一个
helper。现存文件同时执行 lexical + canonical realpath containment；删除路径因目标已
不存在，只保留 lexical containment，并依赖 runner 的全局 literal pathspec 语义。

### D3. git 一律走 `execFile` + 参数数组，不拼 Shell，不走 PTY

- roadmap §477 要求参数数组与路径隔离，不拼接 Shell 字符串。pathspec 一律放在
  `--` 之后；runner 还固定加 `--literal-pathspecs`，因为 `--` 只终止 option parsing，
  不会关闭 `:(glob)` 等 pathspec magic。
- **不走 PTY**：AGENTS.md 禁止从 PTY 输出推断状态；且 PTY 与 Run 的所有权属于
  `PtyManager`，一次 Git 查询不是一个 Run，不应进入 Run 生命周期或 live run 计数。
- 固定执行环境，不读写用户配置：不使用 `--global`，不调用 `git config --set`；
  加 `-c core.quotepath=false` 让非 ASCII 文件名原样输出；加 `--no-optional-locks`
  与 `GIT_OPTIONAL_LOCKS=0`，使只读查询不去抢 `index.lock`（同一个 Workspace 里正
  有 Agent 在写盘，这不是理论风险）。
- 机器可读格式：`git status --porcelain=v2 -z --branch --untracked-files=all`。
  用 `-z` 以 NUL 分隔，避免带空格、引号或中文的文件名产生歧义。
- 每次调用带超时与 stdout 上限；超时为 `GIT_TIMEOUT`，超限为 `OUTPUT_TOO_LARGE`，
  都显式失败，不返回截断后的部分结果。
- 标准 `git diff` 不包含 untracked 文件。Main 只在新鲜 porcelain status 仍把目标
  报为 untracked 时，改用 `git diff --no-index ... -- /dev/null <path>`，把它显示为
  整文件新增；numstat 与正文都走相同路径。Git for Windows 实测该命令用退出码 1
  表示“发现差异”，runner 以 policy + 完整参数形态双重校验，仅为这两个精确调用接受
  1，其他命令不能自行放宽；其他非零退出仍失败。

### D4. Diff 数据模型放 `src-shared`，第一版渲染行内但为并排留出位置

```ts
GitDiffLine {
  kind: 'context' | 'added' | 'removed';
  text: string;
  oldLineNumber: number | null;   // added 行为 null
  newLineNumber: number | null;   // removed 行为 null
}
GitDiffHunk { header: string; lines: GitDiffLine[] }
GitFileDiff =
  | { kind: 'text'; hunks: GitDiffHunk[] }
  | { kind: 'binary' }
  | { kind: 'metadata-only';
      reason: 'new-empty-file' | 'metadata-change' }
  | { kind: 'too-large'; changedLines: number }
```

每行同时携带左右行号，所以后续要加并排开关时不需要重写数据层，只加一个渲染分支。
二进制、metadata-only 与超大 Diff 是判别式的独立分支，不是「内容为空的 text」——
调用方无法忽略它们。空的 untracked 文件使用 `new-empty-file`；mode-only 或
rename-only 等 Git 已报告变化但没有文本行的情况使用 `metadata-change`。
文件路径与 staged 方向由外层 `gitDiffValue` 关联；`too-large` 在读取 Diff 正文前用
`--numstat` 门禁，因此能报告的是 changed-line count，而不是尚未读取的 byte size。
untracked text 文件也先走 no-index numstat 门禁，再生成 whole-file-added hunks；
空文件走 metadata-only，二者都不会落入“该方向无 Diff”的空 text 分支。

这个模型也是后续 AI 层的输入。AI 消费的是这个类型化结构，不是 UI 里拼出来的字符串。

### D5. 提交是单次、显式、集合校验过的

```ts
commit({ workspaceId, message, expectedPaths })
```

Renderer 把它当前展示给用户的最终提交集合一并上传。Main 在提交前重新读一次实际的
staged 集合，与 `expectedPaths` 不一致就以 `COMMIT_SET_CHANGED` 拒绝，**不提交**，
让 Renderer 刷新后由用户重新确认。

理由：roadmap 要求「明确展示最终提交集合并提交」。从用户看到列表到点下确认之间，同
一个 Workspace 里的 Agent 或外部进程完全可能改动 index；静默按新集合提交就是提交了
用户没看过的内容。

同时：不使用 `-a`，不支持 `--amend`，不 push；空白提交信息以
`INVALID_REQUEST` 拒绝，实际 staged 集合为空以 `EMPTY_COMMIT` 拒绝。提交信息按用户
内容对待，见 D8。

实测 Git 后，提交与 unstage 的命令形态固定如下：

- unstage 使用 `git reset --quiet -- <paths>`。它只重写 index，且在没有首个 commit
  的仓库里也能工作；`git restore --staged` 此时会因无法解析 `HEAD` 退出 128。
- rename 的整文件 stage／unstage 同时传 current path 与 original path；只传新路径会
  把 rename 拆成 staged deletion + untracked addition，违反“整文件”语义。copy 不
  扩展原路径，因为原文件仍是独立且未变化的文件。
- Commit Set 相等后运行**无 pathspec**的 `git commit --message <message>`。
  `git commit -- <paths>` 会按工作树路径提交并绕过 index，因此不能用来提交已验证的
  staged 集合。D5 的集合校验由此是安全性不变量，而非额外提示。
- porcelain 的 unmerged 记录保留为 `changeKind: 'conflicted'` 并放在 unstaged；
  第一切片没有冲突编辑器，但不能隐藏它。combined diff 由 parser 明确拒绝，不能误按
  普通 unified diff 渲染。

### D6. UI 挂在右栏，逻辑不进 App.vue

- 现有右侧 `.file-sidebar` 顶部加 `FILES` / `CHANGES` 分段控件。window-bar 现有的
  `Files` 开关语义扩展为「显示右栏」，新增 tab 状态；不新增顶层 chrome，不动主题与
  tabs 开关，不恢复已移除的底部 dock。
- 点击文件时 Diff 开在全高覆盖层，而不是压在窄栏里。
- **仓库选择器是权威，FILES 单击只是跟随。** CHANGES 面板顶部有一个显式的仓库选择
  器（形状对齐左栏已有的 Workspace picker），列出 D2 发现的仓库；它是决定「操作哪个
  仓库」的唯一权威。同时，在 FILES 里**单击**一个条目会推导出它所属的仓库并更新该选
  择器——ADR-0013 已经定了「单击只选择／聚焦，双击才用默认应用打开」，所以这里复用的
  是一个已有的 select 语义，不是给点击叠加第三层含义。

  为什么不让 FILES 成为唯一入口：其一，先打开 CHANGES 再碰 FILES 时会没有任何选择，
  面板空着且没有明显的下一步；自动发现能立刻给出合理默认。其二，若浏览文件本身就会
  改变提交目标，就会出现「只是看一眼 frontend 里的文件，提交目标悄悄变了」——属于本
  仓库明确排斥的隐式状态。落在任何已发现仓库之外的 FILES 条目不改变选择。
- **新代码不写进 App.vue。** App.vue 已 2708 行，FILES 的全部逻辑当初直接堆在里面，
  不重复这个错误。新增：
  - `composables/git-workbench-controller.ts`（状态、选择、generation、错误）
  - `components/GitChangesPanel.vue`
  - `components/GitDiffOverlay.vue`

  App.vue 只负责挂载与 tab 切换。
- 图标只用 `@phosphor-icons/vue`。
- 玻璃填充一律走当前主题的语义 surface token（`--raised` / `--border-pane`），不放
  无作用域的白色 alpha —— 见 AGENTS.md 的暗色对比约束与 `design-qa.md`。

### D7. Git 状态不持久化，也不自动轮询

- 不进 SQLite，不加 migration。Git 状态是工作树的投影，每次读取，重启后自然重建。
  这与本分支的 ephemeral Session 生命周期一致（ADR-0012）。仓库发现结果与当前选中的
  仓库同样不持久化。
- 切换 Active Workspace 时清空仓库列表、选中仓库、变更列表、文件选择、Diff 与旧错
  误，并用 generation 丢弃上一个 Workspace 的迟到响应——与 ADR-0013 对 FILES 的处理
  同一条规则。跨 Workspace 记住上次选的仓库会让「提交目标」变成一个看不见的持久状
  态，明确不做。
- **不自动轮询、不监听文件系统。** 刷新只发生在显式时机：用户点刷新、打开 CHANGES
  面板、stage/unstage/commit 完成后。理由是避免与正在写盘的 Agent 持续争抢，也避免
  产生用户看不见的后台 git 进程（AGENTS.md 要求不留后台进程）。

### D8. 结构化日志记录足以复现失败，但不含内容

component 用 `git-workbench-ipc` 与 `git-workbench`。记录 channel、senderId、
workspaceId、git 子命令、参数**个数**、退出码、耗时、类型化错误链。

**绝不记录 Diff 内容、文件内容、提交信息正文或 pathspec 的完整列表；单文件
`git:diff` 的 path 也是完整 pathspec 集合，不能记录。** 提交信息是用户撰写的内容，
与 Prompt 同级——CLAUDE.md 已禁止记录 prompt 内容，这里同等对待。

## 类型化错误

```
INVALID_REQUEST                     UNKNOWN_WORKSPACE
WORKSPACE_ROOT_UNAVAILABLE          PATH_OUTSIDE_WORKSPACE
GIT_NOT_FOUND                       NO_REPOSITORY_FOUND
REPOSITORY_ROOT_OUTSIDE_WORKSPACE   PATH_OUTSIDE_REPOSITORY
UNKNOWN_REPOSITORY                  GIT_COMMAND_FAILED
GIT_TIMEOUT                         OUTPUT_TOO_LARGE
COMMIT_SET_CHANGED                  EMPTY_COMMIT
INTERNAL_ERROR
```

`NO_REPOSITORY_FOUND` 与 `REPOSITORY_ROOT_OUTSIDE_WORKSPACE` 刻意分开：后者表示 Root
确实位于某个仓库内部但那个仓库根在 Root 之外，与「Root 下没有仓库」是不同处境，合并
成一个错误会让用户无从判断该怎么办。`UNKNOWN_REPOSITORY` 用于 Renderer 提交了一个已
不在发现结果里的 `repoPath`（例如仓库刚被移走）。

每一项都在 CHANGES 面板或 Diff 覆盖层内可见，并在可重试的情况下提供显式重试。没有
静默 fallback，没有「看起来像成功的失败」。

## 后续 AI 接缝（本切片不实现，只约束数据层）

- AI 消费 D4 的 `GitFileDiff` 与 `git log --format=%s%n%b -n N` 的最近提交，不重新
  解析 git 输出，不从 UI 取字符串。
- provider 走一个窄接口（`generate(input): Promise<CommitMessageDraft>`），
  apiKey / baseUrl / model 三项为 Main 侧配置，永不跨 preload 进入 Renderer。
- 需要单独一份 ADR：那会是 WayTerminal 第一次把 Workspace 内容发送到外部服务，属于
  新的信任边界，比功能本身更重。
- 「输入意图 → 自动提交」只允许**提议勾选**，不允许直接提交，否则违反 D5。

## 测试实现

实现后的测试面包括：

- `git-workbench-contract.test.ts` — schema 往返；拒绝绝对路径、`..`、null byte、
  超长路径；判别式联合的排他性
- `git-command-runner.test.ts` — 参数数组构造（pathspec 在 `--` 之后）；`-z`
  porcelain v2 解析，覆盖含空格、引号、中文的文件名与 rename 记录；超时；输出上限
- `git-workbench-service.test.ts` — 注入 runner 的分组逻辑 + 真实临时仓库端到端
  （untracked／unstaged／staged 三组、rename、binary、空仓库）
- `git-repository-discovery.test.ts` — 真实临时目录树覆盖：Root 下并列多个仓库；Root
  自身就是仓库；`.git` 是**文件**（worktree／submodule 形态）；Root 下无仓库 →
  `NO_REPOSITORY_FOUND`；Root 位于外部仓库内部 →
  `REPOSITORY_ROOT_OUTSIDE_WORKSPACE`；跳过点目录与 `node_modules`；深度 1 之外不误报
- 路径逃逸：symlink / junction 指向 Root 之外必须失败；仓库相对路径逃出所属仓库
  （但仍在 Root 内）必须以 `PATH_OUTSIDE_REPOSITORY` 失败
- discovery 只跳过点目录／`node_modules`，损坏候选必须显式失败；更深的真实仓库也
  必须被 operation resolver 以 `UNKNOWN_REPOSITORY` 拒绝
- 空 untracked 文件产生 `metadata-only/new-empty-file`；rename mutation 同时携带
  current／original path；任意其他命令不能借 no-index policy 接受非零退出
- 提交集合漂移：读取后被外部改动 → `COMMIT_SET_CHANGED` 且未产生提交
- `git-workbench-controller.test.ts` — 切换 Workspace 清空全部状态（含仓库列表与选
  中仓库）；generation 丢弃迟到响应；错误状态可显式清除；FILES 单击落在某仓库内会更
  新选择器，落在任何已发现仓库之外则不改变选择；mutation 期间刷新不得夺走其
  generation；响应关联不匹配必须显式失败

聚焦 Electron 矩阵新增检查：

- CHANGES 分段可见且可切回 FILES
- 在 Root 下含多个仓库的 Workspace 里，仓库选择器列出全部仓库并能切换
- 在真实仓库里能列出变更文件
- Diff 覆盖层可打开、可关闭、不产生横向文档溢出

## 完成门禁

`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全绿，加聚焦源码 Electron
矩阵。聚焦矩阵由 `apps/desktop/scripts/validate-git-workbench-electron.mjs` 在两个
真实临时仓库上验证 FILES／CHANGES、仓库选择、Change Entry、全高 Diff 与无文档横向
溢出。本切片不含 packaging 配置、原生模块或持久化 migration 变更，因此按 WP6 的
同一理由不执行 packaged 矩阵。

## 已同步的文档

- `AGENTS.md` — D2／D3／D5／D7 绑定约束、ADR／设计／证据索引与分支状态
- `docs/implementation/execution-roadmap.md` §16 — 第一切片已批准并实现
- `agent-terminal-implementation-plan.md` §23 — 已实现范围与后续排除项
- ADR-0015 — Root 下多仓库发现、Commit Set 校验与实测命令形态
- `CONTEXT.md` — Workspace Repository、Change Entry、Staging Group、Commit Set
  及各自 `_Avoid_`；Workspace Repository 保留前缀以避免与 Workspace 的
  `Repository` 禁用近义词冲突
- `docs/implementation/git-workbench-validation.md` — 自动化与真实 Electron 证据
