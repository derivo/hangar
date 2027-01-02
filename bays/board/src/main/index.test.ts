import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import bay from './index';
import { fakeContext, INSTANCE } from './test-ctx';
import type { Task } from './board';

const LOCAL = { instance: INSTANCE.name, fingerprint: INSTANCE.fingerprint };

async function started(dataDir?: string, instance?: typeof INSTANCE | null) {
  const fake = fakeContext(dataDir, instance);
  await bay.activate(fake.ctx);
  return fake;
}

describe('dev.hangar.board – agents', () => {
  it('adds, lists, claims, notes and finishes tasks of the own project', async () => {
    const { call, agent } = await started();
    const task = (await call(
      'task.add',
      { title: ' Login testen ', description: 'E2E' },
      agent('s1'),
    )) as Task;
    expect(task).toMatchObject({
      projectId: 'p1',
      title: 'Login testen',
      description: 'E2E',
      status: 'open',
      createdBy: 'Login',
      notes: [],
    });
    // Another project sees nothing of it.
    expect(await call('task.list', {}, agent('s3'))).toEqual([]);
    expect(await call('task.list', {}, agent('s2'))).toEqual([task]);
    const claimed = (await call('task.claim', { id: task.id }, agent('s2'))) as Task;
    expect(claimed).toMatchObject({ status: 'doing', sessionId: 's2', sessionName: 'Suche' });
    // Only an open task can be claimed, also by the session that holds it (ADR 0047).
    await expect(call('task.claim', { id: task.id }, agent('s2'))).rejects.toThrow(
      'Task is claimed already',
    );
    await call('task.note', { id: task.id, text: 'halb fertig' }, agent('s2'));
    const done = (await call('task.done', { id: task.id, note: 'fertig' }, agent('s2'))) as Task;
    expect(done.status).toBe('done');
    expect(done.notes.map((n) => [n.text, n.by])).toEqual([
      ['halb fertig', 'Suche'],
      ['fertig', 'Suche'],
    ]);
    expect(await call('task.list', { status: 'open' }, agent('s1'))).toEqual([]);
    expect(await call('task.list', { status: 'done' }, agent('s1'))).toEqual([done]);
  });

  it('keeps other sessions off a task one took, and off a done task', async () => {
    const { call, agent } = await started();
    const { id } = (await call('task.add', { title: 'A' }, agent('s1'))) as Task;
    await call('task.claim', { id }, agent('s1'));
    for (const [name, args] of [
      ['task.claim', { id }],
      ['task.note', { id, text: 'x' }],
      ['task.done', { id }],
    ] as const)
      await expect(call(name, args, agent('s2'))).rejects.toThrow('Task is taken by session Login');
    await call('task.done', { id }, agent('s1'));
    await expect(call('task.claim', { id }, agent('s2'))).rejects.toThrow('Task is done');
    // Done, it still belongs to the session that took it.
    for (const [name, args] of [
      ['task.note', { id, text: 'x' }],
      ['task.done', { id, note: 'auch' }],
    ] as const)
      await expect(call(name, args, agent('s2'))).rejects.toThrow('Task is taken by session Login');
  });

  it('frees a task whose session ended while the board was not running', async () => {
    const { call, agent, dataDir } = await started();
    const { id } = (await call('task.add', { title: 'A' }, agent('s1'))) as Task;
    await call('task.claim', { id }, agent('s1'));
    const file = join(dataDir, 'board.json');
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"s1"', '"gone"'));
    const again = await started(dataDir);
    const taken = (await again.call('task.claim', { id }, agent('s2'))) as Task;
    expect(taken).toMatchObject({ status: 'doing', sessionId: 's2' });
  });

  it('hides tasks of other projects and refuses callers that are no agent session', async () => {
    const { call, agent } = await started();
    const { id } = (await call('task.add', { title: 'A' }, agent('s1'))) as Task;
    await expect(call('task.claim', { id }, agent('s3'))).rejects.toThrow('Unknown task');
    await expect(call('task.claim', { id: 'nope' }, agent('s1'))).rejects.toThrow('Unknown task');
    const bay = { caller: { kind: 'bay' as const, bayId: 'dev.hangar.agents' } };
    await expect(call('task.list', {}, bay)).rejects.toThrow(
      'Only callable from an agent session or another instance',
    );
    const other = { caller: { kind: 'session' as const, bayId: 'dev.other', sessionId: 's1' } };
    await expect(call('task.list', {}, other)).rejects.toThrow(
      'Only callable from an agent session',
    );
    await expect(call('task.list', {}, agent('gone'))).rejects.toThrow('Unknown session');
  });

  it('validates the arguments', async () => {
    const { call, agent } = await started();
    // No arguments at all: as an empty object.
    expect(await call('task.list', undefined, agent('s1'))).toEqual([]);
    for (const [name, args] of [
      ['task.add', { title: '' }],
      ['task.add', { title: 'x'.repeat(201) }],
      ['task.add', { title: 'A', description: 'x'.repeat(4001) }],
      ['task.add', { title: 'A\u001b[31m' }],
      ['task.note', { id: 'x', text: '' }],
      ['task.list', { status: 'later' }],
      ['task.claim', {}],
      ['task.claim', 'x'],
    ] as const)
      await expect(call(name, args, agent('s1'))).rejects.toThrow('Invalid arguments');
  });

  it('opens the tasks of a session again when it ends', async () => {
    const { call, agent, endSession } = await started();
    const { id } = (await call('task.add', { title: 'A' }, agent('s1'))) as Task;
    await call('task.claim', { id }, agent('s1'));
    const other = (await call('task.add', { title: 'B' }, agent('s2'))) as Task;
    await call('task.claim', { id: other.id }, agent('s2'));
    endSession('s1', 'dev.other');
    expect(((await call('task.list', {}, agent('s1'))) as Task[])[0]!.status).toBe('doing');
    endSession('s1');
    const [task, kept] = (await call('task.list', {}, agent('s2'))) as Task[];
    expect(task).toMatchObject({ status: 'open' });
    expect(task!.sessionId).toBeUndefined();
    expect(kept).toMatchObject({ status: 'doing', sessionId: 's2' });
  });
});

describe('dev.hangar.board – person', () => {
  it('adds in a project, reopens, finishes, removes and keeps the board across a restart', async () => {
    const { invoke, ctx, dataDir } = await started();
    expect(await invoke('projects')).toEqual([
      { id: 'p1', name: 'shop', shared: true },
      { id: 'p2', name: 'blog', shared: false },
    ]);
    const task = (await invoke('add', 'p1', { title: 'Release', description: '' })) as Task;
    expect(task).toMatchObject({ projectId: 'p1', createdBy: null, status: 'open' });
    expect(ctx.ui.send).toHaveBeenLastCalledWith('state', [task]);
    await invoke('done', task.id);
    await invoke('reopen', task.id);
    const again = await started(dataDir);
    expect(await again.invoke('state')).toMatchObject([{ id: task.id, status: 'open' }]);
    await again.invoke('remove', task.id);
    expect(await again.invoke('state')).toEqual([]);
    await expect(invoke('add', 'p1', { title: ' ' })).rejects.toThrow('Titel fehlt');
    await expect(invoke('add', 'p1', { title: 'x'.repeat(201) })).rejects.toThrow(
      'Titel zu lang (höchstens 200 Zeichen)',
    );
    await expect(
      invoke('add', 'p1', { title: 'A', description: 'x'.repeat(4001) }),
    ).rejects.toThrow('Beschreibung zu lang (höchstens 4000 Zeichen)');
  });

  it('shows no projects without the agent bay', async () => {
    const { invoke, ctx } = await started();
    ctx.call.mockRejectedValueOnce(new Error('Unknown function'));
    expect(await invoke('projects')).toBeNull();
  });
});

describe('dev.hangar.board – agents of other instances (ADR 0037, Nachtrag)', () => {
  it('works on the tasks of a shared project it names, never of another', async () => {
    const { call, agent, remote } = await started();
    const mine = (await call('task.add', { title: 'Login testen' }, agent('s1'))) as Task;
    expect(await call('task.list', { project: 'shop' }, remote('r1'))).toEqual([mine]);
    // Not shared, unknown or not named: nothing.
    for (const args of [{ project: 'blog' }, { project: 'nope' }, {}])
      await expect(call('task.list', args, remote('r1'))).rejects.toThrow('No such shared project');
    const theirs = (await call(
      'task.add',
      { project: 'shop', title: 'Suche' },
      remote('r1'),
    )) as Task;
    expect(theirs).toMatchObject({ projectId: 'p1', createdBy: 'SHA256:anna01234 (team)' });
    const claimed = (await call(
      'task.claim',
      { project: 'shop', id: mine.id },
      remote('r1'),
    )) as Task;
    expect(claimed).toMatchObject({
      status: 'doing',
      sessionId: 'remote:SHA256:anna0123456789abcdef/r1',
      sessionName: 'SHA256:anna01234 (team)',
    });
    // Its session is not one of the agent bay: the board does not free the task on its own.
    await expect(call('task.claim', { id: mine.id }, agent('s2'))).rejects.toThrow(
      'Task is taken by session SHA256:anna01234 (team)',
    );
    // Another session of that instance, or another instance, does not own it either.
    for (const other of [remote('r2'), remote('r1', 'SHA256:bert'), remote()])
      await expect(
        call('task.note', { project: 'shop', id: mine.id, text: 'x' }, other),
      ).rejects.toThrow('Task is taken');
    await call('task.note', { project: 'shop', id: mine.id, text: 'halb' }, remote('r1'));
    const done = (await call('task.done', { project: 'shop', id: mine.id }, remote('r1'))) as Task;
    expect(done.status).toBe('done');
    // A task of a project that is not shared stays out of reach, by id too.
    const hidden = (await call('task.add', { title: 'Feed' }, agent('s3'))) as Task;
    await expect(
      call('task.claim', { project: 'shop', id: hidden.id }, remote('r1')),
    ).rejects.toThrow();
  });

  it('owns a task per instance when the relay carries no session', async () => {
    const { call, remote } = await started();
    const { id } = (await call('task.add', { project: 'shop', title: 'A' }, remote())) as Task;
    await call('task.claim', { project: 'shop', id }, remote());
    for (const [name, args] of [
      ['task.claim', { project: 'shop', id }],
      ['task.note', { project: 'shop', id, text: 'x' }],
      ['task.done', { project: 'shop', id }],
    ] as const)
      await expect(call(name, args, remote(undefined, 'SHA256:bert'))).rejects.toThrow(
        'Task is taken',
      );
    expect(await call('task.done', { project: 'shop', id }, remote())).toMatchObject({
      status: 'done',
    });
  });

  it('marks text from another instance with its origin, from the caller only (ADR 0046)', async () => {
    const { call, remote, agent } = await started();
    const from = { ...remote('r1'), caller: { ...remote('r1').caller, name: 'Ben' } };
    const task = (await call(
      'task.add',
      { project: 'shop', title: 'A', origin: { instance: 'Fake' } },
      from,
    )) as Task;
    const origin = {
      instance: 'Ben',
      fingerprint: 'SHA256:anna0123456789abcdef',
      workspace: 'team',
    };
    expect(task.origin).toEqual(origin);
    await call('task.claim', { project: 'shop', id: task.id }, from);
    await call('task.note', { project: 'shop', id: task.id, text: 'n' }, from);
    const done = (await call(
      'task.done',
      { project: 'shop', id: task.id, note: 'd' },
      from,
    )) as Task;
    expect(done.notes.map((n) => n.origin)).toEqual([origin, origin]);
    // Own agents add with this instance as origin, no workspace (ADR 0047); a name-less
    // caller is named by its fingerprint.
    const own = (await call('task.add', { title: 'B' }, agent('s1'))) as Task;
    expect(own.origin).toEqual(LOCAL);
    const plain = (await call('task.add', { project: 'shop', title: 'C' }, remote())) as Task;
    expect(plain.origin?.instance).toBe('SHA256:anna0123456789abcdef');
  });

  it('runs an accepted inbox call once per execution id (ADR 0046)', async () => {
    const { call, remote } = await started();
    const accepted = (id: string) => ({ ...remote('r1'), executionId: id });
    const first = (await call('task.add', { project: 'shop', title: 'A' }, accepted('e1'))) as Task;
    const again = (await call('task.add', { project: 'shop', title: 'A' }, accepted('e1'))) as Task;
    expect(again).toEqual(first);
    expect(await call('task.list', { project: 'shop' }, remote())).toHaveLength(1);
    await call('task.claim', { project: 'shop', id: first.id }, remote('r1'));
    for (let i = 0; i < 2; i++) {
      await call('task.note', { project: 'shop', id: first.id, text: 'n' }, accepted('e2'));
      await call('task.done', { project: 'shop', id: first.id, note: 'd' }, accepted('e3'));
    }
    const [task] = (await call('task.list', { project: 'shop' }, remote())) as Task[];
    expect(task!.notes.map((n) => n.text)).toEqual(['n', 'd']);
  });

  it('refuses a project name that two shared projects carry', async () => {
    const { call, remote, ctx } = await started();
    ctx.call.mockResolvedValueOnce([
      { id: 'p1', name: 'shop', shared: true },
      { id: 'p3', name: 'shop', shared: true },
    ] as never);
    await expect(call('task.list', { project: 'shop' }, remote())).rejects.toThrow(
      'Project name is ambiguous',
    );
  });

  it('refuses other callers', async () => {
    const { call } = await started();
    await expect(
      call('task.list', {}, { caller: { kind: 'bay', bayId: 'dev.hangar.agents' } }),
    ).rejects.toThrow('Only callable from an agent session or another instance');
  });
});

describe('dev.hangar.board – workers (ADR 0047)', () => {
  type Claimed = Task & { claimId: string };
  const add = async (call: Awaited<ReturnType<typeof started>>['call'], title = 'A') =>
    (await call('task.add', { project: 'shop', title }, agent0())) as Task;
  const agent0 = () => fakeContext().agent('s1');
  const worker = () => fakeContext().remote();
  const claim = async (
    call: Awaited<ReturnType<typeof started>>['call'],
    id: string,
    leaseSeconds?: number,
  ) =>
    (await call(
      'task.claim',
      { project: 'shop', id, ...(leaseSeconds && { leaseSeconds }) },
      worker(),
    )) as Claimed;

  it('gives every task an origin: this instance for the person and own agents', async () => {
    const { call, invoke, agent } = await started();
    expect(((await call('task.add', { title: 'A' }, agent('s1'))) as Task).origin).toEqual(LOCAL);
    expect(((await invoke('add', 'p1', { title: 'B' })) as Task).origin).toEqual(LOCAL);
    // Without an identity (no workspaces), there is nothing to name.
    const bare = await started(undefined, null);
    expect(((await bare.invoke('add', 'p1', { title: 'C' })) as Task).origin).toBeUndefined();
  });

  it('loads a board stored before revisions and origins, and never hands out claim ids', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'hangar-board-old-'));
    const old = {
      id: 't1',
      projectId: 'p1',
      title: 'Alt',
      description: '',
      status: 'doing',
      sessionId: 'remote:SHA256:anna0123456789abcdef/',
      sessionName: 'SHA256:anna01234 (team)',
      createdBy: null,
      notes: [],
      createdAt: '2026-11-04T10:00:00.000Z',
      updatedAt: '2026-11-04T10:00:00.000Z',
    };
    writeFileSync(join(dataDir, 'board.json'), JSON.stringify([old]));
    const { call, invoke } = await started(dataDir);
    const [task] = (await call('task.list', { project: 'shop' }, worker())) as Task[];
    expect(task).toMatchObject({ id: 't1', revision: 0, status: 'doing' });
    expect(task!.origin).toBeUndefined();
    // Claimed before claim ids: no renew or finish can match it; the person reopens it.
    await expect(
      call('task.renew', { project: 'shop', id: 't1', claimId: 'x', revision: 0 }, worker()),
    ).rejects.toThrow('Stale claim');
    await invoke('reopen', 't1');
    const claimed = await claim(call, 't1');
    expect(claimed.claimId).toEqual(expect.any(String));
    expect(claimed.revision).toBe(2);
    for (const listed of [
      (await call('task.list', { project: 'shop' }, worker())) as Task[],
      (await invoke('state')) as Task[],
    ])
      expect(listed[0]).not.toHaveProperty('claimId');
    expect(readFileSync(join(dataDir, 'board.json'), 'utf8')).toContain(claimed.claimId);
  });

  it('counts the revision on changes of title, description and status, not on notes', async () => {
    const { call, invoke } = await started();
    const task = await add(call);
    expect(task.revision).toBe(0);
    const claimed = await claim(call, task.id);
    expect(claimed.revision).toBe(1);
    const noted = (await call(
      'task.note',
      { project: 'shop', id: task.id, text: 'n' },
      worker(),
    )) as Task;
    expect(noted.revision).toBe(1);
    expect(((await invoke('edit', task.id, { title: 'B' })) as Task).revision).toBe(2);
  });

  it('renews the lease and finishes once per claim id', async () => {
    const { call } = await started();
    const task = await add(call);
    const { claimId, revision } = await claim(call, task.id, 600);
    const args = { project: 'shop', id: task.id, claimId, revision };
    const renewed = (await call('task.renew', args, worker())) as Task;
    expect(renewed).toMatchObject({ status: 'doing', revision });
    expect(renewed.leaseUntil).toEqual(expect.any(String));
    const finish = { ...args, outcome: 'done', note: 'Branch hangar/task-1' };
    const done = (await call('task.finish', finish, worker())) as Task;
    expect(done).toMatchObject({ status: 'done' });
    expect(done.notes.map((n) => [n.text, n.origin?.fingerprint])).toEqual([
      ['Branch hangar/task-1', 'SHA256:anna0123456789abcdef'],
    ]);
    expect(done).not.toHaveProperty('leaseUntil');
    // A lost answer sent again: the stored result, no second note.
    const again = (await call('task.finish', finish, worker())) as Task;
    expect(again.notes).toHaveLength(1);
    expect(again.status).toBe('done');
    // The claim is gone: no renew.
    await expect(call('task.renew', args, worker())).rejects.toThrow('Stale claim');
  });

  it('answers a late repeat of a finished attempt with its stored result (Codex 2027-01-02)', async () => {
    const { call } = await started();
    const task = await add(call);
    const first = await claim(call, task.id);
    const finish = {
      project: 'shop',
      id: task.id,
      claimId: first.claimId,
      revision: first.revision,
      outcome: 'released',
      note: 'exit 1',
    };
    const released = (await call('task.finish', finish, worker())) as Task;
    await claim(call, task.id);
    const late = (await call('task.finish', { ...finish, note: 'spät' }, worker())) as Task;
    expect(late).toEqual(released);
    expect(late).not.toHaveProperty('finished');
    const [stored] = (await call('task.list', { project: 'shop' }, worker())) as Task[];
    expect(stored).toMatchObject({ status: 'doing', notes: [{ text: 'exit 1' }] });
  });

  it('releases a task with a note: open again, for the next claim', async () => {
    const { call } = await started();
    const task = await add(call);
    const { claimId, revision } = await claim(call, task.id);
    const released = (await call(
      'task.finish',
      { project: 'shop', id: task.id, claimId, revision, outcome: 'released', note: 'exit 1' },
      worker(),
    )) as Task;
    expect(released).toMatchObject({ status: 'open', notes: [{ text: 'exit 1' }] });
    expect(released).not.toHaveProperty('sessionId');
    const next = await claim(call, task.id);
    expect(next.claimId).not.toBe(claimId);
  });

  it('rejects renew and finish after an edit, a reopen, a delete or with a foreign claim', async () => {
    const { call, invoke, agent } = await started();
    const cases: [string, (id: string) => Promise<unknown>, string][] = [
      // Decided by Dennis 2027-01-02: an edit opens a claimed task again at once.
      ['edit', (id) => invoke('edit', id, { title: 'Neu', description: '' }), 'Stale claim'],
      ['reopen', (id) => invoke('reopen', id), 'Stale claim'],
      ['remove', (id) => invoke('remove', id), 'Unknown task'],
    ];
    for (const [, change, error] of cases) {
      const task = await add(call);
      const { claimId, revision } = await claim(call, task.id);
      await change(task.id);
      const args = { project: 'shop', id: task.id, claimId, revision };
      await expect(call('task.renew', args, worker())).rejects.toThrow(error);
      await expect(
        call('task.finish', { ...args, outcome: 'done', note: 'x' }, worker()),
      ).rejects.toThrow(error);
    }
    const task = await add(call);
    const { claimId, revision } = await claim(call, task.id);
    const args = { project: 'shop', id: task.id, revision };
    // A wrong claim id, or the right one from another instance or a local agent.
    for (const [info, id] of [
      [worker(), 'other'],
      [fakeContext().remote(undefined, 'SHA256:bert'), claimId],
    ] as const)
      await expect(
        call('task.finish', { ...args, claimId: id, outcome: 'done' }, info),
      ).rejects.toThrow(/Stale claim|Task is taken/);
    await expect(
      call('task.finish', { id: task.id, claimId, revision, outcome: 'done' }, agent('s1')),
    ).rejects.toThrow(/Stale claim|Task is taken/);
    await expect(
      call('task.renew', { ...args, claimId, revision: revision + 1 }, worker()),
    ).rejects.toThrow('Task changed');
    const listed = (await call('task.list', { project: 'shop' }, worker())) as Task[];
    expect(listed.find((t) => t.id === task.id)).toMatchObject({ status: 'doing', notes: [] });
  });

  it('opens a task again once its lease ran out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-02T10:00:00.000Z'));
      const { call, invoke } = await started();
      const task = await add(call);
      const { claimId, revision } = await claim(call, task.id, 120);
      vi.setSystemTime(new Date('2027-01-02T10:01:30.000Z'));
      const args = { project: 'shop', id: task.id, claimId, revision };
      expect(await call('task.renew', args, worker())).toMatchObject({
        leaseUntil: '2027-01-02T10:03:30.000Z',
      });
      // Over at its deadline already (Codex 2027-01-02).
      vi.setSystemTime(new Date('2027-01-02T10:03:30.000Z'));
      expect(await invoke('state')).toMatchObject([{ id: task.id, status: 'open' }]);
      await expect(call('task.renew', args, worker())).rejects.toThrow('Stale claim');
      // A local claim without lease (an agent of today) stays until the person frees it; a
      // remote one gets 70 minutes (decided by Dennis 2027-01-02).
      const kept = await add(call, 'B');
      await call('task.claim', { id: kept.id }, agent0());
      const remote = await add(call, 'C');
      vi.setSystemTime(new Date('2027-01-02T11:00:00.000Z'));
      expect(await claim(call, remote.id)).toMatchObject({
        leaseUntil: '2027-01-02T12:10:00.000Z',
      });
      vi.setSystemTime(new Date('2027-01-02T12:09:59.000Z'));
      let listed = (await invoke('state')) as Task[];
      expect(listed.find((t) => t.id === remote.id)?.status).toBe('doing');
      vi.setSystemTime(new Date('2027-01-03T10:00:00.000Z'));
      listed = (await invoke('state')) as Task[];
      expect(listed.find((t) => t.id === kept.id)?.status).toBe('doing');
      expect(listed.find((t) => t.id === remote.id)?.status).toBe('open');
    } finally {
      vi.useRealTimers();
    }
  });

  it('edits title and description: agents by the rules of task.note, the person by the form', async () => {
    const { call, invoke, agent } = await started();
    const task = (await call('task.add', { title: 'A' }, agent('s1'))) as Task;
    const edited = (await call(
      'task.edit',
      { id: task.id, title: ' B ', description: 'neu' },
      agent('s2'),
    )) as Task;
    expect(edited).toMatchObject({ title: 'B', description: 'neu' });
    expect(
      await call('task.edit', { id: task.id, description: 'nur das' }, agent('s2')),
    ).toMatchObject({ title: 'B', description: 'nur das' });
    await call('task.claim', { id: task.id }, agent('s1'));
    await expect(call('task.edit', { id: task.id, title: 'C' }, agent('s2'))).rejects.toThrow(
      'Task is taken by session Login',
    );
    for (const args of [
      { id: task.id, title: '' },
      { id: task.id, title: 'x'.repeat(201) },
      { id: task.id, description: 'x'.repeat(4001) },
      { id: task.id, title: 'A\u001b[31m' },
    ])
      await expect(call('task.edit', args, agent('s1'))).rejects.toThrow('Invalid arguments');
    // The holder edits its own task: it keeps it.
    expect(await call('task.edit', { id: task.id, title: 'Eigen' }, agent('s1'))).toMatchObject({
      title: 'Eigen',
      status: 'doing',
      sessionId: 's1',
    });
    // The person edits a claimed task: open again, claim gone (decided by Dennis 2027-01-02).
    const reopened = (await invoke('edit', task.id, {
      title: ' Person ',
      description: ' Text ',
    })) as Task;
    expect(reopened).toMatchObject({ title: 'Person', description: 'Text', status: 'open' });
    expect(reopened).not.toHaveProperty('sessionId');
    await expect(invoke('edit', task.id, { title: ' ', description: '' })).rejects.toThrow(
      'Titel fehlt',
    );
    await expect(invoke('edit', task.id, { title: 'x'.repeat(201) })).rejects.toThrow(
      'Titel zu lang (höchstens 200 Zeichen)',
    );
    await expect(
      invoke('edit', task.id, { title: 'A', description: 'x'.repeat(4001) }),
    ).rejects.toThrow('Beschreibung zu lang (höchstens 4000 Zeichen)');
    await expect(invoke('edit', 'nope', { title: 'A' })).rejects.toThrow('Unknown task');
  });

  it('validates lease, claim id, revision, outcome and note', async () => {
    const { call } = await started();
    const task = await add(call);
    const base = { project: 'shop', id: task.id, claimId: 'c', revision: 0 };
    for (const [name, args] of [
      ['task.claim', { project: 'shop', id: task.id, leaseSeconds: 59 }],
      ['task.claim', { project: 'shop', id: task.id, leaseSeconds: 86401 }],
      ['task.claim', { project: 'shop', id: task.id, leaseSeconds: 1.5 }],
      ['task.renew', { ...base, claimId: '' }],
      ['task.renew', { ...base, revision: -1 }],
      ['task.finish', { ...base, outcome: 'later' }],
      ['task.finish', { ...base, outcome: 'done', note: 'x'.repeat(2001) }],
      ['task.finish', { ...base, outcome: 'done', note: 'a\u001b[31m' }],
    ] as const)
      await expect(call(name, args, worker())).rejects.toThrow('Invalid arguments');
  });
});
