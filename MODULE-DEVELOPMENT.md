# Personal OS 协作开发

支持 Node.js `>=24.21.0 <25`，推荐与 Windows CI 一致的 Node.js 24.21.0 和 pnpm 12.11.2。预览前运行 `node --version` 和 `pnpm --version` 核对版本。如需安装 pnpm，运行 `npm install --global pnpm@12.11.2`。

在完整源码根目录运行 `pnpm install --frozen-lockfile`，再运行 `pnpm module:preview`。通过下表打开预览。并行运行时可指定 `pnpm module:preview --port 5211`，同时调整链接端口。预览使用合成数据，按场景切换失败、冲突或空态。需要真实文件解析时运行 Knowledge 测试。

| 目录与说明 | 修改范围 | 合成页面 | 独立验证 |
|---|---|---|---|
| [personal-tools](modules/personal-tools/README.md) | 重要日和随机抽取 | [预览](http://127.0.0.1:5186/?module=personal-tools) | `pnpm module:personal-tools:test` |
| [character](modules/character/README.md) | 角色状态、素材与动画 | [预览](http://127.0.0.1:5186/?module=character) | `pnpm module:character:test` |
| [calendar](modules/calendar/README.md) | 日程、课程及导入 | [预览](http://127.0.0.1:5186/?module=calendar) | `pnpm module:calendar:test` |
| [tasks](modules/tasks/README.md) | 任务板及来源 | [预览](http://127.0.0.1:5186/?module=tasks) | `pnpm module:tasks:test` |
| [knowledge](modules/knowledge/README.md) | 检索、引用与托管资料 | [预览](http://127.0.0.1:5186/?module=knowledge) | `pnpm module:knowledge:test` |
| [fitness](modules/fitness/README.md) | 计划、实绩及训练排期 | [预览](http://127.0.0.1:5186/?module=fitness) | `pnpm module:fitness:test` |
| [nutrition](modules/nutrition/README.md) | 身体资料、饮食与目标 | [预览](http://127.0.0.1:5186/?module=nutrition) | `pnpm module:nutrition:test` |
| [assistant](modules/assistant/README.md) | 对话、草案与确认 | [预览](http://127.0.0.1:5186/?module=assistant) | `pnpm module:assistant:test` |
| [preferences](modules/preferences/README.md) | 偏好与记忆授权 | [预览](http://127.0.0.1:5186/?module=preferences) | `pnpm module:preferences:test` |
| [suggestions](modules/suggestions/README.md) | 主动建议与风险 | [预览](http://127.0.0.1:5186/?module=suggestions) | `pnpm module:suggestions:test` |
| [focus-review](modules/focus-review/README.md) | 专注计时与复盘 | [预览](http://127.0.0.1:5186/?module=focus-review) | `pnpm module:focus-review:test` |
| [宿主](application/composition/renderer.ts) | 卡片组合与空状态 | [预览](http://127.0.0.1:5186/?module=dashboard) | `pnpm module:dashboard:test` |

[模块模型与场景索引](docs/models/README.md)可用于追踪从页面、IPC 到数据写入的完整路径。

## 修改已有模块

先读模块 README 和 manifest.ts。通过 index、renderer 或 main 的现有公开导出协作。页面和卡片在 application/composition/renderer.ts 组合。预览入口及合成端口在 tooling/module-dev 下，Dashboard 示例在 preview.tsx 的 DashboardPreview。Node 测试放在模块 tests/ 下。保持 Renderer 和 Main 分离。

修改前先确定写入所有者。训练和排期、任务和日程等共同写入沿用 application/workflows 的单次事务。保留草稿和基线，冲突时重读核对。未知提交结果先查事实。确认成功后再通知角色和刷新卡片。独立开发使用合成档案，避免启动默认桌面档案。

## 添加自包含页面

下面的最小示例放在 modules/example/manifest.tsx。它只在当前页面保存合成计数，卡片和摘要在打开时读取。实际业务需要为变化中的读模型增加订阅和卸载清理。

```tsx
import { useState } from 'react';
import type { StandaloneModule } from '../../shared/contracts/renderer-module';

let count = 0;
function Page() {
  const [value, setValue] = useState(count);
  return <button onClick={() => setValue(++count)}>已读 {value} 页</button>;
}
const summary = () => '已读 ' + count + ' 页';
export const example: StandaloneModule = {
  id: 'example', standalone: true, contractVersion: 1, requires: [], optional: [],
  pages: [{ id: 'example.page', title: '计数', load: async () => ({ default: Page }) }],
  navigation: [{ id: 'example.nav', title: '计数', label: '计数', target: 'example.page' }],
  dashboardCards: [{ id: 'example.card', title: '统计',
    load: async () => ({ default: () => <p>{summary()}</p> }) }],
  context: { title: '引用计数', readSummary: async () => summary() },
};
```

在 application/module-registry.ts 导入 example 并加入 standaloneModules 数组。打开 `/?module=example` 测试首个页面，切换 Dashboard 查看卡片。摘要按钮把文本加入可编辑的对话草稿，由用户决定发送。新增 Main 服务时另行登记具名 IPC、权限与两份打包清单。

提交评审前运行本模块命令、`pnpm module:check`、`pnpm typecheck` 和 `pnpm test`。在隔离源码副本运行 `pnpm desktop:renderer`。共享契约变动要列出消费者，附上失败场景、回滚方法和首次测试结果。合并前检查未跟踪源码，排除真实档案、密钥、work、构建输出及本机配置。

提交前请阅读[协作审核指南](REVIEW.md)，核对风险、依赖和公共文件重叠。
