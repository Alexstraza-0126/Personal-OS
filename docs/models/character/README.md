# 角色 · 从业务事件到界面反馈

[模型首页](../README.md) · [会话、控制器与快照（UML 类图）](domain.puml) · [对话请求时序](flow.mmd) · [渲染组件关系](presentation.puml)

[character.assistant-pane](../../../modules/character/manifest.ts) 在助手页内嵌展示。角色只能收到 [CharacterLifeEvent](../../../modules/character/contracts.ts) 中的语义信号。业务动作、模型请求和持久化归调用方所有。对话正文只在宿主的 [hasCharacterEmpathyCue](../../../application/composition/character-conversation-cue.ts) 中匹配，跨入角色模块的是请求 ID、事件类型和共情布尔值。

## 宿主与会话边界

[useCharacter](../../../application/composition/use-character.ts) 为挂载的宿主创建一个会话，绑定活动监听和时段监听，数据加载后标记 `system_ready`。离开助手页时补发输入结束、鼠标离开，宿主卸载时才解绑、取消定时器并释放会话。[createCharacterReaction](../../../application/composition/character-reaction.ts) 为异步回调捕获当时的会话。切换会话后的旧回调不会命中新会话。

| 事件来源 | 信号和约束 |
| --- | --- |
| [助手发送链路](../../../modules/assistant/send-turn.ts) | `startRequest` 先发 `user_message_received` 再发 `ai_thinking_start`。`answer` 与 `failed` 带原请求 ID。准备好规划草案使用 `planPrepared`，无解或需要重排用 `planFailed` |
| [宿主业务回调](../../../app/page.tsx) | 任务、日程完成和规划保存成功用 `business_completed`。建议中心发现建议用 `suggestion_found`。准备草案不会触发已提交反馈 |
| [CharacterPane](../../../modules/character/renderer.tsx) 与输入框 | 外层按钮转发进入、离开、点击，输入框转发聚焦、失焦。立绘仅从 `source` 取只读快照 |
| [bindCharacterActivity、bindCharacterTimeContext](../../../modules/character/core/session.ts) | 指针、键盘、聚焦和页面重新可见可恢复活动。移动事件按一秒节流。时段按设备本地 06、12、18 点切换，重新聚焦或可见时重算。语义期限使用单调时钟 |

## 对话呈现状态

下图专门描述 [CharacterConversation](../../../modules/character/core/character-conversation.ts) 的 `phase`。它和控制器的 `activity` 各自推进。用户消息到达后先展示 360 毫秒倾听姿态，模型调用可同时开始。若回答很快，倾听结束后直接进入回答阶段。

```mermaid
stateDiagram-v2
    state "空 none" as Quiet
    state "倾听 listening" as Listen
    state "处理 processing" as Process
    state "回答 answering" as Answer
    [*] --> Quiet
    Quiet --> Listen : 收到新请求的消息
    Listen --> Process : 倾听期满且已收到处理信号
    Listen --> Answer : 倾听期满且回答已就绪
    Listen --> Quiet : 期满无后续或会话清理
    Process --> Answer : 当前请求回答就绪
    Process --> Quiet : 请求失败或会话清理
    Answer --> Quiet : 呈现结束或会话清理
```

[CharacterLifeController.dispatch 与 endAi](../../../modules/character/core/character-controller.ts) 检查当前请求 ID 和阶段。重复的思考开始不会延长本次呈现。迟到的处理信号不能把回答切回处理。开始新的思考会重置旧的瞬时反馈和待展示结果。回答默认展示 2200 毫秒，结束时优先处理等待中的业务完成，其次才是当前请求的规划结果。请求失败会清掉规划结果、结束 AI 阶段并尝试呈现失败反馈。

[CharacterExperience](../../../modules/character/core/character-experience.ts) 独立维护思考阶段，10 秒转为等待，30 秒进入安抚。首次就绪信号只消费一次，在会话创建后 10 秒内、空闲且未悬停时才展示 900 毫秒欢迎效果。这些定时点不控制网络超时。

## 短反馈与空闲恢复

[CHARACTER_REACTION_POLICY](../../../modules/character/core/character-policy.ts) 按事件种类单独计算冷却。控制器仅在内部 AI 活动为空闲、优先级不低于当前短反馈且冷却已过时接受。带请求 ID 的规划结果、忙碌时的业务完成按前述规则暂存。

| 事件 | 情绪与可见姿态 | 持续毫秒 | 冷却毫秒 | 优先级 |
| --- | --- | ---: | ---: | ---: |
| `user_clicked_character` | curious | 2000 | 800 | 1 |
| `suggestion_found` | curious | 2000 | 60000 | 1 |
| `planning_success` | happy | 4000 | 10000 | 2 |
| `planning_failed` | surprised | 1600 | 10000 | 2 |
| `business_completed` | excited → celebrating | 5000 | 0 | 2 |

[createCharacterSession](../../../modules/character/core/session.ts) 根据快照的 `nextUpdateAt` 调度，存在剩余展示时长时以最多 250 毫秒的间隔更新。每次重排都会改变计时票号，已失效的回调直接退出。真正空闲时在 15 秒检查一次，60 秒转入 `sleepy`。输入、正在进行的 AI 阶段和短反馈都会中断空闲计时。释放后 `emit` 返回空值。

## 只读快照如何显示

1. [CharacterView](../../../modules/character/components/CharacterView.tsx) 用 `useSyncExternalStore` 订阅。当前宿主使用 `CharacterLifeController`。视图也接受 [CharacterController](../../../modules/character/core/controller.ts) 的旧快照，其 [moment](../../../modules/character/core/moment.ts) 计时器不参与当前会话调度。
2. [resolveCharacterRenderModel](../../../modules/character/core/presentation/render-model.ts) 将活动、情绪、对话阶段、环境光开关和本地时段映射到素材与 [动作预设](../../../modules/character/core/presentation/motion-presets.ts)。十种姿态来自 [CHARACTER_VISUAL_STATES](../../../modules/character/core/types.ts)，其中 `shy` 有呈现定义，当前短反馈策略没有事件直接选择它。
3. [resolveCharacterAsset](../../../modules/character/core/presentation/asset-registry.ts) 先找专用立绘，再找 `main-neutral` 和任一可用立绘。默认表没有专用共情图，仍保留共情动作。若表内没有任何立绘则抛错。这里检查的是登记表条目，不探测图片下载结果。
4. [SpriteCharacterRenderer](../../../modules/character/components/SpriteCharacterRenderer.tsx) 最多保留上帧与本帧，依据 `visualIdentity` 变更切换。控制器记录的语义过渡为 300 毫秒，[画面淡入淡出](../../../modules/character/core/presentation/transition-resolver.ts) 默认 200 毫秒，首帧为零。[样式](../../../modules/character/components/character-motion.css) 响应减少动态效果偏好。[环境光开关](../../../modules/character/components/character-display.tsx) 由宿主 React 状态持有。

## 验证入口

运行 `pnpm module:character:test`，可按 [宿主事件桥](../../../desktop/verify-character-event-bridge.cjs)、[时钟接收者与释放](../../../desktop/verify-character-browser-clock.cjs)、[情绪与请求标识](../../../desktop/verify-character-life.cjs)、[控制器生命周期](../../../desktop/verify-character-state-lifecycle.cjs)、[交互阶段](../../../desktop/verify-character-experience.cjs) 和 [动作及素材](../../../desktop/verify-character-motion.cjs) 核对。
