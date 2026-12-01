# 文件所有权

每个分支只有一个写入者。表中路径均相对仓库根目录，`**` 包括该目录内的新文件、测试夹具和子目录。所有人均可阅读整个仓库。

| 角色 | 可修改的生产文件 | 可修改的测试 | 首次交付 |
| --- | --- | --- | --- |
| A 平台适配 | `src/adapter/**` | `tests/unit/adapter/**`、`tests/e2e/adapter/**` | ChatGPTAdapter 工厂、DOM 观测、单步加载、按 ID 定位 |
| B 数据与持久化 | `src/data/**` | `tests/unit/data/**`、`tests/e2e/data/**` | 仓库客户端与 Worker 端、原子合并、索引订阅、收藏 |
| C 搜索与导航 | `src/services/**` | `tests/unit/services/**`、`tests/e2e/services/**` | SearchService、NavigationService、采集与补全协调 |
| D 面板与交互 | `src/ui/**` | `tests/unit/ui/**`、`tests/e2e/ui/**` | Shadow DOM 面板、订阅渲染、检索、定位和收藏交互 |
| 主控 架构与集成 | `src/shared/**`、`src/entrypoints/**`、`scripts/**`、`docs/**`、所有根文件 | `tests/support/**`、`tests/unit/foundation/**`、`tests/e2e/foundation/**` 及跨模块验收套件 | 发布契约、更改公共配置、接线、验证、合并 |

根文件包括 AGENTS.md、README、manifest、package.json、锁文件、TypeScript、Vitest、Playwright 及 Git 配置。其余未列名的新公共位置由主控分配。B 可以修改数据库实现，影响持久键、数据迁移或公共语义的变更先与主控评审。

## 测试归属与协同

- 模块专用 fixture 和测试替身放在该模块自己的测试目录。共享的浏览器启动夹具由主控维护，四个 Agent 均可导入。
- C 通过注入的 ChatGPTAdapter 和 MessageRepository 测试服务。D 通过 PanelServices 测试交互。A、B 可以分别对本地 DOM 和数据库运行测试。这四项互不依赖对方的未合并实现。
- 如需别的模块改变行为，提交可复现输入、当前与期望结果、契约条款和建议归属。主控决定是否发布接口更新或分派修复。
- 交付报告包含分支、基线与提交 SHA、修改文件、通过和失败的测试、尚缺的集成证据。主控按合同验收、解决跨模块变更并在 main 合并。
