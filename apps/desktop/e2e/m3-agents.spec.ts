import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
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
} from './helpers';

test('add a project, start a session and run a command in its shell', async () => {
  const repo = createRepo('shop');
  const { app, shell } = await launch({ bayDirs: [repoBays], env: agentsEnv() });
  try {
    await shell.getByRole('button', { name: 'Agents' }).click();
    const bay = await bayPage(app, 'agents/dist/ui');

    await mockFolderPicker(app, repo);
    await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
    await bay.getByRole('button', { name: 'Neue Session in shop' }).click();

    const terminal = bay.locator('.xterm-rows');
    await expect(terminal).toBeVisible();
    await bay.locator('.xterm-helper-textarea').focus();
    await bay.keyboard.type(
      'echo "hangar-$((40+2))" && git rev-parse --abbrev-ref HEAD && pwd -P\n',
    );
    await expect(terminal).toContainText('hangar-42');
    // ADR 0022: the shell starts in the project folder, on its branch, without a worktree.
    await expect(terminal).toContainText('main');
    await expect(terminal).toContainText(realpathSync(repo));
  } finally {
    await app.close();
  }
});

test('a folder without Git is a project: sessions run in it, git state is not offered', async () => {
  const plain = mkdtempSync(join(tmpdir(), 'hangar-e2e-plain-'));
  const { app, shell } = await launch({ bayDirs: [repoBays], env: agentsEnv() });
  try {
    await shell.getByRole('button', { name: 'Agents' }).click();
    const bay = await bayPage(app, 'agents/dist/ui');

    await mockFolderPicker(app, plain);
    await bay.getByRole('button', { name: 'Projekt hinzufügen' }).click();
    const name = realpathSync(plain).split('/').at(-1)!;
    await bay.getByRole('button', { name: `Neue Session in ${name}` }).click();

    const terminal = bay.locator('.xterm-rows');
    await expect(terminal).toBeVisible();
    await bay.locator('.xterm-helper-textarea').focus();
    await bay.keyboard.type('echo "plain-$((40+2))" && pwd -P\n');
    await expect(terminal).toContainText('plain-42');
    await expect(terminal).toContainText(realpathSync(plain));

    await bay.locator('.tree-project-open').click();
    await expect(
      bay.getByText(
        'Kein Git-Repository: Sessions laufen im Ordner, Worktrees, Änderungen und Branches gibt es hier nicht.',
      ),
    ).toBeVisible();
    await expect(bay.getByRole('heading', { name: 'Verwaiste Branches' })).toHaveCount(0);
    for (const colorScheme of ['light', 'dark'] as const) {
      await bay.emulateMedia({ colorScheme });
      expect(await violations(bay), `project without Git (${colorScheme})`).toEqual([]);
    }
  } finally {
    await app.close();
    rmSync(plain, { recursive: true, force: true });
  }
});
