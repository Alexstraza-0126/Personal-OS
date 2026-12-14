import type { ViteHotContext } from 'vite/types/hot.d.ts';
import type { HmrSnapshot } from './types';

export const unavailableHmr: HmrSnapshot = { vite: 'unavailable', hmr: 'unavailable', updateCount: 0, lastUpdatedAt: null };

export function createHmrObserver(hot: Pick<ViteHotContext, 'on' | 'off' | 'send'>,
  now: () => string = () => new Date().toISOString(), previous?: HmrSnapshot) {
  let state: HmrSnapshot = { vite: 'connecting', hmr: 'idle', updateCount: previous?.updateCount ?? 0, lastUpdatedAt: previous?.lastUpdatedAt ?? null };
  const listeners = new Set<() => void>();
  let request = 0, requestId = '';
  const update = (patch: Partial<HmrSnapshot>) => {
    state = { ...state, ...patch };
    listeners.forEach(listener => { try { listener(); } catch { /* A diagnostics subscriber cannot break HMR. */ } });
  };
  const ping = () => {
    requestId = `diagnostics-${++request}`;
    try { hot.send('qishi:diagnostics:ping', { requestId }); } catch { update({ vite: 'disconnected' }); }
  };
  const connected = () => { update({ vite: 'connected' }); ping(); };
  const disconnected = () => update({ vite: 'disconnected' });
  const before = () => update({ hmr: 'updating' });
  const after = () => update({ hmr: 'idle', updateCount: state.updateCount + 1, lastUpdatedAt: now() });
  const failure = () => update({ hmr: 'error' });
  const reload = () => update({ hmr: 'reloading' });
  const pong = (packet: unknown) => {
    if ((packet as { requestId?: unknown } | null)?.requestId === requestId) update({ vite: 'connected' });
  };
  hot.on('vite:ws:connect', connected); hot.on('vite:ws:disconnect', disconnected);
  hot.on('vite:beforeUpdate', before); hot.on('vite:afterUpdate', after);
  hot.on('vite:error', failure); hot.on('vite:beforeFullReload', reload); hot.on('qishi:diagnostics:pong', pong);
  ping();
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose: () => {
      hot.off('vite:ws:connect', connected); hot.off('vite:ws:disconnect', disconnected);
      hot.off('vite:beforeUpdate', before); hot.off('vite:afterUpdate', after);
      hot.off('vite:error', failure); hot.off('vite:beforeFullReload', reload); hot.off('qishi:diagnostics:pong', pong);
      listeners.clear();
    },
  };
}
