// The rules of send-once. No files, no processes, no clock of its own, so the same code runs in the CLI,
// in the tests and in the browser page.
//
// The main rule: a failed send is not proof that nothing was sent. Before sending again, ask the place the
// message went to. Only a clear "no" allows another send. No answer means stop and ask a person.

/** Is it there? "unknown" = nobody could tell us. */
export type Answer = 'yes' | 'no' | 'unknown';

/** What one try told us. "unknown" = a timeout or an error: it may have gone out. "not-started" = it never ran. */
export type Attempt = 'sent' | 'unknown' | 'not-started';

export type State = 'trying' | 'sent' | 'not-sent' | 'unknown';

/** One line of the ledger. Lines are only added, never changed. */
export type Row = {
  key: string;
  /** Fingerprint of the content. The content itself is never stored. */
  hash: string;
  state: State;
  at: number;
  /** Who said so: the tool or a person. */
  by: 'tool' | 'person';
};

export type Ledger = {
  /** All rows of this key, oldest first. */
  rows(key: string): Row[];
  /** Must be safely stored when this returns. */
  add(row: Row): void;
  /** Holds the key until the returned function is called. null = someone else holds it. */
  lock(key: string): (() => void) | null;
};

export type Clock = { now(): number; sleep(ms: number): Promise<void> };

export type Job = {
  /** The name of this one action, for example "invoice-1042". Same action = same key, on every try. */
  key: string;
  hash: string;
  send(): Promise<Attempt>;
  /** Asks the other side if it is there. Without it, an unclear send always goes to a person. */
  check?: () => Promise<Answer>;
};

export type Limits = {
  /** Longest time one send may run. */
  timeoutMs: number;
  /** A "no" counts only this long after the try, because a message can arrive late. */
  settleMs: number;
  /** How often to ask when there is no answer. */
  asks: number;
  /** Real sends allowed for one key, over all runs. */
  maxSends: number;
};

export const DEFAULTS: Limits = { timeoutMs: 60_000, settleMs: 10_000, asks: 3, maxSends: 3 };

export type Result =
  /** "now" = this run sent it. "before" = the ledger knew. "found" = the check found it. */
  | { status: 'sent'; how: 'now' | 'before' | 'found' }
  | { status: 'needs-person'; why: 'no-answer' | 'no-check' | 'too-many-sends' | 'not-started' }
  | { status: 'refused'; why: 'busy' | 'sent-with-other-content' | 'unclear-with-other-content' };

export async function once(job: Job, ledger: Ledger, clock: Clock, limits: Limits = DEFAULTS): Promise<Result> {
  const release = ledger.lock(job.key);
  if (!release) return { status: 'refused', why: 'busy' };
  try {
    for (;;) {
      const rows = ledger.rows(job.key);
      const last = rows.at(-1);
      const write = (state: State): void =>
        ledger.add({ key: job.key, hash: job.hash, state, at: clock.now(), by: 'tool' });

      // The same key with other content is a mistake, unless we know that nothing went out.
      if (last && last.state !== 'not-sent' && last.hash !== job.hash) {
        return { status: 'refused', why: last.state === 'sent' ? 'sent-with-other-content' : 'unclear-with-other-content' };
      }
      if (last?.state === 'sent') return { status: 'sent', how: 'before' };

      if (last?.state === 'unknown' || last?.state === 'trying') {
        if (!job.check) return { status: 'needs-person', why: 'no-check' };
        const answer = await ask(job.check, settledAt(last, limits, clock.now()), clock, limits.asks);
        if (answer === 'unknown') return { status: 'needs-person', why: 'no-answer' };
        write(answer === 'yes' ? 'sent' : 'not-sent');
        if (answer === 'yes') return { status: 'sent', how: 'found' };
      }

      if (sendsSoFar(rows) >= limits.maxSends) return { status: 'needs-person', why: 'too-many-sends' };

      // Written before the send. If the computer dies in the middle, the next run sees "trying" and asks first.
      write('trying');
      const attempt = await job.send().catch((): Attempt => 'unknown');
      if (attempt === 'sent') {
        write('sent');
        return { status: 'sent', how: 'now' };
      }
      if (attempt === 'not-started') {
        write('not-sent');
        return { status: 'needs-person', why: 'not-started' };
      }
      write('unknown');
    }
  } finally {
    release();
  }
}

/** From this moment a "no" can be trusted. After a crash we do not know when the send ended, so its full time counts. */
function settledAt(last: Row, limits: Limits, now: number): number {
  const wait = limits.settleMs + (last.state === 'trying' ? limits.timeoutMs : 0);
  // If the computer clock was set back, last.at lies in the future. Then one full wait from now is enough.
  return Math.min(last.at, now) + wait;
}

async function ask(check: () => Promise<Answer>, settled: number, clock: Clock, asks: number): Promise<Answer> {
  let left = asks;
  while (left > 0) {
    const askedAt = clock.now();
    const answer = await check().catch((): Answer => 'unknown');
    if (answer === 'yes') return 'yes';
    if (answer === 'no' && askedAt >= settled) return 'no';
    if (answer === 'no') {
      await clock.sleep(settled - askedAt); // Too early: it may still be on its way. Ask again later.
      continue;
    }
    left -= 1;
    if (left > 0) await clock.sleep(2_000);
  }
  return 'unknown';
}

/** Tries since a person last decided about this key. */
function sendsSoFar(rows: Row[]): number {
  const decided = rows.findLastIndex((r) => r.by === 'person');
  return rows.slice(decided + 1).filter((r) => r.state === 'trying').length;
}
