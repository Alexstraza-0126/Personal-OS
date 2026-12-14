import type { ComponentProps } from 'react';
import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { DailyReviewPanel } from './renderer';

const view = {
  id: 'focus-review.view', title: '日复盘',
  load: async () => ({ default: (await import('./renderer')).DailyReviewPanel }),
} satisfies RendererContribution<ComponentProps<typeof DailyReviewPanel>>;

export const focusReview = {
  id: 'focus-review', contractVersion: 1, requires: [], optional: [],
  pages: [view], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
