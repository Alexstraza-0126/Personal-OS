'use client';

import { useEffect, useRef, useState } from 'react';
import {
  courseOccurrences,
  holidayForCourse,
  missingFields,
} from '../calendar/domain.mjs';
import type { CourseInput } from '../calendar/domain.mjs';
import type {
  PlanAction,
  ProposalOverlapPreview,
  ProposalOverlapConfirmation,
} from '@/lib/personal-os-model';
import type { TaskDraft } from '../tasks/domain.mjs';
import {
  createProposalCardState,
  isActionSelected,
  reconcileProposalCardState,
  setActionSelected,
  stageLocalEdit,
  stageLocalRemove,
  updateProposalStartDate,
  type ProposalCardState,
} from './proposal-card-state';
import { proposalFeedback } from './proposal-presentation';

type Props = {
  actions: PlanAction[];
  courses: CourseInput[];
  busy: boolean;
  error?: string;
  canContinue?: boolean;
  newTask?: TaskDraft | null;
  overlaps?: ProposalOverlapPreview | null;
  onDismissOverlaps?: () => void;
  onChange: (actions: PlanAction[]) => void;
  onConfirm: (
    indices: number[],
    confirmation?: ProposalOverlapConfirmation,
  ) => Promise<void>;
  onCancel: () => void;
};

export function PlanProposalCards({
  actions,
  courses,
  busy,
  error = '',
  canContinue = false,
  newTask,
  overlaps,
  onDismissOverlaps,
  onChange,
  onConfirm,
  onCancel,
}: Props) {
  const [cardState, setCardState] = useState<ProposalCardState<PlanAction>>(
    () => createProposalCardState(actions),
  );
  const effectiveState =
    cardState.actions === actions
      ? cardState
      : reconcileProposalCardState(cardState, actions);
  if (cardState.actions !== actions) {
    setCardState(effectiveState);
  }
  const { selection, cardKeys } = effectiveState;
  const [overlapAcceptance, setOverlapAcceptance] = useState<{
    preview: ProposalOverlapPreview | null;
    keys: Record<string, boolean>;
  }>({ preview: null, keys: {} });
  const accepted =
    overlapAcceptance.preview === overlaps ? overlapAcceptance.keys : {};
  const overlapRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (overlaps) overlapRef.current?.scrollIntoView({ block: 'nearest' });
  }, [overlaps]);
  const feedback = proposalFeedback(error, canContinue);
  const invalid = feedback?.invalid ?? false;
  const locked = busy || invalid;
  const feedbackRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) feedbackRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const ready = actions
    .map((action, index) => ({ index, ready: !missingFields(action).length }))
    .filter((item) => item.ready && isActionSelected(selection, item.index))
    .map((item) => item.index);
  const replaceAction = (index: number, nextAction: PlanAction) => {
    const nextActions = actions.map((action, i) =>
      i === index ? nextAction : action,
    );
    setCardState(stageLocalEdit(effectiveState, nextActions));
    onChange(nextActions);
  };
  const change = (index: number, patch: Partial<PlanAction>) =>
    replaceAction(index, { ...actions[index], ...patch });
  return (
    <section
      className={`proposal-cards${invalid ? ' is-invalid' : ''}`}
      aria-label="待确认安排"
    >
      <header>
        <div>
          <strong>待确认安排</strong>
          <p>
            {invalid
              ? '此草案已失效，需要重新规划。'
              : '核对后确认保存；保存前会再次校验。'}
          </p>
        </div>
      </header>
      {newTask && (
        <div className="proposal-new-task">
          <strong>将创建任务：{newTask.title}</strong>
          <p>
            状态：待接取 · 截止：
            {newTask.dueAt
              ? new Date(newTask.dueAt).toLocaleString('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                })
              : '未设置'}
          </p>
          <p>
            确认后同时创建任务与下方日程；取消不会创建。执行时间与截止日期分别保留。
          </p>
        </div>
      )}
      {feedback && (
        <div role="alert" className="proposal-error" ref={feedbackRef}>
          <strong>{feedback.title}</strong>
          <p>{feedback.message}</p>
          <small>{feedback.hint}</small>
          {invalid && (
            <button type="button" disabled={busy} onClick={onCancel}>
              取消此草案
            </button>
          )}
        </div>
      )}
      <div className="proposal-card-list">
        {actions.map((action, index) => {
          const missing = missingFields(action);
          const holiday = action.type !== 'upsert';
          const affected =
            holiday && action.type !== 'remove_holiday' && !missing.length
              ? courseOccurrences(courses).filter((course) =>
                  holidayForCourse(
                    [{ ...action, endDate: action.endDate! }],
                    course.date,
                    course.courseId,
                  ),
                )
              : [];
          return (
            <article
              className={`proposal-card ${missing.length ? 'needs-input' : ''}`}
              key={`${cardKeys[index] ?? index}:${action.type}`}
            >
              <div className="proposal-card-heading">
                <label>
                  <input
                    type="checkbox"
                    disabled={locked || !!missing.length}
                    checked={
                      !missing.length && isActionSelected(selection, index)
                    }
                    onChange={(event) => {
                      onDismissOverlaps?.();
                      setCardState({
                        ...effectiveState,
                        selection: setActionSelected(
                          selection,
                          index,
                          event.target.checked,
                        ),
                        pendingConfirmIndices: null,
                        pendingLocalChange: null,
                      });
                    }}
                  />
                  {action.type === 'remove_holiday'
                    ? '撤销假期'
                    : holiday
                      ? '假期标注 · 不占用时间'
                      : action.kind === 'travel'
                        ? '跨日行程'
                        : '个人安排'}
                </label>
                <span>
                  {invalid ? '已失效' : missing.length ? '待补充' : '可确认'}
                </span>
              </div>
              {action.note && (
                <details className="proposal-note">
                  <summary>
                    安排依据
                    {action.note.startsWith('Memory 偏好参考：')
                      ? ' · 用户确认保存的偏好'
                      : ''}
                  </summary>
                  <p>{action.note}</p>
                </details>
              )}
              <label>
                名称
                <input
                  disabled={locked}
                  value={action.title}
                  maxLength={120}
                  onChange={(event) =>
                    change(index, { title: event.target.value })
                  }
                />
              </label>
              {action.type !== 'remove_holiday' && (
                <div className="proposal-fields">
                  <label>
                    开始日期
                    <input
                      disabled={locked}
                      type="date"
                      value={action.date}
                      onChange={(event) =>
                        replaceAction(
                          index,
                          updateProposalStartDate(action, event.target.value),
                        )
                      }
                    />
                  </label>
                  {!holiday && (
                    <label>
                      {action.kind === 'travel' ? '出发时间' : '开始时间'}
                      <input
                        disabled={locked}
                        type="time"
                        value={action.startTime}
                        onChange={(event) =>
                          change(index, { startTime: event.target.value })
                        }
                      />
                    </label>
                  )}
                  <label>
                    结束日期
                    <input
                      disabled={locked}
                      type="date"
                      value={
                        action.endDate ||
                        (action.kind !== 'travel' && !holiday
                          ? action.date
                          : '')
                      }
                      onChange={(event) =>
                        change(index, { endDate: event.target.value })
                      }
                    />
                  </label>
                  {!holiday && (
                    <label>
                      {action.kind === 'travel' ? '返程时间' : '结束时间'}
                      <input
                        disabled={locked}
                        type="time"
                        value={action.endTime}
                        onChange={(event) =>
                          change(index, { endTime: event.target.value })
                        }
                      />
                    </label>
                  )}
                </div>
              )}
              {holiday && (
                <p className="proposal-course-note">
                  {action.type === 'remove_holiday'
                    ? '撤销后恢复相应课程的个人出席安排。'
                    : '课程记录保留 · 假期不出席。此标注不代表教务停课。'}
                </p>
              )}
              {affected.length > 0 && (
                <details>
                  <summary>涉及 {affected.length} 次课程 · 查看原记录</summary>
                  <ul>
                    {affected.map((course) => (
                      <li key={course.id}>
                        {course.date} {course.startTime} · {course.title}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {missing.length > 0 && (
                <output className="proposal-missing">
                  请补充{missing.join('、')}，也可以在聊天中告诉我。
                </output>
              )}
              <div className="proposal-card-actions">
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    const removed = stageLocalRemove(effectiveState, index);
                    setCardState(removed.state);
                    onChange(removed.actions);
                  }}
                >
                  移除草案
                </button>
              </div>
            </article>
          );
        })}
      </div>
      {overlaps && (
        <section
          className="proposal-overlaps"
          aria-label="核对时间重叠"
          ref={overlapRef}
        >
          <strong>这些安排存在时间重叠，尚未保存</strong>
          <p>
            可以修改上方时间，或逐项确认同时保留。不会修改课程、取消课程或添加假期。
          </p>
          <ul>
            {overlaps.conflicts.map((conflict) => (
              <li key={conflict.key}>
                <label>
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={!!accepted[conflict.key]}
                    onChange={(event) =>
                      setOverlapAcceptance((value) => ({
                        preview: overlaps,
                        keys: {
                          ...(value.preview === overlaps ? value.keys : {}),
                          [conflict.key]: event.target.checked,
                        },
                      }))
                    }
                  />
                  接受“{conflict.candidate.title}”与“{conflict.occupied.title}
                  ”的本次重叠
                </label>
                <p>
                  {conflict.candidate.title}：
                  {formatOverlapTime(conflict.candidate.startAt)} —{' '}
                  {formatOverlapTime(conflict.candidate.endAt)}
                </p>
                <p>
                  {conflict.occupied.kind === 'course' ? '课程' : '安排'} ·{' '}
                  {conflict.occupied.title}：
                  {formatOverlapTime(conflict.occupied.startAt)} —{' '}
                  {formatOverlapTime(conflict.occupied.endAt)}
                </p>
                <small>
                  重叠区间：{formatOverlapTime(conflict.startAt)} —{' '}
                  {formatOverlapTime(conflict.endAt)}（北京时间）
                </small>
              </li>
            ))}
          </ul>
          <p>
            仅对以上草案、事项及时间范围生效；修改时间或所选事项后需要重新核对。
          </p>
        </section>
      )}
      <footer>
        <span>
          {invalid
            ? '已失效 · 需要重新规划'
            : `${actions.length - ready.length} 项未选中或待补充`}
        </span>
        <div className="proposal-controls">
          <button type="button" disabled={busy} onClick={onCancel}>
            取消全部
          </button>
          <button
            type="button"
            disabled={
              locked ||
              !ready.length ||
              (!!overlaps &&
                !overlaps.conflicts.every((item) => accepted[item.key]))
            }
            onClick={() => {
              setCardState({
                ...effectiveState,
                pendingConfirmIndices: ready,
                pendingLocalChange: null,
              });
              void onConfirm(
                ready,
                overlaps
                  ? {
                      proposalId: overlaps.proposalId,
                      baseRevision: overlaps.baseRevision,
                      selectionKey: overlaps.selectionKey,
                      conflictKeys: overlaps.conflicts
                        .filter((item) => accepted[item.key])
                        .map((item) => item.key),
                    }
                  : undefined,
              );
            }}
          >
            {busy
              ? '正在保存…'
              : overlaps
                ? '仍然安排，允许时间重叠'
                : `确认 ${ready.length} 项`}
          </button>
        </div>
      </footer>
    </section>
  );
}

function formatOverlapTime(value: string) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}
