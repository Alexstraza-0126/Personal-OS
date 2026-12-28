# 营养 · 饮食记录、身体资料与目标

[模型首页](../README.md) · [营养文档与计算依赖（UML 类图）](domain.puml) · [一餐从估算到保存的时序](flow.mmd)

[nutrition.meals](../../../modules/nutrition/manifest.ts) 注册 [NutritionDialog 和 useNutritionDialog](../../../modules/nutrition/renderer.tsx)。[宿主](../../../app/page.tsx) 从今日卡片、健身页等入口设置餐次日期，注入 `commit`、可选的 `request`、`openAiWithPrompt` 和健康摘要。独立使用时可以不传训练数据。

## 三种“目标”的来源

```mermaid
flowchart TD
    A["身体资料 bodyProfile"] --> B["estimateBodyTargets 计算候选值"]
    B -->|"点击应用"| C["setNutritionGoals"]
    D["直接编辑目标字段"] --> C
    C -->|"提交成功"| E["已保存的基础目标 nutritionGoals"]
    E --> F["nutritionForDay"]
    G["按日期筛选的餐次"] --> F
    H["Fitness 提供可选 TrainingDay"] --> F
    A -->|"年龄、适用性、活动系数"| F
    F --> I["今日统计和进度条使用基础目标"]
    F --> J["suggestedTargets 及理由仅供参考"]
```

| 数据或计算 | 规则与实际去向 |
| --- | --- |
| [BodyProfile、NutritionGoals、MealRecord](../../../modules/nutrition/contracts.ts) | 三个独立文档键。身体资料表单保留字符串和 `eligible`，目标和餐次的四项营养值为数字。每餐有 ID、日期、餐次和食物文本 |
| [estimateBodyTargets](../../../modules/nutrition/calculations.ts) | 读取年龄、身高、体重、公式性别、活动系数和目标。先检查适用标记、数值范围及低体重减脂条件，再计算静息消耗、活动调整和目标配比，返回 `targets` 与 `basis` 供用户预览 |
| [trainingDaySummary](../../../modules/fitness/health.ts) | 由健身侧生成 [TrainingDay](../../../shared/contracts/training-day.ts)。高强度达到 45 分钟时，计划也可入选。跳过不计，部分完成须至少 75%。另给出动态开关、完成数、是否有计划和距计划时间 |
| [nutritionSuggestion 与 nutritionForDay](../../../modules/nutrition/calculations.ts) | 当训练符合条件、动态开关开启、适用标记为真、年龄在 18–100 且活动系数小于 1.55 时，代码把参考值增加 100 kcal 和 25 g 碳水。最终 `targets` 仍为基础目标，`adjusted=false`，调整结果放在 `suggestedTargets`。上述数值仅描述当前计算分支 |
| [dailyHealth](../../../modules/fitness/health.ts) | 按天传入训练，消费 `consumed`、`mealCount`、`nutrition`、`mealAdvice`。有 ID 的餐次只取输入序列中该 ID 的首次出现。宿主以今天计算概览，饮食明细则按表单选择的日期展示 |

## 估算、提问与写入各自独立

1. **自动填数**。用户点击估算时，`estimateMealNutrition` 取当前食物描述。有请求端口时调用模型，[parseNutritionEstimate](../../../modules/nutrition/index.ts) 检查四项数值并限幅。失败或无端口时由 `estimateFromFoodReference` 查本地表，按食物种类查找匹配名称和份量。无匹配可手填。估算结果写回表单，不创建餐次。
2. **餐次增删**。`addMeal` 要求日期和非空描述。热量输入转数字后为零或无效时，按蛋白质、碳水、脂肪分别乘 4、4、9 计算。`saveMeals` 用 `editingMeals` 拦截重入，提交整份餐次数组。添加成功后清空食物和数值，失败保留表单。删除也是提交过滤后的数组。
3. **身体资料和手动目标**。`saveField` 将编辑值放入 `edits`，依次入队，每次只交一个文档。回执只清除仍等于本次提交值的编辑项，失败可用“重试目标或身体资料”。两类字段与餐次共享 `saveMessage`，该重试按钮不重新添加餐次。
4. **问 AI**。饮食页把今日各餐、基础目标和 [nutritionTrainingContext](../../../modules/fitness/workout-records.ts) 的近七天实绩摘要交给宿主 `openAiWithPrompt`，追加到聊天草稿并打开对话。这里不调用食物估算端口，也不自动发送草稿。

## 桌面一致性与检查

[commitAgenda](../../../application/composition/agenda.ts) 的 `nutrition` 范围只允许 `meals`、`bodyProfile`、`nutritionGoals` 的非空子集。[createAgendaOwner](../../../application/workflows/main/agenda-owner.cjs) 校验档案代次、时效、日历版本和受影响字段指纹。[assertNutritionWrite](../../../modules/nutrition/main.cjs) 检查目标为有限非负数、资料字段类型和餐次 ID 唯一性，未变化的旧餐次跳过内容复验。修改过的餐次另验日期格式、餐次枚举、描述与营养数值。

[联合保存流程](../workflows/README.md) 中的版本冲突会经 `commit` 返回表单。通信失败导致结果未知时，宿主 `persistCore` 重读同代数据并逐项核对，无法确认时阻止后续 Agenda 提交。浏览器从宿主调用 `persistSnapshot`，不经过桌面主进程。

运行 `pnpm module:nutrition:test`，对照 [目标、去重与可选训练摘要](../../../desktop/verify-nutrition-module.cjs)、[旧档案迁移与保留](../../../desktop/verify-health-store.cjs)、[范围、过期和版本冲突](../../../desktop/verify-agenda-owner.cjs)。
