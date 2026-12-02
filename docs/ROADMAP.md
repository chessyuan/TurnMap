# 开发路线与四个并行任务

| 里程碑 | 交付 | 验收条件 |
| --- | --- | --- |
| M0 工程基线 | 本地 MV3 入口、空 IndexedDB、空 Shadow Root、共享接口、分工及两级测试 | 从锁文件安装，类型检查、构建、Vitest、扩展加载冒烟全部通过，有可检出的 main 提交。 |
| M1 模块并行 | A、B、C、D 在独立 Worktree 提交各自模块及测试 | 各分支对同一份契约独立通过模块测试，并交付变更报告。 |
| M2 主控集成 | 组合适配器、仓库、服务和面板，绑定 SPA 会话生命周期 | 不同会话隔离，真实仓库写入到 UI 的链路、导航失败、取消及 Worker 恢复通过跨模块测试。 |
| M3 设置与工具 | 设置、导出、MyPrompts 和数据管理 | 旧库升级后保留个人数据。验证偏好同步、下载文件完整性、清理边界与提示词复制。登录站点验收单列记录。 |

## 建立四个 Worktree

主控在 main 的 M0 提交上设置了本地标签 `foundation-v0.1.0`，面板增强契约发布在 `683a0ee`。当前四个 Worktree 已经建立，可用 `git worktree list` 定位。下列命令供新检出参考，已有分支直接使用其 Worktree。

```powershell
$turnMapBase = git rev-parse --verify 'main^{commit}'
git worktree add -b feat/adapter  '..\TurnMap-adapter'  $turnMapBase
git worktree add -b feat/data     '..\TurnMap-data'     $turnMapBase
git worktree add -b feat/ui-rail  '..\TurnMap-rail'     $turnMapBase
git worktree add -b feat/ui       '..\TurnMap-ui'       $turnMapBase
git worktree list
```

为每个目录各开一个 Codex 任务，工作目录指向对应 Worktree。让每个任务先执行 `git status --short --branch`、`git rev-parse HEAD`、`npm ci`。依赖、生成文件和浏览器 profile 均属于当前 Worktree。若在 Codex 中直接新建托管 Worktree，选择同一基线提交，然后在各自目录创建表中的功能分支即可，无需重复执行上面的命令。

## 可直接分派的任务卡

四项任务均须先读 AGENTS、ARCHITECTURE、INTERFACES 和 FILE_OWNERSHIP。只改自己获配的模块和测试。按指定工厂导出实现，写测试，在本分支提交，回报 SHA、验证结果和未验证项。

| 任务 / 分支 | 给该 Agent 的工作 | 独立验收 |
| --- | --- | --- |
| A · `feat/adapter` | 实现 ChatGPTAdapter，识别会话和稳定消息 ID，输出有锚点的观测窗口，执行有界 readOlder 和经验证的 reveal。 | 覆盖流式重绘、DOM 移除、重名文本、切换会话、停滞和取消。 |
| B · `feat/data` | 从 v1 schema 实现数据库迁移、增量索引与 SearchService。按事务合并快照、持久化收藏和主题，交付已提交的索引。 | 覆盖幂等、回滚、数据隔离、千条消息、分页失效及恢复。 |
| C · `feat/ui-rail` | 实现轻量导航刻度、悬停预览、当前阅读位置、定位及键盘操作。 | 验证 10 至 1000 条消息、滚动高亮和受控的 DOM 节点数。 |
| D · `feat/ui` | 通过 PanelServices 实现目录、搜索、收藏与主题抽屉。按标题跳转，管理标签、主题名称和顺序。 | 验证搜索高亮、当前阅读位置、主题与收藏写入、响应式尺寸与异步结果过期。 |

M1 的四个分支可同时开发。主控先集成 A、B 的边界，再接入 C 和 D，最后在 M2 的组合入口执行整条链路。四位模块 Agent 均不自行合并其他分支。
