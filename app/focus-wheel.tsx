'use client';
/* oxlint-disable jsx-a11y/prefer-tag-over-role -- A scroll-snap wheel needs a custom ARIA listbox rather than a native select. */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

type WheelItem = { id: string; title: string; subtitle: string; note: string };
const ROW = 144;

export function FocusWheel({ items, index, onSelect, onOpen }: { items: WheelItem[]; index: number; onSelect: (index: number) => void; onOpen: (index: number) => void }) {
  const viewport = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drag = useRef<{ pointer: number; y: number; top: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [position, setPosition] = useState(index * ROW);
  const callbacks = useRef({ onSelect, onOpen, index });
  const itemKey = items.map((item) => item.id).join('|');
  const previousItems = useRef<string | null>(null);
  useLayoutEffect(() => { callbacks.current = { onSelect, onOpen, index }; });
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || previousItems.current === itemKey) return;
    previousItems.current = itemKey;
    if (timer.current) clearTimeout(timer.current);
    node.scrollTop = index * ROW;
    setPosition(index * ROW);
  }, [itemKey, index]);
  useEffect(() => {
    const node = viewport.current;
    if (node && Math.abs(node.scrollTop - index * ROW) > 1) {
      node.scrollTo({ top: index * ROW, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }
  }, [index]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const finishDrag = () => {
    const node = viewport.current;
    const gesture = drag.current;
    if (!node || !gesture) return;
    drag.current = null;
    node.removeAttribute('data-dragging');
    if (node.hasPointerCapture(gesture.pointer)) node.releasePointerCapture(gesture.pointer);
    if (!gesture.moved) return;
    suppressClick.current = true;
    const next = Math.max(0, Math.min(items.length - 1, Math.round(node.scrollTop / ROW)));
    callbacks.current.onSelect(next);
    node.scrollTo({ top: next * ROW, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };

  return <div className="transparent-wheel" ref={viewport} role="listbox" aria-label="滚动选择今日事项" aria-activedescendant={`focus-option-${index}`} tabIndex={0}
    onPointerDown={(event) => {
      suppressClick.current = false;
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      if (timer.current) clearTimeout(timer.current);
      drag.current = { pointer: event.pointerId, y: event.clientY, top: event.currentTarget.scrollTop, moved: false };
    }}
    onPointerMove={(event) => {
      const gesture = drag.current;
      if (!gesture || gesture.pointer !== event.pointerId) return;
      const delta = gesture.y - event.clientY;
      if (!gesture.moved && Math.abs(delta) < 5) return;
      gesture.moved = true;
      suppressClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.setAttribute('data-dragging', 'true');
      event.currentTarget.scrollTop = gesture.top + delta;
    }}
    onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}
    onPointerLeave={() => { if (drag.current && !drag.current.moved) finishDrag(); }}
    onClickCapture={(event) => { if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); } }}
    onKeyDown={(event) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'Enter') { callbacks.current.onOpen(index); return; }
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1);
      callbacks.current.onSelect(Math.max(0, Math.min(items.length - 1, next)));
    }}
    onScroll={(event) => {
      const node = event.currentTarget;
      setPosition(node.scrollTop);
      if (timer.current) clearTimeout(timer.current);
      if (drag.current) return;
      timer.current = setTimeout(() => {
        const next = Math.max(0, Math.min(items.length - 1, Math.round(node.scrollTop / ROW)));
        if (next !== callbacks.current.index) callbacks.current.onSelect(next);
      }, 180);
    }}>
    {items.map((item, itemIndex) => {
      const distance = Math.min(2, Math.abs(itemIndex - position / ROW));
      return <div key={item.id} id={`focus-option-${itemIndex}`} role="option" tabIndex={-1} onKeyDown={(event) => { if (event.key === 'Enter') { event.stopPropagation(); callbacks.current.onOpen(itemIndex); } }} aria-selected={index === itemIndex} className="transparent-wheel-item"
        style={{ opacity: 1 - distance * .4, transform: `scale(${1 - distance * .12}) rotateX(${Math.max(-1, Math.min(1, itemIndex - position / ROW)) * -18}deg)` }}
        onClick={() => { if (Math.abs(itemIndex - position / ROW) < .05) callbacks.current.onOpen(itemIndex); else callbacks.current.onSelect(itemIndex); }}>
        <small>{item.subtitle}</small><strong title={item.title}>{item.title}</strong><em>{item.note}</em>
      </div>;
    })}
  </div>;
}
