import { Sessions, type SessionInfo } from './sessions';

const info = (name: string): SessionInfo => ({
  projectId: 'p1',
  project: 'shop',
  name,
  color: null,
  status: 'idle',
  agent: null,
  watchActive: false,
});

function setup() {
  let clock = 1_000_000;
  let answer: SessionInfo | Error = info('Login');
  const call = vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const sessions = new Sessions(call, () => clock);
  return {
    sessions,
    call,
    answer: (a: SessionInfo | Error) => void (answer = a),
    tick: (ms: number) => void (clock += ms),
  };
}

describe('Sessions', () => {
  it('asks the agent bay at most every 5 s per session; a renamed session shows after the next refresh', async () => {
    const { sessions, call, answer, tick } = setup();
    await sessions.refresh('dev.hangar.agents/s1', 's1');
    expect(call).toHaveBeenCalledWith('dev.hangar.agents/session.info', { sessionId: 's1' });
    expect(sessions.get('dev.hangar.agents/s1')).toEqual({ ...info('Login'), ended: false });
    answer(info('Checkout'));
    await sessions.refresh('dev.hangar.agents/s1', 's1');
    expect(call).toHaveBeenCalledTimes(1);
    expect(sessions.get('dev.hangar.agents/s1')!.name).toBe('Login');
    tick(5000);
    await sessions.refresh('dev.hangar.agents/s1', 's1');
    expect(sessions.get('dev.hangar.agents/s1')!.name).toBe('Checkout');
    expect(sessions.get('other/s1')).toBeUndefined();
  });

  it('keeps project and name of an ended session', async () => {
    const { sessions, answer, tick } = setup();
    await sessions.refresh('k', 's1');
    sessions.end('k');
    expect(sessions.get('k')).toMatchObject({ project: 'shop', name: 'Login', ended: true });
    // The agent bay no longer knows it: still ended, last values kept.
    answer(new Error('Unknown session'));
    tick(5000);
    await sessions.refresh('k', 's1');
    expect(sessions.get('k')).toMatchObject({ project: 'shop', name: 'Login', ended: true });
  });

  it('keeps an end that comes while the agent bay is still answering, also before the first answer', async () => {
    const { sessions, call } = setup();
    let answer: (i: SessionInfo) => void = () => {};
    call.mockImplementationOnce(() => new Promise<SessionInfo>((r) => (answer = r)));
    const pending = sessions.refresh('k', 's1');
    sessions.end('k');
    answer(info('Login'));
    await pending;
    expect(sessions.get('k')).toMatchObject({ name: 'Login', ended: true });
  });

  it('marks a session the agent bay does not know as ended and ignores other errors', async () => {
    const { sessions, answer, tick } = setup();
    await sessions.refresh('k', 's1');
    answer(new Error('Unknown function: dev.hangar.agents/session.info'));
    tick(5000);
    await sessions.refresh('k', 's1');
    expect(sessions.get('k')!.ended).toBe(false);
    answer(new Error('Unknown session'));
    tick(5000);
    await sessions.refresh('k', 's1');
    expect(sessions.get('k')).toMatchObject({ name: 'Login', ended: true });
    // Never known: nothing to keep.
    await sessions.refresh('new', 's2');
    expect(sessions.get('new')).toBeUndefined();
    sessions.end('new');
    expect(sessions.get('new')).toBeUndefined();
  });
});
