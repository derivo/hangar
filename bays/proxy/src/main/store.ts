// Flows of watched sessions, in memory only (ADR 0049, "Capture"; roadmap step 4).
import { isUtf8 } from 'node:buffer';
import type { AddonEvent } from './protocol';

/** Bytes kept per direction of a flow, bodies and messages together. */
export const BODY_LIMIT = 1024 * 1024;
/** Characters of `data` per direction in one detail, body and messages together. */
export const DATA_LIMIT = 100_000;
/** New and changed flows go to the UI at most this often. */
export const BATCH_MS = 250;
/** Rough cost of a flow apart from its texts and bodies, for the byte limit. */
const OVERHEAD = 200;

export const DEFAULT_RULES = [
  'model-api   api.anthropic.com/v1/messages',
  'model-api   chatgpt.com/backend-api/codex/responses',
  'model-api   api.openai.com/v1',
  'telemetry   api.anthropic.com/api/event_logging',
  'telemetry   api.anthropic.com/api/claude_code/metrics',
  'telemetry   chatgpt.com/backend-api/codex/analytics-events',
  'telemetry   *.datadoghq.com',
  'telemetry   *.sentry.io',
  'mcp         mcp-proxy.anthropic.com',
  'mcp         api.githubcopilot.com/mcp',
  'packages    registry.npmjs.org',
  'packages    pypi.org',
  'packages    files.pythonhosted.org',
].join('\n');

/** `class host[/path-prefix]`; `host` exact or `*.domain` (subdomains only). */
export interface Rule {
  cls: string;
  host: string;
  path: string;
}

const RULE = /^([\w-]+)\s+((?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*)(\/\S*)?$/i;

/**
 * One rule per line or separated by `;` (the settings field has one line); with an invalid
 * rule the default rules apply and the rule is named.
 */
export function parseRules(text: string): { rules: Rule[]; errors: string[] } {
  const rules: Rule[] = [];
  const errors: string[] = [];
  text.split(/[\n;]/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const m = RULE.exec(line);
    if (m) rules.push({ cls: m[1]!, host: m[2]!.toLowerCase(), path: m[3] ?? '' });
    else errors.push(`Rule ${i + 1}: ${line}`);
  });
  return errors.length ? { rules: parseRules(DEFAULT_RULES).rules, errors } : { rules, errors };
}

/** A text setting holding a positive whole number; empty means the default. */
export function parseLimit(
  key: string,
  text: string,
  fallback: number,
): { value: number; error?: string } {
  if (text.trim() === '') return { value: fallback };
  if (/^\d+$/.test(text.trim()) && Number(text) > 0) return { value: Number(text) };
  return {
    value: fallback,
    error: `${key}: ${text} is not a positive whole number, ${fallback} applies`,
  };
}

/** The class of the first rule that matches, else `other`. */
export function classify(rules: Rule[], host: string, path: string): string {
  const h = host.toLowerCase();
  const rule = rules.find(
    (r) =>
      (r.host.startsWith('*.') ? h.endsWith(r.host.slice(1)) : h === r.host) &&
      path.startsWith(r.path),
  );
  return rule?.cls ?? 'other';
}

type Direction = 'up' | 'down';
type Headers = [string, string][];

interface Message {
  time: number;
  direction: Direction;
  kind: 'sse' | 'ws-text' | 'ws-binary';
  data: Buffer;
}

export interface StoredFlow {
  id: string;
  /** `<origin>/<session id>` of the listener the flow came through. */
  key: string;
  time: number;
  method: string;
  url: string;
  status: number | null;
  cls: string;
  bytesUp: number;
  bytesDown: number;
  durationMs: number | null;
  done: boolean;
  tunnel: boolean;
  error: string | null;
  requestHeaders: Headers;
  responseHeaders: Headers;
  requestBody: Buffer | null;
  responseBody: Buffer | null;
  /** `text/event-stream`: streamed chunks are split into messages. */
  sse: boolean;
  /** Bytes of an unfinished event. */
  ssePending: Buffer;
  messages: Message[];
  truncated: Record<Direction, boolean>;
  /** Bytes kept per direction, up to `BODY_LIMIT`. */
  kept: Record<Direction, number>;
  /** Counted as an error already. */
  failed: boolean;
  size: number;
}

/** "Paused from … to …" (ADR 0049, "Pause stops recording, not traffic"). */
interface Marker {
  id: string;
  time: number;
  until: number;
  size: number;
}

type Entry = StoredFlow | Marker;
const isMarker = (e: Entry): e is Marker => 'until' in e;

export interface Counters {
  requests: number;
  bytesUp: number;
  bytesDown: number;
  errors: number;
  classes: Record<string, number>;
}

export interface FlowSummary {
  id: string;
  time: string;
  method: string;
  url: string;
  status: number | null;
  class: string;
  bytesUp: number;
  bytesDown: number;
  durationMs: number | null;
  state: 'open' | 'done' | 'failed' | 'tunnel';
  error: string | null;
}

export interface Data {
  encoding: 'utf8' | 'base64';
  data: string;
}

export interface FlowDetail extends FlowSummary {
  requestHeaders: Headers;
  responseHeaders: Headers;
  requestBody: Data | null;
  responseBody: Data | null;
  messages: (Data & { time: string; direction: Direction; kind: Message['kind'] })[];
  truncated: Record<Direction, boolean>;
}

export interface Query {
  /** Which session keys count. */
  match?: (key: string) => boolean;
  classes?: string[];
  /** Part of method or URL, any case. */
  text?: string;
  /** Failed or HTTP status 400 and above. */
  errorsOnly?: boolean;
  /** Only flows started after this time (ms, exclusive). */
  since?: number;
  /** Only flows started before this time (ms, exclusive). */
  before?: number;
  limit: number;
  /** Pause rows too (UI only). */
  markers?: boolean;
}

export interface StoreOptions {
  /** Session key of a listener port; `undefined` drops the flow. */
  keyOf: (port: number) => string | undefined;
  onBatch: (flows: StoredFlow[]) => void;
  maxFlows?: number;
  maxBytes?: number;
  rules?: Rule[];
  now?: () => number;
}

const SSE_END = /\r?\n\r?\n/;
const ms = (t: number) => new Date(t).toISOString();

/**
 * Ring buffer by count and bytes, keyed by flow id; counters per session key, which survive
 * eviction until `clear`. While paused, nothing is stored or counted.
 */
export class FlowStore {
  paused = false;
  private readonly entries = new Map<string, Entry>();
  private readonly counts = new Map<string, Counters>();
  private readonly changed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private bytes = 0;
  private pausedAt = 0;
  private markers = 0;
  private tlsFailures = 0;
  private maxFlows: number;
  private maxBytes: number;
  private rules: Rule[];
  private readonly now: () => number;

  constructor(private readonly options: StoreOptions) {
    this.maxFlows = options.maxFlows ?? 5000;
    this.maxBytes = options.maxBytes ?? 200 * 1024 * 1024;
    this.rules = options.rules ?? parseRules(DEFAULT_RULES).rules;
    this.now = options.now ?? Date.now;
  }

  /** New limits and rules; rules apply to flows that start afterwards. */
  configure({ maxFlows, maxBytes, rules }: { maxFlows: number; maxBytes: number; rules: Rule[] }) {
    Object.assign(this, { maxFlows, maxBytes, rules });
    this.evict();
  }

  receive(e: AddonEvent): void {
    if (this.paused || e.type === 'hello') return;
    if (e.type === 'flow.request')
      return this.start(e.id, e.port, e.time * 1000, e.method, e.url, (f) => {
        f.requestHeaders = e.headers;
        if (e.body) f.bytesUp = this.append(f, 'up', Buffer.from(e.body, 'base64'));
        f.truncated.up ||= e.truncated;
      });
    if (e.type === 'tunnel')
      return this.start(e.id, e.port, e.time * 1000, 'CONNECT', `${e.host}:${e.hostPort}`, (f) => {
        Object.assign(f, { tunnel: true, done: true, bytesUp: e.bytesUp, bytesDown: e.bytesDown });
        f.durationMs = this.now() - f.time;
        this.count(f.key, { bytesUp: e.bytesUp, bytesDown: e.bytesDown });
        if (e.error) this.fail(f, e.error);
      });
    if (e.type === 'tls.failed')
      return this.start(
        `tls-${++this.tlsFailures}`,
        e.port,
        this.now(),
        'CONNECT',
        `${e.host}:${e.hostPort}`,
        (f) => {
          f.durationMs = 0;
          this.fail(f, e.error ?? 'TLS handshake failed');
        },
      );
    const f = this.entries.get(e.id);
    if (!f || isMarker(f)) return;
    switch (e.type) {
      case 'flow.response':
        f.status = e.status;
        f.responseHeaders = e.headers;
        this.grow(f, JSON.stringify(e.headers).length);
        f.sse = e.headers.some(
          ([k, v]) =>
            k.toLowerCase() === 'content-type' && v.toLowerCase().startsWith('text/event-stream'),
        );
        if (e.body) f.bytesDown = this.append(f, 'down', Buffer.from(e.body, 'base64'));
        f.truncated.down ||= e.truncated;
        if (e.status >= 400) this.fail(f, null);
        break;
      case 'stream.chunk': {
        const data = Buffer.from(e.data, 'base64');
        f[e.direction === 'up' ? 'bytesUp' : 'bytesDown'] += data.length;
        if (e.direction === 'down' && f.sse) this.events(f, this.keep(f, 'down', data));
        else this.append(f, e.direction, data);
        break;
      }
      case 'ws.message': {
        const raw = Buffer.from(e.data, 'base64');
        const data = this.keep(f, e.direction, raw);
        f.truncated[e.direction] ||= e.truncated;
        f[e.direction === 'up' ? 'bytesUp' : 'bytesDown'] += raw.length;
        const kind = e.kind === 'text' ? 'ws-text' : 'ws-binary';
        // Beyond the limit nothing is kept: the list must not grow with the connection.
        if (data.length) f.messages.push({ time: this.now(), direction: e.direction, kind, data });
        break;
      }
      case 'ws.tooLarge':
        this.fail(f, `WebSocket message too big (${e.buffered} bytes buffered)`);
        break;
      case 'flow.error':
        f.durationMs = this.now() - f.time;
        this.fail(f, e.error);
        break;
      case 'flow.done':
        if (f.ssePending.length) this.events(f, Buffer.alloc(0), true);
        Object.assign(f, { bytesUp: e.bytesUp, bytesDown: e.bytesDown, done: true });
        f.durationMs = this.now() - f.time;
        this.count(f.key, { bytesUp: e.bytesUp, bytesDown: e.bytesDown });
        break;
    }
    this.touch(f.id);
  }

  pause(on: boolean): void {
    if (on === this.paused) return;
    this.paused = on;
    if (on) {
      this.pausedAt = this.now();
      return;
    }
    const id = `pause-${++this.markers}`;
    this.entries.set(id, { id, time: this.pausedAt, until: this.now(), size: OVERHEAD });
    this.bytes += OVERHEAD;
    this.evict();
  }

  get(id: string): StoredFlow | undefined {
    const e = this.entries.get(id);
    return e && !isMarker(e) ? e : undefined;
  }

  /** Session keys with counters. */
  keys(): string[] {
    return [...this.counts.keys()];
  }

  counters(key: string): Counters {
    return (
      this.counts.get(key) ?? { requests: 0, bytesUp: 0, bytesDown: 0, errors: 0, classes: {} }
    );
  }

  /** Newest first; `more` when older ones match too. */
  query(q: Query): { flows: Entry[]; more: boolean } {
    const text = q.text?.toLowerCase();
    const all = [...this.entries.values()].reverse().sort((a, b) => b.time - a.time);
    const hits = all.filter((e) => {
      if (
        (q.since !== undefined && e.time <= q.since) ||
        (q.before !== undefined && e.time >= q.before)
      )
        return false;
      if (isMarker(e)) return q.markers === true;
      return (
        (!q.match || q.match(e.key)) &&
        (!q.classes || q.classes.includes(e.cls)) &&
        (!text || `${e.method} ${e.url}`.toLowerCase().includes(text)) &&
        (!q.errorsOnly || e.failed)
      );
    });
    return { flows: hits.slice(0, q.limit), more: hits.length > q.limit };
  }

  /** Removes flows and counters of matching session keys; pause rows only with everything. */
  clear(match?: (key: string) => boolean): void {
    for (const [id, e] of this.entries)
      if (match ? !isMarker(e) && match(e.key) : true) {
        this.entries.delete(id);
        this.bytes -= e.size;
      }
    for (const key of this.counts.keys()) if (!match || match(key)) this.counts.delete(key);
  }

  summary(f: StoredFlow): FlowSummary {
    return {
      id: f.id,
      time: ms(f.time),
      method: f.method,
      url: f.url,
      status: f.status,
      class: f.cls,
      bytesUp: f.bytesUp,
      bytesDown: f.bytesDown,
      durationMs: f.durationMs,
      state: f.tunnel ? 'tunnel' : f.error ? 'failed' : f.done ? 'done' : 'open',
      error: f.error,
    };
  }

  marker(e: Entry): { id: string; state: 'paused'; time: string; until: string } | undefined {
    return isMarker(e)
      ? { id: e.id, state: 'paused', time: ms(e.time), until: ms(e.until) }
      : undefined;
  }

  /** At most `DATA_LIMIT` characters of `data` per direction, body first, then messages. */
  detail(f: StoredFlow): FlowDetail {
    const left = { up: DATA_LIMIT, down: DATA_LIMIT };
    const truncated = { ...f.truncated };
    const data = (buf: Buffer, dir: Direction, binary = false): Data | undefined => {
      if (left[dir] === 0) {
        truncated[dir] = true;
        return undefined;
      }
      const encoding = !binary && isUtf8(buf) ? 'utf8' : 'base64';
      let text = buf.toString(encoding);
      const cut = text.length > left[dir];
      if (cut) {
        // base64 only in whole groups of four.
        text = text.slice(0, encoding === 'base64' ? left[dir] - (left[dir] % 4) : left[dir]);
        truncated[dir] = true;
      }
      left[dir] = cut ? 0 : left[dir] - text.length;
      return { encoding, data: text };
    };
    const body = (buf: Buffer | null, dir: Direction) =>
      buf?.length ? (data(buf, dir) ?? null) : null;
    const requestBody = body(f.requestBody, 'up');
    const responseBody = body(f.responseBody, 'down');
    const messages: FlowDetail['messages'] = [];
    for (const m of f.messages) {
      const d = data(m.data, m.direction, m.kind === 'ws-binary');
      if (d) messages.push({ time: ms(m.time), direction: m.direction, kind: m.kind, ...d });
    }
    return {
      ...this.summary(f),
      requestHeaders: f.requestHeaders,
      responseHeaders: f.responseHeaders,
      requestBody,
      responseBody,
      messages,
      truncated,
    };
  }

  private start(
    id: string,
    port: number,
    time: number,
    method: string,
    url: string,
    fill: (f: StoredFlow) => void,
  ): void {
    const key = this.options.keyOf(port);
    if (!key) return;
    let host = url.split(':')[0]!;
    let path = '';
    if (method !== 'CONNECT') {
      try {
        ({ hostname: host, pathname: path } = new URL(url));
      } catch {
        host = '';
      }
    }
    const f: StoredFlow = {
      id,
      key,
      time,
      method,
      url,
      status: null,
      cls: classify(this.rules, host, path),
      bytesUp: 0,
      bytesDown: 0,
      durationMs: null,
      done: false,
      tunnel: false,
      error: null,
      requestHeaders: [],
      responseHeaders: [],
      requestBody: null,
      responseBody: null,
      sse: false,
      ssePending: Buffer.alloc(0),
      messages: [],
      truncated: { up: false, down: false },
      kept: { up: 0, down: 0 },
      failed: false,
      size: 0,
    };
    this.entries.set(id, f);
    const c = this.counter(key);
    c.requests++;
    c.classes[f.cls] = (c.classes[f.cls] ?? 0) + 1;
    fill(f);
    this.grow(f, OVERHEAD + url.length + JSON.stringify(f.requestHeaders).length);
    this.touch(id);
  }

  private counter(key: string): Counters {
    let c = this.counts.get(key);
    if (!c) this.counts.set(key, (c = this.counters(key)));
    return c;
  }

  private count(key: string, add: { bytesUp: number; bytesDown: number }): void {
    const c = this.counter(key);
    c.bytesUp += add.bytesUp;
    c.bytesDown += add.bytesDown;
  }

  /** Sets the error (`null`: an HTTP error status) and counts the flow as an error once. */
  private fail(f: StoredFlow, error: string | null): void {
    if (error !== null) f.error = error;
    if (f.failed) return;
    f.failed = true;
    this.counter(f.key).errors++;
  }

  /** The part of `data` that still fits into the direction's limit. */
  private keep(f: StoredFlow, dir: Direction, data: Buffer): Buffer {
    const part = data.subarray(0, BODY_LIMIT - f.kept[dir]);
    if (part.length < data.length) f.truncated[dir] = true;
    f.kept[dir] += part.length;
    this.grow(f, part.length);
    return part;
  }

  /** Appends to the body of the direction; returns the bytes given. */
  private append(f: StoredFlow, dir: Direction, data: Buffer): number {
    const part = this.keep(f, dir, data);
    const field = dir === 'up' ? 'requestBody' : 'responseBody';
    f[field] = f[field] ? Buffer.concat([f[field], part]) : part;
    return data.length;
  }

  /** Complete events of an event stream become messages; `end` flushes the rest. */
  private events(f: StoredFlow, data: Buffer, end = false): void {
    let pending = Buffer.concat([f.ssePending, data]);
    for (
      let m = SSE_END.exec(pending.toString('latin1'));
      m;
      m = SSE_END.exec(pending.toString('latin1'))
    ) {
      if (m.index)
        f.messages.push({
          time: this.now(),
          direction: 'down',
          kind: 'sse',
          data: pending.subarray(0, m.index),
        });
      pending = pending.subarray(m.index + m[0].length);
    }
    if (end && pending.length) {
      f.messages.push({ time: this.now(), direction: 'down', kind: 'sse', data: pending });
      pending = Buffer.alloc(0);
    }
    f.ssePending = pending;
  }

  private grow(f: StoredFlow, n: number): void {
    f.size += n;
    this.bytes += n;
    this.evict();
  }

  private evict(): void {
    for (const [id, e] of this.entries) {
      if (this.entries.size <= this.maxFlows && this.bytes <= this.maxBytes) return;
      this.entries.delete(id);
      this.bytes -= e.size;
    }
  }

  private touch(id: string): void {
    this.changed.add(id);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const flows = [...this.changed].map((i) => this.get(i)).filter((f) => f !== undefined);
      this.changed.clear();
      if (flows.length) this.options.onBatch(flows);
    }, BATCH_MS);
  }
}
