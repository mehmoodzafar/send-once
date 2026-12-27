// Built from src/once.ts by docs/build.ts. Do not edit.
// The rules of send-once. No files, no processes, no clock of its own, so the same code runs in the CLI,
// in the tests and in the browser page.
//
// The main rule: a failed send is not proof that nothing was sent. Before sending again, ask the place the
// message went to. Only a clear "no" allows another send. No answer means stop and ask a person.

/** Is it there? "unknown" = nobody could tell us. */

/** What one try told us. "unknown" = a timeout or an error: it may have gone out. "not-started" = it never ran. */

/** One line of the ledger. Lines are only added, never changed. */

export const DEFAULTS         = { timeoutMs: 60_000, settleMs: 10_000, asks: 3, maxSends: 3 };

export async function once(job     , ledger        , clock       , limits         = DEFAULTS)                  {
  const release = ledger.lock(job.key);
  if (!release) return { status: 'refused', why: 'busy' };
  try {
    for (;;) {
      const rows = ledger.rows(job.key);
      const last = rows.at(-1);
      const write = (state       )       =>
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
      const attempt = await job.send().catch(()          => 'unknown');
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
function settledAt(last     , limits        , now        )         {
  const wait = limits.settleMs + (last.state === 'trying' ? limits.timeoutMs : 0);
  // If the computer clock was set back, last.at lies in the future. Then one full wait from now is enough.
  return Math.min(last.at, now) + wait;
}

async function ask(check                       , settled        , clock       , asks        )                  {
  let left = asks;
  while (left > 0) {
    const askedAt = clock.now();
    const answer = await check().catch(()         => 'unknown');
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
function sendsSoFar(rows       )         {
  const decided = rows.findLastIndex((r) => r.by === 'person');
  return rows.slice(decided + 1).filter((r) => r.state === 'trying').length;
}
