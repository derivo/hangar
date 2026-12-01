import type { Engine, EngineStatus } from './engine';
import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallInfo } from '@hangar/sdk';
import { Ca } from './ca';
import {
  createProxyBay,
  freePort,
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

  it('stops the engine on deactivate', async () => {
    const { bay, ctx, engine } = setup();
    await bay.deactivate?.();
    await bay.activate(ctx);
    await bay.deactivate?.();
    expect(engine.stop).toHaveBeenCalledTimes(1);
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
    const { bay, ctx, call, setState } = setup({
      find: () => {
        throw new Error('mitmdump not found: install mitmproxy (uv tool install mitmproxy)');
      },
    });
    await bay.activate(ctx);
    expect(await call('proxy.status')).toEqual({
      engine: 'missing',
      reason: 'mitmdump not found: install mitmproxy (uv tool install mitmproxy)',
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
