# Git 工作台第一切片验证

日期：2026-07-30；review hardening：2026-07-31
分支：`feat/git-workbench`
状态：源码实现与聚焦 Electron 验收通过；未运行 packaged matrices

## 验证范围

本记录只覆盖用户批准的第一切片：

- 一个 Workspace Root 下发现并显式选择多个 Workspace Repository
- Change Entry 按 untracked／unstaged／staged 三个 Staging Group 展示
- 多选整文件 stage／unstage
- 点击 Change Entry 打开全高行内统一 Diff；untracked text 显示为整文件新增，空
  untracked 文件显示明确的 metadata-only 诊断
- Renderer 展示 Commit Set，Main 重新读取 staged 集合并在一致后提交
- Git 缺失、仓库缺失、命令失败、binary／too-large Diff 与关联错误显式可见
- Git 状态不持久化、不轮询；Workspace switch 清空状态并丢弃迟到响应

不在本次范围：hunk staging、Changelist、冲突编辑器、历史图、rebase、
cherry-pick、push、PR／`gh`、AI、用户 Git 配置修改、持久化 migration、原生依赖或
打包配置变化。

设计：`docs/design/2026-07-30-git-workbench-design.md`
架构：ADR-0015

## 实现边界

- Shared：六个 `git:*` channel、Zod request/result schema、Workspace Repository、
  Change Entry、Staging Group、Commit Set 与判别式 Diff。
- Preload：`window.wayterminal.git`；请求发送前和响应返回后都 parse。
- Main IPC：六个 handler、类型化错误映射、sender／Workspace correlation 与内容安全
  的结构化日志。
- Main service：Persistence 重建 Workspace Root 所有权；Root／直接子目录多仓库发现；
  Root 与 repository 双重 containment；现存文件 canonical symlink／junction
  containment；损坏候选显式失败；porcelain v2 + NUL parse；Diff 大小门禁；Commit Set
  校验。
- Git runner：唯一 `execFile` 边界、参数数组、固定环境、超时、输出上限和 metadata-only
  日志。全局 literal pathspec；max-buffer 错误优先于 killed/signal timeout 分类；
  只有两种形态完全匹配的 untracked `git diff --no-index` 调用接受 Git 的
  “differences found”退出码 1。
- Renderer：generation-safe controller、FILES／CHANGES 右栏、
  `GitChangesPanel.vue`、`GitDiffOverlay.vue`；mutation 期间拒绝会夺走 generation 的
  同 Workspace refresh／repository switch。

## 自动化门禁

在 `D:\Work\WayTerminal` 执行：

```text
pnpm test
pnpm lint
pnpm typecheck
pnpm build
git diff --check
```

结果：

- Vitest：59/59 files，524/524 tests
- ESLint：pass
- TypeScript + Vue typecheck：pass
- production Electron/Vite build：pass
- whitespace check：pass

测试覆盖包括真实临时 Git 仓库：Root 下并列仓库、Root 自身仓库、`.git` 文件形态、
Root 位于外部仓库内部、损坏候选显式失败、合法 `build`／`target` 仓库、深层仓库拒绝、
Unicode／空格路径、partial staging、rename 双路径 mutation、binary、untracked
whole-file／empty-file metadata Diff、受限 no-index 退出码 1、canonical junction 逃逸、
too-large、无首个 commit 的 unstage、Commit Set 双向漂移、路径逃逸、runner timeout／
output cap、IPC／Preload parse、Renderer Workspace generation、FILES follow、
mutation refresh 竞态和响应关联拒绝。

## 聚焦源码 Electron 验收

可复现入口：

```text
pnpm validate:git-workbench:electron
```

脚本 `apps/desktop/scripts/validate-git-workbench-electron.mjs`：

1. 在隔离临时目录创建 `frontend` 与 `backend` 两个真实 Git 仓库，各自产生一个
   unstaged 文件、一个有内容的 untracked 文件和一个空 untracked 文件；
2. 用独立 `--user-data-dir` 启动源码 Electron；
3. 经真实 Preload／IPC／Main 创建 Workspace 并刷新 Renderer；
4. 通过 CDP 操作真实 UI 和读取可见 DOM，不调用 controller 内部状态。

最终结果：6/6。

| Check | Result | Evidence |
| --- | --- | --- |
| right rail segmentation | pass | FILES／CHANGES 同时可见，初始 FILES，能往返切换 |
| multi-repository discovery | pass | picker 列出 backend、frontend 并可显式选择 |
| typed status projection | pass | frontend 同时显示 `tracked.txt` unstaged、`fresh.txt` untracked 与 `empty.txt` |
| full-height inline Diff | pass | `fresh.txt` 显示为 whole-file addition，overlay 高 796 px，document 无横向 overflow，能关闭 |
| empty-file metadata Diff | pass | `empty.txt` 显示明确的 `New empty file` 诊断 |
| FILES follow and round-trip | pass | 先选 backend，再单击 FILES/frontend，CHANGES 权威选择跟随为 frontend |

最终报告：
`C:\Users\Admin\AppData\Local\Temp\wayterminal-git-workbench-tn9aqA\report.json`

目视截图：

- `C:\Users\Admin\AppData\Local\Temp\wayterminal-git-workbench-validation-changes.png`
- `C:\Users\Admin\AppData\Local\Temp\wayterminal-git-workbench-validation.png`

截图确认 CHANGES 保持在既有右栏、使用 Phosphor icons 与 semantic surface tokens；Diff
近全高覆盖并把长行限制在内部 scroll container，没有扩大 document 或挤压终端 grid。

### 验收脚本修正

首次两次运行暴露的是验证脚本问题，不是产品失败：

1. `location.reload()` 没有给 CDP 一个可靠 load boundary；改用旧矩阵已验证的
   `Page.reload` + Preload／catalog readiness。
2. 初版等待条件错误地要求 branch 文本包含 repository 名；真实 branch 是 `master`。
   Main 日志已证明 frontend status 成功。等待条件改为 picker correlation + loading
   完成，而后续独立断言仍要求 frontend 的真实 Change Entry 可见。

没有删除或放宽任何产品断言。

### 双轴代码审查修正（2026-07-31）

`code-review` 的 Standards／Spec 两条独立审查线分别报告 1 个硬规范问题与 5 个实现
偏差。全部行为问题均以回归测试锁定后修复：

1. `git:diff` 日志不再记录单文件完整 pathspec；
2. canonical containment 拒绝经 symlink／junction 读取 Workspace Repository 外内容；
3. no-index code 1 只对两种完整参数形态有效，runner 同时全局关闭 pathspec magic；
4. 损坏候选与 `.git` 访问失败不再降级成“无仓库”，且只跳过批准的目录；
5. operation resolver 拒绝发现深度以外的仓库；
6. 空文件与其他无文本行变化使用 metadata-only Diff；
7. rename 的整文件 mutation 同时处理 current／original path。

审查另有两项“重复代码”判断性建议（公共 IPC handler helper、跨矩阵 CDP harness）。
本切片没有采用：两者会扩散到既有验证基础设施，且不修复产品正确性；可在独立基础设施
重构中处理。

## Packaged matrix 决定

未执行 `win-unpacked` 或 installed Preview matrices。本切片没有 packaging 配置、
native module、SQLite migration 或 Application Data Profile 变化；与 WP6 的既有门禁
边界相同，源码 build + 真实 Electron 聚焦矩阵足以覆盖本次新增路径。未来生成新的
Preview 版本时仍应由 Preview 的完整 packaged matrices 重新覆盖。
