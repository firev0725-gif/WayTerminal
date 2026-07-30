# 在 Workspace Root 下发现多仓库并校验 Commit Set

状态：Accepted on `feat/git-workbench`（2026-07-30；review hardening 2026-07-31）

## Context

用户的实际 Workspace 不是“一个 Root 等于一个 Git 仓库”，而是一个工作目录下并列
放置 frontend、backend 和 App 等多个独立仓库。把 Workspace Root 隐式当作工作树根会
遗漏真实仓库；只运行 `git rev-parse --show-toplevel` 又会向上查找，把“Root 位于某个
外部仓库内部”误认成当前 Workspace 的仓库。

Git index 还会被 WayTerminal 之外的进程并发修改。用户在 CHANGES 里看到 staged
集合后，同一个 Workspace 中的 Agent、IDE 或命令行可能在点击 Commit 前改变 index。
若 Renderer 只发送提交信息，Main 就可能提交用户从未确认过的文件。

真实 Git 验证还推翻了几项初始假设：

- `git restore --staged` 在没有首个 commit 的仓库里无法解析 `HEAD`；
- `git commit -- <paths>` 会按工作树路径提交并绕过 index，不等于“提交 staged 的
  这些路径”；
- unmerged porcelain 记录必须可见，即使本切片不提供冲突编辑器；
- Diff 大小门禁在读取正文前通过 `--numstat` 判断，因此知道的是 changed-line count，
  不是正文 byte size。

## Decision

### Workspace Repository 发现与路径所有权

一个 Workspace 可拥有多个 **Workspace Repository**。Main 从 Persistence 读取精确
Workspace Root，只检查 Root 自身和 Root 的直接子目录，并跳过点目录与
`node_modules`。候选必须同时满足：

1. 存在 `.git`，且目录与文件两种形态都接受；
2. 以候选为 cwd 执行 `git rev-parse --show-toplevel`，结果 realpath 与候选的
   canonical 路径完全相等。

Root 位于外部仓库内部但自身及直接子目录都没有仓库时，返回
`REPOSITORY_ROOT_OUTSIDE_WORKSPACE`；真正没有发现候选时返回
`NO_REPOSITORY_FOUND`。两者不能合并。除点目录和 `node_modules` 外不维护猜测性的
目录黑名单；`.git` stat 或已确认候选的 Git probe 失败必须原样显式失败，不能降级成
“未发现仓库”。

Renderer 只发送 Workspace UUID、Root 相对的 `repoPath`，以及仓库相对的文件路径。
Main 每次重新解析 Workspace 所有权，并复用 ADR-0013 的词法路径、realpath 和
symlink／junction containment 检查；不回退到 Active Workspace、`process.cwd()` 或
其他仓库。现存文件必须通过 canonical containment；已经删除的 Change Entry 没有
realpath 可查，只允许经过词法 containment 的 literal pathspec。

### Git 执行边界

`git-command-runner.ts` 是唯一执行 Git 的位置。它只使用 `execFile` 与参数数组，不拼
Shell 字符串、不走 PTY、不修改用户 Git 配置，并为每次调用设置超时与输出上限。机器
可读状态固定使用 porcelain v2 + NUL 分隔；结构化日志只记录子命令、参数个数、退出
码、耗时和类型化错误，不记录 pathspec 列表（单文件 Diff 也不例外）、Diff／文件内容
或提交信息正文。全局 `--literal-pathspecs` 关闭 `:(glob)` 等 Git pathspec magic，
所以 `--` 后的 Renderer 路径始终是精确文件身份。

### 暂存、Diff 与提交

- Change Entry 按 untracked／unstaged／staged 三个 Staging Group 展示；unmerged
  记录以 `changeKind: 'conflicted'` 留在 unstaged，不能静默丢弃。
- 整文件 stage 使用 `git add -- <paths>`；整文件 unstage 使用
  `git reset --quiet -- <paths>`，它只改 index，并支持尚无首个 commit 的仓库。
  rename Change Entry 的 mutation 同时发送 current path 与 original path，避免只处理
  rename 的一半。
- 标准 `git diff` 不读取 untracked 文件；Main 经新鲜 porcelain status 再确认目标仍
  为 untracked 后，用 `git diff --no-index ... -- /dev/null <path>` 生成 whole-file
  addition。仅这两个 no-index numstat／正文调用显式接受退出码 1（Git 的
  “differences found”）；所有其他非零、kill、signal 与输出溢出仍是类型化失败。
- `too-large` Diff 携带 `changedLines`；binary、metadata-only 与 too-large 都是判别
  式分支，不伪装成空 text Diff。新增空文件为 `metadata-only/new-empty-file`，其他
  无文本行变化为 `metadata-only/metadata-change`。combined diff 被明确拒绝，不能按
  普通 unified diff 误渲染。
- Renderer 提交它展示过的精确 **Commit Set**。Main 在写 commit 前重新读取 staged
  路径并要求集合完全一致；漂移返回 `COMMIT_SET_CHANGED`，且不得提交。
- 集合相等后执行无 pathspec 的 `git commit --message <message>`，从而提交刚验证过的
  index。禁止 `-a`、`--amend`、`--no-verify`、push 和隐式范围扩大。空白提交信息是
  `INVALID_REQUEST`；实际 staged 集合为空是 `EMPTY_COMMIT`。

### Renderer 生命周期

右栏以 FILES／CHANGES 分段切换，Workspace Repository picker 是提交目标的唯一权威；
FILES 单击只在条目属于已发现仓库时跟随该选择。Git 状态、仓库列表、选择、Diff 和
错误都不持久化，也不轮询或监听文件系统。刷新只发生在打开 CHANGES、用户刷新，以及
stage／unstage／commit 完成后。切换 Active Workspace 会清空全部 Git 状态并递增
generation，旧 Workspace 的迟到响应不得落入新状态。

## Consequences

- Workspace Root 可以自然容纳多个并列仓库，且不会把 Root 上方的外部仓库越权引入。
  首版刻意只发现一层；更深递归若将来需要，必须另行决定成本、忽略规则与可见性。
- “展示的 Commit Set = 实际提交的 Commit Set”成为 Main 强制的不变量。并发修改不会
  被静默吸收，用户必须刷新并重新确认。
- 没有首个 commit 的仓库仍可 unstage；commit 的无 pathspec 形式是正确 index 语义，
  其安全性依赖 Commit Set 校验，两者不可拆开。
- 本切片仍是受限提交工具，不包含 hunk staging、Changelist、冲突编辑、历史图、
  rebase、PR／`gh`、push 或 AI，也不改变 WayTerminal“不成为通用 IDE”的边界。
- 决策的具体 UI、契约、错误表和验证计划见
  `docs/design/2026-07-30-git-workbench-design.md`；可复现验证见
  `docs/implementation/git-workbench-validation.md`。
