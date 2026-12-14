import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { CHARACTER_VISUAL_STATES, createCharacterSession, type CharacterClock, type CharacterLifeEvent, type CharacterSession, type CharacterVisualState } from '../../modules/character';
import { CharacterDisplayOptions, useCharacterDisplay } from '../../modules/character/display';
import { CHARACTER_ASSETS, CharacterPortrait } from '../../modules/character/renderer';
import { CharacterPane } from '../../application/composition/renderer';
import { rendererModules } from '../../application/module-registry';
import { bindModuleSlot } from '../../application/renderer-shell/module-slot';

function previewRig() {
  type Handle = ReturnType<CharacterClock['schedule']>;
  let time = 0;
  let next = 0;
  let request = 'preview-0';
  let session: CharacterSession | null = null;
  let release: (() => void) | undefined;
  const timers = new Map<Handle, { callback: () => void; at: number }>();
  const listeners = new Set<() => void>();
  const clock: CharacterClock = {
    now: () => time,
    schedule: (callback, delay) => {
      const handle = ++next as unknown as Handle;
      timers.set(handle, { callback, at: time + delay });
      return handle;
    },
    cancel: handle => { timers.delete(handle); },
  };
  const notify = () => { for (const listener of listeners) listener(); };
  const emit = (event: CharacterLifeEvent) => session?.emit(event);
  function advance(duration: number) {
    const end = time + duration;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      time = due[1].at;
      due[1].callback();
    }
    time = end;
  }
  function start() {
    if (session) return;
    session = createCharacterSession(clock);
    release = session.source.subscribe(notify);
    emit({ type: 'morning_period' });
    emit({ type: 'system_ready' });
    notify();
  }
  function stop() {
    release?.();
    release = undefined;
    session?.dispose();
    session = null;
    notify();
  }
  function think() {
    request = `preview-${++next}`;
    emit({ type: 'user_message_received', requestId: request, empathy: true });
    emit({ type: 'ai_thinking_start', requestId: request });
  }
  const answer = () => emit({ type: 'ai_response_start', requestId: request });
  return {
    start, stop, emit, advance, think, answer,
    source: () => session?.source ?? null,
    snapshot: () => session?.source.getSnapshot() ?? null,
    timers: () => timers.size,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    fail: () => emit({ type: 'ai_request_failed', requestId: request }),
    overlap() {
      think();
      const expired = request;
      think();
      emit({ type: 'ai_response_start', requestId: expired });
      emit({ type: 'ai_request_failed', requestId: expired });
      advance(400);
    },
    fullConversation() {
      think();
      advance(400);
      answer();
    },
  };
}

const noSnapshot = () => null;
const missingPortrait = { ...CHARACTER_ASSETS, thinking: undefined };
const BrokenPane = bindModuleSlot({
  ...rendererModules.character.pages[0],
  load: async () => { throw new Error('Synthetic Character loader failure'); },
}, { available: true, missingOptional: [] });
const labels: Record<CharacterVisualState, string> = {
  idle: '空闲', listening: '倾听', thinking: '思考', speaking: '回答', happy: '开心',
  curious: '好奇', shy: '害羞', sleepy: '困倦', surprised: '惊讶', celebrating: '庆祝',
};

export function CharacterPreview() {
  const [rig] = useState(previewRig);
  const [pose, setPose] = useState<CharacterVisualState | 'live'>('live');
  const [missing, setMissing] = useState(false);
  const [failedLoad, setFailedLoad] = useState(false);
  const display = useCharacterDisplay();
  useEffect(() => { rig.start(); return rig.stop; }, [rig]);
  const snapshot = useSyncExternalStore(rig.subscribe, rig.snapshot, noSnapshot);
  const mountedSource = rig.source();
  const source = useMemo(() => {
    if (!snapshot || pose === 'live') return mountedSource;
    const frame = {
      ...snapshot, visualState: pose,
      mood: pose === 'idle' || pose === 'listening' || pose === 'speaking' ? 'neutral' as const
        : pose === 'celebrating' ? 'excited' as const : pose,
      previousVisualState: null, transition: null, remainingDuration: null,
      experience: { ...snapshot.experience, startupActive: false, thinkingStage: 'none' as const,
        clickAcknowledgement: false, conversation: { phase: 'none' as const, requestId: null, empathy: false, changedAt: null } },
    };
    return { getSnapshot: () => frame, subscribe: () => () => {} };
  }, [mountedSource, pose, snapshot]);

  function play(action: () => void) {
    setPose('live');
    action();
  }
  const Pane = failedLoad ? BrokenPane : CharacterPane;

  return <section className="ai-page character-preview">
    <h1>Character 角色预览</h1>
    <div className="preview-controls">
      <label>角色状态 <select value={pose} onChange={event => setPose(event.target.value as typeof pose)}>
        <option value="live">实时语义事件</option>
        {CHARACTER_VISUAL_STATES.map(state => <option key={state} value={state}>{labels[state]}</option>)}
      </select></label>
      <label><input type="checkbox" checked={missing} onChange={event => { setMissing(event.target.checked); if (event.target.checked) setPose('thinking'); }} />模拟缺少思考素材</label>
      <label><input type="checkbox" checked={failedLoad} onChange={event => { setFailedLoad(event.target.checked); setPose('live'); setMissing(false); }} />模拟角色模块加载失败</label>
      <CharacterDisplayOptions {...display} />
      <button type="button" onClick={() => play(mountedSource ? rig.stop : rig.start)}>{mountedSource ? '卸载角色' : '重新挂载角色'}</button>
      <output aria-label="角色计时器">{rig.timers()}</output>
    </div>
    <div className="preview-controls">
      <button onClick={() => play(() => rig.emit({ type: 'user_interaction_started' }))}>开始输入</button>
      <button onClick={() => play(() => rig.emit({ type: 'user_interaction_ended' }))}>结束输入</button>
      <button onClick={() => play(() => rig.think())}>模拟 AI 思考</button>
      <button onClick={() => play(rig.answer)}>模拟 AI 回答</button>
      <button onClick={() => play(rig.fail)}>模拟请求失败</button>
      <button onClick={() => play(() => rig.fullConversation())}>模拟完整对话</button>
      <button onClick={() => play(() => rig.overlap())}>模拟交错请求</button>
      <button onClick={() => play(() => rig.emit({ type: 'business_completed' }))}>任务完成已保存</button>
      <button onClick={() => play(() => rig.emit({ type: 'business_completed' }))}>日程已保存</button>
      <button onClick={() => play(() => rig.emit({ type: 'planning_failed' }))}>模拟保存失败</button>
      <button onClick={() => play(() => rig.emit({ type: 'idle_timeout' }))}>空闲与休息</button>
      <button onClick={() => rig.advance(500)}>前进 0.5 秒</button>
      <button onClick={() => rig.advance(6000)}>前进 6 秒</button>
      <button onClick={() => rig.advance(60000)}>前进 60 秒</button>
    </div>
    <div className="character-preview-stage">
      {source && (pose === 'live' && !missing
        ? <Pane source={source} ambientEnabled={display.ambientEnabled}
          onEnter={() => rig.emit({ type: 'user_hover_character' })} onLeave={() => rig.emit({ type: 'user_leave_character' })}
          onInteract={() => rig.emit({ type: 'user_clicked_character' })} />
        : <div className="ai-character-pane"><CharacterPortrait source={source}
          ambientEnabled={display.ambientEnabled} registry={missing ? missingPortrait : undefined} /></div>)}
    </div>
  </section>;
}
