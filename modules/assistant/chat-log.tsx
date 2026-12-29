'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export function ChatLog({ children, count, busy, lastRole }: { children: ReactNode; count: number; busy: boolean; lastRole?: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [unread, setUnread] = useState(false);
  const previousCount = useRef(count);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const sentMessage = count > previousCount.current && lastRole === 'user';
    if (count > previousCount.current && lastRole === 'assistant' && !following.current) setUnread(true);
    if (count < previousCount.current || following.current || sentMessage) setUnread(false);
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

  return <div className="chat-log" tabIndex={-1} ref={viewport} onScroll={(event) => {
    const node = event.currentTarget;
    following.current = node.scrollHeight - node.clientHeight - node.scrollTop <= 48;
    if (following.current) setUnread(false);
  }}>{children}{unread && <button type="button" className="chat-jump-latest" onClick={() => {
    const node = viewport.current;
    if (!node) return;
    following.current = true;
    node.focus({ preventScroll: true });
    node.scrollTop = node.scrollHeight;
    setUnread(false);
  }}>有新回复，跳到最新</button>}</div>;
}
