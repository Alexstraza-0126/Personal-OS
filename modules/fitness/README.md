# Fitness

从项目根目录运行 `pnpm module:preview --open "/?module=fitness"` 打开健身预览，也可运行 `pnpm module:preview` 后选择 Fitness。运行 `pnpm module:fitness:test` 验证训练规则、历史实绩、日程关联与 SQLite 事务，运行 `pnpm module:check` 检查模块边界。

| 开发入口 | 职责 |
| --- | --- |
| `index.ts` | 导出 `prepareTraining`、`saveWorkoutRecord`、`deleteWorkoutRecord`、`trainingDaySummary` 和 `workoutHistory` 等业务接口 |
| `renderer.ts` | 训练面板、实绩编辑、历史和今日概览。页面由 `manifest.ts` 静态注册 |
| `health.ts`、`training-coach.ts` | 计划、完成状态、训练模式、动作、恢复、进阶规则和显式授权的建议请求 |
| `workout-records.ts`、`workout-draft.ts` | 保留原计划的实绩增删改及可恢复表单 |
| `schedule.ts`、`main.cjs` | 排期保护及主进程的关联维护。Calendar 改动关联时间时同步计划，删除日程时解除关联 |
| `styles.css` | 面板、表单、训练历史与响应式样式 |

`trainingDaySummary` 接受当日训练、动态营养偏好和时钟，返回当日达标强度、完成数、是否有计划及距计划的分钟数。`nutritionTrainingContext` 沿用原来给饮食建议提供的最近七天实绩摘要。日历勾选完成不会创建训练实绩。

`HealthPanel` 通过 `onSave`、`onRecordSave`、`onRecordDelete` 和 `onHealth` 提交。只有提交成功后才更新确认状态。单域事务拥有 `workouts` 和 `health`，排期通过宿主的一次 `training` 命令提交日程、训练及健康文档。预览使用同一面板，可以模拟排期失败、版本冲突和断开日历。
