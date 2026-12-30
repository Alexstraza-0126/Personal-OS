'use client';
/* oxlint-disable jsx-a11y/label-has-associated-control -- Labels wrap the existing Input and Textarea primitives. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Dumbbell,
  LoaderCircle,
  Plus,
  Sparkles,
  Trash2,
  Utensils,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  availableWindows,
  dailyHealth,
  defaultHealth,
  exercise,
  exerciseKey,
  finishWorkout,
  HEALTH_RULES,
  modeExercises,
  switchWorkoutMode,
  normalizeWorkout,
  progression,
  recoveryLabel,
  statusLabel,
  workoutStatus,
  type CoachPreferences,
  type HealthData,
  type TrainingMode,
  type WorkoutSession,
} from './health';
import {
  interpretTrainingLog,
  recommendTraining,
  type AiJsonRequest,
  type CoachInput,
  type TrainingRecommendation,
} from './training-coach';
import { shanghaiClock } from '../../shared/time/clock';
import { clearWorkoutDraft, readWorkoutDraft, writeWorkoutDraft } from './workout-draft';
import { WorkoutRecordEditor } from './workout-record-editor';
import { candidateRows, groupLog, logTarget, mergeLog, type MergeAction, type MergeChoices, type MergeTargets } from './merge-log';
import { slotPrefill, trainingWindows } from './slot-prefill';
import { WorkoutHistory } from './workout-history';
import { repeatTraining } from './repeat-training';
import { isActualWorkout } from './workout-records';

type Summary = ReturnType<typeof dailyHealth>;
export function DailyHealthCard({
  summary,
  frequency,
  onTraining,
  onMeal,
}: {
  summary: Summary;
  frequency: number;
  onTraining: () => void;
  onMeal: () => void;
}) {
  return (
    <aside className="daily-health-card" aria-label="今日健康概览">
      <div>
        <Activity size={18} />
        <strong>
          {summary.next
            ? `${summary.next.startTime} · ${summary.next.title}`
            : summary.completed
              ? '今日训练已记录'
              : '今日健康'}
        </strong>
        <span>
          {summary.next ? `${summary.next.duration} 分钟 · ` : ''}恢复：
          {recoveryLabel[summary.recovery.status]}
        </span>
      </div>
      <p>
        {summary.mealCount ? <>记录摄入（含估算） · 热量 {Math.round(summary.consumed.calories)} /{' '}
        {summary.nutrition.targets.calories} · 蛋白质{' '}
        {Math.round(summary.consumed.protein)} /{' '}
        {summary.nutrition.targets.protein}g</> : '饮食暂无记录'} · 本周 {summary.weekCount} /{' '}
        {frequency} 次
      </p>
      <div>
        <Button variant="outline" onClick={onTraining}>
          <Dumbbell />
          {summary.next ? '开始 / 调整训练' : '今天练什么？'}
        </Button>
        <Button variant="ghost" onClick={onMeal}>
          <Utensils />
          记录饮食
        </Button>
      </div>
    </aside>
  );
}

export function HealthPanel({
  input,
  request,
  initialWorkoutId,
  onSave,
  onRecordSave,
  onRecordDelete,
  onHealth,
  onMeal,
}: {
  input: CoachInput;
  request?: AiJsonRequest;
  initialWorkoutId?: string;
  onSave: (workout: WorkoutSession, place: boolean) => boolean | Promise<boolean>;
  onRecordSave: (workout: WorkoutSession) => Promise<void>;
  onRecordDelete: (id: string) => Promise<void>;
  onHealth: (health: HealthData) => void | Promise<void>;
  onMeal: (date?: string) => void;
}) {
  const today = shanghaiClock(input.now).date;
  const initialRecord = input.workouts.find(item => item.id === initialWorkoutId && isActualWorkout(item));
  const [recordEditor, setRecordEditor] = useState<{ initial?: WorkoutSession } | null>(() => initialRecord ? { initial: initialRecord } : null);
  const summary = dailyHealth(
    today,
    input.base,
    input.meals,
    input.workouts,
    input.health,
    input.profile,
    input.now,
  );
  const [tab, setTab] = useState<
    'overview' | 'training' | 'history' | 'preferences'
  >(initialRecord ? 'history' : initialWorkoutId ? 'training' : 'overview');
  const [draftStart] = useState(() => readWorkoutDraft(initialWorkoutId, input.workouts));
  const [draft, setDraft] = useState<WorkoutSession | null>(initialRecord ? null : draftStart.draft);
  const [recommendation, setRecommendation] =
    useState<TrainingRecommendation | null>(null);
  const [mode, setMode] = useState<TrainingMode>('full');
  const [generating, setGenerating] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const busy = generating || parsing || submitting;
  const [message, setMessage] = useState(draftStart.recovered ? '已恢复上次未保存的训练草稿，请核对后继续' : '');
  const [preferences, setPreferences] = useState<CoachPreferences>(
    input.health.preferences,
  );
  const [recovery, setRecovery] = useState(
    () =>
      input.health.recovery.find((item) => item.date === today) || {
        date: today,
      },
  );
  const [parsedLog, setParsedLog] = useState<(Awaited<
    ReturnType<typeof interpretTrainingLog>
  > & { id: string; raw: string; token: number; rows: string }) | null>(null);
  const [choices, setChoices] = useState<MergeChoices>({});
  const [targets, setTargets] = useState<MergeTargets>({});
  const currentRows = candidateRows(draft?.exerciseEntries);
  useLayoutEffect(() => {
    if (parsedLog && parsedLog.rows !== currentRows) {
      setParsedLog(null);
      setChoices({});
      setTargets({});
      setMessage('动作列表已变化，请重新解析并核对目标行。');
    }
  }, [currentRows, parsedLog]);
  const unresolved = (parsedLog && parsedLog.rows !== currentRows) || parsedLog?.entries.some(entry =>
    logTarget(draft?.exerciseEntries ?? [], exerciseKey(entry.exercise), targets).unresolved,
  );
  const [percent, setPercent] = useState('100');
  const [feedback, setFeedback] = useState({
    fatigue: '',
    soreness: '',
    difficulty: '',
  });
  const [exerciseName, setExerciseName] = useState('');
  async function saveHealth(next: HealthData, message?: string) {
    try { await onHealth(next); if (message) setMessage(message); }
    catch (error) { setMessage(error instanceof Error ? error.message : '健康记录保存失败，请重试'); }
  }
  const generation = useRef(0);
  const savedDraft = useRef(draftStart.baseline);
  const panel = useRef<HTMLDivElement>(null);
  const latest = useRef({ input, draft });
  useLayoutEffect(() => {
    latest.current = { input, draft };
  });
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [tab]);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  useEffect(() => {
    if (!draft) { clearWorkoutDraft(); return; }
    writeWorkoutDraft(draft, savedDraft.current);
  }, [draft]);
  useEffect(() => {
    const preserve = () => {
      const current = latest.current.draft;
      if (!current || JSON.stringify(current) === savedDraft.current) return;
      writeWorkoutDraft(current, savedDraft.current);
    };
    window.addEventListener('beforeunload', preserve);
    return () => window.removeEventListener('beforeunload', preserve);
  }, []);
  const acceptSavedDraft = (value: WorkoutSession) => {
    savedDraft.current = JSON.stringify(value);
    clearWorkoutDraft();
    setDraft(value);
  };
  const open = (workout: WorkoutSession) => {
    if (busy) return;
    if (isActualWorkout(workout)) { setRecordEditor({ initial: workout }); setTab('history'); return; }
    generation.current++;
    const normalized = normalizeWorkout(workout);
    const persisted = input.workouts.some((item) => item.id === normalized.id);
    savedDraft.current = persisted ? JSON.stringify(normalized) : '';
    clearWorkoutDraft();
    setDraft(normalized);
    setParsedLog(null);
    setTab('training');
    setMessage('');
    setPercent(String(workout.completionPercent ?? 100));
    setFeedback({
      fatigue: String(workout.fatigue || ''),
      soreness: String(workout.soreness || ''),
      difficulty: String(workout.difficulty || ''),
    });
  };
  const updateExercise = (
    index: number,
    patch: Partial<NonNullable<WorkoutSession['exerciseEntries']>[number]>,
  ) => {
    if (draft)
      setDraft({
        ...draft,
        exerciseEntries: draft.exerciseEntries?.map((entry, i) =>
          i === index ? { ...entry, ...patch } : entry,
        ),
      });
  };
  const generate = async () => {
    if (busy) return;
    const token = ++generation.current;
    setGenerating(true);
    setMessage('正在综合空闲时段、恢复和训练历史…');
    const result = await recommendTraining(
      { ...input, now: new Date() },
      request,
    );
    if (token !== generation.current) return;
    if (
      latest.current.input.health !== input.health ||
      latest.current.input.workouts !== input.workouts ||
      latest.current.input.blocks !== input.blocks
    ) {
      setGenerating(false);
      setMessage('生成期间相关数据发生变化，请重新生成以使用最新状态');
      return;
    }
    setRecommendation(result);
    setMode('full');
    setGenerating(false);
    setMessage(result.warning || '建议已生成，尚未写入日程');
    void saveHealth({
      ...input.health,
      advice: [
        ...input.health.advice.filter((item) => item.date !== today),
        { date: today, text: result.reason, source: result.source },
      ].slice(-100),
    });
  };
  const openNewPlan = (next: WorkoutSession, slot?: ReturnType<typeof availableWindows>[number]) => {
    if (draft && JSON.stringify(draft) !== savedDraft.current &&
        !window.confirm(slot ? '当前训练有未保存修改，确定放弃并使用所选时间新建计划吗？' : '当前训练有未保存修改，确定放弃并复用历史训练吗？')) return;
    if (slot) Object.assign(next, slotPrefill(slot, input.health.preferences.duration));
    open(next);
  };
  const create = (
    plan?: TrainingRecommendation,
    variant: TrainingMode = mode,
    slot?: ReturnType<typeof availableWindows>[number],
  ) => {
    const duration = plan
      ? variant === 'full'
        ? plan.duration
        : Math.min(
            plan.duration,
            variant === 'short'
              ? HEALTH_RULES.training.short
              : HEALTH_RULES.training.minimum,
          )
      : input.health.preferences.duration;
    const next: WorkoutSession = {
      id: `workout-${crypto.randomUUID()}`,
      title: plan?.title || '我的训练',
      date: plan?.date || today,
      startTime: plan?.startTime || '18:00',
      duration,
      exercises: '',
      completed: false,
      status: 'planned',
      mode: variant,
      intensity: plan?.intensity || 'moderate',
      workoutType: plan?.workoutType || '综合',
      exerciseEntries: modeExercises(plan?.exercises || [], variant),
      fullPlan: plan
        ? { duration: plan.duration, exercises: plan.exercises }
        : undefined,
    };
    if (slot) openNewPlan(next, slot);
    else open(next);
  };
  const save = async (place: boolean, start = false) => {
    if (!draft || busy) return;
    const token = generation.current;
    const value = {
      ...draft,
      exercises:
        draft.exerciseEntries
          ?.map(
            (item) =>
              `${item.name} ${item.targetSets}×${item.minReps}–${item.maxReps}`,
          )
          .join('、') || draft.exercises,
      ...(start
        ? { startedAt: draft.startedAt || new Date().toISOString() }
        : {}),
    };
    setSubmitting(true);
    let saved = false;
    try { saved = await onSave(value, place); }
    catch (error) { setMessage(error instanceof Error ? error.message : '保存失败，请重试'); }
    finally { setSubmitting(false); }
    if (saved && latest.current.draft === draft && token === generation.current) {
      acceptSavedDraft(value);
      setRecommendation(null);
      setMessage(
        start
          ? '训练已开始，可以逐组记录；每次保存会保留进度'
          : '训练进度已保存',
      );
    }
  };
  const parseLog = async () => {
    if (busy || !draft?.rawLog?.trim()) return;
    const token = ++generation.current;
    setParsing(true);
    setParsedLog(null);
    setMessage('正在整理记录，确认前不会写入训练…');
    try {
      const result = await interpretTrainingLog(
        draft.rawLog,
        input.health.preferences.shareHealth ? request : undefined,
      );
      if (
        token === generation.current &&
        latest.current.draft?.id === draft.id && latest.current.draft.rawLog === draft.rawLog
      ) {
        setChoices({});
        setTargets({});
        setParsedLog({ ...result, rows: candidateRows(draft.exerciseEntries), entries: groupLog(result.entries), id: draft.id, raw: draft.rawLog, token });
        setMessage(`${result.source}解析完成，请核对再应用。`);
      } else if (token === generation.current)
        setMessage('原文已修改，请重新解析；旧结果未应用');
    } catch (error) {
      if (token === generation.current)
        setMessage(
          error instanceof Error ? error.message : '解析失败，请手动记录',
        );
    } finally {
      if (token === generation.current) setParsing(false);
    }
  };
  const complete = async () => {
    if (!draft) return;
    if (busy) return;
    const token = generation.current;
    setSubmitting(true);
    try {
      const value = finishWorkout(draft, {
        percent: Number(percent),
        actualDuration:
          draft.actualDuration ?? (Number(percent) === 0 ? 0 : draft.duration),
        fatigue: feedback.fatigue ? Number(feedback.fatigue) : undefined,
        soreness: feedback.soreness ? Number(feedback.soreness) : undefined,
        difficulty: feedback.difficulty
          ? Number(feedback.difficulty)
          : undefined,
        notes: draft.notes,
      });
      if (isActualWorkout(value)) {
        await onRecordSave(value);
        if (token !== generation.current || latest.current.draft !== draft) return;
        savedDraft.current = ''; clearWorkoutDraft(); setDraft(null); setTab('history');
        setMessage('实际锻炼已保存，可在历史中查看和编辑');
      } else if (await onSave(value, false) && token === generation.current && latest.current.draft === draft) {
        acceptSavedDraft(value);
        setRecommendation(null);
        setMessage('训练反馈已保存');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '请检查填写内容');
    } finally {
      setSubmitting(false);
    }
  };
  const windows = trainingWindows(today, input.blocks, input.now);

  return (
    <div className="health-page" ref={panel}>
      <nav className="health-tabs" aria-label="健康页面">
        <Button
          variant={tab === 'overview' ? 'default' : 'ghost'}
          onClick={() => setTab('overview')}
        >
          今日健康
        </Button>
        <Button
          variant={tab === 'training' ? 'default' : 'ghost'}
          onClick={() => setTab('training')}
        >
          训练执行
        </Button>
        <Button
          variant={tab === 'history' ? 'default' : 'ghost'}
          onClick={() => setTab('history')}
        >
          历史与进步
        </Button>
        <Button
          variant={tab === 'preferences' ? 'default' : 'ghost'}
          onClick={() => setTab('preferences')}
        >
          恢复与偏好
        </Button>
      </nav>
      <div className="health-heading"><span>训练计划与实际记录分别保存</span><Button onClick={() => { setRecordEditor({}); setTab('history'); }}><Plus />记录锻炼</Button></div>
      {recordEditor && <WorkoutRecordEditor key={recordEditor.initial?.id || 'new'} initial={recordEditor.initial} workouts={input.workouts} onSave={onRecordSave} onCancel={() => setRecordEditor(null)} />}
      {message && (
        <output className="health-message">
          {busy && <LoaderCircle className="spin" size={16} />}
          {message}
        </output>
      )}
      {tab === 'overview' && (
        <>
          <DailyHealthCard
            summary={summary}
            frequency={input.health.preferences.weeklyFrequency}
            onTraining={() =>
              summary.next ? open(summary.next) : void generate()
            }
            onMeal={onMeal}
          />
          <section className="health-section">
            <div className="health-heading">
              <h2>今天练什么？</h2>
              <Button disabled={busy} onClick={() => void generate()}>
                <Sparkles />
                {busy ? '分析中' : '生成今日建议'}
              </Button>
            </div>
            <p>
              {summary.advice?.text ||
                '会结合可用时间、近期表现、恢复自评和饮食记录。没有历史也可以开始。'}
            </p>
            <small>
              {input.health.preferences.shareHealth
                ? '健康摘要上传已开启；不发送日程标题或备注。'
                : '当前使用本地教练。可在偏好中允许健康摘要发给已配置的 AI。'}
            </small>
            {recommendation && (
              <div className="training-recommendation">
                <h3>{recommendation.title}</h3>
                <p>{recommendation.reason}</p>
                {recommendation.shouldTrain && (
                  <>
                    <p>
                      {recommendation.date} · {recommendation.startTime} ·{' '}
                      {mode === 'full'
                        ? recommendation.duration
                        : Math.min(
                            recommendation.duration,
                            mode === 'short' ? 30 : 12,
                          )}{' '}
                      分钟
                    </p>
                    <div className="health-actions">
                      {(['full', 'short', 'minimum'] as const).map((value) => (
                        <Button
                          key={value}
                          variant={mode === value ? 'default' : 'outline'}
                          onClick={() => setMode(value)}
                        >
                          {value === 'full'
                            ? '完整版'
                            : value === 'short'
                              ? '精简版'
                              : '保底版'}
                        </Button>
                      ))}
                    </div>
                    <ul>
                      {modeExercises(recommendation.exercises, mode).map(
                        (entry) => (
                          <li key={entry.id}>
                            {entry.name} · {entry.targetSets} × {entry.minReps}–
                            {entry.maxReps} ·{' '}
                            {entry.targetWeight || '徒手 / 自选'}
                            {entry.targetWeight ? 'kg' : ''}
                          </li>
                        ),
                      )}
                    </ul>
                    <Button onClick={() => create(recommendation)}>
                      调整并加入日程 / 开始训练
                    </Button>
                  </>
                )}
              </div>
            )}
          </section>
          <section className="health-section">
            <h3>饮食与恢复</h3>
            <p>{summary.nutrition.reason}</p>
            <p>{summary.mealAdvice}</p>
            <p>
              恢复：{recoveryLabel[summary.recovery.status]} ·{' '}
              {summary.recovery.reasons.join('；')}
            </p>
            <Button variant="outline" onClick={() => setTab('preferences')}>
              记录睡眠与恢复
            </Button>
          </section>
          <section className="health-section">
            <h3>近期可用训练窗口</h3>
            <p>已避开课程和已有事项，并预留前后10分钟；不会覆盖原日程。</p>
            <div className="health-windows">
              {windows.slice(0, 8).map((slot) => (
                <Button key={`${slot.date}-${slot.startTime}`} variant="outline" disabled={busy}
                  onClick={() => create(undefined, 'full', slot)}>
                  {slot.date} · {slot.startTime}–{slot.endTime} · 新建计划
                </Button>
              ))}
              {!windows.length && <p>近期没有足够连续时间，保留原日程。</p>}
            </div>
          </section>
        </>
      )}
      {tab === 'training' && (
        <>
          <div className="health-heading">
            <h2>训练执行</h2>
            <div className="health-actions">
              {draft && <Button variant="ghost" disabled={busy} onClick={() => { generation.current++; setParsedLog(null); clearWorkoutDraft(); setDraft(null); savedDraft.current = ''; setMessage('已放弃当前表单中的未保存修改'); }}>放弃当前草稿</Button>}
              <Button variant="outline" onClick={() => create()} disabled={busy}>
                <Plus />
                手动新建
              </Button>
            </div>
          </div>
          {!draft ? (
            <section className="health-section">
              <p>选择已有训练，或生成今天的计划。</p>
              {input.workouts
                .filter((item) => workoutStatus(item) === 'planned')
                .map((item) => (
                  <Button
                    key={item.id}
                    variant="outline"
                    onClick={() => open(item)}
                  >
                    {item.date} {item.title}
                  </Button>
                ))}
            </section>
          ) : (
            <fieldset disabled={submitting} aria-label="训练编辑" style={{ display: 'contents' }}>
              <section className="health-section">
                <div className="health-form-grid">
                  <label>
                    训练名称
                    <Input
                      value={draft.title}
                      disabled={submitting}
                      onChange={(e) =>
                        setDraft({ ...draft, title: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    日期
                    <Input
                      type="date"
                      value={draft.date}
                      onChange={(e) =>
                        setDraft({ ...draft, date: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    开始时间
                    <Input
                      type="time"
                      value={draft.startTime}
                      onChange={(e) =>
                        setDraft({ ...draft, startTime: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    计划时长（分钟）
                    <Input
                      type="number"
                      min={12}
                      max={120}
                      value={draft.duration}
                      onChange={(e) =>
                        setDraft({ ...draft, duration: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label>
                    类型
                    <Input
                      value={draft.workoutType || '综合'}
                      onChange={(e) =>
                        setDraft({ ...draft, workoutType: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    强度
                    <select
                      value={draft.intensity || 'moderate'}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          intensity: e.target
                            .value as WorkoutSession['intensity'],
                        })
                      }
                    >
                      <option value="low">低</option>
                      <option value="moderate">中</option>
                      <option value="high">高</option>
                    </select>
                  </label>
                </div>
                <div className="health-actions">
                  <Button disabled={busy} onClick={() => save(true)}>加入 / 更新日程</Button>
                  <Button variant="outline" disabled={busy} onClick={() => save(true, true)}>
                    开始训练
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      const slot = trainingWindows(today, input.blocks, input.now, draft.scheduleEventId).find(
                        (item) => item.minutes >= draft.duration,
                      );
                      if (slot) {
                        setDraft({
                          ...draft,
                          date: slot.date,
                          startTime: slot.startTime,
                        });
                        setMessage('已找到新的空闲时间，确认保存后生效');
                      } else setMessage('近期没有合适时段，可缩短训练');
                    }}
                  >
                    重新寻找空闲时间
                  </Button>
                </div>
                <div className="health-actions">
                  {(['full', 'short', 'minimum'] as const).map((variant) => (
                    <Button
                      key={variant}
                      variant={draft.mode === variant ? 'default' : 'outline'}
                      disabled={draft.exerciseEntries?.some(
                        (item) => item.sets.length > 0,
                      )}
                      onClick={() =>
                        setDraft(switchWorkoutMode(draft, variant))
                      }
                    >
                      {variant === 'full'
                        ? '完整版'
                        : variant === 'short'
                          ? '精简版'
                          : '保底版'}
                    </Button>
                  ))}
                </div>
                <small>
                  开始记录实际组数后保留动作，避免切换版本丢失记录。
                </small>
                <p>
                  {statusLabel[workoutStatus(draft)]} · 下一动作：
                  {draft.exerciseEntries?.find((entry) => !entry.done)?.name ||
                    '全部动作已标记'}
                </p>
              </section>
              <section className="health-section">
                <label>
                  用一句话记训练
                  <Textarea
                    value={draft.rawLog || ''}
                    disabled={submitting || generating}
                    onChange={(e) => {
                      if (submitting || generating) return;
                      generation.current++;
                      if (parsedLog || parsing) setMessage('原文已修改，请重新解析');
                      setParsedLog(null);
                      setParsing(false);
                      setDraft({ ...draft, rawLog: e.target.value });
                    }}
                    placeholder="卧推60公斤三组，8、8、7，最后一组RPE 9"
                  />
                </label>
                <Button
                  variant="outline"
                  disabled={busy || !draft.rawLog?.trim()}
                  onClick={() => void parseLog()}
                >
                  <Sparkles />
                  解析记录
                </Button>
                {parsedLog && (
                  <div className="health-log-preview">
                    {parsedLog.entries.map(entry => {
                      const key = exerciseKey(entry.exercise);
                      const { matches, target } = logTarget(draft.exerciseEntries ?? [], key, targets);
                      const count = target?.sets.length ?? 0;
                      if (matches.length < 2 && !count) return null;
                      return <fieldset key={key} disabled={busy}>
                        <legend>{entry.exercise} · 本次 {entry.sets.length} 组</legend>
                        {matches.length > 1 && <label>
                          选择要更新的同名动作
                          <select value={target?.id ?? ''} onChange={event => {
                            setTargets({ ...targets, [key]: event.target.value });
                            setChoices({ ...choices, [key]: 'keep' });
                          }}>
                            <option value="">请选择动作行</option>
                            {matches.map(item => <option key={item.id} value={item.id}>
                              第 {item.order + 1} 行 · {item.name} · 已有 {item.sets.length} 组
                            </option>)}
                          </select>
                        </label>}
                        {count > 0 && <label>
                          已有 {count} 组
                          <select value={Object.hasOwn(choices, key) ? choices[key] : 'keep'}
                            onChange={event => setChoices({ ...choices, [key]: event.target.value as MergeAction })}>
                            <option value="keep">保留原记录</option>
                            <option value="append">追加到已有组次</option>
                            <option value="replace">替换已有组次</option>
                          </select>
                        </label>}
                      </fieldset>;
                    })}
                    {parsedLog.entries.map((entry) => (
                      <p key={entry.exercise}>
                        {entry.exercise}：
                        {entry.sets
                          .map(
                            (set) =>
                              `${set.weight}kg × ${set.reps}${set.rpe ? ` / RPE ${set.rpe}` : ''}`,
                          )
                          .join('；')}
                      </p>
                    ))}
                    <Button
                      disabled={busy || unresolved}
                      onClick={async () => {
                        if (busy || unresolved) return;
                        if (parsedLog.rows !== candidateRows(latest.current.draft?.exerciseEntries) || parsedLog.token !== generation.current || parsedLog.id !== latest.current.draft?.id ||
                            parsedLog.raw !== latest.current.draft.rawLog) {
                          setParsedLog(null);
                          setMessage('原文已修改，请重新解析');
                          return;
                        }
                        let entries;
                        try { entries = mergeLog(draft.exerciseEntries ?? [], parsedLog.entries, choices, targets); }
                        catch (error) {
                          setMessage(error instanceof Error ? error.message : '请核对组次');
                          return;
                        }
                        if (entries.every((entry, i) => entry === draft.exerciseEntries?.[i])) {
                          setMessage('已保留原记录');
                          setParsedLog(null);
                          return;
                        }
                        const next = { ...draft, exerciseEntries: entries };
                        setSubmitting(true);
                        let saved = false;
                        try { saved = await onSave(next, false); }
                        catch (error) {
                          setMessage(error instanceof Error ? error.message : '保存失败，请重试');
                          return;
                        } finally { setSubmitting(false); }
                        if (latest.current.draft !== draft || generation.current !== parsedLog.token) return;
                        if (saved) {
                          acceptSavedDraft(next);
                          setParsedLog(null);
                          setMessage('已应用记录，可在下方逐组修改');
                        } else
                          setMessage(
                            '未应用解析结果，请检查动作数量及数据范围',
                          );
                      }}
                    >
                      确认应用到训练
                    </Button>
                    <Button variant="ghost" disabled={busy} onClick={() => setParsedLog(null)}>
                      取消
                    </Button>
                  </div>
                )}
              </section>
              {draft.exerciseEntries?.map((entry, index) => (
                <section
                  className="health-section exercise-card"
                  key={entry.id}
                >
                  <div className="health-heading">
                    <h3>
                      {index + 1}. {entry.name}
                    </h3>
                    <Button
                      variant={entry.done ? 'default' : 'outline'}
                      onClick={() =>
                        updateExercise(index, { done: !entry.done })
                      }
                    >
                      <Check />
                      {entry.done ? '已完成' : '标记动作完成'}
                    </Button>
                  </div>
                  <p>
                    {entry.targetSets} 组 × {entry.minReps}–{entry.maxReps} 次 ·{' '}
                    {entry.targetWeight || '徒手 / 自选'}
                    {entry.targetWeight ? 'kg' : ''} · RPE {entry.targetRPE} ·
                    组间休息 {entry.restSeconds} 秒
                  </p>
                  <p className="progression-note">
                    下次建议：
                    {
                      progression(
                        entry,
                        input.workouts.filter((item) => item.id !== draft.id),
                      ).reason
                    }
                  </p>
                  <details>
                    <summary>调整动作目标</summary>
                    <div className="health-form-grid">
                      <label>
                        动作名
                        <Input
                          value={entry.name}
                          onChange={(e) =>
                            updateExercise(index, { name: e.target.value })
                          }
                        />
                      </label>
                      {(
                        [
                          ['组数', 'targetSets'],
                          ['最低次数', 'minReps'],
                          ['最高次数', 'maxReps'],
                          ['重量 kg', 'targetWeight'],
                          ['目标 RPE', 'targetRPE'],
                          ['休息秒', 'restSeconds'],
                        ] as const
                      ).map(([label, key]) => (
                        <label key={key}>
                          {label}
                          <Input
                            type="number"
                            min={key === 'targetWeight' ? 0 : 1}
                            value={entry[key]}
                            onChange={(e) =>
                              updateExercise(index, {
                                [key]: Number(e.target.value),
                              })
                            }
                          />
                        </label>
                      ))}
                    </div>
                  </details>
                  <div className="set-table">
                    <div className="set-row set-labels">
                      <span>组</span>
                      <span>实际次数</span>
                      <span>重量 kg</span>
                      <span>RPE（选填）</span>
                      <span />
                    </div>
                    {entry.sets.map((set, setIndex) => (
                      <div className="set-row" key={setIndex}>
                        <span>{setIndex + 1}</span>
                        {(['reps', 'weight', 'rpe'] as const).map((key) => (
                          <Input
                            key={key}
                            aria-label={`${entry.name}第${setIndex + 1}组${key}`}
                            type="number"
                            min={key === 'rpe' ? 1 : 0}
                            max={key === 'rpe' ? 10 : key === 'reps' ? 50 : 300}
                            value={set[key] ?? ''}
                            onChange={(e) =>
                              updateExercise(index, {
                                sets: entry.sets.map((item, i) =>
                                  i === setIndex
                                    ? {
                                        ...item,
                                        [key]:
                                          key === 'rpe' && !e.target.value
                                            ? undefined
                                            : Number(e.target.value),
                                      }
                                    : item,
                                ),
                              })
                            }
                          />
                        ))}
                        <Button
                          aria-label="删除此组"
                          variant="ghost"
                          onClick={() =>
                            updateExercise(index, {
                              sets: entry.sets.filter((_, i) => i !== setIndex),
                            })
                          }
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    disabled={
                      entry.sets.length >= HEALTH_RULES.training.maxSets
                    }
                    onClick={() =>
                      updateExercise(index, {
                        sets: [
                          ...entry.sets,
                          { weight: entry.targetWeight, reps: entry.minReps },
                        ],
                      })
                    }
                  >
                    记录一组（预填目标，可修改）
                  </Button>
                </section>
              ))}
              <section className="health-section">
                <div className="health-inline">
                  <Input
                    aria-label="新动作名称"
                    value={exerciseName}
                    onChange={(e) => setExerciseName(e.target.value)}
                    placeholder="添加动作名称"
                  />
                  <Button
                    disabled={
                      !exerciseName.trim() ||
                      (draft.exerciseEntries?.length || 0) >= 10
                    }
                    onClick={() => {
                      setDraft({
                        ...draft,
                        exerciseEntries: [
                          ...(draft.exerciseEntries || []),
                          exercise(
                            exerciseName.trim(),
                            draft.exerciseEntries?.length || 0,
                          ),
                        ],
                      });
                      setExerciseName('');
                    }}
                  >
                    添加动作
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => save(false)}>
                    保存进度
                  </Button>
                </div>
              </section>
              <section className="health-section">
                <h3>结束训练 · 轻量反馈</h3>
                <div className="health-form-grid">
                  <label>
                    完成程度
                    <select
                      value={percent}
                      onChange={(e) => setPercent(e.target.value)}
                    >
                      <option value="100">100% 完成</option>
                      <option value="75">75% 部分完成</option>
                      <option value="50">50% 部分完成</option>
                      <option value="0">跳过</option>
                    </select>
                  </label>
                  <label>
                    实际分钟
                    <Input
                      type="number"
                      min={0}
                      max={360}
                      value={
                        draft.actualDuration ??
                        (percent === '0' ? 0 : draft.duration)
                      }
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          actualDuration: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  {(
                    [
                      ['疲劳', 'fatigue'],
                      ['酸痛', 'soreness'],
                      ['难度', 'difficulty'],
                    ] as const
                  ).map(([label, key]) => (
                    <label key={key}>
                      {label}
                      <select
                        value={feedback[key]}
                        onChange={(e) =>
                          setFeedback({ ...feedback, [key]: e.target.value })
                        }
                      >
                        <option value="">未填写</option>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <option key={n} value={n}>
                            {n} · {n === 1 ? '低' : n === 5 ? '高' : '中间'}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <label>
                  备注
                  <Textarea
                    value={draft.notes || ''}
                    onChange={(e) =>
                      setDraft({ ...draft, notes: e.target.value })
                    }
                  />
                </label>
                <p>
                  实际时长默认预填计划时长，请核对；完成度不会自动补造每组记录。
                </p>
                <Button disabled={busy} onClick={() => void complete()}>保存训练结果与反馈</Button>
              </section>
            </fieldset>
          )}
        </>
      )}
      {tab === 'history' && <WorkoutHistory input={input} today={today} onRepeat={(item, selected) => {
        const next = repeatTraining(item, today, `workout-${crypto.randomUUID()}`, selected);
        if (!next) {
          setMessage('这条记录没有可直接复用的动作明细，请在「训练执行」中手动新建计划。');
          return;
        }
        openNewPlan(next);
      }} onEdit={item => setRecordEditor({ initial: item })} onDelete={onRecordDelete} onMeal={onMeal} />}
      {tab === 'preferences' && (
        <>
          <section className="health-section">
            <h2>今天恢复得怎么样？</h2>
            <div className="health-form-grid">
              <label>
                昨晚睡眠（小时）
                <Input
                  type="number"
                  min={0}
                  max={24}
                  step={0.5}
                  value={recovery.sleep ?? ''}
                  onChange={(e) =>
                    setRecovery({
                      ...recovery,
                      sleep:
                        e.target.value === ''
                          ? undefined
                          : Number(e.target.value),
                    })
                  }
                />
              </label>
              {(['fatigue', 'soreness'] as const).map((key) => (
                <label key={key}>
                  {key === 'fatigue' ? '疲劳' : '酸痛'}
                  <select
                    value={recovery[key] ?? ''}
                    onChange={(e) =>
                      setRecovery({
                        ...recovery,
                        [key]: e.target.value
                          ? Number(e.target.value)
                          : undefined,
                      })
                    }
                  >
                    <option value="">未记录</option>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n} · {n === 1 ? '低' : n === 5 ? '高' : '中间'}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <Button
              onClick={() => {
                if (
                  recovery.sleep !== undefined &&
                  (!Number.isFinite(recovery.sleep) ||
                    recovery.sleep < 0 ||
                    recovery.sleep > 24)
                ) {
                  setMessage('睡眠应为0–24小时');
                  return;
                }
                void saveHealth({
                  ...input.health,
                  recovery: [
                    ...input.health.recovery.filter(
                      (item) => item.date !== today,
                    ),
                    { ...recovery, date: today },
                  ].slice(-730),
                }, '恢复自评已保存');
              }}
            >
              保存恢复记录
            </Button>
            <details>
              <summary>评分如何计算？</summary>
              <p>
                睡眠不足6小时、疲劳或酸痛达到4，各增加2个提示权重；近期训练较多或连续3天训练，各增加1。合计3及以上提示需恢复。只有睡眠至少7小时、疲劳及酸痛均不超过2，才显示良好；没有数据显示一般并提示资料不足。这是应用的保守规则，不是医学测量。
              </p>
            </details>
          </section>
          <section className="health-section">
            <h2>稳定训练偏好</h2>
            <div className="health-form-grid">
              {(
                [
                  ['目标', 'goal'],
                  ['可用器械', 'equipment'],
                  ['喜欢的动作（逗号分隔）', 'preferred'],
                  ['不喜欢的动作', 'disliked'],
                  ['场地 / 健身房限制', 'limitations'],
                ] as const
              ).map(([label, key]) => (
                <label key={key}>
                  {label}
                  <Input
                    maxLength={400}
                    value={preferences[key]}
                    onChange={(e) =>
                      setPreferences({ ...preferences, [key]: e.target.value })
                    }
                  />
                </label>
              ))}
              <label>
                偏好开始时间
                <Input
                  type="time"
                  value={preferences.preferredTime}
                  onChange={(e) =>
                    setPreferences({
                      ...preferences,
                      preferredTime: e.target.value,
                    })
                  }
                />
              </label>
              <label>
                偏好训练分钟
                <Input
                  type="number"
                  min={12}
                  max={120}
                  value={preferences.duration}
                  onChange={(e) =>
                    setPreferences({
                      ...preferences,
                      duration: Number(e.target.value),
                    })
                  }
                />
              </label>
              <label>
                每周次数
                <Input
                  type="number"
                  min={1}
                  max={7}
                  value={preferences.weeklyFrequency}
                  onChange={(e) =>
                    setPreferences({
                      ...preferences,
                      weeklyFrequency: Number(e.target.value),
                    })
                  }
                />
              </label>
            </div>
            <label className="health-checkbox">
              <input
                type="checkbox"
                checked={preferences.dynamicNutrition}
                onChange={(e) =>
                  setPreferences({
                    ...preferences,
                    dynamicNutrition: e.target.checked,
                  })
                }
              />
              显示训练日营养建议（仅供参考，不自动改变目标）
            </label>
            <label className="health-checkbox">
              <input
                type="checkbox"
                checked={preferences.shareHealth}
                onChange={(e) =>
                  setPreferences({
                    ...preferences,
                    shareHealth: e.target.checked,
                  })
                }
              />
              允许把训练、恢复和营养摘要发给已配置的 AI；不发送日程标题 /
              备注、饮食原文或身高体重。
            </label>
            <Button
              onClick={() => {
                if (
                  !Number.isInteger(preferences.duration) ||
                  preferences.duration < 12 ||
                  preferences.duration > 120 ||
                  !Number.isInteger(preferences.weeklyFrequency) ||
                  preferences.weeklyFrequency < 1 ||
                  preferences.weeklyFrequency > 7 ||
                  !/^([01]\d|2[0-3]):[0-5]\d$/.test(preferences.preferredTime)
                ) {
                  setMessage('请检查时长、频次和偏好时间');
                  return;
                }
                void saveHealth({ ...input.health, preferences }, '偏好已保存，AI 不会自动修改这些设置');
              }}
            >
              保存偏好
            </Button>
            <Button
              variant="ghost"
              onClick={() => setPreferences({ ...defaultHealth.preferences })}
            >
              恢复表单默认值
            </Button>
          </section>
        </>
      )}
      <p className="health-disclaimer">
        仅用于日常训练与饮食管理，不是医疗建议。出现疼痛、眩晕或明显不适请停止训练；身体有特殊情况时请咨询专业人员。
      </p>
    </div>
  );
}
