import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentsBay } from '@hangar/bay-agents/src/main/index';
import { fakeContext as agentsContext } from '@hangar/bay-agents/src/main/test-ctx';
import { fakeSpawn } from '@hangar/bay-agents/src/main/test-pty';
import { createTempRepo } from '@hangar/bay-agents/src/main/test-repo';
import board from '@hangar/bay-board/src/main/index';
import { fakeContext as boardContext } from '@hangar/bay-board/src/main/test-ctx';
import { Bus, MemoryPermissionStore } from '@hangar/bus';
import { createIdentity, RelayClient, remoteBayId } from '@hangar/relay';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startRelay, type Relay } from './relay';

const OPERATOR = 'operator-token';
const AGENTS = 'dev.hangar.agents';
const BOARD = 'dev.hangar.board';
const TASKS = [
  'task.list',
  'task.add',
  'task.claim',
  'task.renew',
  'task.finish',
  'task.note',
  'task.done',
  'task.edit',
];
// `task.finish` is no inbox function: it only acts for the current claim (ADR 0047).
const INBOX = ['task.add', 'task.note', 'task.done', 'task.edit'];
let relay: Relay | undefined;
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
  await relay?.close();
  relay = undefined;
});

async function instance(name: string, dir: string) {
  const identity = createIdentity(name);
  const shared: string[] = [];
  const trusted = new Set<string>();
  const ref: { client?: RelayClient } = {};
  const bus = new Bus({
    permissions: new MemoryPermissionStore(),
    prompter: { ask: vi.fn(async () => 'allow' as const) },
    remote: {
      isMember: (w, i) => ref.client!.isMember(w, i),
      isShared: (w, t) => ref.client!.isShared(w, t),
      isTrusted: (_w, i) => trusted.has(i),
    },
  });
  const client = await RelayClient.connect({
    url: relay!.url,
    identity,
    bus,
    dataDir: join(dir, name),
    shared: () => shared,
  });
  ref.client = client;
  cleanup.push(() => client.close());
  return { identity, bus, client, shared, trusted };
}

/** Anna runs the real agent bay and board with projects shop (shared) and blog; Ben joins. */
/** `inbox`: the board's inbox functions as in its manifest (ADR 0046). */
async function team(inbox = false) {
  const dir = mkdtempSync(join(tmpdir(), 'hangar-board-it-'));
  relay = await startRelay({ file: join(dir, 'relay.json'), operatorToken: OPERATOR });
  const anna = await instance('anna', dir);
  const ben = await instance('ben', dir);

  const agents = createAgentsBay(fakeSpawn());
  const a = agentsContext();
  await agents.activate(a.ctx);
  cleanup.push(() => agents.deactivate!());
  const manager = agents.manager!;
  const shop = await manager.addProject(createTempRepo('shop'));
  await manager.addProject(createTempRepo('blog'));
  manager.setProjectShared(shop.id, true);

  const b = boardContext();
  // The board asks the agent bay as a bay of the same instance.
  b.ctx.call.mockImplementation(
    async (target: string, args?: unknown) =>
      a.functions.get(target.slice(`${AGENTS}/`.length))!(args, {
        caller: { kind: 'bay', bayId: BOARD },
      }) as never,
  );
  await board.activate(b.ctx);
  for (const name of TASKS)
    anna.bus.register(
      BOARD,
      {
        name,
        sensitive: false,
        openToAgents: true,
        remote: true,
        ...(inbox && INBOX.includes(name) && { inbox: true }),
      },
      (x, info) => b.call(name, x, info),
    );

  await anna.client.create('team', OPERATOR);
  const joined = new Promise<void>((resolve) =>
    anna.client.onJoined((workspace, identity) => {
      void anna.client.addMember(workspace, identity).then(resolve);
    }),
  );
  await ben.client.join('team', await anna.client.invite('team'), anna.identity.fingerprint);
  await joined;
  await vi.waitFor(() => expect(ben.client.isMember('team', anna.identity.fingerprint)).toBe(true));
  return { anna, ben, b };
}

const session = { kind: 'session' as const, bayId: AGENTS, sessionId: 's1' };

describe('the board for agents of another instance over the relay (ADR 0037, Nachtrag)', () => {
  it('adds, claims and finishes tasks of a shared project', async () => {
    const { anna, ben } = await team();
    anna.shared.push(...TASKS.map((n) => `${BOARD}/${n}`));
    anna.client.announceAll('team');
    const id = (name: string) => `${remoteBayId(anna.identity.document, BOARD)}/${name}`;
    await vi.waitFor(() => expect(ben.bus.list().map((f) => f.id)).toContain(id('task.done')));

    const task = (await ben.bus.call(session, id('task.add'), {
      project: 'shop',
      title: 'Suche testen',
    })) as { id: string; createdBy: string };
    expect(task.createdBy).toBe(`${ben.identity.fingerprint.slice(0, 16)} (team)`);
    await ben.bus.call(session, id('task.claim'), { project: 'shop', id: task.id });
    expect(
      await ben.bus.call(session, id('task.done'), { project: 'shop', id: task.id, note: 'grün' }),
    ).toMatchObject({ status: 'done', sessionId: `remote:${ben.identity.fingerprint}/` });
    // The relay carries no session of the other side: the instance holds the task.
    await expect(ben.bus.call(session, id('task.list'), { project: 'blog' })).rejects.toThrow(
      'No such shared project',
    );
  });

  it('queues a task of another instance until the person accepts it; trusted runs at once (ADR 0046)', async () => {
    const { anna, ben } = await team(true);
    anna.shared.push(...TASKS.map((n) => `${BOARD}/${n}`));
    anna.client.announceAll('team');
    const id = (name: string) => `${remoteBayId(anna.identity.document, BOARD)}/${name}`;
    await vi.waitFor(() => expect(ben.bus.list().map((f) => f.id)).toContain(id('task.add')));

    const args = { project: 'shop', title: 'Aus dem Relay' };
    expect(await ben.bus.call(session, id('task.add'), args)).toEqual({
      queued: expect.any(String),
    });
    const [entry] = anna.bus.inboxEntries();
    expect(entry).toMatchObject({ caller: { name: 'ben' }, preview: 'Aus dem Relay' });
    const origin = { instance: 'ben', fingerprint: ben.identity.fingerprint, workspace: 'team' };
    expect(await anna.bus.acceptInbox(entry!.id)).toMatchObject({ title: 'Aus dem Relay', origin });

    anna.trusted.add(ben.identity.fingerprint);
    expect(
      await ben.bus.call(session, id('task.add'), { project: 'shop', title: 'Vertraut' }),
    ).toMatchObject({ title: 'Vertraut', origin });
    expect(anna.bus.inboxEntries()).toEqual([]);
  });

  it('is refused without the share list, even when called by name', async () => {
    const { anna, ben } = await team();
    expect(ben.bus.list().some((f) => f.id.endsWith(`${BOARD}/task.add`))).toBe(false);
    const forged = {
      kind: 'remote' as const,
      instance: ben.identity.fingerprint,
      workspace: 'team',
      bayId: AGENTS,
      sessionId: 's1',
    };
    await expect(
      anna.bus.call(forged, `${BOARD}/task.add`, { project: 'shop', title: 'x' }),
    ).rejects.toThrow('Access denied');
  });

  it('lets a worker claim, renew and finish without the inbox, only for its current claim (ADR 0047)', async () => {
    const { anna, ben, b } = await team(true);
    anna.shared.push(...TASKS.map((n) => `${BOARD}/${n}`));
    anna.client.announceAll('team');
    const id = (name: string) => `${remoteBayId(anna.identity.document, BOARD)}/${name}`;
    await vi.waitFor(() => expect(ben.bus.list().map((f) => f.id)).toContain(id('task.finish')));
    const call = (name: string, args: Record<string, unknown>) =>
      ben.bus.call(session, id(name), { project: 'shop', ...args });
    type Claimed = { id: string; claimId: string; revision: number; status: string };

    // The person's task carries this instance as origin; Ben is not trusted.
    const task = (await b.invoke('add', ((await b.invoke('projects')) as { id: string }[])[0]!.id, {
      title: 'Suche bauen',
    })) as { id: string };
    const first = (await call('task.claim', { id: task.id, leaseSeconds: 600 })) as Claimed;
    expect(first).toMatchObject({ status: 'doing', claimId: expect.any(String) });
    await expect(call('task.claim', { id: task.id })).rejects.toThrow('Task is claimed already');
    const attempt = { id: task.id, claimId: first.claimId, revision: first.revision };
    expect(await call('task.renew', attempt)).toMatchObject({ leaseUntil: expect.any(String) });

    // Released with a note, at once: no inbox entry. The old claim id is stale from then on.
    expect(
      await call('task.finish', { ...attempt, outcome: 'released', note: 'exit 1' }),
    ).toMatchObject({ status: 'open', notes: [{ text: 'exit 1', origin: { instance: 'ben' } }] });
    await expect(call('task.renew', attempt)).rejects.toThrow('Stale claim');
    const second = (await call('task.claim', { id: task.id })) as Claimed;
    const next = { id: task.id, claimId: second.claimId, revision: second.revision };
    await expect(
      call('task.finish', { ...next, claimId: 'foreign', outcome: 'done', note: 'x' }),
    ).rejects.toThrow('Stale claim');
    // The finished first attempt, sent late again: its stored answer, nothing changes.
    expect(await call('task.finish', { ...attempt, outcome: 'done', note: 'spät' })).toMatchObject({
      status: 'open',
      notes: [{ text: 'exit 1' }],
    });
    const done = { ...next, outcome: 'done', note: 'PR #1' };
    expect(await call('task.finish', done)).toMatchObject({ status: 'done' });
    // A lost answer, sent again: the same result, no second note.
    expect(((await call('task.finish', done)) as { notes: unknown[] }).notes).toHaveLength(2);
    expect(anna.bus.inboxEntries()).toEqual([]);

    // Everything else of the same caller waits in the person's inbox.
    for (const [name, args] of [
      ['task.add', { title: 'Mehr' }],
      ['task.note', { id: task.id, text: 'n' }],
      ['task.edit', { id: task.id, title: 'Anders' }],
    ] as const)
      expect(await call(name, args)).toEqual({ queued: expect.any(String) });
    expect(anna.bus.inboxEntries().map((e) => e.target)).toEqual(
      ['task.add', 'task.note', 'task.edit'].map((n) => `${BOARD}/${n}`),
    );
  });

  it('gives remote claims a default lease, cancels an attempt the person edits, and opens a task whose lease ran out (ADR 0047)', async () => {
    const { anna, ben, b } = await team(true);
    anna.shared.push(...TASKS.map((n) => `${BOARD}/${n}`));
    anna.client.announceAll('team');
    const id = (name: string) => `${remoteBayId(anna.identity.document, BOARD)}/${name}`;
    await vi.waitFor(() => expect(ben.bus.list().map((f) => f.id)).toContain(id('task.renew')));
    const call = (name: string, args: Record<string, unknown>) =>
      ben.bus.call(session, id(name), { project: 'shop', ...args });
    type Claimed = { id: string; claimId: string; revision: number };
    const [shop] = (await b.invoke('projects')) as { id: string }[];

    const edited = (await b.invoke('add', shop!.id, { title: 'A' })) as { id: string };
    const before = Date.now();
    const a = (await call('task.claim', { id: edited.id })) as Claimed & { leaseUntil: string };
    // No lease named: a remote claim gets 70 minutes (decided by Dennis 2027-01-02).
    const lease = Date.parse(a.leaseUntil) - before;
    expect(lease).toBeGreaterThanOrEqual(70 * 60_000);
    expect(lease).toBeLessThan(71 * 60_000);
    // The person edits it: open again at once, the worker's renew fails.
    expect(
      await b.invoke('edit', edited.id, { title: 'A, anders', description: '' }),
    ).toMatchObject({ status: 'open' });
    await expect(
      call('task.renew', { id: edited.id, claimId: a.claimId, revision: a.revision }),
    ).rejects.toThrow('Stale claim');

    const leased = (await b.invoke('add', shop!.id, { title: 'B' })) as { id: string };
    const l = (await call('task.claim', { id: leased.id, leaseSeconds: 60 })) as Claimed;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    try {
      expect(await b.invoke('state')).toContainEqual(
        expect.objectContaining({ id: leased.id, status: 'open' }),
      );
    } finally {
      vi.useRealTimers();
    }
    await expect(
      call('task.renew', { id: leased.id, claimId: l.claimId, revision: l.revision }),
    ).rejects.toThrow('Stale claim');
  });
});
