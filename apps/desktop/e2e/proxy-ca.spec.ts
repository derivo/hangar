import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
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
  shellOutput,
  violations,
  type Page,
} from './helpers';

// Step 6 of the proxy bay with a real mitmdump: HAR export, CA renewal, pass-through (ADR 0049).

const tools = (() => {
  try {
    const mitmdump = execFileSync('sh', ['-c', 'command -v mitmdump'], { encoding: 'utf8' }).trim();
    execFileSync('openssl', ['version']);
    return { mitmdump, missing: '' };
  } catch {
    return { mitmdump: '', missing: 'mitmdump or openssl not found' };
  }
})();
if (tools.missing && process.env.CI) throw new Error(`proxy E2E: ${tools.missing}`);

/** A test CA and a certificate for 127.0.0.1 signed by it (as in `proxy.spec.ts`). */
function certificates(dir: string) {
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  openssl(
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
    ...['-keyout', 'ca.key', '-out', 'ca.pem', '-subj', '/CN=Hangar E2E CA'],
    ...['-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign'],
  );
  writeFileSync(
    join(dir, 'ext.cnf'),
    'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n',
  );
  openssl(
    ...['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr'],
    ...['-subj', '/CN=127.0.0.1'],
  );
  openssl(
    ...['x509', '-req', '-in', 'srv.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial'],
    ...['-out', 'srv.pem', '-days', '2', '-extfile', 'ext.cnf'],
  );
}

async function a11y(page: Page, what: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await violations(page), `${what} (${colorScheme})`).toEqual([]);
  }
}

test.describe(`proxy step 6${tools.missing ? ` (skipped: ${tools.missing})` : ''}`, () => {
  test.skip(!!tools.missing, tools.missing);

  test('exports HAR, renews the CA (running shell fails TLS and is named, a restarted one works) and passes a pinned host through', async () => {
    test.setTimeout(180_000);
    const tmp = mkdtempSync(join(tmpdir(), 'hangar-e2e-proxy6-'));
    certificates(tmp);
    const upstream = createServer(
      { key: readFileSync(join(tmp, 'srv.key')), cert: readFileSync(join(tmp, 'srv.pem')) },
      (_req, res) => res.end('hallo'),
    );
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const port = (upstream.address() as AddressInfo).port;
    const userData = mkdtempSync(join(tmpdir(), 'hangar-e2e-'));
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({
        bays: ['dev.hangar.agents', 'dev.hangar.proxy'],
        baySettings: {
          'dev.hangar.proxy': { mitmdumpPath: tools.mitmdump, upstreamCaFile: join(tmp, 'ca.pem') },
        },
      }),
    );
    writeFileSync(join(userData, 'view.json'), JSON.stringify({ selected: 'dev.hangar.agents' }));
    const repo = createRepo('shop');
    const { app, shell } = await launch({ userData, bayDirs: [repoBays], env: agentsEnv() });
    const downloads = join(tmp, 'downloads');
    try {
      // Electron would ask where to save: the test answers with a folder.
      await app.evaluate(({ app: electron }, dir) => {
        electron.on('session-created', (s) =>
          s.on('will-download', (_e, item) => item.setSavePath(`${dir}/${item.getFilename()}`)),
        );
      }, downloads);
      await app.evaluate(({ webContents }, dir) => {
        for (const s of new Set(webContents.getAllWebContents().map((wc) => wc.session)))
          s.on('will-download', (_e, item) => item.setSavePath(`${dir}/${item.getFilename()}`));
      }, downloads);

      const agents = await bayPage(app, 'agents/dist/ui');
      await mockFolderPicker(app, repo);
      await agents.getByRole('button', { name: 'Projekt hinzufügen' }).click();
      await agents.getByRole('button', { name: /^shop / }).click();
      const watch = agents.getByRole('checkbox', { name: 'Verkehr beobachten' });
      await watch.click();
      await expect(watch).toBeChecked();
      await agents.getByRole('button', { name: 'Neue Session in shop' }).click();
      const url = `https://127.0.0.1:${port}/`;
      // NO_PROXY names 127.0.0.1 (Hangar's MCP server); the test server lies there too.
      const fetchOnce = (name: string) =>
        shellOutput(
          agents,
          `{ NO_PROXY= no_proxy= curl -sS -H "Authorization: Bearer geheim-e2e-123" ${url} 2>&1; echo " exit:$?"; }`,
          join(tmp, name),
        );
      expect(await fetchOnce('before')).toBe('hallo exit:0');

      await shell.getByRole('button', { name: 'Proxy' }).click();
      const proxy = await bayPage(app, 'proxy/dist/ui');
      await proxy.getByText(`127.0.0.1:${port}/`).first().waitFor();

      // HAR export of the shown rows, by keyboard; the bodies warning is in the dialog.
      const exportButton = proxy.getByRole('button', { name: 'Als HAR exportieren' });
      await exportButton.focus();
      await proxy.keyboard.press('Enter');
      const dialog = proxy.getByRole('dialog', { name: 'Als HAR exportieren' });
      await expect(dialog).toContainText('Bodies sind nicht geschwärzt');
      await expect(dialog.getByRole('radio', { name: 'Gezeigte Anfragen (1)' })).toBeChecked();
      await a11y(proxy, 'export dialog');
      // Escape closes it and gives the focus back.
      await proxy.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(exportButton).toBeFocused();
      await proxy.keyboard.press('Enter');
      await proxy.keyboard.press('Tab'); // the selection radio is disabled: on to Cancel
      await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
      await proxy.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: 'HAR speichern' })).toBeFocused();
      await proxy.keyboard.press('Enter');
      await expect.poll(() => existsSync(downloads) && readdirSync(downloads).length).toBe(1);
      const file = join(downloads, readdirSync(downloads)[0]!);
      expect(file).toMatch(/hangar-proxy-.*\.har$/);
      await expect.poll(() => readFileSync(file, 'utf8').length > 0).toBe(true);
      const text = readFileSync(file, 'utf8');
      const har = JSON.parse(text) as {
        log: { version: string; comment: string; entries: { request: { url: string } }[] };
      };
      expect(har.log.version).toBe('1.2');
      expect(har.log.comment).toContain('Bodies are not redacted');
      expect(har.log.entries.map((e) => e.request.url)).toEqual([url]);
      expect(text).not.toContain('geheim-e2e-123');

      // Renew the CA: confirm in the dialog.
      await proxy.getByRole('button', { name: 'CA erneuern' }).click();
      const renew = proxy.getByRole('dialog', { name: 'Proxy-CA erneuern' });
      await expect(renew).toContainText('laufende beobachtete Shells vertrauen ihr nicht');
      await a11y(proxy, 'renew dialog');
      await renew.getByRole('button', { name: 'CA erneuern' }).click();
      await expect(renew).toBeHidden();
      // The running shell is named in the proxy bay.
      const nav = proxy.getByRole('navigation', { name: 'Beobachtete Sessions' });
      await expect(nav).toContainText('neu starten, um der neuen CA zu vertrauen', {
        timeout: 20_000,
      });
      await expect(proxy.getByRole('status').first()).toContainText('Läuft');
      await a11y(proxy, 'session named after renewal');

      // The running shell trusts the old CA only: TLS through the proxy fails.
      await shell.getByRole('button', { name: 'Agents' }).click();
      const failed = await fetchOnce('stale');
      expect(failed).toMatch(/SSL certificate problem|certificate/i);
      expect(failed).toMatch(/exit:60$/);
      // Restarted, it trusts the new CA.
      await agents
        .getByTestId(/^session-/)
        .first()
        .click({ button: 'right' });
      await agents.getByRole('menuitem', { name: 'Shell neu starten' }).click();
      await expect(async () => {
        expect(await fetchOnce('restarted')).toBe('hallo exit:0');
      }).toPass({ timeout: 60_000 });
      await shell.getByRole('button', { name: 'Proxy' }).click();
      await expect(nav).not.toContainText('neu starten', { timeout: 20_000 });

      // Pinning: a client that trusts only the server's own CA rejects mitmproxy's certificate.
      await shell.getByRole('button', { name: 'Agents' }).click();
      const pinned = (name: string) =>
        shellOutput(
          agents,
          `{ NO_PROXY= no_proxy= curl -sS --cacert ${join(tmp, 'ca.pem')} ${url} 2>&1; echo " exit:$?"; }`,
          join(tmp, name),
        );
      expect(await pinned('pinned')).toMatch(/exit:60$/);
      await shell.getByRole('button', { name: 'Proxy' }).click();
      const failedRow = proxy.getByRole('button', {
        name: new RegExp(`CONNECT 127\\.0\\.0\\.1:${port}`),
      });
      await failedRow.first().click();
      const pass = proxy.getByRole('button', { name: `Host durchreichen: 127.0.0.1:${port}` });
      await expect(pass).toHaveAccessibleDescription(/ab der nächsten Verbindung ohne Mitlesen/);
      await a11y(proxy, 'pass-through action');
      await pass.focus();
      await proxy.keyboard.press('Enter');
      await expect(proxy.getByText('Durchgereicht ab der nächsten Verbindung.')).toBeVisible();
      const list = proxy.getByRole('list', { name: 'Durchgereichte Hosts' });
      await expect(list).toContainText(`127.0.0.1:${port}`);
      await a11y(proxy, 'passed-through hosts');
      // From the next connection: the client sees the server's own certificate.
      await shell.getByRole('button', { name: 'Agents' }).click();
      expect(await pinned('passed')).toBe('hallo exit:0');
      await shell.getByRole('button', { name: 'Proxy' }).click();
      await expect(
        proxy.getByRole('button', {
          name: new RegExp(`CONNECT 127\\.0\\.0\\.1:${port}, Status Tunnel`),
        }),
      ).toBeVisible({ timeout: 20_000 });

      // 200 % zoom: the header actions and the list stay reachable without horizontal scrolling.
      const width = await proxy.evaluate(() => innerWidth);
      await app.evaluate(({ webContents }) => {
        for (const wc of webContents.getAllWebContents()) wc.setZoomFactor(2);
      });
      await proxy.waitForFunction((w) => innerWidth <= w / 2 + 1, width);
      for (const name of [
        'Als HAR exportieren',
        'CA erneuern',
        `Nicht mehr durchreichen: 127.0.0.1:${port}`,
      ]) {
        const button = proxy.getByRole('button', { name });
        await button.scrollIntoViewIfNeeded();
        await expect(button, name).toBeInViewport();
      }
      await exportButton.click();
      await expect(dialog.getByRole('button', { name: 'HAR speichern' })).toBeInViewport();
      await proxy.keyboard.press('Escape');
      const overflow = await proxy.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, 'horizontal overflow in CSS px').toBeLessThanOrEqual(0);
    } finally {
      await app.close();
      upstream.close();
      rmSync(tmp, { recursive: true, force: true });
      rmSync(userData, { recursive: true, force: true });
    }
  });
});
