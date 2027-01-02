import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from '@hangar/bridge';
import { Bus, FilePermissionStore } from '@hangar/bus';
import type { BayContext } from '@hangar/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { Workspaces } from '@hangar/host';
// Throw-away repository for the agent bay's stored session (never a real project).
import { createTempRepo } from '../../../bays/agents/src/main/test-repo';
// The relay is an app of its own; its tests import it the same way.
import { startRelay } from '../../relay/src/relay';
import { startServer, type RunningServer } from './server';
import {
  bayRoot,
  dataWithDueJob,
  fixtureBays,
  hostModuleBayRoot,
  startBridge,
  waitForHealth,
} from './test-setup';

let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('startServer', () => {
  it('runs due jobs of the bays and shows the result in /health and jobs.json', async () => {
    const data = dataWithDueJob();
    const log: string[] = [];
    server = await startServer({
      data,
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [fixtureBays, hostModuleBayRoot()],
      tickMs: 50,
      log: (line) => log.push(line),
    });

    const health = await waitForHealth(server.url, (h) => !!h.jobs[0]?.lastRun);
    expect(health.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(health.bays).toEqual(
      expect.arrayContaining([
        { id: 'dev.hangar.jobtest', version: '0.1.0' },
        { id: 'dev.hangar.usesworkspaces', version: '0.1.0' },
      ]),
    );
    expect(health.errors).toEqual([
      expect.objectContaining({
        id: 'dev.hangar.usesbrowser',
        error: 'Host module "browser" is not available on the server',
      }),
    ]);
    expect(health.jobs).toEqual([
      expect.objectContaining({
        id: 'nightly',
        bayId: 'dev.hangar.jobtest',
        label: 'Nightly',
        lastRun: expect.objectContaining({ ok: true }),
      }),
    ]);
    // /health shows no job output: it may hold terminal content.
    expect(JSON.stringify(health)).not.toContain('done 1');
    const jobs = JSON.parse(readFileSync(join(data, 'jobs.json'), 'utf8'));
    expect(jobs[0].lastRun.output).toBe('done 1');

    expect(log).toContain(`listening on ${server.url}`);
    expect(log).toContain('bay dev.hangar.jobtest 0.1.0 loaded');
    expect(log.join('\n')).not.toContain('done 1');

    expect((await fetch(`${server.url}/other`)).status).toBe(404);
    expect((await fetch(`${server.url}/health`, { method: 'POST' })).status).toBe(404);
  });
});

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe('local server (ADR 0036)', () => {
  it('connects to the relay of its workspaces and keeps the keys without a keychain', async () => {
    const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const hello = new Promise<void>((resolve) =>
      relay.on('connection', (ws) => ws.on('message', () => resolve())),
    );
    await new Promise((r) => relay.once('listening', r));
    try {
      const data = mkdtempSync(join(tmpdir(), 'hangar-server-'));
      mkdirSync(join(data, 'workspaces'));
      writeFileSync(
        join(data, 'workspaces', 'workspaces.json'),
        JSON.stringify({
          relay: `ws://127.0.0.1:${(relay.address() as AddressInfo).port}`,
          workspaces: [],
          shared: {},
          waiting: {},
        }),
      );
      server = await start(data);
      await hello;
      const identity = JSON.parse(
        readFileSync(join(data, 'workspaces', 'relay-identity.json'), 'utf8'),
      ) as { keys: string };
      expect(identity.keys).toMatch(/^plain:/);
    } finally {
      relay.close();
    }
  });

  it('shows its workspaces to the paired desktop and tells it about changes', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-server-'));
    server = await start(data);
    const conn = await connect({ url: server.url.replace('http', 'ws') + '/connect' });
    try {
      await conn.pair(readFileSync(join(data, 'pair-code'), 'utf8'), 'Laptop');
      const changed = vi.fn();
      conn.onWorkspaces(changed);
      const view = (await conn.workspaces('view', [])) as { status: string; fingerprint: string };
      expect(view.status).toBe('off');
      expect(view.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      // A relay that is not there: the attempt fails and the status changes.
      await expect(conn.workspaces('connect', ['ws://127.0.0.1:1'])).rejects.toThrow();
      await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    } finally {
      conn.close();
    }
  });

  it('answers an instance of its workspaces through the relay, the desktop deciding (point 11)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hangar-relay-'));
    const relay = await startRelay({ file: join(root, 'relay.json'), operatorToken: 'op' });
    const notes = bayRoot(
      'dev.notes',
      `export default {
        async activate(ctx) {
          globalThis.__notesWorkspaces = !!ctx.workspaces;
          ctx.provide('note.read', () => 'hi');
        },
      };`,
    );
    const manifest = join(notes, 'dev.notes', 'manifest.json');
    writeFileSync(
      manifest,
      JSON.stringify({
        ...JSON.parse(readFileSync(manifest, 'utf8')),
        hostModules: ['workspaces'],
        functions: [{ name: 'note.read', sensitive: false, remote: true }],
      }),
    );
    const data = mkdtempSync(join(tmpdir(), 'hangar-server-'));
    server = await start(data, [notes]);
    const conn = await connect({ url: server.url.replace('http', 'ws') + '/connect' });
    const benBus = new Bus({
      permissions: new FilePermissionStore(join(root, 'ben-permissions.json')),
      prompter: { ask: async () => 'allow' },
      remote: { isMember: () => true, isShared: () => true },
    });
    const ben = new Workspaces({
      dir: join(root, 'ben'),
      name: 'ben',
      bus: benBus,
      protect: { encrypt: (t) => t, decrypt: (t) => t },
      onChange: () => {},
    });
    try {
      await conn.pair(readFileSync(join(data, 'pair-code'), 'utf8'), 'Laptop');
      conn.onAsk(async () => 'allow');
      expect((globalThis as Record<string, unknown>).__notesWorkspaces).toBe(true);
      await conn.workspaces('connect', [relay.url]);
      await conn.workspaces('create', ['team', 'op']);
      const invite = (await conn.workspaces('invite', ['team'])) as {
        token: string;
        fingerprint: string;
      };
      await ben.connect(relay.url);
      await ben.join('team', invite.token, invite.fingerprint);
      const benPrint = ben.view().fingerprint;
      await vi.waitFor(async () => {
        const view = (await conn.workspaces('view', [])) as {
          workspaces: { joined: { fingerprint: string }[] }[];
        };
        expect(view.workspaces[0]!.joined.map((j) => j.fingerprint)).toEqual([benPrint]);
      });
      await conn.workspaces('accept', ['team', benPrint]);
      await conn.workspaces('share', ['team', 'dev.notes/note.read', true]);
      const remote = () => benBus.list().find((f) => f.id.endsWith('/note.read'));
      await vi.waitFor(() => expect(remote()).toBeDefined(), { timeout: 5000 });
      const caller = { kind: 'bay' as const, bayId: 'dev.hangar.agents' };
      await expect(benBus.call(caller, remote()!.id, {})).resolves.toBe('hi');
    } finally {
      ben.close();
      conn.close();
      await relay.close();
    }
  });

  it('runs without workspaces while their keys are still in the keychain of the app', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-server-'));
    mkdirSync(join(data, 'workspaces'));
    writeFileSync(
      join(data, 'workspaces', 'relay-identity.json'),
      JSON.stringify({ document: {}, keys: 'safe:AAAA' }),
    );
    const log: string[] = [];
    server = await startServer({
      data,
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [],
      log: (line) => log.push(line),
    });
    expect(log).toContain(
      'workspaces not available: Keys are protected by the keychain of the app',
    );
  });

  const start = (data: string, bays: string[] = []) =>
    startServer({ data, host: '127.0.0.1', port: 0, roots: [], bays, log: () => {} });
  const listen = (data: string) =>
    JSON.parse(readFileSync(join(data, 'listen.json'), 'utf8')) as {
      port: number;
      fingerprint: string;
    };

  it('listens before the bays start and tells port and fingerprint in listen.json', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-local-'));
    // A bay whose start fails unless the server already answers on the port in listen.json.
    const bays = bayRoot(
      'dev.hangar.early',
      `import { readFileSync } from 'node:fs';
      export default {
        async activate() {
          const { port } = JSON.parse(readFileSync(${JSON.stringify(join(data, 'listen.json'))}, 'utf8'));
          const res = await fetch('http://127.0.0.1:' + port + '/health');
          if (res.status !== 200) throw new Error('not listening');
        },
      };`,
    );
    server = await start(data, [bays]);
    const health = await waitForHealth(server.url, () => true);
    expect(health.errors).toEqual([]);
    expect(health.bays).toEqual([{ id: 'dev.hangar.early', version: '0.1.0' }]);
    const { port, fingerprint } = listen(data);
    expect(server.url).toBe(`http://127.0.0.1:${port}`);
    const conn = await connect({ url: `ws://127.0.0.1:${port}/connect` });
    expect(conn.fingerprint).toBe(fingerprint);
    conn.close();
    // Windows has no POSIX file modes.
    if (process.platform !== 'win32')
      expect(statSync(join(data, 'listen.json')).mode & 0o777).toBe(0o600);
  });

  it('turns desktops away until the bays have started, so none sees an empty list', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-local-'));
    let open = () => {};
    (globalThis as { __serverGate?: Promise<void> }).__serverGate = new Promise<void>(
      (resolve) => (open = resolve),
    );
    const bays = bayRoot(
      'dev.hangar.slow',
      'export default { activate: () => globalThis.__serverGate };',
    );
    const starting = start(data, [bays]);
    await until(() => existsSync(join(data, 'listen.json')));
    const url = `ws://127.0.0.1:${listen(data).port}/connect`;
    await expect(connect({ url })).rejects.toThrow();
    open();
    server = await starting;
    const conn = await connect({ url });
    const token = await conn.pair(readFileSync(join(data, 'pair-code'), 'utf8'), 'Laptop');
    expect(token).toBeTruthy();
    expect(conn.bays).toEqual([{ id: 'dev.hangar.slow', version: '0.1.0' }]);
    conn.close();
  });

  it('keeps ELECTRON_RUN_AS_NODE of its LaunchAgent out of shells and jobs', async () => {
    // Electron in a shell (editors, other apps) would otherwise start as plain Node.
    process.env.ELECTRON_RUN_AS_NODE = '1';
    try {
      server = await start(mkdtempSync(join(tmpdir(), 'hangar-local-')));
      expect(process.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    } finally {
      delete process.env.ELECTRON_RUN_AS_NODE;
    }
  });

  it('encrypts its relay keys with HANGAR_KEY_PASSPHRASE and keeps it out of shells and jobs', async () => {
    process.env.HANGAR_KEY_PASSPHRASE = 'correct horse';
    try {
      const data = mkdtempSync(join(tmpdir(), 'hangar-local-'));
      server = await start(data);
      expect(process.env.HANGAR_KEY_PASSPHRASE).toBeUndefined();
      const { keys } = JSON.parse(
        readFileSync(join(data, 'workspaces', 'relay-identity.json'), 'utf8'),
      );
      expect(keys).toMatch(/^pass:/);
    } finally {
      delete process.env.HANGAR_KEY_PASSPHRASE;
    }
  });

  it('takes the port from listen.json again, and a free one when it is taken', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-local-'));
    server = await start(data);
    const { port } = listen(data);
    await server.close();
    server = await start(data);
    expect(listen(data).port).toBe(port);
    await server.close();
    // Another process holds the port now.
    const blocker = createNetServer();
    await new Promise<void>((r) => blocker.listen(port, '127.0.0.1', r));
    try {
      server = await start(data);
      expect(listen(data).port).not.toBe(port);
      expect(server.url).toBe(`http://127.0.0.1:${listen(data).port}`);
    } finally {
      blocker.close();
    }
  });
});

describe('host services on the server', () => {
  it('takes a checked path instead of the folder dialog and ends agent sessions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hangar-root-'));
    const g = globalThis as Record<string, unknown>;
    g.__probeRoot = root;
    const probe = bayRoot(
      'dev.probe',
      `export default {
        async activate(ctx) {
          ctx.notify({ title: 'x' });
          ctx.setBadge(1);
          ctx.ui.send('state', {});
          const ended = [];
          ctx.onAgentSessionEnded((s) => ended.push(s.sessionId));
          ctx.registerAgentSession('s1');
          globalThis.__probe = { ctx, ended, folder: await ctx.pickFolder({ path: globalThis.__probeRoot }) };
        },
      };`,
    );
    const broken = bayRoot(
      'dev.broken',
      `export default { activate() { throw new Error('kaputt'); } };`,
    );
    // A manifest that is no JSON: the error has no bay id.
    mkdirSync(join(broken, 'no-json'));
    writeFileSync(join(broken, 'no-json', 'manifest.json'), '{');
    // Without `log`, lines go to stdout.
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
    server = await startServer({
      data: dataWithDueJob(),
      host: '127.0.0.1',
      port: 0,
      roots: [root],
      bays: [probe, broken],
    });
    const log = stdout.mock.calls.map(([line]) => line as string);
    stdout.mockRestore();
    expect(log).toContainEqual(expect.stringMatching(/^bay .*no-json not loaded: /));
    const probed = g.__probe as { ctx: BayContext; ended: string[]; folder: string };
    expect(probed.folder).toBe(realpathSync(root));
    probed.ctx.unregisterAgentSession('s1');
    expect(probed.ended).toEqual(['s1']);
    expect(log).toContain('bay dev.broken not loaded: Start failed: kaputt');
    // The job's bay is not loaded: it has not run.
    const health = await waitForHealth(server.url, () => true);
    expect(health.jobs[0]).not.toHaveProperty('lastRun');
  });
});

describe('ctx.onBaysStarted (ADR 0049)', () => {
  /**
   * Bay `id` offers `ping` and calls `<other>/ping` in `activate` and in `onBaysStarted`;
   * with `gate` its `activate` then waits for `globalThis.__gate`.
   */
  const pinger = (id: string, other: string, gate = false) =>
    bayRoot(
      id,
      `export default {
        async activate(ctx) {
          ctx.provide('ping', () => '${id}');
          const r = (globalThis.__started ??= {});
          r['${id}'] = { inActivate: await ctx.call('${other}/ping', {}).catch((e) => e.message) };
          ctx.onBaysStarted(async () => {
            r['${id}'].inListener = await ctx.call('${other}/ping', {});
          });
          if (${gate}) {
            globalThis.__gated = true;
            await globalThis.__gate;
          }
        },
      };`,
      { uses: [`${other}/ping`], functions: [{ name: 'ping' }] },
    );

  it('names its workspace identity to the bays, for the origin of board tasks (ADR 0047)', async () => {
    const g = globalThis as { __instance?: unknown };
    delete g.__instance;
    const data = mkdtempSync(join(tmpdir(), 'hangar-server-'));
    const bays = bayRoot(
      'dev.m.instance',
      `export default { activate(ctx) { globalThis.__instance = ctx.instance; } };`,
    );
    server = await startServer({
      data,
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [bays],
      log: () => {},
    });
    const { document } = JSON.parse(
      readFileSync(join(data, 'workspaces', 'relay-identity.json'), 'utf8'),
    ) as { document: { name: string } };
    expect(g.__instance).toEqual({
      name: document.name,
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('runs after every bay finished activate, so bays that name each other can call', async () => {
    const g = globalThis as {
      __started?: Record<string, Record<string, string>>;
      __gate?: Promise<void>;
      __gated?: boolean;
    };
    delete g.__started;
    delete g.__gated;
    let release = () => {};
    g.__gate = new Promise((resolve) => (release = resolve));
    const started = (id: string) => g.__started?.[id] ?? {};
    const broken = bayRoot(
      'dev.m.broken',
      `export default { activate() { throw new Error('kaputt'); } };`,
    );
    const starting = startServer({
      data: mkdtempSync(join(tmpdir(), 'hangar-server-')),
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [pinger('dev.a', 'dev.z'), broken, pinger('dev.z', 'dev.a', true)],
      log: () => {},
    });
    // "Z" offers `ping` and then still runs `activate`: no listener may run yet.
    await vi.waitFor(() => expect(g.__gated).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started('dev.a').inListener).toBeUndefined();
    release();
    server = await starting;
    await vi.waitFor(() => expect(started('dev.a').inListener).toBe('dev.z'));
    // In `activate`, "A" starts before "Z" (name order): its call finds nothing.
    expect(started('dev.a').inActivate).toMatch(/Unknown function/);
    expect(started('dev.z').inActivate).toBe('dev.a');
    expect(started('dev.z').inListener).toBe('dev.a');
  });
});

describe('watched sessions after a cold start (ADR 0049, step 3)', () => {
  /** The bay of the repository with `main` as its main part; its manifest stays as it is. */
  const repoBay = (id: string, folder: string, main: string) => {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dirname, `../../../bays/${folder}/manifest.json`), 'utf8'),
    ) as Record<string, unknown>;
    return bayRoot(id, main, { ...manifest, ui: 'index.html', icon: 'icon.svg', main: 'main.mjs' });
  };
  const source = (path: string) => JSON.stringify(join(import.meta.dirname, '../../../bays', path));

  it('restores a stored watched session with its shell running through the proxy', async () => {
    const g = globalThis as {
      __coldSpawn?: { all: { options: { env: Record<string, string> } }[] };
    };
    delete g.__coldSpawn;
    const data = mkdtempSync(join(tmpdir(), 'hangar-server-'));
    const repo = createTempRepo('shop');
    const agentsData = join(data, 'bays', 'dev.hangar.agents');
    mkdirSync(agentsData, { recursive: true });
    writeFileSync(
      join(agentsData, 'state.json'),
      JSON.stringify({
        projects: [{ id: 'p1', name: 'shop', path: repo, watchTraffic: true }],
        sessions: [
          {
            id: 's1',
            projectId: 'p1',
            worktreePath: repo,
            branch: '',
            description: 'Login',
            status: 'idle',
            env: {},
            portBase: 41_000,
            statusbar: [],
            createdAt: '2026-11-30T00:00:00.000Z',
            place: 'project',
            watchTraffic: true,
          },
        ],
      }),
    );
    // Agent bay with a fake terminal; proxy bay with a fake engine (no mitmdump needed).
    const agents = repoBay(
      'dev.hangar.agents',
      'agents',
      `import { createAgentsBay } from ${source('agents/src/main/index.ts')};
      import { fakeSpawn } from ${source('agents/src/main/test-pty.ts')};
      const spawn = (globalThis.__coldSpawn = fakeSpawn());
      export default createAgentsBay(spawn, { file: '/bin/sh', args: [] }, '/nowhere');`,
    );
    const proxy = repoBay(
      'dev.hangar.proxy',
      'proxy',
      `import { mkdirSync, writeFileSync } from 'node:fs';
      import { createProxyBay } from ${source('proxy/src/main/index.ts')};
      import { Ca } from ${source('proxy/src/main/ca.ts')};
      const status = { state: 'running', version: '12.3.1', reason: null, listeners: 0,
        warnings: { broken: 0, unknown: 0, overflow: 0, dropped: 0 } };
      const engine = {
        start: async () => {}, stop: async () => {}, restart: async () => {},
        listen: async () => {}, unlisten: async () => {}, setCapture: async () => {},
        ignore: async () => {}, status: () => status, onEvent: () => {}, onStatus: () => {},
      };
      export default createProxyBay(() => engine, {
        ca: (dir) => {
          const ca = new Ca(dir, () => 'ROOTS');
          mkdirSync(ca.confdir, { recursive: true });
          writeFileSync(ca.certFile, 'CA');
          return ca;
        },
        find: () => 'mitmdump',
      });`,
    );
    server = await startServer({
      data,
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [agents, proxy],
      log: () => {},
    });
    await vi.waitFor(() => expect(g.__coldSpawn?.all).toHaveLength(1), { timeout: 10_000 });
    const env = g.__coldSpawn!.all[0]!.options.env;
    expect(env.HTTPS_PROXY).toMatch(/^http:\/\/hangar:[0-9a-f]{32}@127\.0\.0\.1:\d+$/);
    expect(env.NODE_EXTRA_CA_CERTS).toContain(join('dev.hangar.proxy', 'bundles', '1', 's1-'));
    const scrollback = join(agentsData, 'scrollback', 's1.log');
    expect(existsSync(scrollback) ? readFileSync(scrollback, 'utf8') : '').not.toContain(
      'not started',
    );
  });
});

describe('permission questions on the server (phase 11b)', () => {
  it('denies without a desktop and stores nothing; a desktop that denies stores the denial', async () => {
    const file = join(dataWithDueJob(), 'permissions.json');
    const b = await startBridge();
    const bus = new Bus({
      permissions: new FilePermissionStore(file),
      prompter: { ask: (r) => b.bridge.ask(r) },
    });
    bus.register('dev.vault', { name: 'secret.read', sensitive: true }, async () => 'geheim');
    const agent = { kind: 'session', bayId: 'dev.hangar.agents', sessionId: 's1' } as const;
    bus.startSession('s1');
    try {
      await expect(bus.call(agent, 'dev.vault/secret.read', {})).rejects.toThrow(
        'Access denied: dev.hangar.agents → dev.vault/secret.read (no desktop connected to ask: set a rule in permissions.json)',
      );
      expect(bus.grants()).toEqual([]);
      bus.setMode('dev.hangar.agents', 'dev.vault/secret.read', 'allow');
      await expect(bus.call(agent, 'dev.vault/secret.read', {})).resolves.toBe('geheim');

      bus.revoke('dev.hangar.agents', 'dev.vault/secret.read');
      const conn = await connect({ url: b.url });
      await conn.pair(b.code(), 'Laptop');
      conn.onAsk(async () => 'deny');
      await expect(bus.call(agent, 'dev.vault/secret.read', {})).rejects.toThrow('denied');
      expect(bus.grants()).toMatchObject([{ subject: 'dev.hangar.agents', mode: 'deny' }]);
      conn.close();
    } finally {
      b.close();
    }
  });
});

describe('server jobs for the desktop (phase 11d)', () => {
  it('lists, pauses, runs and removes jobs for a paired desktop and reports changes', async () => {
    const log: string[] = [];
    server = await startServer({
      data: dataWithDueJob(),
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [fixtureBays],
      // No run of its own during the test.
      tickMs: 60_000,
      log: (line) => log.push(line),
    });
    const url = server.url.replace('http', 'ws') + '/connect';
    const code = log.findLast((l) => l.startsWith('pairing code '))!.slice('pairing code '.length);

    const stranger = await connect({ url });
    await expect(stranger.jobs()).rejects.toThrow('Not paired');
    await expect(stranger.job('run', 'nightly')).rejects.toThrow('Not paired');
    stranger.close();

    const conn = await connect({ url });
    await conn.pair(code, 'Laptop');
    const changes = vi.fn();
    conn.onJobs(changes);
    expect(await conn.jobs()).toEqual([
      expect.objectContaining({ id: 'nightly', label: 'Nightly', paused: false, available: true }),
    ]);
    await conn.job('pause', 'nightly');
    expect((await conn.jobs())[0]).toMatchObject({ paused: true });
    await conn.job('resume', 'nightly');
    expect((await conn.jobs())[0]).toMatchObject({ paused: false });
    await conn.job('run', 'nightly');
    expect((await conn.jobs())[0]).toMatchObject({ lastRun: { ok: true, output: 'done 1' } });
    await expect(conn.job('run', 'nope')).rejects.toThrow('Unknown job "nope"');
    await conn.job('remove', 'nightly');
    expect(await conn.jobs()).toEqual([]);
    await vi.waitFor(() => expect(changes.mock.calls.length).toBeGreaterThanOrEqual(4));
    conn.close();
  });
});

describe('bays of the desktop for agents of the local server (ADR 0036)', () => {
  const tab = {
    bayId: 'dev.hangar.browser',
    spec: { name: 'tab.open', sensitive: false, openToAgents: true },
  };
  // An agent bay that hands out the token of session s1 and ends it on `end`.
  const agentBay = () =>
    bayRoot(
      'dev.agents',
      `export default {
        activate(ctx) {
          const access = ctx.registerAgentSession('s1');
          ctx.setRunning(1);
          ctx.ui.handle('access', () => access);
          // The shell ended with exit; its session stays.
          ctx.ui.handle('exit', () => ctx.setRunning(0));
          ctx.ui.handle('end', () => ctx.unregisterAgentSession('s1'));
        },
      };`,
    );
  const mcp = async (access: { token: string; mcpUrl: string }, method: string, params = {}) => {
    const res = await fetch(access.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${access.token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return ((await res.json()) as { result: Record<string, unknown> }).result;
  };
  const tools = async (access: { token: string; mcpUrl: string }) =>
    ((await mcp(access, 'tools/list')).tools as { name: string }[]).map((t) => t.name);

  it('calls the offered functions on the desktop, keeps them over a restart and fails without it', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-local-'));
    const bays = agentBay();
    const log: string[] = [];
    const start = () =>
      startServer({
        data,
        host: '127.0.0.1',
        port: 0,
        roots: [],
        bays: [bays],
        log: (l) => log.push(l),
      });
    server = await start();
    const url = server.url.replace('http', 'ws') + '/connect';
    const conn = await connect({ url });
    await conn.pair(readFileSync(join(data, 'pair-code'), 'utf8'), 'Laptop');
    const calls: unknown[] = [];
    conn.onCall(async (...c) => (calls.push(c), { id: 't1' }));
    const ended = vi.fn();
    conn.onSessionEnded(ended);
    // A bay of the server keeps its own function; the desktop cannot take it over.
    await conn.offer([tab, { bayId: 'dev.agents', spec: { name: 'x', sensitive: false } }]);
    const access = (await conn.invoke('dev.agents', 'access', [])) as {
      token: string;
      mcpUrl: string;
    };
    expect(await tools(access)).toContain('dev.hangar.browser/tab.open');
    expect(await tools(access)).not.toContain('dev.agents/x');
    const result = await mcp(access, 'tools/call', {
      name: 'dev.hangar.browser/tab.open',
      arguments: { url: 'http://x' },
    });
    expect(result.content).toEqual([{ type: 'text', text: '{"id":"t1"}' }]);
    expect(calls).toEqual([
      [
        'dev.hangar.browser/tab.open',
        { url: 'http://x' },
        { bayId: 'dev.agents', sessionId: 's1' },
        expect.any(AbortSignal),
      ],
    ]);
    // The tray counts the running shells, not the sessions.
    await vi.waitFor(() => expect(conn.sessions).toBe(1));
    await conn.invoke('dev.agents', 'exit', []);
    await vi.waitFor(() => expect(conn.sessions).toBe(0));
    // An offer replaces the last one.
    await conn.offer([]);
    expect(await tools(access)).not.toContain('dev.hangar.browser/tab.open');
    await conn.offer([tab]);
    await conn.invoke('dev.agents', 'end', []);
    await vi.waitFor(() => expect(ended).toHaveBeenCalledWith('dev.agents', 's1'));
    conn.close();
    await server.close();

    // Started again without the desktop: the tools stay listed, a call says why it fails.
    process.env.HANGAR_LOCALE = 'de';
    try {
      server = await start();
      const again = await connect({ url: server.url.replace('http', 'ws') + '/connect' });
      await again.pair(readFileSync(join(data, 'pair-code'), 'utf8'), 'Laptop');
      const access2 = (await again.invoke('dev.agents', 'access', [])) as typeof access;
      again.close();
      expect(await tools(access2)).toContain('dev.hangar.browser/tab.open');
      const failed = await mcp(access2, 'tools/call', {
        name: 'dev.hangar.browser/tab.open',
        arguments: {},
      });
      expect(failed).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: 'Hangar ist nicht geöffnet' }],
      });
    } finally {
      delete process.env.HANGAR_LOCALE;
    }
  });

  it('offers functions only for bays to its bays, never to its agents (ADR 0021)', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-local-'));
    const target = 'dev.hangar.secrets/secret.resolve';
    const bays = bayRoot(
      'dev.agents',
      `export default {
        activate(ctx) {
          const access = ctx.registerAgentSession('s1');
          ctx.ui.handle('access', () => access);
          ctx.ui.handle('resolve', () => ctx.call('${target}', { names: ['TOKEN'] }));
        },
      };`,
      { uses: [target] },
    );
    server = await startServer({ data, host: '127.0.0.1', port: 0, roots: [], bays: [bays] });
    const conn = await connect({ url: server.url.replace('http', 'ws') + '/connect' });
    try {
      await conn.pair(readFileSync(join(data, 'pair-code'), 'utf8'), 'Laptop');
      const calls: unknown[] = [];
      conn.onCall(async (...c) => (calls.push(c.slice(0, 3)), { TOKEN: 'geheim' }));
      // The app checks, the server does not ask as well (ADR 0036, Nachtrag).
      const asked: unknown[] = [];
      conn.onAsk(async (request) => (asked.push(request), 'allow'));
      const secret = {
        bayId: 'dev.hangar.secrets',
        spec: { name: 'secret.resolve', sensitive: true, bayOnly: true },
      };
      await conn.offer([secret]);
      const access = (await conn.invoke('dev.agents', 'access', [])) as {
        token: string;
        mcpUrl: string;
      };
      expect(await tools(access)).not.toContain(target);
      expect(await mcp(access, 'tools/call', { name: target, arguments: {} })).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: expect.stringContaining('Access denied') }],
      });
      expect(await conn.invoke('dev.agents', 'resolve', [])).toEqual({ TOKEN: 'geheim' });
      expect(calls).toEqual([[target, { names: ['TOKEN'] }, { bayId: 'dev.agents' }]]);
      expect(asked).toEqual([]);
    } finally {
      conn.close();
    }
  });

  it('lets a bay that calls the desktop while starting wait for its offer (restored shells)', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-local-'));
    const target = 'dev.hangar.secrets/secret.resolve';
    const secret = {
      bayId: 'dev.hangar.secrets',
      spec: { name: 'secret.resolve', sensitive: true, bayOnly: true },
    };
    // Offered by the desktop before the restart.
    writeFileSync(join(data, 'desktop-functions.json'), JSON.stringify([secret]));
    const bays = bayRoot(
      'dev.agents',
      `export default {
        activate(ctx) {
          // Like restore() in the agent bay (ADR 0049): before any desktop can connect.
          let early;
          ctx.onBaysStarted(() => {
            early = ctx.call('${target}', { names: ['TOKEN'] }).catch((e) => e.message);
          });
          ctx.ui.handle('early', () => early);
        },
      };`,
      { uses: [target] },
    );
    // In the shared bays folder, but not run here: it needs the host module of the app.
    const secrets = bayRoot('dev.hangar.secrets', 'export default { activate() {} };', {
      hostModules: ['secrets'],
      functions: [secret.spec],
    });
    server = await startServer({
      data,
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [bays, secrets],
    });
    const conn = await connect({ url: server.url.replace('http', 'ws') + '/connect' });
    try {
      await conn.pair(readFileSync(join(data, 'pair-code'), 'utf8'), 'Laptop');
      conn.onCall(async () => ({ TOKEN: 'geheim' }));
      await conn.offer([secret]);
      expect(await conn.invoke('dev.agents', 'early', [])).toEqual({ TOKEN: 'geheim' });
    } finally {
      conn.close();
    }
  });

  it('ignores a damaged file of offered functions', async () => {
    const data = mkdtempSync(join(tmpdir(), 'hangar-local-'));
    writeFileSync(join(data, 'desktop-functions.json'), '{');
    server = await startServer({
      data,
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [],
      log: () => {},
    });
    await server.close();
    // Entries in the wrong shape are left out; the LaunchAgent would restart it in a loop.
    writeFileSync(
      join(data, 'desktop-functions.json'),
      JSON.stringify([
        null,
        { bayId: 'x' },
        { bayId: 'dev.b', spec: { name: 'f', sensitive: false } },
        { bayId: 'dev.c', spec: { name: 'g', sensitive: true, bayOnly: 'ja' } },
      ]),
    );
    server = await startServer({
      data,
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [],
      log: () => {},
    });
    expect((await fetch(`${server.url}/health`)).status).toBe(200);
  });

  it('answers /health only for a loopback Host header (no DNS rebinding)', async () => {
    server = await startServer({
      data: mkdtempSync(join(tmpdir(), 'hangar-local-')),
      host: '127.0.0.1',
      port: 0,
      roots: [],
      bays: [],
      log: () => {},
    });
    const status = (host: string) =>
      new Promise<number | undefined>((resolve, reject) =>
        request(`${server!.url}/health`, { headers: { host } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
          .on('error', reject)
          .end(),
      );
    expect(await status('attacker.example')).toBe(403);
    expect(await status('attacker.example:7420')).toBe(403);
    expect(await status('127.0.0.1.attacker.example')).toBe(403);
    expect(await status('[::1')).toBe(403);
    // An SSH tunnel forwards from another local port; any loopback name and port is fine.
    expect(await status('127.0.0.1:61234')).toBe(200);
    expect(await status('localhost:7420')).toBe(200);
    expect(await status('[::1]:7420')).toBe(200);
  });
});
