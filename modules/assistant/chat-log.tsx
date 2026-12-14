'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function ChatLog({ children, count, busy, lastRole }: { children: ReactNode; count: number; busy: boolean; lastRole?: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const previousCount = useRef(count);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const sentMessage = count > previousCount.current && lastRole === 'user';
    previousCount.current = count;
    if (following.current || sentMessage) {
      node.scrollTop = node.scrollHeight;
      following.current = true;
    }
  }, [count, busy, lastRole]);

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (following.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return <div className="chat-log" ref={viewport} onScroll={(event) => {
    const node = event.currentTarget;
    following.current = node.scrollHeight - node.clientHeight - node.scrollTop <= 48;
  }}>{children}</div>;
}
