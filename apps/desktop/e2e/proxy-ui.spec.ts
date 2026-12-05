import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  expect,
  test,
  agentsEnv,
  bayPage,
  createRepo,
  launch,
  mockFolderPicker,
  repoBays,
  violations,
  type ElectronApplication,
  type Page,
} from './helpers';

/** A fake `mitmdump` (fixtures/fake-mitmdump.mjs) behind a wrapper the bay can start. */
function fakeEngine(dir: string) {
  const bin = join(dir, 'mitmdump');
  const script = join(__dirname, 'fixtures', 'fake-mitmdump.mjs');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "${dir}" "$@"\n`);
  chmodSync(bin, 0o755);
  const listens = () =>
    existsSync(join(dir, 'listens'))
      ? [...new Set(readFileSync(join(dir, 'listens'), 'utf8').split('\n').filter(Boolean))]
      : [];
  /** Sends addon events as if mitmdump had seen them. */
  const emit = (events: object[]) =>
    new Promise<void>((resolve, reject) => {
      const port = Number(readFileSync(join(dir, 'control'), 'utf8'));
      const socket = connect(port, '127.0.0.1', () =>
        socket.end(events.map((e) => `${JSON.stringify(e)}\n`).join(''), resolve),
      );
      socket.on('error', reject);
    });
  return { bin, listens, emit };
}

const b64 = (s: string) => Buffer.from(s).toString('base64');
let clock = 0;
/** A finished request: request, response and done. */
function done(
  id: string,
  port: number,
  url: string,
  more: { status?: number; body?: string } = {},
) {
  // Close to now, so durations stay positive; strictly increasing for the order.
  clock = Math.max(clock + 0.0001, Date.now() / 1000 - 0.5);
  return [
    {
      type: 'flow.request',
      id,
      port,
      time: clock,
      method: 'POST',
      url,
      headers: [
        ['authorization', '•••• (20 chars)'],
        ['content-type', 'application/json'],
      ],
      body: b64(more.body ?? '{"model":"m","stream":true}'),
      truncated: false,
      encoding: null,
    },
    {
      type: 'flow.response',
      id,
      status: more.status ?? 200,
      headers: [['content-type', 'application/json']],
      body: b64('{"ok":true}'),
      truncated: false,
      encoding: null,
    },
    { type: 'flow.done', id, bytesUp: 120, bytesDown: 2000 },
  ];
}

/** A project with `count` watched sessions; each binds one port of the fake engine. */
async function watchedSessions(
  agents: Page,
  app: ElectronApplication,
  engine: ReturnType<typeof fakeEngine>,
  name: string,
  count: number,
) {
  await mockFolderPicker(app, createRepo(name));
  await agents.getByRole('button', { name: 'Projekt hinzufügen' }).click();
  await agents.getByRole('button', { name: new RegExp(`^${name} `) }).click();
  const watch = agents.getByRole('checkbox', { name: 'Verkehr beobachten' });
  // Checked once the agent bay stored it.
  await watch.click();
  await expect(watch).toBeChecked();
  for (let i = 0; i < count; i++) {
    const before = engine.listens().length;
    // One by one: two quick clicks count as a double click (ADR 0028).
    await agents.getByRole('button', { name: `Neue Session in ${name}` }).click();
    await expect.poll(() => engine.listens().length, { timeout: 30_000 }).toBe(before + 1);
  }
}

test('the proxy bay UI: filters, keyboard, detail tabs, live rows, pause, clear, 5 000 rows (ADR 0049, step 5)', async () => {
  const testInfo = test.info();
  test.setTimeout(240_000);
  const tmp = mkdtempSync(join(tmpdir(), 'hangar-e2e-proxy-ui-'));
  const engine = fakeEngine(tmp);
  const userData = mkdtempSync(join(tmpdir(), 'hangar-e2e-'));
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({
      bays: ['dev.hangar.agents', 'dev.hangar.proxy'],
      baySettings: { 'dev.hangar.proxy': { mitmdumpPath: engine.bin } },
    }),
  );
  writeFileSync(join(userData, 'view.json'), JSON.stringify({ selected: 'dev.hangar.agents' }));
  const { app, shell } = await launch({ userData, bayDirs: [repoBays], env: agentsEnv() });
  try {
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setBounds({ x: 0, y: 0, width: 1600, height: 1000 }),
    );
    const agents = await bayPage(app, 'agents/dist/ui');
    // Two sessions in shop, one in blog, one after the other: the ports bind in that order.
    await watchedSessions(agents, app, engine, 'shop', 2);
    await watchedSessions(agents, app, engine, 'blog', 1);
    const [s1, s2, s3] = engine.listens().map(Number) as [number, number, number];

    await shell.getByRole('button', { name: 'Proxy' }).click();
    const page = await bayPage(app, 'proxy/dist/ui');
    await expect(page.getByRole('status').first()).toHaveText(
      'Proxy-Engine: mitmproxy 12.3.1 · Läuft · 127.0.0.1 · 3 Ports',
    );
    await expect(
      page.getByText('Noch keine Anfragen. Nur Verkehr, der den Proxy nutzt'),
    ).toBeVisible();

    await engine.emit([
      ...done('a1', s1, 'https://api.anthropic.com/v1/messages?beta=true'),
      ...done('a2', s1, 'https://api.anthropic.com/api/event_logging/batch'),
      ...done('b1', s2, 'https://registry.npmjs.org/left-pad'),
      ...done('c1', s3, 'https://example.com/fail', { status: 500 }),
    ]);
    const table = page.getByRole('table', { name: 'Anfragen' });
    const rows = table.getByRole('button');
    await expect(rows).toHaveCount(4);

    // Project and session filter.
    const nav = page.getByRole('navigation', { name: 'Beobachtete Sessions' });
    const sessions = nav.locator('.session');
    await nav.getByRole('button', { name: /^shop / }).click();
    await expect(rows).toHaveText([
      'api.anthropic.com/v1/messages?beta=true',
      'api.anthropic.com/api/event_logging/batch',
      'registry.npmjs.org/left-pad',
    ]);
    await sessions.nth(2).click();
    await expect(rows).toHaveText(['registry.npmjs.org/left-pad']);
    await sessions.nth(0).click();
    await expect(rows).toHaveCount(4);
    await page.getByRole('button', { name: 'Telemetrie 1' }).click();
    await expect(rows).toHaveCount(3);
    await page.getByRole('button', { name: 'Telemetrie 1' }).click();
    await page.getByRole('searchbox', { name: 'Filter' }).fill('npmjs');
    await expect(rows).toHaveText(['registry.npmjs.org/left-pad']);
    await page.getByRole('searchbox', { name: 'Filter' }).fill('');

    // Collapse, kept across a reload of the view.
    await nav.getByRole('button', { name: 'Projekt shop einklappen' }).click();
    await expect(sessions).toHaveCount(2);
    await page.reload();
    await expect(nav.getByRole('button', { name: 'Projekt shop ausklappen' })).toBeVisible();
    await expect(sessions).toHaveCount(2);
    await nav.getByRole('button', { name: 'Projekt shop ausklappen' }).click();
    await expect(sessions).toHaveCount(4);
    await expect(sessions.nth(1)).toContainText(/\((arbeitet|inaktiv|fertig|wartet)/);

    // Keyboard: the selection moves, focus stays on the same row elements, Enter opens the detail.
    await rows.first().click();
    await expect(rows.first()).toBeFocused();
    const first = await rows.first().elementHandle();
    await page.keyboard.press('ArrowDown');
    await expect(rows.nth(1)).toBeFocused();
    await expect(table.getByRole('row', { selected: true })).toContainText('event_logging');
    await page.keyboard.press('ArrowUp');
    expect(await first!.evaluate((el) => el === document.activeElement)).toBe(true);
    await expect(page.getByRole('tabpanel')).toContainText('api.anthropic.com/v1/messages');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tabpanel')).toBeFocused();

    // Detail tabs (WAI-ARIA): arrows move, the panel is labelled by the active tab.
    const tab = (name: string) => page.getByRole('tab', { name });
    await tab('Übersicht').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab('Anfrage')).toBeFocused();
    await expect(tab('Anfrage')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Anfrage' })).toContainText(
      '"model": "m",\n  "stream": true',
    );
    await page.keyboard.press('End');
    await expect(page.getByRole('tabpanel', { name: 'Header' })).toContainText(
      '•••• (20 chars) geschwärzt',
    );
    await expect(page.getByText(/Bodies können Secrets enthalten/)).toBeVisible();

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      expect(await violations(page), `proxy (${colorScheme})`).toEqual([]);
    }

    // Keyboard walkthrough: Tab from the header to the detail; one stop per row list and tab list.
    await page.getByRole('button', { name: 'Pausieren' }).focus();
    const stops: string[] = [];
    for (let i = 0; i < 30; i++) {
      stops.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement;
          const name = el.getAttribute('aria-label') ?? el.textContent!.trim().slice(0, 40);
          return `${el.getAttribute('role') ?? el.tagName.toLowerCase()}: ${name}`;
        }),
      );
      await page.keyboard.press('Tab');
    }
    await testInfo.attach('tab-order.json', { body: JSON.stringify(stops, null, 2) });
    const order = stops.slice(0, stops.findIndex((s) => s.startsWith('tabpanel')) + 1);
    console.log(`proxy tab order: ${order.join(' | ')}`);
    expect(order.filter((s) => s.includes(', Status '))).toHaveLength(1);
    expect(order.filter((s) => s.startsWith('tab:'))).toEqual(['tab: Header']);
    expect(order.at(-1)).toBe(
      'tabpanel: ' + (await page.getByRole('tabpanel').textContent())!.trim().slice(0, 40),
    );

    // A live stream: the open row updates as events arrive.
    await engine.emit([
      {
        type: 'flow.request',
        id: 'live',
        port: s1,
        time: (clock = Math.max(clock + 0.0001, Date.now() / 1000 - 0.5)),
        method: 'POST',
        url: 'https://api.anthropic.com/v1/messages',
        headers: [],
        body: null,
        truncated: false,
        encoding: null,
      },
      {
        type: 'flow.response',
        id: 'live',
        status: 200,
        headers: [['content-type', 'text/event-stream']],
        body: null,
        truncated: false,
        encoding: null,
      },
      {
        type: 'stream.chunk',
        id: 'live',
        direction: 'down',
        data: b64('event: message_start\n\n'),
      },
    ]);
    const live = table.getByRole('row').filter({ hasText: 'läuft' });
    await expect(live).toHaveCount(1);
    await live.getByRole('button').click();
    await tab('Stream').click();
    await expect(page.getByRole('tabpanel', { name: 'Stream' })).toContainText(
      'event: message_start',
    );
    await engine.emit([
      { type: 'stream.chunk', id: 'live', direction: 'down', data: b64('event: message_stop\n\n') },
      { type: 'flow.done', id: 'live', bytesUp: 10, bytesDown: 44 },
    ]);
    await expect(page.getByRole('tabpanel', { name: 'Stream' })).toContainText(
      'event: message_stop',
    );
    await expect(live).toHaveCount(0);

    // Pause and resume: nothing recorded meanwhile, the pause row marks the gap.
    await page.getByRole('button', { name: 'Pausieren' }).click();
    await expect(page.getByRole('button', { name: 'Fortsetzen' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await engine.emit(done('p1', s1, 'https://during.pause.example/'));
    await page.getByRole('button', { name: 'Fortsetzen' }).click();
    await expect(table.getByText(/Pausiert .* nichts aufgezeichnet/)).toBeVisible();
    await expect(table.getByText('during.pause.example/')).toHaveCount(0);

    // Clear one session's rows.
    await sessions.nth(3).click();
    await page.getByRole('button', { name: /^Anfragen von .* leeren$/ }).click();
    // Only the pause row is left: it belongs to every session.
    await expect(rows).toHaveCount(0);
    await expect(table.getByText(/Pausiert/)).toBeVisible();
    await sessions.nth(0).click();
    await expect(table.getByText('example.com/fail')).toHaveCount(0);
    await expect(rows).toHaveCount(4);

    // 200 % zoom: one column, everything reachable without horizontal scrolling.
    const zoom = (factor: number) =>
      app.evaluate(({ webContents }, f) => {
        for (const w of webContents.getAllWebContents())
          if (w.getURL().includes('proxy/dist/ui')) w.setZoomFactor(f);
      }, factor);
    await zoom(2);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(900);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    for (const target of [
      page.getByRole('button', { name: 'Pausieren' }),
      nav.getByRole('button', { name: /^blog / }),
      page.getByRole('searchbox', { name: 'Filter' }),
      rows.first(),
      tab('Übersicht'),
    ]) {
      await target.scrollIntoViewIfNeeded();
      await expect(target).toBeInViewport();
    }
    expect(await violations(page), 'proxy at 200 %').toEqual([]);
    await zoom(1);

    // 5 000 rows: virtualized, followed to the newest, scrolled top to bottom in 2 s.
    const many: object[] = [];
    for (let i = 0; i < 5000; i++)
      many.push(...done(`m${i}`, s2, `https://registry.npmjs.org/p${i}`));
    await engine.emit(many);
    await expect(table).toHaveAttribute('aria-rowcount', '5001', { timeout: 30_000 });
    await expect(table.getByText('registry.npmjs.org/p4999')).toBeInViewport();
    expect(await table.locator('tbody tr').count()).toBeLessThan(200);
    // The virtual list counts on 28 px rows (ROW in App.tsx); CI once drew 29 px.
    expect(
      await rows.first().evaluate((el) => el.closest('tr')!.getBoundingClientRect().height),
    ).toBe(28);
    await page.getByRole('button', { name: 'Folgen' }).click();
    // Idle frames first: the runner's own frame time, for comparison.
    const idle = await page.evaluate(async () => {
      const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
      const times: number[] = [];
      for (let last = await frame(), start = last, now = last; now - start < 1000; last = now) {
        now = await frame();
        times.push(now - last);
      }
      return times;
    });
    expect(await page.evaluate(() => PerformanceObserver.supportedEntryTypes)).toContain(
      'longtask',
    );
    const { frames, longTasks } = await page.evaluate(async () => {
      const el = document.querySelector('.table-wrap')!;
      el.scrollTop = 0;
      const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
      await frame();
      await frame();
      const entries: PerformanceEntry[] = [];
      const observer = new PerformanceObserver((list) => entries.push(...list.getEntries()));
      observer.observe({ type: 'longtask', buffered: true });
      const times: number[] = [];
      const start = await frame();
      const max = el.scrollHeight - el.clientHeight;
      for (let last = start, now = start; now - start < 2000; last = now) {
        el.scrollTop = Math.min(1, (now - start) / 2000) * max;
        now = await frame();
        times.push(now - last);
      }
      el.scrollTop = el.scrollHeight;
      await frame();
      // A long task is reported once it ends: leave the rendering task of the last frame first.
      await new Promise((r) => setTimeout(r));
      entries.push(...observer.takeRecords());
      observer.disconnect();
      // Only tasks of the scroll: buffered entries from loading the rows do not count.
      const longTasks = entries
        .filter((e) => e.startTime >= start)
        .map((e) => ({ at: Math.round(e.startTime - start), duration: e.duration }));
      return { frames: times, longTasks };
    });
    await expect(table.getByText('registry.npmjs.org/p4999')).toBeInViewport();
    const p95Of = (times: number[]) =>
      times.toSorted((a, b) => a - b)[Math.floor(times.length * 0.95)]!;
    const p95 = p95Of(frames);
    const idleP95 = p95Of(idle);
    const longTaskMax = Math.max(0, ...longTasks.map((t) => t.duration));
    // Total Blocking Time: the part of each long task above 50 ms.
    const tbt = longTasks.reduce((sum, t) => sum + t.duration - 50, 0);
    await testInfo.attach('frame-times.json', {
      body: JSON.stringify({ p95, frames, idleP95, idle, longTasks, tbt }),
      contentType: 'application/json',
    });
    console.log(
      `proxy table scroll: ${frames.length} frames, p95 ${p95.toFixed(1)} ms; idle ${idle.length} frames, p95 ${idleP95.toFixed(1)} ms; long tasks ${longTasks.length}, max ${longTaskMax.toFixed(1)} ms, TBT ${tbt.toFixed(0)} ms`,
    );
    expect(frames.length).toBeGreaterThan(30);
    // Frame times follow the runner's cadence (60 or 30 Hz, even within one run) and long tasks
    // (TBT 0-220 ms on CI with the real list) do not separate a broken list either, so both are
    // only recorded; the row count in the DOM above is the regression guard.

    // Review finding 4: at the row limit a new flow replaces the oldest; Follow still shows it.
    await page.getByRole('button', { name: 'Folgen' }).click();
    await page.evaluate(() => (document.querySelector('.table-wrap')!.scrollTop = 0));
    await engine.emit(done('newest', s2, 'https://registry.npmjs.org/newest'));
    await expect(table.getByText('registry.npmjs.org/newest')).toBeInViewport();
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
