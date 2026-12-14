import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getHmrSnapshot, subscribeHmr } from './hmr-client';
import type { DiagnosticsSnapshot } from './types';

export function useDeveloperDiagnostics(paused: boolean) {
  const api = typeof window === 'undefined' ? undefined : window.qishiDesktop?.devDiagnostics;
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null), [failed, setFailed] = useState(false);
  const reader = useRef<() => Promise<void>>(async () => {});
  const hmr = useSyncExternalStore(subscribeHmr, getHmrSnapshot, getHmrSnapshot);
  useEffect(() => {
    if (!api || paused) return;
    let mounted = true, running = false, requested = false;
    const read = async () => {
      if (running) { requested = true; return; }
      running = true;
      try {
        const next = await api.getSnapshot();
        if (mounted) { setSnapshot(next); setFailed(false); }
      } catch { if (mounted) setFailed(true); }
      finally {
        running = false;
        if (requested && mounted) { requested = false; void read(); }
      }
    };
    reader.current = read;
    const remove = api.onChanged(() => { void read(); });
    void read();
    return () => { mounted = false; reader.current = async () => {}; remove(); };
  }, [api, paused]);
  return { snapshot, failed, hmr, refresh: () => reader.current() };
}
