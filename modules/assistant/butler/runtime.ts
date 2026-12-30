import { scopeButlerMessage, type ChatMessage } from '../chat-message';
import { REDACTED_QUESTION_TEXT, type Action, type Control, type JobInput, type JobResult, type JobSpec, type Proposal, type Question, type RouteInput, type RunView, type Specialist, type Status } from './contracts';
import { validateActions } from './router';

export type Scope = { health?: boolean; revision?: string };
export type Outcome = { result: JobResult; scope: Scope };
export type Dependency = { role: Specialist; result: Extract<JobResult, { type: 'result' }>; scope: Scope };
export type Request = {
  goal: string; job: JobSpec; question?: string; tool?: string; candidates: JobSpec[];
};
type Transfer = { reuseId: string } | { role: Specialist; goal: string };
type EventType = 'TASK_ASSIGN' | 'TASK_PROGRESS' | 'TASK_RESULT' | 'TASK_FAILED' | 'TASK_CANCEL'
  | 'INFO_REQUEST' | 'INFO_RESPONSE' | 'PERMISSION_DENIED';
export type RuntimePorts = {
  route: (input: RouteInput, signal: AbortSignal) => Promise<Action[]>;
  execute: (input: Omit<JobInput, 'dependencies'>, sources: Dependency[]) => Promise<Outcome>;
  transfer: (request: Request, signal: AbortSignal) => Promise<Transfer | null>;
  valid: (scope: Scope, proposal?: Proposal) => Promise<boolean>;
  current: () => boolean;
  message: (value: ChatMessage) => void;
  change: (runs: RunView[]) => void;
  event?: (header: { type: EventType; runId: string; jobId: string; attemptId: number; revision: number }) => void;
};
type Job = {
  spec: JobSpec; status: Status; updates: string[]; attempt: number;
  sensitive?: boolean; controller?: AbortController; progress?: string; question?: Question; tried: Set<string>;
  output?: Dependency; error?: string; helper?: JobInput['helper']; staging?: boolean;
};
type Run = {
  runId: string; revision: number; goal: string; status: Status;
  jobs: Map<string, Job>; initial: JobSpec[];
};
const running = (status: Status) => ['pending', 'running', 'waiting'].includes(status);
const terminal = (status: Status) => ['succeeded', 'failed', 'cancelled'].includes(status);
const labels: Record<Status, string> = {
  pending: '排队中', running: '进行中', waiting: '等待补充', succeeded: '已完成', failed: '未能全部完成', paused: '已暂停', cancelled: '已取消',
};
const jobFrom = (spec: JobSpec): Job => ({ spec: structuredClone(spec), updates: [], status: 'pending', attempt: 0, tried: new Set() });
function jobsFrom(specs: JobSpec[], previous?: Run, update?: string) {
  const jobs = new Map<string, Job>();
  for (const spec of specs) {
    const job = jobFrom(spec);
    const earlier = previous?.jobs.get(spec.id);
    if (update) job.updates = [...(earlier?.updates ?? []), update].slice(-8);
    jobs.set(spec.id, job);
  }
  return jobs;
}
const pendingProposal = (job: Job) => job.output?.result.proposal;
const staging = (run: Run) => [...run.jobs.values()].some(job => job.staging);

function releaseProposal(job: Job) {
  const output = job.output;
  if (output) job.output = { ...output, result: { ...output.result, proposal: undefined } };
}

function view(run: Run): RunView {
  const jobs = [...run.jobs.values()];
  const citations: NonNullable<RunView['citations']> = [];
  const detail = jobs.map(job => {
    const answer = job.output?.result.knowledge;
    if (!answer) return job.error || job.output?.result.text || job.progress;
    // Evidence numbers are local to each knowledge turn.
    const numbers = new Map<string, string>();
    for (const citation of answer.citations) {
      const id = 'E' + (citations.length + 1);
      numbers.set(citation.id, id);
      citations.push({ ...citation, id });
    }
    return answer.text.replace(/\[(E\d+)\]/g, (original, key) => numbers.has(key) ? '[' + numbers.get(key) + ']' : original);
  }).filter(Boolean).join('\n');
  return {
    runId: run.runId, goal: run.goal, revision: run.revision, status: run.status,
    jobs: jobs.map(({ spec, status }) => ({ id: spec.id, role: spec.role, status })),
    questions: jobs.flatMap(job => job.question && running(run.status) ? [job.question] : []),
    detail, citations,
    hasProposal: run.status === 'succeeded' && jobs.some(pendingProposal),
  };
}

// Also release a slot when a non-cancellable IPC operation or provider never resolves.
async function bounded<T>(controller: AbortController, ms: number, work: () => Promise<T>): Promise<T> {
  const { signal } = controller;
  signal.throwIfAborted();
  const timeout = setTimeout(() => controller.abort(), ms);
  let cancel: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([aborted, work()]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel!);
  }
}

/** One instance per live desktop profile. Only user turns are serialized. */
export class ButlerRuntime {
  private runs = new Map<string, Run>();
  private history: RouteInput['history'] = [];
  private tail = Promise.resolve();
  private routeController?: AbortController;
  private focusedRunId?: string;
  private serial = 0;
  private disposed = false;

  constructor(private ports: RuntimePorts) {}

  private current() { return !this.disposed && this.ports.current(); }
  private changed() {
    if (this.current()) this.ports.change([...this.runs.values()].reverse().map(view));
  }
  private notify(run: Run, job: Job, type: EventType) {
    this.ports.event?.({ type, runId: run.runId, jobId: job.spec.id, attemptId: job.attempt, revision: run.revision });
  }
  private reply(text: string, citations?: RunView['citations']) {
    if (this.current()) this.ports.message(scopeButlerMessage({ role: 'assistant', butler: true, text, ...(citations?.length && { citations }) }));
  }
  private input(text: string, targetId?: string): RouteInput {
    const runs = [...this.runs.values()].reverse().map(run => {
      const { runId, revision, goal, status, jobs, questions } = view(run);
      return { runId, revision, goal, status, jobs, questions: questions.map(q => run.jobs.get(q.jobId)?.sensitive
        ? { ...q, text: REDACTED_QUESTION_TEXT, redacted: true } : q) };
    });
    return { text, targetId, runs, focusedRunId: this.focusedRunId, history: this.history.slice(-12), now: new Date().toISOString() };
  }
  send(text: string, targetId?: string) {
    if (!this.current() || !text.trim()) return Promise.resolve();
    this.ports.message(scopeButlerMessage({ role: 'user', butler: true, text }));
    this.tail = this.tail.then(() => this.interpret(text.trim(), targetId)).catch(() => {
      this.reply('管家未能处理这条消息，请检查连接或补充具体要求后再试。');
    });
    return this.tail;
  }
  private async interpret(text: string, targetId?: string) {
    if (!this.current()) return;
    const input = this.input(text, targetId);
    this.history = [...input.history, { role: 'user', text }];
    const controller = new AbortController();
    this.routeController = controller;
    const actions = await bounded(controller, 60000, () => this.ports.route(input, controller.signal));
    if (!this.current()) return;
    // Never retarget a reply if another job finished or the user pressed a control during inference.
    const fresh = this.input(text, targetId);
    try {
      for (const action of actions) {
        if (!('runId' in action)) continue;
        const before = input.runs.find(run => run.runId === action.runId);
        const after = fresh.runs.find(run => run.runId === action.runId);
        const run = this.runs.get(action.runId);
        if (!before || !run || before.revision !== after?.revision) throw new Error();
        if (action.type === 'MODIFY' && staging(run)) throw new Error();
      }
      validateActions(actions, fresh);
    } catch {
      this.reply('任务状态已变化，请核对任务后再回复。');
      return;
    }
    const add = actions.filter(a => a.type === 'NEW' || a.type === 'FOLLOW_UP').length;
    const removable = [...this.runs.values()].filter(run => terminal(run.status)
      && !view(run).hasProposal && !staging(run) && !actions.some(a => 'runId' in a && a.runId === run.runId));
    if (this.runs.size + add - removable.length > 16) {
      this.reply('任务已满。请先完成或取消未结束的任务，或在任务卡上查看排程草案、清理失效草案。');
      return;
    }
    while (this.runs.size + add > 16) this.runs.delete(removable.shift()!.runId);
    for (const action of actions) this.apply(action);
    if (actions.length > 1) this.focusedRunId = undefined;
    this.pump();
  }

  control(runId: string, type: Control) {
    if (!this.current()) return;
    const action = { runId, type };
    try { validateActions([action], this.input(type, runId)); } catch { return; }
    this.apply(action);
    this.pump();
  }

  private start(goal: string, specs: JobSpec[], previous?: Run, update?: string) {
    const runId = 'r' + ++this.serial;
    this.runs.set(runId, { runId, revision: 1, goal, initial: specs, jobs: jobsFrom(specs, previous, update), status: 'pending' });
    this.focusedRunId = runId;
  }

  private apply(action: Action) {
    if (action.type === 'NEW') return this.start(action.goal, action.jobs);
    if (!('runId' in action)) {
      this.reply(action.text);
      this.history.push({ role: 'assistant', text: action.text });
      return;
    }
    const run = this.runs.get(action.runId)!;
    this.focusedRunId = run.runId;
    if (action.type === 'QUERY') {
      const done = [...run.jobs.values()].filter(job => job.status === 'succeeded').length;
      this.reply('「' + run.goal + '」' + labels[run.status] + '，已完成 ' + done + '/' + run.jobs.size + ' 项。');
      return;
    }
    if (action.type === 'FOLLOW_UP') {
      // Re-read facts for follow-ups. Do not feed older answers or tool transcripts back to a model.
      this.start(action.content, action.jobs ?? run.initial, action.jobs ? undefined : run, action.content);
      return;
    }
    run.revision++;
    if (action.type === 'SUPPLEMENT') {
      const job = [...run.jobs.values()].find(item => item.question?.questionId === action.questionId)!;
      job.updates = [...job.updates, action.content].slice(-8);
      job.question = undefined;
      job.status = 'pending';
      this.notify(run, job, 'INFO_RESPONSE');
      return;
    }
    if (action.type === 'MODIFY') {
      this.stop(run);
      run.initial = action.jobs ?? run.initial;
      run.jobs = jobsFrom(run.initial, action.jobs ? undefined : run, action.content);
      run.status = 'pending';
      return;
    }
    if (action.type === 'RESUME') {
      for (const job of run.jobs.values()) {
        if (job.status === 'succeeded') continue;
        job.status = job.question ? 'waiting' : 'pending';
        job.error = undefined;
      }
      run.status = 'pending';
      this.reply('继续处理「' + run.goal + '」。');
      return;
    }
    this.stop(run);
    run.status = action.type === 'PAUSE' ? 'paused' : 'cancelled';
    for (const job of run.jobs.values()) if (job.status !== 'succeeded') job.status = run.status;
    this.reply('「' + run.goal + '」' + labels[run.status] + '。');
  }
  private stop(run: Run) {
    for (const job of run.jobs.values()) {
      if (job.controller) this.notify(run, job, 'TASK_CANCEL');
      const controller = job.controller;
      job.controller = undefined;
      job.progress = undefined;
      controller?.abort();
    }
  }

  private pump() {
    if (!this.current()) return;
    let available = 4;
    for (const run of this.runs.values()) {
      for (const job of run.jobs.values()) if (job.status === 'running') available--;
    }
    for (const run of this.runs.values()) {
      if (!running(run.status)) continue;
      const jobs = [...run.jobs.values()];
      // Forward references are legal. Propagate failures even when children precede parents.
      for (let changed = true; changed;) {
        changed = false;
        for (const job of jobs) {
          if (job.status === 'pending' && job.spec.dependsOn.some(id => run.jobs.get(id)?.status === 'failed')) {
            this.fail(run, job, '前置委托失败，已跳过「' + job.spec.goal + '」。');
            changed = true;
          }
        }
      }
      for (const job of jobs) {
        if (!available || job.status !== 'pending') continue;
        const deps = job.spec.dependsOn.map(id => run.jobs.get(id)!.output);
        if (deps.some(item => !item)) continue;
        available--;
        void this.launch(run, job, deps as Dependency[]);
      }
      const next = (['running', 'waiting', 'pending', 'failed'] as const).find(s => jobs.some(j => j.status === s));
      const status = next ?? 'succeeded';
      if (status !== run.status) {
        run.status = status;
        run.revision++;
      }
      if (terminal(run.status)) {
        const result = view(run);
        this.reply('「' + run.goal + '」' + labels[run.status] + '\n' + result.detail, result.citations);
      }
    }
    this.changed();
  }

  private fail(run: Run, job: Job, text: string) {
    job.status = 'failed';
    job.error = text;
    job.progress = undefined;
    run.revision++;
    this.notify(run, job, 'TASK_FAILED');
  }

  private async launch(run: Run, job: Job, sources: Dependency[]) {
    const controller = new AbortController();
    const live = () => this.current() && job.controller === controller;
    job.controller = controller;
    job.status = 'running';
    job.progress = undefined;
    job.attempt++;
    if (job.tried.size && sources.length) this.notify(run, job, 'INFO_RESPONSE');
    this.notify(run, job, 'TASK_ASSIGN');
    try {
      const { signal } = controller;
      const { role, goal } = job.spec;
      const { result, scope } = await bounded(controller, 120000, () => this.ports.execute({
        role, goal, signal, updates: job.updates, helper: job.helper,
        onProgress: text => {
          if (!live() || signal.aborted) return;
          job.progress = text.slice(0, 160);
          this.notify(run, job, 'TASK_PROGRESS');
          this.changed();
        },
      }, sources));
      if (!live()) return;
      if (result.type === 'error') this.fail(run, job, result.text);
      else if (result.type === 'result') {
        if (job.helper && job.helper.requestedTool !== 'calendar_propose' && result.proposal) return this.fail(run, job, '补充查询不能生成草案。');
        job.output = { role, result, scope };
        job.status = 'succeeded';
        run.revision++;
        this.notify(run, job, 'TASK_RESULT');
      } else {
        const denied = result.type === 'denied';
        job.sensitive = Boolean(scope.revision || scope.health);
        this.notify(run, job, denied ? 'PERMISSION_DENIED' : 'INFO_REQUEST');
        const key = denied ? result.tool : 'lookup';
        if ((denied || result.needsLookup && !job.sensitive) && !job.helper && !job.tried.has(key) && job.tried.size < 2) {
          const request: Request = {
            goal: run.goal, job: job.spec, candidates: this.candidates(run, job),
            ...(denied ? { tool: result.tool } : { question: result.text }),
          };
          const transfer = await bounded(controller, 60000, () => this.ports.transfer(request, signal));
          if (!live()) return;
          if (transfer && this.attach(run, job, transfer, request.tool)) {
            job.tried.add(key);
            job.status = 'pending';
            job.progress = '等待管家补充查询结果';
            return;
          }
        }
        if (denied) return this.fail(run, job, '工具调用已被拦截，管家未找到可继续处理的授权委托。');
        job.status = 'waiting';
        job.question = { jobId: job.spec.id, questionId: 'q' + ++this.serial, text: result.text };
        run.revision++;
        this.reply('「' + run.goal + '」' + result.text);
      }
    } catch {
      if (live()) this.fail(run, job, controller.signal.aborted ? '委托超时，请重试。' : '委托未完成，请核对数据权限和连接后重试。');
    } finally {
      if (live()) {
        job.controller = undefined;
        if (job.status !== 'pending') job.progress = undefined;
        this.pump();
      }
    }
  }

  private candidates(run: Run, job: Job) {
    const reaches = (spec: JobSpec): boolean => spec.id === job.spec.id || spec.dependsOn.some(id => reaches(run.jobs.get(id)!.spec));
    return [...run.jobs.values()].filter(item => item.status !== 'failed' && !reaches(item.spec)
      && !job.spec.dependsOn.includes(item.spec.id) && !item.output?.result.proposal).map(item => item.spec);
  }
  private attach(run: Run, job: Job, transfer: Transfer, requestedTool?: string) {
    let id: string;
    if ('reuseId' in transfer) {
      // Recheck after awaiting the butler. Concurrent requests must not form a cycle.
      id = transfer.reuseId;
      if (!this.candidates(run, job).some(spec => spec.id === id)) return false;
    } else {
      if (run.jobs.size >= 8) return false;
      do { id = 'assist' + ++this.serial; } while (run.jobs.has(id));
      const helper = jobFrom({ id, ...transfer, dependsOn: [] });
      helper.helper = { requestedTool };
      run.jobs.set(id, helper);
    }
    job.spec.dependsOn.push(id);
    return true;
  }

  // Local task-card command only. Check every candidate before changing any of
  // them so a failed authorization lookup leaves the entire batch untouched.
  async clearInvalidProposals(runId: string) {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'succeeded' || !this.current()) return 0;
    const revision = run.revision;
    const checks = await Promise.all([...run.jobs.values()].map(async job => {
      const output = job.output;
      const proposal = output?.result.proposal;
      if (!output || !proposal || job.staging) return;
      if (await this.ports.valid(output.scope, proposal) === false) return { job, output };
    }));
    if (!this.current() || this.runs.get(runId) !== run || run.revision !== revision) return 0;
    let cleared = 0;
    for (const check of checks) {
      if (!check || check.job.staging || check.job.output !== check.output) continue;
      releaseProposal(check.job);
      cleared++;
    }
    if (cleared) {
      run.revision++;
      this.changed();
    }
    return cleared;
  }

  async offerProposal(runId: string, stage: (proposal: Proposal) => Promise<void>) {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'succeeded') return false;
    const job = [...run.jobs.values()].find(pendingProposal);
    const output = job?.output;
    const proposal = output?.result.proposal;
    if (!job || !proposal || !output || staging(run) || !this.current()) return false;
    const revision = run.revision;
    if (!await this.ports.valid(output.scope, proposal) || !this.current() || staging(run) || job.output !== output
      || run.revision !== revision || this.runs.get(runId) !== run) return false;
    // Retain the slot until the host accepts the handoff. A failed claim can be retried.
    let staged = false;
    let released = false;
    job.staging = true;
    run.revision++;
    this.changed();
    try {
      await stage(proposal);
      staged = true;
    } finally {
      job.staging = false;
      if (this.current() && this.runs.get(runId) === run && job.output === output) {
        if (staged) {
          releaseProposal(job);
          released = true;
        }
        run.revision++;
        this.changed();
      }
    }
    return released;
  }

  dispose() {
    this.disposed = true;
    this.routeController?.abort();
    for (const run of this.runs.values()) this.stop(run);
    this.runs.clear();
    this.history = [];
  }
}
