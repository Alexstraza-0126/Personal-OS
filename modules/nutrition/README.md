# Nutrition

从项目根目录运行 `pnpm module:preview --open "/?module=nutrition"`，点击「打开饮食与营养」。也可运行 `pnpm module:preview` 后选择 Nutrition。`pnpm module:nutrition:test` 覆盖计算、食物估算、可选训练摘要、保存冲突及原 SQLite 文档。`pnpm module:check` 检查依赖。

| 开发入口 | 职责 |
| --- | --- |
| `contracts.ts` | 身体资料、饮食记录、营养目标及受控写入字段 |
| `index.ts`、`calculations.ts` | 原本地食物表、营养估算解析、Mifflin–St Jeor 目标估算及每日摄入与建议 |
| `renderer.tsx`、`styles.css` | 饮食表单、资料编辑、手动目标、估算预览和记录展示 |
| `main.cjs` | 提交前检查新写入的数据，兼容旧档案中保留的记录 |
| `manifest.ts` | 注册营养对话框，声明可选的 Fitness 依赖 |

`nutritionForDay(date, base, meals, profile, training?)` 接受 Fitness 提供的当日摘要。省略摘要时仍可独立记录和计算。训练建议值与用户保存的基础目标分别返回，应用估算目标需要用户点击确认。

`useNutritionDialog` 通过 `commit(patch)` 保存 `meals`、`bodyProfile` 或 `nutritionGoals`。保存失败时保留编辑值并显示错误。食物估算的可选 `request` 由宿主注入。独立预览使用合成数据与本地食物表。
