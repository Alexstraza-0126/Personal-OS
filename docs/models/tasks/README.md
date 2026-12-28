# 任务板、任务来源与排期

[模型首页](../README.md) · [领域类图](domain.puml) · [资料作业转任务时序](flow.mmd) · [任务排期确认](../calendar/proposal.mmd)

[清单](../../../modules/tasks/manifest.ts) 注册 `tasks.board`、只读的 `tasks.facts` 和可选的 Calendar 依赖。[`TaskBoard`](../../../modules/tasks/components/TaskBoard.tsx) 消费任务列表、简化的日程引用、课程目录和来源端口。任务记录要做什么、何时截止，[日程](../calendar/README.md)记录何时执行，[专注](../focus-review/README.md)记录实际投入。完成其中一项不会自动完成另外两项。

## 任务板中的状态操作

```mermaid
stateDiagram-v2
    [*] --> inbox : 新建任务
    inbox --> in_progress : 接取
    ready --> in_progress : 接取
    scheduled --> in_progress : 接取旧任务
    blocked --> in_progress : 接取
    scheduled --> inbox : 删除关联日程
    in_progress --> done : 完成并记录 completedAt
    done --> in_progress : 重新接取并清除 completedAt
```

图中仅画任务板常规操作和删除日程触发的兼容转换。[状态类型](../../../lib/personal-os-model.ts) 还包含 `cancelled`，[`StudyTask`](../../../modules/tasks/domain.d.mts) 额外接受历史值 `scheduled`。[筛选器](../../../modules/tasks/components/task-board-filter.ts) 将 `inbox`、`ready`、`scheduled` 和 `blocked` 归入待接取，未完成再加 `in_progress`，已取消只在全部中显示。首页截止卡和对话可用 [`changeTaskCompletion`](../../../modules/tasks/edits.ts) 的 `completeOnly` 跳过接取直接完成。此时已完成返回空操作，已取消则报错。

## 创建与修改的五个入口

| 来源 | 实际校验与提交 |
| --- | --- |
| 任务板 | [`normalizeTaskDraft`](../../../modules/tasks/domain.mjs) 校验标题、优先级、带时区的截止时间与 1–1440 分钟的可选估时。[`saveQuestTask`](../../../app/page.tsx) 重读任务，新增作业时检查重复，`saveTask` 按 ID 替换或追加。 |
| 聊天登记或修改 | [`taskDuplicates` 和 `resolveTaskReference`](../../../modules/assistant/planning/service/task-capture.ts) 识别相似标题和目标。宿主 `confirmTaskCapture` 复读原任务，变化时停止编辑。新建时若只有一个相似项且标题、截止时刻与适用的课程条件均匹配，可直接复用。另建前重核相似项列表。 |
| 课后小结 | 宿主 `savePostClassReview` 以课程 ID 和 `todayIso` 替换该日小结，按非空行追加任务，来源为课程名。两份数据经 `review` 范围一次提交。当前日期取保存当天，未从被点选的历史课次取得。 |
| 资料作业 | [`prepareAssignmentTask`](../../../modules/knowledge/main/knowledge-manager.ts) 准备已确认的作业区域和引用。[主进程](../../../desktop/main.cjs) 允许用户在草稿中改标题、备注、截止时间和优先级。`withAssignmentTaskSource` 在知识库队列里重新验证来源并同步回调个人库。任务的来源字段仅带定位元数据，无原文副本或文件路径。该流程复用[知识库](../knowledge/README.md)的当前引用，不建立跨库事务。 |
| 新建并排期 | [`readNewTaskGoal`](../../../modules/tasks/domain.mjs) 可识别显式新建且安排的目标。[`createProposal`](../../../desktop/personal-os-store.cjs) 将 `newTask` 暂存在草案中。用户确认后 `applyProposal` 在同一事务内写入任务和一个普通日程块，任何一步失败均回滚。 |

## 持久化、排期与来源失效

- **普通保存**　宿主 `commitQuestTasks` 通过 [`commitAgenda`](../../../application/composition/agenda.ts) 发出 `tasks` 命令，[所有者](../../../application/workflows/main/agenda-owner.cjs) 校验档案代次、命令期限、日程版本与原任务集合。`replaceTasks` 更新变化行的 `revision`。只改任务字段不会自动增加日程版本，因此基线校验不能只看 `calendarRevision`。完成动作经保存确认后才调用 `characterReaction.taskCommitted`。若 IPC 结果未知，`persistCore` 会阻止后续提交，用户需重开核对。
- **已有任务排期**　`scheduleStudyTask` 在桌面端准备聊天输入。带任务的草案只允许一个普通 `upsert`。确认时任务必须存在，未完成、未取消、未受阻且没有已关联日程，结束时间不能晚于截止时刻。新关联写到日程的 `taskId`。[`listModels`](../../../desktop/personal-os-store.cjs) 在块上缺失该字段时，仅当唯一任务的旧 `scheduledEventId` 指向该块才回填投影，并把 `scheduled` 投影为 `ready`。
- **删除**　删除任务时 `replaceTasks` 清空匹配日程的 `task_id` 与载荷中的 `taskId`，保留日程并在发生解链时提升日程版本。反向删除日程时宿主调用 [`unlinkRemovedSchedule`](../../../modules/tasks/edits.ts) 清理任务的旧指针，随 `calendar` 命令提交。
- **回看作业**　[`TaskKnowledgeSource` 组件](../../../modules/tasks/components/TaskKnowledgeSource.tsx) 按任务 ID 请求解析或打开。[来源解析器](../../../modules/knowledge/main/tasks/assignment-task-source.ts) 检查区域确认状态、文件、页码、解析版本、指纹和引用一致性。失效时返回原因，既有任务仍独立保留。来源去重键是 `fileHash + sectionFingerprint`，与聊天的标题判重独立。

## 只读消费者与验证

[`listTasks`](../../../modules/tasks/read.ts) 按 ID、状态和截止上界筛选并返回版本。[作业截止摘要](../../../modules/tasks/homework.ts) 识别资料作业、来源为“课程作业”或标题匹配作业关键词的记录。排除已完成、已取消、无有效截止时间或超过 7 天的项，按逾期、72 小时内和其余 7 天内分组。[重要日组合器](../../../application/composition/legacy-important-dates.ts) 先排除作业及关联日程。任务也是[主动建议](../suggestions/README.md)和[日复盘](../focus-review/README.md)的事实来源。

运行 `pnpm module:tasks:test`。可查[任务板状态](../../../desktop/verify-task-quest.cjs)、[聊天登记](../../../desktop/verify-task-capture.cjs)、[作业截止](../../../desktop/verify-homework-deadlines.cjs)、[来源和重复确认](../../../desktop/verify-knowledge-task.cjs)及[任务排期](../../../desktop/verify-task-t4.cjs)。
