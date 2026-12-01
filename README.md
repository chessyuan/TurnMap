# TurnMap

TurnMap 是面向 ChatGPT 长对话的本地 Chrome 扩展。在 `integration/panel` 上，打开一段会话后可从侧边刻度定位提问，或打开默认收起的导航抽屉，搜索已收录的消息、浏览标题目录、编辑收藏和调整已有主题。扩展在浏览器本地索引当前页面已渲染的内容。

项目使用 Node.js 22.12+ 的 22.x、24.x 或 26+ 及 npm。以下命令从项目根目录执行。

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

`dist/` 是 Chrome「加载已解压的扩展程序」所需目录。浏览器测试的安装与运行命令见[测试计划](docs/TEST_PLAN.md)。

从[项目规则](AGENTS.md)开始。查阅[架构](docs/ARCHITECTURE.md)、[接口](docs/INTERFACES.md)、[文件所有权](docs/FILE_OWNERSHIP.md)、[四个 Worktree 的创建命令与任务卡](docs/ROADMAP.md)和[五个参考项目的技术调研](docs/RESEARCH.md)。
