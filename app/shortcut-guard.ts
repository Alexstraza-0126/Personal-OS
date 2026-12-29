export type SearchShortcutAction = 'open' | 'close' | 'ignore';

export interface SearchShortcutState {
  modal: string | null;
  locked: boolean;
}

export function resolveSearchShortcutAction({ modal, locked }: SearchShortcutState): SearchShortcutAction {
  if (locked) return 'ignore';
  if (modal === null) return 'open';
  if (modal === 'search') return 'close';
  return 'ignore';
}
