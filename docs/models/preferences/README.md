# 偏好记忆 · preferences

[模型首页](../README.md)

设置页保留用户明确确认的三类偏好。可以关掉整个 Memory 或只停用其中一条，关闭后仍可编辑记录。聊天记录、主题和模型连接配置分别由其他代码维护。这里的偏好服务没有从聊天自动提取记录的入口。

- [保存时序 · Mermaid](flow.mmd) 跟踪一次带基线的写入及版本冲突。
- [偏好对象与存储接口 · PlantUML](domain.puml) 展示三个值类型共享的生命周期和事务边界。
- [模块声明](../../../modules/preferences/manifest.ts) 注册 `preferences.view`，无必需或可选模块依赖。[MemorySettings](../../../modules/preferences/MemorySettings.tsx) 通过宿主注入的 API 工作。缺少 API 时只提示使用桌面端。

## 谁能读到什么

```mermaid
flowchart TD
  S["主库 documents 中的 preferenceMemory"] --> C["设置管理 · 完整快照"]
  S --> R["回复详略 · readResponseDetail"]
  S --> M["规划 · readMemoryContext"]
  R --> D["总开关和条目都开启时采用详略值"]
  R --> F["关闭、缺失或读取失败时用 standard"]
  M --> I{"意图允许读取吗"}
  I -->|"其他意图"| N["not_requested · 无依据"]
  I -->|"schedule_planning"| P["按开关与允许的键筛选"]
  P --> A["restrictPlanningMemoryContext"]
  A --> B["仅保留常用时段和版本依据"]
  B --> Q["排期候选与草案复核"]
```

图中三条路径是独立调用。普通回复通过 [宿主的 readDetail](../../../app/page.tsx) 读取管理快照并在本地投影。规划有独立的 `qishi:agent:memory:context` 端口。[getMemoryPolicy](../../../modules/preferences/context/memory-policy.ts) 对 `task_organization`、`general_chat`、`unknown` 返回空键集，此时 [createMemoryContextReader](../../../modules/preferences/context/memory-context-reader.ts) 连数据源也不读。桌面端的规划端口固定传 `schedule_planning`，关闭总开关会返回 `disabled` 和实际版本，已启用但无匹配条目时返回 `ready` 和空列表。

| 键 | 允许的值 | 当前消费者及限制 |
| --- | --- | --- |
| `preferred_planning_window` | 上海时区，同日结束晚于开始，结束可为 `24:00` | [canUseScheduleMemory / applyPlanningMemory](../../../modules/assistant/planning/memory/planning-influence.ts) 在日期范围已知、缺少时段、至多一个选中任务且澄清项合规时才补时段。检测到明确的时间或排除要求时跳过。 |
| `preferred_focus_minutes` | 1 至 1440 的整数 | 规划读取策略允许此键，但 [restrictPlanningMemoryContext](../../../modules/assistant/planning/memory/memory-context-validation.ts) 在桌面返回前只留常用时段。此链路不会用专注分钟数补任务时长。 |
| `response_detail` | concise、standard、detailed | [readResponseDetail](../../../modules/preferences/response-detail.ts) 处理缺省和异常，[sendAssistantTurn](../../../modules/assistant/send-turn.ts) 按分支把详略用于对话、解释请求或本地规划。资料问答另走工具循环。 |

## 从表单到存储

1. [MemorySettings](../../../modules/preferences/MemorySettings.tsx) 打开编辑器或操作确认框时保存版本。新增、编辑通过确认保存提交，删除、启停和总开关另有确认框。组件用锁防止并发提交。失败保留表单和错误，成功包括手动重新载入都会关闭编辑器。
2. [createMemoryClient](../../../modules/preferences/memory-client.ts) 通过 [preload](../../../desktop/preload.cjs) 调用 `qishi:memory:` 下的 snapshot、create、update、delete、disable、enabled。重启单条记录用 update。[handleMemory](../../../desktop/main.cjs) 将读写排入 `writeQueue`，命令完成后重读并返回快照。即使服务方法返回单条记录，界面收到的也是整份快照。
3. [createMemoryService](../../../modules/preferences/memory-service.ts) 检查 `userConfirmed: true` 和预期版本。新增来源限 `user_confirmed`，同一类别与键只能出现一次。更新不能改类别、键和 ID，时间戳不可倒退。[快照校验](../../../modules/preferences/memory-validation.ts) 限制三条，关闭时记录依然占用名额。
4. [createSqliteMemoryStore](../../../modules/preferences/memory-store.ts) 复用主库。缺行返回关闭的空快照，初始版本为 `(null, 0)`。首次写入分配 generation，此后每次成功写入 revision 加一。原文损坏或长度超过 32768 时报告 `CORRUPT_STORAGE` 并保留原值。事务内版本不符会回滚并返回 `VERSION_CONFLICT`，需要重新载入核对。服务层的 `restoreMemories` 产生全新 generation，基于当前 revision 加一并关闭总开关，管理 IPC 没有暴露该方法。

## 规划依据为什么会失效

[规划服务](../../../modules/assistant/planning/service/planning-service.ts) 在常用时段无解时还会尝试全天空闲。读偏好失败与正常关闭分开处理。使用偏好的候选在产生草案前重读核对。[createGuardedMemoryProposal](../../../desktop/main.cjs) 在事务里创建草案并把依据写入 `metadata` 的 `agentProposalMemoryGuard:<proposalId>`，包括日程版本、关联任务及其版本，以及偏好的 generation、revision 和 preferenceId。

[assertStoredProposalMemory](../../../desktop/main.cjs) 可从本机记录恢复校验条件。[assertPlanningMemoryCurrent](../../../modules/assistant/planning/memory/proposal-memory-basis.ts) 要求开关仍有效、时段条目仍存在且版本一致。revision 属于整份文档，所以其他偏好被编辑也会让使用该依据的草案失效。未参考偏好的普通草案没有这项检查。相关流程见[助理模型](../assistant/README.md)。

## 回归入口

运行 `pnpm module:preferences:test` 检查[写入和恢复](../../../desktop/verify-memory.cjs)、[按意图读取](../../../desktop/verify-memory-context.cjs)及[界面行为](../../../desktop/verify-memory-ui.cjs)。跨模块核对见 [verify-agent-memory](../../../desktop/verify-agent-memory.cjs) 和 [e2e-memory-agent-experience](../../../desktop/e2e-memory-agent-experience.cjs)。
