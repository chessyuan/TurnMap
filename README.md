# TurnMap

为 ChatGPT 长对话添加目录、搜索、收藏和导出的 Chrome 扩展。

## 安装

1. 下载 `TurnMap-*.zip` 安装包，解压到固定目录。[下载最新版](https://github.com/chessyuan/TurnMap/releases/latest)
2. 在 Chrome 打开 `chrome://extensions`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择含 `manifest.json` 的目录，然后刷新 ChatGPT 页面。

**更新时**，把 ZIP 根目录里的 `manifest.json` 和同级文件覆盖到最初加载 TurnMap 的目录。在 `chrome://extensions` 点击 TurnMap 的「重新加载」，核对详情页的版本号，再刷新已打开的 ChatGPT 对话。沿用原目录即可保留收藏和设置。

## 使用

- **导航**　点击侧边刻度回到所选提问。即使几条提问都叫「继续」，也会按消息 ID 区分。在支持消息直达的 ChatGPT 页面，按住 Ctrl（macOS 用 ⌘）点击刻度可在新标签页打开这条消息。目录支持跳到回答中的具体标题。
- **分批加载右侧刻度**　打开会话时默认读取最近 15 轮，一轮从一条用户提问开始。点击刻度上方的 ⌃ 可加载更早的一批，正文停在原处。在「插件设置 → 阅读轨道 → 每批加载轮数」可输入 1–100。尚有更早记录时，预览中的“已加载”表示当前目录的数量。
- **搜索与收藏**　按 `Alt+Shift+F` 搜索当前对话已收录的消息。整条消息和单个标题都可以收藏、加标签或写备注。
- **导出**　从已登录的 ChatGPT 或官方导出文件读取对话，将当前分支保存为 Markdown、HTML 或 JSON。多段对话可打包成 ZIP。
- **设置与提示词**　按 `Alt+Shift+O` 打开工具窗口，调整外观与快捷键，或在 MyPrompts 中整理常用提示词。

对话索引、收藏和提示词保存在当前浏览器，官方导出文件也在本机读取。

## 本地构建

使用 Node.js 22.x（22.12 起）、24.x 或 26 及以上版本。

```sh
npm ci
npm run build
```

构建产物在 `dist/`。[项目架构](docs/ARCHITECTURE.md) · [测试指南](docs/TEST_PLAN.md)
