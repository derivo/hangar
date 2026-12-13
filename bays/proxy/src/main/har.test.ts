import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import { DECODE_LIMIT, har } from './har';
import { FlowStore } from './store';

const JSON_BODY = Buffer.from(`{"text":"${'hello '.repeat(200)}"}`);

/** The HAR response contents of flows whose response bodies are as sent. */
function exported(bodies: [Buffer, string, boolean?][], limit?: number) {
  const store = new FlowStore({ keyOf: () => 'dev.hangar.agents/s1', onBatch: () => {} });
  bodies.forEach(([body, encoding, truncated = false], i) =>
    receive(store, String(i), body, encoding, truncated),
  );
  const log = har(
    store,
    store.query({ limit: 100 }).flows.map((f) => store.get(f.id)!),
    '0.1.0',
    limit,
  ).log;
  return log.entries.map((e) => e.response.content);
}

const content = (body: Buffer, encoding: string, truncated = false, limit?: number) =>
  exported([[body, encoding, truncated]], limit)[0];

function receive(store: FlowStore, id: string, body: Buffer, encoding: string, truncated: boolean) {
  store.receive({
    type: 'flow.request',
    id,
    port: 1,
    time: 1,
    method: 'GET',
    url: `https://example.com/${id}`,
    headers: [],
    body: null,
    truncated: false,
    encoding: null,
  });
  store.receive({
    type: 'flow.response',
    id,
    status: 200,
    headers: [
      ['content-type', 'application/json'],
      ['Content-Encoding', encoding],
    ],
    body: body.toString('base64'),
    truncated,
    encoding,
  });
}

// Finding numbers as in the final review (docs/reviews/2026-12-06-proxy-final-review.md).
describe('har after the final review', () => {
  it.each([
    ['gzip', gzipSync(JSON_BODY)],
    ['deflate', deflateSync(JSON_BODY)],
    ['deflate', deflateRawSync(JSON_BODY)],
    ['br', brotliCompressSync(JSON_BODY)],
    ['GZIP', gzipSync(JSON_BODY)],
  ])('10: exports a %s body decoded, with the bytes saved', (encoding, sent) => {
    expect(content(sent, encoding)).toEqual({
      size: JSON_BODY.length,
      compression: JSON_BODY.length - sent.length,
      mimeType: 'application/json',
      text: JSON_BODY.toString(),
    });
  });

  it.each([
    ['cut', gzipSync(JSON_BODY), 'gzip', true, undefined, 'Not decoded (gzip): cut'],
    [
      'broken',
      Buffer.from([0x1f, 0x8b, 0xff, 0]),
      'gzip',
      false,
      undefined,
      'Not decoded (gzip): broken',
    ],
    ['too big', gzipSync(JSON_BODY), 'gzip', false, 100, 'Not decoded (gzip): too big'],
    [
      'too big deflate',
      deflateSync(JSON_BODY),
      'deflate',
      false,
      100,
      'Not decoded (deflate): too big',
    ],
    ['unknown', Buffer.from([0xff, 0]), 'zstd', false, undefined, 'Not decoded (zstd)'],
    [
      'chained',
      gzipSync(gzipSync(JSON_BODY)),
      'gzip, gzip',
      false,
      undefined,
      'Not decoded (gzip, gzip)',
    ],
  ])('10: keeps a %s body as sent and says so', (_, sent, encoding, truncated, limit, comment) => {
    expect(content(sent, encoding, truncated, limit)).toEqual({
      size: sent.length,
      mimeType: 'application/json',
      text: sent.toString('base64'),
      encoding: 'base64',
      comment,
    });
  });

  it('10: decodes at most the limit per export, 64 MB by default', () => {
    expect(DECODE_LIMIT).toBe(64 * 1024 * 1024);
    const sent = gzipSync(JSON_BODY);
    const [first, second] = exported(
      [
        [sent, 'gzip'],
        [sent, 'gzip'],
      ],
      JSON_BODY.length * 1.5,
    );
    expect(first).toMatchObject({ text: JSON_BODY.toString() });
    expect(second).toMatchObject({ encoding: 'base64', comment: 'Not decoded (gzip): too big' });
  });
});
