# 宿主与 Dashboard

[模型首页](../README.md) · [装配类图](domain.puml) · [桌面首次载入时序](flow.mmd) · [进程部署](../runtime/README.md)

## 一次注册与两种挂载方式

[模块表](../../../application/module-registry.ts) 显式导入 11 份 manifest。`manifests` 合并内置模块与当前为空的 `standaloneModules`。下图实线表示运行时组合，虚线表示规划事实读取。页面的业务交互不等同于模块声明中的依赖。

```mermaid
flowchart TB
  R["module-registry.ts · manifests"] --> V["validateRegistry · 入口与依赖检查"]
  V --> B["bindModuleSlot · 按需加载"]
  B --> H["Home · app/page.tsx"]
  E["直接导入的页面、组件和 Hook"] --> H
  R -.-> F["registeredPlanningFacts · 两个只读事实声明"]
  F -.-> P["规划上下文"]
  H --> D["日视图 · 卡片与今日安排"]
  H --> W["周视图 · 课程和事件"]
  H --> X["独立视图、弹窗与设置"]
```

| 注册 ID | 页面 ID | 当前接入点 | optional |
|---|---|---|---|
| personal-tools | personal-tools.milestones.manage、personal-tools.picker.manage | MilestoneManager、PickerManager、ImportantDatesSlot | 无 |
| character | character.assistant-pane | CharacterPane | 无 |
| calendar | calendar.week | CalendarWeek | 无 |
| tasks | tasks.board | TaskBoard | calendar |
| knowledge | knowledge.library | KnowledgeSettings，资料库与设置共用 | calendar、tasks |
| fitness | fitness.training | HealthPanel | calendar |
| nutrition | nutrition.meals | NutritionDialog | fitness |
| assistant | assistant.view | Home 直接使用 ChatLog | knowledge |
| preferences | preferences.view | Home 直接使用 MemorySettings | 无 |
| suggestions | suggestions.view | Home 直接使用 SuggestionCenter | 无 |
| focus-review | focus-review.view | Home 直接使用 DailyReviewPanel | 无 |

- `personal-tools.important-dates.manage` 指向 `personal-tools.milestones.manage`，`personal-tools.picker.open` 指向 `personal-tools.picker.manage`。两项由 [个人工具声明](../../../modules/personal-tools/manifest.ts) 提供，导航标签与目标页面各有独立 ID。
- [组合根](../../../application/composition/renderer.ts) 对表中前七项绑定槽位。[Home](../../../app/page.tsx) 直接导入后四项的页面组件，这些入口不经过槽位的错误边界。前七项中的日历、任务、资料库、健身和营养也有额外组件或 Hook 由 Home 直接导入。所有内置 `requires` 均为空，`contractVersion` 均为 1。
- [validateRegistry](../../../application/renderer-shell/registry.ts) 分别检查模块 ID 与全局入口 ID，导航目标必须属于本模块。重复、目标缺失或循环依赖会抛错。版本不匹配或缺必需依赖会得到不可用状态，缺可选依赖记录在 `missingOptional`。
- [bindModuleSlot](../../../application/renderer-shell/module-slot.tsx) 在不可用时显示原因，可用时由 `lazy` 和 `Suspense` 负责加载，`ModuleBoundary` 显示失败提示。卸载时订阅由挂载组件自行清理。`standaloneEntries` 只将导航映射到自身页面，按 `module/<page.id>` 生成路由。
- [bindPlanningFacts](../../../shared/contracts/planning-facts.ts) 拒绝重复 ID、重复上下文、非 read 权限及无效查询。`calendar.facts` 与 `tasks.facts` 标识读取范围，最终由同一个回调读取。它们与传给模型的知识库函数分属两套契约。

## 首页数据如何汇合

| 区域 | 数据与交互 | 对应入口 |
|---|---|---|
| 日期、时间线与课程 | Home 将当前周、选中日期、课程、节假日批注和自定义事件传给视图。点击事项可进入详情或专注 | [周课表](../../../modules/calendar/manifest.ts) · [专注](../focus-review/README.md) |
| 重要日 | `countdownSource` 与时钟传给 `personal-tools.important-dates`，打开详情或进入管理页 | [工具会话](../../../application/composition/personal-tools-session.ts) |
| 训练、饮食 | `DailyHealthCard` 接受 `healthSummary`、每周频率和操作回调。记录入口分别交给训练页和餐次弹窗 | [训练](../fitness/README.md) · [饮食](../nutrition/README.md) |
| 作业截止 | `HomeworkDeadlinesCard` 按摘要展示作业。打开任务按 ID 定位，完成操作回到任务写入链 | [卡片](../../../app/homework-deadlines-card.tsx) · [摘要](../../../lib/homework-deadlines.ts) |
| 角色与建议 | `useCharacter` 组合角色状态，`SuggestionPreview` 读取主动建议，用户可打开建议中心 | [角色装配](../../../application/composition/use-character.ts) · [主动建议](../suggestions/README.md) |
| 扩展卡片与摘要 | 日视图遍历独立模块的 cards。可用的 context 只把摘要放进可编辑草稿，当前独立列表为空 | [公开契约](../../../shared/contracts/renderer-module.ts) |

首页还负责弹窗互斥、任务筛选、资料库模式、聊天草稿和主题入口。只有个人工具声明了内置 Dashboard 卡片，训练与作业卡片由 Home 手工组合。开发预览用 [DashboardPreview](../../../tooling/module-dev/preview.tsx) 的合成端口，无法据此推断桌面存储已提交。 槽位按需挂载不保证产出独立的打包文件，详见 [桌面构建](../runtime/README.md)。

## 装载和保存

[desktop/renderer.tsx](../../../desktop/renderer.tsx) 挂载 `Home`。桌面端 `hydrate` 读取代次、日程版本、聊天与健康基线，捕获当日计划并读取个人工具快照、草案和开机启动状态。无桥接时从 `localStorage` 恢复，先处理上轮遗留的 `qishi-calendar-commit`。`hydrated`、导入锁和 `saveQueue` 约束保存时机。

浏览器通过 [persistSnapshot 所用的存储映射](../../../lib/persistence.ts) 逐键持久化，缺少桌面文件与数据库服务。桌面端仍使用本地键保存聊天草稿、筛选和展示选择。跨域提交的具体基线和未知结果见 [写入工作流](../workflows/README.md)。

## 对照测试

[verify-module-host](../../../desktop/verify-module-host.cjs) 覆盖注册和组合，[verify-ui-theme](../../../desktop/verify-ui-theme.cjs) 覆盖主题，[e2e-module-preview](../../../desktop/e2e-module-preview.cjs) 覆盖预览。`pnpm module:dashboard:test` 只运行前者和个人工具回归。
