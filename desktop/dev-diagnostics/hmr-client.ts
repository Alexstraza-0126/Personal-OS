/// <reference types="vite/client" />
import { createHmrObserver, unavailableHmr } from './hmr-observer';
import type { HmrSnapshot } from './types';

let observer: ReturnType<typeof createHmrObserver> | undefined;
if (import.meta.hot && typeof window !== 'undefined' && window.qishiDesktop?.devDiagnostics) {
  const data = import.meta.hot.data as Record<string, unknown>;
  observer = createHmrObserver(import.meta.hot, undefined, data.diagnosticsHmr as HmrSnapshot | undefined);
  import.meta.hot.dispose(() => {
    data.diagnosticsHmr = observer?.getSnapshot(); observer?.dispose();
  });
}

// Observe only: no accept(), invalidate(), socket replacement or custom reload behavior.
export const getHmrSnapshot = () => observer?.getSnapshot() ?? unavailableHmr;
export const subscribeHmr = (listener: () => void) => observer?.subscribe(listener) ?? (() => {});
