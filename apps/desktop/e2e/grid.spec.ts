import {
  expect,
  test,
  type ElectronApplication,
  type Page,
  agentsEnv,
  bayPage,
  createRepo,
  launch,
  mockFolderPicker,
  repoBays,
  violations,
} from './helpers';

// The default resolution of a 16" MacBook Pro.
const BOUNDS = { x: 0, y: 0, width: 1728, height: 1080 };

/** Zooms the agent bay out, so a laptop display has room for more fields of 60 × 16. */
async function zoomBay(app: ElectronApplication, factor: number) {
  await app.evaluate(({ webContents }, f) => {
    for (const wc of webContents.getAllWebContents()) {
      if (wc.getURL().includes('agents/dist/ui')) wc.setZoomFactor(f);
    }
  }, factor);
}

const field = (bay: Page, n: number) => bay.getByRole('group', { name: `Feld ${n}` });

/** Types into the terminal of a field and returns what the terminal shows. */
async function typeIn(bay: Page, n: number, text: string) {
  await field(bay, n).locator('.xterm-helper-textarea').focus();
  await bay.keyboard.type(text);
}
const screenOf = (bay: Page, n: number) => field(bay, n).locator('.xterm-rows');

test('terminals share the screen as a grid of at least 60 × 16 characters, restored after a restart', async () => {
  const repo = createRepo('grid');
  const env = agentsEnv();
  const first = await launch({ bayDirs: [repoBays], env });
  let userData = first.userData;
  try {
    await first.app.evaluate(
      ({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0]!.setBounds(b),
      BOUNDS,
    );
    await first.shell.getByRole('button', { name: 'Agents' }).click();
    const bay = await bayPage(first.app, 'agents/dist/ui');
    await mockFolderPicker(first.app, repo);
    await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
    const add = bay.getByRole('button', { name: 'Feld hinzufügen' });

    // At 100 % a 16" laptop window holds two fields of 60 × 16 characters, side by side.
    await expect(add).toHaveAttribute('aria-disabled', 'false');
    for (const n of [1, 2, 3]) {
      if (n === 3) {
        await expect(add).toHaveAttribute('aria-disabled', 'true');
        await expect(add).toHaveAccessibleDescription(/Kein Platz für ein weiteres Feld/);
        await zoomBay(first.app, 0.5);
        await expect(add).toHaveAttribute('aria-disabled', 'false');
      }
      if (n > 1) await add.click();
      await bay.getByRole('button', { name: 'Neue Session in grid' }).click();
      await expect(field(bay, n).getByRole('region', { name: /^Session/ })).toBeVisible();
    }
    const [one, two] = await Promise.all([1, 2].map((n) => field(bay, n).boundingBox()));
    expect(one!.y).toBe(two!.y);
    await expect(bay.getByTestId(/^session-/)).toHaveCount(3);

    // Input goes to the focused field only.
    await typeIn(bay, 2, 'echo MARK$((40+2))\n');
    await expect(screenOf(bay, 2)).toContainText('MARK42');
    await expect(screenOf(bay, 1)).not.toContainText('MARK42');
    await expect(screenOf(bay, 3)).not.toContainText('MARK42');
    await expect(field(bay, 2)).toHaveAttribute('data-focused');

    // A field of exactly the minimum size still holds 60 × 16 characters.
    await bay.evaluate(() => {
      const grid = document.querySelector<HTMLElement>('.grid')!;
      const one = document.querySelector<HTMLElement>('[aria-label="Feld 1"]')!;
      one.style.width = `${grid.dataset.minWidth}px`;
      one.style.height = `${grid.dataset.minHeight}px`;
    });
    await expect(async () => {
      await typeIn(bay, 1, 'clear; stty size\n');
      const [rows, cols] = (await screenOf(bay, 1).innerText()).trim().split(/\s+/).map(Number);
      expect(rows).toBeGreaterThanOrEqual(16);
      expect(cols).toBeGreaterThanOrEqual(60);
    }).toPass({ timeout: 10_000 });

    for (const colorScheme of ['light', 'dark'] as const) {
      await bay.emulateMedia({ colorScheme });
      expect(await violations(bay), `grid (${colorScheme})`).toEqual([]);
    }

    // A field can be closed; its session keeps running.
    await field(bay, 3).getByRole('button', { name: 'Feld schließen' }).click();
    await expect(bay.getByRole('group', { name: /^Feld/ })).toHaveCount(2);
    await expect(bay.getByTestId(/^session-/)).toHaveCount(3);

    await first.app.close();
    const second = await launch({ bayDirs: [repoBays], env, userData });
    userData = second.userData;
    try {
      await second.shell.getByRole('button', { name: 'Agents' }).click();
      const again = await bayPage(second.app, 'agents/dist/ui');
      await expect(again.getByRole('group', { name: /^Feld/ })).toHaveCount(2);
      for (const n of [1, 2]) {
        await expect(field(again, n).getByRole('region', { name: /^Session/ })).toBeVisible();
      }
    } finally {
      await second.app.close();
    }
  } finally {
    await first.app.close().catch(() => {});
  }
});

test('a smaller window shrinks the fields instead of scrolling, down to 30 × 4 characters', async () => {
  const repo = createRepo('gridzoom');
  const { app, shell } = await launch({ bayDirs: [repoBays], env: agentsEnv() });
  try {
    await app.evaluate(
      ({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0]!.setBounds(b),
      BOUNDS,
    );
    await shell.getByRole('button', { name: 'Agents' }).click();
    const bay = await bayPage(app, 'agents/dist/ui');
    await mockFolderPicker(app, repo);
    await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
    await zoomBay(app, 0.5);
    for (const n of [1, 2, 3]) {
      if (n > 1) await bay.getByRole('button', { name: 'Feld hinzufügen' }).click();
      await bay.getByRole('button', { name: 'Neue Session in gridzoom' }).click();
      await expect(field(bay, n).getByRole('region', { name: /^Session/ })).toBeVisible();
    }
    // Back at 100 %, three fields no longer fit at 60 × 16 (as with a window moved from a
    // second screen to the laptop): they share the window instead of overflowing it.
    await zoomBay(app, 1);
    await expect(async () => {
      await typeIn(bay, 1, 'clear; stty size\n');
      const [rows, cols] = (await screenOf(bay, 1).innerText()).trim().split(/\s+/).map(Number);
      // The terminal follows the shrunk field.
      expect(rows! < 16 || cols! < 60).toBe(true);
    }).toPass({ timeout: 10_000 });
    const measure = () =>
      bay.evaluate(() => {
        const grid = document.querySelector<HTMLElement>('.grid')!;
        const box = grid.getBoundingClientRect();
        const fields = [...grid.querySelectorAll<HTMLElement>('.field')];
        return {
          count: fields.length,
          inside: fields.every((f) => {
            const r = f.getBoundingClientRect();
            return r.bottom <= box.bottom + 0.5 && r.right <= box.right + 0.5;
          }),
          // Content larger than its field must not be drawn over the neighbouring field.
          spills: fields.some(
            (f) =>
              (f.scrollHeight > f.clientHeight + 1 || f.scrollWidth > f.clientWidth + 1) &&
              getComputedStyle(f).overflow === 'visible',
          ),
          gridScrolls: grid.scrollWidth > grid.clientWidth || grid.scrollHeight > grid.clientHeight,
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
    const sizes = await measure();
    expect(sizes).toMatchObject({ count: 3, inside: true, spills: false, gridScrolls: false });

    // At 200 % even the smallest usable field (30 × 4 characters) does not fit: the grid
    // scrolls, but no field overlaps another and the page does not scroll sideways.
    await zoomBay(app, 2);
    const zoomed = await measure();
    expect(zoomed.spills).toBe(false);
    expect(zoomed.pageOverflow).toBeLessThanOrEqual(0);
    for (const name of ['Feld hinzufügen', 'Projekt hinzufügen']) {
      await expect(bay.getByRole('button', { name })).toBeInViewport();
    }
  } finally {
    await app.close();
  }
});

test('a new session starts its shell in the size of its field, no size from before the first fit', async () => {
  const repo = createRepo('firstfit');
  // Scroll bars that take room (macOS "always", as on CI): the terminal's default 80 × 24
  // overflowing its field made a scroll bar appear, so the first fit measured 2 columns and
  // 1 row too few; the shell's redraw for the second size could then draw over its output.
  const { app, shell } = await launch({
    bayDirs: [repoBays],
    env: agentsEnv(),
    args: ['-AppleShowScrollBars', 'Always'],
  });
  const resizes: string[] = [];
  const starts: string[] = [];
  let partial = '';
  // A chunk may end inside a line: only complete lines count.
  app.process().stderr?.on('data', (chunk: Buffer) => {
    const lines = (partial + String(chunk)).split('\n');
    partial = lines.pop()!;
    for (const line of lines) {
      const m = /\[agents\] session \S+: resize (\d+x\d+)$/.exec(line);
      if (m) resizes.push(m[1]!);
      const s = /\[agents\] session \S+: shell starts at (\d+x\d+)$/.exec(line);
      if (s) starts.push(s[1]!);
    }
  });
  try {
    // A field smaller than 80 × 24 characters, as in the CI window.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(1024, 642),
    );
    await shell.getByRole('button', { name: 'Agents' }).click();
    const bay = await bayPage(app, 'agents/dist/ui');
    await mockFolderPicker(app, repo);
    await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
    await bay.getByRole('button', { name: 'Neue Session in firstfit' }).click();
    await expect(field(bay, 1).locator('.xterm-rows')).toContainText('$');
    // The field holds fewer rows than xterm's default 24, so the default would overflow it.
    const rows = await field(bay, 1).locator('.xterm-rows > div').count();
    expect(rows).toBeLessThan(24);
    // The fit that set the terminal's rows also sent them: wait until that size arrived.
    await expect.poll(() => resizes.at(-1)?.split('x')[1]).toBe(String(rows));
    expect(new Set(resizes).size, `sizes sent: ${resizes.join(', ')}`).toBe(1);
    // The shell starts in that size, not in 100 × 30 until the first resize: the size the
    // terminal sends first is what starts it, so it is still sent once and never changes.
    expect(starts).toEqual([resizes[0]]);
  } finally {
    await app.close();
  }
});

test('open forms above the terminal count toward the minimum size of a field', async () => {
  const repo = createRepo('gridform');
  const { app, shell } = await launch({ bayDirs: [repoBays], env: agentsEnv() });
  try {
    await app.evaluate(
      ({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0]!.setBounds(b),
      BOUNDS,
    );
    await shell.getByRole('button', { name: 'Agents' }).click();
    const bay = await bayPage(app, 'agents/dist/ui');
    await mockFolderPicker(app, repo);
    await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
    await bay.getByRole('button', { name: 'Neue Session in gridform' }).click();
    const grid = bay.locator('.grid');
    const before = Number(await grid.getAttribute('data-min-height'));

    // Opened by keyboard; the form stays open while the terminal has the focus.
    await field(bay, 1).getByRole('button', { name: 'Job planen' }).focus();
    await bay.keyboard.press('Enter');
    const form = field(bay, 1).getByRole('form', { name: 'Job planen' });
    await expect(form.getByRole('textbox', { name: 'Befehl' })).toBeVisible();
    await expect
      .poll(async () => Number(await grid.getAttribute('data-min-height')))
      .toBeGreaterThan(before);

    // A field of exactly the minimum size still holds 60 × 16 characters below the form
    // (the form wraps at the minimum width, so the height follows the measured minimum).
    await expect(async () => {
      await bay.evaluate(() => {
        const grid = document.querySelector<HTMLElement>('.grid')!;
        const one = document.querySelector<HTMLElement>('[aria-label="Feld 1"]')!;
        one.style.width = `${grid.dataset.minWidth}px`;
        one.style.height = `${grid.dataset.minHeight}px`;
      });
      await typeIn(bay, 1, 'clear; stty size\n');
      const [rows, cols] = (await screenOf(bay, 1).innerText()).trim().split(/\s+/).map(Number);
      expect(rows).toBeGreaterThanOrEqual(16);
      expect(cols).toBeGreaterThanOrEqual(60);
    }).toPass({ timeout: 10_000 });
    await expect(form).toBeVisible();

    for (const colorScheme of ['light', 'dark'] as const) {
      await bay.emulateMedia({ colorScheme });
      expect(await violations(bay), `grid with job form (${colorScheme})`).toEqual([]);
    }

    // Closed again by keyboard, the minimum drops back.
    await form.getByRole('button', { name: 'Abbrechen' }).focus();
    await bay.keyboard.press('Enter');
    await expect(form).toHaveCount(0);
    await expect.poll(async () => Number(await grid.getAttribute('data-min-height'))).toBe(before);
  } finally {
    await app.close();
  }
});
