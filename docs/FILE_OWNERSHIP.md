# 文件所有权

每个分支只有一个写入者。表中路径均相对仓库根目录，`**` 包括该目录内的新文件、测试夹具和子目录。所有人均可阅读整个仓库。

| 角色 | 可修改的生产文件 | 可修改的测试 | 首次交付 |
| --- | --- | --- | --- |
| A 平台适配 | `src/content/adapters/chatgpt/**`、`src/content/extraction/**`、`src/content/observers/**` | `tests/dom/**` | ChatGPTAdapter、可见内容与标题提取、有界历史加载 |
| B 数据与检索 | `src/background/database/**`、`src/shared/indexing/**`、`src/shared/search/**` | `tests/data/**` | 数据库、索引、SearchService、收藏与主题数据服务 |
| C 刻度与预览 | `src/content/ui/rail/**`、`src/content/ui/preview/**` | `tests/ui-rail/**` | 刻度轨道、当前阅读标记、悬停预览和键盘定位 |
| D 目录与面板 | `src/content/ui/toc/**`、`src/content/ui/panel/**`、`src/content/ui/bookmarks/**` | `tests/ui-panel/**` | 目录、搜索、收藏、主题抽屉及响应式交互 |
| 设置与工具 | `src/content/ui/settings/**`、`src/content/ui/export/**`、`src/content/ui/prompts/**`、`src/options/**` | `tests/features/**` | 插件设置、导出、MyPrompts、数据管理 |
| 主控 架构与集成 | `src/shared` 根目录中的契约、`src/entrypoints/**`、`icons/**`、`scripts/**`、`docs/**`、所有根文件及 M0 基线入口 | `tests/support/**`、原有基线用例及跨模块验收套件 | 发布契约、更改公共配置、接线、验证、合并 |

根文件包括 AGENTS.md、README、manifest、package.json、锁文件、TypeScript、Vitest、Playwright 及 Git 配置。其余未列名的新公共位置由主控分配。B 可以修改数据库实现，影响持久键、数据迁移或公共语义的变更先与主控评审。

## 测试归属与协同

- 模块专用 fixture 和测试替身放在该模块自己的测试目录。共享的浏览器启动夹具由主控维护，四个 Agent 均可导入。
- C 和 D 可以注入索引、定位和阅读位置端口，D 的搜索调用 B 的 SearchService。A、B 分别对本地 DOM 和数据库运行测试。四项均可在合并前独立验证。
- 如需别的模块改变行为，提交可复现输入、当前与期望结果、契约条款和建议归属。主控决定是否发布接口更新或分派修复。
- 交付报告包含分支、基线与提交 SHA、修改文件、通过和失败的测试、尚缺的集成证据。主控按合同验收、解决跨模块变更并在 main 合并。
