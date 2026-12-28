import type { PickerList, ToolsError, ToolsSnapshot } from './contracts';

export type PendingTitle = {
  id: string;
  value: string;
  basis: ToolsSnapshot | null;
};

export function reconcilePendingTitle(
  pendingTitle: PendingTitle | null,
  lists: readonly Pick<PickerList, 'id'>[],
  errorCode?: ToolsError['code'],
): PendingTitle | null {
  if (!pendingTitle) return null;
  if (errorCode === 'NOT_FOUND') return null;
  if (!lists.some(item => item.id === pendingTitle.id)) return null;
  return pendingTitle;
}

export function resolveEditingTitle(
  pendingTitle: PendingTitle | null,
  active: Pick<PickerList, 'id' | 'title'> | undefined,
): string {
  return (pendingTitle?.id === active?.id ? pendingTitle?.value : active?.title) ?? '';
}

export function isPickerControlsDisabled(
  busy: boolean,
  ready: boolean,
  pendingTitle: PendingTitle | null,
  lists: readonly Pick<PickerList, 'id'>[],
  errorCode?: ToolsError['code'],
): boolean {
  return busy || !ready || Boolean(reconcilePendingTitle(pendingTitle, lists, errorCode));
}
