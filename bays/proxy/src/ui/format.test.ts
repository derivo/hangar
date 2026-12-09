import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytes, clock, curl, duration, hostPath, pretty, splitRedacted } from './format';
import type { FlowDetail } from '../main/store';

describe('proxy UI formats', () => {
  it('formats sizes and durations per locale', () => {
    expect(bytes(0, 'de')).toBe('0 B');
    expect(bytes(999, 'de')).toBe('999 B');
    expect(bytes(3100, 'de')).toBe('3,1 kB');
    expect(bytes(3_800_000, 'en')).toBe('3.8 MB');
    expect(duration(84, 'de')).toBe('84 ms');
    expect(duration(4800, 'de')).toBe('4,8 s');
  });

  it('shows the local time with milliseconds and the URL without its scheme', () => {
    const d = new Date(2026, 11, 2, 9, 5, 7, 42);
    expect(clock(d.toISOString())).toBe('09:05:07.042');
    expect(hostPath('https://api.example.com/v1/messages?x=1')).toBe(
      'api.example.com/v1/messages?x=1',
    );
    expect(hostPath('CONNECT pinned.example.com:443')).toBe('CONNECT pinned.example.com:443');
  });

  it('splits redacted values out of a text', () => {
    expect(splitRedacted('https://h/?token=•••• (12 chars)&a=1')).toEqual([
      { text: 'https://h/?token=', redacted: false },
      { text: '•••• (12 chars)', redacted: true },
      { text: '&a=1', redacted: false },
    ]);
    expect(splitRedacted('plain')).toEqual([{ text: 'plain', redacted: false }]);
  });

  it('pretty-prints JSON bodies and leaves anything else as it is', () => {
    expect(pretty({ encoding: 'utf8', data: '{"a":[1]}' })).toBe('{\n  "a": [\n    1\n  ]\n}');
    expect(pretty({ encoding: 'utf8', data: 'not json' })).toBe('not json');
    expect(pretty({ encoding: 'base64', data: 'AAE=' })).toBe('AAE=');
  });

  it('builds curl with the stored (redacted) headers, quoted for the shell', () => {
    const flow = {
      method: 'POST',
      url: "https://h/it's",
      requestHeaders: [
        ['authorization', '•••• (20 chars)'],
        ['content-type', 'application/json'],
      ],
      requestBody: { encoding: 'utf8', data: '{"q":"a\'b"}' },
    } as unknown as FlowDetail;
    expect(curl(flow)).toBe(
      "curl -X 'POST' 'https://h/it'\\''s' -H 'authorization: •••• (20 chars)' " +
        "-H 'content-type: application/json' --data-raw '{\"q\":\"a'\\''b\"}'",
    );
    expect(
      curl({
        method: 'GET',
        url: 'https://h/',
        requestHeaders: [],
        requestBody: { encoding: 'base64', data: 'AAE=' },
      } as unknown as FlowDetail),
    ).toBe("curl -X 'GET' 'https://h/'");
    // Review finding 1: the method is a token from the traffic; `$` and backticks are allowed.
    expect(
      curl({
        method: '`$SHELL`',
        url: 'https://h/',
        requestHeaders: [],
        requestBody: null,
      } as never),
    ).toBe("curl -X '`$SHELL`' 'https://h/'");
  });

  // Review finding 1 (2026-12-06): pasted into cmd.exe, POSIX quotes let `&` run a second command.
  const hostile = {
    method: 'POST',
    url: 'https://h/?a=1&calc&b=%PATH%',
    requestHeaders: [['x', '"q" \\"']],
    requestBody: { encoding: 'utf8', data: 'a\\b"c^' },
  } as unknown as FlowDetail;

  it('quotes curl for cmd.exe on Windows (review finding 1)', () => {
    expect(curl(hostile, 'win32')).toBe(
      String.raw`curl -X ^"POST^" ^"https://h/?a=1^&calc^&b=%^PATH%^" -H ^"x: \^"q\^" \\\^"^" --data-raw ^"a\b\^"c^^^"`,
    );
    // Trailing backslashes are doubled before the closing quote.
    expect(
      curl(
        {
          method: 'GET',
          url: 'https://h/',
          requestHeaders: [['x', 'C:\\d\\']],
          requestBody: null,
        } as never,
        'win32',
      ),
    ).toBe(String.raw`curl -X ^"GET^" ^"https://h/^" -H ^"x: C:\d\\^"`);
    // cmd.exe cannot take a line break inside an argument: such a body is left out.
    expect(
      curl(
        {
          method: 'POST',
          url: 'https://h/',
          requestHeaders: [],
          requestBody: { encoding: 'utf8', data: 'a\r\nb' },
        } as never,
        'win32',
      ),
    ).toBe('curl -X ^"POST^" ^"https://h/^"');
    expect(curl(hostile, 'darwin')).toBe(curl(hostile));
  });

  it.runIf(process.platform === 'win32')(
    'passes the curl arguments through a real cmd.exe unchanged (review finding 1)',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'hangar-curl-'));
      try {
        const argv = join(dir, 'argv.cjs');
        writeFileSync(argv, 'console.log(JSON.stringify(process.argv.slice(2)))');
        const flow = {
          ...hostile,
          url: 'https://h/?a=1&echo INJECTED&b=%PATH%|x<y>z(!)^',
          requestHeaders: [['x', '"q" \\" %OS% \\\\ end\\']],
        } as unknown as FlowDetail;
        const line = curl(flow, 'win32').replace(/^curl/, `"${process.execPath}" "${argv}"`);
        const run = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
          windowsVerbatimArguments: true,
          encoding: 'utf8',
        });
        expect(run.stderr).toBe('');
        expect(JSON.parse(run.stdout)).toEqual([
          '-X',
          'POST',
          flow.url,
          '-H',
          'x: "q" \\" %OS% \\\\ end\\',
          '--data-raw',
          'a\\b"c^',
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
