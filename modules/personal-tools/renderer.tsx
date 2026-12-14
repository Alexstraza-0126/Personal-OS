import { useSyncExternalStore } from 'react';
import type { ImportantDatesProps } from './contracts';
import { importantDates } from './important-dates';
import { ImportantDatesCard } from './important-dates-card';
import './management.css';
export { MilestoneManager } from './milestone-manager';
export { PickerManager } from './picker-manager';

const subscribeToStaticSnapshot = () => () => {};

export function ImportantDates({ source, clock, onOpen, onManage }: ImportantDatesProps) {
  const { tasks, events, milestones } = useSyncExternalStore(
    source.subscribe ?? subscribeToStaticSnapshot, source.getSnapshot, source.getSnapshot,
  );
  const items = importantDates(tasks, events, milestones, clock.now());
  return <ImportantDatesCard items={items} onOpen={onOpen} onManage={onManage} />;
}
