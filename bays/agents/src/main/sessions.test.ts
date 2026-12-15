import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  restoreMarker,
  restoreSuffix,
  HELD_INPUT_MS,
  PENDING_INPUT_LIMIT,
  SCROLLBACK_LIMIT,
  SIZE_WAIT_MS,
  SessionManager,
  trimScrollback,
  validateEnv,
  inheritedCa,
  withCliPath,
  withProxy,
  type ManagerDeps,
} from './sessions';
import { gitEnv } from './git';
import { createTempRepo, PLAIN_SHELL, WIN } from './test-repo';
import { fakeSpawn } from './test-pty';
import type { EnvValue, StateView } from './types';

let deps: ManagerDeps & {
  spawn: ReturnType<typeof fakeSpawn>;
  emit: Mock<ManagerDeps['emit']>;
  allocatePort: Mock<ManagerDeps['allocatePort']>;
  notify: Mock<ManagerDeps['notify']>;
  setBadge: Mock<ManagerDeps['setBadge']>;
  setRunning: Mock<ManagerDeps['setRunning']>;
};
let clock: number;
let repo: string;

beforeEach(() => {
  clock = 1_000_000;
  repo = createTempRepo('my-app');
  let port = 40_000;
  deps = {
    dataDir: mkdtempSync(join(tmpdir(), 'hangar-agents-')),
    spawn: fakeSpawn(),
    shell: { file: '/bin/zsh', args: ['-l'] },
    emit: vi.fn(),
    allocatePort: vi.fn(async () => (port += 10)),
    now: () => clock,
    registerAgent: vi.fn((id: string) => ({
      token: `token-${id}`,
      mcpUrl: 'http://127.0.0.1:9/mcp',
      cliDir: '/hangar/bin',
    })),
    unregisterAgent: vi.fn(),
    notify: vi.fn(),
    setBadge: vi.fn(),
    setRunning: vi.fn(),
  };
});

async function withSession(env: Record<string, EnvValue> = {}) {
  const manager = new SessionManager(deps);
  const project = await manager.addProject(repo);
  const session = await manager.createSession(project.id, env);
  return { manager, project, session, pty: deps.spawn.all.at(-1)! };
}

describe('projects', () => {
  it('adds a repository by any folder inside it and persists it', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    expect(project).toMatchObject({ name: 'my-app', path: repo });
    expect(new SessionManager(deps).view().projects).toEqual([project]);
    expect(deps.emit).toHaveBeenCalledWith('state', { projects: [project], sessions: [] });
  });

  it('rejects duplicates and paths that are no folder', async () => {
    const manager = new SessionManager(deps);
    await manager.addProject(repo);
    await expect(manager.addProject(repo)).rejects.toThrow('Projekt ist bereits hinzugefügt');
    const missing = join(tmpdir(), 'hangar-missing-folder');
    await expect(manager.addProject(missing)).rejects.toThrow(`Kein Ordner: ${missing}`);
    await expect(manager.addProject(join(repo, 'README.md'))).rejects.toThrow('Kein Ordner');
  });

  it('adds a folder without Git as its real path, with plain sessions only', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'hangar-plain-'));
    mkdirSync(join(plain, 'sub'));
    const manager = new SessionManager(deps);
    // A link or `..` leads to the same real folder: added once.
    const project = await manager.addProject(join(plain, 'sub', '..'));
    expect(project).toMatchObject({ path: realpathSync(plain), git: false });
    await expect(manager.addProject(plain)).rejects.toThrow('Projekt ist bereits hinzugefügt');

    const session = await manager.createSession(project.id, {}, 'project');
    expect(session).toMatchObject({ worktreePath: realpathSync(plain), branch: '' });
    expect(deps.spawn.all.at(-1)!.options.cwd).toBe(realpathSync(plain));
    // No Git: no worktree, no `info/exclude`, nothing to show and no branch to delete.
    await expect(manager.createSession(project.id)).rejects.toThrow(
      'Project has no Git repository',
    );
    expect(await manager.projectDetails(project.id)).toEqual({ worktrees: [], orphans: [] });
    await expect(manager.deleteBranch(project.id, 'hangar/x')).rejects.toThrow();
    expect(existsSync(join(plain, '.git'))).toBe(false);
    await manager.closeSession(session.id);
    expect(existsSync(plain)).toBe(true);
  });

  it('rejects a duplicate whose stored path is spelled differently (C:/… before repoRoot resolved)', async () => {
    writeFileSync(
      join(deps.dataDir, 'state.json'),
      JSON.stringify({ projects: [{ id: 'p', name: 'my-app', path: `${repo}/` }], sessions: [] }),
    );
    await expect(new SessionManager(deps).addProject(repo)).rejects.toThrow(
      'Projekt ist bereits hinzugefügt',
    );
  });

  it('moves a session within its project and persists it', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    const other = await manager.addProject(createTempRepo('other'));
    const [a, b] = [
      await manager.createSession(project.id),
      await manager.createSession(project.id),
    ];
    const x = await manager.createSession(other.id);
    const c = await manager.createSession(project.id);
    const order = (m: SessionManager) => m.view().sessions.map((s) => s.id);
    manager.moveSession(c.id, 0);
    // Only the sessions of the project change places; the index counts within it.
    expect(order(new SessionManager(deps))).toEqual([c.id, a.id, x.id, b.id]);
    expect(deps.emit).toHaveBeenLastCalledWith('state', expect.anything());
    manager.moveSession(c.id, 9);
    expect(order(manager)).toEqual([a.id, b.id, x.id, c.id]);
    manager.moveSession(x.id, 0);
    expect(order(manager)).toEqual([a.id, b.id, x.id, c.id]);
    expect(() => manager.moveSession('nope', 0)).toThrow('Unbekannte Session');
    for (const index of [-1, 1.5, Number.NaN, '1', undefined]) {
      expect(() => manager.moveSession(a.id, index as number)).toThrow('Ungültige Position');
    }
    expect(order(manager)).toEqual([a.id, b.id, x.id, c.id]);
    for (const s of [a, b, c, x]) await manager.closeSession(s.id);
  });

  it('moves a project to another place in the order and persists it', async () => {
    const manager = new SessionManager(deps);
    const [a, b, c] = [
      await manager.addProject(repo),
      await manager.addProject(createTempRepo('b')),
      await manager.addProject(createTempRepo('c')),
    ];
    const order = (m: SessionManager) => m.view().projects.map((p) => p.id);
    manager.moveProject(c.id, 0);
    expect(order(new SessionManager(deps))).toEqual([c.id, a.id, b.id]);
    expect(deps.emit).toHaveBeenLastCalledWith('state', expect.anything());
    // Past the end lands at the end.
    manager.moveProject(c.id, 9);
    expect(order(manager)).toEqual([a.id, b.id, c.id]);
    expect(() => manager.moveProject('nope', 0)).toThrow('Unbekanntes Projekt');
    // The index comes over IPC: anything but a whole number from 0 changes nothing.
    for (const index of [-1, 1.5, Number.NaN, '1', undefined]) {
      expect(() => manager.moveProject(a.id, index as number)).toThrow('Ungültige Position');
    }
    expect(order(manager)).toEqual([a.id, b.id, c.id]);
  });

  it('removing a project closes its sessions', async () => {
    const { manager, project, session, pty } = await withSession();
    await manager.removeProject(project.id);
    expect(pty.killed).toBe(true);
    expect(existsSync(session.worktreePath)).toBe(false);
    expect(manager.view()).toEqual({ projects: [], sessions: [] });
  });

  it('throws for unknown projects', async () => {
    await expect(new SessionManager(deps).createSession('nope')).rejects.toThrow(
      'Unbekanntes Projekt',
    );
  });
});

describe('sessions', () => {
  it('creates a worktree on its own branch and starts the shell inside it', async () => {
    const { session, pty } = await withSession({ FOO: 'bar' });
    expect(session.branch).toBe(`hangar/${session.id.slice(0, 8)}`);
    expect(session.worktreePath).toBe(
      join(deps.dataDir, 'worktrees', `my-app-${session.id.slice(0, 8)}`),
    );
    expect(readFileSync(join(session.worktreePath, 'README.md'), 'utf8')).toBe('# test\n');
    expect(pty.options).toMatchObject({
      file: '/bin/zsh',
      args: ['-l'],
      cwd: session.worktreePath,
    });
    expect(pty.options.env).toMatchObject({
      FOO: 'bar',
      TERM: 'xterm-256color',
      HANGAR_SESSION_ID: session.id,
      HANGAR_PROJECT: 'my-app',
      HANGAR_PORT_BASE: '40010',
      HANGAR_TOKEN: `token-${session.id}`,
      HANGAR_MCP_URL: 'http://127.0.0.1:9/mcp',
    });
    expect(pty.options.env.PATH!.startsWith(`/hangar/bin${delimiter}`)).toBe(true);
    expect(session).toMatchObject({ status: 'idle', description: '', statusbar: [] });
    expect(existsSync(join(session.worktreePath, '.mcp.json'))).toBe(true);
    expect(readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8')).toContain(
      '.claude/settings.local.json',
    );
  });

  it('starts a session in the project folder without a worktree, also after a restart (ADR 0022)', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    const worktrees = await manager.createSession(project.id);
    const first = await manager.createSession(project.id, {}, 'project');
    const second = await manager.createSession(project.id, {}, 'project');
    expect(first).toMatchObject({ place: 'project', worktreePath: project.path, branch: '' });
    expect(deps.spawn.all.at(-1)!.options.cwd).toBe(project.path);
    expect(existsSync(join(project.path, '.mcp.json'))).toBe(true);
    expect(worktrees.place).toBeUndefined();
    const details = await manager.projectDetails(project.id);
    expect(details.worktrees.find((w) => w.sessionId === first.id)).toMatchObject({ ahead: null });

    manager.shutdown();
    const next = new SessionManager(deps);
    next.restore();
    expect(deps.spawn.all.at(-1)!.options.cwd).toBe(project.path);

    // Closing leaves the project folder and Hangar's files there alone.
    expect(await next.closeSession(first.id)).toEqual({ worktreeRemoved: false });
    expect(existsSync(project.path)).toBe(true);
    expect(existsSync(join(project.path, '.mcp.json'))).toBe(true);
    expect(next.view().sessions.map((s) => s.id)).toEqual([worktrees.id, second.id]);
  });

  it('gives every session its own port block', async () => {
    const { manager, project } = await withSession();
    await manager.createSession(project.id);
    expect(deps.allocatePort).toHaveBeenLastCalledWith(new Set([40_010]));
    expect(manager.view().sessions.map((s) => s.portBase)).toEqual([40_010, 40_020]);
  });

  it('streams output to the UI, keeps scrollback and passes input/resizes through', async () => {
    const { manager, session, pty } = await withSession();
    pty.emitData('hello ');
    pty.emitData('world');
    // `end` counts all output so far: the UI keeps what is newer than its snapshot.
    expect(deps.emit).toHaveBeenCalledWith('session.data', {
      id: session.id,
      data: 'world',
      end: 11,
    });
    expect(manager.buffer(session.id)).toBe('hello world');
    expect(manager.snapshot(session.id)).toEqual({ data: 'hello world', end: 11 });
    manager.input(session.id, ' \x1b[A');
    expect(pty.written).toEqual([' \x1b[A']);
    manager.resize(session.id, 120, 0);
    expect(pty.size).toEqual([120, 1]);
    expect(manager.buffer('unknown')).toBe('');
  });

  it('starts a shell in the size the terminal last sent, also one sent before the shell ran', async () => {
    let answer: (values: Record<string, string>) => void = () => {};
    deps.resolveSecrets = vi.fn(() => new Promise<Record<string, string>>((r) => (answer = r)));
    const { manager, session } = await withSession({ TOKEN: { secret: 'GITHUB_TOKEN' } });
    // The terminal fits while the shell waits for the password.
    manager.resize(session.id, 180, 90);
    answer({ GITHUB_TOKEN: 'x' });
    await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
    expect(deps.spawn.all[0]!.size).toEqual([180, 90]);
    // A restarted shell keeps it; the terminal keeps its size and sends none.
    manager.restart(session.id);
    answer({ GITHUB_TOKEN: 'x' });
    await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(2));
    expect(deps.spawn.all[1]!.size).toEqual([180, 90]);
  });

  it('starts the shell of a new UI session in the first size its terminal sends', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    const session = await manager.createSession(project.id, {}, 'project', true);
    // No shell yet, but no "shell ended" either: the session is starting.
    expect(deps.spawn.all).toHaveLength(0);
    expect(manager.view().sessions[0]!.running).toBe(true);
    manager.input(session.id, 'ls\r');
    manager.resize(session.id, 74, 20);
    await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
    const pty = deps.spawn.all[0]!;
    expect(pty.size).toEqual([74, 20]);
    // Keys typed meanwhile go in once the shell printed.
    pty.emitData('$ ');
    expect(pty.written).toEqual(['ls\r']);
  });

  it('does not show a new UI session as starting once its password failed', async () => {
    deps.resolveSecrets = vi.fn(async () => Promise.reject(new Error('no vault')));
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    const session = await manager.createSession(
      project.id,
      { TOKEN: { secret: 'GITHUB_TOKEN' } },
      'project',
      true,
    );
    await vi.waitFor(() =>
      expect(deps.emit).toHaveBeenCalledWith('session.exit', { id: session.id, exitCode: -1 }),
    );
    expect(manager.view().sessions[0]!.running).toBe(false);
    // The UI hears it too (it ignores session.exit): the pane offers the restart.
    const states = deps.emit.mock.calls.filter(([name]) => name === 'state');
    expect((states.at(-1)![1] as StateView).sessions[0]!.running).toBe(false);
    expect(deps.spawn.all).toHaveLength(0);
  });

  it('ends the size wait of a new UI session on a restart', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    const session = await manager.createSession(project.id, {}, 'project', true);
    manager.restart(session.id);
    expect(deps.spawn.all).toHaveLength(1);
    // The restarted shell ends at once: ended, not still waiting for a size.
    deps.spawn.all[0]!.emitExit(1);
    expect(manager.view().sessions[0]!.running).toBe(false);
  });

  it('starts a new UI session in the default size when its terminal sends none', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const manager = new SessionManager(deps);
      const project = await manager.addProject(repo);
      const closed = await manager.createSession(project.id, {}, 'project', true);
      await manager.createSession(project.id, {}, 'project', true);
      await manager.closeSession(closed.id);
      await vi.advanceTimersByTimeAsync(SIZE_WAIT_MS);
      // Only the open session got a shell.
      expect(deps.spawn.all.map((p) => p.size)).toEqual([[100, 30]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies the status heuristic: output → working, 30 s quiet → idle', async () => {
    const { manager, session, pty } = await withSession();
    pty.emitData('x');
    expect(manager.view().sessions[0]!.status).toBe('working');
    clock += 29_000;
    manager.tick();
    expect(manager.view().sessions[0]!.status).toBe('working');
    clock += 1_000;
    manager.tick();
    expect(manager.view().sessions[0]!.status).toBe('idle');
    manager.setStatus(session.id, 'waiting');
    pty.emitData('spinner');
    clock += 60_000;
    manager.tick();
    expect(manager.view().sessions[0]!.status).toBe('waiting');
  });

  it('notifies when a session starts waiting and badges the number of waiting sessions', async () => {
    const { manager, session } = await withSession();
    await manager.update(session.id, { description: 'Login reparieren' });
    const second = await manager.createSession(manager.view().projects[0]!.id);
    expect(deps.setBadge).not.toHaveBeenCalled();

    manager.setStatus(session.id, 'waiting');
    expect(deps.notify).toHaveBeenCalledWith({
      title: 'Session wartet auf Eingabe',
      body: 'my-app: Login reparieren',
    });
    expect(deps.setBadge).toHaveBeenLastCalledWith(1);

    manager.setStatus(second.id, 'waiting');
    expect(deps.notify).toHaveBeenLastCalledWith({
      title: 'Session wartet auf Eingabe',
      body: `my-app: ${second.branch}`,
    });
    expect(deps.setBadge).toHaveBeenLastCalledWith(2);

    manager.setStatus(session.id, 'working');
    await manager.closeSession(second.id);
    expect(deps.setBadge).toHaveBeenLastCalledWith(0);
    expect(deps.notify).toHaveBeenCalledTimes(2);
    expect(deps.setBadge).toHaveBeenCalledTimes(4);
  });

  it('marks exited shells and restarts them on request', async () => {
    const { manager, session, pty } = await withSession();
    pty.emitExit(1);
    expect(deps.emit).toHaveBeenCalledWith('session.exit', { id: session.id, exitCode: 1 });
    expect(manager.view().sessions[0]!.running).toBe(false);
    manager.input(session.id, 'ignored');
    manager.restart(session.id);
    expect(deps.spawn.all).toHaveLength(2);
    expect(manager.view().sessions[0]!.running).toBe(true);
  });

  it('reports how many shells run, not how many sessions exist', async () => {
    const { manager, session, pty } = await withSession();
    expect(deps.setRunning).toHaveBeenLastCalledWith(1);
    pty.emitExit(0);
    expect(deps.setRunning).toHaveBeenLastCalledWith(0);
    manager.restart(session.id);
    expect(deps.setRunning).toHaveBeenLastCalledWith(1);
    const calls = deps.setRunning.mock.calls.length;
    await manager.update(session.id, { description: 'x' });
    // Only on a change.
    expect(deps.setRunning).toHaveBeenCalledTimes(calls);
    await manager.closeSession(session.id);
    expect(deps.setRunning).toHaveBeenLastCalledWith(0);
  });

  it('reports the stopped shell also when its restart fails (Codex)', async () => {
    const { manager, session } = await withSession();
    deps.spawn.fail = new Error('spawn failed');
    expect(() => manager.restart(session.id)).toThrow('spawn failed');
    expect(deps.setRunning).toHaveBeenLastCalledWith(0);
  });

  it('ignores the exit of a replaced shell', async () => {
    const { manager, session, pty } = await withSession();
    manager.restart(session.id);
    pty.emitExit(0);
    expect(manager.view().sessions[0]!.running).toBe(true);
  });

  it('drops output of a replaced or closed shell', async () => {
    const { manager, session, pty } = await withSession();
    manager.restart(session.id);
    pty.emitData('old output');
    expect(manager.buffer(session.id)).not.toContain('old output');
    expect(deps.emit).not.toHaveBeenCalledWith('session.data', {
      id: session.id,
      data: 'old output',
      end: expect.any(Number),
    });
    const current = deps.spawn.all.at(-1)!;
    await manager.closeSession(session.id);
    expect(() => current.emitData('late')).not.toThrow();
  });

  it('rolls back a session whose shell cannot start', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    deps.spawn.fail = new Error('spawn failed');
    await expect(manager.createSession(project.id)).rejects.toThrow('spawn failed');
    expect(manager.view().sessions).toEqual([]);
    expect(deps.unregisterAgent).toHaveBeenCalledTimes(1);
    const worktrees = join(deps.dataDir, 'worktrees');
    expect(existsSync(worktrees) ? readdirSync(worktrees) : []).toEqual([]);
    expect(new SessionManager(deps).view().sessions).toEqual([]);
  });

  it('gives concurrently created sessions different port blocks', async () => {
    deps.allocatePort.mockImplementation(async (used) => {
      await new Promise((r) => setTimeout(r, 5));
      let port = 40_000;
      while (used.has(port)) port += 10;
      return port;
    });
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    const [a, b] = await Promise.all([
      manager.createSession(project.id),
      manager.createSession(project.id),
    ]);
    expect(a.portBase).not.toBe(b.portBase);
  });

  it('removing a project while a session is being created leaves nothing behind', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    const creating = manager.createSession(project.id);
    await manager.removeProject(project.id);
    await creating;
    expect(manager.view()).toEqual({ projects: [], sessions: [] });
  });

  describe('passwords from the secrets bay (ADR 0021)', () => {
    it('starts the shell with the values, keeps only the reference and gives jobs the values', async () => {
      deps.shell = PLAIN_SHELL; // the job runs for real; zsh is missing on Linux runners
      deps.resolveSecrets = vi.fn(async (names: string[]) =>
        Object.fromEntries(names.map((n) => [n, `wert-${n}`])),
      );
      const { manager, session } = await withSession({
        TOKEN: { secret: 'GITHUB_TOKEN' },
        PLAIN: 'x',
      });
      expect(deps.resolveSecrets).toHaveBeenCalledWith(['GITHUB_TOKEN']);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      expect(deps.spawn.all[0]!.options.env).toMatchObject({
        TOKEN: 'wert-GITHUB_TOKEN',
        PLAIN: 'x',
      });
      expect(manager.view().sessions[0]!.env).toEqual({
        TOKEN: { secret: 'GITHUB_TOKEN' },
        PLAIN: 'x',
      });
      expect(manager.view().sessions[0]!.running).toBe(true);
      expect(deps.setRunning).toHaveBeenLastCalledWith(1);
      const state = readFileSync(join(deps.dataDir, 'state.json'), 'utf8');
      expect(state).not.toContain('wert-GITHUB_TOKEN');
      const job = await manager.runCommand(session.id, WIN ? 'echo %TOKEN%' : 'printf "$TOKEN"');
      expect(job.lastLine).toBe('wert-GITHUB_TOKEN');
    });

    it('starts no shell when a password is missing and says why in the terminal', async () => {
      deps.resolveSecrets = vi.fn(async () => {
        throw new Error('Unknown password: GONE');
      });
      const { manager, session } = await withSession({ TOKEN: { secret: 'GONE' } });
      await vi.waitFor(() =>
        expect(deps.emit).toHaveBeenCalledWith('session.exit', { id: session.id, exitCode: -1 }),
      );
      expect(deps.spawn.all).toHaveLength(0);
      expect(manager.buffer(session.id)).toContain('Shell nicht gestartet: Unknown password: GONE');
      expect(deps.emit).toHaveBeenCalledWith('session.data', {
        id: session.id,
        data: expect.stringContaining('Unknown password: GONE'),
        end: expect.any(Number),
      });
      // Back in the vault: a restart starts it.
      deps.resolveSecrets = vi.fn(async () => ({ GONE: 'da' }));
      manager.restart(session.id);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
    });

    it('says in the terminal when the shell fails to start after the answer', async () => {
      deps.resolveSecrets = vi.fn(async () => ({ A: 'wert' }));
      deps.spawn.fail = new Error('spawn failed');
      const { manager, session } = await withSession({ TOKEN: { secret: 'A' } });
      await vi.waitFor(() =>
        expect(manager.buffer(session.id)).toContain('Shell nicht gestartet: spawn failed'),
      );
      expect(deps.emit).toHaveBeenCalledWith('session.exit', { id: session.id, exitCode: -1 });
    });

    it('drops a late answer: the session closed or restarted meanwhile', async () => {
      let answer: (v: Record<string, string>) => void = () => {};
      deps.resolveSecrets = vi.fn(() => new Promise<Record<string, string>>((r) => (answer = r)));
      const { manager, session } = await withSession({ TOKEN: { secret: 'A' } });
      const first = answer;
      manager.restart(session.id);
      const second = answer;
      first({ A: 'alt' });
      second({ A: 'neu' });
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      expect(deps.spawn.all[0]!.options.env.TOKEN).toBe('neu');
      // A late failure says nothing either.
      let fail: (e: Error) => void = () => {};
      deps.resolveSecrets = vi.fn(() => new Promise<never>((_, r) => (fail = r)));
      manager.restart(session.id);
      const failed = fail;
      deps.resolveSecrets = vi.fn(() => new Promise<Record<string, string>>((r) => (answer = r)));
      manager.restart(session.id);
      failed(new Error('zu spät'));
      await new Promise((r) => setTimeout(r, 10));
      expect(manager.buffer(session.id)).not.toContain('zu spät');
      await manager.closeSession(session.id);
      answer({ A: 'zu spät' });
      await new Promise((r) => setTimeout(r, 10));
      expect(deps.spawn.all).toHaveLength(1);
    });

    it('refuses references without a valid name and without the secrets bay', async () => {
      const { manager, session } = await withSession();
      for (const ref of [{ secret: '' }, { secret: '1X' }, { secret: 3 }, { other: 'A' }])
        expect(() => manager.update(session.id, { env: { TOKEN: ref as never } })).toThrow(
          'Wert von TOKEN muss Text sein',
        );
      // No resolver: as if the secrets bay were missing.
      manager.update(session.id, { env: { TOKEN: { secret: 'A' } } });
      await vi.waitFor(() => expect(manager.buffer(session.id)).toContain('Shell nicht gestartet'));
    });
  });

  describe('watching traffic through the proxy bay (ADR 0049)', () => {
    const URL_A = 'http://hangar:pw@127.0.0.1:50001';
    const answer = (url = URL_A, gitConfig?: [string, string][]) => ({
      env: { HTTPS_PROXY: url, https_proxy: url, NO_PROXY: 'localhost', no_proxy: 'localhost' },
      ...(gitConfig && { gitConfig }),
    });
    /** A project whose new sessions are watched. */
    async function watched(env: Record<string, EnvValue> = {}) {
      const manager = new SessionManager(deps);
      const project = await manager.addProject(repo);
      manager.setProjectWatchTraffic(project.id, true);
      const session = await manager.createSession(project.id, env);
      return { manager, project, session };
    }

    it('starts a watched shell with the proxy variables over process and session values', async () => {
      deps.proxyEnv = vi.fn(async () => answer());
      vi.stubEnv('https_proxy', 'http://127.0.0.1:9');
      vi.stubEnv('no_proxy', '*');
      try {
        const { manager, session } = await watched({
          HTTPS_PROXY: 'http://elsewhere:1',
          NODE_EXTRA_CA_CERTS: '/company.pem',
        });
        expect(session.watchTraffic).toBe(true);
        await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
        expect(deps.proxyEnv).toHaveBeenCalledWith(session.id, {
          NODE_EXTRA_CA_CERTS: '/company.pem',
        });
        expect(deps.spawn.all[0]!.options.env).toMatchObject({
          HTTPS_PROXY: URL_A,
          https_proxy: URL_A,
          no_proxy: 'localhost',
          HANGAR_TOKEN: `token-${session.id}`,
        });
        expect(manager.view().sessions[0]).toMatchObject({ watchTraffic: true, watchActive: true });
        const state = JSON.parse(readFileSync(join(deps.dataDir, 'state.json'), 'utf8'));
        expect(state.projects[0].watchTraffic).toBe(true);
        expect(state.sessions[0].watchTraffic).toBe(true);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('calls nothing for an unwatched session', async () => {
      deps.proxyEnv = vi.fn(async () => answer());
      const { manager } = await withSession();
      expect(deps.spawn.all).toHaveLength(1);
      expect(deps.proxyEnv).not.toHaveBeenCalled();
      expect(deps.spawn.all[0]!.options.env.HTTPS_PROXY).toBe(process.env.HTTPS_PROXY);
      expect(manager.view().sessions[0]!.watchActive).toBe(false);
    });

    it('starts no shell when the proxy bay fails; switched off, the session starts unwatched', async () => {
      deps.proxyEnv = vi.fn(async () => {
        throw new Error('mitmdump not found');
      });
      const { manager, session } = await watched();
      await vi.waitFor(() =>
        expect(deps.emit).toHaveBeenCalledWith('session.exit', { id: session.id, exitCode: -1 }),
      );
      expect(deps.spawn.all).toHaveLength(0);
      expect(manager.buffer(session.id)).toContain('Shell nicht gestartet: mitmdump not found');
      // Switching off applies at the next start and does not restart by itself.
      manager.update(session.id, { watchTraffic: false });
      expect(deps.spawn.all).toHaveLength(0);
      expect(() => manager.update(session.id, { watchTraffic: 'ja' as never })).toThrow(
        'watchTraffic must be true or false',
      );
      manager.restart(session.id);
      expect(deps.spawn.all).toHaveLength(1);
      expect(deps.proxyEnv).toHaveBeenCalledTimes(1);
      // Without the proxy bay at all: the reason instead of a hang.
      deps.proxyEnv = undefined;
      manager.update(session.id, { watchTraffic: true });
      manager.restart(session.id);
      await vi.waitFor(() =>
        expect(manager.buffer(session.id)).toContain(
          'Shell nicht gestartet: Proxy nicht erreichbar',
        ),
      );
    });

    it('waits for passwords and proxy; only the answer of the last start counts', async () => {
      const answers: ((a: ReturnType<typeof answer>) => void)[] = [];
      deps.proxyEnv = vi.fn(() => new Promise<ReturnType<typeof answer>>((r) => answers.push(r)));
      deps.resolveSecrets = vi.fn(async () => ({ A: '/secret-ca.pem' }));
      const { manager, session } = await watched({ SSL_CERT_FILE: { secret: 'A' } });
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      // The inherited certificates include resolved passwords.
      expect(deps.proxyEnv).toHaveBeenCalledWith(session.id, { SSL_CERT_FILE: '/secret-ca.pem' });
      manager.restart(session.id);
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1]!(answer('http://hangar:new@127.0.0.1:50001'));
      answers[0]!(answer('http://hangar:old@127.0.0.1:50001'));
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 10));
      expect(deps.spawn.all).toHaveLength(1);
      expect(deps.spawn.all[0]!.options.env.HTTPS_PROXY).toBe('http://hangar:new@127.0.0.1:50001');
    });

    it('appends the Git entries of the answer after inherited ones, also on a restart', async () => {
      deps.proxyEnv = vi.fn(async () => answer(URL_A, [['http.sslBackend', 'openssl']]));
      const { manager, session } = await watched({
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.editor',
        GIT_CONFIG_VALUE_0: 'vi',
      });
      const git = {
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'core.editor',
        GIT_CONFIG_VALUE_0: 'vi',
        GIT_CONFIG_KEY_1: 'http.sslBackend',
        GIT_CONFIG_VALUE_1: 'openssl',
      };
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      expect(deps.spawn.all[0]!.options.env).toMatchObject(git);
      manager.restart(session.id);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(2));
      expect(deps.spawn.all[1]!.options.env).toMatchObject(git);
      expect(deps.spawn.all[1]!.options.env.GIT_CONFIG_KEY_2).toBeUndefined();
    });

    it('asks the proxy bay nothing for a session closed while its passwords were resolved', async () => {
      deps.proxyEnv = vi.fn(async () => answer());
      let resolve: (v: Record<string, string>) => void = () => {};
      deps.resolveSecrets = vi.fn(() => new Promise<Record<string, string>>((r) => (resolve = r)));
      const { manager, session } = await watched({ TOKEN: { secret: 'A' } });
      await manager.closeSession(session.id);
      resolve({ A: 'x' });
      await new Promise((r) => setTimeout(r, 10));
      expect(deps.proxyEnv).not.toHaveBeenCalled();
      expect(deps.spawn.all).toHaveLength(0);
    });

    it('takes the project default only for new sessions', async () => {
      deps.proxyEnv = vi.fn(async () => answer());
      const { manager, project, session } = await withSession();
      manager.setProjectWatchTraffic(project.id, true);
      expect(manager.view().sessions[0]!.watchTraffic).toBeUndefined();
      expect(manager.view().projects[0]!.watchTraffic).toBe(true);
      manager.setProjectWatchTraffic(project.id, false);
      expect((await manager.createSession(project.id)).watchTraffic).toBeUndefined();
      expect(() => manager.setProjectWatchTraffic('nope', true)).toThrow('Unbekanntes Projekt');
      expect(session.id).toBeTruthy();
    });
  });

  it('updates description and env; new env restarts the shell', async () => {
    const { manager, session, pty } = await withSession();
    manager.update(session.id, { description: '  Login reparieren ' });
    expect(manager.view().sessions[0]!.description).toBe('Login reparieren');
    expect(deps.spawn.all).toHaveLength(1);
    manager.update(session.id, { env: { API_URL: 'http://localhost' } });
    expect(pty.killed).toBe(true);
    expect(deps.spawn.all.at(-1)!.options.env.API_URL).toBe('http://localhost');
    expect(() => manager.update(session.id, { env: { HANGAR_TOKEN: 'x' } })).toThrow('reserviert');
    expect(() => manager.update('nope', {})).toThrow('Unbekannte Session');
  });

  it('copies on select as the default says, switchable per session (ADR 0023)', async () => {
    deps.copyOnSelect = () => false;
    const { manager, session } = await withSession();
    expect(session.copyOnSelect).toBe(false);
    manager.update(session.id, { copyOnSelect: true });
    expect(manager.view().sessions[0]!.copyOnSelect).toBe(true);
    expect(deps.spawn.all).toHaveLength(1);
    expect(() => manager.update(session.id, { copyOnSelect: 'ja' as never })).toThrow(
      'copyOnSelect must be true or false',
    );
    deps.copyOnSelect = undefined;
    expect((await manager.createSession(session.projectId)).copyOnSelect).toBe(true);
  });

  it('sets the prompt of a zsh through its own ZDOTDIR; empty or another shell keeps it (ADR 0025)', async () => {
    deps.prompt = () => '%~ %# ';
    const { manager, session, pty } = await withSession({ ZDOTDIR: '/own/zsh' });
    const dir = join(deps.dataDir, 'zsh');
    expect(pty.options.env).toMatchObject({
      ZDOTDIR: dir,
      HANGAR_ZDOTDIR: '/own/zsh',
      HANGAR_PROMPT: '%~ %# ',
    });
    expect(readFileSync(join(dir, '.zshenv'), 'utf8')).toContain('HANGAR_PROMPT');

    deps.prompt = () => '';
    manager.restart(session.id);
    const env = deps.spawn.all.at(-1)!.options.env;
    expect(env.ZDOTDIR).toBe('/own/zsh');
    expect(env.HANGAR_PROMPT).toBeUndefined();

    deps.prompt = () => '%~ %# ';
    deps.shell = { file: '/bin/bash', args: ['-l'] };
    manager.restart(session.id);
    expect(deps.spawn.all.at(-1)!.options.env.HANGAR_PROMPT).toBeUndefined();
  });

  it('sets and clears the tab color; rejects unknown colors', async () => {
    const { manager, session } = await withSession();
    expect(manager.view().sessions[0]!.color).toBeUndefined();
    manager.update(session.id, { color: 'violet' });
    expect(manager.view().sessions[0]!.color).toBe('violet');
    expect(deps.spawn.all).toHaveLength(1);
    expect(() => manager.update(session.id, { color: 'black' as 'red' })).toThrow('Unknown color');
    manager.update(session.id, { color: null });
    expect(manager.view().sessions[0]!.color).toBeUndefined();
  });

  it('keeps an unchanged status without saving', async () => {
    const { manager, session } = await withSession();
    deps.emit.mockClear();
    manager.setStatus(session.id, 'idle');
    expect(deps.emit).not.toHaveBeenCalled();
  });

  it('puts the CLI folder before a PATH set in the session env', async () => {
    const { pty } = await withSession({ PATH: '/custom' });
    expect(pty.options.env.PATH).toBe(`/hangar/bin${delimiter}/custom`);
  });

  it("keeps a parent Claude Code session's variables out of the shell, but not the session env", async () => {
    const leaked = {
      CLAUDECODE: '1',
      CLAUDE_CODE_CHILD_SESSION: '1',
      ANTHROPIC_BASE_URL: 'http://proxy',
      MCP_CONNECTION_NONBLOCKING: '1',
    };
    Object.assign(process.env, leaked);
    try {
      const { pty } = await withSession({ ANTHROPIC_API_KEY: 'mine' });
      for (const key of Object.keys(leaked)) expect(pty.options.env).not.toHaveProperty(key);
      expect(pty.options.env.ANTHROPIC_API_KEY).toBe('mine');
    } finally {
      for (const key of Object.keys(leaked)) delete process.env[key];
    }
  });

  it('passes API keys of the service to the shell when Hangar runs outside Claude Code', async () => {
    // A server started by systemd or Docker: the keys are meant for the agents (ADR 0029).
    const saved = process.env.CLAUDECODE;
    delete process.env.CLAUDECODE;
    process.env.ANTHROPIC_API_KEY = 'service-key';
    try {
      const { pty } = await withSession();
      expect(pty.options.env.ANTHROPIC_API_KEY).toBe('service-key');
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      if (saved !== undefined) process.env.CLAUDECODE = saved;
    }
  });

  // Without PATH, Windows does not find git itself (its env is case-insensitive).
  it.skipIf(process.platform === 'win32')(
    'uses only the CLI folder when no PATH exists',
    async () => {
      const saved = process.env.PATH;
      delete process.env.PATH;
      try {
        const { pty } = await withSession();
        expect(pty.options.env.PATH).toBe('/hangar/bin');
      } finally {
        process.env.PATH = saved;
      }
    },
  );

  it('adds, replaces and removes status bar segments by key', async () => {
    const { manager, session } = await withSession();
    manager.setSegment(session.id, { key: 'tokens', value: '10', type: 'bar', max: 100 });
    manager.setSegment(session.id, { key: 'model', value: 'opus', type: 'badge' });
    manager.setSegment(session.id, { key: 'tokens', value: '20', type: 'bar', max: 100 });
    expect(manager.view().sessions[0]!.statusbar).toEqual([
      { key: 'tokens', value: '20', type: 'bar', max: 100 },
      { key: 'model', value: 'opus', type: 'badge' },
    ]);
    manager.removeSegment(session.id, 'tokens');
    expect(manager.view().sessions[0]!.statusbar.map((s) => s.key)).toEqual(['model']);
  });

  describe('input while the shell starts', () => {
    const answer = { env: { HTTPS_PROXY: 'http://hangar:pw@127.0.0.1:50001' } };
    /** A watched session whose `proxy.env` answers only when the test says so. */
    async function waiting() {
      const answers: ((a: typeof answer) => void)[] = [];
      const failures: ((e: Error) => void)[] = [];
      deps.proxyEnv = vi.fn(
        () =>
          new Promise<typeof answer>((resolve, reject) => {
            answers.push(resolve);
            failures.push(reject);
          }),
      );
      const manager = new SessionManager(deps);
      const project = await manager.addProject(repo);
      manager.setProjectWatchTraffic(project.id, true);
      const session = await manager.createSession(project.id);
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      return { manager, session, answers, failures };
    }

    it('delivers keys typed before a watched shell exists once it starts, in order', async () => {
      const { manager, session, answers } = await waiting();
      manager.input(session.id, 'echo "a');
      manager.input(session.id, ' b"\r');
      answers[0]!(answer);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      deps.spawn.all[0]!.emitData('$ ');
      manager.input(session.id, 'x');
      expect(deps.spawn.all[0]!.written).toEqual(['echo "a b"\r', 'x']);
    });

    it('holds the keys until the new shell first prints: an early Ctrl+C would kill it', async () => {
      const { manager, session, answers } = await waiting();
      manager.input(session.id, '\x03ls\r');
      answers[0]!(answer);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      const pty = deps.spawn.all[0]!;
      manager.input(session.id, 'x'); // after the spawn, still behind the held keys
      expect(pty.written).toEqual([]);
      pty.emitData('$ ');
      manager.input(session.id, 'y');
      expect(pty.written).toEqual(['\x03ls\rx', 'y']);
    });

    it(`gives the held keys to a shell silent for ${HELD_INPUT_MS} ms (empty prompt)`, async () => {
      const { manager, session, answers } = await waiting();
      manager.input(session.id, 'ls\r');
      answers[0]!(answer);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      expect(deps.spawn.all[0]!.written).toEqual([]);
      await vi.waitFor(() => expect(deps.spawn.all[0]!.written).toEqual(['ls\r']), {
        timeout: HELD_INPUT_MS + 1000,
      });
      deps.spawn.all[0]!.emitData('$ ');
      expect(deps.spawn.all[0]!.written).toEqual(['ls\r']);
    });

    it('drops the held keys when the new shell ends before it printed', async () => {
      const { manager, session, answers } = await waiting();
      manager.input(session.id, 'ls\r');
      answers[0]!(answer);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      deps.spawn.all[0]!.emitExit(1);
      const live = (manager as unknown as { live: Map<string, { pending?: string }> }).live;
      expect(live.get(session.id)!.pending).toBeUndefined();
      expect(deps.spawn.all[0]!.written).toEqual([]);
    });

    it('delivers keys typed while passwords are resolved (unwatched)', async () => {
      let resolve: (v: Record<string, string>) => void = () => {};
      deps.resolveSecrets = vi.fn(() => new Promise<Record<string, string>>((r) => (resolve = r)));
      const manager = new SessionManager(deps);
      const project = await manager.addProject(repo);
      const session = await manager.createSession(project.id, { T: { secret: 'A' } });
      manager.input(session.id, 'ls\r');
      resolve({ A: 'v' });
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      deps.spawn.all[0]!.emitData('$ ');
      expect(deps.spawn.all[0]!.written).toEqual(['ls\r']);
    });

    it('drops the keys when the start fails', async () => {
      const { manager, session, failures } = await waiting();
      manager.input(session.id, 'rm -rf build\r');
      failures[0]!(new Error('mitmdump not found'));
      await vi.waitFor(() => expect(manager.buffer(session.id)).toContain('mitmdump not found'));
      manager.input(session.id, 'late\r');
      deps.proxyEnv = vi.fn(async () => answer);
      manager.restart(session.id);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      deps.spawn.all[0]!.emitData('$ ');
      expect(deps.spawn.all[0]!.written).toEqual([]);
    });

    it('drops the keys of a start a newer one superseded', async () => {
      const { manager, session, answers } = await waiting();
      manager.input(session.id, 'old\r');
      manager.restart(session.id);
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      manager.input(session.id, 'new\r');
      answers[0]!(answer);
      answers[1]!(answer);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      deps.spawn.all[0]!.emitData('$ ');
      expect(deps.spawn.all[0]!.written).toEqual(['new\r']);
    });

    it('drops the keys on shutdown and takes no more (Codex review)', async () => {
      const { manager, session, answers } = await waiting();
      manager.input(session.id, 'secret');
      manager.shutdown();
      manager.input(session.id, 'more');
      const live = (manager as unknown as { live: Map<string, { pending?: string }> }).live;
      expect(live.get(session.id)!.pending).toBeUndefined();
      answers[0]!(answer);
      await new Promise((r) => setTimeout(r, 10));
      expect(deps.spawn.all).toHaveLength(0);
    });

    it(`keeps at most ${PENDING_INPUT_LIMIT} characters; input beyond is dropped`, async () => {
      const { manager, session, answers } = await waiting();
      manager.input(session.id, 'a'.repeat(PENDING_INPUT_LIMIT - 1));
      manager.input(session.id, 'bc');
      manager.input(session.id, 'd');
      answers[0]!(answer);
      await vi.waitFor(() => expect(deps.spawn.all).toHaveLength(1));
      deps.spawn.all[0]!.emitData('$ ');
      expect(deps.spawn.all[0]!.written).toEqual([`${'a'.repeat(PENDING_INPUT_LIMIT - 1)}d`]);
    });
  });

  it('closes sessions and keeps worktrees with uncommitted changes', async () => {
    const { manager, project, session } = await withSession();
    expect(await manager.closeSession(session.id)).toEqual({ worktreeRemoved: true });
    expect(deps.unregisterAgent).toHaveBeenCalledWith(session.id);

    const dirty = await manager.createSession(project.id);
    writeFileSync(join(dirty.worktreePath, 'work.txt'), 'wip');
    expect(await manager.closeSession(dirty.id)).toEqual({ worktreeRemoved: false });
    expect(existsSync(join(dirty.worktreePath, 'work.txt'))).toBe(true);
    expect(manager.view().sessions).toEqual([]);
  });

  it('does not restart a session while it is closing', async () => {
    const { manager, session } = await withSession();
    const shells = deps.spawn.all.length;
    const closing = manager.closeSession(session.id);
    expect(() => manager.restart(session.id)).toThrow(`Unbekannte Session: ${session.id}`);
    await closing;
    expect(deps.spawn.all).toHaveLength(shells);
  });

  it('shutdown kills every shell', async () => {
    const { manager, pty } = await withSession();
    manager.shutdown();
    expect(pty.killed).toBe(true);
  });
});

describe('withCliPath', () => {
  it('prepends the CLI folder to PATH', () => {
    expect(withCliPath({ PATH: `/usr/bin` }, '/hangar/bin', 'darwin')).toEqual({
      PATH: '/hangar/bin:/usr/bin',
    });
  });

  it('on Windows merges PATH regardless of case into exactly one entry', () => {
    const env = withCliPath({ Path: 'C:\\Windows', HOME: 'h' }, 'C:\\Hangar\\bin', 'win32');
    expect(env).toEqual({ HOME: 'h', PATH: 'C:\\Hangar\\bin;C:\\Windows' });
  });
});

describe('inheritedCa (ADR 0049, review 2026-12-06)', () => {
  it('reads the CA variables by exact name, on Windows in any spelling (the last wins)', () => {
    const env = {
      ssl_cert_file: 'C:\\corp.pem',
      NODE_EXTRA_CA_CERTS: 'a',
      Node_Extra_Ca_Certs: 'b',
    };
    expect(inheritedCa(env, 'darwin')).toEqual({ NODE_EXTRA_CA_CERTS: 'a' });
    expect(inheritedCa(env, 'win32')).toEqual({
      NODE_EXTRA_CA_CERTS: 'b',
      SSL_CERT_FILE: 'C:\\corp.pem',
    });
  });
});

describe('withProxy (ADR 0049)', () => {
  const proxy = {
    env: { HTTPS_PROXY: 'http://p', https_proxy: 'http://p', NO_PROXY: 'l', no_proxy: 'l' },
    gitConfig: [['http.sslBackend', 'openssl']] as [string, string][],
  };

  it('drops inherited spellings of the proxy names on Windows, where names ignore case', () => {
    const env = {
      Https_Proxy: 'http://127.0.0.1:9',
      No_Proxy: '*',
      git_config_count: '1',
      git_config_key_0: 'core.editor',
      git_config_value_0: 'vi',
      OTHER: 'x',
    };
    expect(withProxy(env, proxy, 'win32')).toEqual({
      ...proxy.env,
      OTHER: 'x',
      git_config_key_0: 'core.editor',
      git_config_value_0: 'vi',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_1: 'http.sslBackend',
      GIT_CONFIG_VALUE_1: 'openssl',
    });
  });

  it('counts from the last spelling of GIT_CONFIG_COUNT and replaces other spellings of what it writes', () => {
    const env = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.editor',
      GIT_CONFIG_VALUE_0: 'vi',
      // The session's spelling comes later and wins, as it does in Windows.
      git_config_count: '2',
      git_config_key_1: 'user.name',
      git_config_value_1: 'Ada',
      git_config_key_2: 'http.sslBackend',
      git_config_value_2: 'schannel',
    };
    expect(withProxy(env, { env: {}, gitConfig: proxy.gitConfig }, 'win32')).toEqual({
      GIT_CONFIG_KEY_0: 'core.editor',
      GIT_CONFIG_VALUE_0: 'vi',
      git_config_key_1: 'user.name',
      git_config_value_1: 'Ada',
      GIT_CONFIG_KEY_2: 'http.sslBackend',
      GIT_CONFIG_VALUE_2: 'openssl',
      GIT_CONFIG_COUNT: '3',
    });
  });

  it('keeps other spellings elsewhere: they are other variables there', () => {
    const env = { Https_Proxy: 'keep', https_proxy: 'old' };
    expect(withProxy(env, { env: proxy.env }, 'linux')).toEqual({
      ...proxy.env,
      Https_Proxy: 'keep',
    });
    expect(withProxy(env, undefined, 'linux')).toBe(env);
  });
});

describe('validateEnv', () => {
  it.each([
    [{ '1ABC': 'x' }, 'Ungültiger Variablenname: 1ABC'],
    [{ 'A-B': 'x' }, 'Ungültiger Variablenname: A-B'],
    [{ HANGAR_PORT_BASE: '1' }, 'Variable ist reserviert: HANGAR_PORT_BASE'],
    [{ A: 3 as unknown as string }, 'Wert von A muss Text sein'],
  ])('rejects %o', (env, message) => {
    expect(() => validateEnv(env)).toThrow(message);
  });

  it('accepts valid names', () => {
    expect(() => validateEnv({ _A1: '', NODE_ENV: 'dev' })).not.toThrow();
  });
});

describe('trimScrollback', () => {
  it('keeps short text and cuts long text at a line start', () => {
    expect(trimScrollback('abc', 10)).toBe('abc');
    expect(trimScrollback('line1\nline2\nline3', 10)).toBe('line3');
    expect(trimScrollback('x'.repeat(20), 10)).toBe('x'.repeat(10));
    // A line start far beyond the cut is not worth losing everything before it.
    expect(trimScrollback('x'.repeat(10_000) + '\nend', 9_000)).toBe('x'.repeat(8_996) + '\nend');
  });
});

describe('restore after restart', () => {
  it('restarts shells in their worktree with env, description and scrollback', async () => {
    const { manager, session, pty } = await withSession({ FOO: 'bar' });
    manager.update(session.id, { description: 'Checkout bauen', color: 'teal' });
    manager.setStatus(session.id, 'waiting');
    const restarted = deps.spawn.all.at(-1)!;
    restarted.emitData('$ npm test\r\nok\r\n');
    manager.shutdown();
    expect(pty.killed).toBe(true);

    const next = new SessionManager(deps);
    next.restore();
    const shell = deps.spawn.all.at(-1)!;
    expect(shell).not.toBe(restarted);
    expect(shell.options.cwd).toBe(session.worktreePath);
    expect(shell.options.env).toMatchObject({ FOO: 'bar', HANGAR_SESSION_ID: session.id });
    const [restored] = next.view().sessions;
    expect(restored).toMatchObject({
      description: 'Checkout bauen',
      color: 'teal',
      status: 'idle',
      running: true,
    });
    expect(next.buffer(session.id)).toMatch(/^\$ npm test\r\nok\r\n.*Hangar neu gestartet/s);
  });

  it('keeps the scrollback of a full-screen program without line breaks after a restart', async () => {
    // Claude Code draws on the alternate screen with cursor moves: hardly any "\n".
    const { manager, session } = await withSession();
    const tui = '\x1b[?1049h' + '\x1b[2;1Hantwort'.repeat(Math.ceil(SCROLLBACK_LIMIT / 13));
    deps.spawn.all.at(-1)!.emitData(tui);
    manager.shutdown();
    const next = new SessionManager(deps);
    next.restore();
    deps.spawn.all.at(-1)!.emitData('$ ');
    expect(next.buffer(session.id)).toContain('\x1b[2;1Hantwort\x1b[2;1Hantwort');
    expect(next.buffer(session.id).length).toBeLessThanOrEqual(SCROLLBACK_LIMIT);
  });

  it('flushes changed scrollback periodically', async () => {
    const { manager, session } = await withSession();
    deps.spawn.all.at(-1)!.emitData('progress');
    manager.tick();
    expect(readFileSync(join(deps.dataDir, 'scrollback', `${session.id}.log`), 'utf8')).toBe(
      'progress',
    );
  });

  it('keeps restoring when one shell cannot start and shows why', async () => {
    const { manager, project, session } = await withSession();
    const second = await manager.createSession(project.id);
    manager.shutdown();
    const next = new SessionManager(deps);
    deps.spawn.fail = new Error('kein PTY');
    deps.spawn.failOnce = true;
    expect(() => next.restore()).not.toThrow();
    const [first, other] = next.view().sessions;
    expect(first).toMatchObject({ id: session.id, running: false });
    expect(next.buffer(session.id)).toContain('Shell konnte nicht starten: kein PTY');
    expect(other).toMatchObject({ id: second.id, running: true });
  });

  it('reports a corrupt state file instead of silently starting empty', () => {
    writeFileSync(join(deps.dataDir, 'state.json'), '{broken');
    new SessionManager(deps);
    expect(deps.notify).toHaveBeenCalledWith({
      title: 'Zustand der Agent-Bay war beschädigt',
      body: expect.stringContaining('state.json.corrupt-'),
    });
  });

  it('starts no shell for a session still being created when the bay shuts down', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    let release: (port: number) => void = () => {};
    deps.allocatePort.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const creating = manager.createSession(project.id);
    await vi.waitFor(() => expect(deps.allocatePort).toHaveBeenCalled());
    manager.shutdown();
    release(40_100);
    await expect(creating).rejects.toThrow('Agent-Bay wird beendet');
    expect(deps.spawn.all).toHaveLength(0);
    expect(manager.view().sessions).toEqual([]);
    await expect(manager.createSession(project.id)).rejects.toThrow('Agent-Bay wird beendet');
  });

  it('refuses new work once 100 tasks wait, instead of letting the queue grow', async () => {
    const manager = new SessionManager(deps);
    const project = await manager.addProject(repo);
    // The port promise exists before createSession runs: `serial` counts the task at once, and
    // release works however long `git worktree add` takes (over 1 s on Windows CI).
    let release: (port: number) => void = () => {};
    const port = new Promise<number>((r) => (release = r));
    deps.allocatePort.mockImplementationOnce(() => port);
    const first = manager.createSession(project.id);
    // Not caught: a refusal among these 99 would mean a limit below 100 (Codex review).
    const waiting = Array.from({ length: 99 }, () => manager.removeProject('nope'));
    await expect(manager.removeProject('nope')).rejects.toThrow('Agent-Bay ist ausgelastet');
    release(40_100);
    await first;
    await Promise.all(waiting);
    // Room again once the queue drained.
    await expect(manager.removeProject('nope')).resolves.toBeUndefined();
  });

  it('does not start sessions whose worktree is gone', async () => {
    const { manager, session } = await withSession();
    manager.shutdown();
    const { rmSync } = await import('node:fs');
    rmSync(session.worktreePath, { recursive: true, force: true });
    const spawned = deps.spawn.all.length;
    const next = new SessionManager(deps);
    next.restore();
    expect(deps.spawn.all).toHaveLength(spawned);
    expect(next.view().sessions[0]!.running).toBe(false);
    expect(next.buffer(session.id)).toBe('');
  });
});

describe('restoreSuffix', () => {
  it('leaves the alternate screen only if the old output ended inside it', () => {
    expect(restoreSuffix('plain')).not.toContain('\x1b[?1049l');
    expect(restoreSuffix('\x1b[?1049hvim').startsWith('\x1b[?1049l')).toBe(true);
    expect(restoreSuffix('\x1b[?1049hvim\x1b[?1049l$ ')).not.toContain('\x1b[?1049l');
    expect(restoreSuffix('plain').endsWith(restoreMarker())).toBe(true);
  });

  it('switches off mouse reports the killed program left on', () => {
    // Otherwise every mouse move reaches the new shell as text like "35;59;19M".
    const suffix = restoreSuffix('\x1b[?1003h\x1b[?1006hclaude');
    for (const mode of ['1000', '1002', '1003', '1006', '1004']) {
      expect(suffix).toContain(`\x1b[?${mode}l`);
    }
  });

  it('lets the whole screen scroll again after a program that kept to a scroll region', () => {
    // Otherwise only the lines of the old region (e.g. 68–90) move; the rest stands still.
    const suffix = restoreSuffix('\x1b[68;90rclaude');
    expect(suffix).toContain('\x1b7\x1b[r\x1b8');
    expect(suffix.endsWith(restoreMarker())).toBe(true);
  });
});

describe('project overview', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], {
      cwd,
      stdio: 'ignore',
      env: gitEnv(),
    });

  it('reports uncommitted changes and commits not in the main checkout per session', async () => {
    const { manager, project, session } = await withSession();
    expect(await manager.projectDetails(project.id)).toEqual({
      worktrees: [{ sessionId: session.id, changes: 0, ahead: 0 }],
      orphans: [],
    });
    writeFileSync(join(session.worktreePath, 'a.txt'), 'a');
    expect((await manager.projectDetails(project.id)).worktrees[0]).toMatchObject({ changes: 1 });
    git(session.worktreePath, 'add', 'a.txt');
    git(session.worktreePath, 'commit', '-qm', 'a');
    expect((await manager.projectDetails(project.id)).worktrees[0]).toMatchObject({
      changes: 0,
      ahead: 1,
    });
  });

  it('reports a missing worktree as unknown instead of failing', async () => {
    const { manager, project, session } = await withSession();
    rmSync(session.worktreePath, { recursive: true, force: true });
    expect((await manager.projectDetails(project.id)).worktrees[0]).toEqual({
      sessionId: session.id,
      changes: null,
      ahead: 0,
    });
  });

  it('reports a broken worktree and a deleted branch as unknown', async () => {
    const { manager, project, session } = await withSession();
    rmSync(session.worktreePath, { recursive: true, force: true });
    git(repo, 'worktree', 'prune');
    git(repo, 'branch', '-D', session.branch);
    mkdirSync(session.worktreePath);
    expect((await manager.projectDetails(project.id)).worktrees[0]).toEqual({
      sessionId: session.id,
      changes: null,
      ahead: null,
    });
  });

  it('lists hangar branches without a session as orphans and deletes only those', async () => {
    const { manager, project, session } = await withSession();
    const closed = await manager.createSession(project.id);
    git(repo, 'branch', 'feature');
    await manager.closeSession(closed.id);
    expect((await manager.projectDetails(project.id)).orphans).toEqual([
      { branch: closed.branch, ahead: 0 },
    ]);
    await expect(manager.deleteBranch(project.id, session.branch)).rejects.toThrow(
      `Kein verwaister Hangar-Branch: ${session.branch}`,
    );
    await expect(manager.deleteBranch(project.id, 'feature')).rejects.toThrow(
      'Kein verwaister Hangar-Branch: feature',
    );
    await manager.deleteBranch(project.id, closed.branch);
    expect((await manager.projectDetails(project.id)).orphans).toEqual([]);
  });

  it('starts new sessions with the project env under their own; existing ones keep theirs', async () => {
    const { manager, project, session } = await withSession({ OWN: '1' });
    expect(() => manager.setProjectEnv(project.id, { HANGAR_X: '1' })).toThrow();
    manager.setProjectEnv(project.id, { DB: 'dev', OWN: 'project' });
    expect(manager.view().projects[0]!.env).toEqual({ DB: 'dev', OWN: 'project' });
    const next = await manager.createSession(project.id, { OWN: 'session' });
    expect(next.env).toEqual({ DB: 'dev', OWN: 'session' });
    expect(manager.view().sessions.find((s) => s.id === session.id)!.env).toEqual({ OWN: '1' });
    expect(new SessionManager(deps).view().projects[0]!.env).toEqual({ DB: 'dev', OWN: 'project' });
  });
});

describe('sharing with workspaces (ADR 0030)', () => {
  it('publishes the shared projects on every change that alters them, off by default', async () => {
    const share = vi.fn();
    deps.share = share;
    const { manager, project, session } = await withSession();
    expect(project.shared).toBeUndefined();
    expect(share).toHaveBeenLastCalledWith({ projects: [] });
    const calls = share.mock.calls.length;
    manager.setProjectShared(project.id, true);
    expect(share).toHaveBeenLastCalledWith({
      projects: [
        {
          name: project.name,
          sessions: [{ branch: session.branch, description: '', status: 'idle' }],
        },
      ],
    });
    manager.setStatus(session.id, 'waiting');
    expect(share.mock.lastCall![0].projects[0].sessions[0].status).toBe('waiting');
    const count = share.mock.calls.length;
    // A change others do not see sends nothing.
    manager.setProjectEnv(project.id, { DB: 'dev' });
    expect(share.mock.calls.length).toBe(count);
    expect(count).toBeGreaterThan(calls);
    manager.setProjectShared(project.id, false);
    expect(share).toHaveBeenLastCalledWith({ projects: [] });
    expect(new SessionManager(deps).view().projects[0]!.shared).toBe(false);
  });
});

describe('runCommand', () => {
  // A plain shell keeps the tests independent of the user's profile.
  const sh = async () => {
    deps.shell = PLAIN_SHELL;
    return withSession({ GREETING: 'hallo' });
  };
  // The commands below are POSIX; Windows runs the job through cmd.exe (own test).
  const posix = it.skipIf(WIN);

  it.runIf(WIN)('runs a job through cmd.exe on Windows', async () => {
    const { manager, session } = await sh();
    expect(
      (await manager.runCommand(session.id, 'echo %GREETING% %HANGAR_SESSION_ID%')).lastLine,
    ).toBe(`hallo ${session.id}`);
    expect(await manager.runCommand(session.id, '(echo kaputt)1>&2 & exit /b 127')).toEqual({
      exitCode: 127,
      lastLine: 'kaputt',
    });
  });

  posix('runs the command in its own process, in the worktree, with the session env', async () => {
    const { manager, session, pty } = await sh();
    const typed = pty.written.length;
    const result = await manager.runCommand(
      session.id,
      `echo "$GREETING $HANGAR_SESSION_ID"; pwd; printf '\\033[32m 5 passed\\033[0m\\nrunning 1%%\\rdone 100%%\\n'`,
    );
    expect(result).toEqual({ exitCode: 0, lastLine: 'done 100%' });
    expect(
      (await manager.runCommand(session.id, 'echo "$GREETING $HANGAR_SESSION_ID:$PWD"')).lastLine,
    ).toBe(`hallo ${session.id}:${realpathSync(session.worktreePath)}`);
    expect(pty.written).toHaveLength(typed);
  });

  posix('reports a failing command with its error output', async () => {
    const { manager, session } = await sh();
    expect(await manager.runCommand(session.id, 'echo kaputt >&2; exit 127')).toEqual({
      exitCode: 127,
      lastLine: 'kaputt',
    });
  });

  posix('gives a reading command an empty input instead of waiting', async () => {
    const { manager, session } = await sh();
    expect(await manager.runCommand(session.id, 'read x; echo "got:$x"')).toEqual({
      exitCode: 0,
      lastLine: 'got:',
    });
  });

  posix('runs two jobs of the same session at once', async () => {
    const { manager, session } = await sh();
    const runs = await Promise.all([
      manager.runCommand(session.id, 'sleep 0.2; echo eins'),
      manager.runCommand(session.id, 'sleep 0.2; echo zwei'),
    ]);
    expect(runs.map((r) => r.lastLine)).toEqual(['eins', 'zwei']);
  });

  posix('stops a job after the time limit', async () => {
    const { manager, session } = await sh();
    deps.jobTimeoutMs = 300;
    const started = Date.now();
    await expect(manager.runCommand(session.id, 'sleep 5 & sleep 5; wait')).rejects.toThrow(
      'Abgebrochen: länger als 1 min',
    );
    expect(Date.now() - started).toBeLessThan(3000);
  });

  posix('keeps running when the shell restarts and stops when the session closes', async () => {
    const { manager, session } = await sh();
    deps.sessionClosed = vi.fn();
    const run = manager.runCommand(session.id, 'sleep 0.5; echo fertig');
    manager.restart(session.id);
    expect(await run).toEqual({ exitCode: 0, lastLine: 'fertig' });

    const closed = expect(manager.runCommand(session.id, 'sleep 5')).rejects.toThrow(
      'Job abgebrochen',
    );
    await manager.closeSession(session.id);
    await closed;
    expect(deps.sessionClosed).toHaveBeenCalledWith(session.id);
  });

  it('needs a shell that started once, for its env and token', async () => {
    const { manager, session } = await sh();
    manager.shutdown();
    deps.spawn.fail = new Error('kein PTY');
    const next = new SessionManager(deps);
    next.restore();
    await expect(next.runCommand(session.id, 'ls')).rejects.toThrow(
      'Die Shell der Session läuft nicht',
    );
    expect(() => manager.runCommand('nope', 'ls')).toThrow('Unbekannte Session: nope');
  });
});

describe('the agent running in a session (ADR 0045)', () => {
  it('shows the agent found under the shell, follows changes and skips overlapping reads', async () => {
    let table = '';
    let reads = 0;
    let release: () => void = () => {};
    deps.listProcesses = async () => {
      reads++;
      await new Promise<void>((r) => (release = r));
      return table;
    };
    const { manager, session, pty } = await withSession();
    const agent = () => manager.view().sessions.find((s) => s.id === session.id)?.agent;
    table = `${pty.pid} 1 /bin/zsh -l\n900 ${pty.pid} node /x/bin/codex`;
    manager.tick();
    manager.tick(); // the first read still runs
    expect(reads).toBe(1);
    deps.emit.mockClear();
    release();
    await vi.waitFor(() => expect(agent()).toBe('codex'));
    expect(deps.emit).toHaveBeenCalledWith('state', expect.anything());

    deps.emit.mockClear();
    manager.tick();
    release();
    await vi.waitFor(() => expect(reads).toBe(2));
    await Promise.resolve();
    expect(deps.emit).not.toHaveBeenCalledWith('state', expect.anything()); // unchanged

    table = `${pty.pid} 1 /bin/zsh -l`;
    manager.tick();
    release();
    await vi.waitFor(() => expect(agent()).toBeUndefined());
    expect(manager.view().sessions[0]).not.toHaveProperty('agent');
  });

  it('forgets the agent when the shell ends, and reads nothing without running shells', async () => {
    let reads = 0;
    deps.listProcesses = async () => {
      reads++;
      return `${deps.spawn.all[0]!.pid} 1 zsh\n901 ${deps.spawn.all[0]!.pid} claude`;
    };
    const { manager, pty } = await withSession();
    manager.tick();
    await vi.waitFor(() => expect(manager.view().sessions[0]!.agent).toBe('claude'));
    pty.emitExit(0);
    expect(manager.view().sessions[0]).not.toHaveProperty('agent');
    manager.tick();
    await Promise.resolve();
    expect(reads).toBe(1);
  });

  it('keeps going when the process list cannot be read', async () => {
    deps.listProcesses = async () => {
      throw new Error('no ps');
    };
    const { manager } = await withSession();
    manager.tick();
    await Promise.resolve();
    expect(manager.view().sessions[0]).not.toHaveProperty('agent');
  });
});
