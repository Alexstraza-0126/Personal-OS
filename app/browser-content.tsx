'use client';

import { useSyncExternalStore, type ReactNode } from 'react';

const subscribe = () => () => {};

// Home reads browser storage when constructing its state. Keep the server and
// hydration markup identical until the browser can render the workspace.
export function BrowserContent({ children }: { children: ReactNode }) {
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  return ready ? children : <p role="status">正在打开 persona…</p>;
}
