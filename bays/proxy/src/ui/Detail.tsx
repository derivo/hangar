import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ProxyApi } from './api';
import { bytes, clock, curl, duration, pretty, splitRedacted } from './format';
import { t } from './messages';
import type { Data, FlowDetail } from '../main/store';

const TABS = ['overview', 'request', 'response', 'stream', 'headers'] as const;
type Tab = (typeof TABS)[number];

/** A text with the addon's masks marked as redacted. Text only: flows are untrusted. */
function Marked({ text }: { text: string }) {
  return (
    <>
      {splitRedacted(text).map((p, i) =>
        p.redacted ? (
          <span key={i} className="redacted">
            <span>{p.text}</span> <span className="tag">{t.redacted}</span>
          </span>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

function Body({ body, truncated }: { body: Data | null; truncated: boolean }) {
  return (
    <>
      {!body ? (
        <p className="muted">{t.noBody}</p>
      ) : (
        <>
          {body.encoding === 'base64' && <p className="muted">{t.binary}</p>}
          <pre>{pretty(body)}</pre>
        </>
      )}
      {truncated && <p className="muted">{t.truncated}</p>}
    </>
  );
}

function Headers({ headers }: { headers: [string, string][] }) {
  return (
    <dl>
      {headers.map(([k, v], i) => (
        <div key={i} className="pair">
          <dt>{k}</dt>
          <dd>
            <Marked text={v} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Detail({
  api,
  id,
  refresh,
  opened,
  session,
}: {
  api: ProxyApi;
  id: string | undefined;
  refresh: number;
  /** Enter in the table: the panel takes the focus once that flow is shown. */
  opened: { id: string } | undefined;
  /** Name of the selected flow's session. */
  session: string | undefined;
}) {
  const [flow, setFlow] = useState<FlowDetail>();
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const [copied, setCopied] = useState<string>();
  const [passed, setPassed] = useState<string>();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const handled = useRef(opened);

  useEffect(() => {
    if (!id) return;
    let current = true;
    api.get(id).then(
      (f) => {
        if (!current) return;
        setFlow(f);
        setMissing(false);
      },
      () => current && setMissing(true),
    );
    return () => void (current = false);
  }, [api, id, refresh]);

  const choose = (i: number) => {
    const next = TABS[(i + TABS.length) % TABS.length]!;
    setTab(next);
    tabs.current[TABS.indexOf(next)]?.focus();
  };
  const keyDown = (e: KeyboardEvent, i: number) => {
    const to =
      e.key === 'ArrowRight'
        ? i + 1
        : e.key === 'ArrowLeft'
          ? i - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? TABS.length - 1
              : undefined;
    if (to === undefined) return;
    e.preventDefault();
    choose(to);
  };
  const copy = async (f: FlowDetail) => {
    await navigator.clipboard.writeText(curl(f));
    setCopied(f.id);
  };

  const shown = id && flow?.id === id && !missing ? flow : undefined;
  useEffect(() => {
    if (!opened || handled.current === opened) return;
    // The selection moved on before the detail came: the request is dropped.
    if (id !== opened.id) handled.current = opened;
    if (!shown || handled.current === opened) return;
    handled.current = opened;
    document.getElementById('flow-panel')?.focus();
  });
  return (
    <section className="detail" aria-label={t.detail}>
      {!id || (!shown && !missing) ? (
        <p className="muted empty">{t.noSelection}</p>
      ) : !shown ? (
        <p className="muted empty">{t.unknownFlow}</p>
      ) : (
        <>
          <div className="detail-head">
            <strong>
              {shown.method} <Marked text={shown.url} />
            </strong>
            <span className="spacer" />
            <button
              className="btn"
              type="button"
              aria-describedby="body-warning"
              onClick={() => void copy(shown)}
            >
              {navigator.platform.startsWith('Win') ? t.copyCurlCmd : t.copyCurl}
            </button>
            <span role="status" className="muted">
              {copied === id && t.copied}
              {passed === id && t.passed}
            </span>
          </div>
          {shown.method === 'CONNECT' && shown.state === 'failed' && (
            <div className="detail-head">
              <button
                className="btn"
                type="button"
                aria-describedby="pass-hint"
                onClick={() => {
                  const at = shown.url.lastIndexOf(':');
                  void api
                    .passThrough({
                      host: shown.url.slice(0, at),
                      port: Number(shown.url.slice(at + 1)),
                    })
                    .then(() => setPassed(shown.id));
                }}
              >
                {t.passThrough(shown.url)}
              </button>
              <p className="muted" id="pass-hint">
                {t.passHint}
              </p>
            </div>
          )}
          <p className="body-warning" id="body-warning">
            {t.bodyWarning}
          </p>
          <div role="tablist" aria-label={t.view}>
            {TABS.map((name, i) => (
              <button
                key={name}
                ref={(el) => void (tabs.current[i] = el)}
                role="tab"
                type="button"
                id={`tab-${name}`}
                aria-selected={tab === name}
                aria-controls="flow-panel"
                tabIndex={tab === name ? 0 : -1}
                onClick={() => setTab(name)}
                onKeyDown={(e) => keyDown(e, i)}
              >
                {t.tabs[name]}
              </button>
            ))}
          </div>
          <div role="tabpanel" id="flow-panel" tabIndex={0} aria-labelledby={`tab-${tab}`}>
            {tab === 'overview' && (
              <dl>
                <div className="pair">
                  <dt>{t.fields.session}</dt>
                  <dd>{session ?? '–'}</dd>
                </div>
                <div className="pair">
                  <dt>{t.fields.url}</dt>
                  <dd>
                    <Marked text={shown.url} />
                  </dd>
                </div>
                <div className="pair">
                  <dt>{t.fields.status}</dt>
                  <dd>
                    {shown.state === 'open'
                      ? `${shown.status ?? '…'} · ${t.live}`
                      : (shown.status ?? '–')}
                  </dd>
                </div>
                {shown.error && (
                  <div className="pair">
                    <dt>{t.fields.error}</dt>
                    <dd className="status-err">{shown.error}</dd>
                  </div>
                )}
                <div className="pair">
                  <dt>{t.fields.cls}</dt>
                  <dd>{t.classes[shown.class] ?? shown.class}</dd>
                </div>
                <div className="pair">
                  <dt>{t.fields.sent}</dt>
                  <dd>{bytes(shown.bytesUp, t.locale)}</dd>
                </div>
                <div className="pair">
                  <dt>{t.fields.received}</dt>
                  <dd>{bytes(shown.bytesDown, t.locale)}</dd>
                </div>
                <div className="pair">
                  <dt>{t.fields.duration}</dt>
                  <dd>
                    {shown.durationMs === null ? t.open : duration(shown.durationMs, t.locale)}
                  </dd>
                </div>
                <div className="pair">
                  <dt>{t.fields.time}</dt>
                  <dd>{clock(shown.time)}</dd>
                </div>
              </dl>
            )}
            {tab === 'request' && <Body body={shown.requestBody} truncated={shown.truncated.up} />}
            {tab === 'response' && (
              <Body body={shown.responseBody} truncated={shown.truncated.down} />
            )}
            {tab === 'stream' &&
              (shown.messages.length ? (
                <ol className="messages">
                  {shown.messages.map((m, i) => (
                    <li key={i}>
                      <span className="muted">
                        {clock(m.time)} {m.direction === 'up' ? '↑' : '↓'}{' '}
                        <span className="sr">{m.direction === 'up' ? t.up : t.down}</span> {m.kind}
                        {m.encoding === 'base64' && ` · ${t.binary}`}
                      </span>
                      <pre>{m.data}</pre>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="muted">{t.noMessages}</p>
              ))}
            {tab === 'headers' && (
              <>
                <h3>{t.requestHeaders}</h3>
                <Headers headers={shown.requestHeaders} />
                <h3>{t.responseHeaders}</h3>
                <Headers headers={shown.responseHeaders} />
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
