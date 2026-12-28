# 个人工具 · 重要日与随机抽取

[模型首页](../README.md) · [读写契约（UML 类图）](domain.puml) · [重要日编辑时序](flow.mmd) · [两种抽取入口的活动图](draw.puml)

[personalTools](../../../modules/personal-tools/manifest.ts) 提供两个管理页、两条导航及一张首页卡片。持久化的只有 `milestones` 与 `picker` 两个文档。卡片读取日历和任务，名单管理与抽取共用会话。此处“工具”是应用中的个人工具模块，命令集见 [ToolsCommand](../../../modules/personal-tools/contracts.ts)。

## 重要日卡片如何选出五条

```mermaid
flowchart TD
    A["任务与日程"] --> B["excludeHomeworkCountdownSources 排除作业及其关联块"]
    B --> C["高优先级或标题命中的有效截止任务"]
    B --> D["重要标记或标题命中的未完成日程"]
    C -->|"已代表的任务 ID"| E["排除重复关联与已结束任务对应的日程"]
    D --> E
    F["自定义重要日"] --> G["occurrence 计算一次性或下一次年度日期"]
    C --> H["按来源类型与 ID 去重"]
    E --> H
    G --> H
    H --> I["按剩余日数、高优先级、键名排序取前五项"]
    I --> J["openCountdown 按来源打开详情"]
```

[readLegacyImportantDates](../../../application/composition/legacy-important-dates.ts) 先调用 [excludeHomeworkCountdownSources](../../../modules/tasks/homework.ts)，再映射为只读 `ImportantDatesReader`。任务保留 ID、标题、状态、截止、优先级、课程或项目和关联 ID 等投影。自定义重要日不传备注。卡片由 [ImportantDates](../../../modules/personal-tools/renderer.tsx) 消费，[openCountdown](../../../app/page.tsx) 根据 `kind` 返回任务板、日历详情或指定重要日的编辑器。

[importantDates、occurrence、calendarDays](../../../modules/personal-tools/important-dates.ts) 以北京时间判定今天，纯日期比较日历日，带时刻的截止和日程开始时间会排除已过去的时刻。年度 2 月 29 日在非闰年落在 2 月 28 日。任务和日程用 `scheduledEventId`、`taskId` 两种方向识别关联。两条同名但不同来源的记录可以同时出现。

## 哪些动作会持久化

| 入口 | 命令与约束 | 结果 |
| --- | --- | --- |
| [MilestoneManager](../../../modules/personal-tools/milestone-manager.tsx) | `saveMilestone` 新增或按 ID 编辑，`deleteMilestone` 删除。重要日最多 500 条，名称和备注分别限制为 200、10000 字符，日期做往返校验 | 编辑时留存开始编辑的快照。版本冲突后尝试重读基线，保留输入等待核对 |
| [PickerManager](../../../modules/personal-tools/picker-manager.tsx) | `createPicker`、`renamePicker`、`deletePicker`、`addOption`、`removeOption`、`resetPickers`。最多 200 个项目，手动添加会去重。恢复示例替换所有项目 | 改名维护单独草稿与基线。手动抽取只改会话结果，至少两个候选，90 毫秒一次，共九次。计时器捕获启动时的项目，切换标签会清空展示但不会取消正在运行的计时器 |
| [usePickerSession](../../../modules/personal-tools/picker-session.ts) | 宿主检测到 `document.modelContext.registerTool` 后提供 `draw_random_choice`，用 `checkedDrawOptions` 检查 2–50 项 | 先抽取，有活动项目时提交 `setDrawOptions` 替换候选，成功后展示结果。没有活动项目时只给出抽取结果。结果本身不存入文档 |
| [宿主的备份导入](../../../app/page.tsx) | `importTools` 携带工具数据。[import-backup](../../../desktop/main.cjs) 检查其余数据的版本与资料分类基线，禁止直接替换托管路径和文件 | 桌面将工具补丁与其余可导入数据放入 [PersonalOsStore](../../../desktop/personal-os-store.cjs) 的同一次 `savePatch`。结果未知时停止正常编辑，先重读核对 |

[applyToolsCommand](../../../modules/personal-tools/service.ts) 负责校验和生成受影响键的补丁。读取旧式字符串名单时，`normalizePicker` 把它作为午饭项目并补上另外两个默认项目。

## 快照、冲突与通知

1. [useToolsModel](../../../modules/personal-tools/client.ts) 先订阅再读取，窗口聚焦也会刷新。同端口、同代次内拒绝序号较低的快照。发命令时 `makeToolRequest` 仅携带涉及文档的版本，因此单改名单不会使重要日编辑基线失效。
2. [preload](../../../desktop/preload.cjs) 通过 `qishi:personal-tools:read / execute / import-backup` 进入 [handlePersonalTools](../../../desktop/main.cjs)。主进程检查发送窗口和主框架，通过同一写队列调度。旧 `saveState` 混入工具键时整个请求被拒绝。
3. [createPersonalToolsAuthority](../../../desktop/personal-tools-bridge.cjs) 为本次运行生成代次，版本由各键计数与原始文档摘要组成。进程内最多保留 64 条成功回执，相同编号和内容复用结果，同号异内容拒绝。事务内对照受影响键的版本后执行命令，实际变更才递增序号并在提交后发 `changed`。通知只含代次、序号和键，订阅方重新读取。
4. 无效输入交给表单修改，版本冲突须刷新核对。IPC 异常时客户端尝试刷新并报 `OUTCOME_UNKNOWN`，不盲目再次执行原命令。重启后旧代次被拒绝。

浏览器使用 [browserToolsPort](../../../application/composition/personal-tools-session.ts) 和 [createLocalToolsPort](../../../modules/personal-tools/local-port.ts)。本地队列串行执行，支持 Web Locks 时再跨标签串行。通过 `storage` 事件通知，写入 `qishi-milestones` 和 `qishi-picker`。多键失败时尝试逐键还原，浏览器没有桌面 SQLite 的事务保证。

## 验证入口

运行 `pnpm module:personal-tools:test` 查看 [命令、回执、原子导入与冲突验证](../../../desktop/verify-personal-tools.cjs)。桌面交互见 [e2e-personal-tools](../../../desktop/e2e-personal-tools.cjs)，排序和日期规则见 [verify-home-health](../../../desktop/verify-home-health.cjs)，作业分流见 [verify-homework-deadlines](../../../desktop/verify-homework-deadlines.cjs)。
