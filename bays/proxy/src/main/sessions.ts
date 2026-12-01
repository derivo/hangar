// Project and name of watched sessions, from the agent bay (ADR 0049, "Sorting by project").

/** What `dev.hangar.agents/session.info` returns. */
export interface SessionInfo {
  projectId: string;
  project: string;
  name: string;
  color: string | null;
  status: string;
  agent: string | null;
  /** The running shell got the proxy variables. */
  watchActive: boolean;
}

export interface SessionEntry extends SessionInfo {
  ended: boolean;
}

/** The agent bay is asked at most this often per session. */
const REFRESH_MS = 5000;

/** Session info per origin key (`<origin>/<session id>`); an ended session keeps its last values. */
export class Sessions {
  private readonly entries = new Map<string, SessionEntry>();
  private readonly asked = new Map<string, number>();
  /** Ended, also before the first answer arrived. */
  private readonly ended = new Set<string>();

  constructor(
    private readonly call: (target: string, args: unknown) => Promise<unknown>,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): SessionEntry | undefined {
    return this.entries.get(key);
  }

  async refresh(key: string, sessionId: string): Promise<void> {
    const last = this.asked.get(key);
    if (last !== undefined && this.now() - last < REFRESH_MS) return;
    this.asked.set(key, this.now());
    if (this.ended.has(key)) return;
    try {
      const info = (await this.call('dev.hangar.agents/session.info', {
        sessionId,
      })) as SessionInfo;
      // An end that came while waiting stays.
      this.entries.set(key, { ...info, ended: this.ended.has(key) });
    } catch (e) {
      // Other errors (agent bay restarting) keep the last values as they are.
      if ((e as Error).message === 'Unknown session') this.end(key);
    }
  }

  end(key: string): void {
    this.ended.add(key);
    const entry = this.entries.get(key);
    if (entry) entry.ended = true;
  }
}
