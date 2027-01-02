import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const TASK_STATUSES = ['open', 'doing', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/**
 * Where text came from: another instance by the authenticated caller (ADR 0046), or this
 * instance, without workspace, for tasks of the person and own agents (ADR 0047).
 */
export interface Origin {
  /** Name of the instance in the member list, else its fingerprint. */
  instance: string;
  fingerprint: string;
  workspace?: string;
}

/** How a worker's attempt ends (ADR 0047): done, or open again for the next claim. */
export type Outcome = 'done' | 'released';

export interface TaskNote {
  at: string;
  text: string;
  /** Name of the session that wrote it. */
  by: string;
  /** Written by another instance. */
  origin?: Origin;
  /** The accepted inbox call that wrote it; a repeat adds nothing (ADR 0046). */
  executionId?: string;
}

/** A task of a project of the agent bay (ADR 0037). */
export interface Task {
  id: string;
  projectId: string;
  title: string;
  description: string;
  status: TaskStatus;
  /** Session that took it; kept when done, gone when open again. */
  sessionId?: string;
  sessionName?: string;
  /** Session name of the agent that added it; `null`: the person. */
  createdBy: string | null;
  /** Who added it; missing on tasks stored before ADR 0047, which workers never take. */
  origin?: Origin;
  /** The accepted inbox call that added it; a repeat returns this task (ADR 0046). */
  executionId?: string;
  /** Counts changes of title, description and status (ADR 0047); 0 on older tasks. */
  revision: number;
  /** The current attempt (ADR 0047); only its claimer learns it, from `claim`. */
  claimId?: string;
  /** Lease of the current attempt; without one the claim stays until freed. */
  leaseSeconds?: number;
  leaseUntil?: string;
  /** Attempts that ended with their answer, so a repeated `finish` gets it again (ADR 0047). */
  finished?: { claimId: string; outcome: Outcome; result: Task }[];
  notes: TaskNote[];
  createdAt: string;
  updatedAt: string;
}

/** Who acts on a task: an agent session, with the name the agent bay gives it. */
export interface Actor {
  sessionId: string;
  name: string;
  /** An agent of another instance. */
  origin?: Origin;
  /** Set when an accepted inbox call acts (ADR 0046). */
  executionId?: string;
}

/** The tasks in `board.json`; every change is written at once. */
export class Board {
  private tasks: Task[];

  constructor(
    private readonly file: string,
    private readonly changed: (tasks: Task[]) => void,
    private readonly now = () => new Date().toISOString(),
  ) {
    const stored = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Task[]) : [];
    // Stored before ADR 0047: no revision yet.
    this.tasks = stored.map((t) => ({ ...t, revision: t.revision ?? 0 }));
  }

  list(projectId?: string): Task[] {
    this.expire();
    return projectId ? this.tasks.filter((t) => t.projectId === projectId) : this.tasks;
  }

  add(
    projectId: string,
    title: string,
    description: string,
    by: Actor | null,
    origin = by?.origin,
  ): Task {
    const repeat = by?.executionId && this.tasks.find((t) => t.executionId === by.executionId);
    if (repeat) return repeat;
    const at = this.now();
    const task: Task = {
      id: randomUUID(),
      projectId,
      title,
      description,
      status: 'open',
      createdBy: by?.name ?? null,
      ...(origin && { origin }),
      ...(by?.executionId && { executionId: by.executionId }),
      revision: 0,
      notes: [],
      createdAt: at,
      updatedAt: at,
    };
    this.tasks.push(task);
    this.write();
    return task;
  }

  /** A task of `projectId`, if given; another project's is unknown, so nothing leaks. */
  get(id: string, projectId?: string): Task {
    this.expire();
    const task = this.tasks.find((t) => t.id === id && (!projectId || t.projectId === projectId));
    if (!task) throw new Error('Unknown task');
    return task;
  }

  /** Only from open, also for its last holder: every claim is a new attempt (ADR 0047). */
  claim(task: Task, by: Actor, leaseSeconds?: number): Task & { claimId: string } {
    if (task.status === 'done') throw new Error('Task is done');
    this.ownable(task, by);
    if (task.status === 'doing') throw new Error('Task is claimed already');
    const claimId = randomUUID();
    this.update(task, {
      status: 'doing',
      sessionId: by.sessionId,
      sessionName: by.name,
      claimId,
      ...(leaseSeconds && { leaseSeconds, leaseUntil: this.after(leaseSeconds) }),
    });
    return { ...task, claimId };
  }

  /** Extends the attempt's lease; rejected once the task changed or the claim is gone. */
  renew(task: Task, claimId: string, revision: number, by: Actor): Task {
    this.current(task, claimId, revision, by);
    if (task.leaseSeconds) {
      task.leaseUntil = this.after(task.leaseSeconds);
      this.write();
    }
    return task;
  }

  /** Ends the attempt with a note in one step; a repeat of a finished attempt changes nothing. */
  finish(
    task: Task,
    claimId: string,
    revision: number,
    outcome: Outcome,
    note: string | undefined,
    by: Actor,
  ): Task {
    const repeat = task.finished?.find((f) => f.claimId === claimId);
    if (repeat) return repeat.result;
    this.current(task, claimId, revision, by);
    this.apply(task, {
      status: outcome === 'done' ? 'done' : 'open',
      ...(outcome === 'released' && { sessionId: undefined }),
      notes: note ? [...task.notes, this.noteOf(note, by)] : task.notes,
    });
    const { finished = [], ...result } = structuredClone(task);
    task.finished = [...finished, { claimId, outcome, result }];
    this.write();
    return result;
  }

  /**
   * New title and description; `by` unless the person edits (rules of `note`). Edited by
   * anyone but its holder, a task in progress is open again: the worker's attempt is
   * cancelled at its next renew (decided by Dennis 2027-01-02).
   */
  edit(task: Task, patch: { title?: string; description?: string }, by?: Actor): Task {
    if (by) this.ownable(task, by);
    const reopen = task.status === 'doing' && task.sessionId !== by?.sessionId;
    return this.update(task, {
      ...patch,
      ...(reopen && { status: 'open' as const, sessionId: undefined }),
    });
  }

  note(task: Task, text: string, by: Actor): Task {
    this.ownable(task, by);
    if (this.repeated(task, by)) return task;
    return this.update(task, { notes: [...task.notes, this.noteOf(text, by)] });
  }

  done(task: Task, note: string | undefined, by?: Actor): Task {
    if (by) this.ownable(task, by);
    if (by && this.repeated(task, by)) return task;
    const notes = note && by ? [...task.notes, this.noteOf(note, by)] : task.notes;
    return this.update(task, { status: 'done', notes });
  }

  reopen(task: Task): Task {
    return this.update(task, { status: 'open', sessionId: undefined, sessionName: undefined });
  }

  remove(id: string): void {
    this.tasks = this.tasks.filter((t) => t.id !== id);
    this.write();
  }

  /** The session ended: what it worked on is open again (ADR 0016). */
  sessionEnded(sessionId: string): void {
    for (const task of this.tasks)
      if (task.status === 'doing' && task.sessionId === sessionId) this.reopen(task);
  }

  /** The caller holds the current attempt of an unchanged task (ADR 0047). */
  private current(task: Task, claimId: string, revision: number, by: Actor): void {
    if (task.claimId !== claimId || task.sessionId !== by.sessionId) throw new Error('Stale claim');
    if (task.revision !== revision) throw new Error('Task changed');
  }

  private after(seconds: number): string {
    return new Date(Date.parse(this.now()) + seconds * 1000).toISOString();
  }

  /** Tasks whose lease ran out are open again: a worker that died holds nothing for long. */
  private expire(): void {
    const now = Date.parse(this.now());
    for (const task of this.tasks)
      if (task.leaseUntil && Date.parse(task.leaseUntil) <= now) this.reopen(task);
  }

  private noteOf(text: string, by: Actor): TaskNote {
    return {
      at: this.now(),
      text,
      by: by.name,
      ...(by.origin && { origin: by.origin }),
      ...(by.executionId && { executionId: by.executionId }),
    };
  }

  /** The accepted inbox call already wrote its note (a run before a crash). */
  private repeated(task: Task, by: Actor): boolean {
    return !!by.executionId && task.notes.some((n) => n.executionId === by.executionId);
  }

  /** Taken by another session, also once done (ADR 0037). */
  private ownable(task: Task, by: Actor): void {
    if (task.sessionId && task.sessionId !== by.sessionId)
      throw new Error(`Task is taken by session ${task.sessionName}`);
  }

  private update(task: Task, patch: Partial<Task>): Task {
    this.apply(task, patch);
    this.write();
    return task;
  }

  private apply(task: Task, patch: Partial<Task>): void {
    const changes = 'status' in patch || 'title' in patch || 'description' in patch;
    Object.assign(task, patch, { updatedAt: this.now() });
    if (changes) task.revision++;
    if (task.sessionId === undefined) {
      delete task.sessionId;
      delete task.sessionName;
    }
    // Reopened, done or released: the attempt is over.
    if (task.status !== 'doing') {
      delete task.claimId;
      delete task.leaseSeconds;
      delete task.leaseUntil;
    }
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.tasks, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
    this.changed(this.tasks);
  }
}
