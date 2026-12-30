const crypto = require('node:crypto');

class FocusReviewStore {
  constructor(db, facts, transaction, validDate) {
    Object.assign(this, { db, facts, transaction, validDate });
  }

  recordSession(command, clock = new Date()) {
    return this.transaction(this.db, () => {
      const now = clock.toISOString();
      const session = command.sessionId && this.db.prepare('SELECT * FROM activity_sessions WHERE id=?').get(command.sessionId);
      if (command.type === 'start') {
        const id = command.id || crypto.randomUUID();
        if (this.db.prepare('SELECT id FROM activity_sessions WHERE id=?').get(id)) return { id, status: 'running' };
        if (this.db.prepare("SELECT id FROM activity_sessions WHERE status='running'").get()) throw new Error('已有正在进行的专注');
        const taskId = command.taskId && this.facts.hasTask(command.taskId) ? command.taskId : null;
        const blockId = command.blockId && this.facts.hasBlock(command.blockId) ? command.blockId : null;
        this.db.prepare('INSERT INTO activity_sessions(id,task_id,block_id,status,started_at,active_seconds,source,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id, taskId, blockId, 'running', now, 0, command.source || 'timer', now);
        this.db.prepare('INSERT INTO activity_segments(id,session_id,started_at) VALUES (?,?,?)').run(crypto.randomUUID(), id, now);
        return { id, status: 'running', activeSeconds: 0 };
      }
      if (!session) throw new Error('专注会话不存在');
      if (command.type === 'resume' && session.status === 'paused') {
        this.db.prepare("UPDATE activity_sessions SET status='running' WHERE id=?").run(session.id);
        this.db.prepare('INSERT INTO activity_segments(id,session_id,started_at) VALUES (?,?,?)').run(crypto.randomUUID(), session.id, now);
      } else if (['pause', 'finish', 'cancel'].includes(command.type) && ['running', 'paused'].includes(session.status)) {
        if (session.status === 'running') {
          const segment = this.db.prepare('SELECT * FROM activity_segments WHERE session_id=? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1').get(session.id);
          if (segment) {
            const seconds = Math.max(0, Math.floor((Date.parse(now) - Date.parse(segment.started_at)) / 1000));
            this.db.prepare('UPDATE activity_segments SET ended_at=? WHERE id=?').run(now, segment.id);
            this.db.prepare('UPDATE activity_sessions SET active_seconds=active_seconds+? WHERE id=?').run(seconds, session.id);
          }
        }
        const next = command.type === 'pause' ? 'paused' : command.type === 'finish' ? 'completed' : 'cancelled';
        this.db.prepare('UPDATE activity_sessions SET status=?,ended_at=? WHERE id=?').run(next, next === 'paused' ? null : now, session.id);
      } else throw new Error('专注会话状态不允许该操作');
      const row = this.db.prepare('SELECT * FROM activity_sessions WHERE id=?').get(session.id);
      return { id: row.id, status: row.status, activeSeconds: row.active_seconds, startedAt: row.started_at, endedAt: row.ended_at };
    });
  }

  hasFocusRecord(localDate) {
    if (!this.validDate(localDate)) throw new Error('复盘日期无效');
    const start = Date.parse(`${localDate}T00:00:00+08:00`);
    return Boolean(this.db.prepare(`
      SELECT 1 FROM activity_segments g JOIN activity_sessions s ON s.id=g.session_id
      WHERE s.status IN ('completed','interrupted') AND g.ended_at IS NOT NULL
        AND julianday(g.started_at) < julianday(?)
        AND (julianday(g.ended_at) > julianday(?) OR julianday(g.started_at) = julianday(?))
      LIMIT 1
    `).get(new Date(start + 86400000).toISOString(), new Date(start).toISOString(), new Date(start).toISOString()));
  }

  captureDailyPlan(localDate, clock = new Date()) {
    if (!this.validDate(localDate)) throw new Error('计划日期无效');
    const existing = this.db.prepare('SELECT * FROM daily_plan_snapshots WHERE local_date=?').get(localDate);
    if (existing) return { date: localDate, capturedAt: existing.captured_at, blocks: JSON.parse(existing.blocks) };
    const blocks = this.facts.blocks(localDate).map(({ id, taskId, startTime, endTime }) => ({ id, taskId: taskId || null, startTime, endTime }));
    const capturedAt = clock.toISOString();
    this.db.prepare('INSERT INTO daily_plan_snapshots(local_date,blocks,captured_at) VALUES (?,?,?)').run(localDate, JSON.stringify(blocks), capturedAt);
    return { date: localDate, capturedAt, blocks };
  }

  factsForDay(localDate) {
    if (!this.validDate(localDate)) throw new Error('复盘日期无效');
      const start = Date.parse(`${localDate}T00:00:00+08:00`);
      const end = start + 86400000;
      
      const blocks = this.facts.blocks(localDate);
      const snapshot = this.db.prepare('SELECT blocks,captured_at FROM daily_plan_snapshots WHERE local_date=?').get(localDate);
      const planned = snapshot ? JSON.parse(snapshot.blocks) : blocks;
      const plannedIds = new Set(planned.map((item) => item.id));
      const segments = this.db.prepare(`
        SELECT g.started_at, g.ended_at
        FROM activity_segments AS g JOIN activity_sessions AS s ON s.id=g.session_id
        WHERE s.status IN ('completed','interrupted') AND g.ended_at IS NOT NULL
          AND julianday(g.started_at) < julianday(?) AND julianday(g.ended_at) > julianday(?)
      `).all(new Date(end).toISOString(), new Date(start).toISOString());
      let focusSeconds = 0;
      for (const segment of segments) {
        const left = Math.max(start, Date.parse(segment.started_at));
        const right = Math.min(end, Date.parse(segment.ended_at));
        focusSeconds += Math.max(0, Math.floor((right - left) / 1000));
      }
      // An interrupted session can document execution even without a closed segment.
      const completed = blocks.filter(item => item.completed).map(item => item.id);
      const logged = this.db.prepare(`
        SELECT COUNT(DISTINCT block_id) AS n FROM activity_sessions
        WHERE status IN ('completed','interrupted') AND block_id IN (SELECT value FROM json_each(?))
      `).get(JSON.stringify(completed)).n;
      return { date: localDate, scheduledBlocks: planned.length, completedBlocks: blocks.filter((item) => plannedIds.has(item.id) && item.completed && !item.isRest).length, addedBlocks: blocks.filter((item) => !plannedIds.has(item.id)).length, planSource: snapshot ? 'snapshot' : 'reconstructed', capturedAt: snapshot?.captured_at ?? null, confirmedTasks: this.facts.completedTasks(localDate), focusSeconds, missingExecutionData: completed.length - logged };
  }

  reviewDay(localDate, narrative = '', expectedFacts) {
    return this.transaction(this.db, () => {
      const facts = this.factsForDay(localDate);
      if (expectedFacts !== undefined &&
          (!expectedFacts || Object.keys(facts).some(key => expectedFacts[key] !== facts[key]))) {
        throw new Error('复盘事实已变化，本次没有保存，请核对后重新生成');
      }
      const version = (this.db.prepare('SELECT MAX(version) AS version FROM daily_reviews WHERE local_date=?').get(localDate).version || 0) + 1;
      const result = { id: crypto.randomUUID(), date: localDate, version, facts, narrative: typeof narrative === 'string' ? narrative.slice(0, 5000) : '', createdAt: new Date().toISOString() };
      this.db.prepare('INSERT INTO daily_reviews(id,local_date,version,facts,narrative,created_at) VALUES (?,?,?,?,?,?)').run(result.id, localDate, version, JSON.stringify(facts), result.narrative, result.createdAt);
      return result;
    });
  }

  listReviews(limit = 30) {
    return this.db.prepare('SELECT * FROM daily_reviews ORDER BY local_date DESC,version DESC LIMIT ?').all(Math.min(Math.max(1, limit), 100)).map((row) => ({ id: row.id, date: row.local_date, version: row.version, facts: JSON.parse(row.facts), narrative: row.narrative, createdAt: row.created_at }));
  }
}
module.exports = { FocusReviewStore };
