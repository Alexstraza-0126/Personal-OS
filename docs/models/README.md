# Personal OS 现状模型

以 [main · 7b807e2](https://github.com/Alexstraza-0126/Personal-OS/tree/7b807e257333ad41195b988accc89b93cb01bd84) 的协作开发版为基线。覆盖 [注册表](../../application/module-registry.ts) 中的全部 11 个业务模块、Dashboard 宿主、进程边界、跨域写入和持久化。不包含未合并的规划或功能提案。

第一次阅读可从 [用例图](use-cases.puml) 和 [模块关系图](modules.mmd) 开始。要追踪一次具体操作，先选下方场景，再沿模块说明中的源码与测试链接核对。

```mermaid
flowchart TB
  U["用户 · 桌面或浏览器"] --> H["Home · 组合页面、卡片和交互"]
  R["模块注册表 · 11 个 manifest"] --> H
  H --> A["业务模块 · 读模型和命令"]
  A --> B["浏览器适配 · 本地存储与网络"]
  A --> P["桌面适配 · qishiDesktop"]
  P --> M["主进程 · 具名 IPC、队列和服务"]
  M --> S["个人库 · 任务、日程、偏好和健康"]
  M --> K["资料库 · 目录、索引、引用与作业区域"]
  M --> F["文件系统与原生窗口服务"]
  M --> L["可选模型端点"]
  B -->|"普通请求可直接 fetch"| L
```

## 按用户操作追踪

| 场景 | 从哪里进入 | 在哪里确认结果 |
|---|---|---|
| 导入课程后安排作业 | [文件转候选课表](calendar/flow.mmd) → [作业转待办](tasks/flow.mmd) | [草案交互](assistant/proposal.mmd) → [个人库应用所选动作](calendar/proposal.mmd) |
| 提问后追溯出处 | [扫描与解析](knowledge/indexing.mmd) → [对话工具循环](assistant/retrieval.mmd) | [证据复核](knowledge/retrieval.mmd) → [对话生命周期](assistant/conversation.puml) |
| 从主动建议进入规划 | [建议检查](suggestions/flow.mmd) → [规划交接](suggestions/prepare.mmd) | [偏好投影](preferences/flow.mmd) → [助手分流](assistant/flow.mmd) |
| 训练改期后记录饮食 | [训练排期](fitness/flow.mmd) → [关联日程变更](fitness/reconcile.puml) | [饮食与目标](nutrition/flow.mmd) → [联合提交边界](workflows/README.md) |
| 专注后查看复盘 | [专注与复盘](focus-review/README.md) → [生成复盘](focus-review/flow.mmd) | [复盘记录](storage/domain.puml) |
| 对话时查看角色反馈 | [角色事件](character/flow.mmd) | [角色表现](character/presentation.puml) |
| 重要日、抽取及恢复 | [个人工具](personal-tools/README.md) · [抽取过程](personal-tools/draw.puml) | [日程导入](storage/flow.mmd) · [整档恢复](storage/restore.puml) |

## 业务模块

| 模块 | 模型范围 | Mermaid | PlantUML |
|---|---|---|---|
| [日历与课程](calendar/README.md) | 课程导入、元数据、周课表、跨日事件与假期 | [流程](calendar/flow.mmd) | [结构](calendar/domain.puml) |
| [任务](tasks/README.md) | 任务来源、状态、关联日程和资料复核 | [流程](tasks/flow.mmd) | [结构](tasks/domain.puml) |
| [专注与复盘](focus-review/README.md) | 专注会话、片段、当日快照与复盘版本 | [流程](focus-review/flow.mmd) | [结构](focus-review/domain.puml) |
| [对话助手](assistant/README.md) | 消息分流、历史、函数调用、排期草案与确认 | [流程](assistant/flow.mmd) | [结构](assistant/domain.puml) |
| [资料库](knowledge/README.md) | 托管副本、外部索引、搜索、分类、引用和作业 | [流程](knowledge/flow.mmd) | [结构](knowledge/domain.puml) |
| [偏好记忆](preferences/README.md) | 用户授权、快照、规划上下文与失效检查 | [流程](preferences/flow.mmd) | [结构](preferences/domain.puml) |
| [主动建议](suggestions/README.md) | 策略、任务风险、每日规划、忽略与稍后处理 | [流程](suggestions/flow.mmd) | [结构](suggestions/domain.puml) |
| [健身](fitness/README.md) | 训练计划、组次、反馈、排期和反向同步 | [流程](fitness/flow.mmd) | [结构](fitness/domain.puml) |
| [营养](nutrition/README.md) | 餐次、身体资料、目标和训练日建议 | [流程](nutrition/flow.mmd) | [结构](nutrition/domain.puml) |
| [个人工具](personal-tools/README.md) | 重要日、随机抽取、快照命令与订阅 | [流程](personal-tools/flow.mmd) | [结构](personal-tools/domain.puml) |
| [角色](character/README.md) | 业务事件、状态演进、场景、素材与动画 | [流程](character/flow.mmd) | [结构](character/domain.puml) |

## 宿主与基础设施

- [宿主与 Dashboard](host/README.md) 说明哪些入口经过槽位、哪些直接挂载，以及浏览器和桌面的装载差异。
- [进程与开发工具](runtime/README.md) 提供部署、启动、退出、开发重启、诊断与 [IPC 通道表](runtime/ipc.md)。
- [跨模块写入](workflows/README.md) 列出七种操作的写入字段和基线，说明确认失败、结果未知及重试的区别。
- [数据与备份](storage/README.md) 对照个人库、索引库、托管文件与外部原件，区分数据库外键、应用引用和恢复范围。

共享契约还包括 [渲染贡献](../../shared/contracts/renderer-module.ts)、[规划事实](../../shared/contracts/planning-facts.ts)、[训练日投影](../../shared/contracts/training-day.ts)、[上海日历时钟](../../shared/time/clock.ts) 与 [带时区截止时间](../../shared/time/deadline.ts)。时间相关行为应以具体调用方为准，例如课后小结按课程与日期保存，日复盘则另有快照和版本。

## 读图与维护

每个目录的 README 包含可在 GitHub 阅读的 Mermaid 图、关键符号、失败分支与回归入口。`.mmd` 是独立的 Mermaid 源码，`.puml` 是 PlantUML 源码。图中类型和接口可来自 TypeScript 类型、闭包或存储结构，实现在对应说明中标出。时序图会省略纯转发层，存储图中的虚线表示应用层引用。

在仓库根目录运行 `node docs/models/check.mjs` 可检查模块、入口、文档链接、独立图引用和 IPC 清单。Windows CI 在每次 PR 和推送到 main 时运行 `pnpm test`，通过 `desktop/verify-models.cjs` 自动执行同一项检查。变更模块入口时同步更新宿主或模块说明，变更 `desktop/preload.cjs` 中的请求和订阅时同步更新 `runtime/ipc.md`，否则检查会失败。

检查器只读取源码和文档。它不验证图意或代替渲染。使用本地 Mermaid 11 与 PlantUML 可分别预览图源，例如将输出写到忽略的 work 目录。

```sh
mkdir -p work
mmdc -i docs/models/assistant/retrieval.mmd -o work/retrieval.svg
java -jar plantuml.jar -tsvg -pipe < docs/models/storage/domain.puml > work/personal.svg
```

修改模块时同时核对 [模块开发指南](../../MODULE-DEVELOPMENT.md) 和相应章节。跨域改动要复核两端、IPC 名称、写入所有者与失败路径。生成的 SVG 和本机工具无需提交。
