import { shiftDate, validDate } from '../calendar/domain.mjs';

export type ProposalCardAction = {
  type: 'upsert' | 'holiday' | 'remove_holiday';
  kind?: 'event' | 'travel';
  id?: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  endDate?: string;
  courseIds?: string[];
  note?: string;
};

export type ProposalSelection = Record<number, boolean>;

export type PendingLocalChange<
  T extends ProposalCardAction = ProposalCardAction,
> = {
  actions: readonly T[];
  selection: ProposalSelection;
  cardKeys: readonly string[];
};

export type ProposalCardState<
  T extends ProposalCardAction = ProposalCardAction,
> = {
  actions: readonly T[];
  selection: ProposalSelection;
  cardKeys: readonly string[];
  nextKeyId: number;
  pendingConfirmIndices: readonly number[] | null;
  pendingLocalChange: PendingLocalChange<T> | null;
};

export function isActionSelected(
  selection: ProposalSelection,
  index: number,
): boolean {
  return !(Object.hasOwn(selection, index) && selection[index] === false);
}

function normalizeSelection(
  selection: ProposalSelection,
  length: number,
): ProposalSelection {
  const next: ProposalSelection = {};
  for (let i = 0; i < length; i += 1) {
    if (!isActionSelected(selection, i)) next[i] = false;
  }
  return next;
}

export function setActionSelected(
  selection: ProposalSelection,
  index: number,
  selected: boolean,
): ProposalSelection {
  const next: ProposalSelection = {};
  for (const key of Object.keys(selection)) {
    const i = Number(key);
    if (
      Number.isInteger(i) &&
      i >= 0 &&
      i !== index &&
      selection[i] === false
    ) {
      next[i] = false;
    }
  }
  if (!selected && Number.isInteger(index) && index >= 0) {
    next[index] = false;
  }
  return next;
}

function actionFingerprint(action: ProposalCardAction): string {
  return JSON.stringify([
    action.type,
    action.kind ?? '',
    action.id ?? '',
    action.title.trim(),
    action.date || '',
    action.endDate || '',
    action.startTime || '',
    action.endTime || '',
    action.note || '',
    action.courseIds ?? [],
  ]);
}

function sameActionsByFingerprint(
  left: readonly ProposalCardAction[],
  right: readonly ProposalCardAction[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every(
    (action, index) =>
      actionFingerprint(action) === actionFingerprint(right[index]),
  );
}

function matchSubsequenceIndices(
  previousFingerprints: readonly string[],
  nextFingerprints: readonly string[],
  previousSelection: ProposalSelection,
): number[] | null {
  const n = previousFingerprints.length;
  const m = nextFingerprints.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    Array.from({ length: m + 1 }, () => -1),
  );
  for (let i = 0; i <= n; i += 1) dp[i][m] = 0;

  for (let i = n - 1; i >= 0; i -= 1) {
    const uncheckedWeight = isActionSelected(previousSelection, i) ? 0 : 1;
    for (let j = m - 1; j >= 0; j -= 1) {
      let best = dp[i + 1][j];
      if (
        previousFingerprints[i] === nextFingerprints[j] &&
        dp[i + 1][j + 1] >= 0
      ) {
        const take = dp[i + 1][j + 1] + uncheckedWeight;
        if (take > best) best = take;
      }
      dp[i][j] = best;
    }
  }

  if (dp[0][0] < 0) return null;

  const matched: number[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const uncheckedWeight = isActionSelected(previousSelection, i) ? 0 : 1;
    if (
      previousFingerprints[i] === nextFingerprints[j] &&
      dp[i + 1][j + 1] >= 0 &&
      dp[i + 1][j + 1] + uncheckedWeight === dp[i][j]
    ) {
      matched.push(i);
      i += 1;
      j += 1;
    } else {
      i += 1;
    }
  }
  return matched;
}

function matchPreviousIndices(
  previousActions: readonly ProposalCardAction[],
  nextActions: readonly ProposalCardAction[],
  previousSelection: ProposalSelection,
  confirmedIndices?: readonly number[],
): Array<number | null> | null {
  if (!nextActions.length || !previousActions.length) return null;

  const previousFingerprints = previousActions.map(actionFingerprint);
  const nextFingerprints = nextActions.map(actionFingerprint);

  if (confirmedIndices && confirmedIndices.length > 0) {
    const confirmed = new Set(
      confirmedIndices.filter(
        (index) =>
          Number.isInteger(index) &&
          index >= 0 &&
          index < previousActions.length,
      ),
    );
    if (confirmed.size > 0) {
      const remainingIndices: number[] = [];
      for (let i = 0; i < previousActions.length; i += 1) {
        if (!confirmed.has(i)) remainingIndices.push(i);
      }
      if (
        remainingIndices.length === nextActions.length &&
        remainingIndices.every(
          (oldIndex, newIndex) =>
            previousFingerprints[oldIndex] === nextFingerprints[newIndex],
        )
      ) {
        return remainingIndices;
      }
    }
  }

  if (nextActions.length === previousActions.length) {
    if (
      previousFingerprints.every(
        (fingerprint, index) => fingerprint === nextFingerprints[index],
      )
    ) {
      return nextActions.map((_, index) => index);
    }
    return null;
  }

  if (nextActions.length < previousActions.length) {
    return matchSubsequenceIndices(
      previousFingerprints,
      nextFingerprints,
      previousSelection,
    );
  }

  // Exact prefix match handles appending a new draft card while preserving existing unchecked cards.
  if (
    previousFingerprints.every(
      (fingerprint, index) => fingerprint === nextFingerprints[index],
    )
  ) {
    return nextActions.map((_, index) =>
      index < previousActions.length ? index : null,
    );
  }

  return null;
}

export function removeActionAt<T extends ProposalCardAction>(
  actions: readonly T[],
  selection: ProposalSelection,
  removeIndex: number,
): { actions: T[]; selection: ProposalSelection } {
  if (
    !Number.isInteger(removeIndex) ||
    removeIndex < 0 ||
    removeIndex >= actions.length
  ) {
    return {
      actions: [...actions],
      selection: normalizeSelection(selection, actions.length),
    };
  }
  const nextActions = actions.filter((_, index) => index !== removeIndex);
  const nextSelection: ProposalSelection = {};
  for (let i = 0; i < actions.length; i += 1) {
    if (i === removeIndex) continue;
    if (!isActionSelected(selection, i)) {
      nextSelection[i < removeIndex ? i : i - 1] = false;
    }
  }
  return { actions: nextActions, selection: nextSelection };
}

export function reconcileSelection(
  previousActions: readonly ProposalCardAction[],
  nextActions: readonly ProposalCardAction[],
  previousSelection: ProposalSelection,
  confirmedIndices?: readonly number[],
): ProposalSelection {
  if (previousActions === nextActions) {
    return normalizeSelection(previousSelection, nextActions.length);
  }
  const mapping = matchPreviousIndices(
    previousActions,
    nextActions,
    previousSelection,
    confirmedIndices,
  );
  if (!mapping) return {};
  const nextSelection: ProposalSelection = {};
  for (let newIndex = 0; newIndex < mapping.length; newIndex += 1) {
    const oldIndex = mapping[newIndex];
    if (oldIndex !== null && !isActionSelected(previousSelection, oldIndex)) {
      nextSelection[newIndex] = false;
    }
  }
  return nextSelection;
}

export function createProposalCardState<T extends ProposalCardAction>(
  actions: readonly T[],
): ProposalCardState<T> {
  return {
    actions,
    selection: {},
    cardKeys: actions.map((_, index) => String(index)),
    nextKeyId: actions.length,
    pendingConfirmIndices: null,
    pendingLocalChange: null,
  };
}

export function reconcileProposalCardState<T extends ProposalCardAction>(
  state: ProposalCardState<T>,
  nextActions: readonly T[],
): ProposalCardState<T> {
  if (state.actions === nextActions) return state;

  if (
    state.pendingLocalChange &&
    sameActionsByFingerprint(state.pendingLocalChange.actions, nextActions)
  ) {
    return {
      actions: nextActions,
      selection: normalizeSelection(
        state.pendingLocalChange.selection,
        nextActions.length,
      ),
      cardKeys: state.pendingLocalChange.cardKeys,
      nextKeyId: state.nextKeyId,
      pendingConfirmIndices: null,
      pendingLocalChange: null,
    };
  }

  const mapping = matchPreviousIndices(
    state.actions,
    nextActions,
    state.selection,
    state.pendingConfirmIndices ?? undefined,
  );
  if (!mapping) {
    return {
      actions: nextActions,
      selection: {},
      cardKeys: nextActions.map((_, offset) =>
        String(state.nextKeyId + offset),
      ),
      nextKeyId: state.nextKeyId + nextActions.length,
      pendingConfirmIndices: null,
      pendingLocalChange: null,
    };
  }
  const selection: ProposalSelection = {};
  const cardKeys: string[] = [];
  let nextKeyId = state.nextKeyId;
  for (let newIndex = 0; newIndex < mapping.length; newIndex += 1) {
    const oldIndex = mapping[newIndex];
    if (oldIndex !== null) {
      cardKeys.push(state.cardKeys[oldIndex] ?? String(nextKeyId++));
      if (!isActionSelected(state.selection, oldIndex)) {
        selection[newIndex] = false;
      }
    } else {
      cardKeys.push(String(nextKeyId++));
    }
  }
  return {
    actions: nextActions,
    selection,
    cardKeys,
    nextKeyId,
    pendingConfirmIndices: null,
    pendingLocalChange: null,
  };
}

export function stageLocalEdit<T extends ProposalCardAction>(
  state: ProposalCardState<T>,
  nextActions: readonly T[],
): ProposalCardState<T> {
  return {
    ...state,
    pendingConfirmIndices: null,
    pendingLocalChange: {
      actions: nextActions,
      selection: state.selection,
      cardKeys: state.cardKeys,
    },
  };
}

export function stageLocalRemove<T extends ProposalCardAction>(
  state: ProposalCardState<T>,
  removeIndex: number,
): { state: ProposalCardState<T>; actions: T[] } {
  const removed = removeActionAt(state.actions, state.selection, removeIndex);
  const validRemove =
    Number.isInteger(removeIndex) &&
    removeIndex >= 0 &&
    removeIndex < state.actions.length;
  const nextKeys = validRemove
    ? state.cardKeys.filter((_, index) => index !== removeIndex)
    : [...state.cardKeys];
  return {
    actions: removed.actions,
    state: {
      ...state,
      pendingConfirmIndices: null,
      pendingLocalChange: {
        actions: removed.actions,
        selection: removed.selection,
        cardKeys: nextKeys,
      },
    },
  };
}

export function updateProposalStartDate<T extends ProposalCardAction>(
  action: T,
  nextDate: string,
): T {
  if (action.type === 'remove_holiday') {
    return { ...action, date: nextDate };
  }
  const isMidnightRollover =
    action.type === 'upsert' &&
    action.endTime === '00:00' &&
    action.startTime !== '00:00';
  const isImplicitSingleDay =
    action.type === 'upsert' && action.kind !== 'travel' && !action.endDate;
  const isExplicitSameDay =
    Boolean(action.date) && action.endDate === action.date;
  const isExplicitMidnightRollover =
    isMidnightRollover &&
    validDate(action.date) &&
    action.endDate === shiftDate(action.date, 1);

  if (
    isExplicitMidnightRollover ||
    (isImplicitSingleDay && isMidnightRollover)
  ) {
    return {
      ...action,
      date: nextDate,
      endDate: validDate(nextDate) ? shiftDate(nextDate, 1) : '',
    };
  }
  if (isExplicitSameDay || isImplicitSingleDay) {
    return {
      ...action,
      date: nextDate,
      endDate: nextDate,
    };
  }
  return { ...action, date: nextDate };
}
