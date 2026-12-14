import type { ComponentProps } from 'react';
import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { ChatLog } from './renderer';

const view = {
  id: 'assistant.view', title: '对话',
  load: async () => ({ default: (await import('./renderer')).ChatLog }),
} satisfies RendererContribution<ComponentProps<typeof ChatLog>>;

export const assistant = {
  id: 'assistant', contractVersion: 1, requires: [], optional: [],
  pages: [view], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
