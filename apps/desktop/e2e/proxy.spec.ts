import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  expect,
  test,
  agentsEnv,
  answerDialog,
  bayPage,
  createRepo,
  launch,
  mockFolderPicker,
  repoBays,
  shellOutput,
  violations,
} from './helpers';

// The proxy bay before step 3: its engine starts only with the first watched session (ADR 0049).
test('the proxy bay shows its engine stopped until a session is watched', async () => {
  const { app, shell } = await launch({ bayDirs: [repoBays] });
  try {
    await shell.getByRole('button', { name: 'Proxy' }).click();
    const page = await bayPage(app, 'proxy/dist/ui');
    await expect(page.getByRole('heading', { name: 'Proxy' })).toBeVisible();
    await expect(page.getByRole('status')).toHaveText(
      'Proxy-Engine: Gestoppt – startet mit der ersten beobachteten Session',
    );
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      expect(await violations(page), `proxy (${colorScheme})`).toEqual([]);
    }
    // The settings of the flow store (step 4) in the app's settings.
    await shell.getByRole('button', { name: 'Einstellungen' }).click();
    await expect(
      shell.getByRole('textbox', { name: 'Höchstzahl gespeicherter Anfragen' }),
    ).toHaveValue('5000');
    await expect(
      shell.getByRole('textbox', { name: 'Höchstgröße des Speichers (MB)' }),
    ).toHaveValue('200');
    const rules = shell.getByRole('textbox', { name: 'Klassen (Regeln)' });
    await expect(rules).toHaveValue('');
    await expect(rules).toHaveAccessibleDescription(/Regeln durch ; getrennt/);
    for (const colorScheme of ['light', 'dark'] as const) {
      await shell.emulateMedia({ colorScheme });
      expect(await violations(shell), `settings (${colorScheme})`).toEqual([]);
    }
  } finally {
    await app.close();
  }
});

/** An MCP tool of the proxy bay, called as the agent holding `token`. */
async function proxyTool(token: string, mcpUrl: string, name: string, args = {}) {
  const res = await fetch(mcpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: `dev.hangar.proxy/${name}`, arguments: args },
    }),
  });
  const { result, error } = (await res.json()) as {
    result?: { isError?: boolean; content: { text: string }[] };
    error?: { message: string };
  };
  if (!result) throw new Error(`${res.status} ${error?.message}`);
  if (result.isError) throw new Error(result.content[0]!.text);
  return JSON.parse(result.content[0]!.text) as unknown;
}

/** `mitmdump` and `openssl`, or why the test cannot run. */
const tools = (() => {
  try {
    const mitmdump = execFileSync('sh', ['-c', 'command -v mitmdump'], { encoding: 'utf8' }).trim();
    execFileSync('openssl', ['version']);
    return { mitmdump, missing: '' };
  } catch {
    return { mitmdump: '', missing: 'mitmdump or openssl not found' };
  }
})();
// CI installs mitmproxy: there a skip would hide a missing test.
if (tools.missing && process.env.CI) throw new Error(`proxy E2E: ${tools.missing}`);

/** A test CA and a certificate for 127.0.0.1 signed by it, as in the engine test of step 2. */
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

test.describe(`a watched session${tools.missing ? ` (skipped: ${tools.missing})` : ''}`, () => {
  test.skip(!!tools.missing, tools.missing);

  test('runs through the proxy and shows its flows; Hangar’s MCP server stays direct (ADR 0049, steps 3 and 4)', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'hangar-e2e-proxy-'));
    // The test CA goes to mitmproxy only: the shell trusts the server only through the proxy.
    certificates(tmp);
    const seen: IncomingHttpHeaders[] = [];
    const upstream = createServer(
      { key: readFileSync(join(tmp, 'srv.key')), cert: readFileSync(join(tmp, 'srv.pem')) },
      (req, res) => {
        seen.push(req.headers);
        res.end('hallo-durch-den-proxy');
      },
    );
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const port = (upstream.address() as AddressInfo).port;
    const userData = mkdtempSync(join(tmpdir(), 'hangar-e2e-'));
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({
        bays: ['dev.hangar.agents', 'dev.hangar.proxy'],
        baySettings: {
          'dev.hangar.proxy': {
            mitmdumpPath: tools.mitmdump,
            upstreamCaFile: join(tmp, 'ca.pem'),
          },
        },
      }),
    );
    writeFileSync(join(userData, 'view.json'), JSON.stringify({ selected: 'dev.hangar.agents' }));
    const repo = createRepo('shop');
    const { app, shell } = await launch({ userData, bayDirs: [repoBays], env: agentsEnv() });
    try {
      const agents = await bayPage(app, 'agents/dist/ui');
      await mockFolderPicker(app, repo);
      await agents.getByRole('button', { name: 'Projekt hinzufügen' }).click();
      await agents.getByRole('button', { name: /^shop / }).click();
      const watch = agents.getByRole('checkbox', { name: 'Verkehr beobachten' });
      await expect(watch).toHaveAccessibleDescription(
        'Neue Sessions dieses Projekts laufen über die Proxy-Bay, die ihre Anfragen zeigt.',
      );
      // By keyboard: focus and Space.
      await watch.focus();
      await agents.keyboard.press('Space');
      await expect(watch).toBeChecked();
      for (const colorScheme of ['light', 'dark'] as const) {
        await agents.emulateMedia({ colorScheme });
        expect(await violations(agents), `overview (${colorScheme})`).toEqual([]);
      }
      await agents.getByRole('button', { name: 'Neue Session in shop' }).click();

      const proxyPort = Number(
        await shellOutput(agents, 'printf %s "$HTTPS_PROXY" | sed "s/.*://"', join(tmp, 'port')),
      );
      expect(proxyPort).toBeGreaterThan(0);
      // NO_PROXY names 127.0.0.1 for Hangar's MCP server; the test server lies there too, so
      // this one request clears it (step 2 tested the same way).
      expect(
        await shellOutput(
          agents,
          `NO_PROXY= no_proxy= curl -sS -w " %{remote_port}" https://127.0.0.1:${port}/`,
          join(tmp, 'through'),
        ),
      ).toBe(`hallo-durch-den-proxy ${proxyPort}`);
      expect(seen).toHaveLength(1);
      expect(seen[0]!['proxy-authorization']).toBeUndefined();
      // Hangar's MCP server: straight to its own port, never the proxy's.
      const mcpPort = await shellOutput(
        agents,
        'curl -s -o /dev/null -w "%{remote_port}" -X POST "$HANGAR_MCP_URL"',
        join(tmp, 'direct'),
      );
      expect(mcpPort).not.toBe(String(proxyPort));
      expect(mcpPort).toMatch(/^\d+$/);

      // The context menu: switched off by keyboard, it applies at the next start.
      const entry = agents.getByTestId(/^session-/).first();
      const item = agents.getByRole('menuitemcheckbox', {
        name: 'Verkehr beobachten – ab dem nächsten Start',
      });
      await entry.click({ button: 'right' });
      await expect(item).toHaveAttribute('aria-checked', 'true');
      for (const colorScheme of ['light', 'dark'] as const) {
        await agents.emulateMedia({ colorScheme });
        expect(await violations(agents), `menu (${colorScheme})`).toEqual([]);
      }
      await item.focus();
      await agents.keyboard.press('Enter');
      await expect(item).toBeHidden();
      await entry.click({ button: 'right' });
      await expect(item).toHaveAttribute('aria-checked', 'false');
      await expect(item).toHaveAccessibleDescription('gilt ab dem nächsten Start');
      await agents.keyboard.press('Escape');

      // Step 4: the flow appears under its project and session, the MCP request does not.
      const [tokenA, mcpUrl] = (
        await shellOutput(agents, 'echo "$HANGAR_TOKEN $HANGAR_MCP_URL"', join(tmp, 'a'))
      ).split(' ') as [string, string];
      const url = `https://127.0.0.1:${port}/`;
      await shell.getByRole('button', { name: 'Proxy' }).click();
      const proxy = await bayPage(app, 'proxy/dist/ui');
      type State = {
        projects: { name: string; sessions: { key: string; counters: { requests: number } }[] }[];
      };
      const state = () => proxy.evaluate(() => window.hangar.invoke('state')) as Promise<State>;
      await expect.poll(async () => (await state()).projects.map((p) => p.name)).toEqual(['shop']);
      const [watchedSession] = (await state()).projects[0]!.sessions;
      expect(watchedSession!.counters.requests).toBe(1);
      const rows = (await proxy.evaluate(
        (session) => window.hangar.invoke('flows', { session, limit: 10 }),
        watchedSession!.key,
      )) as { flows: { url: string; status: number; session: string }[] };
      expect(rows.flows).toEqual([expect.objectContaining({ url, status: 200 })]);

      // flow.list over MCP: the session's token gets the flow, another session's token not.
      await answerDialog(app, 'Dauerhaft erlauben');
      const own = (await proxyTool(tokenA, mcpUrl, 'flow.list')) as {
        flows: { id: string; url: string }[];
      };
      expect(own.flows.map((f) => f.url)).toEqual([url]);
      await shell.getByRole('button', { name: 'Agents' }).click();
      const pane = agents.locator('section.pane:visible');
      const paneA = await pane.getAttribute('aria-label');
      await agents.getByRole('button', { name: 'Neue Session in shop' }).click();
      // Typed before the field shows the new session, keys would go to the first one.
      await expect(pane).not.toHaveAttribute('aria-label', paneA!);
      // A watched shell starts only after the proxy bay answered; keys typed meanwhile wait for it.
      const tokenB = await shellOutput(agents, 'echo "$HANGAR_TOKEN"', join(tmp, 'b'));
      expect(tokenB).toMatch(/^\S{20,}$/);
      expect(tokenB, 'token of the second session').not.toBe(tokenA);
      expect(await proxyTool(tokenB, mcpUrl, 'flow.list')).toEqual({ flows: [], more: false });
      await expect(proxyTool(tokenB, mcpUrl, 'flow.get', { id: own.flows[0]!.id })).rejects.toThrow(
        'Unknown flow',
      );
    } finally {
      await app.close();
      upstream.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
