import {
  expect,
  test,
  type Locator,
  type Page,
  agentsEnv,
  bayPage,
  createRepo,
  launch,
  mockFolderPicker,
  repoBays,
  violations,
} from './helpers';

/** Rows the shell sees in the terminal within `scope`, read with `stty size`. */
async function rows(bay: Page, scope: Page | Locator = bay): Promise<number> {
  let rows = 0;
  await expect(async () => {
    await scope.locator('.xterm-helper-textarea').focus();
    await bay.keyboard.type('clear; stty size\n');
    const text = (await scope.locator('.xterm-rows').innerText()).trim();
    rows = Number(text.split(/\s+/)[0]);
    expect(rows).toBeGreaterThan(0);
  }).toPass({ timeout: 10_000 });
  return rows;
}

test('the session header collapses to its first row for all sessions and stays so', async () => {
  const repo = createRepo('head');
  const env = agentsEnv();
  const first = await launch({ bayDirs: [repoBays], env });
  const { app, shell } = first;
  // Room for two fields of 60 × 16 side by side, as in grid.spec.ts.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setBounds({ x: 0, y: 0, width: 1728, height: 1080 }),
  );
  await shell.getByRole('button', { name: 'Agents' }).click();
  const bay = await bayPage(app, 'agents/dist/ui');
  await mockFolderPicker(app, repo);
  await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
  await bay.getByRole('button', { name: 'Neue Session in head' }).click();
  const field = bay.getByRole('textbox', { name: 'Beschreibung' });
  await field.fill('Kopf');
  await field.press('Enter');
  const pane = bay.getByRole('region', { name: 'Session Kopf' });
  await expect(pane.getByRole('button', { name: 'Job planen' })).toBeVisible();

  const before = await rows(bay);
  const fold = pane.getByRole('button', { name: 'Kopfbereich einklappen' });
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  for (const colorScheme of ['light', 'dark'] as const) {
    await bay.emulateMedia({ colorScheme });
    expect(await violations(bay), `expanded header (${colorScheme})`).toEqual([]);
  }
  await bay.emulateMedia({ colorScheme: 'light' });
  await pane.screenshot({ path: test.info().outputPath('header-expanded.png') });

  // By keyboard: the toggle keeps the focus in both directions.
  await fold.focus();
  await bay.keyboard.press('Enter');
  const unfold = pane.getByRole('button', { name: 'Kopfbereich ausklappen' });
  await expect(unfold).toBeFocused();
  await expect(unfold).toHaveAttribute('aria-expanded', 'false');
  await expect(pane.getByRole('button', { name: 'Job planen' })).toBeHidden();
  await expect(pane.getByRole('list', { name: 'Session-Daten' })).toBeHidden();
  await expect(field).toBeVisible();
  // The terminal takes the freed room and the shell gets the new rows.
  await expect.poll(() => rows(bay)).toBeGreaterThan(before);
  for (const colorScheme of ['light', 'dark'] as const) {
    await bay.emulateMedia({ colorScheme });
    expect(await violations(bay), `collapsed header (${colorScheme})`).toEqual([]);
  }
  await bay.emulateMedia({ colorScheme: 'light' });
  await pane.screenshot({ path: test.info().outputPath('header-collapsed.png') });

  // A second session in a second, focused field shares the collapsed header.
  await bay.getByRole('button', { name: 'Feld hinzufügen' }).click();
  await bay.getByRole('button', { name: 'Neue Session in head' }).click();
  await expect(bay.locator('.field[data-focused]').getByRole('region')).toBeVisible();
  await expect(bay.getByRole('button', { name: 'Kopfbereich ausklappen' })).toHaveCount(2);
  await expect(bay.getByRole('button', { name: 'Job planen' })).toHaveCount(0);
  await expect(bay.getByRole('list', { name: 'Session-Daten' })).toHaveCount(0);
  await app.close();

  const second = await launch({ bayDirs: [repoBays], env, userData: first.userData });
  try {
    // Saved bounds larger than the display are not restored (CI): without the same window the
    // grid could stack the fields when collapsed and place them side by side when expanded.
    await second.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setBounds({ x: 0, y: 0, width: 1728, height: 1080 }),
    );
    await second.shell.getByRole('button', { name: 'Agents' }).click();
    const restored = await bayPage(second.app, 'agents/dist/ui');
    const focused = restored.locator('.field[data-focused]');
    const unfoldAgain = focused.getByRole('button', { name: 'Kopfbereich ausklappen' });
    await expect(unfoldAgain).toBeVisible();
    await expect(restored.getByRole('button', { name: 'Kopfbereich ausklappen' })).toHaveCount(2);
    await expect(restored.getByRole('button', { name: 'Job planen' })).toHaveCount(0);
    const collapsedRows = await rows(restored, focused);
    await unfoldAgain.focus();
    await restored.keyboard.press('Space');
    await expect(focused.getByRole('button', { name: 'Kopfbereich einklappen' })).toBeFocused();
    await expect(restored.getByRole('button', { name: 'Job planen' })).toHaveCount(2);
    await expect.poll(() => rows(restored, focused)).toBeLessThan(collapsedRows);
  } finally {
    await second.app.close();
  }
});

test('collapsed headers leave room for more fields of 60 × 16 characters', async () => {
  const repo = createRepo('rows');
  const { app, shell } = await launch({ bayDirs: [repoBays], env: agentsEnv() });
  try {
    // The default resolution of a 16" MacBook Pro, as in grid.spec.ts.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setBounds({ x: 0, y: 0, width: 1728, height: 1080 }),
    );
    await shell.getByRole('button', { name: 'Agents' }).click();
    const bay = await bayPage(app, 'agents/dist/ui');
    await mockFolderPicker(app, repo);
    await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
    const add = bay.getByRole('button', { name: 'Feld hinzufügen' });
    const field = (n: number) => bay.getByRole('group', { name: `Feld ${n}` });
    const open = async (n: number) => {
      if (n > 1) await add.click();
      await bay.getByRole('button', { name: 'Neue Session in rows' }).click();
      await expect(field(n).getByRole('region', { name: /^Session/ })).toBeVisible();
    };

    // Expanded: two fields side by side fill the window.
    await open(1);
    await open(2);
    await expect(add).toHaveAttribute('aria-disabled', 'true');

    // Collapsed: a second row of two fields fits.
    await field(1).getByRole('button', { name: 'Kopfbereich einklappen' }).click();
    await expect(add).toHaveAttribute('aria-disabled', 'false');
    await open(3);
    await open(4);
    await expect(add).toHaveAttribute('aria-disabled', 'true');
    const [one, three] = await Promise.all([1, 3].map((n) => field(n).boundingBox()));
    expect(three!.y).toBeGreaterThan(one!.y);

    // A field of exactly the (collapsed) minimum size still holds 60 × 16 characters.
    await bay.evaluate(() => {
      const grid = document.querySelector<HTMLElement>('.grid')!;
      const one = document.querySelector<HTMLElement>('[aria-label="Feld 1"]')!;
      one.style.width = `${grid.dataset.minWidth}px`;
      one.style.height = `${grid.dataset.minHeight}px`;
    });
    await expect(async () => {
      await field(1).locator('.xterm-helper-textarea').focus();
      await bay.keyboard.type('clear; stty size\n');
      const text = (await field(1).locator('.xterm-rows').innerText()).trim();
      const [rows, cols] = text.split(/\s+/).map(Number);
      expect(rows).toBeGreaterThanOrEqual(16);
      expect(cols).toBeGreaterThanOrEqual(60);
    }).toPass({ timeout: 10_000 });

    for (const colorScheme of ['light', 'dark'] as const) {
      await bay.emulateMedia({ colorScheme });
      expect(await violations(bay), `four fields, collapsed (${colorScheme})`).toEqual([]);
    }

    // Expanded again, the grid lays out anew: the larger minimum counts once more.
    const collapsedMin = Number(await bay.locator('.grid').getAttribute('data-min-height'));
    await field(2).getByRole('button', { name: 'Kopfbereich ausklappen' }).click();
    await expect
      .poll(async () => Number(await bay.locator('.grid').getAttribute('data-min-height')))
      .toBeGreaterThan(collapsedMin);
    await expect(add).toHaveAttribute('aria-disabled', 'true');
  } finally {
    await app.close();
  }
});
