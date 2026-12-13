import type { Engine, EngineStatus } from './engine';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallInfo } from '@hangar/sdk';
import { Bus, type Decision } from '@hangar/bus';
import type { AddonEvent } from './protocol';
import type { Counters } from './store';
import { Ca } from './ca';
import {
  createProxyBay,
  freePort,
  ignorePattern,
  installAddon,
  type ProxyBayOptions,
  type ProxyEnv,
} from './index';
import { fakeContext } from './test-ctx';

const status = (state: EngineStatus['state']): EngineStatus => ({
  state,
  version: null,
  reason: null,
  listeners: 0,
  warnings: { broken: 0, unknown: 0, overflow: 0, dropped: 0 },
});

function fakeEngine() {
  let current = status('stopped');
  const statusListeners: ((s: EngineStatus) => void)[] = [];
  const engine = {
    start: vi.fn(),
    stop: vi.fn(async () => {}),
    restart: vi.fn(async () => {}),
    // Like the real engine: the first listen starts it.
    listen: vi.fn(async (_port: number, _password: string) => {
      current = status('running');
    }),
    unlisten: vi.fn(async (_port: number) => {}),
    setCapture: vi.fn(),
    ignore: vi.fn(),
    status: () => current,
    onEvent: vi.fn(),
    onStatus: (l: (s: EngineStatus) => void) => void statusListeners.push(l),
  } satisfies Engine;
  const setState = (state: EngineStatus['state'], more: Partial<EngineStatus> = {}) => {
    current = { ...status(state), ...more };
    for (const l of statusListeners) l(current);
  };
  return { engine, setState };
}

const ROOTS = '-----BEGIN CERTIFICATE-----\nROOTS\n-----END CERTIFICATE-----\n';
const CA = '-----BEGIN CERTIFICATE-----\nHANGAR\n-----END CERTIFICATE-----\n';

function setup(options: ProxyBayOptions = {}) {
  const { engine, setState } = fakeEngine();
  let port = 50_000;
  const bay = createProxyBay(() => engine, {
    // mitmdump writes the CA on its first start; the fake engine does not.
    ca: (dataDir) => {
      const ca = new Ca(dataDir, () => ROOTS);
      mkdirSync(ca.confdir, { recursive: true });
      writeFileSync(ca.certFile, CA);
      return ca;
    },
    find: () => '/bin/mitmdump',
    pickPort: async () => ++port,
    ...options,
  });
  const fake = fakeContext();
  const settingsChanged = () =>
    fake.ctx.settings.onChange.mock.calls[0]![0] as (c: { key: string; value: string }) => void;
  return { bay, engine, setState, ...fake, settingsChanged };
}

const agents: CallInfo = { caller: { kind: 'bay', bayId: 'dev.hangar.agents' } };
const localServer: CallInfo = { caller: { kind: 'local-server', bayId: 'dev.hangar.agents' } };

/** `proxy.env` as `as` would call it. */
const proxyEnv = (
  ctx: ReturnType<typeof fakeContext>['ctx'],
  args: unknown,
  as: CallInfo = agents,
) => {
  const fn = ctx.provide.mock.calls.find(([name]) => name === 'proxy.env')![1];
  return Promise.resolve(fn(args, as)) as Promise<ProxyEnv>;
};
const ended = (ctx: ReturnType<typeof fakeContext>['ctx']) =>
  ctx.onAgentSessionEnded.mock.calls[0]![0] as (s: { bayId: string; sessionId: string }) => void;

describe('dev.hangar.proxy', () => {
  it('reports the engine status to bays and its UI, and status changes to the UI', async () => {
    const { bay, ctx, call, invoke, setState } = setup();
    await bay.activate(ctx);
    expect(ctx.provide).toHaveBeenCalledWith('proxy.status', expect.any(Function), {
      type: 'object',
      properties: {},
    });
    // Not started yet but startable: usable, so `running` for the agent bay.
    expect(await call('proxy.status')).toEqual({ engine: 'running' });
    setState('running');
    expect(await invoke('status')).toMatchObject({ state: 'running' });
    expect(ctx.ui.send).toHaveBeenCalledWith(
      'status',
      expect.objectContaining({ state: 'running' }),
    );
  });

  it('restarts a started engine when its settings change', async () => {
    const { bay, ctx, engine, setState, settingsChanged } = setup();
    await bay.activate(ctx);
    settingsChanged()({ key: 'mitmdumpPath', value: '/x' });
    expect(engine.restart).not.toHaveBeenCalled(); // never started: nothing to restart
    setState('failed');
    settingsChanged()({ key: 'mitmdumpPath', value: '/x' });
    settingsChanged()({ key: 'other', value: '' });
    expect(engine.restart).toHaveBeenCalledTimes(1);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    engine.restart.mockRejectedValueOnce(new Error('mitmdump not found'));
    settingsChanged()({ key: 'upstreamCaFile', value: '/ca.pem' });
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith('[proxy] restart: mitmdump not found'),
    );
    warn.mockRestore();
  });

  it('stops the engine only after a settings restart running at deactivate, and starts none after it (finding 13, review 2026-12-13)', async () => {
    const { bay, ctx, engine, setState, settingsChanged } = setup();
    await bay.activate(ctx);
    setState('running');
    const order: string[] = [];
    let release!: () => void;
    engine.restart.mockImplementationOnce(
      () => new Promise<void>((r) => (release = () => (order.push('restarted'), r()))),
    );
    engine.stop.mockImplementation(async () => void order.push('stop'));
    settingsChanged()({ key: 'mitmdumpPath', value: '/x' });
    const stopped = bay.deactivate?.();
    // Without the fix deactivate stops at once, before the restart ends.
    await new Promise((r) => setTimeout(r, 10));
    release();
    await stopped;
    expect(order).toEqual(['restarted', 'stop']);
    // A change after deactivate restarts nothing (the fake engine still says running).
    settingsChanged()({ key: 'mitmdumpPath', value: '/y' });
    expect(engine.restart).toHaveBeenCalledTimes(1);
  });

  it('stops the engine on deactivate', async () => {
    const { bay, ctx, engine } = setup();
    await bay.deactivate?.();
    await bay.activate(ctx);
    await bay.deactivate?.();
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it('does not bind for a proxy.env call still picking its port at deactivate (review 2026-12-06)', async () => {
    let picked = (_port: number) => {};
    const pickPort = vi.fn(() => new Promise<number>((r) => (picked = r)));
    const { bay, ctx, engine } = setup({ pickPort });
    await bay.activate(ctx);
    const pending = proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    await vi.waitFor(() => expect(pickPort).toHaveBeenCalled());
    await bay.deactivate?.();
    picked(50_001);
    await expect(pending).rejects.toThrow('Proxy bay stopped');
    expect(engine.listen).not.toHaveBeenCalled();
  });

  it('builds a real engine by default that starts only on demand', async () => {
    const bay = createProxyBay();
    const { ctx, call } = fakeContext();
    ctx.settings.get.mockReturnValue('');
    await bay.activate(ctx);
    // `mitmdump` may or may not be installed where the test runs.
    expect(['running', 'missing']).toContain(
      ((await call('proxy.status')) as { engine: string }).engine,
    );
    await bay.deactivate?.();
  });
});

describe('proxy.env (ADR 0049, step 3)', () => {
  it('binds a port with credentials and answers with the variables only after the bind', async () => {
    const { bay, ctx, engine } = setup({ platform: 'darwin' });
    await bay.activate(ctx);
    let bound = () => {};
    engine.listen.mockImplementationOnce(() => new Promise<void>((r) => (bound = r)));
    let answered = false;
    const pending = proxyEnv(ctx, { sessionId: 's1', inherited: {} }).then((a) => {
      answered = true;
      return a;
    });
    await vi.waitFor(() => expect(engine.listen).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 10));
    expect(answered).toBe(false);
    bound();
    const answer = await pending;
    const [port, password] = engine.listen.mock.calls[0]! as [number, string];
    expect(port).toBe(50_001);
    expect(password).toMatch(/^[0-9a-f]{32}$/);
    const url = `http://hangar:${password}@127.0.0.1:${port}`;
    const noProxy = 'localhost,127.0.0.1,::1';
    expect(answer.env).toEqual({
      HTTPS_PROXY: url,
      https_proxy: url,
      HTTP_PROXY: url,
      http_proxy: url,
      ALL_PROXY: url,
      all_proxy: url,
      NO_PROXY: noProxy,
      no_proxy: noProxy,
      NODE_EXTRA_CA_CERTS: answer.bundle,
      SSL_CERT_FILE: answer.bundle,
      REQUESTS_CA_BUNDLE: answer.bundle,
      CURL_CA_BUNDLE: answer.bundle,
      CODEX_CA_CERTIFICATE: answer.bundle,
      GIT_SSL_CAINFO: answer.bundle,
      GIT_HTTP_PROXY_AUTHMETHOD: 'basic',
    });
    expect(answer.gitConfig).toBeUndefined();
    expect(readFileSync(answer.bundle, 'utf8')).toBe(ROOTS + CA);
    // The CA alone, for curl.exe on Windows.
    expect(readFileSync(answer.caFile, 'utf8')).toBe(CA);
    // Project and name of the session come from the agent bay.
    expect(ctx.call).toHaveBeenCalledWith('dev.hangar.agents/session.info', { sessionId: 's1' });
  });

  it('keeps port and credentials per session; other certificates give a new bundle, the old file stays', async () => {
    const { bay, ctx, engine } = setup();
    await bay.activate(ctx);
    const dir = mkdtempSync(join(tmpdir(), 'hangar-proxy-inherited-'));
    const company = join(dir, 'company.pem');
    writeFileSync(company, '-----BEGIN CERTIFICATE-----\nCOMPANY\n-----END CERTIFICATE-----\n');
    const first = await proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    const old = readFileSync(first.bundle);
    const again = await proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    expect(again).toEqual(first);
    const other = await proxyEnv(ctx, {
      sessionId: 's1',
      inherited: { NODE_EXTRA_CA_CERTS: company },
    });
    // Every call makes sure the listener is there, always with the same port and password.
    expect(new Set(engine.listen.mock.calls.map((c) => c.join()))).toHaveProperty('size', 1);
    expect(other.env.HTTPS_PROXY).toBe(first.env.HTTPS_PROXY);
    expect(other.bundle).not.toBe(first.bundle);
    expect(readFileSync(other.bundle, 'utf8')).toContain('COMPANY');
    expect(readFileSync(first.bundle).equals(old)).toBe(true);
    // Calls at the same time bind once.
    const [a, b] = await Promise.all([
      proxyEnv(ctx, { sessionId: 's2', inherited: {} }),
      proxyEnv(ctx, { sessionId: 's2', inherited: {} }),
    ]);
    expect(a.env.HTTPS_PROXY).toBe(b.env.HTTPS_PROXY);
    expect(new Set(engine.listen.mock.calls.map((c) => c.join()))).toHaveProperty('size', 2);
  });

  it('binds a cached port again at every call, and fails with the reason of the engine', async () => {
    const { bay, ctx, engine } = setup();
    await bay.activate(ctx);
    const first = await proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    // The engine lost the listener (failed, or a restart could not bind it again).
    engine.listen.mockRejectedValueOnce(new Error('mitmdump not found'));
    await expect(proxyEnv(ctx, { sessionId: 's1', inherited: {} })).rejects.toThrow(
      'mitmdump not found',
    );
    const again = await proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    expect(again.env.HTTPS_PROXY).toBe(first.env.HTTPS_PROXY);
    expect(engine.listen).toHaveBeenCalledTimes(3);
    expect(engine.listen.mock.calls[2]).toEqual(engine.listen.mock.calls[0]);
  });

  it('unbinds an ended session only after a bind still running for it', async () => {
    const { bay, ctx, engine } = setup();
    await bay.activate(ctx);
    await proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    let bound = () => {};
    engine.listen.mockImplementationOnce(() => new Promise<void>((r) => (bound = r)));
    const pending = proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    await vi.waitFor(() => expect(engine.listen).toHaveBeenCalledTimes(2));
    ended(ctx)({ bayId: 'dev.hangar.agents', sessionId: 's1' });
    await new Promise((r) => setTimeout(r, 10));
    expect(engine.unlisten).not.toHaveBeenCalled();
    bound();
    await pending;
    await vi.waitFor(() => expect(engine.unlisten).toHaveBeenCalledTimes(1));
  });

  it('also waits for a bind again that still waits for the first one', async () => {
    const { bay, ctx, engine } = setup();
    await bay.activate(ctx);
    let bound = () => {};
    engine.listen.mockImplementationOnce(() => new Promise<void>((r) => (bound = r)));
    const first = proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    await vi.waitFor(() => expect(engine.listen).toHaveBeenCalledTimes(1));
    let rebound = () => {};
    engine.listen.mockImplementationOnce(() => new Promise<void>((r) => (rebound = r)));
    const second = proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    ended(ctx)({ bayId: 'dev.hangar.agents', sessionId: 's1' });
    bound();
    await first;
    await vi.waitFor(() => expect(engine.listen).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(engine.unlisten).not.toHaveBeenCalled();
    rebound();
    await second;
    await vi.waitFor(() => expect(engine.unlisten).toHaveBeenCalledTimes(1));
  });

  it('never hands one port to two sessions binding at the same time', async () => {
    const ports = [50_001, 50_001, 50_002];
    const { bay, ctx } = setup({ pickPort: async () => ports.shift()! });
    await bay.activate(ctx);
    const [a, b] = await Promise.all([
      proxyEnv(ctx, { sessionId: 's1', inherited: {} }),
      proxyEnv(ctx, { sessionId: 's2', inherited: {} }),
    ]);
    expect(new URL(a.env.HTTPS_PROXY!).port).not.toBe(new URL(b.env.HTTPS_PROXY!).port);
  });

  it('adds the Git backend on Windows', async () => {
    const { bay, ctx } = setup({ platform: 'win32' });
    await bay.activate(ctx);
    const answer = await proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    expect(answer.gitConfig).toEqual([['http.sslBackend', 'openssl']]);
  });

  it('unbinds an ended session and does not reuse its port within 60 s', async () => {
    let clock = 1_000_000;
    const ports = [50_001, 50_001, 50_001, 50_002];
    const { bay, ctx, engine } = setup({
      now: () => clock,
      pickPort: async () => ports.shift()!,
    });
    await bay.activate(ctx);
    await proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    // Another bay's session or another origin's: not this one.
    ended(ctx)({ bayId: 'dev.other', sessionId: 's1' });
    await new Promise((r) => setTimeout(r, 10));
    expect(engine.unlisten).not.toHaveBeenCalled();
    ended(ctx)({ bayId: 'dev.hangar.agents', sessionId: 's1' });
    await vi.waitFor(() => expect(engine.unlisten).toHaveBeenCalledWith(50_001));
    const next = await proxyEnv(ctx, { sessionId: 's2', inherited: {} });
    expect(next.env.HTTPS_PROXY).toContain(':50002');
    // The 60 s count from the end of the unbind, not its start.
    let unbound = () => {};
    engine.unlisten.mockImplementationOnce(() => new Promise<void>((r) => (unbound = r)));
    ended(ctx)({ bayId: 'dev.hangar.agents', sessionId: 's2' });
    await vi.waitFor(() => expect(engine.unlisten).toHaveBeenCalledTimes(2));
    clock += 2000;
    unbound();
    await new Promise((r) => setTimeout(r, 10));
    clock += 59_000;
    ports.push(50_002, 50_003);
    const blocked = await proxyEnv(ctx, { sessionId: 's3', inherited: {} });
    expect(blocked.env.HTTPS_PROXY).toContain(':50003');
    clock += 1000;
    ports.push(50_002);
    const later = await proxyEnv(ctx, { sessionId: 's4', inherited: {} });
    expect(later.env.HTTPS_PROXY).toContain(':50002');
    // An unbind that fails is logged, not thrown.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    engine.unlisten.mockRejectedValueOnce(new Error('gone'));
    ended(ctx)({ bayId: 'dev.hangar.agents', sessionId: 's4' });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('[proxy] unlisten 50002: gone'));
    warn.mockRestore();
  });

  it('keys sessions by origin: the same id from the local server gets its own port', async () => {
    const { bay, ctx, engine } = setup();
    await bay.activate(ctx);
    const here = await proxyEnv(ctx, { sessionId: 's1', inherited: {} });
    const there = await proxyEnv(ctx, { sessionId: 's1', inherited: {} }, localServer);
    expect(there.env.HTTPS_PROXY).not.toBe(here.env.HTTPS_PROXY);
    ended(ctx)({ bayId: 'local-server:dev.hangar.agents', sessionId: 's1' });
    await vi.waitFor(() =>
      expect(engine.unlisten).toHaveBeenCalledWith(Number(new URL(there.env.HTTPS_PROXY!).port)),
    );
    expect(engine.unlisten).toHaveBeenCalledTimes(1);
  });

  it('answers only the agent bay, and fails with the reason of the engine', async () => {
    const { bay, ctx, engine } = setup();
    await bay.activate(ctx);
    const args = { sessionId: 's1', inherited: {} };
    const callers: CallInfo['caller'][] = [
      { kind: 'bay', bayId: 'dev.other' },
      { kind: 'session', bayId: 'dev.hangar.agents', sessionId: 's1' },
      { kind: 'local-server', bayId: 'dev.hangar.agents', sessionId: 's1' },
    ];
    for (const caller of callers)
      await expect(proxyEnv(ctx, args, { caller })).rejects.toThrow(
        'proxy.env is only for the agent bay',
      );
    await expect(proxyEnv(ctx, { sessionId: '' })).rejects.toThrow('Invalid arguments');
    await expect(proxyEnv(ctx, { sessionId: 's1', inherited: { A: 1 } })).rejects.toThrow(
      'Invalid arguments',
    );
    engine.listen.mockRejectedValueOnce(new Error('mitmdump not found'));
    await expect(proxyEnv(ctx, args)).rejects.toThrow('mitmdump not found');
    // Not cached: the next start tries again.
    await expect(proxyEnv(ctx, args)).resolves.toMatchObject({ env: expect.any(Object) });
  });

  it('answers in the shape of the roadmap: running, missing or failed, with version and reason', async () => {
    const { bay, ctx, call, invoke, setState } = setup({
      find: () => {
        throw new Error('mitmdump not found: install mitmproxy (uv tool install mitmproxy)');
      },
    });
    await bay.activate(ctx);
    expect(await call('proxy.status')).toEqual({
      engine: 'missing',
      reason: 'mitmdump not found: install mitmproxy (uv tool install mitmproxy)',
    });
    // The UI shows the install hint from its state (step 5).
    ctx.call.mockResolvedValue([]);
    expect(await invoke('state')).toMatchObject({
      missing: 'mitmdump not found: install mitmproxy (uv tool install mitmproxy)',
    });
    setState('running', { version: '12.3.1' });
    expect(await call('proxy.status')).toEqual({ engine: 'running', version: '12.3.1' });
    setState('starting');
    expect(await call('proxy.status')).toEqual({ engine: 'running' });
    // An outage: proxied requests fail until the restart, so switching on waits too.
    setState('restarting', { version: '12.3.1', reason: 'mitmdump exited (1)' });
    expect(await call('proxy.status')).toEqual({
      engine: 'failed',
      version: '12.3.1',
      reason: 'mitmdump exited (1)',
    });
    setState('failed', { reason: 'mitmproxy 11.0.0 is not supported (needs >=12.3,<13)' });
    expect(await call('proxy.status')).toEqual({
      engine: 'failed',
      reason: 'mitmproxy 11.0.0 is not supported (needs >=12.3,<13)',
    });
  });
});

describe('freePort', () => {
  it('finds a loopback port nothing listens on', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    const server = createServer();
    await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
    server.close();
  });
});

describe('installAddon', () => {
  it('copies the addon into the data folder and rewrites it only when it changed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hangar-proxy-addon-'));
    const source = join(dir, 'source.py');
    writeFileSync(source, 'addons = []\n');
    const target = installAddon(join(dir, 'data'), source);
    expect(target).toBe(join(dir, 'data', 'addon', 'hangar_proxy.py'));
    expect(readFileSync(target, 'utf8')).toBe('addons = []\n');
    const written = statSync(target).mtimeMs;
    utimesSync(target, 0, 0);
    installAddon(join(dir, 'data'), source);
    expect(statSync(target).mtimeMs).toBe(0);
    writeFileSync(source, 'addons = [1]\n');
    installAddon(join(dir, 'data'), source);
    expect(readFileSync(target, 'utf8')).toBe('addons = [1]\n');
    expect(written).toBeGreaterThan(0);
  });

  it('defaults to the addon of the bay', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hangar-proxy-addon-'));
    expect(readFileSync(installAddon(dir), 'utf8')).toContain('class HangarProxy');
  });
});

describe('flows (ADR 0049, step 4)', () => {
  const T0 = Date.parse('2026-12-01T10:00:00Z');
  const session = (sessionId: string, bayId = 'dev.hangar.agents'): CallInfo => ({
    caller: { kind: 'session', bayId, sessionId },
  });
  const fn = (ctx: ReturnType<typeof fakeContext>['ctx'], name: string) =>
    ctx.provide.mock.calls.find(([n]) => n === name)![1];
  const portOf = (env: ProxyEnv) => Number(env.env.HTTPS_PROXY!.split(':').at(-1));

  /** Two watched sessions of the agent bay and one of the local server, with a flow each. */
  async function watched(options: ProxyBayOptions = {}) {
    const s = setup({ now: () => T0, ...options });
    s.ctx.call.mockImplementation(async (target: string, args: unknown) => {
      if (target === 'dev.hangar.agents/project.list')
        return [
          { id: 'p2', name: 'blog', shared: false },
          { id: 'p1', name: 'shop', shared: false },
        ];
      const { sessionId } = args as { sessionId: string };
      return {
        projectId: sessionId === 's2' ? 'p2' : 'p1',
        project: sessionId === 's2' ? 'blog' : 'shop',
        name: `Session ${sessionId}`,
        color: null,
        status: 'idle',
        agent: 'claude',
        watchActive: true,
      };
    });
    await s.bay.activate(s.ctx);
    const emit = s.engine.onEvent.mock.calls[0]![0] as (e: AddonEvent) => void;
    const ports = {
      s1: portOf(await proxyEnv(s.ctx, { sessionId: 's1' })),
      s2: portOf(await proxyEnv(s.ctx, { sessionId: 's2' })),
      local: portOf(await proxyEnv(s.ctx, { sessionId: 's1' }, localServer)),
    };
    const request = (id: string, port: number, url = `https://example.com/${id}`) =>
      emit({
        type: 'flow.request',
        id,
        port,
        time: T0 / 1000,
        method: 'POST',
        url,
        headers: [
          ['authorization', '•••• (20 chars)'],
          ['accept', '*/*'],
        ],
        body: Buffer.from('{"q":1}').toString('base64'),
        truncated: false,
        encoding: null,
      });
    request('a1', ports.s1);
    request('b1', ports.s2);
    request('l1', ports.local);
    const list = async (args: unknown, as: CallInfo) => fn(s.ctx, 'flow.list')(args, as);
    const get = async (args: unknown, as: CallInfo) => fn(s.ctx, 'flow.get')(args, as);
    return { ...s, emit, ports, request, list, get };
  }

  it('offers flow.list and flow.get to agents of their own session only, keyed by origin', async () => {
    const { list, get } = await watched();
    const s1 = session('s1');
    expect(await list({}, s1)).toEqual({
      flows: [
        {
          id: 'a1',
          time: '2026-12-01T10:00:00.000Z',
          method: 'POST',
          url: 'https://example.com/a1',
          status: null,
          class: 'other',
          bytesUp: 7,
          bytesDown: 0,
          durationMs: null,
          state: 'open',
          error: null,
        },
      ],
      more: false,
    });
    expect(await list({}, session('s2'))).toMatchObject({ flows: [{ id: 'b1' }] });
    // The same session id from the local server is another key.
    const fromServer: CallInfo = {
      caller: { kind: 'local-server', bayId: 'dev.hangar.agents', sessionId: 's1' },
    };
    expect(await list({}, fromServer)).toMatchObject({ flows: [{ id: 'l1' }] });
    await expect(get({ id: 'b1' }, s1)).rejects.toThrow('Unknown flow');
    await expect(get({ id: 'nope' }, s1)).rejects.toThrow('Unknown flow');
    expect(await get({ id: 'a1' }, s1)).toMatchObject({
      id: 'a1',
      requestBody: { data: '{"q":1}' },
    });
    // Another bay's session with the same id, a bay, the local server without a session.
    for (const as of [session('s1', 'dev.hangar.other'), agents, localServer]) {
      await expect(list({}, as)).rejects.toThrow('No session');
      await expect(get({ id: 'a1' }, as)).rejects.toThrow('No session');
    }
  });

  it('pages with since (exclusive) and limit 1–200, default 50', async () => {
    const { list, emit, ports } = await watched();
    const s1 = session('s1');
    for (let i = 0; i < 60; i++)
      emit({
        type: 'flow.request',
        id: `n${i}`,
        port: ports.s1,
        time: T0 / 1000 + i + 1,
        method: 'GET',
        url: `https://registry.npmjs.org/p${i}`,
        headers: [],
        body: null,
        truncated: false,
        encoding: null,
      });
    const all = (await list({}, s1)) as { flows: { id: string }[]; more: boolean };
    expect(all.flows).toHaveLength(50);
    expect(all.flows[0]!.id).toBe('n59');
    expect(all.more).toBe(true);
    const since = (await list({ since: new Date(T0 + 59_000).toISOString() }, s1)) as typeof all;
    expect(since).toEqual({ flows: [expect.objectContaining({ id: 'n59' })], more: false });
    expect(await list({ classes: ['other'], limit: 1 }, s1)).toMatchObject({
      flows: [{ id: 'a1' }],
      more: false,
    });
    expect(await list({ text: 'P5', limit: 200 }, s1)).toMatchObject({ more: false });
    for (const bad of [
      { limit: 0 },
      { limit: 201 },
      { limit: 1.5 },
      { since: 'gestern' },
      { classes: 'other' },
      { text: 3 },
    ])
      await expect(list(bad, s1)).rejects.toThrow('Invalid arguments');
    await expect(list(null, s1)).resolves.toMatchObject({ more: true });
  });

  it('shows agents the same redacted detail as the UI', async () => {
    const { get, invoke } = await watched();
    const agent = await get({ id: 'a1' }, session('s1'));
    expect(agent).toMatchObject({
      requestHeaders: [
        ['authorization', '•••• (20 chars)'],
        ['accept', '*/*'],
      ],
    });
    expect(await invoke('flow.get', 'a1')).toEqual(agent);
    await expect(invoke('flow.get', 'nope')).rejects.toThrow('Unknown flow');
  });

  it('a release for one session does not reach a second session (bus)', async () => {
    const { ctx, bay, engine } = setup({ now: () => T0 });
    const answers: Decision[] = ['session', 'deny'];
    const prompter = { ask: vi.fn(async () => answers.shift() ?? 'deny') };
    const bus = new Bus({ prompter });
    const manifest = JSON.parse(
      readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'),
    ) as { functions: { name: string; sensitive: boolean }[] };
    ctx.provide.mockImplementation((name, handler, inputSchema) => {
      const spec = manifest.functions.find((f) => f.name === name)!;
      bus.register(ctx.bayId, { ...spec, inputSchema }, handler);
    });
    await bay.activate(ctx);
    expect(manifest.functions.filter((f) => f.name.startsWith('flow.'))).toEqual([
      expect.objectContaining({ name: 'flow.list', sensitive: true }),
      expect.objectContaining({ name: 'flow.get', sensitive: true }),
    ]);
    const s1 = { kind: 'session', bayId: 'dev.hangar.agents', sessionId: 's1' } as const;
    const s2 = { ...s1, sessionId: 's2' };
    expect(await bus.call(s1, 'dev.hangar.proxy/flow.list', {})).toEqual({
      flows: [],
      more: false,
    });
    expect(await bus.call(s1, 'dev.hangar.proxy/flow.list', {})).toEqual({
      flows: [],
      more: false,
    });
    await expect(bus.call(s2, 'dev.hangar.proxy/flow.list', {})).rejects.toThrow('Access denied');
    expect(prompter.ask).toHaveBeenCalledTimes(2);
    expect(engine.listen).not.toHaveBeenCalled();
  });

  it('gives the UI its state: engine, projects in the agent bay order with sessions and counters', async () => {
    const { invoke, ctx } = await watched();
    const state = (await invoke('state')) as {
      engine: EngineStatus;
      paused: boolean;
      settingErrors: string[];
      projects: {
        id: string;
        name: string;
        counters: Counters;
        sessions: { key: string; name: string; counters: Counters }[];
      }[];
    };
    expect(state.engine.state).toBe('running');
    expect(state.paused).toBe(false);
    expect(state.settingErrors).toEqual([]);
    // Step 5: the install hint and the UI's row limit.
    expect(state).toMatchObject({ missing: null, maxFlows: 5000 });
    expect(state.projects.map((p) => [p.name, p.sessions.map((s) => s.key)])).toEqual([
      ['blog', ['dev.hangar.agents/s2']],
      ['shop', ['dev.hangar.agents/s1', 'local-server:dev.hangar.agents/s1']],
    ]);
    expect(state.projects[1]!.counters).toEqual({
      requests: 2,
      bytesUp: 0,
      bytesDown: 0,
      errors: 0,
      classes: { other: 2 },
    });
    expect(state.projects[1]!.sessions[0]).toMatchObject({
      sessionId: 's1',
      name: 'Session s1',
      agent: 'claude',
      ended: false,
      counters: { requests: 1 },
    });
    expect(ctx.call).toHaveBeenCalledWith('dev.hangar.agents/project.list', {});
    // Without an answer from the agent bay the last values hold.
    const fresh = await watched();
    fresh.ctx.call.mockRejectedValue(new Error('No bay'));
    const bare = (await fresh.invoke('state')) as typeof state;
    expect(bare.projects).toHaveLength(2);
  });

  it('lists, filters and clears flows for the UI; pause stops capture and adds the marker', async () => {
    const { invoke, engine, request, ports } = await watched();
    expect(await invoke('flows', { project: 'p1', limit: 10 })).toMatchObject({
      flows: [
        { id: 'l1', session: 'local-server:dev.hangar.agents/s1' },
        { id: 'a1', session: 'dev.hangar.agents/s1' },
      ],
      more: false,
    });
    expect(await invoke('flows', { session: 'dev.hangar.agents/s2', limit: 10 })).toMatchObject({
      flows: [{ id: 'b1' }],
    });
    expect(
      await invoke('flows', { text: 'nothing', errorsOnly: true, classes: ['mcp'], limit: 10 }),
    ).toEqual({
      flows: [],
      more: false,
    });

    await invoke('pause', true);
    expect(engine.setCapture).toHaveBeenLastCalledWith(false);
    request('during', ports.s1);
    await invoke('pause', false);
    expect(engine.setCapture).toHaveBeenLastCalledWith(true);
    const rows = (await invoke('flows', { session: 'dev.hangar.agents/s1', limit: 10 })) as {
      flows: { id: string; state: string }[];
    };
    expect(rows.flows.map((f) => f.id)).toEqual(['pause-1', 'a1']);
    expect(rows.flows[0]!.state).toBe('paused');

    await invoke('clear', { project: 'p1' });
    expect(await invoke('flows', { limit: 10 })).toMatchObject({
      flows: [{ id: 'pause-1' }, { id: 'b1' }],
    });
    await invoke('clear', { session: 'dev.hangar.agents/s2' });
    expect(await invoke('flows', { limit: 10 })).toMatchObject({ flows: [{ id: 'pause-1' }] });
    await invoke('clear', {});
    expect(await invoke('flows', { limit: 10 })).toEqual({ flows: [], more: false });
  });

  it('sends new and changed flows and the state to the UI, batched', async () => {
    const { ctx } = await watched();
    await vi.waitFor(() =>
      expect(ctx.ui.send).toHaveBeenCalledWith('flow', [
        expect.objectContaining({ id: 'a1', session: 'dev.hangar.agents/s1' }),
        expect.objectContaining({ id: 'b1' }),
        expect.objectContaining({ id: 'l1' }),
      ]),
    );
    expect(ctx.ui.send).toHaveBeenCalledWith('state', expect.objectContaining({ paused: false }));
  });

  it('applies the limits and rules of the settings; names invalid ones', async () => {
    const values: Record<string, string> = {
      maxFlows: '2',
      maxMegabytes: 'viel',
      rules: 'eigene example.com/a3\nkaputt',
    };
    const s = setup({ now: () => T0 });
    s.ctx.settings.get.mockImplementation((key: string) => values[key]);
    s.ctx.call.mockRejectedValue(new Error('No bay'));
    await s.bay.activate(s.ctx);
    const emit = s.engine.onEvent.mock.calls[0]![0] as (e: AddonEvent) => void;
    const port = portOf(await proxyEnv(s.ctx, { sessionId: 's1' }));
    const req = (id: string) =>
      emit({
        type: 'flow.request',
        id,
        port,
        time: T0 / 1000,
        method: 'GET',
        url: `https://example.com/${id}`,
        headers: [],
        body: null,
        truncated: false,
        encoding: null,
      });
    for (const id of ['a1', 'a2', 'a3']) req(id);
    const flows = (await s.invoke('flows', { limit: 10 })) as {
      flows: { id: string; class: string }[];
    };
    // maxFlows 2 holds; the invalid rule is skipped, the valid one applies.
    expect(flows.flows.map((f) => [f.id, f.class])).toEqual([
      ['a3', 'eigene'],
      ['a2', 'other'],
    ]);
    expect(((await s.invoke('state')) as { settingErrors: string[] }).settingErrors).toEqual([
      'maxMegabytes: viel is not a positive whole number, 200 applies',
      'rules: Rule 2: kaputt',
    ]);
    values.rules = 'eigene example.com/a4';
    values.maxFlows = '';
    const changed = s.settingsChanged();
    changed({ key: 'rules', value: values.rules });
    req('a4');
    const after = (await s.invoke('flows', { limit: 1 })) as typeof flows;
    expect(after.flows[0]).toMatchObject({ id: 'a4', class: 'eigene' });
    expect(s.ctx.ui.send).toHaveBeenCalledWith(
      'state',
      expect.objectContaining({
        settingErrors: ['maxMegabytes: viel is not a positive whole number, 200 applies'],
      }),
    );
    expect(s.engine.restart).not.toHaveBeenCalled();
  });

  it('drops flows of a port after its session ended and was unbound', async () => {
    const { ctx, request, ports, engine, list } = await watched();
    ended(ctx)({ bayId: 'dev.hangar.agents', sessionId: 's1' });
    await vi.waitFor(() => expect(engine.unlisten).toHaveBeenCalledWith(ports.s1));
    request('late', ports.s1);
    // Its earlier flows stay with the session.
    expect(await list({}, session('s1'))).toMatchObject({ flows: [{ id: 'a1' }] });
  });

  it('exports the given or all stored flows as HAR 1.2, redacted as stored, with the bodies warning', async () => {
    const { invoke, emit, ports } = await watched();
    emit({
      type: 'flow.response',
      id: 'a1',
      status: 201,
      headers: [
        ['content-type', 'application/json'],
        ['set-cookie', '•••• (12 chars)'],
      ],
      body: Buffer.from('{"ok":true}').toString('base64'),
      truncated: false,
      encoding: null,
    });
    emit({ type: 'flow.done', id: 'a1', bytesUp: 7, bytesDown: 11 });
    emit({
      type: 'flow.request',
      id: 'ws',
      port: ports.s1,
      time: T0 / 1000 + 1,
      method: 'GET',
      url: 'https://example.com/socket?api_key=••••%20(8%20chars)&x=1',
      headers: [],
      body: null,
      truncated: false,
      encoding: null,
    });
    emit({
      type: 'ws.message',
      id: 'ws',
      direction: 'up',
      kind: 'text',
      data: Buffer.from('hi').toString('base64'),
      truncated: false,
    });
    emit({
      type: 'ws.message',
      id: 'ws',
      direction: 'down',
      kind: 'binary',
      data: Buffer.from([0xff, 0]).toString('base64'),
      truncated: false,
    });
    emit({
      type: 'tls.failed',
      port: ports.s1,
      host: 'pinned.invalid',
      hostPort: 8443,
      error: 'certificate unknown',
    });

    type Har = {
      log: {
        version: string;
        creator: { name: string; version: string };
        comment: string;
        entries: Record<string, unknown>[];
      };
    };
    const all = (await invoke('export', {})) as Har;
    expect(all.log).toMatchObject({
      version: '1.2',
      creator: { name: 'Hangar', version: '0.1.0' },
    });
    expect(all.log.comment).toMatch(/Bodies are not redacted and may contain secrets/);
    expect(all.log.entries).toHaveLength(5); // a1, b1, l1, ws, the failed CONNECT
    const one = (await invoke('export', { ids: ['a1', 'nope', 'pause-1'] })) as Har;
    expect(one.log.entries).toEqual([
      {
        startedDateTime: '2026-12-01T10:00:00.000Z',
        time: 0,
        request: {
          method: 'POST',
          url: 'https://example.com/a1',
          httpVersion: '',
          cookies: [],
          headers: [
            { name: 'authorization', value: '•••• (20 chars)' },
            { name: 'accept', value: '*/*' },
          ],
          queryString: [],
          postData: { mimeType: '', text: '{"q":1}' },
          headersSize: -1,
          bodySize: 7,
        },
        response: {
          status: 201,
          statusText: '',
          httpVersion: '',
          cookies: [],
          headers: [
            { name: 'content-type', value: 'application/json' },
            { name: 'set-cookie', value: '•••• (12 chars)' },
          ],
          content: { size: 11, mimeType: 'application/json', text: '{"ok":true}' },
          redirectURL: '',
          headersSize: -1,
          bodySize: 11,
        },
        cache: {},
        timings: { send: 0, wait: 0, receive: 0 },
        _hangar: {
          session: 'dev.hangar.agents/s1',
          class: 'other',
          state: 'done',
          error: null,
          truncated: { up: false, down: false },
        },
      },
    ]);
    const [ws] = ((await invoke('export', { ids: ['ws'] })) as Har).log.entries as {
      request: { queryString: unknown };
      response: { status: number };
      _webSocketMessages: unknown;
    }[];
    // The query string as stored: the token stays redacted.
    expect(ws!.request.queryString).toEqual([
      { name: 'api_key', value: '•••• (8 chars)' },
      { name: 'x', value: '1' },
    ]);
    expect(ws!.response.status).toBe(0);
    expect(ws!._webSocketMessages).toEqual([
      { type: 'send', time: T0 / 1000, opcode: 1, data: 'hi' },
      { type: 'receive', time: T0 / 1000, opcode: 2, data: '/wA=' },
    ]);
    const tls = all.log.entries.find(
      (e) => (e.request as { method: string }).method === 'CONNECT',
    ) as { request: { url: string }; _hangar: { state: string; error: string } };
    expect(tls.request.url).toBe('https://pinned.invalid:8443');
    // IPv6 in brackets, so the URL parses (review 2026-12-03).
    emit({ type: 'tls.failed', port: ports.s1, host: '2001:db8::1', hostPort: 8443, error: null });
    const urls = ((await invoke('export', {})) as Har).log.entries.map(
      (e) => (e.request as { url: string }).url,
    );
    expect(urls).toContain('https://[2001:db8::1]:8443');
    expect(tls._hangar).toMatchObject({ state: 'failed', error: 'certificate unknown' });
    // Binary bodies as base64; SSE events as the response text.
    emit({
      type: 'flow.request',
      id: 'bin',
      port: ports.s1,
      time: T0 / 1000 + 2,
      method: 'POST',
      url: 'https://example.com/sse',
      headers: [],
      body: Buffer.from([0xff]).toString('base64'),
      truncated: true,
      encoding: null,
    });
    emit({
      type: 'flow.response',
      id: 'bin',
      status: 200,
      headers: [['content-type', 'text/event-stream']],
      body: null,
      truncated: false,
      encoding: null,
    });
    emit({
      type: 'stream.chunk',
      id: 'bin',
      direction: 'down',
      data: Buffer.from('data: a\n\ndata: b\n\n').toString('base64'),
    });
    const [bin] = ((await invoke('export', { ids: ['bin'] })) as Har).log.entries as {
      request: { postData: unknown };
      response: { content: unknown };
      _hangar: { truncated: unknown };
    }[];
    expect(bin!.request.postData).toEqual({ mimeType: '', text: '/w==', comment: 'base64' });
    expect(bin!.response.content).toEqual({
      size: 18,
      mimeType: 'text/event-stream',
      text: 'data: a\n\ndata: b\n\n',
    });
    expect(bin!._hangar.truncated).toEqual({ up: true, down: false });
    // A redirect names its target in `redirectURL` (review 2026-12-06).
    emit({
      type: 'flow.request',
      id: 'moved',
      port: ports.s1,
      time: T0 / 1000 + 3,
      method: 'GET',
      url: 'https://example.com/old',
      headers: [],
      body: null,
      truncated: false,
      encoding: null,
    });
    emit({
      type: 'flow.response',
      id: 'moved',
      status: 302,
      headers: [['Location', 'https://example.com/new']],
      body: null,
      truncated: false,
      encoding: null,
    });
    const [moved] = ((await invoke('export', { ids: ['moved'] })) as Har).log.entries as {
      response: { redirectURL: string };
    }[];
    expect(moved!.response.redirectURL).toBe('https://example.com/new');
    // Only the UI exports: agents have no such function.
    expect(invoke).toBeDefined();
  });

  it('passes a host through from the next connection: escaped, anchored, kept in a list', async () => {
    const { invoke, engine, ctx, bay, dataDir } = await watched();
    await invoke('passThrough', { host: 'pinned.invalid', port: 8443 });
    const pattern = '^pinned\\.invalid:8443$';
    expect(engine.ignore).toHaveBeenLastCalledWith([pattern]);
    const re = new RegExp(pattern, 'i');
    expect(re.test('pinned.invalid:8443')).toBe(true);
    expect(re.test('PINNED.invalid:8443')).toBe(true);
    expect(re.test('xpinned.invalid:8443')).toBe(false);
    expect(re.test('pinned.invalid:443')).toBe(false);
    expect(re.test('pinnedxinvalid:8443')).toBe(false);
    expect(re.test('pinned.invalid:84430')).toBe(false);
    // Once only; the list is in the state and survives a restart of the bay.
    await invoke('passThrough', { host: 'pinned.invalid', port: 8443 });
    await invoke('passThrough', { host: '::1', port: 9 });
    expect(engine.ignore).toHaveBeenLastCalledWith([pattern, '^::1:9$']);
    expect(await invoke('state')).toMatchObject({ passThrough: ['pinned.invalid:8443', '::1:9'] });
    expect(ctx.ui.send).toHaveBeenCalledWith(
      'state',
      expect.objectContaining({ passThrough: ['pinned.invalid:8443', '::1:9'] }),
    );
    await bay.deactivate?.();
    const again = setup();
    const fresh = fakeContext(dataDir);
    await again.bay.activate(fresh.ctx);
    expect(again.engine.ignore).toHaveBeenCalledWith([pattern, '^::1:9$']);
    // Removed again.
    await fresh.invoke('passThrough', { host: '::1', port: 9, remove: true });
    expect(again.engine.ignore).toHaveBeenLastCalledWith([pattern]);
    // Host and port come from traffic: anything else than a host name or address is refused.
    for (const bad of [
      { host: 'a b', port: 1 },
      { host: '', port: 1 },
      { host: 'x.y', port: 0 },
      { host: 'x.y', port: 65_536 },
      { host: 'x.y', port: 1.5 },
      { host: '.*', port: 1 },
      { host: 1, port: 1 },
    ])
      await expect(fresh.invoke('passThrough', bad)).rejects.toThrow('Invalid host or port');
  });

  it('matches pass-through patterns as mitmproxy does (Python re.search, IGNORECASE)', () => {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const script =
      'import re,sys,json; p=sys.argv[1]; print(json.dumps([bool(re.search(p,h,re.IGNORECASE)) for h in sys.argv[2:]]))';
    const hosts = [
      'pinned.invalid:8443',
      'Pinned.Invalid:8443',
      'xpinned.invalid:8443',
      'pinned.invalid:443',
      'pinnedxinvalid:8443',
      'pinned.invalid:84430',
    ];
    const out = execFileSync(
      python,
      ['-c', script, ignorePattern('pinned.invalid:8443'), ...hosts],
      {
        encoding: 'utf8',
      },
    );
    expect(JSON.parse(out)).toEqual([true, true, false, false, false, false]);
    const v6 = execFileSync(python, ['-c', script, ignorePattern('[::1]:9'), '[::1]:9', '::1:9'], {
      encoding: 'utf8',
    });
    expect(JSON.parse(v6)).toEqual([true, false]);
  });

  it('renews the CA in the order of ADR 0049 and names running sessions that must restart', async () => {
    const s = await watched();
    const { invoke, engine, ctx } = s;
    const before = await proxyEnv(ctx, { sessionId: 's1' });
    const oldBundle = readFileSync(before.bundle);
    expect(before.bundle).toMatch(/[/\\]bundles[/\\]1[/\\]/);
    const confdir = join(s.dataDir, 'ca');
    // The restart is held: mitmdump writes the new CA when it starts.
    let release!: () => void;
    engine.restart.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            writeFileSync(join(confdir, 'mitmproxy-ca-cert.pem'), CA.replace('HANGAR', 'NEW'));
            resolve();
          };
        }),
    );
    const renewal = invoke('renewCa');
    await vi.waitFor(() => expect(engine.restart).toHaveBeenCalled());
    // During the swap proxy.env answers nothing.
    let answered = false;
    const during = proxyEnv(ctx, { sessionId: 's2' }).then((a) => ((answered = true), a));
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toBe(false);
    release();
    await renewal;
    const after = await during;
    expect(after.bundle).toMatch(/[/\\]bundles[/\\]2[/\\]/);
    expect(readFileSync(after.bundle, 'utf8')).toContain('NEW');
    expect(after.caFile).toMatch(/[/\\]bundles[/\\]2[/\\]/);
    // The old bundle file is unchanged.
    expect(readFileSync(before.bundle).equals(oldBundle)).toBe(true);
    // Sessions whose running shell has the old generation are named; s2 asked again.
    type St = { projects: { sessions: { key: string; staleCa: boolean }[] }[] };
    const stale = async () =>
      Object.fromEntries(
        ((await invoke('state')) as St).projects
          .flatMap((p) => p.sessions)
          .map((x) => [x.key, x.staleCa]),
      );
    expect(await stale()).toEqual({
      'dev.hangar.agents/s1': true,
      'dev.hangar.agents/s2': false,
      'local-server:dev.hangar.agents/s1': true,
    });
    // A restarted shell asks again and trusts the new CA.
    const restarted = await proxyEnv(ctx, { sessionId: 's1' });
    expect(restarted.env.HTTPS_PROXY).toBe(before.env.HTTPS_PROXY);
    expect(restarted.bundle).toMatch(/[/\\]bundles[/\\]2[/\\]/);
    expect((await stale())['dev.hangar.agents/s1']).toBe(false);
  });

  it('does not bind again for a session that ended while its answer waited for a renewal (review 2026-12-03)', async () => {
    const s = await watched();
    const { invoke, engine, ctx } = s;
    const confdir = join(s.dataDir, 'ca');
    // A rebind of s1 is held, so its proxy.env is past the gate when the renewal starts.
    let rebound!: () => void;
    engine.listen.mockImplementationOnce(() => new Promise<void>((r) => (rebound = r)));
    const answer = proxyEnv(ctx, { sessionId: 's1' });
    await vi.waitFor(() => expect(rebound).toBeDefined());
    engine.restart.mockImplementationOnce(async () => {
      writeFileSync(join(confdir, 'mitmproxy-ca-cert.pem'), CA);
    });
    const renewal = invoke('renewCa');
    ended(ctx)({ bayId: 'dev.hangar.agents', sessionId: 's1' });
    rebound();
    await renewal;
    await expect(answer).rejects.toThrow('Session ended');
    await vi.waitFor(() => expect(engine.unlisten).toHaveBeenCalledWith(s.ports.s1));
    // No new port for the ended session.
    expect(new Set(engine.listen.mock.calls.map(([p]) => p))).toEqual(
      new Set([s.ports.s1, s.ports.s2, s.ports.local]),
    );
  });

  it('does not bind for a session that ended while its call waited for a renewal (second pass)', async () => {
    const s = await watched();
    const { invoke, engine, ctx } = s;
    let release!: () => void;
    engine.restart.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            writeFileSync(join(s.dataDir, 'ca', 'mitmproxy-ca-cert.pem'), CA);
            resolve();
          };
        }),
    );
    const renewal = invoke('renewCa');
    await vi.waitFor(() => expect(release).toBeDefined());
    const answer = proxyEnv(ctx, { sessionId: 's1' });
    ended(ctx)({ bayId: 'dev.hangar.agents', sessionId: 's1' });
    release();
    await renewal;
    await expect(answer).rejects.toThrow('Session ended');
    await vi.waitFor(() => expect(engine.unlisten).toHaveBeenCalledWith(s.ports.s1));
    expect(new Set(engine.listen.mock.calls.map(([p]) => p))).toEqual(
      new Set([s.ports.s1, s.ports.s2, s.ports.local]),
    );
  });

  it('renews a CA of a stopped engine without starting it, and once at a time', async () => {
    const { bay, ctx, engine, invoke, dataDir } = setup();
    await bay.activate(ctx);
    await Promise.all([invoke('renewCa'), invoke('renewCa')]);
    expect(engine.restart).not.toHaveBeenCalled();
    expect(new Ca(dataDir).generation).toBe(2);
    // No CA folder yet (never started): nothing to remove.
    const fresh = setup({ ca: (dir) => new Ca(dir, () => ROOTS) });
    await fresh.bay.activate(fresh.ctx);
    await fresh.invoke('renewCa');
    expect(new Ca(fresh.dataDir).generation).toBe(2);
  });

  it('stops the engine only after a renewal running at deactivate, and a waiting cached proxy.env does not bind (finding 13)', async () => {
    const s = await watched();
    const { invoke, engine, ctx, bay } = s;
    const order: string[] = [];
    let release!: () => void;
    engine.restart.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            writeFileSync(join(s.dataDir, 'ca', 'mitmproxy-ca-cert.pem'), CA);
            order.push('restarted');
            resolve();
          };
        }),
    );
    engine.stop.mockImplementation(async () => void order.push('stop'));
    const renewal = invoke('renewCa');
    await vi.waitFor(() => expect(release).toBeDefined());
    // A shell restart of s1 (cached port) waits for the renewal.
    const answer = proxyEnv(ctx, { sessionId: 's1' });
    await new Promise((r) => setTimeout(r, 10));
    const listens = engine.listen.mock.calls.length;
    const stopped = bay.deactivate?.();
    // Without the fix deactivate stops at once, before the restart ends.
    await new Promise((r) => setTimeout(r, 10));
    release();
    await renewal;
    await stopped;
    await expect(answer).rejects.toThrow('Proxy bay stopped');
    // The restarted engine is stopped last; nothing listens on it again.
    expect(order).toEqual(['restarted', 'stop']);
    expect(engine.listen).toHaveBeenCalledTimes(listens);
  });

  it('does not restart the engine for a renewal asked after deactivate (finding 13)', async () => {
    const s = await watched();
    await s.bay.deactivate?.();
    await s.invoke('renewCa');
    expect(s.engine.restart).not.toHaveBeenCalled();
  });
});
