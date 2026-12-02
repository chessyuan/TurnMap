# 提问刻度

在内容脚本的会话生命周期中，将已有 Shadow Root、会话 ID、共享服务和 AbortSignal 传给 `mountRail`。同一份 `PanelServices` 可以直接传入刻度与目录组件。切换会话时中止旧 signal，挂载会释放订阅、请求、定时器和界面。

```ts
// 从 src/entrypoints/content.ts 接线
import { mountRail } from '../content/ui/rail';

const rail = mountRail(root, conversationId, services, signal);
rail.setPreferences({ side: 'left', hidden: false, theme: 'auto' });
```

- `repository.watchIndex` 提供顺序及纯文本预览。默认每个用户提问占一个刻度，阅读回答或其标题时会高亮相应提问。设置为仅显示 AI 时，刻度、预览和定位均使用真实回答，阅读提问时清除回答高亮。
- 阅读标记来自 `navigation.watchReading`。先收到阅读位置时，后续索引会补上对应关系。点击以及 Enter、空格调用 `navigation.locate`。方向键、Home、End、PageUp、PageDown 可浏览刻度，Escape 关闭预览。
- 长对话跳转会寻找原消息并等待正文加载。若网页停在空白占位处，可在聊天正文中轻滚一下以触发渲染。连续点击刻度或抽屉中的其他目标时，以最后一次选择为准。
- 初始选项及 `setPreferences` 支持 `side`、`hidden`、`theme`、`messageRole`、`density`、`previewEnabled` 和 `previewLength`。组合入口将设置页的 `railVisible` 转成 `hidden`。用户在插件设置里换边、隐藏或恢复轨道，设置页与轨道共用一个数据服务。
- 密度同时决定刻度间距、虚拟列表和键盘翻页大小。短、标准和长预览分别显示最多 36、80、120 个 Unicode 码点，来源是索引中的纯文本摘要。

在仓库根目录执行以下命令可验证本模块。浏览器沿用项目的专用持久 profile 和启动参数。

```powershell
npm run build
npx vitest run tests/ui-rail
npx playwright test tests/ui-rail
```
