// Formatting for the proxy UI. Everything here returns plain text: React renders it as text,
// never as HTML, because flows carry untrusted content.
import type { Data, FlowDetail } from '../main/store';

const number = (n: number, locale: string) =>
  n.toLocaleString(locale, { maximumFractionDigits: 1 });

export const bytes = (n: number, locale: string) =>
  n < 1000
    ? `${n} B`
    : n < 1_000_000
      ? `${number(n / 1000, locale)} kB`
      : `${number(n / 1_000_000, locale)} MB`;

export const duration = (ms: number, locale: string) =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${number(ms / 1000, locale)} s`;

/** Local time `HH:MM:SS.mmm`. */
export function clock(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

export const hostPath = (url: string) => url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');

/** The addon's mask for a secret value (`hangar_proxy.py`, `mask`). */
const MASK = /•••• \(\d+ chars\)/g;

export function splitRedacted(text: string): { text: string; redacted: boolean }[] {
  const parts: { text: string; redacted: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(MASK)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index), redacted: false });
    parts.push({ text: m[0], redacted: true });
    at = m.index + m[0].length;
  }
  if (at < text.length || !parts.length) parts.push({ text: text.slice(at), redacted: false });
  return parts;
}

export function pretty(body: Data): string {
  if (body.encoding !== 'utf8') return body.data;
  try {
    return JSON.stringify(JSON.parse(body.data), null, 2);
  } catch {
    return body.data;
  }
}

const posixQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/**
 * One argument for cmd.exe (review finding 1): quoted for the C runtime's parser (backslashes
 * doubled only before a quote), then every character cmd.exe may treat specially escaped with
 * `^`, quotes included, so cmd.exe sees no quoted part that `\"` could end. `%` cannot be
 * escaped that way: a `^` after it keeps it from starting a variable name. A line break would
 * end the command, so one that is not in a body (HTTP allows none) becomes a space.
 */
const cmdQuote = (s: string) =>
  `"${s
    .replace(/[\0\r\n]/g, ' ')
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, '$1$1')}"`
    .replace(/[^\w .,:;=+~/?@#*'[\]{}$`\\%-]/gu, '^$&')
    .replace(/%(?!\^)/g, '%^');

/**
 * The request as curl, with the headers as stored (redacted), for the shell of the platform:
 * cmd.exe on Windows, else a POSIX shell. A binary body is left out, on Windows also a body
 * with a line break (cmd.exe cannot take it inside an argument).
 */
export function curl(flow: FlowDetail, platform = navigator.platform): string {
  const win = /^win/i.test(platform);
  const quote = win ? cmdQuote : posixQuote;
  // The method is a token from the traffic too: `$` and backticks are allowed in it.
  const parts = ['curl', '-X', quote(flow.method), quote(flow.url)];
  for (const [k, v] of flow.requestHeaders) parts.push('-H', quote(`${k}: ${v}`));
  const body = flow.requestBody;
  if (body?.encoding === 'utf8' && !(win && /[\0\r\n]/.test(body.data)))
    parts.push('--data-raw', quote(body.data));
  return parts.join(' ');
}
