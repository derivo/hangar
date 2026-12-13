// HAR 1.2 export of stored flows (ADR 0049, "Export"): redacted as stored, bodies as kept.
import { isUtf8 } from 'node:buffer';
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from 'node:zlib';
import type { FlowStore, StoredFlow } from './store';

/** In the file as `log.comment`; the UI shows the same warning before saving. */
export const BODY_WARNING =
  'Exported by Hangar. Headers, cookies, query parameters and user info matching token, secret, key or auth are redacted. Bodies are not redacted and may contain secrets.';

const pairs = (headers: [string, string][]) => headers.map(([name, value]) => ({ name, value }));
const header = (headers: [string, string][], name: string) =>
  headers.find(([k]) => k.toLowerCase() === name)?.[1] ?? '';
/** Text when the bytes are UTF-8, else base64 (named). */
const text = (buf: Buffer) =>
  isUtf8(buf) ? { text: buf.toString('utf8') } : { text: buf.toString('base64'), b64: true };

/** Decoded bytes per export at most: a small body may inflate to gigabytes. */
export const DECODE_LIMIT = 64 * 1024 * 1024;

const DECODERS: Record<string, (buf: Buffer, o: { maxOutputLength: number }) => Buffer> = {
  gzip: gunzipSync,
  'x-gzip': gunzipSync,
  br: brotliDecompressSync,
  // Some servers send raw deflate without the zlib header.
  deflate: (buf, o) => {
    try {
      return inflateSync(buf, o);
    } catch (e) {
      if (e instanceof RangeError) throw e;
      return inflateRawSync(buf, o);
    }
  },
};

/** The body decoded as HAR 1.2 expects it; a body that cannot be decoded stays as sent, named. */
function decode(body: Buffer, f: StoredFlow, budget: { left: number }) {
  const encoding = header(f.responseHeaders, 'content-encoding').trim().toLowerCase();
  if (['', 'identity'].includes(encoding)) return { body };
  const decoder = Object.hasOwn(DECODERS, encoding) ? DECODERS[encoding] : undefined;
  const not = `Not decoded (${encoding})`;
  if (!decoder) return { body, comment: not };
  if (f.truncated.down) return { body, comment: `${not}: cut` };
  try {
    const decoded = decoder(body, { maxOutputLength: Math.max(budget.left, 1) });
    budget.left -= decoded.length;
    return { body: decoded, compression: decoded.length - body.length };
  } catch (e) {
    const big = e instanceof RangeError;
    // It inflated the whole rest before it failed: later bodies must not do that again.
    if (big) budget.left = 0;
    return { body, comment: `${not}: ${big ? 'too big' : 'broken'}` };
  }
}

function entry(store: FlowStore, f: StoredFlow, budget: { left: number }) {
  const summary = store.summary(f);
  // A CONNECT row (tunnel, failed TLS) has `host:port` as its URL; IPv6 goes in brackets.
  const at = f.url.lastIndexOf(':');
  const host = f.url.slice(0, at);
  const url =
    f.method !== 'CONNECT'
      ? f.url
      : `https://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}${f.url.slice(at)}`;
  let queryString: { name: string; value: string }[] = [];
  try {
    queryString = [...new URL(url).searchParams].map(([name, value]) => ({ name, value }));
  } catch {
    // Not a URL: no query.
  }
  const up = f.requestBody?.length ? text(f.requestBody) : undefined;
  // SSE events are kept as messages without their blank line: together they are the body.
  const sse = f.messages
    .filter((m) => m.kind === 'sse')
    .flatMap((m) => [m.data, Buffer.from('\n\n')]);
  const sent = f.responseBody?.length ? f.responseBody : sse.length ? Buffer.concat(sse) : null;
  const decoded = sent && f.responseBody ? decode(sent, f, budget) : { body: sent };
  const body = decoded.body;
  const down = body ? text(body) : undefined;
  const ws = f.messages.filter((m) => m.kind !== 'sse');
  const time = f.durationMs ?? 0;
  return {
    startedDateTime: summary.time,
    time,
    request: {
      method: f.method,
      url,
      httpVersion: '',
      cookies: [],
      headers: pairs(f.requestHeaders),
      queryString,
      ...(up && {
        postData: {
          mimeType: header(f.requestHeaders, 'content-type'),
          text: up.text,
          ...(up.b64 && { comment: 'base64' }),
        },
      }),
      headersSize: -1,
      bodySize: f.bytesUp,
    },
    response: {
      status: f.status ?? 0,
      statusText: '',
      httpVersion: '',
      cookies: [],
      headers: pairs(f.responseHeaders),
      content: {
        size: body?.length ?? 0,
        ...('compression' in decoded && { compression: decoded.compression }),
        mimeType: header(f.responseHeaders, 'content-type'),
        ...(down && { text: down.text }),
        ...(down?.b64 && { encoding: 'base64' }),
        ...('comment' in decoded && { comment: decoded.comment }),
      },
      redirectURL: header(f.responseHeaders, 'location'),
      headersSize: -1,
      bodySize: f.bytesDown,
    },
    cache: {},
    timings: { send: 0, wait: time, receive: 0 },
    ...(ws.length && {
      // Chrome's field for WebSocket messages; times in seconds.
      _webSocketMessages: ws.map((m) => ({
        type: m.direction === 'up' ? 'send' : 'receive',
        time: m.time / 1000,
        opcode: m.kind === 'ws-text' ? 1 : 2,
        data: m.kind === 'ws-text' ? m.data.toString('utf8') : m.data.toString('base64'),
      })),
    }),
    _hangar: {
      session: f.key,
      class: f.cls,
      state: summary.state,
      error: f.error,
      truncated: f.truncated,
    },
  };
}

/** A HAR 1.2 document of `flows`, oldest first; bodies decoded up to `limit` bytes in all. */
export function har(store: FlowStore, flows: StoredFlow[], version: string, limit = DECODE_LIMIT) {
  const budget = { left: limit };
  return {
    log: {
      version: '1.2',
      creator: { name: 'Hangar', version },
      comment: BODY_WARNING,
      entries: [...flows].sort((a, b) => a.time - b.time).map((f) => entry(store, f, budget)),
    },
  };
}
