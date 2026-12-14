import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { ImportantDatesProps } from './index';

const renderer = () => import('./renderer');
type ToolsRenderer = Awaited<ReturnType<typeof renderer>>;
type MilestoneProps = Parameters<ToolsRenderer['MilestoneManager']>[0];
type PickerProps = Parameters<ToolsRenderer['PickerManager']>[0];

const milestones = {
  id: 'personal-tools.milestones.manage', title: '重要日',
  load: async () => ({ default: (await renderer()).MilestoneManager }),
} satisfies RendererContribution<MilestoneProps>;
const picker = {
  id: 'personal-tools.picker.manage', title: '随机抽取',
  load: async () => ({ default: (await renderer()).PickerManager }),
} satisfies RendererContribution<PickerProps>;
const importantDates = {
  id: 'personal-tools.important-dates', title: '重要日',
  load: async () => ({ default: (await renderer()).ImportantDates }),
} satisfies RendererContribution<ImportantDatesProps>;

export const personalTools = {
  id: 'personal-tools',
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [milestones, picker],
  navigation: [{
    id: 'personal-tools.important-dates.manage',
    target: milestones.id,
    title: '重要日',
    label: '重要日倒计时',
  }, {
    id: 'personal-tools.picker.open',
    target: picker.id,
    title: '抽取',
    label: '随机抽取',
  }],
  dashboardCards: [importantDates],
} as const satisfies ModuleManifest;
