import type { ComponentProps } from 'react';
import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { MemorySettings } from './renderer';

const view = {
  id: 'preferences.view', title: '偏好记忆',
  load: async () => ({ default: (await import('./renderer')).MemorySettings }),
} satisfies RendererContribution<ComponentProps<typeof MemorySettings>>;

export const preferences = {
  id: 'preferences', contractVersion: 1, requires: [], optional: [],
  pages: [view], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
