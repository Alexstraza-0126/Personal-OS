import type { ComponentType } from 'react';

export type RendererContribution<Props> = Readonly<{
  id: string;
  title: string;
  // The component owns its subscriptions and resources for the lifetime of the mounted slot.
  load: () => Promise<{ default: ComponentType<Props> }>;
}>;

export type ModuleManifest = Readonly<{
  id: string;
  contractVersion: number;
  planningFacts?: readonly import('./planning-facts').PlanningFactTool[];
  requires: readonly string[];
  optional: readonly string[];
  pages: readonly Readonly<{ id: string }>[];
  dashboardCards: readonly Readonly<{ id: string }>[];
  navigation: readonly Readonly<{ id: string; target: string; title: string; label: string }>[];
}>;

export type RendererModule<Props> = Omit<ModuleManifest, 'pages' | 'dashboardCards'> & Readonly<{
  pages: readonly RendererContribution<Props>[];
  dashboardCards: readonly RendererContribution<Props>[];
}>;

/** Self-contained pages and cards receive their ports from their own public entry. */
export type StandaloneModule = RendererModule<Record<never, never>> & Readonly<{
  standalone: true;
  context?: Readonly<{ title: string; readSummary: () => Promise<string> }>;
}>;
