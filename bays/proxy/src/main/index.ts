import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BayContext, BayMain, CallInfo } from '@hangar/sdk';
import { Ca, CERT_VARS } from './ca';
import { findMitmdump, MitmEngine, type Engine } from './engine';
import { Sessions } from './sessions';

/**
 * Copies the addon next to the built main part into the data folder: in the app it lies in
 * `app.asar`, which Electron reads but mitmdump's Python cannot. Rewritten only when it changed.
 */
export function installAddon(
  dataDir: string,
  source = fileURLToPath(new URL('../addon/hangar_proxy.py', import.meta.url)),
): string {
  const target = join(dataDir, 'addon', 'hangar_proxy.py');
  const content = readFileSync(source);
  if (!existsSync(target) || !readFileSync(target).equals(content)) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return target;
}

/** Settings that change how mitmdump starts. */
const ENGINE_SETTINGS = ['mitmdumpPath', 'upstreamCaFile'];

/** What `proxy.env` answers the agent bay (ADR 0049, "Environment"). */
export interface ProxyEnv {
  /** Applied last, over process and session values. */
  env: Record<string, string>;
  /** The session's bundle: system roots, inherited certificates and the CA. */
  bundle: string;
  /** The CA alone (`curl.exe --cacert <file> --ssl-no-revoke`). */
  caFile: string;
  /** Windows: Git entries the agent bay appends after inherited `GIT_CONFIG_*` ones. */
  gitConfig?: [string, string][];
}

/** What `proxy.status` answers other bays. */
export interface ProxyStatus {
  engine: 'running' | 'missing' | 'failed';
  version?: string;
  reason?: string;
}

export interface ProxyBayOptions {
  ca?: (dataDir: string) => Ca;
  find?: (setting: string) => string;
  /** A free loopback port; the engine's `listen` confirms it. */
  pickPort?: () => Promise<number>;
  now?: () => number;
  platform?: NodeJS.Platform;
}

/** Only the agent bay may ask; its origin is part of every session key (ADR 0049). */
const AGENTS = 'dev.hangar.agents';
/** A freed port is not handed out again for this long. */
const REUSE_MS = 60_000;
const NO_PROXY = 'localhost,127.0.0.1,::1';

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

function originOf({ caller }: CallInfo): string {
  if (caller.bayId === AGENTS && caller.kind === 'bay') return AGENTS;
  if (caller.bayId === AGENTS && caller.kind === 'local-server' && !caller.sessionId)
    return `local-server:${AGENTS}`;
  throw new Error('proxy.env is only for the agent bay');
}

function parseArgs(args: unknown): { sessionId: string; inherited: Record<string, string> } {
  const { sessionId, inherited = {} } = (args ?? {}) as Record<string, unknown>;
  const valid =
    typeof sessionId === 'string' &&
    sessionId !== '' &&
    typeof inherited === 'object' &&
    inherited !== null &&
    Object.values(inherited).every((v) => typeof v === 'string');
  if (!valid) throw new Error('Invalid arguments: sessionId, inherited');
  return { sessionId, inherited: inherited as Record<string, string> };
}

export function createProxyBay(
  makeEngine = (ctx: BayContext, ca: Ca): Engine =>
    new MitmEngine({
      ca,
      addonPath: installAddon(ctx.dataDir),
      mitmdumpPath: () => String(ctx.settings.get('mitmdumpPath')),
      upstreamCaFile: () => String(ctx.settings.get('upstreamCaFile')),
      log: (message) => console.warn(`[proxy] ${message}`),
    }),
  options: ProxyBayOptions = {},
): BayMain {
  const {
    find = findMitmdump,
    pickPort = freePort,
    now = Date.now,
    platform = process.platform,
  } = options;
  let engine: Engine | undefined;
  return {
    activate(ctx) {
      const ca = (options.ca ?? ((dir) => new Ca(dir)))(ctx.dataDir);
      // The engine starts with the first watched session, not with Hangar.
      const current = (engine = makeEngine(ctx, ca));
      const sessions = new Sessions((target, args) => ctx.call(target, args), now);
      /** Port and password per `<origin>/<session id>`, bound or binding. */
      const ports = new Map<string, Promise<{ port: number; password: string }>>();
      /** Binds of a cached port still running, per key: an end waits for them. */
      const rebinding = new Map<string, Promise<unknown>>();
      /** Ports bound, binding or unbinding: never handed out twice. */
      const taken = new Set<number>();
      /** Ports unbound recently, with the time the unbind ended. */
      const freed = new Map<number, number>();

      const bind = async (): Promise<{ port: number; password: string }> => {
        for (;;) {
          const port = await pickPort();
          const at = freed.get(port);
          if (taken.has(port) || (at !== undefined && now() - at < REUSE_MS)) continue;
          freed.delete(port);
          taken.add(port);
          const password = randomBytes(16).toString('hex');
          try {
            await current.listen(port, password);
          } catch (e) {
            taken.delete(port);
            throw e;
          }
          return { port, password };
        }
      };

      /**
       * For the agent bay (roadmap step 3): `running` also while stopped or starting, since the
       * engine starts with the first watched session; an outage (`restarting`) counts as
       * `failed`, its proxied requests fail meanwhile.
       */
      const status = (): ProxyStatus => {
        const s = current.status();
        const more = {
          ...(s.version && { version: s.version }),
          ...(s.reason && { reason: s.reason }),
        };
        if (s.state === 'failed' || s.state === 'restarting') return { engine: 'failed', ...more };
        if (s.state !== 'stopped') return { engine: 'running', ...more };
        try {
          find(String(ctx.settings.get('mitmdumpPath') ?? ''));
          return { engine: 'running', ...more };
        } catch (e) {
          return { engine: 'missing', reason: (e as Error).message };
        }
      };
      ctx.provide('proxy.status', status, { type: 'object', properties: {} });
      ctx.provide(
        'proxy.env',
        async (args, info): Promise<ProxyEnv> => {
          const origin = originOf(info);
          const { sessionId, inherited } = parseArgs(args);
          const key = `${origin}/${sessionId}`;
          let binding = ports.get(key);
          let ready: Promise<unknown> = binding ?? Promise.resolve();
          if (!binding) {
            binding = bind();
            ports.set(key, binding);
            // A failed bind is not kept: the next shell start tries again.
            binding.catch(() => ports.get(key) === binding && ports.delete(key));
          } else {
            // The engine may have lost it since (failed, or a restart could not bind it
            // again): bind it again, a no-op for a bound port, or fail with the reason.
            // Registered before any await, so an end waits for it before it unbinds.
            ready = binding.then(({ port, password }) => current.listen(port, password));
            rebinding.set(key, Promise.all([rebinding.get(key), ready.catch(() => {})]));
          }
          const { port, password } = await binding;
          await ready;
          void sessions.refresh(key, sessionId);
          const bundle = ca.bundle(sessionId, inherited);
          const url = `http://hangar:${password}@127.0.0.1:${port}`;
          const env: Record<string, string> = {};
          for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY']) {
            env[name] = url;
            env[name.toLowerCase()] = url;
          }
          env.NO_PROXY = env.no_proxy = NO_PROXY;
          for (const name of CERT_VARS) env[name] = bundle;
          env.GIT_HTTP_PROXY_AUTHMETHOD = 'basic';
          return {
            env,
            bundle,
            caFile: ca.caOnly(),
            // Git for Windows' schannel ignores GIT_SSL_CAINFO (ADR 0049, spike point 7).
            ...(platform === 'win32' && { gitConfig: [['http.sslBackend', 'openssl']] }),
          };
        },
        {
          type: 'object',
          properties: {
            sessionId: { type: 'string' },
            inherited: { type: 'object', additionalProperties: { type: 'string' } },
          },
          required: ['sessionId'],
        },
      );
      ctx.onAgentSessionEnded(({ bayId, sessionId }) => {
        const key = `${bayId}/${sessionId}`;
        const binding = ports.get(key);
        if (!binding) return;
        ports.delete(key);
        sessions.end(key);
        const after = Promise.all([binding, rebinding.get(key)]);
        rebinding.delete(key);
        void after.then(
          ([{ port }]) =>
            current
              .unlisten(port)
              .catch((e: Error) => console.warn(`[proxy] unlisten ${port}: ${e.message}`))
              .finally(() => {
                taken.delete(port);
                freed.set(port, now());
              }),
          () => {},
        );
      });
      // The UI shows the engine itself; the install hint comes with step 5.
      ctx.ui.handle('status', () => current.status());
      current.onStatus((s) => ctx.ui.send('status', s));
      ctx.settings.onChange(({ key }) => {
        if (!ENGINE_SETTINGS.includes(key) || current.status().state === 'stopped') return;
        current.restart().catch((e: Error) => console.warn(`[proxy] restart: ${e.message}`));
      });
    },
    async deactivate() {
      await engine?.stop();
    },
  };
}

export default createProxyBay();
