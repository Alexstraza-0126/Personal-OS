# Tasks

运行 `pnpm module:preview`，选择 **Tasks**。预览使用原任务板与合成作业、课程目录和关联日程。可新增、编辑、接取、完成、重新接取、删除任务及请求排期，也可模拟保存失败与版本冲突。

- `index.ts` 提供任务 DTO、列表和截止筛选、草稿校验、完成状态转换、删除日程后的关联清理和作业截止摘要。
- `domain.mjs` 供 Renderer 与 Main 共用，维护任务字段、作业来源和草稿的输入校验。
- `renderer.ts` 提供任务板、截止提醒卡和来源链接。Calendar 通过简化的日程引用进入任务板，Knowledge 通过原有来源查询及确认入口提供已确认作业。
- 任务保存、完成、删除经宿主的 Tasks 写入口。Calendar 关联和 Proposal 的复合写入保留 Store 的单笔事务。删除任务保留关联日程、清除其引用。任务完成和日程完成分别记录。

```powershell
pnpm module:check
node --test desktop/verify-task-quest.cjs desktop/verify-homework-deadlines.cjs desktop/verify-knowledge-task.cjs
node --test --test-name-pattern Tasks desktop/verify-agenda-owner.cjs
```

上述命令只使用合成资料。需要调整任务板表单或状态规则时，从本目录的公开入口和对应组件开始。
