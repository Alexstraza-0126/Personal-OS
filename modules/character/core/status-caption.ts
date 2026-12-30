import type { CharacterRenderModel } from './presentation/render-model';

export type CharacterStatusTone = 'calm' | 'active' | 'warm' | 'celebrate' | 'rest' | 'alert';

export type CharacterStatusCaption = Readonly<{
  label: string;
  detail: string;
  announcement: string;
  tone: CharacterStatusTone;
}>;

export type CharacterStatusModelInput = Pick<CharacterRenderModel, 'state'>
  & Partial<
    Pick<
      CharacterRenderModel,
      | 'mood'
      | 'semanticState'
      | 'conversationPhase'
      | 'empathyActive'
      | 'thinkingStage'
      | 'startupActive'
      | 'interactionState'
      | 'interactionSequence'
      | 'timeContext'
      | 'transition'
    >
  >;

function caption(label: string, detail: string, tone: CharacterStatusTone): CharacterStatusCaption {
  return Object.freeze({ label, detail, announcement: `${label}：${detail}`, tone });
}

/** Pure accessible companion status summary for aria-live="polite" presentation. */
export function describeCharacterStatus(model: CharacterStatusModelInput): CharacterStatusCaption {
  switch (model.state) {
    case 'celebrating':
      return caption('轻度庆祝', '完成了一项安排，继续保持好节奏', 'celebrate');
    case 'happy':
      return caption('心情愉悦', '节奏顺畅，随时可以确认下一步', 'celebrate');
    case 'reminding':
      return caption('轻声提醒', '有一项临近事项值得留意', 'alert');
    case 'surprised':
      return caption('留意异常', '刚才没有顺利完成，可以调整后再试', 'alert');
    case 'thinking':
      if (model.thinkingStage === 'reassuring') {
        return caption('思考中', '内容较复杂，正在耐心为你梳理', 'active');
      }
      if (model.thinkingStage === 'waiting') {
        return caption('思考中', '正在细致整理细节，请稍等片刻', 'active');
      }
      return caption('思考中', '正在结合你的日程与想法认真思考', 'active');
    case 'speaking':
      if (model.empathyActive) {
        return caption('温柔回应', '慢慢来，先一起理清眼前最重要的一步', 'warm');
      }
      return caption('回应中', '正在为你呈现整理好的回复', 'active');
    case 'listening':
      if (model.empathyActive) {
        return caption('专注陪伴', '我在认真听你说，不用着急', 'warm');
      }
      if (model.conversationPhase === 'listening') {
        return caption('倾听中', '已收到你的消息，正在认真聆听', 'active');
      }
      return caption('专注陪伴', '正在一旁安静倾听你的输入', 'active');
    case 'curious':
      if (model.transition?.waking) {
        return caption('醒来回应', '刚从休息中醒来，随时准备陪你', 'warm');
      }
      if (model.interactionSequence === 'attention-curious') {
        return caption('互动回应', '注意到你的招呼，随时可以聊聊', 'warm');
      }
      return caption('发现线索', '留意到一条值得查看的新动态', 'warm');
    case 'shy':
      return caption('轻轻点头', '安静守在一旁，随时回应你的需要', 'warm');
    case 'sleepy':
      return caption('休息中', '暂时小憩片刻，随时点击或输入唤醒', 'rest');
    case 'idle':
    default:
      if (model.startupActive) {
        return caption('准备就绪', '汐刻已就位，陪你开始今天的节奏', 'calm');
      }
      if (model.transition?.waking) {
        return caption('重新就位', '已恢复待机状态，随时陪你继续', 'calm');
      }
      if (model.interactionState === 'hovered') {
        return caption('专注陪伴', '点击可互动，或在右侧随时发起对话', 'calm');
      }
      if (model.timeContext === 'morning') {
        return caption('待机', '早安陪伴中，随时一起规划今天', 'calm');
      }
      if (model.timeContext === 'evening') {
        return caption('待机', '晚间轻声陪伴中，注意节奏与休息', 'calm');
      }
      return caption('待机', '安静陪伴中，随时为你整理安排', 'calm');
  }
}
