import {
  expect,
  test,
  type Page,
  agentsEnv,
  bayPage,
  createRepo,
  launch,
  mockFolderPicker,
  repoBays,
  violations,
} from './helpers';

/** Rows the shell sees in the focused field, read with `stty size`. */
async function rows(bay: Page): Promise<number> {
  let rows = 0;
  await expect(async () => {
    await bay.locator('.xterm-helper-textarea').focus();
    await bay.keyboard.type('clear; stty size\n');
    const text = (await bay.locator('.xterm-rows').innerText()).trim();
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

  // A second session shares the collapsed header.
  await bay.getByRole('button', { name: 'Neue Session in head' }).click();
  await expect(bay.getByRole('button', { name: 'Kopfbereich ausklappen' })).toHaveCount(1);
  await expect(bay.getByRole('button', { name: 'Job planen' })).toBeHidden();
  await app.close();

  const second = await launch({ bayDirs: [repoBays], env, userData: first.userData });
  try {
    await second.shell.getByRole('button', { name: 'Agents' }).click();
    const restored = await bayPage(second.app, 'agents/dist/ui');
    const unfoldAgain = restored.getByRole('button', { name: 'Kopfbereich ausklappen' });
    await expect(unfoldAgain).toBeVisible();
    await expect(restored.getByRole('button', { name: 'Job planen' })).toBeHidden();
    const collapsedRows = await rows(restored);
    await unfoldAgain.focus();
    await restored.keyboard.press('Space');
    await expect(restored.getByRole('button', { name: 'Kopfbereich einklappen' })).toBeFocused();
    await expect(restored.getByRole('button', { name: 'Job planen' })).toBeVisible();
    await expect.poll(() => rows(restored)).toBeLessThan(collapsedRows);
  } finally {
    await second.app.close();
  }
});
