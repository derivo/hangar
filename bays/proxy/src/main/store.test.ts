import type { AddonEvent } from './protocol';
import {
  BATCH_MS,
  BODY_LIMIT,
  DATA_LIMIT,
  DEFAULT_RULES,
  FlowStore,
  classify,
  parseLimit,
  parseRules,
  type StoreOptions,
} from './store';

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');

function setup(options: Partial<StoreOptions> = {}) {
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const batches: string[][] = [];
  const store = new FlowStore({
    keyOf: (port) => ({ 1: 'dev.hangar.agents/s1', 2: 'dev.hangar.agents/s2' })[port],
    now: () => clock,
    onBatch: (flows) => batches.push(flows.map((f) => f.id)),
    ...options,
  });
  const request = (id: string, more: Partial<Extract<AddonEvent, { type: 'flow.request' }>> = {}) =>
    store.receive({
      type: 'flow.request',
      id,
      port: 1,
      time: clock / 1000,
      method: 'GET',
      url: `https://example.com/${id}`,
      headers: [],
      body: null,
      truncated: false,
      encoding: null,
      ...more,
    });
  const response = (
    id: string,
    more: Partial<Extract<AddonEvent, { type: 'flow.response' }>> = {},
  ) =>
    store.receive({
      type: 'flow.response',
      id,
      status: 200,
      headers: [],
      body: null,
      truncated: false,
      encoding: null,
      ...more,
    });
  const done = (id: string, bytesUp = 0, bytesDown = 0) =>
    store.receive({ type: 'flow.done', id, bytesUp, bytesDown });
  return {
    store,
    batches,
    request,
    response,
    done,
    tick: (ms: number) => void (clock += ms),
    ids: (flows: { id: string }[]) => flows.map((f) => f.id),
  };
}

describe('parseRules', () => {
  it('parses one rule per line or per `;`; an invalid one is named and skipped', () => {
    const own = parseRules('model-api api.example.com/v1\n\n  telemetry   *.example.org  ;');
    expect(own).toEqual({
      rules: [
        { cls: 'model-api', host: 'api.example.com', path: '/v1' },
        { cls: 'telemetry', host: '*.example.org', path: '' },
      ],
      errors: [],
    });
    const broken = parseRules('model-api api.example.com;nur-ein-wort\nx host/a b;packages *bad');
    expect(broken.errors).toEqual([
      'Rule 2: nur-ein-wort',
      'Rule 3: x host/a b',
      'Rule 4: packages *bad',
    ]);
    // The valid rules stay; no fallback to the defaults.
    expect(broken.rules).toEqual([{ cls: 'model-api', host: 'api.example.com', path: '' }]);
    expect(parseRules(DEFAULT_RULES).errors).toEqual([]);
    expect(parseRules(DEFAULT_RULES).rules).toHaveLength(13);
  });

  it('takes the default rules when the setting is empty or no rule is valid', () => {
    const defaults = parseRules(DEFAULT_RULES).rules;
    expect(parseRules('')).toEqual({ rules: defaults, errors: [] });
    expect(parseRules(' ;\n ')).toEqual({ rules: defaults, errors: [] });
    expect(parseRules('kaputt;auch kaputt/x y')).toEqual({
      rules: defaults,
      errors: ['Rule 1: kaputt', 'Rule 2: auch kaputt/x y'],
    });
  });

  it('takes positive whole numbers for the limits, else the default with the reason', () => {
    expect(parseLimit('maxFlows', '100', 5000)).toEqual({ value: 100 });
    expect(parseLimit('maxFlows', '', 5000)).toEqual({ value: 5000 });
    for (const bad of ['0', '-3', '1.5', 'viele'])
      expect(parseLimit('maxFlows', bad, 5000)).toEqual({
        value: 5000,
        error: `maxFlows: ${bad} is not a positive whole number, 5000 applies`,
      });
  });
});

describe('classify', () => {
  const { rules } = parseRules(DEFAULT_RULES);
  it('takes the first matching rule: host exact or *.domain, then the path prefix', () => {
    expect(classify(rules, 'api.anthropic.com', '/v1/messages')).toBe('model-api');
    expect(classify(rules, 'API.Anthropic.com', '/api/event_logging/batch')).toBe('telemetry');
    expect(classify(rules, 'api.anthropic.com', '/v2/other')).toBe('other');
    expect(classify(rules, 'http-intake.logs.datadoghq.com', '/')).toBe('telemetry');
    expect(classify(rules, 'datadoghq.com', '/')).toBe('other');
    expect(classify(rules, 'registry.npmjs.org', '/react')).toBe('packages');
    expect(classify(rules, 'evil-registry.npmjs.org.example', '/')).toBe('other');
    // First match wins: the earlier, broader rule takes the request.
    const first = parseRules('mine api.anthropic.com\nmodel-api api.anthropic.com/v1/messages');
    expect(classify(first.rules, 'api.anthropic.com', '/v1/messages')).toBe('mine');
  });
});

describe('FlowStore', () => {
  it('keeps a flow from request to done, classified and counted per session', () => {
    const { store, request, response, done, tick } = setup();
    request('a', {
      method: 'POST',
      url: 'https://api.anthropic.com/v1/messages?beta=true',
      headers: [['authorization', '•••• (12 chars)']],
      body: b64('{"hi":1}'),
    });
    expect(store.summary(store.get('a')!)).toEqual({
      id: 'a',
      time: '2026-12-01T10:00:00.000Z',
      method: 'POST',
      url: 'https://api.anthropic.com/v1/messages?beta=true',
      status: null,
      class: 'model-api',
      bytesUp: 8,
      bytesDown: 0,
      durationMs: null,
      state: 'open',
      error: null,
    });
    tick(1500);
    response('a', { status: 200, body: b64('ok') });
    done('a', 8, 2);
    expect(store.summary(store.get('a')!)).toMatchObject({
      status: 200,
      bytesDown: 2,
      durationMs: 1500,
      state: 'done',
    });
    expect(store.counters('dev.hangar.agents/s1')).toEqual({
      requests: 1,
      bytesUp: 8,
      bytesDown: 2,
      errors: 0,
      classes: { 'model-api': 1 },
    });
    expect(store.get('a')!.key).toBe('dev.hangar.agents/s1');
  });

  it('drops events of unknown listeners and of unknown flows', () => {
    const { store, request, response, batches } = setup();
    request('x', { port: 9 });
    response('nobody');
    store.receive({ type: 'hello', version: '12.3.1' });
    expect(store.get('x')).toBeUndefined();
    expect(store.keys()).toEqual([]);
    expect(batches).toEqual([]);
  });

  it('marks failures, HTTP errors, tunnels and TLS failures; counts their errors', () => {
    const { store, request, response, tick } = setup();
    request('f');
    tick(200);
    store.receive({ type: 'flow.error', id: 'f', error: 'connection reset' });
    request('e');
    response('e', { status: 503 });
    store.receive({
      type: 'tunnel',
      id: 't',
      port: 2,
      time: Date.parse('2026-12-01T10:00:00Z') / 1000,
      host: 'pinned.example',
      hostPort: 443,
      bytesUp: 10,
      bytesDown: 20,
      error: null,
    });
    store.receive({
      type: 'tls.failed',
      port: 2,
      host: 'pinned.example',
      hostPort: 443,
      error: null,
    });
    expect(store.summary(store.get('f')!)).toMatchObject({
      status: null,
      durationMs: 200,
      state: 'failed',
      error: 'connection reset',
    });
    expect(store.summary(store.get('t')!)).toMatchObject({
      method: 'CONNECT',
      url: 'pinned.example:443',
      state: 'tunnel',
      bytesUp: 10,
      bytesDown: 20,
      durationMs: 200,
    });
    const tls = store
      .query({ errorsOnly: true, limit: 10 })
      .flows.find((f) => f.id.startsWith('tls-'))!;
    expect(store.summary(store.get(tls.id)!)).toMatchObject({
      state: 'failed',
      error: 'TLS handshake failed',
    });
    expect(store.counters('dev.hangar.agents/s1')).toMatchObject({ requests: 2, errors: 2 });
    expect(store.counters('dev.hangar.agents/s2')).toMatchObject({
      requests: 2,
      errors: 1,
      bytesUp: 10,
      bytesDown: 20,
    });
  });

  it('evicts the oldest flows by count', () => {
    const { store, request } = setup({ maxFlows: 2 });
    for (const id of ['a', 'b', 'c']) request(id);
    expect(store.get('a')).toBeUndefined();
    expect(store.query({ limit: 10 }).flows.map((f) => f.id)).toEqual(['c', 'b']);
    // The counters keep what was counted.
    expect(store.counters('dev.hangar.agents/s1').requests).toBe(3);
  });

  it('evicts the oldest flows by bytes, also when a stored flow grows', () => {
    const { store, request } = setup({ maxBytes: 3 * 1024 * 1024 });
    request('a', { body: b64(Buffer.alloc(BODY_LIMIT)) });
    request('b', { body: b64(Buffer.alloc(BODY_LIMIT)) });
    expect(store.get('a')).toBeDefined();
    store.receive({
      type: 'stream.chunk',
      id: 'b',
      direction: 'down',
      data: b64(Buffer.alloc(BODY_LIMIT)),
    });
    expect(store.get('a')).toBeUndefined();
    expect(store.get('b')).toBeDefined();
    store.configure({ maxFlows: 5000, maxBytes: 1024, rules: parseRules(DEFAULT_RULES).rules });
    expect(store.get('b')).toBeUndefined();
  });

  it('filters by session, class, text, errors, since and before; newest first with more', () => {
    const { store, request, response, tick, ids } = setup();
    request('a', { url: 'https://registry.npmjs.org/react' });
    tick(10);
    request('b', { port: 2, url: 'https://api.anthropic.com/v1/messages' });
    tick(10);
    request('c', { url: 'https://example.com/Login' });
    response('c', { status: 404 });
    const s1 = (key: string) => key === 'dev.hangar.agents/s1';
    expect(ids(store.query({ limit: 10 }).flows)).toEqual(['c', 'b', 'a']);
    expect(ids(store.query({ match: s1, limit: 10 }).flows)).toEqual(['c', 'a']);
    expect(ids(store.query({ classes: ['packages', 'model-api'], limit: 10 }).flows)).toEqual([
      'b',
      'a',
    ]);
    expect(ids(store.query({ text: 'login', limit: 10 }).flows)).toEqual(['c']);
    expect(ids(store.query({ text: 'POST', limit: 10 }).flows)).toEqual([]);
    expect(ids(store.query({ errorsOnly: true, limit: 10 }).flows)).toEqual(['c']);
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    expect(ids(store.query({ since: t0, limit: 10 }).flows)).toEqual(['c', 'b']);
    expect(ids(store.query({ before: t0 + 20, limit: 10 }).flows)).toEqual(['b', 'a']);
    expect(store.query({ limit: 2 })).toMatchObject({ more: true });
    expect(store.query({ limit: 3 })).toMatchObject({ more: false });
  });

  it('sends new and changed flows batched every 250 ms', () => {
    vi.useFakeTimers();
    try {
      const { store, batches, request, response } = setup();
      request('a');
      request('b');
      response('a');
      expect(batches).toEqual([]);
      vi.advanceTimersByTime(BATCH_MS);
      expect(batches).toEqual([['a', 'b']]);
      vi.advanceTimersByTime(BATCH_MS);
      expect(batches).toHaveLength(1);
      store.receive({ type: 'flow.done', id: 'b', bytesUp: 0, bytesDown: 0 });
      vi.advanceTimersByTime(BATCH_MS);
      expect(batches).toEqual([['a', 'b'], ['b']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stores and counts nothing while paused; resuming adds the marker row', () => {
    const { store, request, response, tick, ids } = setup();
    request('a');
    store.pause(true);
    expect(store.paused).toBe(true);
    tick(60_000);
    request('b');
    response('a');
    expect(store.get('b')).toBeUndefined();
    expect(store.get('a')!.status).toBeNull();
    expect(store.counters('dev.hangar.agents/s1').requests).toBe(1);
    store.pause(true); // already paused: the start stays
    store.pause(false);
    const rows = store.query({ limit: 10, markers: true }).flows;
    expect(ids(rows)).toEqual(['pause-1', 'a']);
    expect(store.marker(rows[0]!)).toEqual({
      id: 'pause-1',
      state: 'paused',
      time: '2026-12-01T10:00:00.000Z',
      until: '2026-12-01T10:01:00.000Z',
    });
    // Agents never see the marker.
    expect(ids(store.query({ limit: 10 }).flows)).toEqual(['a']);
    store.pause(false);
    expect(store.query({ limit: 10, markers: true }).flows).toHaveLength(2);
  });

  it('clears flows and counters of matching sessions, everything without a filter', () => {
    const { store, request } = setup();
    request('a');
    request('b', { port: 2 });
    store.pause(true);
    store.pause(false);
    store.clear((key) => key === 'dev.hangar.agents/s1');
    expect(store.get('a')).toBeUndefined();
    expect(store.get('b')).toBeDefined();
    expect(store.keys()).toEqual(['dev.hangar.agents/s2']);
    expect(store.query({ limit: 10, markers: true }).flows).toHaveLength(2);
    store.clear();
    expect(store.query({ limit: 10, markers: true }).flows).toHaveLength(0);
    expect(store.keys()).toEqual([]);
  });
});

describe('FlowStore detail', () => {
  it('returns headers in wire order with repeated names, bodies as utf8 or base64', () => {
    const { store, request, response, done } = setup();
    request('a', {
      method: 'POST',
      headers: [
        ['x-api-key', '•••• (9 chars)'],
        ['accept', 'a'],
        ['accept', 'b'],
      ],
      body: b64('{"prompt":"grüß"}'),
    });
    response('a', {
      headers: [
        ['set-cookie', '•••• (3 chars)'],
        ['set-cookie', '•••• (4 chars)'],
      ],
      body: b64(Buffer.from([0xff, 0x00, 0xfe])),
    });
    done('a', 18, 3);
    expect(store.detail(store.get('a')!)).toMatchObject({
      requestHeaders: [
        ['x-api-key', '•••• (9 chars)'],
        ['accept', 'a'],
        ['accept', 'b'],
      ],
      responseHeaders: [
        ['set-cookie', '•••• (3 chars)'],
        ['set-cookie', '•••• (4 chars)'],
      ],
      requestBody: { encoding: 'utf8', data: '{"prompt":"grüß"}' },
      responseBody: { encoding: 'base64', data: '/wD+' },
      messages: [],
      truncated: { up: false, down: false },
    });
    request('empty');
    expect(store.detail(store.get('empty')!)).toMatchObject({
      requestBody: null,
      responseBody: null,
      responseHeaders: [],
    });
  });

  it('splits an event stream into SSE messages; WebSocket text and binary messages', () => {
    const { store, request, response, done, tick } = setup();
    request('sse', { method: 'POST' });
    response('sse', { headers: [['Content-Type', 'text/event-stream; charset=utf-8']] });
    const chunk = (id: string, data: string) =>
      store.receive({ type: 'stream.chunk', id, direction: 'down', data: b64(data) });
    chunk('sse', 'event: a\ndata: 1\n\nevent: b\nda');
    tick(5);
    chunk('sse', 'ta: 2\r\n\r\ndata: tail');
    done('sse', 0, 40);
    expect(store.detail(store.get('sse')!).messages).toEqual([
      {
        time: '2026-12-01T10:00:00.000Z',
        direction: 'down',
        kind: 'sse',
        encoding: 'utf8',
        data: 'event: a\ndata: 1',
      },
      {
        time: '2026-12-01T10:00:00.005Z',
        direction: 'down',
        kind: 'sse',
        encoding: 'utf8',
        data: 'event: b\ndata: 2',
      },
      {
        time: '2026-12-01T10:00:00.005Z',
        direction: 'down',
        kind: 'sse',
        encoding: 'utf8',
        data: 'data: tail',
      },
    ]);
    expect(store.detail(store.get('sse')!).responseBody).toBeNull();

    request('ws');
    response('ws', { status: 101 });
    store.receive({
      type: 'ws.message',
      id: 'ws',
      direction: 'up',
      kind: 'text',
      data: b64('hallo'),
      truncated: false,
    });
    store.receive({
      type: 'ws.message',
      id: 'ws',
      direction: 'down',
      kind: 'binary',
      data: b64('bin'),
      truncated: false,
    });
    store.receive({ type: 'ws.tooLarge', id: 'ws', buffered: 17_000_000 });
    expect(store.detail(store.get('ws')!)).toMatchObject({
      messages: [
        { direction: 'up', kind: 'ws-text', encoding: 'utf8', data: 'hallo' },
        { direction: 'down', kind: 'ws-binary', encoding: 'base64', data: b64('bin') },
      ],
      state: 'failed',
      error: 'WebSocket message too big (17000000 bytes buffered)',
    });
    // A streamed request body is appended.
    request('up', { method: 'PUT' });
    store.receive({ type: 'stream.chunk', id: 'up', direction: 'up', data: b64('teil1-') });
    store.receive({ type: 'stream.chunk', id: 'up', direction: 'up', data: b64('teil2') });
    expect(store.detail(store.get('up')!).requestBody).toEqual({
      encoding: 'utf8',
      data: 'teil1-teil2',
    });
  });

  it('marks truncation per direction: by the addon, at the body limit, at 100 000 characters', () => {
    const { store, request, response } = setup();
    request('a', { body: b64('x'), truncated: true });
    expect(store.detail(store.get('a')!).truncated).toEqual({ up: true, down: false });

    request('b');
    response('b', { body: b64(Buffer.alloc(BODY_LIMIT - 2, 'a')) });
    store.receive({
      type: 'ws.message',
      id: 'b',
      direction: 'down',
      kind: 'text',
      data: b64('xyz'),
      truncated: false,
    });
    const stored = store.get('b')!;
    // Beyond the limit nothing is kept, not even an empty message.
    for (let i = 0; i < 3; i++)
      store.receive({
        type: 'ws.message',
        id: 'b',
        direction: 'down',
        kind: 'binary',
        data: b64('more'),
        truncated: false,
      });
    expect(stored.messages.map((m) => m.data.toString())).toEqual(['xy']);
    const detail = store.detail(stored);
    expect(detail.truncated).toEqual({ up: false, down: true });
    // 100 000 characters across body and messages: the message is cut off entirely.
    expect(detail.responseBody!.data).toHaveLength(DATA_LIMIT);
    expect(detail.messages).toEqual([]);

    request('c');
    store.receive({
      type: 'ws.message',
      id: 'c',
      direction: 'up',
      kind: 'text',
      data: b64('a'.repeat(DATA_LIMIT - 10)),
      truncated: false,
    });
    store.receive({
      type: 'ws.message',
      id: 'c',
      direction: 'up',
      kind: 'binary',
      data: b64(Buffer.alloc(30)),
      truncated: false,
    });
    store.receive({
      type: 'ws.message',
      id: 'c',
      direction: 'down',
      kind: 'text',
      data: b64('unten'),
      truncated: false,
    });
    const c = store.detail(store.get('c')!);
    expect(c.truncated).toEqual({ up: true, down: false });
    expect(c.messages.map((m) => m.data.length)).toEqual([DATA_LIMIT - 10, 8, 5]);
    // base64 is cut at whole groups of 4 characters.
    expect(c.messages[1]!.data).toBe('AAAAAAAA');
  });
});

describe('FlowStore after the review (docs/reviews/2026-12-01-proxy-flow-store.md)', () => {
  const ws = (id: string, data: string | Buffer, direction: 'up' | 'down' = 'up') =>
    ({
      type: 'ws.message',
      id,
      direction,
      kind: 'binary',
      data: b64(data),
      truncated: false,
    }) as const;

  it('1, 12: counts every message against the limits, empty ones too', () => {
    const { store, request } = setup();
    request('a');
    store.receive(ws('a', ''));
    for (let i = 0; i < 100_000; i++) store.receive(ws('a', 'x'));
    const f = store.get('a')!;
    expect(f.messages[0]!.data.length).toBe(0);
    // Each message costs more than its byte: far fewer than 100 000 fit into 1 MB.
    expect(f.messages.length).toBeLessThan(BODY_LIMIT / 32);
    expect(f.truncated.up).toBe(true);
    expect(f.size).toBeGreaterThan(f.messages.length * 32);
  });

  it('2: a flow that evicted itself leaves no bytes behind', () => {
    const { store, request, response } = setup({ maxBytes: BODY_LIMIT });
    request('a', { body: b64(Buffer.alloc(BODY_LIMIT - 300)) });
    response('a', { headers: [['x', 'y'.repeat(500)]], body: b64(Buffer.alloc(BODY_LIMIT)) });
    expect(store.get('a')).toBeUndefined();
    request('b');
    expect(store.get('b')).toBeDefined();
  });

  it('3: error texts count against the byte limit', () => {
    const { store, request } = setup({ maxBytes: 20_000 });
    request('a');
    store.receive({ type: 'flow.error', id: 'a', error: 'e'.repeat(100_000) });
    expect(store.get('a')).toBeUndefined();
  });

  it('5: a compressed event stream stays one body', () => {
    const { store, request, response } = setup();
    request('a');
    response('a', {
      headers: [
        ['content-type', 'text/event-stream'],
        ['content-encoding', 'gzip'],
      ],
    });
    store.receive({ type: 'stream.chunk', id: 'a', direction: 'down', data: b64('x\n\ny\n\n') });
    expect(store.get('a')!.messages).toEqual([]);
    expect(store.get('a')!.responseBody!.toString()).toBe('x\n\ny\n\n');
  });

  it('6: splits a long event stream in linear time', () => {
    const { store, request, response } = setup();
    request('a');
    response('a', { headers: [['content-type', 'text/event-stream']] });
    const start = performance.now();
    store.receive({
      type: 'stream.chunk',
      id: 'a',
      direction: 'down',
      data: b64('\n'.repeat(256 * 1024)),
    });
    // Quadratic it took over a second (review finding 6).
    expect(performance.now() - start).toBeLessThan(300);
  });

  it('7: bytes moved during a pause are not counted when the flow ends after it', () => {
    const { store, request, done } = setup();
    request('a', { body: b64('12345') });
    store.pause(true);
    store.pause(false);
    done('a', 105, 50);
    expect(store.counters('dev.hangar.agents/s1')).toMatchObject({ bytesUp: 5, bytesDown: 0 });
  });

  it('8: an evicted open flow still counts its bytes and error at its end', () => {
    const { store, request, done } = setup({ maxFlows: 1 });
    request('a');
    request('b');
    request('c');
    done('a', 0, 100);
    store.receive({ type: 'flow.error', id: 'b', error: 'reset' });
    expect(store.counters('dev.hangar.agents/s1')).toMatchObject({
      requests: 3,
      bytesDown: 100,
      errors: 1,
    });
  });

  it('9: a stream that ends with more bytes than arrived is truncated', () => {
    const { store, request, response, done } = setup();
    request('a');
    response('a', { headers: [['content-type', 'text/event-stream']] });
    store.receive({ type: 'stream.chunk', id: 'a', direction: 'down', data: b64('data: 1\n\n') });
    done('a', 0, 2 * BODY_LIMIT);
    expect(store.detail(store.get('a')!).truncated).toEqual({ up: false, down: true });
  });

  it('10: CR alone ends SSE lines; a CRLF split across chunks is one line end', () => {
    const { store, request, response } = setup();
    request('a');
    response('a', { headers: [['content-type', 'text/event-stream']] });
    const chunk = (data: string) =>
      store.receive({ type: 'stream.chunk', id: 'a', direction: 'down', data: b64(data) });
    chunk('data: one\r\rdata: two\r\n\r');
    chunk('\ndata: three\r\n');
    expect(store.get('a')!.messages.map((m) => m.data.toString())).toEqual([
      'data: one',
      'data: two',
    ]);
  });

  it('11: the character budget never splits a surrogate pair', () => {
    const { store, request } = setup();
    request('a', { body: b64('a'.repeat(DATA_LIMIT - 1) + '😀') });
    const body = store.detail(store.get('a')!).requestBody!;
    // No lone high surrogate at the end.
    expect(body.data.at(-1)).toBe('a');
    expect(body.data).toHaveLength(DATA_LIMIT - 1);
  });

  const sse = (store: FlowStore, id: string, data: string) =>
    store.receive({ type: 'stream.chunk', id, direction: 'down', data: b64(data) });

  it('13, 14: an evicted flow open at a pause counts only the bytes that arrived', () => {
    const { store, request, response, done } = setup({ maxFlows: 2 });
    request('a');
    response('a', { headers: [['content-type', 'text/plain']] });
    sse(store, 'a', '12345');
    request('b');
    request('c'); // a is evicted, open
    store.pause(true);
    store.pause(false);
    sse(store, 'a', '1234567');
    done('a', 0, 112);
    expect(store.counters('dev.hangar.agents/s1').bytesDown).toBe(12);
    // A body that arrives after the eviction counts too.
    request('d');
    request('e');
    request('f'); // d is evicted, open
    store.pause(true);
    store.pause(false);
    response('d', { body: b64('abc') });
    done('d', 0, 103);
    expect(store.counters('dev.hangar.agents/s1').bytesDown).toBe(15);
  });

  it('15: an HTTP error that evicts its flow is counted once', () => {
    const { store, request, response } = setup({ maxBytes: 250 });
    request('a', { url: 'https://example.com/a' });
    response('a', { status: 503, headers: [['x', 'y'.repeat(100)]] });
    store.receive({ type: 'flow.error', id: 'a', error: 'reset' });
    expect(store.counters('dev.hangar.agents/s1').errors).toBe(1);
  });

  it('16: an event in a chunk that fills the limit is kept', () => {
    const { store, request, response } = setup();
    request('a');
    response('a', { headers: [['content-type', 'text/event-stream']] });
    sse(store, 'a', 'data: hello\n\n' + 'x'.repeat(BODY_LIMIT - 13));
    expect(store.get('a')!.messages.map((m) => m.data.toString())).toEqual(['data: hello']);
  });

  it('17: many small chunks without an event end stay linear', () => {
    const { store, request, response } = setup();
    request('a');
    response('a', { headers: [['content-type', 'text/event-stream']] });
    const start = performance.now();
    for (let i = 0; i < 262_144; i++) sse(store, 'a', 'x');
    sse(store, 'a', '\n\n');
    // Quadratic it took ~5 s (review findings 17 and 19).
    expect(performance.now() - start).toBeLessThan(2000);
    expect(store.get('a')!.messages[0]!.data.length).toBe(262_144);
  });

  it('18: an orphan made by its own response still counts that response body', () => {
    // The flow (223) and the pause row (200) fit; the response headers do not.
    const { store, request, response, done } = setup({ maxBytes: 450 });
    request('a', { url: 'https://example.com/a' });
    store.pause(true);
    store.pause(false);
    response('a', { headers: [['x', 'y'.repeat(100)]], body: b64('abc') });
    expect(store.get('a')).toBeUndefined();
    done('a', 0, 103);
    expect(store.counters('dev.hangar.agents/s1').bytesDown).toBe(3);
  });

  it('20: an orphan made by its own request body counts that body', () => {
    const { store, request, done } = setup({ maxBytes: 450 });
    request('a', { body: b64('x'.repeat(451)) });
    expect(store.get('a')).toBeUndefined();
    store.pause(true);
    store.pause(false);
    done('a', 451, 0);
    expect(store.counters('dev.hangar.agents/s1').bytesUp).toBe(451);
  });
});

describe('FlowStore after the final review (docs/reviews/2026-12-06-proxy-final-review.md)', () => {
  it('8: many small chunks of an unfinished SSE event do not keep one entry each', () => {
    const { store, request, response } = setup();
    request('a');
    response('a', { headers: [['content-type', 'text/event-stream']] });
    const n = 65_536;
    for (let i = 0; i < n; i++)
      store.receive({ type: 'stream.chunk', id: 'a', direction: 'down', data: b64('x') });
    // Each entry costs far more heap than its one byte (review: 800 000 bytes, 4.5 MB).
    expect(store.get('a')!.ssePending.length).toBeLessThanOrEqual(n / 64 + 64);
    store.receive({ type: 'stream.chunk', id: 'a', direction: 'down', data: b64('\n\n') });
    expect(store.get('a')!.messages.map((m) => m.data.toString())).toEqual(['x'.repeat(n)]);
  });
});
