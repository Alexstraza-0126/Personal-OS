# Nutrition

从项目根目录运行 `pnpm module:preview --open "/?module=nutrition"`，点击「打开饮食与营养」。也可运行 `pnpm module:preview` 后选择 Nutrition。`pnpm module:nutrition:test` 覆盖计算、食物估算、可选训练摘要、保存冲突及原 SQLite 文档。`pnpm module:check` 检查依赖。

| 开发入口 | 职责 |
| --- | --- |
| `contracts.ts` | 身体资料、饮食记录、营养目标及受控写入字段 |
| `index.ts`、`calculations.ts` | 原本地食物表、营养估算解析、Mifflin–St Jeor 目标估算、宏量比例预设校验及每日摄入与建议 |
| `trends.ts` | 近 1–31 天饮食趋势分析（仅按已记录天数求均值、宏量供能占比、餐次热量分布、目标达标统计） |
| `renderer.tsx`、`styles.css` | 饮食表单、资料编辑、宏量比例预设/自定义输入、近 7/14 天趋势面板、估算预览和记录展示 |
| `main.cjs` | 提交前检查新写入的数据，兼容旧档案中保留的记录 |
| `manifest.ts` | 注册营养对话框，声明可选的 Fitness 依赖 |

`nutritionForDay(date, base, meals, profile, training?)` 接受 Fitness 提供的当日摘要。省略摘要时仍可独立记录和计算。训练建议值与用户保存的基础目标分别返回，`estimateBodyTargets(profile, macroSplit?)` 支持预设或自定义宏量能量比例，应用估算目标仍需要用户点击确认。`nutritionTrends(meals, goals, endDate, windowDays)` 按 UTC 日期分桶，显式区分已记录与未记录天数，避免将未记录日折算为 0 kcal。

`useNutritionDialog` 通过 `commit(patch)` 保存 `meals`、`bodyProfile` 或 `nutritionGoals`。保存失败时保留编辑值并显示错误。食物估算的可选 `request` 由宿主注入。独立预览使用合成数据与本地食物表。
