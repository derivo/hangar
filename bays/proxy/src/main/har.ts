// HAR 1.2 export of stored flows (ADR 0049, "Export"): redacted as stored, bodies as kept.
import { isUtf8 } from 'node:buffer';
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

function entry(store: FlowStore, f: StoredFlow) {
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
  const body = f.responseBody?.length ? f.responseBody : sse.length ? Buffer.concat(sse) : null;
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
        mimeType: header(f.responseHeaders, 'content-type'),
        ...(down && { text: down.text }),
        ...(down?.b64 && { encoding: 'base64' }),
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

/** A HAR 1.2 document of `flows`, oldest first. */
export function har(store: FlowStore, flows: StoredFlow[], version: string) {
  return {
    log: {
      version: '1.2',
      creator: { name: 'Hangar', version },
      comment: BODY_WARNING,
      entries: [...flows].sort((a, b) => a.time - b.time).map((f) => entry(store, f)),
    },
  };
}
