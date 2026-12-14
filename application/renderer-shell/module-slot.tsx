import { Component, lazy, Suspense, type ReactNode } from 'react';
import type { RendererContribution } from '../../shared/contracts/renderer-module';
import type { ModuleAvailability } from './registry';

class ModuleBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function bindModuleSlot<Props extends object>(
  entry: RendererContribution<Props>, status: ModuleAvailability,
) {
  // React owns the instance lifetime: removing the slot unmounts its effects and subscriptions.
  const Entry = lazy(async () => entry.load());
  function notice(message: string) {
    return <output aria-label={entry.title}>{entry.title} · {message}</output>;
  }
  return function ModuleSlot(props: Props) {
    if (!status.available) return notice(status.reason);
    return (
      <ModuleBoundary fallback={notice('暂时无法加载')}>
        <Suspense fallback={notice('正在加载')}><Entry {...props} /></Suspense>
      </ModuleBoundary>
    );
  };
}
