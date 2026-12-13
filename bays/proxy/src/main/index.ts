import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BayContext, BayMain, CallInfo } from '@hangar/sdk';
import { Ca, CERT_VARS } from './ca';
import { findMitmdump, MitmEngine, type Engine } from './engine';
import { har } from './har';
import { Sessions, type SessionEntry } from './sessions';
import {
  FlowStore,
  parseLimit,
  parseRules,
  type Counters,
  type FlowSummary,
  type StoredFlow,
} from './store';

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
/** Settings of the flow store. */
const STORE_SETTINGS = ['maxFlows', 'maxMegabytes', 'rules'];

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

/**
 * The `ignore_hosts` entry of a passed-through `host:port` (ADR 0049, "Pass-through hosts"):
 * mitmproxy runs `re.search` on `host:port`, so it is escaped and anchored at both ends.
 */
export const ignorePattern = (hostPort: string) => `^${hostPort.replace(/[^\w:]/g, '\\$&')}$`;

/** Host and port of a pass-through, checked: they come from traffic. */
function parseHostPort(args: unknown): { hostPort: string; remove: boolean } {
  const { host, port, remove } = (args ?? {}) as Record<string, unknown>;
  if (
    typeof host !== 'string' ||
    !/^[\w.:[\]-]+$/.test(host) ||
    !Number.isInteger(port) ||
    (port as number) < 1 ||
    (port as number) > 65_535
  )
    throw new Error('Invalid host or port');
  return { hostPort: `${host.toLowerCase()}:${port as number}`, remove: remove === true };
}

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

/**
 * The session key of an agent calling `flow.list`/`flow.get`: only sessions of the agent bay,
 * also through the local server, keyed like `proxy.env` (ADR 0049, "Own session only").
 */
function flowKey({ caller }: CallInfo): string {
  if (caller.bayId === AGENTS && caller.kind === 'session') return `${AGENTS}/${caller.sessionId}`;
  if (caller.bayId === AGENTS && caller.kind === 'local-server' && caller.sessionId)
    return `local-server:${AGENTS}/${caller.sessionId}`;
  throw new Error('No session');
}

/** Arguments of `flow.list`, checked: they come from an agent. */
function parseListArgs(args: unknown) {
  const { since, classes, text, limit = 50 } = (args ?? {}) as Record<string, unknown>;
  const valid =
    (since === undefined || (typeof since === 'string' && !Number.isNaN(Date.parse(since)))) &&
    (classes === undefined ||
      (Array.isArray(classes) && classes.every((c) => typeof c === 'string'))) &&
    (text === undefined || typeof text === 'string') &&
    Number.isInteger(limit) &&
    (limit as number) >= 1 &&
    (limit as number) <= 200;
  if (!valid) throw new Error('Invalid arguments: since, classes, text, limit (1–200)');
  return {
    since: since === undefined ? undefined : Date.parse(since as string),
    classes: classes as string[] | undefined,
    text: text as string | undefined,
    limit: limit as number,
  };
}

/** What the UI's `state` lists per session. */
export interface SessionState extends Partial<SessionEntry> {
  key: string;
  sessionId: string;
  counters: Counters;
  /** The running shell trusts an older CA: it must restart to trust the new one. */
  staleCa: boolean;
}

/** What the UI's `state` answers (roadmap step 4). */
export interface ProxyState {
  engine: ReturnType<Engine['status']>;
  paused: boolean;
  /** Invalid settings with the value that applies instead. */
  settingErrors: string[];
  /** Why `mitmdump` cannot be found, for the install hint; `null` when it can. */
  missing: string | null;
  /** The store's row limit: the UI keeps no more rows than that. */
  maxFlows: number;
  /** Passed-through `host:port` entries, intercepted no more from the next connection. */
  passThrough: string[];
  /** In the order of the agent bay; sessions without a known project come last (id `null`). */
  projects: {
    id: string | null;
    name: string | null;
    counters: Counters;
    sessions: SessionState[];
  }[];
}

const sum = (all: Counters[]): Counters => {
  const total: Counters = { requests: 0, bytesUp: 0, bytesDown: 0, errors: 0, classes: {} };
  for (const c of all) {
    total.requests += c.requests;
    total.bytesUp += c.bytesUp;
    total.bytesDown += c.bytesDown;
    total.errors += c.errors;
    for (const [k, n] of Object.entries(c.classes)) total.classes[k] = (total.classes[k] ?? 0) + n;
  }
  return total;
};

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

/** Diagnostics of answers and CA renewals, only with `HANGAR_DEBUG` set (the E2E tests set it). */
const debug = (message: string) => {
  if (process.env.HANGAR_DEBUG) console.warn(`[proxy] ${message}`);
};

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
  /** Counts activations and deactivations: a bind of an older one must not start the engine. */
  let generation = 0;
  /** Renewal, settings restart and cached rebinds of the active activation: `deactivate` waits for them. */
  let busy = (): Promise<unknown> => Promise.resolve();
  return {
    activate(ctx) {
      const active = ++generation;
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
      /** Session key of every bound port: flows are keyed by it. */
      const portKeys = new Map<number, string>();
      /** Session keys that called `proxy.env`. */
      const known = new Set<string>();
      /** CA generation of the last `proxy.env` answer per session key. */
      const generations = new Map<string, number>();
      /** Ends per session key: an answer retried after a renewal stops once its session ended. */
      const ends = new Map<string, number>();
      /** A renewal in progress: `proxy.env` answers only after it. */
      let renewing: Promise<void> | undefined;
      /** The last restart for changed engine settings. */
      let reconfiguring: Promise<void> | undefined;
      busy = () => Promise.all([renewing?.catch(() => {}), reconfiguring, ...rebinding.values()]);
      const passFile = join(ctx.dataDir, 'pass-through.json');
      let passThrough: string[] = [];
      try {
        passThrough = JSON.parse(readFileSync(passFile, 'utf8')) as string[];
      } catch {
        // None yet.
      }
      const applyPassThrough = async () => current.ignore(passThrough.map(ignorePattern));
      if (passThrough.length)
        void applyPassThrough().catch((e: Error) => console.warn(`[proxy] ignore: ${e.message}`));

      const setting = (key: string) => String(ctx.settings.get(key) ?? '');
      let settingErrors: string[] = [];
      let maxFlows = 5000;
      const limits = () => {
        const flows = parseLimit('maxFlows', setting('maxFlows'), 5000);
        const megabytes = parseLimit('maxMegabytes', setting('maxMegabytes'), 200);
        const rules = parseRules(setting('rules'));
        settingErrors = [
          ...[flows.error, megabytes.error].filter((e) => e !== undefined),
          ...rules.errors.map((e) => `rules: ${e}`),
        ];
        maxFlows = flows.value;
        return {
          maxFlows: flows.value,
          maxBytes: megabytes.value * 1024 * 1024,
          rules: rules.rules,
        };
      };
      /** Project order of the agent bay, from its last answer. */
      let order: { id: string; name: string }[] = [];
      const state = (): ProxyState => {
        const projects = new Map<string | null, ProxyState['projects'][number]>();
        for (const { id, name } of order)
          projects.set(id, { id, name, counters: sum([]), sessions: [] });
        for (const key of new Set([...known, ...store.keys()])) {
          const info = sessions.get(key);
          const projectId = info?.projectId ?? null;
          let project = projects.get(projectId);
          if (!project)
            projects.set(
              projectId,
              (project = {
                id: projectId,
                name: info?.project ?? null,
                counters: sum([]),
                sessions: [],
              }),
            );
          const generation = generations.get(key);
          project.sessions.push({
            ...info,
            key,
            sessionId: key.slice(key.indexOf('/') + 1),
            counters: store.counters(key),
            staleCa:
              generation !== undefined &&
              generation < ca.generation &&
              !info?.ended &&
              info?.watchActive !== false,
          });
        }
        const list = [...projects.values()].filter((p) => p.sessions.length);
        for (const p of list) p.counters = sum(p.sessions.map((s) => s.counters));
        // Without a known project last.
        list.sort((a, b) => Number(a.id === null) - Number(b.id === null));
        const s = status();
        return {
          engine: current.status(),
          paused: store.paused,
          settingErrors,
          missing: s.engine === 'missing' ? (s.reason ?? null) : null,
          maxFlows,
          passThrough,
          projects: list,
        };
      };
      const uiRow = (f: StoredFlow): FlowSummary & { session: string } => ({
        ...store.summary(f),
        session: f.key,
      });
      const store: FlowStore = new FlowStore({
        keyOf: (port) => portKeys.get(port),
        now,
        onBatch: (flows) => {
          ctx.ui.send('flow', flows.map(uiRow));
          ctx.ui.send('state', state());
        },
        ...limits(),
      });
      current.onEvent((e) => store.receive(e));

      const bind = async (key: string): Promise<{ port: number; password: string }> => {
        for (;;) {
          const port = await pickPort();
          if (active !== generation) throw new Error('Proxy bay stopped');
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
          portKeys.set(port, key);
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
          // Nothing is answered while the CA is renewed (ADR 0049, "Trust"); one that started
          // before the renewal is built again.
          const end = ends.get(key);
          debug(`proxy.env ${key}: asked${renewing ? ', waiting for the CA renewal' : ''}`);
          for (;;) {
            while (renewing) await renewing.catch(() => {});
            // Ended while it waited: binding now would leave a port that nobody unbinds.
            if (ends.get(key) !== end) throw new Error('Session ended');
            const generation = ca.generation;
            try {
              const answer = await answerEnv(key, sessionId, inherited);
              if (renewing || ca.generation !== generation) {
                debug(`proxy.env ${key}: CA renewed meanwhile, building again`);
                continue;
              }
              generations.set(key, generation);
              debug(`proxy.env ${key}: answered (CA generation ${generation})`);
              return answer;
            } catch (e) {
              if (renewing || ca.generation !== generation) continue;
              debug(`proxy.env ${key}: failed: ${(e as Error).message}`);
              throw e;
            }
          }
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
      async function answerEnv(
        key: string,
        sessionId: string,
        inherited: Record<string, string>,
      ): Promise<ProxyEnv> {
        let binding = ports.get(key);
        let ready: Promise<unknown> = binding ?? Promise.resolve();
        if (!binding) {
          binding = bind(key);
          ports.set(key, binding);
          // A failed bind is not kept: the next shell start tries again.
          binding.catch(() => ports.get(key) === binding && ports.delete(key));
        } else {
          // The engine may have lost it since (failed, or a restart could not bind it
          // again): bind it again, a no-op for a bound port, or fail with the reason.
          // Registered before any await, so an end waits for it before it unbinds.
          ready = binding.then(({ port, password }) => {
            // Checked in the tick of the listen: a deactivated bay never starts the engine.
            if (active !== generation) throw new Error('Proxy bay stopped');
            return current.listen(port, password);
          });
          rebinding.set(key, Promise.all([rebinding.get(key), ready.catch(() => {})]));
        }
        const { port, password } = await binding;
        await ready;
        known.add(key);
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
      }
      ctx.onAgentSessionEnded(({ bayId, sessionId }) => {
        const key = `${bayId}/${sessionId}`;
        ends.set(key, (ends.get(key) ?? 0) + 1);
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
                portKeys.delete(port);
                taken.delete(port);
                freed.set(port, now());
              }),
          () => {},
        );
      });
      const own = (args: unknown, info: CallInfo) => {
        const key = flowKey(info);
        const { id } = (args ?? {}) as { id?: unknown };
        const flow = typeof id === 'string' ? store.get(id) : undefined;
        if (!flow || flow.key !== key) throw new Error('Unknown flow');
        return store.detail(flow);
      };
      ctx.provide(
        'flow.list',
        (args, info) => {
          const key = flowKey(info);
          const q = parseListArgs(args);
          const { flows, more } = store.query({ ...q, match: (k) => k === key });
          return { flows: (flows as StoredFlow[]).map((f) => store.summary(f)), more };
        },
        {
          type: 'object',
          properties: {
            since: { type: 'string', description: 'ISO 8601; only flows started after it' },
            classes: { type: 'array', items: { type: 'string' } },
            text: { type: 'string', description: 'Part of method or URL' },
            limit: { type: 'integer', minimum: 1, maximum: 200 },
          },
        },
      );
      ctx.provide('flow.get', own, {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      });

      ctx.ui.handle('status', () => current.status());
      current.onStatus((s) => ctx.ui.send('status', s));
      ctx.ui.handle('state', async () => {
        const keys = [...new Set([...known, ...store.keys()])];
        await Promise.all(keys.map((k) => sessions.refresh(k, k.slice(k.indexOf('/') + 1))));
        try {
          order = (await ctx.call('dev.hangar.agents/project.list', {})) as typeof order;
        } catch {
          // The agent bay is not there (yet): the last order holds.
        }
        return state();
      });
      ctx.ui.handle('flows', (args) => {
        const { project, session, ...q } = (args ?? {}) as {
          project?: string;
          session?: string;
          classes?: string[];
          text?: string;
          errorsOnly?: boolean;
          before?: number;
          limit?: number;
        };
        const match = (key: string) =>
          (!session || key === session) && (!project || sessions.get(key)?.projectId === project);
        const { flows, more } = store.query({ ...q, limit: q.limit ?? 200, match, markers: true });
        return { flows: flows.map((e) => store.marker(e) ?? uiRow(e as StoredFlow)), more };
      });
      ctx.ui.handle('flow.get', (id) => {
        const flow = typeof id === 'string' ? store.get(id) : undefined;
        if (!flow) throw new Error('Unknown flow');
        return store.detail(flow);
      });
      ctx.ui.handle('clear', (args) => {
        const { project, session } = (args ?? {}) as { project?: string; session?: string };
        store.clear(
          project || session
            ? (key) => key === session || (!!project && sessions.get(key)?.projectId === project)
            : undefined,
        );
        ctx.ui.send('state', state());
      });
      ctx.ui.handle('pause', async (on) => {
        // Stored nothing from now on; the addon stops sending once it has the command.
        if (on) store.pause(true);
        await current.setCapture(!on);
        if (!on) store.pause(false);
        ctx.ui.send('state', state());
      });
      ctx.ui.handle('export', (args) => {
        const { ids } = (args ?? {}) as { ids?: unknown };
        const flows = Array.isArray(ids)
          ? ids.map((id) => (typeof id === 'string' ? store.get(id) : undefined))
          : store.query({ limit: Infinity }).flows;
        const stored = flows.filter((f): f is StoredFlow => !!f && 'key' in f);
        return har(store, stored, ctx.hangarVersion);
      });
      ctx.ui.handle('passThrough', async (args) => {
        const { hostPort, remove } = parseHostPort(args);
        const next = passThrough.filter((h) => h !== hostPort);
        if (!remove) next.push(hostPort);
        writeFileSync(passFile, JSON.stringify(next));
        passThrough = next;
        await applyPassThrough();
        ctx.ui.send('state', state());
      });
      ctx.ui.handle('renewCa', () => {
        // In the order of ADR 0049: answers blocked, new CA and generation, engine restarted
        // with its listeners (mitmdump writes the new CA), then answers again.
        renewing ??= (async () => {
          ca.renew();
          debug(`renewCa: CA generation ${ca.generation}, engine ${current.status().state}`);
          if (active === generation && current.status().state !== 'stopped')
            await current.restart();
        })()
          .catch((e: Error) => {
            debug(`renewCa: failed: ${e.message}`);
            throw e;
          })
          .finally(() => {
            debug(`renewCa: done, engine ${current.status().state}`);
            renewing = undefined;
            ctx.ui.send('state', state());
          });
        return renewing;
      });
      ctx.settings.onChange(({ key }) => {
        if (STORE_SETTINGS.includes(key)) {
          store.configure(limits());
          ctx.ui.send('state', state());
          return;
        }
        if (!ENGINE_SETTINGS.includes(key) || current.status().state === 'stopped') return;
        if (active !== generation) return;
        reconfiguring = current
          .restart()
          .catch((e: Error) => console.warn(`[proxy] restart: ${e.message}`));
      });
    },
    async deactivate() {
      generation++;
      // A renewal, settings restart or rebind still running may start the engine: stop after them (finding 13).
      await busy();
      await engine?.stop();
    },
  };
}

export default createProxyBay();
