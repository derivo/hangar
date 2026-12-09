import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { FlowRow, ProxyApi, Row } from './api';
import type { ProxyState } from '../main/index';
import type { FlowDetail } from '../main/store';

const counters = (requests: number, classes: Record<string, number> = {}, errors = 0) => ({
  requests,
  bytesUp: requests * 1000,
  bytesDown: requests * 2000,
  errors,
  classes,
});

const session = (key: string, name: string, more: Record<string, unknown> = {}) => ({
  key,
  sessionId: key.split('/')[1]!,
  name,
  color: 'teal',
  status: 'working',
  agent: 'claude',
  ended: false,
  watchActive: true,
  staleCa: false,
  counters: counters(1, { 'model-api': 1 }),
  ...more,
});

const STATE: ProxyState = {
  engine: {
    state: 'running',
    version: '12.3.1',
    reason: null,
    listeners: 3,
  } as ProxyState['engine'],
  paused: false,
  settingErrors: [],
  missing: null,
  maxFlows: 5000,
  passThrough: [],
  projects: [
    {
      id: 'p1',
      name: 'shop',
      counters: counters(3, { 'model-api': 2, telemetry: 1 }, 1),
      sessions: [
        session('dev.hangar.agents/s1', 'Planung') as never,
        session('dev.hangar.agents/s2', 'Review', { status: 'done', agent: 'codex' }) as never,
      ],
    },
    {
      id: 'p2',
      name: 'blog',
      counters: counters(1, { other: 1 }),
      sessions: [session('dev.hangar.agents/s3', '3f2a9c1e', { ended: true }) as never],
    },
  ],
};

const flow = (id: string, sessionKey: string, more: Partial<FlowRow> = {}): FlowRow => ({
  id,
  session: sessionKey,
  time: new Date(2026, 11, 2, 11, 19, Number(id.replace(/\D/g, '')) % 60).toISOString(),
  method: 'POST',
  url: `https://api.example.com/${id}`,
  status: 200,
  class: 'model-api',
  bytesUp: 100,
  bytesDown: 200,
  durationMs: 84,
  state: 'done',
  error: null,
  ...more,
});

const ROWS: Row[] = [
  flow('f1', 'dev.hangar.agents/s1'),
  flow('f2', 'dev.hangar.agents/s2', { class: 'telemetry', url: 'https://t.example.com/log' }),
  flow('f3', 'dev.hangar.agents/s1', { status: 500 }),
  flow('f4', 'dev.hangar.agents/s3', { class: 'other', method: 'GET' }),
];

const detail = (id: string, more: Partial<FlowDetail> = {}): FlowDetail => ({
  ...flow(id, 'dev.hangar.agents/s1'),
  requestHeaders: [
    ['authorization', '•••• (20 chars)'],
    ['content-type', 'application/json'],
  ],
  responseHeaders: [['content-type', 'text/event-stream']],
  requestBody: { encoding: 'utf8', data: '{"model":"m","stream":true}' },
  responseBody: null,
  messages: [
    {
      time: '2026-12-02T10:19:13.610Z',
      direction: 'down',
      kind: 'sse',
      encoding: 'utf8',
      data: 'event: a',
    },
  ],
  truncated: { up: false, down: false },
  ...more,
});

function setup(state: ProxyState = STATE, rows: Row[] = ROWS) {
  const listeners: { state?: (s: ProxyState) => void; flows?: (r: FlowRow[]) => void } = {};
  const api = {
    state: vi.fn(async () => state),
    flows: vi.fn(async () => rows.slice()),
    get: vi.fn(async (id: string) => detail(id)),
    clear: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    export: vi.fn(async (_ids: string[]) => ({ log: { version: '1.2', entries: [] } })),
    passThrough: vi.fn(async (_a: { host: string; port: number; remove?: boolean }) => {}),
    renewCa: vi.fn(async () => {}),
    onState: (l: (s: ProxyState) => void) => ((listeners.state = l), () => {}),
    onStatus: () => () => {},
    onFlows: (l: (r: FlowRow[]) => void) => ((listeners.flows = l), () => {}),
  } satisfies ProxyApi;
  render(<App api={api} />);
  return {
    api,
    pushState: (s: ProxyState) => act(() => listeners.state!(s)),
    pushFlows: (r: FlowRow[]) => act(() => listeners.flows!(r)),
  };
}

const table = () => screen.getByRole('table', { name: 'Anfragen' });
const rowButtons = () => within(table()).queryAllByRole('button');
const urls = () => rowButtons().map((b) => b.textContent);

afterEach(() => localStorage.clear());

// jsdom has no modal dialogs.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

describe('proxy bay UI (roadmap step 5)', () => {
  it('shows the engine with version and ports, and the sessions with status as text', async () => {
    setup();
    expect(await screen.findByText('mitmproxy 12.3.1 · Läuft · 127.0.0.1 · 3 Ports')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Beobachtete Sessions' });
    const planung = within(nav).getByRole('button', { name: /Planung/ });
    expect(planung.textContent).toContain('(arbeitet)');
    expect(planung.textContent).toContain('Claude Code · 1 Anfrage · 3 kB');
    const ended = within(nav).getByRole('button', { name: /3f2a9c1e/ });
    expect(ended.textContent).toContain('beendet');
    expect(within(nav).getByRole('button', { name: /^Alle Sessions/ }).textContent).toContain(
      '4 Anfragen',
    );
  });

  it('filters by project and by session, and collapses a project across reloads', async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByText('api.example.com/f1');
    expect(urls()).toHaveLength(4);
    const nav = screen.getByRole('navigation', { name: 'Beobachtete Sessions' });
    await user.click(within(nav).getByRole('button', { name: /^shop/ }));
    expect(urls()).toEqual(['api.example.com/f1', 't.example.com/log', 'api.example.com/f3']);
    expect(within(nav).getByRole('button', { name: /^shop/ }).getAttribute('aria-current')).toBe(
      'true',
    );
    await user.click(within(nav).getByRole('button', { name: /Review/ }));
    expect(urls()).toEqual(['t.example.com/log']);
    await user.click(within(nav).getByRole('button', { name: /^Alle Sessions/ }));
    expect(urls()).toHaveLength(4);

    const toggle = within(nav).getByRole('button', { name: 'Projekt shop einklappen' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await user.click(toggle);
    expect(within(nav).queryByRole('button', { name: /Planung/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem('collapsed')!)).toEqual(['p1']);
  });

  it('remembers collapsed projects', async () => {
    localStorage.setItem('collapsed', '["p1"]');
    setup();
    const nav = await screen.findByRole('navigation', { name: 'Beobachtete Sessions' });
    expect(
      await within(nav).findByRole('button', { name: 'Projekt shop ausklappen' }),
    ).toBeTruthy();
    expect(within(nav).queryByRole('button', { name: /Planung/ })).toBeNull();
  });

  it('filters by text, class chips with counts, and errors only', async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByText('api.example.com/f1');
    const telemetry = screen.getByRole('button', { name: 'Telemetrie 1' });
    expect(telemetry.getAttribute('aria-pressed')).toBe('true');
    await user.click(telemetry);
    expect(telemetry.getAttribute('aria-pressed')).toBe('false');
    expect(urls()).not.toContain('t.example.com/log');
    await user.click(telemetry);
    await user.type(screen.getByRole('searchbox', { name: 'Filter' }), 'get');
    expect(urls()).toEqual(['api.example.com/f4']);
    await user.clear(screen.getByRole('searchbox', { name: 'Filter' }));
    await user.click(screen.getByRole('button', { name: 'Nur Fehler 1' }));
    expect(urls()).toEqual(['api.example.com/f3']);
  });

  it('moves the selection with the arrow keys, keeps focus on the same row elements, Enter opens the detail', async () => {
    const user = userEvent.setup();
    const { api } = setup();
    await screen.findByText('api.example.com/f1');
    const [first, second] = rowButtons();
    expect(first!.tabIndex).toBe(0);
    expect(second!.tabIndex).toBe(-1);
    await user.click(first!);
    expect(api.get).toHaveBeenLastCalledWith('f1');
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(second);
    expect(second!.tabIndex).toBe(0);
    expect(first!.tabIndex).toBe(-1);
    // The same element: the row list was not built again.
    expect(rowButtons()[0]).toBe(first);
    expect(second!.closest('tr')!.getAttribute('aria-selected')).toBe('true');
    expect(api.get).toHaveBeenLastCalledWith('f2');
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(first);
    await screen.findByRole('tabpanel');
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('tabpanel'));
  });

  it('shows the detail in WAI-ARIA tabs: JSON pretty-printed, redacted values marked, stream messages', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByText('api.example.com/f1'));
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Übersicht',
      'Anfrage',
      'Antwort',
      'Stream',
      'Header',
    ]);
    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0]!.id);
    expect(screen.getByText(/Bodies können Secrets enthalten/)).toBeTruthy();
    tabs[0]!.focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tabs[1]!.id);
    expect(screen.getByRole('tabpanel').textContent).toContain('"model": "m",\n  "stream": true');
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(tabs[4]);
    const redacted = screen.getByText('•••• (20 chars)');
    expect(redacted.closest('.redacted')!.textContent).toContain('geschwärzt');
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tabpanel').textContent).toContain('event: a');
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(tabs[0]);
  });

  it('renders untrusted flow content as text, never as HTML', async () => {
    const user = userEvent.setup();
    const evil = '<img src=x onerror="window.pwned=1">';
    const { api } = setup(STATE, [
      flow('f1', 'dev.hangar.agents/s1', { url: `https://h/${evil}` }),
    ]);
    api.get.mockResolvedValue(
      detail('f1', {
        url: `https://h/${evil}`,
        requestHeaders: [[evil, evil]],
        requestBody: { encoding: 'utf8', data: evil },
      }),
    );
    await user.click(await screen.findByText(`h/${evil}`));
    for (const tab of screen.getAllByRole('tab')) {
      await user.click(tab);
      expect(document.querySelector('img')).toBeNull();
    }
  });

  it('copies the request as curl with the stored headers', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    setup();
    await user.click(await screen.findByText('api.example.com/f1'));
    await user.click(await screen.findByRole('button', { name: /Als curl kopieren/ }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("-H 'authorization: •••• (20 chars)'"),
    );
  });

  it('copies the request as curl for cmd.exe on Windows (review finding 1)', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    try {
      setup();
      await user.click(await screen.findByText('api.example.com/f1'));
      await user.click(
        await screen.findByRole('button', { name: /Als curl für cmd\.exe kopieren/ }),
      );
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining('-H ^"authorization: ^•^•^•^• ^(20 chars^)^"'),
      );
    } finally {
      platform.mockRestore();
    }
  });

  it('adds live rows, updates open ones and follows the newest', async () => {
    const user = userEvent.setup();
    const { pushFlows } = setup();
    await screen.findByText('api.example.com/f1');
    pushFlows([
      flow('f9', 'dev.hangar.agents/s1', { state: 'open', status: null, durationMs: null }),
    ]);
    const live = screen.getByText('api.example.com/f9').closest('tr')!;
    expect(live.textContent).toContain('läuft');
    pushFlows([flow('f9', 'dev.hangar.agents/s1', { bytesDown: 5000 })]);
    expect(live.textContent).not.toContain('läuft');
    expect(live.textContent).toContain('5,1 kB');
    expect(urls()).toHaveLength(5);
    const follow = screen.getByRole('button', { name: 'Folgen' });
    expect(follow.getAttribute('aria-pressed')).toBe('true');
    await user.click(follow);
    expect(follow.getAttribute('aria-pressed')).toBe('false');
  });

  it('drops a shown detail once its flow is no longer stored (review 2026-12-06)', async () => {
    const user = userEvent.setup();
    const { api, pushFlows } = setup();
    await user.click(await screen.findByText('api.example.com/f1'));
    await screen.findByRole('button', { name: /curl/ });
    api.get.mockRejectedValueOnce(new Error('Unknown flow'));
    pushFlows([flow('f1', 'dev.hangar.agents/s1', { bytesDown: 300 })]);
    await screen.findByText('Diese Anfrage ist nicht mehr gespeichert.');
    expect(screen.queryByRole('button', { name: /curl/ })).toBeNull();
  });

  it('pauses and resumes, then shows the pause row; clear empties the scope', async () => {
    const user = userEvent.setup();
    const { api, pushState } = setup();
    await screen.findByText('api.example.com/f1');
    await user.click(screen.getByRole('button', { name: 'Pausieren' }));
    expect(api.pause).toHaveBeenCalledWith(true);
    pushState({ ...STATE, paused: true });
    const resume = screen.getByRole('button', { name: 'Fortsetzen' });
    expect(resume.getAttribute('aria-pressed')).toBe('true');
    api.flows.mockResolvedValueOnce([
      ...ROWS,
      { id: 'pause-1', state: 'paused', time: ROWS[3]!.time, until: ROWS[3]!.time },
    ]);
    await user.click(resume);
    expect(api.pause).toHaveBeenCalledWith(false);
    expect(await screen.findByText(/Pausiert .* nichts aufgezeichnet/)).toBeTruthy();

    const nav = screen.getByRole('navigation', { name: 'Beobachtete Sessions' });
    await user.click(within(nav).getByRole('button', { name: /Review/ }));
    api.flows.mockResolvedValueOnce(ROWS.filter((r) => r.id !== 'f2'));
    await user.click(screen.getByRole('button', { name: 'Anfragen von Review leeren' }));
    expect(api.clear).toHaveBeenCalledWith({ session: 'dev.hangar.agents/s2' });
    await user.click(within(nav).getByRole('button', { name: /^Alle Sessions/ }));
    expect(urls()).not.toContain('t.example.com/log');
  });

  it('names the empty states: no engine, no watched session, no flows yet', async () => {
    const empty = { ...STATE, projects: [] };
    const { pushState } = setup({ ...empty, missing: 'mitmdump not found' }, []);
    expect(
      await screen.findByText(/mitmproxy fehlt\. Installieren mit „uv tool install/),
    ).toBeTruthy();
    expect(screen.getByText(/Keine Proxy-Engine/)).toBeTruthy();
    pushState(empty);
    expect(screen.getByText(/Noch keine beobachtete Session/)).toBeTruthy();
    pushState(STATE);
    expect(
      screen.getByText('Noch keine Anfragen. Nur Verkehr, der den Proxy nutzt, wird gezeigt.'),
    ).toBeTruthy();
  });

  it('names invalid settings', async () => {
    setup({ ...STATE, settingErrors: ['rules: bad rule'] });
    expect(await screen.findByText('rules: bad rule')).toBeTruthy();
  });

  describe('after the review', () => {
    it('2: clearing drops the selection and the detail of a cleared flow', async () => {
      const user = userEvent.setup();
      const { api } = setup();
      await user.click(await screen.findByText('api.example.com/f1'));
      await screen.findByRole('tabpanel');
      api.flows.mockResolvedValueOnce([]);
      await user.click(screen.getByRole('button', { name: 'Leeren' }));
      expect(
        await screen.findByText('Eine Anfrage auswählen, um ihre Details zu sehen.'),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Als curl kopieren/ })).toBeNull();
    });

    it('3: arrows and Enter start from the focused row, also without a selection', async () => {
      const user = userEvent.setup();
      const { api } = setup();
      await screen.findByText('api.example.com/f1');
      const [first, second] = rowButtons();
      first!.focus();
      await user.keyboard('{ArrowDown}');
      expect(document.activeElement).toBe(second);
      expect(api.get).toHaveBeenLastCalledWith('f2');
      first!.focus();
      await user.keyboard('{Enter}');
      expect(api.get).toHaveBeenLastCalledWith('f1');
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tabpanel')));
    });

    it('5: loads the rows once the bay answers after a failed first try', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const api = {
          state: vi.fn().mockRejectedValueOnce(new Error('not connected')).mockResolvedValue(STATE),
          flows: vi.fn(async () => ROWS.slice()),
          get: vi.fn(),
          clear: vi.fn(),
          pause: vi.fn(),
          onState: () => () => {},
          onStatus: () => () => {},
          onFlows: () => () => {},
        } as unknown as ProxyApi;
        render(<App api={api} />);
        await act(() => vi.advanceTimersByTimeAsync(6000));
        expect(await screen.findByText('api.example.com/f1')).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
    });

    it('6: a snapshot that arrives late keeps the live rows that came meanwhile', async () => {
      let resolve!: (rows: Row[]) => void;
      const { api, pushFlows } = setup(STATE, []);
      // The first load (empty) is done; the second one (after Clear) is late.
      await screen.findByText(/Noch keine Anfragen/);
      api.flows.mockImplementationOnce(() => new Promise<Row[]>((r) => (resolve = r)));
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Leeren' }));
      pushFlows([flow('f9', 'dev.hangar.agents/s1')]);
      await act(async () => resolve([]));
      expect(screen.getByText('api.example.com/f9')).toBeTruthy();
    });

    it('6: an older snapshot that arrives after a newer one is dropped', async () => {
      const late: ((rows: Row[]) => void)[] = [];
      const { api, pushFlows } = setup(STATE, []);
      await screen.findByText(/Noch keine Anfragen/);
      api.flows.mockImplementation(() => new Promise<Row[]>((r) => late.push(r)));
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Leeren' }));
      await user.click(screen.getByRole('button', { name: 'Leeren' }));
      pushFlows([flow('f9', 'dev.hangar.agents/s1')]);
      await act(async () => late[1]!([]));
      await act(async () => late[0]!([]));
      expect(screen.getByText('api.example.com/f9')).toBeTruthy();
    });

    it('7: a flow that changes twice during a load stays one row', async () => {
      let resolve!: (rows: Row[]) => void;
      const { api, pushFlows } = setup(STATE, []);
      await screen.findByText(/Noch keine Anfragen/);
      api.flows.mockImplementationOnce(() => new Promise<Row[]>((r) => (resolve = r)));
      await userEvent.setup().click(screen.getByRole('button', { name: 'Leeren' }));
      pushFlows([flow('f9', 'dev.hangar.agents/s1', { state: 'open', status: null })]);
      pushFlows([flow('f9', 'dev.hangar.agents/s1')]);
      await act(async () => resolve([]));
      expect(screen.getAllByText('api.example.com/f9')).toHaveLength(1);
      expect(screen.getByText('api.example.com/f9').closest('tr')!.textContent).not.toContain(
        'läuft',
      );
    });

    it('8: Enter on a row whose detail is slow does not pull the focus after the arrows moved on', async () => {
      const user = userEvent.setup();
      const { api } = setup();
      await screen.findByText('api.example.com/f1');
      let slow!: (d: FlowDetail) => void;
      api.get.mockImplementationOnce(() => new Promise<FlowDetail>((r) => (slow = r)));
      const [first, second] = rowButtons();
      first!.focus();
      await user.keyboard('{Enter}');
      await user.keyboard('{ArrowDown}');
      await screen.findByRole('tabpanel');
      await act(async () => slow(detail('f1')));
      expect(document.activeElement).toBe(second);
      // Back on the first row: the old Enter does not count any more.
      await user.keyboard('{ArrowUp}');
      await screen.findByRole('tabpanel');
      expect(document.activeElement).toBe(first);
    });
  });
});

describe('export, pass-through, CA renewal (roadmap step 6)', () => {
  it('exports the shown rows or the selection as a HAR file after the bodies warning', async () => {
    const user = userEvent.setup();
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => (created.push(b), 'blob:har'));
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { api } = setup();
    await screen.findByText('api.example.com/f1');
    // Filtered to the session "Planung": the shown rows are f1 and f3.
    await user.click(screen.getByRole('button', { name: /Planung/ }));
    await user.click(screen.getByRole('button', { name: 'Als HAR exportieren' }));
    const dialog = screen.getByRole('dialog', { name: 'Als HAR exportieren' });
    expect(
      within(dialog).getByText(/Bodies sind nicht geschwärzt und können Secrets enthalten/),
    ).toBeTruthy();
    const shown = within(dialog).getByRole('radio', { name: 'Gezeigte Anfragen (2)' });
    expect((shown as HTMLInputElement).checked).toBe(true);
    // Nothing selected: the selection cannot be chosen.
    expect(
      (within(dialog).getByRole('radio', { name: 'Ausgewählte Anfrage' }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'HAR speichern' }));
    expect(api.export).toHaveBeenCalledWith(['f1', 'f3']);
    await waitFor(() => expect(click).toHaveBeenCalled());
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toMatch(/^hangar-proxy-.*\.har$/);
    expect(JSON.parse(await created[0]!.text())).toEqual({ log: { version: '1.2', entries: [] } });
    expect(screen.queryByRole('dialog')).toBeNull();

    // The selection, and Escape closes without exporting.
    await user.click(screen.getByText('api.example.com/f3'));
    await user.click(screen.getByRole('button', { name: 'Als HAR exportieren' }));
    await user.click(screen.getByRole('radio', { name: 'Ausgewählte Anfrage' }));
    await user.click(screen.getByRole('button', { name: 'HAR speichern' }));
    expect(api.export).toHaveBeenLastCalledWith(['f3']);
    await user.click(screen.getByRole('button', { name: 'Als HAR exportieren' }));
    await user.click(screen.getByRole('radio', { name: /Gezeigte Anfragen/ }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.export).toHaveBeenCalledTimes(2);
    click.mockRestore();
  });

  it('offers "Pass through this host" on a failed TLS connection, and lists passed hosts to remove', async () => {
    const user = userEvent.setup();
    const failed = flow('t9', 'dev.hangar.agents/s1', {
      method: 'CONNECT',
      url: 'pinned.invalid:8443',
      status: null,
      state: 'failed',
      error: 'certificate unknown',
    });
    const { api, pushState } = setup(STATE, [...ROWS, failed]);
    api.get.mockImplementation(async (id: string) =>
      id === 't9'
        ? {
            ...detail('t9'),
            ...failed,
            requestHeaders: [],
            responseHeaders: [],
            requestBody: null,
            messages: [],
          }
        : detail(id),
    );
    await user.click(await screen.findByText('api.example.com/f1'));
    await screen.findByRole('tabpanel');
    expect(screen.queryByRole('button', { name: /Host durchreichen/ })).toBeNull();
    await user.click(screen.getByText('pinned.invalid:8443'));
    const pass = await screen.findByRole('button', {
      name: 'Host durchreichen: pinned.invalid:8443',
    });
    expect(pass.getAttribute('aria-describedby')).toBe('pass-hint');
    expect(screen.getByText(/ab der nächsten Verbindung ohne Mitlesen/)).toBeTruthy();
    await user.click(pass);
    expect(api.passThrough).toHaveBeenCalledWith({ host: 'pinned.invalid', port: 8443 });
    pushState({ ...STATE, passThrough: ['pinned.invalid:8443', '::1:9'] });
    const list = screen.getByRole('list', { name: 'Durchgereichte Hosts' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((l) => l.textContent),
    ).toEqual([expect.stringContaining('pinned.invalid:8443'), expect.stringContaining('::1:9')]);
    await user.click(within(list).getByRole('button', { name: 'Nicht mehr durchreichen: ::1:9' }));
    expect(api.passThrough).toHaveBeenLastCalledWith({ host: '::1', port: 9, remove: true });
  });

  it('renews the CA after a confirmation and names sessions that must restart', async () => {
    const user = userEvent.setup();
    const { api, pushState } = setup();
    await screen.findByText('api.example.com/f1');
    await user.click(screen.getByRole('button', { name: 'CA erneuern' }));
    const dialog = screen.getByRole('dialog', { name: 'Proxy-CA erneuern' });
    expect(
      within(dialog).getByText(/laufende beobachtete Shells vertrauen ihr nicht/),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(api.renewCa).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'CA erneuern' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'CA erneuern' }),
    );
    expect(api.renewCa).toHaveBeenCalledTimes(1);
    const [shop] = STATE.projects;
    pushState({
      ...STATE,
      projects: [
        { ...shop!, sessions: [{ ...shop!.sessions[0]!, staleCa: true }, shop!.sessions[1]!] },
        STATE.projects[1]!,
      ],
    });
    const nav = screen.getByRole('navigation', { name: 'Beobachtete Sessions' });
    expect(within(nav).getByRole('button', { name: /Planung/ }).textContent).toContain(
      'neu starten, um der neuen CA zu vertrauen',
    );
    expect(within(nav).getByRole('button', { name: /Review/ }).textContent).not.toContain(
      'neu starten',
    );
  });
});
