import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { CalendarWeekProps } from './renderer';

const week = {
  id: 'calendar.week',
  title: '周课表',
  load: async () => ({ default: (await import('./renderer')).CalendarWeek }),
} satisfies RendererContribution<CalendarWeekProps>;

export const calendar = {
  id: 'calendar', contractVersion: 1, planningFacts: [{ id: 'calendar.facts', permission: 'read', context: 'calendar' }], requires: [], optional: [],
  pages: [week], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
