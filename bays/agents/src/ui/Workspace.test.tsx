import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { Workspace } from './Workspace';

/** Observed elements and their callbacks, so a test can report a size change. */
const observed = new Map<Element, () => void>();
let cell = { width: 20, height: 18.5 };

beforeEach(() => {
  observed.clear();
  cell = { width: 20, height: 18.5 };
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: () => void) {}
    observe(el: Element) {
      observed.set(el, this.callback);
    }
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ ...cell, x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0 }) as DOMRect,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const noop = () => {};

describe('Workspace', () => {
  it('measures the terminal cell again once the font changes', () => {
    render(
      <Workspace
        state={{ projects: [], sessions: [] } as never}
        grid={{ fields: [null], focus: 0 }}
        api={{} as never}
        terminals={{} as never}
        run={async () => {}}
        onFocusField={noop}
        onAddField={noop}
        onCloseField={noop}
        undocked={[]}
        onUndock={noop}
        onBringBack={noop}
      />,
    );
    // Measured with a fallback font before the theme was applied: 60 columns do not fit twice.
    const add = screen.getByRole('button', { name: 'Feld hinzufügen' });
    expect(add).toHaveAttribute('aria-disabled', 'true');

    cell = { width: 7.8, height: 17 };
    const probe = document.querySelector('.cell-probe')!;
    act(() => observed.get(probe)!());
    expect(add).toHaveAttribute('aria-disabled', 'false');
  });

  it('adds one field for a double click', async () => {
    cell = { width: 7.8, height: 17 };
    const onAddField = vi.fn();
    render(
      <Workspace
        state={{ projects: [], sessions: [] } as never}
        grid={{ fields: [null], focus: 0 }}
        api={{} as never}
        terminals={{} as never}
        run={async () => {}}
        onFocusField={noop}
        onAddField={onAddField}
        onCloseField={noop}
        undocked={[]}
        onUndock={noop}
        onBringBack={noop}
      />,
    );
    await userEvent.dblClick(screen.getByRole('button', { name: 'Feld hinzufügen' }));
    expect(onAddField).toHaveBeenCalledTimes(1);
  });

  it('reserves the height of open forms and handover text above the terminal', () => {
    // Header bottom at 100 px; open content pushes the console down to 250 px.
    let consoleTop = 100;
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('pane-header')) return { bottom: 100 } as DOMRect;
      if (this.classList.contains('console')) return { top: consoleTop } as DOMRect;
      return { ...cell, x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0 } as DOMRect;
    });
    const session = {
      id: 's1',
      projectId: 'p1',
      description: '',
      status: 'idle',
      env: {},
      portBase: 40_000,
      statusbar: [],
      running: true,
    };
    const terminals = { attach: noop, fit: noop, focus: noop, setCopyOnSelect: noop };
    const view = (undocked: string[]) => (
      <Workspace
        state={{ projects: [], sessions: [session] } as never}
        grid={{ fields: ['s1'], focus: 0 }}
        api={{} as never}
        terminals={terminals}
        run={async () => {}}
        onFocusField={noop}
        onAddField={noop}
        onCloseField={noop}
        undocked={undocked}
        onUndock={noop}
        onBringBack={noop}
      />
    );
    const { rerender } = render(view([]));
    const grid = document.querySelector('.grid')!;
    // 16 rows of 18.5 px + 280 px header.
    expect(grid).toHaveAttribute('data-min-height', '576');

    consoleTop = 250;
    act(() => observed.get(screen.getByTestId('terminal'))!());
    expect(grid).toHaveAttribute('data-min-height', '726');
    // Shrunk fields keep it too: their 4 rows stay below the open content.
    expect((grid as HTMLElement).style.gridTemplateRows).toBe('repeat(1, minmax(504px, 1fr))');

    // A session in its own window takes no room in the grid.
    const terminal = screen.getByTestId('terminal');
    rerender(view(['s1']));
    expect(grid).toHaveAttribute('data-min-height', '576');
    // A size report queued before the pane went away measures nothing (e2e browser.spec).
    expect(() => act(() => observed.get(terminal)!())).not.toThrow();
  });

  it('counts collapsed headers, so more fields fit, and lays out again on a toggle', () => {
    cell = { width: 7.8, height: 17 };
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
    render(
      <Workspace
        state={{ projects: [], sessions: [] } as never}
        grid={{ fields: [null, null], focus: 0 }}
        api={{} as never}
        terminals={{} as never}
        run={async () => {}}
        onFocusField={noop}
        onAddField={noop}
        onCloseField={noop}
        undocked={[]}
        onUndock={noop}
        onBringBack={noop}
      />,
    );
    // Expanded: one row of two fields (16 rows of 17 px + 280 px header > 450 px).
    const add = screen.getByRole('button', { name: 'Feld hinzufügen' });
    expect(add).toHaveAttribute('aria-disabled', 'true');

    localStorage.setItem('headerCollapsed', '1');
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'headerCollapsed' })));
    expect(add).toHaveAttribute('aria-disabled', 'false');
    expect(document.querySelector('.grid')).toHaveAttribute('data-min-height', '430');

    localStorage.removeItem('headerCollapsed');
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'headerCollapsed' })));
    expect(add).toHaveAttribute('aria-disabled', 'true');
  });
});
