import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Pause, Play, RotateCcw, TimerReset } from 'lucide-react';
import { DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../../components/ui/dialog';
import { Button } from '../../components/ui/button';
import { remainingSeconds } from '../calendar';
type Clock = () => number;
const monotonic = () => performance.now();
export function useFocusTimer(desktop: Pick<NonNullable<Window['qishiDesktop']>, 'recordActivity' | 'notify'> | undefined,
  focused: { id: string; taskId?: string | null } | undefined, showNotice: (message: string) => void, clock: Clock = monotonic) {
  const [pomodoroSeconds, setPomodoroSeconds] = useState(25 * 60);
  const [pomodoroMinutes, setPomodoroMinutes] = useState(25);
  const [pomodoroRunning, setPomodoroRunning] = useState(false);
  const [pomodoroPaused, setPomodoroPaused] = useState(false);
  const activitySessionId = useRef<string | null>(null);
  const pomodoroDeadline = useRef<number | null>(null);
  useEffect(() => {
    if (!pomodoroRunning) return;
    const refresh = () => { if (pomodoroDeadline.current !== null) setPomodoroSeconds(remainingSeconds(pomodoroDeadline.current, clock())); };
    const timer = window.setInterval(refresh, 250);
    window.addEventListener('focus', refresh);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [pomodoroRunning]);

  useEffect(() => {
    if (!pomodoroRunning || pomodoroSeconds > 0) return;
    const completion = window.setTimeout(() => {
      setPomodoroRunning(false);
      if (desktop && activitySessionId.current) {
        const sessionId = activitySessionId.current;
        activitySessionId.current = null;
        void desktop.recordActivity({ type: 'finish', sessionId }).catch(() => showNotice('专注已结束，但执行记录保存失败'));
      }
      showNotice('本轮专注完成，起来活动一下吧');
      if (desktop) void desktop.notify('番茄钟完成', '本轮专注已经结束，休息几分钟再继续。').catch(() => showNotice('本轮专注完成，但系统通知发送失败'));
    }, 0);
    return () => window.clearTimeout(completion);
  }, [pomodoroRunning, pomodoroSeconds]);
  const togglePomodoro = async () => {
    if (pomodoroRunning) {
      if (desktop && activitySessionId.current) {
        try { await desktop.recordActivity({ type: 'pause', sessionId: activitySessionId.current }); }
        catch { showNotice('暂停记录保存失败，请重试'); return; }
      }
      if (pomodoroDeadline.current !== null) setPomodoroSeconds(remainingSeconds(pomodoroDeadline.current, clock()));
      pomodoroDeadline.current = null;
      setPomodoroPaused(true);
      setPomodoroRunning(false);
    } else {
      if (desktop) {
        try {
          if (activitySessionId.current) await desktop.recordActivity({ type: 'resume', sessionId: activitySessionId.current });
          else {
            const session = await desktop.recordActivity({ type: 'start', taskId: focused?.taskId ?? undefined, blockId: focused?.id, source: 'pomodoro' });
            activitySessionId.current = session.id;
          }
        } catch (error) { showNotice(error instanceof Error ? error.message : '开始专注失败'); return; }
      }
      const seconds = pomodoroSeconds || pomodoroMinutes * 60;
      pomodoroDeadline.current = clock() + seconds * 1000;
      setPomodoroSeconds(seconds);
      setPomodoroPaused(false);
      setPomodoroRunning(true);
    }
  };

  const choosePomodoroMinutes = async (minutes: number) => {
    if (desktop && activitySessionId.current) {
      try { await desktop.recordActivity({ type: 'cancel', sessionId: activitySessionId.current }); }
      catch { showNotice('重置专注记录失败，请重试'); return; }
      activitySessionId.current = null;
    }
    pomodoroDeadline.current = null;
    setPomodoroRunning(false);
    setPomodoroPaused(false);
    setPomodoroMinutes(minutes);
    setPomodoroSeconds(minutes * 60);
  };

  return { pomodoroPaused: pomodoroPaused && pomodoroSeconds > 0, pomodoroSeconds, pomodoroMinutes, pomodoroRunning, togglePomodoro, choosePomodoroMinutes };
}

export function FocusTimerDialog({ pomodoroPaused, pomodoroSeconds, pomodoroMinutes, pomodoroRunning, choosePomodoroMinutes, togglePomodoro }: ReturnType<typeof useFocusTimer>) {
  return <DialogContent className="qishi-dialog pomodoro-dialog">
          <DialogHeader><div className="detail-icon ai"><TimerReset /></div><DialogTitle>番茄钟专注</DialogTitle><DialogDescription>选择一段专注时长。倒计时结束后会发送系统提醒。</DialogDescription></DialogHeader>
          <div className="pomodoro-presets">{[25, 45, 60].map((minutes) => <button key={minutes} className={pomodoroMinutes === minutes ? 'active' : ''} onClick={() => void choosePomodoroMinutes(minutes)}>{minutes}<small>分钟</small></button>)}</div>
          <div className="pomodoro-clock" style={{ '--pomodoro-progress': `${pomodoroMinutes ? (1 - pomodoroSeconds / (pomodoroMinutes * 60)) * 360 : 0}deg` } as CSSProperties}><span><small>{pomodoroRunning ? '专注中' : pomodoroSeconds === 0 ? '已完成' : pomodoroPaused ? '已暂停' : '准备开始'}</small><strong>{String(Math.floor(pomodoroSeconds / 60)).padStart(2, '0')}:{String(pomodoroSeconds % 60).padStart(2, '0')}</strong></span></div>
          <div className="pomodoro-actions"><Button variant="outline" onClick={() => void choosePomodoroMinutes(pomodoroMinutes)}><RotateCcw />重置</Button><Button onClick={() => { void togglePomodoro(); }}>{pomodoroRunning ? <Pause /> : <Play />}{pomodoroRunning ? '暂停' : pomodoroPaused ? '继续专注' : '开始专注'}</Button></div>
        </DialogContent>;
}
