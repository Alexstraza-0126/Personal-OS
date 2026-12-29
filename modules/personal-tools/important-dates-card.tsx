import { CalendarClock, ChevronRight, Plus } from 'lucide-react';
import { countdownLabel } from './important-dates';
import type { CountdownItem } from './contracts';
import './important-dates.css';

export function ImportantDatesCard({ items, onOpen, onManage }: { items: CountdownItem[]; onOpen: (item: CountdownItem) => void; onManage: () => void }) {
  return <section className="important-dates-card" aria-label="近期重要日">
    <header><h2><CalendarClock size={17} />重要日</h2><button aria-label="管理重要日" onClick={onManage}>管理<ChevronRight size={14} /></button></header>
    {items.length ? <div className="countdown-items">{items.map(item => <button key={item.key} className={`countdown-item ${item.days <= 1 ? 'countdown-soon' : ''}`} onClick={() => onOpen(item)}>
      <span><strong>{item.title}</strong><small>{item.date}{item.time && ` ${item.time.slice(0, 5)}`} · {item.source}{item.high ? ' · 高优先级' : ''}</small></span><b>{countdownLabel(item.days)}</b>
    </button>)}</div> : <div className="countdown-empty"><p>把值得期待的日子，放在这里</p><button onClick={onManage}><Plus size={14} />添加重要日期</button></div>}
  </section>;
}
