import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { isMarker, type FlowRow, type ProxyApi, type Row } from './api';
import { Detail } from './Detail';
import { Dialog } from './Dialog';
import { bytes, clock, duration, hostPath } from './format';
import { t } from './messages';
import type { ProxyState, SessionState } from '../main/index';
import type { Counters } from '../main/store';

/** Height of a table row in CSS pixels; `styles.css` sets the same (`--row`). */
const ROW = 28;
/** Rows rendered above and below the visible ones. */
const OVERSCAN = 10;
/** Without a measured height (first render, tests): rows rendered. */
const FALLBACK_ROWS = 40;
const CLASSES = ['model-api', 'telemetry', 'mcp', 'packages', 'other'];
const COLLAPSED = 'collapsed';

type Scope =
  { kind: 'all' } | { kind: 'project'; id: string | null } | { kind: 'session'; key: string };
type Project = ProxyState['projects'][number];

const isError = (r: FlowRow) => r.state === 'failed' || (r.status ?? 0) >= 400;
const total = (c: Counters) => bytes(c.bytesUp + c.bytesDown, t.locale);
const sum = (all: Counters[]): Counters => {
  const c: Counters = { requests: 0, bytesUp: 0, bytesDown: 0, errors: 0, classes: {} };
  for (const x of all) {
    c.requests += x.requests;
    c.bytesUp += x.bytesUp;
    c.bytesDown += x.bytesDown;
    c.errors += x.errors;
    for (const [k, n] of Object.entries(x.classes)) c.classes[k] = (c.classes[k] ?? 0) + n;
  }
  return c;
};
const tabColor = (color: string | null | undefined) =>
  color ? `var(--hangar-color-tab-${color})` : 'transparent';

function readCollapsed(): string[] {
  try {
    return JSON.parse(localStorage.getItem(COLLAPSED) ?? '[]') as string[];
  } catch {
    return [];
  }
}

/** Hands `data` to the browser as a `.har` download; Electron asks where to save it. */
function download(data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = `hangar-proxy-${new Date().toISOString().replace(/[:.]/g, '-')}.har`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Adds new rows and replaces changed ones, oldest first, at most `max`. */
function merge(prev: Row[], batch: FlowRow[], max: number): Row[] {
  const index = new Map(prev.map((r, i) => [r.id, i]));
  const next = prev.slice();
  let added = false;
  for (const r of batch) {
    const i = index.get(r.id);
    if (i === undefined) {
      // A later change of the same flow in this batch replaces it.
      index.set(r.id, next.length);
      next.push(r);
      added = true;
    } else next[i] = r;
  }
  if (added) next.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  return next.length > max ? next.slice(next.length - max) : next;
}

export function App({ api }: { api: ProxyApi }) {
  const [state, setState] = useState<ProxyState>();
  const [rows, setRows] = useState<Row[]>([]);
  const [scope, setScope] = useState<Scope>({ kind: 'all' });
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [text, setText] = useState('');
  const [hidden, setHidden] = useState<string[]>([]);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [follow, setFollow] = useState(true);
  const [selected, setSelected] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  /** Enter on a row: the detail panel takes the focus once that flow is shown. */
  const [opened, setOpened] = useState<{ id: string }>();
  const [dialog, setDialog] = useState<'export' | 'renew'>();
  const [which, setWhich] = useState<'shown' | 'selected'>('shown');
  const selectedRef = useRef(selected);
  const maxRef = useRef(5000);
  useEffect(() => {
    selectedRef.current = selected;
    if (state) maxRef.current = state.maxFlows;
  }, [selected, state]);

  /** Live rows that arrive while a snapshot is on its way: merged over it. */
  const pending = useRef<FlowRow[] | null>(null);
  /** Only the newest snapshot counts. */
  const loads = useRef(0);
  const reload = useCallback(() => {
    const load = ++loads.current;
    pending.current = [];
    return api.flows(maxRef.current).then((snapshot) => {
      if (load !== loads.current) return;
      const live = pending.current ?? [];
      pending.current = null;
      const next = merge(snapshot, live, maxRef.current);
      setRows(next);
      // A selected flow that is gone (cleared, evicted) leaves the detail.
      setSelected((id) => (id && next.some((r) => r.id === id) ? id : undefined));
    });
  }, [api]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let loaded = false;
    // With a local server the bay may not be connected yet: ask again until it answers, then
    // load the rows once. Session status comes with `state` (asked at most every 5 s per
    // session in the main part).
    const ask = () =>
      api
        .state()
        .then((s) => {
          setState(s);
          maxRef.current = s.maxFlows;
          if (loaded) return;
          loaded = true;
          return reload();
        })
        .catch(() => {})
        .finally(() => stopped || (timer = setTimeout(ask, 5000)));
    void ask();
    const offs = [
      api.onState(setState),
      api.onStatus((engine) => setState((s) => s && { ...s, engine })),
      api.onFlows((batch) => {
        pending.current?.push(...batch);
        setRows((prev) => merge(prev, batch, maxRef.current));
        if (batch.some((r) => r.id === selectedRef.current)) setRefresh((n) => n + 1);
      }),
    ];
    return () => {
      stopped = true;
      clearTimeout(timer);
      for (const off of offs) off();
    };
  }, [api, reload]);

  const sessions = useMemo(() => {
    const map = new Map<string, SessionState & { group: string | null }>();
    for (const p of state?.projects ?? [])
      for (const s of p.sessions) map.set(s.key, { ...s, group: p.id });
    return map;
  }, [state]);

  const visible = useMemo(() => {
    const q = text.trim().toLowerCase();
    return rows.filter((r) => {
      if (isMarker(r)) return true;
      if (scope.kind === 'session' && r.session !== scope.key) return false;
      if (scope.kind === 'project' && (sessions.get(r.session)?.group ?? null) !== scope.id)
        return false;
      return (
        !hidden.includes(r.class) &&
        (!errorsOnly || isError(r)) &&
        (!q || `${r.method} ${r.url}`.toLowerCase().includes(q))
      );
    });
  }, [rows, scope, sessions, text, hidden, errorsOnly]);

  const projects = state?.projects ?? [];
  const scopeCounters =
    scope.kind === 'session'
      ? sessions.get(scope.key)?.counters
      : scope.kind === 'project'
        ? projects.find((p) => p.id === scope.id)?.counters
        : sum(projects.map((p) => p.counters));
  const scopeName =
    scope.kind === 'session'
      ? sessions.get(scope.key)?.name
      : scope.kind === 'project'
        ? (projects.find((p) => p.id === scope.id)?.name ?? t.noProject)
        : undefined;

  const toggleCollapsed = (id: string) => {
    const next = collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id];
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED, JSON.stringify(next));
    } catch {
      // Not stored: it holds until the view reloads.
    }
  };

  const clear = async () => {
    if (scope.kind === 'session') await api.clear({ session: scope.key });
    else if (scope.kind === 'project' && scope.id !== null) await api.clear({ project: scope.id });
    else if (scope.kind === 'project') {
      // Sessions without a known project: one by one (no project id to name).
      const group = projects.find((p) => p.id === null)?.sessions ?? [];
      for (const s of group) await api.clear({ session: s.key });
    } else await api.clear({});
    await reload();
  };
  const pause = async () => {
    const on = !state?.paused;
    await api.pause(on);
    // The pause row exists only after the resume.
    if (!on) await reload();
  };

  const classes = [
    ...CLASSES,
    ...Object.keys(scopeCounters?.classes ?? {}).filter((c) => !CLASSES.includes(c)),
  ];
  const engine = state?.engine;
  const engineText = engine
    ? [
        engine.version && t.version(engine.version),
        t.states[engine.state],
        engine.state === 'running' && '127.0.0.1',
        engine.state === 'running' && t.ports(engine.listeners),
        engine.reason,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  let empty: React.ReactNode = null;
  if (state?.missing)
    empty = (
      <>
        <p>{t.noEngine}</p>
        <p>{t.install}</p>
      </>
    );
  else if (state && !projects.length) empty = <p>{t.noSession}</p>;
  else if (state && !rows.length) empty = <p>{t.noFlows}</p>;
  else if (rows.length && !visible.length) empty = <p>{t.noMatch}</p>;

  return (
    <div className="bay">
      <header className="header">
        <h1>{t.title}</h1>
        <p className="engine" role="status">
          <span className={`light engine-${engine?.state ?? 'stopped'}`} aria-hidden="true" />
          <span className="sr">{t.engine}: </span>
          <span>{engineText}</span>
        </p>
        <span className="spacer" />
        <button
          className="btn"
          type="button"
          aria-pressed={state?.paused === true}
          disabled={!state}
          onClick={() => void pause()}
        >
          {state?.paused ? t.resume : t.pause}
        </button>
        <button
          className="btn"
          type="button"
          aria-label={scopeName ? t.clearScope(scopeName) : undefined}
          disabled={!state}
          onClick={(e) => e.detail < 2 && void clear()}
        >
          {t.clear}
        </button>
        <button
          className="btn"
          type="button"
          disabled={!state}
          onClick={() => {
            setWhich('shown');
            setDialog('export');
          }}
        >
          {t.exportHar}
        </button>
        <button className="btn" type="button" disabled={!state} onClick={() => setDialog('renew')}>
          {t.renewCa}
        </button>
      </header>
      {dialog === 'export' && (
        <Dialog title={t.exportHar} onClose={() => setDialog(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const ids =
                which === 'selected' && selected
                  ? [selected]
                  : visible.filter((r) => !isMarker(r)).map((r) => r.id);
              setDialog(undefined);
              void api.export(ids).then(download);
            }}
          >
            <p className="body-warning">{t.exportWarning}</p>
            <fieldset>
              <legend>{t.exportWhich}</legend>
              <label>
                <input
                  type="radio"
                  name="which"
                  checked={which === 'shown'}
                  onChange={() => setWhich('shown')}
                />{' '}
                {t.exportShown(visible.filter((r) => !isMarker(r)).length)}
              </label>
              <label>
                <input
                  type="radio"
                  name="which"
                  checked={which === 'selected'}
                  disabled={!selected}
                  onChange={() => setWhich('selected')}
                />{' '}
                {t.exportSelected}
              </label>
            </fieldset>
            <div className="actions">
              <button className="btn" type="button" onClick={() => setDialog(undefined)}>
                {t.cancel}
              </button>
              <button className="btn primary" type="submit">
                {t.exportSave}
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {dialog === 'renew' && (
        <Dialog title={t.renewTitle} onClose={() => setDialog(undefined)}>
          <p>{t.renewText}</p>
          <div className="actions">
            <button className="btn" type="button" onClick={() => setDialog(undefined)}>
              {t.cancel}
            </button>
            <button
              className="btn primary"
              type="button"
              onClick={() => {
                setDialog(undefined);
                void api.renewCa();
              }}
            >
              {t.renewCa}
            </button>
          </div>
        </Dialog>
      )}
      {!!state?.settingErrors.length && (
        <ul className="hint">
          {state.settingErrors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="layout">
        <nav className="sessions" aria-label={t.sessions}>
          <h2>{t.sessions}</h2>
          <button
            className="session"
            type="button"
            aria-current={scope.kind === 'all' ? 'true' : undefined}
            onClick={() => setScope({ kind: 'all' })}
          >
            <span className="light" aria-hidden="true" />
            <span>{t.allSessions}</span>{' '}
            <small>
              {t.counts(
                sum(projects.map((p) => p.counters)).requests,
                total(sum(projects.map((p) => p.counters))),
              )}
            </small>
          </button>
          {projects.map((p) => (
            <ProjectGroup
              key={p.id ?? 'null'}
              project={p}
              scope={scope}
              open={!collapsed.includes(p.id ?? 'null')}
              onToggle={() => toggleCollapsed(p.id ?? 'null')}
              onScope={setScope}
            />
          ))}
          {!!state?.passThrough.length && (
            <>
              <h2 id="passed-hosts">{t.passedHosts}</h2>
              <ul className="passed" aria-labelledby="passed-hosts">
                {state.passThrough.map((h) => (
                  <li key={h}>
                    <span>{h}</span>{' '}
                    <button
                      className="btn"
                      type="button"
                      aria-label={`${t.unpass}: ${h}`}
                      onClick={() => {
                        const at = h.lastIndexOf(':');
                        void api.passThrough({
                          host: h.slice(0, at),
                          port: Number(h.slice(at + 1)),
                          remove: true,
                        });
                      }}
                    >
                      {t.unpass}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </nav>
        <section className="main" aria-label={t.requests}>
          <div className="filters">
            <label className="muted" htmlFor="q">
              {t.filter}
            </label>
            <input
              id="q"
              type="search"
              placeholder={t.filterPlaceholder}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {classes.map((c) => (
              <button
                key={c}
                className="chip"
                type="button"
                aria-pressed={!hidden.includes(c)}
                onClick={() =>
                  setHidden((h) => (h.includes(c) ? h.filter((x) => x !== c) : [...h, c]))
                }
              >
                {t.classes[c] ?? c} <span className="n">{scopeCounters?.classes[c] ?? 0}</span>
              </button>
            ))}
            <button
              className="chip"
              type="button"
              aria-pressed={errorsOnly}
              onClick={() => setErrorsOnly((x) => !x)}
            >
              {t.errorsOnly} <span className="n">{scopeCounters?.errors ?? 0}</span>
            </button>
            <button
              className="btn"
              type="button"
              aria-pressed={follow}
              onClick={() => setFollow((x) => !x)}
            >
              {t.follow}
            </button>
          </div>
          {empty ? (
            <div className="empty">{empty}</div>
          ) : (
            <FlowTable
              rows={visible}
              sessions={sessions}
              selected={selected}
              follow={follow}
              onSelect={setSelected}
              onOpen={(id) => setOpened({ id })}
            />
          )}
          <Detail
            api={api}
            id={selected}
            refresh={refresh}
            opened={opened}
            session={(() => {
              const row = rows.find((r) => r.id === selected);
              return row && !isMarker(row)
                ? (sessions.get(row.session)?.name ?? row.session)
                : undefined;
            })()}
          />
        </section>
      </div>
    </div>
  );
}

function ProjectGroup({
  project: p,
  scope,
  open,
  onToggle,
  onScope,
}: {
  project: Project;
  scope: Scope;
  open: boolean;
  onToggle: () => void;
  onScope: (s: Scope) => void;
}) {
  const name = p.name ?? t.noProject;
  const id = `project-${p.id ?? 'none'}`;
  return (
    <div className="project">
      <div className="project-head">
        <button
          className="toggle"
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-label={open ? t.collapse(name) : t.expand(name)}
          onClick={onToggle}
        >
          ▾
        </button>
        <button
          className="project-name"
          type="button"
          aria-current={scope.kind === 'project' && scope.id === p.id ? 'true' : undefined}
          onClick={() => onScope({ kind: 'project', id: p.id })}
        >
          <span>{name}</span> <small>{t.counts(p.counters.requests, total(p.counters))}</small>
        </button>
      </div>
      {open && (
        <div className="project-sessions" id={id}>
          {p.sessions.map((s) => {
            const status = s.status ?? 'idle';
            const label = s.ended ? t.ended : (t.status[status] ?? status);
            const agent = s.agent ? (t.agents[s.agent] ?? s.agent) : undefined;
            return (
              <button
                key={s.key}
                className={`session${s.ended ? ' ended' : ''}`}
                type="button"
                style={{ '--tab': tabColor(s.color) } as React.CSSProperties}
                aria-current={scope.kind === 'session' && scope.key === s.key ? 'true' : undefined}
                onClick={() => onScope({ kind: 'session', key: s.key })}
              >
                <span className={`light status-${s.ended ? 'idle' : status}`} aria-hidden="true" />
                <span>
                  {s.name ?? s.sessionId.slice(0, 8)}
                  <span className="sr"> ({label})</span>
                </span>{' '}
                <small>
                  {[
                    s.ended && t.ended,
                    s.staleCa && t.staleCa,
                    agent,
                    t.counts(s.counters.requests, total(s.counters)),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

type SessionMap = Map<string, SessionState & { group: string | null }>;

function FlowTable({
  rows,
  sessions,
  selected,
  follow,
  onSelect,
  onOpen,
}: {
  rows: Row[];
  sessions: SessionMap;
  selected: string | undefined;
  follow: boolean;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const focusNext = useRef<string>(undefined);
  const measure = () => {
    const el = wrap.current;
    if (el) setView({ top: el.scrollTop, height: el.clientHeight });
  };
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const newest = rows[rows.length - 1]?.id;
  // Follow: the newest row (last) stays in view when rows arrive.
  useLayoutEffect(() => {
    const el = wrap.current;
    if (follow && el) {
      el.scrollTop = el.scrollHeight;
      setView({ top: el.scrollTop, height: el.clientHeight });
    }
  }, [follow, newest]);
  useLayoutEffect(() => {
    const id = focusNext.current;
    if (id === undefined) return;
    focusNext.current = undefined;
    body.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
  });

  const count = view.height ? Math.ceil(view.height / ROW) : FALLBACK_ROWS;
  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(rows.length, first + count + 2 * OVERSCAN);
  const shown = rows.slice(first, last);
  const tabbable = shown.some((r) => r.id === selected)
    ? selected
    : shown.find((r) => !isMarker(r))?.id;

  // Stable, so rows that stay rendered are not rendered again while scrolling.
  const select = useCallback(
    (id: string) => {
      focusNext.current = id;
      onSelect(id);
    },
    [onSelect],
  );
  const keyDown = (e: KeyboardEvent) => {
    // The focused row: after scrolling it can be another than the selected one.
    const current = (e.target as HTMLElement).dataset.id ?? selected;
    const index = rows.findIndex((r) => r.id === current);
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!current) return;
      onSelect(current);
      onOpen(current);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const step = e.key === 'ArrowDown' ? 1 : -1;
    let i = index + step;
    while (rows[i] && isMarker(rows[i]!)) i += step;
    const next = rows[i];
    if (!next) return;
    const el = wrap.current;
    if (el && el.clientHeight) {
      // The sticky header covers one row at the top.
      const top = i * ROW;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + 2 * ROW > el.scrollTop + el.clientHeight)
        el.scrollTop = top + 2 * ROW - el.clientHeight;
      setView({ top: el.scrollTop, height: el.clientHeight });
    }
    select(next.id);
  };

  return (
    <div className="table-wrap" ref={wrap} onScroll={measure}>
      <table aria-label={t.table} aria-rowcount={rows.length + 1}>
        <thead>
          <tr aria-rowindex={1}>
            <th scope="col">{t.columns.time}</th>
            <th scope="col">{t.columns.session}</th>
            <th scope="col">{t.columns.method}</th>
            <th scope="col">{t.columns.url}</th>
            <th scope="col">{t.columns.status}</th>
            <th scope="col">{t.columns.cls}</th>
            <th scope="col" className="num">
              {t.columns.size}
            </th>
            <th scope="col" className="num">
              {t.columns.duration}
            </th>
          </tr>
        </thead>
        <tbody ref={body} onKeyDown={keyDown}>
          {first > 0 && (
            <tr className="spacer-row" aria-hidden="true" style={{ height: first * ROW }} />
          )}
          {shown.map((r, i) =>
            isMarker(r) ? (
              <tr key={r.id} className="marker" aria-rowindex={first + i + 2}>
                <td colSpan={8}>
                  <span className="cell">{t.paused(clock(r.time), clock(r.until))}</span>
                </td>
              </tr>
            ) : (
              <FlowRowView
                key={r.id}
                row={r}
                index={first + i + 2}
                session={sessions.get(r.session)}
                selected={r.id === selected}
                tabbable={r.id === tabbable}
                onSelect={select}
              />
            ),
          )}
          {last < rows.length && (
            <tr
              className="spacer-row"
              aria-hidden="true"
              style={{ height: (rows.length - last) * ROW }}
            />
          )}
        </tbody>
      </table>
    </div>
  );
}

const FlowRowView = memo(function FlowRowView({
  row: r,
  index,
  session,
  selected,
  tabbable,
  onSelect,
}: {
  row: FlowRow;
  index: number;
  session: SessionState | undefined;
  selected: boolean;
  tabbable: boolean;
  onSelect: (id: string) => void;
}) {
  const cls = t.classes[r.class] ?? r.class;
  const status = r.state === 'tunnel' ? t.tunnel : String(r.status ?? '–');
  return (
    <tr aria-selected={selected} aria-rowindex={index} onClick={() => onSelect(r.id)}>
      <td>
        <span className="cell">{clock(r.time)}</span>
      </td>
      <td>
        <span className="cell">
          <span
            className="tab-stripe"
            style={{ '--tab': tabColor(session?.color) } as React.CSSProperties}
          />
          {session?.name ?? r.session}
        </span>
      </td>
      <td>
        <span className="cell">{r.method}</span>
      </td>
      <td>
        <button
          type="button"
          className="row-open"
          data-id={r.id}
          tabIndex={tabbable ? 0 : -1}
          aria-label={t.rowLabel(r.method, hostPath(r.url), status, cls)}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(r.id);
          }}
        >
          {hostPath(r.url)}
        </button>
      </td>
      <td>
        <span className="cell">
          {r.state === 'open' ? (
            <span className="live">
              {r.status ?? '…'} ● <span className="sr">{t.live}</span>
            </span>
          ) : isError(r) ? (
            <span className="status-err">
              {status} ✕ <span className="sr">{t.failed}</span>
            </span>
          ) : (
            status
          )}
        </span>
      </td>
      <td>
        <span className="cell">
          <span className={`cls${r.class === 'model-api' ? ' api' : ''}`}>{cls}</span>
        </span>
      </td>
      <td className="num">
        <span className="cell">{bytes(r.bytesUp + r.bytesDown, t.locale)}</span>
      </td>
      <td className="num">
        <span className="cell">
          {r.durationMs === null ? t.open : duration(r.durationMs, t.locale)}
        </span>
      </td>
    </tr>
  );
});
