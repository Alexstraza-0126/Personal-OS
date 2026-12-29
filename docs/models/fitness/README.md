# 健身 · 计划、排期与实绩

[模型首页](../README.md) · [训练对象关系（UML 类图）](domain.puml) · [桌面排期时序](flow.mmd) · [日历反向同步活动图](reconcile.puml)

[fitness.training](../../../modules/fitness/manifest.ts) 把 [HealthPanel](../../../modules/fitness/health-panel.tsx) 注册为页面。日历是可选依赖。[宿主](../../../app/page.tsx) 从侧栏、日视图的 `DailyHealthCard` 或关联日程详情进入，传入日期、可用时段计算所需的占用块、训练、餐次投影、目标、偏好和身体资料投影。模块用回调提交，不直接操作数据库。

## 同一个 ID 如何从计划变为实绩

下图表示训练面板的业务状态，省略表单编辑与网络等待。实绩按 ID 更新。[WorkoutRecordEditor](../../../modules/fitness/workout-record-editor.tsx) 可以新建独立实绩，也可选择未完成的既有计划，复用其 ID 和日程引用。[WorkoutHistory](../../../modules/fitness/workout-history.tsx) 按日期筛选实绩，同日多次训练共用一份饮食汇总。

```mermaid
stateDiagram-v2
    state "计划 planned" as Plan
    state "跳过 skipped" as Skip
    state "部分完成 partial" as Partial
    state "全部完成 completed" as Done
    state "删除时检查 plannedSession" as Restore
    [*] --> Plan : 新建并保存计划
    Plan --> Skip : 反馈 0%
    Skip --> Done : 补录时选择该计划
    Plan --> Partial : 反馈 50% 或 75%
    Plan --> Done : 反馈 100%
    [*] --> Done : 直接补录完成记录
    Partial --> Restore : 删除实绩
    Done --> Restore : 删除实绩
    Restore --> Plan : 原计划为待训练
    Restore --> Skip : 原记录为跳过
    Restore --> [*] : 没有原计划快照
```

- [finishWorkout 与 workoutStatus](../../../modules/fitness/health.ts) 将完成度映射到四种状态，旧记录没有 `status` 时才用 `completed` 推断。面板的 `complete` 对部分完成和全部完成调用 `onRecordSave`，跳过走 `onSave(value, false)`。两条路径对日历的影响不同。
- [saveWorkoutRecord、deleteWorkoutRecord、workoutHistory](../../../modules/fitness/workout-records.ts) 校验实际时间不能晚于当前时间，实际时长须大于零。首次覆盖非实绩时留一层 `plannedSession`，再次更新沿用快照。删除时恢复该快照或移除记录。历史只收完成和部分完成，按 ID 去重，按日期和时间倒序，近七日合计含当天。
- [readWorkoutDraft 与 writeWorkoutDraft](../../../modules/fitness/workout-draft.ts) 用本地键 `qishi-workout-draft-v1` 暂存草稿。版本不符、超过 30 天、指定 ID 不匹配或解析异常时回到已保存记录。等于基线时清除暂存。草稿不参与历史统计。

## 写入选择与反向关联

| 操作 | 宿主回调及命令 | 落点与约束 |
| --- | --- | --- |
| 仅改训练偏好、恢复或建议 | `onHealth → updateHealthData`，`fitness` | `documents.health`。偏好或恢复引用改变时移除当天建议 |
| 无关联日程且不排期 | `onSave → saveHealthWorkout`，`fitness` | `workouts` 和 `health`，移除该训练日期的旧建议 |
| 新增排期、更新排期或保存仍关联日程的计划 | `onSave → saveHealthWorkout`，`training` | `events`、`workouts`、`health` 一次提交。只要存在关联事件，即使 `place=false` 仍可能走此路 |
| 记录、修改或删除实绩 | `onRecordSave / onRecordDelete → persistCompletionPatch`，`fitness` | 只交 `workouts`。实绩保存本身不勾选日历 |
| 从日历编辑或删除训练日程 | `calendar` 或其他调用 `replaceBlocks` 的日程写入 | 只在关联变化时同步训练。完成、部分完成和带 `recordKind=actual` 的历史不随改期移动。删除事件会解除关联 |

[prepareTraining](../../../modules/fitness/schedule.ts) 规范化并校验记录。固定日程禁止改标题或时间，已关联且改了时间须显式更新日程。新排期或改期经 [validateWorkoutPlacement](../../../modules/fitness/training-coach.ts) 检查 12–120 分钟和剩余窗口。未改时段的旧排期跳过该窗口检查。[availableWindows](../../../modules/fitness/health.ts) 以北京时间 07:00–22:00 为界，过滤已完成块和自身，由其他占用向两端各扩 10 分钟。返回的事件把 `completed` 设为训练状态是否已离开 `planned`，这条规则仅作用于走 `prepareTraining` 的保存。

[桌面联合保存流程](../workflows/README.md) 中，[commitAgenda](../../../application/composition/agenda.ts) 发送完整写集，[createAgendaOwner](../../../application/workflows/main/agenda-owner.cjs) 校验代次、命令时效与字段范围。[PersonalOsStore.savePatch](../../../desktop/personal-os-store.cjs) 在事务中检查日历版本和涉及的健康文档指纹，调用 [assertFitnessWrite](../../../modules/fitness/main.cjs)，校验事件并写入 `calendar_blocks` 和 `documents`。表中的 `documents.health` 等指文档键。日历块实际变更才因此增加日历修订号。

正常拒绝时面板不确认新值。若 IPC 结果未知，宿主的 `persistCore` 先锁住待核对状态，重读同代档案，逐键比较所提交内容。全部一致才清除锁并接收最新版本，无法确认时不自动重放。浏览器使用 `persistSnapshot`，不具备上述 SQLite 事务。

## 建议、日志与下游

[训练教练](../../../modules/fitness/training-coach.ts) 先计算本地候选。已有计划或实绩、恢复状态差或已达本周频次时，`fallbackTraining` 不再排入新训练。找不到偏好时长的窗口时，依次尝试精简和最低模式。使用模型时，`buildTrainingCoachContext` 只传未来七个日历日内的占用时段和类别，省略日程标题、备注和参与者，另传偏好、近期训练及今日汇总。`parseRecommendation` 校验当天时段和动作范围，目标重量来自本地 `progression`。模型失败时返回本地候选并附原因。

面板的 `generate` 在结果返回时检查请求代次、健康、训练和占用块引用。有效建议会尝试将理由和来源保存到 `health.advice`，最多 100 条。此时没有创建日程，用户采用并排期后才进入上面的联合写入。

| 入口 | 处理及消费方 |
| --- | --- |
| [recoveryState、progression、switchWorkoutMode](../../../modules/fitness/health.ts) | 恢复取自自评与近期负荷，进阶参考同名动作实际组次。完整、精简和最低模式保留原计划，已有组次时禁止切换 |
| [recommendTraining、interpretTrainingLog](../../../modules/fitness/training-coach.ts) | 模型建议需请求端口和 `shareHealth`，否则走本地规则。面板解析日志前先保存原文，只在授权时传入请求端口。异步返回时检查请求代次和原文，先预览供核对 |
| [dailyHealth、trainingDaySummary](../../../modules/fitness/health.ts) | 按日期筛选训练，把 [TrainingDay](../../../shared/contracts/training-day.ts) 传给 [营养模块](../nutrition/README.md)。当天最早的待训练计划按开始时间选取，距计划分钟数可为负值。日卡另读本周完成次数、恢复与最近建议 |
| [nutritionTrainingContext](../../../modules/fitness/workout-records.ts) | 从近七天实绩生成文字摘要，供饮食页“问 AI”组装可编辑草稿。与教练建议请求的授权路径独立 |

## 验证入口

运行 `pnpm module:fitness:test`。从 [训练规则](../../../desktop/verify-health.cjs)、[今日健康与实绩](../../../desktop/verify-home-health.cjs) 和 [训练排期事务回滚](../../../desktop/verify-agenda-owner.cjs) 对照上述路径。桌面交互见 [e2e-health-m7](../../../desktop/e2e-health-m7.cjs)。
