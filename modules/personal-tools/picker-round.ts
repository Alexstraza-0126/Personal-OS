import type { PickerList } from './contracts';

type Round = { options: string[]; chosen: string[] };
export type Rounds = Record<string, Round | undefined>;

function matches(list: PickerList, round: Round | undefined): round is Round {
  return round?.options?.length === list.options.length &&
    round.options.every((item, index) => item === list.options[index]);
}

function chosen(list: PickerList, rounds: Rounds) {
  const round = rounds[list.id];
  return matches(list, round) ? round.chosen : [];
}

// Discard changed snapshots once, even if a later edit restores the original list.
export function reconcileRounds(lists: PickerList[], rounds: Rounds): Rounds {
  const current = new Map(lists.map(list => [list.id, list]));
  let next = rounds;
  for (const id of Object.keys(rounds)) {
    const list = current.get(id);
    if (list && matches(list, rounds[id])) continue;
    if (next === rounds) next = { ...rounds };
    delete next[id];
  }
  return next;
}

export function remainingChoices(list: PickerList, rounds: Rounds) {
  const remaining = new Set(list.options);
  for (const value of chosen(list, rounds)) remaining.delete(value);
  return [...remaining];
}

export function finishChoice(list: PickerList, rounds: Rounds, result: string): Rounds {
  if (!remainingChoices(list, rounds).includes(result)) return rounds;
  return { ...rounds, [list.id]: { options: list.options.slice(), chosen: [...chosen(list, rounds), result] } };
}
