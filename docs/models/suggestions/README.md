# 主动建议、授权与规划交接

[模型首页](../README.md) · [建议与去重记录类图](domain.puml) · [检查时序](flow.mmd) · [开始处理时序](prepare.mmd)

[清单](../../../modules/suggestions/manifest.ts) 注册 `suggestions.view`。[建议中心](../../../modules/suggestions/SuggestionCenter.tsx) 在打开时读取快照，用户主动执行检查才运行检测器。重新载入会处理过期与稍后提醒。首页 [SuggestionPreview](../../../modules/suggestions/SuggestionPreview.tsx) 读取现有建议，不启动新的检测。建议只产生可编辑的规划输入，不直接改写[任务](../tasks/README.md)或[日程](../calendar/README.md)。

## 两类检测分别需要哪些事实

[主进程](../../../desktop/main.cjs) 的 `getProactiveExperience` 复用个人库连接，通过 `handleProactive` 串行处理 `snapshot`、`check`、`refresh`、`policy`、`ignore`、`snooze` 和 `prepare`。默认总开关和场景开关均关闭。[授权界面](../../../modules/suggestions/ProactiveSettings.tsx) 对应任务截止、每日规划两个场景。类型中虽有 `goal_review`，当前体验入口拒绝授权和规划交接。

| 场景 | 输入与候选条件 | 去重与到期 |
| --- | --- | --- |
| [任务风险](../../../modules/suggestions/task-risk/task-risk-detector.ts) | [任务查询](../../../modules/tasks/main.ts) 读取未结束任务并带回已有待处理或稍后提醒所引用的任务。[日程查询](../../../modules/calendar/main.ts) 按 `calendar_blocks.task_id` 取关联块 ID。排除已完成、已取消、无截止、已有排期、已到期及距离截止超过 48 小时的任务。 | 主题按任务 ID 区分，周期取规范化的截止时刻。按截止时刻、任务 ID 排序，截止即到期。[生成服务](../../../modules/suggestions/task-risk/task-risk-suggestion-service.ts) 只对本次读到且重新核验过的任务撤销失去依据的风险建议，未读到的记录不能据此判失效。 |
| [每日规划邀请](../../../modules/suggestions/daily-planning/daily-planning-detector.ts) | [日界和统计](../../../modules/suggestions/daily-planning/daily-planning-validation.ts) 采用上海时间。统计未完成任务、当天相交的日程和未来 48 小时内临期任务。日程上下文含课程展开和假期数据，统计按区间相交判断。无有效理由时返回 `no_value`。 | 主题固定为 `daily-planning`，周期为当地日期，次日零点到期。跨日后仍需通过主题冷却检查。 |

[事实读取器](../../../modules/suggestions/main/experience-reader.ts) 在一个只读用途的事务内只取已授权场景的数据。每组任务超过 100 条、当日日程超过 1000 条、课程超过 500 条、缺少课程文档或有效假期标注超过 1000 条，均会中止相应读取。两个场景要求完整、有版本、来自桌面且距检测时刻不超过 15 分钟的事实。超限与缺失不会被解释为没有待办。

## 建议状态与可见性

```mermaid
stateDiagram-v2
    [*] --> new : 创建
    new --> snoozed : 稍后处理
    snoozed --> new : 重新载入且时间与事实均通过
    new --> dismissed : 忽略
    snoozed --> dismissed : 忽略
    new --> accepted : 复核成功并准备输入
    new --> expired : 到期或依据失效
    snoozed --> expired : 到期或依据失效
    accepted --> expired : 到期清理
    dismissed --> expired : 到期清理
```

上图对应 [`createSuggestionService` 的状态表](../../../modules/suggestions/suggestion-service.ts)。[展示层](../../../modules/suggestions/experience/experience-presentation.ts) 即使尚未改写存储，也会将到期建议显示为已失效。可见列表优先任务风险，同类按到期时间和 ID 排序。[首页](../../../modules/suggestions/experience/home-preview.ts) 只取前两条并保留总数。中心检查成功且有新记录时才发出角色反馈。

- **稍后处理**　提醒时刻必须晚于当前时刻、早于有效期。到时后需执行 [`refresh`](../../../modules/suggestions/experience/experience-service.ts)，同时满足授权、主题冷却和事实重验才可恢复为 `new`。[默认冷却](../../../modules/suggestions/suggestion-validation.ts) 为 1440 分钟。当天到期的每日邀请若按默认策略延后，可能在恢复前先到期。
- **开始处理**　宿主 [`beforePrepareSuggestion`](../../../app/page.tsx) 等待保存队列。主进程拒绝在存在未过期、未确认方案时另开规划。`preparePlanning` 必须重新读事实，风险建议要求同一任务和截止时刻仍满足规则，每日邀请要求仍是当天且有未完成任务或日程。成功后标记 `accepted`，宿主 `onPrepareSuggestion` 把提示放进[助手](../assistant/README.md)输入框。发送和确认日程仍由用户决定。

## 版本、容量与部分成功

1. [`createSuggestionCheckService`](../../../modules/suggestions/check-service.ts) 检查操作确认、快照代次和版本。读取时若系统时钟回拨或跨过上海午夜则停止。一次检查使用同一检测时间，写入前另核对实时时钟、到期和当前版本。
2. [`evaluateSuggestionPolicy`](../../../modules/suggestions/suggestion-policy.ts) 以类型、主题、周期三元组判重。同一类型和主题的不同周期共享冷却。[建议记录](../../../modules/suggestions/types.ts) 及 `ledger` 一并持久化。核心服务删除建议正文时仍保留带删除时间的去重条目，当前桌面端口没有直接删除命令。
3. [`createSqliteSuggestionStore`](../../../modules/suggestions/suggestion-store.ts) 使用 `documents` 中的 `proactiveSuggestions` 文档。每次修改独立执行 `BEGIN IMMEDIATE`，预期版本必须匹配。首次实际变更生成代次，后续沿用，每次变更递增一版。建议上限 200 条，去重条目上限 1000 条，序列化字符串长度上限 1,048,576。坏数据会报告 `CORRUPT_STORAGE`，不会自动重置。
4. 检查顺序为任务风险、每日邀请。前序写入已经提交时，后序失败不会撤销它们。响应中 `ok` 表示主进程成功返回，调用方还要看 `check.status`、`createdCount`、`invalidatedCount` 和最新快照，区分失败、未授权与没有新建议。

## 验证入口

运行 `pnpm module:suggestions:test`。参阅[检查流程](../../../desktop/verify-proactive-check.cjs)、[风险判断](../../../desktop/verify-proactive-task-risk.cjs)、[每日规划](../../../desktop/verify-proactive-daily-planning.cjs)、[交接复核](../../../desktop/verify-proactive-experience.cjs)和[首页预览](../../../desktop/verify-proactive-home.cjs)。
