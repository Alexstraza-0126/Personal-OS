# 专注会话与每日复盘

[模型首页](../README.md) · [存储和领域类图](domain.puml) · [计划快照与复盘时序](flow.mmd)

[清单](../../../modules/focus-review/manifest.ts) 注册 `focus-review.view`。[宿主](../../../app/page.tsx) 还把番茄钟作为独立对话框挂在页面中，只把当前聚焦的个人日程及其可选任务 ID 传给计时器。课后小结是 [Calendar 的课程记录](../calendar/README.md)，每日复盘是个人库中另存的统计版本。

## 执行记录的生命周期

```mermaid
stateDiagram-v2
    [*] --> running : start 建会话并开启第一段
    running --> paused : pause 关闭当前段
    paused --> running : resume 追加新段
    running --> completed : finish 结算
    paused --> completed : finish 保留已有秒数
    running --> cancelled : cancel 并关闭当前段
    paused --> cancelled : cancel
    running --> interrupted : 重开库时未闭合段计零秒
    paused --> interrupted : 重开库时保留已结算段
```

- [`useFocusTimer`](../../../modules/focus-review/focus-timer.tsx) 用 `performance.now()` 和截止点计算倒计时，每 250 毫秒及窗口重新获得焦点时刷新。可选 25、45、60 分钟。切换时长或重置会尝试取消原会话。纯浏览器只保留计时界面，生成复盘需要桌面端口。
- 桌面启动、暂停、恢复和重置先等待 [`recordActivity`](../../../desktop/preload.cjs) 返回。失败时保留当前界面状态并提示。归零时先停止显示并清除本地会话引用，随后分别请求 `finish` 和系统通知，两者可能独立失败。看到完成通知无法证明执行记录已入库。
- [`FocusReviewStore.recordSession`](../../../modules/focus-review/main.cjs) 在事务内使用主进程时间，`start` 对同 ID 已存在的请求直接返回，创建新记录前检查是否已有运行中会话。引用不存在时任务或日程 ID 置空。关闭一段按经过的整秒数累计且下限为零。恢复会复用会话、追加片段。结束不会修改日程或任务完成状态。
- [`PersonalOsStore.open`](../../../desktop/personal-os-store.cjs) 将遗留开放片段的结束时间设为开始时间，再把运行或暂停会话标成 `interrupted`。删除任务或日程时外键置空，执行记录仍保留。删除会话会级联删除所属片段。

## 复盘数字从哪里来

[宿主启动及换日逻辑](../../../app/page.tsx) 调用 `captureDailyPlan`。同一上海日期只采一次，保留日程块 ID、任务 ID、开始和结束时间。[`PersonalOsStore.focusReview`](../../../desktop/personal-os-store.cjs) 给模块注入按日相交的个人日程块和[任务](../tasks/README.md)完成计数。这里没有将课表按教学周展开为计划块。

| [DailyReviewFacts](../../../lib/personal-os-model.ts) | [factsForDay 的实际计算口径](../../../modules/focus-review/main.cjs) |
| --- | --- |
| `scheduledBlocks`、`planSource` | 首次快照的块数。没有快照便用当前块重建，来源记为 `reconstructed`，采集时间为空。 |
| `completedBlocks`、`addedBlocks` | 前者是当前块中属于计划、标记完成且非休息的数量。后者是当前块中 ID 未出现在计划中的数量。 |
| `focusSeconds` | 仅累计 `completed` 和 `interrupted` 会话的闭合片段。逐段与上海当日的半开区间取交集后向下取整。无须关联任务或日程，已取消会话不计入。 |
| `missingExecutionData` | 统计当前已完成日程中，在以上两类会话里找不到同一 `block_id` 的数量。关联判断不要求片段在该日产生正秒数，也没有排除休息块。 |
| `confirmedTasks` | 统计状态为 `done` 且 `completedAt.slice(0, 10)` 等于目标日期的任务。任务完成时使用 UTC ISO 字符串，上海凌晨可能与按上海日界截取的专注秒数归到不同日期。 |

## 手动生成与自动补录

[`DailyReviewPanel.generate`](../../../modules/focus-review/daily-review-panel.tsx) 先预览，再构造本地摘要。有可用 AI 配置时发送统计事实请求叙述，解析失败沿用本地摘要。保存端 `reviewDay` 另开事务重算事实，分配该日最大版本加一并追加记录。两次读取之间若日程被改动，叙述与保存事实可能取自不同时间点。历史视图默认读取最近 30 个版本。

[主进程 `generateDueDailyReviews`](../../../desktop/main.cjs) 在主窗口创建后约 5 秒和之后每 15 分钟触发检查。按上海时间检查昨天，21:30 起也检查今天。若最近 100 条已有该日复盘，或计划数、新增数、专注秒数均为零，则跳过。自动路径使用本地摘要。

## 验证入口

运行 `pnpm module:focus-review:test`。[个人库回归](../../../desktop/verify-personal-os.cjs) 用合成会话先专注 10 分钟、暂停 5 分钟、再专注 15 分钟，断言累计 1500 秒。另一会话记录 60 秒并暂停，重开后断言标记为中断，当日合计 1560 秒。
