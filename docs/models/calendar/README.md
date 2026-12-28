# 课程、日程与可用时间

[模型首页](../README.md) · [领域类图](domain.puml) · [课表导入时序](flow.mmd) · [草案确认时序](proposal.mmd)

[calendar 清单](../../../modules/calendar/manifest.ts) 注册 `calendar.week` 页面和只读的 `calendar.facts`。[周课表、日视图、清单、导入及编辑组件](../../../modules/calendar/renderer.ts) 把表单意图交给 [宿主](../../../app/page.tsx)。周课表同时展示由课程展开的课次和用户日程，两者的写入入口不同。下图中的课次是计算结果，数据库不会为每周上课另存一条个人日程。

```mermaid
flowchart TD
    C["Course · 学期起点和教学周"] --> O["courseOccurrences 展开课次"]
    A["HolidayAnnotation · 有效假期"] --> H["按日期和课程判断缺席"]
    O --> H
    E["CalendarEvent · 个人日程"] --> I["interval 还原实际时间区间"]
    I --> Q["queryCalendar 按日期范围取交集"]
    H --> Q
    Q --> V["保留课次缺席标记和日程完成标记"]
    V --> B["排除缺席课次和已完成日程"]
    B --> X["checkConflicts 排除候选自身再判断重叠"]
    B --> F["findFreeSlots 合并占用区间并截取每日窗口"]
```

## 同一时间的三种表示

| 输入 | 规则与消费者 |
| --- | --- |
| 周次、星期和节次 | [`interval`、`normalizedBlock`](../../../modules/calendar/domain.mjs) 优先用显式日期和时间。旧记录缺日期时，从固定起点 `2026-08-31` 加上周、日偏移，缺时间则按 `row` 取默认节次。归一后保留周定位，另存上海时区以及 UTC 的 `startAt`、`endAt`。 |
| 课程与假期 | [`selectCoursesForWeek`](../../../modules/calendar/read.ts) 把当前视图星期换为具体日期，再按课程自己的 `semesterStart` 算教学周。`courseOccurrences` 产生 `course:<id>:<week>`。假期按闭区间日期匹配，空 `courseIds` 覆盖全部课程。假期只影响出席判断，原课表保持不变。 |
| 跨日与可用时间 | 未给结束日期、开始非零点且结束为 `00:00` 时，结束落到次日。其他跨日安排须明确结束日期。[范围查询](../../../modules/calendar/read.ts) 最多含首尾 91 天，按半开区间相交取日程。[空闲查询](../../../modules/calendar/availability.ts) 从当前分钟的下一分钟起算，可用窗口允许结束于次日零点，最短时长限制为 1–1440 分钟。 |

[周课表](../../../modules/calendar/components/CalendarWeek.tsx)和[日程视图](../../../modules/calendar/components/CalendarAgenda.tsx)通过 [`holidayForDate`](../../../modules/calendar/china-holidays.ts) 显示 2026 年节假日和调休标签。改变出席和占用需要个人假期标注。宿主还用 `dailySegments` 把跨日事件裁成每日展示片段，保留原 ID。例如 23:30 到次日 01:00 在两天分别显示为 23:30–00:00 与 00:00–01:00，仍指向一条日程。

## 导入与课程修订

1. [`registerCourseImport`](../../../desktop/course-import/bridge.cjs) 按窗口维护一次文件选择会话。每次最多 10 个 Excel、CSV、PDF 或图片文件，逐文件启动 [解析 Worker](../../../desktop/course-import/parser-worker.cjs)，超时 180 秒或解析失败会记录该文件的错误。[解析适配器](../../../desktop/course-import/parsers.cjs) 将各格式转成候选表格。PDF 逐页读取文本坐标，提取的文字不足 12 个字符时转为图像走本地 OCR，超过 30 页要求拆分。关闭窗口、再次选择或会话到期会清理旧会话。`done` 表示本批处理结束，仍需查看每个文件的结果。
2. [`CourseScheduleImport`](../../../modules/calendar/components/CourseScheduleImport.tsx) 轮询进度、编辑候选、核对学期和节次表。重新映射字段会重新解析。用户也可明确授权发送所选页的识别文字，AI 返回的行仍是待核对候选。[`ImportRequest`](../../../modules/calendar/import/types.ts) 只允许 `add`、`merge`、`update` 三种策略。
3. [`buildImportPreview`](../../../modules/calendar/import/domain.mjs) 处理选中行，按课程名、教师、地点和实际课次判重。新增时还按同学期的原文件内容标识与记录位置防止重复。合并时对同一安排取教学周并集。更新时逐行指定目标并保留原 ID 和课程代码。候选上限 300，导入后课程上限 500。冲突只报告涉及本批变动的时间重叠，超过 300 项要求拆批。
4. [`PersonalOsStore.applyCourseImport`](../../../desktop/personal-os-store.cjs) 在事务内重算预览，核对版本、变更和冲突指纹。有无效行或重叠未明确接受时拒绝写入。全部重复可返回零条变更，只有实际变更才更新 `documents.courses` 并递增日程版本。
5. 批量修订名称或教师走独立的 `previewCourseMetadata` 和 `updateCourseMetadata`。[`assertStableCourseBindings`](../../../modules/calendar/course-metadata.mjs) 核对修改后任务和资料的课程关联。目录键按 [`courseMaterialKey`](../../../modules/calendar/format.ts) 的课程代码、名称、ID 顺序取值。

## 日程命令与跨模块边界

- **直接编辑**　[`parseQuickEvent`](../../../modules/calendar/quick-parse.ts) 提取表单候选。[`prepareEvent`](../../../modules/calendar/events.ts) 检查字段和编辑目标，改期按 [`resetCompletionOnReschedule`](../../../modules/calendar/schedule-safety.ts) 重置完成标记。手工写入的 `validateEventWrites` 会跳过已完成、已结束和时间未变的条目，对其余条目拒绝与有效课程或未完成日程重叠。
- **保存与删除**　宿主的 `commitEventChanges` 通过 [`commitAgenda`](../../../application/composition/agenda.ts) 提交 `calendar` 范围的整组事件和可选任务。[写入所有者](../../../application/workflows/main/agenda-owner.cjs) 核对档案代次、版本和任务基线。Store 在同一事务内校验时间并替换日程块。删日程时宿主清理[任务引用](../tasks/README.md)，Store 对受影响的[训练记录](../fitness/README.md) 调用 `reconcileScheduledTraining`。结合训练一起保存时另走 `training` 范围。
- **规划草案**　[助手](../assistant/README.md) 可提出 `upsert`、`holiday`、`remove_holiday`。[领域规则](../../../modules/calendar/domain.mjs) 的 `inspectPlanChanges` 会返回可核对的重叠，`planChanges` 要求确认键与当前冲突匹配。已固定或已完成的目标、已经过去的开始时间、撤销假期后恢复的课程与行程冲突，均不能靠勾选重叠放行。确认后写入日程块、假期状态、变更历史和草案余项。详见 [Proposal 时序](proposal.mmd)。
- **兼容路径**　桌面端的 [calendar-domain](../../../desktop/calendar-domain.mjs) 和 [course-import/domain](../../../desktop/course-import/domain.mjs) 重新导出模块规则。宿主 `persistCore` 优先选 `desktop.agenda`，缺该端口时仍有旧 `saveState` 分支。当前所有者的 `assertLegacy` 拒绝用旧补丁改业务字段。纯浏览器通过 `persistSnapshot` 保存，不能假定有桌面事务或原生导入能力。不同保存路径的版本约束见[跨模块写入与确认](../workflows/README.md)。

## 验证入口

运行 `pnpm module:calendar:test`。可分别查看[导入候选及冲突](../../../desktop/verify-course-import.cjs)、[课程绑定](../../../desktop/verify-course-metadata.cjs)、[草案重叠](../../../desktop/verify-proposal-overlap.cjs)和[写入所有者](../../../desktop/verify-agenda-owner.cjs)的断言。桌面导入与重启链路见 [E2E](../../../desktop/e2e-course-import.cjs)。
