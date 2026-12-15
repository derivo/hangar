import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { StateView } from '../main/types';
import type { AgentsApi } from './api';
import {
  capacity,
  columnWeights,
  columnWidths,
  dividerRange,
  layout,
  moveDivider,
  type Grid,
  type Size,
} from './grid';
import { sessionName, t } from './messages';
import { SessionPane, useHeaderCollapsed, type PaneRequest } from './SessionPane';
import type { TerminalRegistry } from './terminals';

/** Smallest terminal a field may get, in characters. */
export const MIN_COLUMNS = 60;
export const MIN_ROWS = 16;
// A window made smaller shrinks existing fields down to this terminal size, then scrolls.
const SHRUNK_COLUMNS = 30;
const SHRUNK_ROWS = 4;
// Header, statusbar, padding and borders around the terminal of a field, in CSS pixels
// (e2e/grid.spec.ts checks that a field of the minimum size holds 60 × 16 characters).
// 60 × 16 lets two fields share a 16" laptop screen side by side (ADR 0010).
// At the minimum width the header wraps to three rows (description, actions, telemetry).
const CHROME = { width: 60, height: 280 };
// Collapsed, the header keeps only its first row: 122.5 px less at the minimum width
// (measured: 184.5 px expanded, 62 px collapsed; e2e/header-collapse.spec.ts checks 60 × 16).
const CHROME_COLLAPSED = { width: 60, height: 158 };
// Cell size when the font cannot be measured (tests).
const FALLBACK_CELL = { width: 8, height: 16 };
// Column widths set with the dividers, kept in the bay's storage like the grid (ADR 0053).
const COLUMN_WIDTHS = 'columnWidths';
// An arrow key moves a divider by this many terminal characters.
const STEP_COLUMNS = 4;

function savedWidths(): unknown {
  try {
    return JSON.parse(localStorage.getItem(COLUMN_WIDTHS) ?? '');
  } catch {
    return undefined;
  }
}

interface Props {
  state: StateView;
  grid: Grid;
  api: Pick<AgentsApi, 'update' | 'restart' | 'closeSession' | 'addJob' | 'secrets'>;
  terminals: Pick<TerminalRegistry, 'attach' | 'fit' | 'focus' | 'setCopyOnSelect'>;
  run(action: () => Promise<unknown>, key?: string): Promise<void>;
  onFocusField(index: number): void;
  onAddField(): void;
  onCloseField(index: number): void;
  /** Sessions in their own window: their field keeps the place and offers to bring them back. */
  undocked: string[];
  /** What the context menu asked the pane of that session to show. */
  request?: PaneRequest;
  onRequestDone?(): void;
  onUndock(id: string): void;
  onBringBack(id: string): void;
}

/** The terminals side by side: fields as large as possible; no field is added below 60 × 16 characters. */
export function Workspace({ state, grid, api, terminals, run, ...props }: Props) {
  const gridRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const [area, setArea] = useState<Size>({ width: 0, height: 0 });
  const [cell, setCell] = useState<Size>(FALLBACK_CELL);
  const [gap, setGap] = useState(0);
  const fullId = useId();
  // Open forms and handover text per session (`SessionPane`); the tallest counts for every field.
  const [extras, setExtras] = useState<Record<string, number>>({});
  const [saved, setSaved] = useState(savedWidths);
  // While a divider is dragged it only moves itself; the fields (and so the shells) follow on
  // release, so a drag sends each shell one new size instead of one per mouse move.
  const [drag, setDrag] = useState<{ index: number; offset: number } | null>(null);
  const dragStart = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = gridRef.current!;
    const probe = probeRef.current!;
    // The probe changes size when the theme CSS (inserted at dom-ready) or the web font
    // arrives after the first render; measuring only once kept a fallback font's cell.
    const measure = () => {
      const box = probe.getBoundingClientRect();
      setCell(box.width > 0 ? { width: box.width, height: box.height } : FALLBACK_CELL);
      setGap(parseFloat(getComputedStyle(el).columnGap) || 0);
      setArea({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(probe);
    return () => observer.disconnect();
  }, []);

  const chrome = useHeaderCollapsed() ? CHROME_COLLAPSED : CHROME;
  const extra = Math.max(
    0,
    ...grid.fields.map((id) => (id && !props.undocked.includes(id) && extras[id]) || 0),
  );
  const fieldSize = (columns: number, rows: number): Size => ({
    width: columns * cell.width + chrome.width,
    height: rows * cell.height + chrome.height + extra,
  });
  const min = fieldSize(MIN_COLUMNS, MIN_ROWS);
  const floor = fieldSize(SHRUNK_COLUMNS, SHRUNK_ROWS);
  const count = grid.fields.length;
  // Each field brings one gap; the area has one gap fewer than fields.
  const slotArea = { width: area.width + gap, height: area.height + gap };
  const slot = { width: min.width + gap, height: min.height + gap };
  const { columns, rows } = layout(count, slotArea, slot);
  const full = count >= capacity(slotArea, slot);
  const several = count > 1;
  const weights = columnWeights(saved, columns);
  const widths = columnWidths(weights, area.width - gap * (columns - 1), floor.width);
  const saveWidths = (next: number[] | undefined) => {
    setSaved(next);
    if (next) localStorage.setItem(COLUMN_WIDTHS, JSON.stringify(next));
    else localStorage.removeItem(COLUMN_WIDTHS);
  };
  const moveTo = (index: number, left: number) =>
    saveWidths(moveDivider(widths, index, left, min.width));

  return (
    <div className="workspace">
      <div className="workspace-bar">
        {/* Focusable while locked: the reason is its description, not a lasting line. */}
        <span id={fullId} hidden>
          {t.gridFull(MIN_COLUMNS, MIN_ROWS)}
        </span>
        <button
          type="button"
          className="button"
          aria-disabled={full}
          aria-describedby={full ? fullId : undefined}
          title={full ? t.gridFull(MIN_COLUMNS, MIN_ROWS) : undefined}
          // The further clicks of a double click (detail 2, 3 …) do not add more fields.
          onClick={(e) => !full && e.detail <= 1 && props.onAddField()}
        >
          {t.addField}
        </button>
      </div>
      <div
        ref={gridRef}
        className="grid"
        data-min-width={min.width}
        data-min-height={min.height}
        style={{
          // The minimum only limits "Add field"; fields that no longer fit shrink to `floor`.
          gridTemplateColumns: weights.map((w) => `minmax(${floor.width}px, ${w}fr)`).join(' '),
          gridTemplateRows: `repeat(${rows}, minmax(${floor.height}px, 1fr))`,
        }}
      >
        {grid.fields.map((id, index) => {
          const session = state.sessions.find((s) => s.id === id);
          const focused = index === grid.focus;
          const close = several && (
            <button type="button" className="button" onClick={() => props.onCloseField(index)}>
              {t.closeField}
            </button>
          );
          return (
            <div
              key={id ?? `empty-${index}`}
              role="group"
              aria-label={t.field(index + 1)}
              className="field"
              data-focused={several && focused ? '' : undefined}
              onFocusCapture={() => !focused && props.onFocusField(index)}
              onPointerDown={() => !focused && props.onFocusField(index)}
            >
              {session && props.undocked.includes(session.id) ? (
                <div className="placeholder field-empty">
                  <p className="muted">{t.undocked(sessionName(session))}</p>
                  <div className="field-actions">
                    <button
                      type="button"
                      className="button"
                      onClick={() => props.onBringBack(session.id)}
                    >
                      {t.bringBack}
                    </button>
                    {close}
                  </div>
                </div>
              ) : session ? (
                <SessionPane
                  session={session}
                  projectName={state.projects.find((p) => p.id === session.projectId)?.name ?? ''}
                  active={focused}
                  api={api}
                  terminals={terminals}
                  run={run}
                  request={props.request?.id === session.id ? props.request : undefined}
                  onRequestDone={props.onRequestDone}
                  onExtraHeight={(height) =>
                    setExtras((e) =>
                      e[session.id] === height ? e : { ...e, [session.id]: height },
                    )
                  }
                  windowAction={
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t.undock}
                      title={t.undock}
                      onClick={() => props.onUndock(session.id)}
                    >
                      ↗
                    </button>
                  }
                  fieldActions={close}
                />
              ) : (
                <div className="placeholder field-empty">
                  <p className="muted">
                    {state.projects.length === 0 ? t.hintNoProject : t.hintSelect}
                  </p>
                  {close}
                </div>
              )}
            </div>
          );
        })}
        {widths.slice(0, -1).map((left, index) => {
          const range = dividerRange(widths, index, min.width);
          const percent = (w: number) => Math.round((w / (left + widths[index + 1]!)) * 100);
          const dragged = drag?.index === index;
          return (
            <div
              key={`divider-${index}`}
              role="separator"
              tabIndex={0}
              className="divider"
              aria-orientation="vertical"
              aria-label={t.divider(index + 1, index + 2)}
              title={t.dividerHint}
              aria-valuenow={percent(left)}
              aria-valuemin={percent(range.min)}
              aria-valuemax={percent(range.max)}
              data-dragging={dragged ? '' : undefined}
              style={{
                gridColumn: index + 2,
                gridRow: '1 / -1',
                transform: dragged ? `translateX(${drag.offset}px)` : undefined,
              }}
              onKeyDown={(e) => {
                const step = STEP_COLUMNS * cell.width;
                const to: Record<string, number> = {
                  ArrowLeft: left - step,
                  ArrowRight: left + step,
                  Home: range.min,
                  End: range.max,
                };
                if (!(e.key in to)) return;
                e.preventDefault();
                moveTo(index, to[e.key]!);
              }}
              // A click does not take the focus from the terminal.
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                dragStart.current = e.clientX;
                setDrag({ index, offset: 0 });
              }}
              onPointerMove={(e) => {
                if (dragStart.current === null) return;
                const next = moveDivider(
                  widths,
                  index,
                  left + e.clientX - dragStart.current,
                  min.width,
                );
                setDrag({ index, offset: next[index]! - left });
              }}
              onPointerUp={(e) => {
                if (dragStart.current === null) return;
                const dx = e.clientX - dragStart.current;
                dragStart.current = null;
                setDrag(null);
                if (dx !== 0) moveTo(index, left + dx);
              }}
              onLostPointerCapture={() => {
                dragStart.current = null;
                setDrag(null);
              }}
              onDoubleClick={() => saveWidths(undefined)}
            />
          );
        })}
      </div>
      <span ref={probeRef} className="cell-probe" aria-hidden="true" />
    </div>
  );
}
