# 对话、排期和资料问答 · assistant

[模型首页](../README.md)

[模块声明](../../../modules/assistant/manifest.ts) 注册 `assistant.view`，提供 [Home](../../../app/page.tsx) 直接导入的 [ChatLog](../../../modules/assistant/chat-log.tsx)，可选依赖 knowledge。主界面的聊天区和弹窗共用 [app/page.tsx](../../../app/page.tsx) 里的消息、输入框、排期对话和待确认草案。入口 [sendAssistantTurn](../../../modules/assistant/send-turn.ts) 接收宿主注入的 `TurnPorts`。当前实现由同一个入口处理普通对话、任务、规划和单一知识库，下面的图按实际调用分支拆开。

| 视图 | 回答的问题 |
| --- | --- |
| [消息分流 · Mermaid](flow.mmd) | 何时直接走本地规则，何时需要模型解释 |
| [排期对象 · PlantUML](domain.puml) | 约束、单一候选、提交参数和版本依据怎样关联 |
| [桌面草案提交 · Mermaid](proposal.mmd) | 预览、重叠确认和部分提交分别在哪里发生 |
| [资料问答 · Mermaid](retrieval.mmd) | 哪些内容会发到模型，目录变化如何处理 |
| [消息与工具契约 · PlantUML](conversation.puml) | 一轮临时调用记录和可保留的会话字段有何差异 |

## 发送一轮消息

空输入、正在聊天或正在确认草案时直接返回。普通问题先加入本机历史并清空输入框。普通分支从 `planningContextStart` 起筛掉所有资料会话消息。[chatMessageContext](../../../modules/assistant/chat-message.ts) 用北京时间标记消息，旧记录没有时间时显式说明。宿主独立保存主输入框草稿。桌面端 [conversationAutosavePatch](../../../modules/assistant/conversation-persistence.ts) 在业务快照未变时只交付聊天记录与预期日程版本，避免自动保存覆盖业务数据。

| 分支 | 可见信息 | 结果和限制 |
| --- | --- | --- |
| 连接模型后的聊天、安慰、建议，以及已有规划中的未识别输入 | 最近最多 12 条普通消息、回复详略和对话提示 | [parseConversationResult](../../../modules/assistant/ai-conversation.ts) 解析回复，有 continuation 时再交本地规划。 |
| 需要语义解释 | 上海日期时钟、日程摘要、节次、课程、任务指定字段、当前选择及待办草稿、已有方案、对话要求、前 11 条普通消息与本次输入 | [interpretTurn](../../../modules/assistant/planning/service/interpreted-turn.ts) 校验输出。回复、查询、登记、改截止时间、完成、取消、日历动作和排期分别处理。这里显式组装模型事实，范围与本地规划读取策略不同。 |
| 本地快捷路径 | [needsInterpretation](../../../modules/assistant/routing.ts) 判断已知任务名与可选时长等条件，桌面查询、取消、已有规划的修订也可绕过模型解释 | [任务分支](../../../modules/assistant/planning/service/task-capture.ts) 核对同名与相似项，处理登记、查询和指代。其他输入交 [runPlanningAgent](../../../modules/assistant/planning/service/planning-service.ts)，无法处理时用本地回复。 |
| 「问资料」 | 本资料会话、目录统计、当前可核验的证据与工具定义 | 仅在宿主提供对应能力时进入。调用链见下文和[资料库模型](../knowledge/README.md)。 |

任务登记和改截止时间进入待核对表单。模型解释出的完成操作先列出候选，选择时 `chooseTaskAction` 重读比对。本地规则若已唯一定位目标，`performTaskAction` 的完成分支直接调用 `toggleStudyTaskCompletion`。这条路径与排期草案的确认流程不同。

## 规划如何产生可确认草案

1. [PlanningDialogue](../../../modules/assistant/planning/service/planning-dialogue.ts) 在内存里保留目标、时段、截止、选中任务、待澄清项、排除窗口及上一候选。要求改变时，本地规划分支会先让旧候选失效，等待草案保存结束并尝试撤销原草案。撤销失败时提示先取消旧草案。
2. [getContextPolicy](../../../modules/assistant/planning/context-policy.ts) 为排期选择日历和任务，为任务整理只选任务，聊天和未知意图无业务上下文。任务上限配置为 30 条，排除已完成项。[createDesktopContextReader](../../../modules/assistant/planning/service/desktop-context-reader.ts) 通过日历快照和个人模型读取事实。本地规划入口先等待保存队列。需要日历时，在读取任务模型前后分别取一次日历，任一版本不符都会拒绝规划。若已取到一致快照但页面版本落后，宿主按保存代次和日程版本尝试刷新页面。
3. [planRequest](../../../modules/assistant/planning/planner/planning-engine.ts) 使用请求时长或任务剩余量、估计量。对话层可提前提供缺省值或追问。规划器要求 1 至 1440 分钟，在日历空档中裁掉过早、被排除及超过截止的区间。[selectEarliestSlot](../../../modules/assistant/planning/planner/slot-selector.ts) 从下一整分钟起选最早连续单段，区分无窗口、截止不可达和连续时长不足。符合条件时本地服务可先试[常用时段](../preferences/README.md)，无解再试全天。
4. [prepareProposalInput](../../../modules/assistant/planning/proposal/proposal-adapter.ts) 重读上下文并检查时间、版本、任务状态和占用。模型解释出的排期也通过 `planInterpreted` 调用规划器及转换器。模型直接给出的批量日历动作另走 [assertCurrentPlanningResponse](../../../modules/assistant/planning-response-guard.ts)，然后由宿主 `stageActions` 暂存。候选、待确认草案和已保存日程分别有自己的状态。

### 桌面端草案的持久状态

```mermaid
stateDiagram-v2
  [*] --> pending : createProposal
  pending --> pending : 编辑或部分提交后保留余项
  pending --> pending : 过期或版本不符，只拒绝应用
  pending --> rejected : rejectProposal
  pending --> applied : 所选事项提交且无剩余
  applied --> [*]
  rejected --> [*]
```

- [PersonalOsStore](../../../desktop/personal-os-store.cjs) 在 `plan_proposals` 保存草案，创建时设置 24 小时有效期。列表按创建时间倒序取最多 20 条 pending，过期仍可能列出。关联已有任务与新建任务互斥，任一任务草案只能对应一项普通 upsert，不能是交通项。
- [PlanProposalCards](../../../modules/assistant/plan-proposal-cards.tsx) 支持编辑、选择和取消。宿主 `confirmBatch` 等待草案写队列，拒绝失效方案和未可靠保存的数据。预览有重叠时先返回复核界面。[主进程](../../../desktop/main.cjs) 按传入依据和已存偏好依据做前置检查。库内 `applyProposal` 在事务中重验选择、截止时间和重叠确认，写入关联任务、日程及涉及的标注历史，推进日程版本并更新剩余动作。成功后宿主刷新相关视图并通知角色。浏览器回退路径用本地 `planChanges` 和 `qishi-calendar-commit`，没有桌面 SQLite 草案表。
- 宿主设置页负责连接测试、保存与切回本地。普通 JSON 请求走 [requestAiJson](../../../shared/ai-provider/ai-json.ts)。资料模式走 [createAgentModel](../../../shared/ai-provider/agent-model.ts)，用户选择原生函数或 JSON 兼容协议，两者共用调用结构校验。供应商报错不会触发自动换协议重发。

## 资料问答的上下文和停止行为

[runKnowledgeAgent](../../../modules/assistant/agent/knowledge-agent.ts) 先自行取一次目录概览。若总数为零，本地提示添加、扫描和解析。后续由模型决定查标题、检索正文或补读。[prepareTool](../../../modules/assistant/agent/knowledge-tools.ts) 限定工具名称和参数，并把本轮 E 编号还原为本地证据定位。相同请求会得到重复提示。模型返回的多个调用按顺序处理，即使被拒也有对应工具消息。

| 限制 | 到达边界后的处理 |
| --- | --- |
| 问题最多 6000 字符，整轮 90 秒 | 过长拒绝，超时中止等待，迟到读结果不继续驱动回复。 |
| 最多 5 轮模型响应，每批至多 4 个调用，最多执行 8 个模型提出的工具调用，最多保留 24 个不同摘录 | 初始概览不计入 8 次。达到限制后收回工具，只请求最终答案。 |
| 序列化 messages 与 tools 后单次 32000、累计 96000 字符 | 预留末轮空间。末轮仍过长时先移除历史，再整批移除最早的调用与结果，仅接受仍可见证据。计量单位为字符串长度。 |
| [recentExchanges / verifiedHistory](../../../modules/assistant/agent/knowledge-history.ts) 取同一资料会话最近 3 轮，每条历史截取 1500 字符 | 用户原话独立于目录版本。旧回答有引用时只重放重新核验通过的原文片段。无引用时仅版本相同才沿用旧回复。失效时提示重新核对。 |
| [主进程转发](../../../desktop/main.cjs) 在发出请求前检查 accessRevision | 版本变化时重新读概览，清空旧调用记录，保留可核验片段及原编号。核验过程中再次变化及发送前被拦截共用 2 次刷新额度。已发出的请求无法撤回。 |

最终 JSON 的 answer 内编号按首次出现顺序与 citations 核对，最多 8 个。每个编号都要来自当前证据集并通过 `createCitation`。目录数量和列表可由本地统计直接呈现，缺少正文引用会提示未查到出处。此处只核对引用身份和来源，不能自动判定语义是否支持每句话。

[资料会话控件](../../../modules/assistant/knowledge-chat.tsx) 进入「问资料」时新建随机会话 ID。退出再进入不会自动重放上一会话。发送前，`knowledgeHistory` 只配对相邻且会话 ID 和轮次 ID 均相同的问题与回答，已停止的新提问可独立进入历史。主动停止新提问会保留原话及停止标志，随后可以继续。超时、失败或切换连接会移除未完成的新问题。编辑重发按会话和轮次排除目标问答，成功后从当前记录移除旧问答并在末尾追加新的一轮，失败或停止则保留原记录。模型工具往返只存在于当轮内存中。

## 回归入口

运行 `pnpm module:assistant:test`。重点核对[会话连续性](../../../desktop/verify-conversation-continuity.cjs)、[协议适配](../../../desktop/verify-agent-model.cjs)、[工具循环](../../../desktop/verify-knowledge-agent.cjs)和[历史重建](../../../desktop/verify-knowledge-history.cjs)。规划另见[规划器](../../../desktop/verify-agent-planner.cjs)、[草案转换](../../../desktop/verify-agent-proposal.cjs)、[重叠确认](../../../desktop/verify-proposal-overlap.cjs)及[桌面资料问答](../../../desktop/e2e-knowledge-agent.cjs)。
