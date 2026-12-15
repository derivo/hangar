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

// The default resolution of a 16" MacBook Pro: two fields of 60 × 16 side by side at 100 %.
const BOUNDS = { x: 0, y: 0, width: 1728, height: 1080 };

const field = (bay: Page, n: number) => bay.getByRole('group', { name: `Feld ${n}` });
const divider = (bay: Page, n: number) =>
  bay.getByRole('separator', { name: `Trennlinie zwischen Spalte ${n} und ${n + 1}` });
const width = async (bay: Page, n: number) => (await field(bay, n).boundingBox())!.width;
const widths = (bay: Page, count: number) =>
  Promise.all(Array.from({ length: count }, (_, i) => width(bay, i + 1)));
const minWidth = async (bay: Page) =>
  Number(await bay.locator('.grid').getAttribute('data-min-width'));

/** Zooms the agent bay out, so the window has room for three fields side by side. */
async function zoomBay(app: ElectronApplication, factor: number) {
  await app.evaluate(({ webContents }, f) => {
    for (const wc of webContents.getAllWebContents()) {
      if (wc.getURL().includes('agents/dist/ui')) wc.setZoomFactor(f);
    }
  }, factor);
}

/** Starts the app with `count` fields side by side, each with a session. */
async function open(name: string, count: number, userData?: string) {
  const repo = createRepo(name);
  const started = await launch({ bayDirs: [repoBays], env: agentsEnv(), userData });
  // Sizes sent to the shells, per session, from the bay's debug log.
  const resizes: string[] = [];
  let partial = '';
  started.app.process().stderr?.on('data', (chunk: Buffer) => {
    const lines = (partial + String(chunk)).split('\n');
    partial = lines.pop()!;
    for (const line of lines) {
      const m = /\[agents\] session (\S+): resize (\d+x\d+)$/.exec(line);
      if (m) resizes.push(`${m[1]} ${m[2]}`);
    }
  });
  await started.app.evaluate(
    ({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0]!.setBounds(b),
    BOUNDS,
  );
  await started.shell.getByRole('button', { name: 'Agents' }).click();
  const bay = await bayPage(started.app, 'agents/dist/ui');
  if (count > 2) await zoomBay(started.app, 0.5);
  await mockFolderPicker(started.app, repo);
  await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
  for (let n = 1; n <= count; n++) {
    if (n > 1) await bay.getByRole('button', { name: 'Feld hinzufügen' }).click();
    await bay.getByRole('button', { name: `Neue Session in ${name}` }).click();
    await expect(field(bay, n).locator('.xterm-rows')).toContainText('$');
  }
  const boxes = await Promise.all(
    Array.from({ length: count }, (_, i) => field(bay, i + 1).boundingBox()),
  );
  expect(new Set(boxes.map((b) => b!.y)).size, 'fields side by side').toBe(1);
  return { ...started, bay, resizes };
}

/** Drags the divider by `dx` pixels; `before` runs while the mouse button is still down. */
async function drag(bay: Page, n: number, dx: number, before?: () => Promise<void>) {
  const box = (await divider(bay, n).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await bay.mouse.move(x, y);
  await bay.mouse.down();
  await bay.mouse.move(x + dx, y, { steps: 10 });
  await before?.();
  await bay.mouse.up();
}

test('dragging the divider between two fields changes their widths, kept after a restart', async () => {
  const first = await open('splitdrag', 2);
  try {
    const [one, two] = await widths(first.bay, 2);
    await drag(first.bay, 1, 60);
    await expect.poll(() => width(first.bay, 1)).toBeCloseTo(one! + 60, 0);
    expect(await width(first.bay, 2)).toBeCloseTo(two! - 60, 0);
    const value = await divider(first.bay, 1).getAttribute('aria-valuenow');
    expect(Number(value)).toBeGreaterThan(50);

    await first.app.close();
    const second = await launch({
      bayDirs: [repoBays],
      env: agentsEnv(),
      userData: first.userData,
    });
    try {
      await second.app.evaluate(
        ({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0]!.setBounds(b),
        BOUNDS,
      );
      await second.shell.getByRole('button', { name: 'Agents' }).click();
      const bay = await bayPage(second.app, 'agents/dist/ui');
      await expect(divider(bay, 1)).toHaveAttribute('aria-valuenow', value!);
    } finally {
      await second.app.close();
    }
  } finally {
    await first.app.close().catch(() => {});
  }
});

test('the arrow keys move the divider, Home and End go to its limits', async () => {
  const { app, bay } = await open('splitkeys', 2);
  try {
    const sep = divider(bay, 1);
    await expect(sep).toHaveAttribute('aria-orientation', 'vertical');
    const [one] = await widths(bay, 2);
    await field(bay, 1).locator('.xterm-helper-textarea').focus();
    // Focusable like any control (Tab inside the terminal goes to the shell).
    await expect(sep).toHaveAttribute('tabindex', '0');
    await sep.focus();
    await bay.keyboard.press('ArrowRight');
    await expect.poll(() => width(bay, 1)).toBeGreaterThan(one! + 1);
    // The focus is visible.
    expect(await sep.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
    await bay.keyboard.press('ArrowLeft');
    await expect.poll(() => width(bay, 1)).toBeCloseTo(one!, 0);

    const min = await minWidth(bay);
    await bay.keyboard.press('Home');
    await expect.poll(() => width(bay, 1)).toBeCloseTo(min, 0);
    await expect(sep).toHaveAttribute('aria-valuenow', (await sep.getAttribute('aria-valuemin'))!);
    await bay.keyboard.press('End');
    await expect.poll(() => width(bay, 2)).toBeCloseTo(min, 0);
    await expect(sep).toHaveAttribute('aria-valuenow', (await sep.getAttribute('aria-valuemax'))!);

    for (const colorScheme of ['light', 'dark'] as const) {
      await bay.emulateMedia({ colorScheme });
      expect(await violations(bay), `grid with divider (${colorScheme})`).toEqual([]);
    }
  } finally {
    await app.close();
  }
});

test('the divider stops where a field would get narrower than 60 characters', async () => {
  const { app, bay } = await open('splitmin', 2);
  try {
    const min = await minWidth(bay);
    await drag(bay, 1, -600);
    await expect.poll(() => width(bay, 1)).toBeCloseTo(min, 0);
    await expect(async () => {
      await field(bay, 1).locator('.xterm-helper-textarea').focus();
      await bay.keyboard.type('clear; stty size\n');
      const text = (await field(bay, 1).locator('.xterm-rows').innerText()).trim();
      expect(Number(text.split(/\s+/)[1])).toBeGreaterThanOrEqual(60);
    }).toPass({ timeout: 10_000 });
    await drag(bay, 1, 1200);
    await expect.poll(() => width(bay, 2)).toBeCloseTo(min, 0);
  } finally {
    await app.close();
  }
});

test('a double click on the divider gives the fields equal widths again', async () => {
  const { app, bay } = await open('splitreset', 2);
  try {
    await drag(bay, 1, 80);
    await expect
      .poll(async () => (await widths(bay, 2)).reduce((a, b) => a - b))
      .toBeGreaterThan(100);
    await divider(bay, 1).dblclick();
    await expect
      .poll(async () => Math.abs((await widths(bay, 2)).reduce((a, b) => a - b)))
      .toBeLessThan(1);
    await expect(divider(bay, 1)).toHaveAttribute('aria-valuenow', '50');
  } finally {
    await app.close();
  }
});

test('with three fields each divider moves only its two neighbours', async () => {
  const { app, bay } = await open('splitthree', 3);
  try {
    await expect(bay.getByRole('separator')).toHaveCount(2);
    const [one, two, three] = await widths(bay, 3);
    await drag(bay, 2, -100);
    await expect.poll(() => width(bay, 3)).toBeCloseTo(three! + 100, 0);
    expect(await width(bay, 2)).toBeCloseTo(two! - 100, 0);
    expect(await width(bay, 1)).toBeCloseTo(one!, 0);

    await drag(bay, 1, 50);
    await expect.poll(() => width(bay, 1)).toBeCloseTo(one! + 50, 0);
    expect(await width(bay, 2)).toBeCloseTo(two! - 150, 0);
    expect(await width(bay, 3)).toBeCloseTo(three! + 100, 0);
  } finally {
    await app.close();
  }
});

test('the shells get their new size once the drag ends, not while dragging', async () => {
  const { app, bay, resizes } = await open('splitpty', 2);
  try {
    // Wait until the shells got the size of their fields.
    await expect.poll(() => resizes.length).toBeGreaterThanOrEqual(2);
    await bay.waitForTimeout(500);
    const before = resizes.length;
    await drag(bay, 1, 60, async () => {
      await bay.waitForTimeout(300);
      expect(resizes.slice(before), 'resizes while dragging').toEqual([]);
    });
    // Each of the two shells gets one new size, no sizes in between.
    await expect
      .poll(() => new Set(resizes.slice(before).map((r) => r.split(' ')[0])).size)
      .toBe(2);
    await bay.waitForTimeout(500);
    const sizes = new Map<string, Set<string>>();
    for (const r of resizes.slice(before)) {
      const [id, size] = r.split(' ');
      sizes.set(id!, (sizes.get(id!) ?? new Set()).add(size!));
    }
    expect(
      [...sizes.values()].map((s) => s.size),
      resizes.slice(before).join(', '),
    ).toEqual([1, 1]);
  } finally {
    await app.close();
  }
});
