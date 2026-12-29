import type { ImportantDate, MilestoneDraft, ToolsCommand, ToolsSnapshot } from './contracts';

export const blankMilestoneDraft: MilestoneDraft = { title: '', date: '', note: '', annual: false };

export type MilestoneEditState = {
  editing: ImportantDate | undefined;
  draft: MilestoneDraft;
  basis: ToolsSnapshot | null;
};

export function createMilestoneEditState(
  item: ImportantDate | undefined,
  snapshot: ToolsSnapshot | null,
): MilestoneEditState {
  return {
    editing: item,
    draft: item
      ? { title: item.title, date: item.date, note: item.note, annual: item.annual }
      : { ...blankMilestoneDraft },
    basis: snapshot,
  };
}

function sameMilestone(left: ImportantDate | undefined, right: ImportantDate): boolean {
  return left !== undefined &&
    left.id === right.id &&
    left.title === right.title &&
    left.date === right.date &&
    left.note === right.note &&
    left.annual === right.annual;
}

export function reconcileEditAfterDelete(
  state: MilestoneEditState,
  deletedId: string,
  next: ToolsSnapshot,
): MilestoneEditState {
  const { editing } = state;
  if (!editing) {
    return { ...state, basis: next };
  }
  if (editing.id === deletedId) {
    return createMilestoneEditState(undefined, next);
  }
  if (!state.basis || state.basis.generation !== next.generation || next.seq < state.basis.seq) {
    return state;
  }
  const persisted = next.values.milestones.find(item => item.id === editing.id);
  if (!sameMilestone(persisted, editing)) {
    return state;
  }
  return { ...state, basis: next };
}

export function reconcileEditAfterConflict(
  state: MilestoneEditState,
  commandType: ToolsCommand['type'],
  current: ToolsSnapshot,
): MilestoneEditState {
  if (commandType === 'saveMilestone' || !state.editing) {
    return { ...state, basis: current };
  }
  return state;
}
