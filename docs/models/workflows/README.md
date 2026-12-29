# 跨模块写入与确认

[模型首页](../README.md) · [提交时序](flow.mmd) · [提交协议类图](domain.puml) · [个人库结构](../storage/README.md)

## 保存一份修改的边界

[AgendaOperation](../../../application/composition/agenda.ts) 定义可提交的联合类型，[createAgendaOwner](../../../application/workflows/main/agenda-owner.cjs) 在主进程独立核对字段。`Home.persistCore` 以 `saveQueue` 串行提交，主进程 [qishi:agenda:commit](../../../desktop/main.cjs) 通过 `writeQueue` 等待上一项并调用 `execute`。桌面自动保存聊天时直接组装相同命令，另传 `baseChat`。

| scope | 必须包含 | 允许再写 | 事务内依据 |
|---|---|---|---|
| assistant | chatHistory | 无 | baseChat |
| tasks | tasks | 无 | 日程版本、baseTasks |
| calendar | events | tasks | 日程版本，写任务时加 baseTasks |
| review | reviews | tasks | 日程版本、baseReviews，写任务时加 baseTasks |
| fitness | workouts、health 至少一项 | 可同时写两项 | 日程版本、对应的 baseWellness 项 |
| nutrition | meals、nutritionGoals、bodyProfile 至少一项 | 可组合 | 日程版本、对应的 baseWellness 项 |
| training | events、workouts、health 三项齐全 | 无 | 日程版本、workouts 与 health 的基线 |

所有命令都要带合法的 `expectedCalendarRevision` 整数。纯聊天在 `assertAgendaBasis` 中比较聊天摘要后提前返回，不用日程版本相等作为保存条件。任务与课程小结按 ID 和记录摘要核对，数组长度也必须相符。工作区代次来自 [个人工具主进程适配器](../../../desktop/personal-tools-bridge.cjs) 的 `generation`。

```mermaid
stateDiagram-v2
    [*] --> Queued : 提交本次修改
    Queued --> Refused : 明确拒绝
    Queued --> Saved : 成功或同签名回执
    Queued --> Unknown : IPC 无法确认结果
    Unknown --> Saved : 健康相关操作重读后完全吻合
    Unknown --> Blocked : 其他操作或重读不吻合
    Refused --> [*] : 保留错误供处理
    Blocked --> [*] : 暂停 persistCore 并重新核对
    Saved --> [*] : 接收新基线
```

上图只描述 [Home.persistCore](../../../app/page.tsx) 的桌面分支。`AgendaOutcomeUnknown` 会设置 `unresolvedAgenda`。同一代次下，fitness、nutrition、training 可在 `loadState` 返回健康基线且所写字段逐项匹配时解除阻塞。聊天自动保存走独立核对，重读同代次且历史一致才接收 `baseChat`。两条路径都不会在断连后自动重放原写入。

## 为什么相同版本仍可能冲突

1. `execute` 校验代次、命令 ID、scope、版本格式和时间。签发时间可向未来偏移至多 1 秒，满 10 分钟失效。清理过期回执后，先检查清洗结果，再比较原请求签名。
2. 同编号同签名直接复用成功结果，返回的 `state` 为空。改动内容后复用编号触发 `COMMAND_ID_REUSED`。回执是本进程内的 Map，最多 2,048 项。已满时拒绝新命令。
3. [PersonalOsStore.savePatch](../../../desktop/personal-os-store.cjs) 在 `BEGIN IMMEDIATE` 后运行基线检查和必要的健康领域校验。写任务、事件与文档并读取状态，任一环节抛错即回滚。
4. 任务文字变化不一定推进 `calendar_revision`。例如只编辑任务标题且没有改动关联日程块，旧表单仍会被 `baseTasks` 拦下。独立修改事件时，若训练联动改变了 workouts，回执还会携带修订后的训练数组和摘要。

[verify-agenda-owner](../../../desktop/verify-agenda-owner.cjs) 和 [verify-engineering-store](../../../desktop/verify-engineering-store.cjs) 可用于检查保存边界。

## 其他提交路径

| 业务动作 | 写入者及边界 | 追踪 |
|---|---|---|
| 课表文件与课程元数据 | 导入/更新使用各自的预览及版本检查，主进程写后使缓存失效 | [课程](../calendar/README.md) |
| 先建待办再排期 | 单独建作业任务时，知识队列复核来源并同步回调个人库。后续排期要再经过草案确认 | [作业任务时序](../tasks/flow.mmd) |
| 采纳 AI 的一部分排期 | 提案预览绑定动作选择，必要时显式确认重叠。应用事务写所选项，未选项按新版本保留 | [交互时序](../assistant/proposal.mmd) · [存储时序](../calendar/proposal.mmd) |
| 编辑或删除训练关联事件 | 单改事件可触发 `reconcileScheduledTraining`。主动联合排期由 training 写全量三项 | [训练](../fitness/README.md) |
| 专注与日复盘 | `recordSession`、`captureDailyPlan` 和 `reviewDay` 使用专属方法。review scope 处理的则是课程小结 | [专注复盘](../focus-review/README.md) |
| 个人工具与导入 | 工具在成功后更新快照并发布变化。导入还须核对其他业务字段的基线 | [工具](../personal-tools/README.md) · [备份](../storage/README.md) |
| 偏好和主动建议 | 服务在个人库 documents 中各自管理独立快照 | [偏好](../preferences/README.md) · [建议](../suggestions/README.md) |
| 托管文件与外部资料 | 文件队列、索引服务和个人库存储分开，跨库依赖由来源键与重校验连接 | [资料库](../knowledge/README.md) |

`qishi:state:save` 为兼容入口。来自实际渲染进程的请求会检查工具所有权、业务字段及托管资料字段。新增字段不能单靠把属性加进旧快照就完成持久化。
