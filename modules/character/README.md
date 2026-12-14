# Character 角色模块

在项目根目录执行 `pnpm module:preview`，打开终端显示的本地地址，在「预览模块」中选择 **Character**。同一入口也可以切回 **PersonalTools**。Character 预览使用合成事件和可手动推进的时钟，可切换十种姿态、模拟对话和迟到事件、检查素材回退、调节窗口，以及卸载后重新挂载。

## 修改入口

| 工作 | 文件 |
| --- | --- |
| 替换 PNG 或调整复用和回退 | `assets/whale-maid/` 和 `core/presentation/asset-registry.ts` |
| 调整状态优先级、持续时间和冷却 | `core/character-controller.ts` 和 `core/character-policy.ts` |
| 调整对话、启动和思考阶段 | `core/character-experience.ts` |
| 调整布局、动画和可访问性样式 | `renderer.tsx`、`components/character.css` 和 `components/character-motion.css` |
| 替换呈现方式 | `renderer.tsx` 和 `components/`。保留只读 Snapshot 与 Sprite 外层的注意事件回调 |

实际使用的素材按 Vite 本地资源导入，构建会生成带散列的路径。登记新素材时，补齐 `main-neutral` 回退和加载失败检查。历史原稿保留在素材目录。

## 公开契约

- `contracts.ts` 定义 `CharacterLifeEvent`、`CharacterLifeSource` 和可注入的 `CharacterClock`。
- `index.ts` 提供 `createCharacterSession(clock?)`、语义事件分发以及活动／时间监听绑定。宿主持有 session，并在卸载时调用 `dispose()`。展示组件只接收 `source`。
- `renderer.tsx` 提供 `CharacterPane` 和 `CharacterPortrait`。`display.ts` 提供头像与环境光控件。`manifest.ts` 把 Assistant 内嵌区域登记为 `character.assistant-pane`。
- `business_completed` 代表经业务方确认的持久化结果。规划草案使用规划反馈事件。请求关联仅使用不透明 ID，共情仅使用布尔标记。

## 本地验证

```powershell
pnpm module:check
pnpm typecheck
node --test desktop/verify-character-companion.cjs desktop/verify-character-experience.cjs desktop/verify-character-life.cjs desktop/verify-character-motion.cjs desktop/verify-character-state-lifecycle.cjs desktop/verify-character-browser-clock.cjs desktop/verify-character-event-bridge.cjs modules/character/tests/moment.test.cjs
```

这些测试使用合成事件和测试时钟。浏览器预览验收可运行 `node desktop/e2e-module-preview.cjs`，需要当前环境已提供 Playwright，或用 `PLAYWRIGHT_MODULE` 指向现有 Playwright 模块。脚本使用本地预览端口 5187 和单独的合成档案。
