# 提问刻度

在内容脚本的会话生命周期中，将已有 Shadow Root、会话 ID、共享服务和 AbortSignal 传给 `mountRail`。同一份 `PanelServices` 可以直接传入刻度与目录组件。切换会话时中止旧 signal，挂载会释放订阅、请求、定时器和界面。

```ts
// 从 src/entrypoints/content.ts 接线
import { mountRail } from '../content/ui/rail';

const rail = mountRail(root, conversationId, services, signal);
rail.setPreferences({ side: 'left', hidden: false, theme: 'auto' });
```

- `repository.watchIndex` 提供顺序及纯文本预览。每个 user 条目对应一个可访问的刻度。固定行高与原生滚动条保留完整滚动范围，视口上下各预留两行。
- `navigation.watchReading` 提供实际阅读位置。助手消息或标题归到同一轮最近的提问。先收到阅读位置时，稍后到达的索引会补上对应关系。位置为空或提供者缺少该可选端口时，刻度保持未选中。
- 点击以及 Enter、空格调用 `navigation.locate`。确认跳转后的阅读标记仍由阅读流更新。聚焦刻度后，方向键、Home、End、PageUp、PageDown 可浏览预览，Escape 关闭预览。Tab 可进入换边和隐藏按钮，隐藏后留有恢复按钮。
- 默认靠右并跟随页面或系统明暗模式。第五个参数可以传入初始 `side`、`hidden`、`theme` 及 `onPreferencesChange`。偏好存储由调用方管理。

在仓库根目录执行以下命令可验证本模块。浏览器沿用项目的专用持久 profile 和启动参数。

```powershell
npm run build
npx vitest run tests/ui-rail
npx playwright test tests/ui-rail
```
