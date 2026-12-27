// The rules alone: a fake clock and a ledger in memory. No files, no processes, no waiting.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once, type Answer, type Attempt, type Job, type Ledger, type Limits, type Row, type State } from '../src/once.ts';

const LIMITS: Limits = { timeoutMs: 60_000, settleMs: 10_000, asks: 3, maxSends: 3 };
const START = 1_000_000;

/** `sends` and `answers` are used one by one; the last one repeats. An Error in the list is thrown. */
function setup(sends: (Attempt | Error)[], answers?: (Answer | Error)[], old: Row[] = []) {
  const rows = [...old];
  const seen = { sends: 0, checks: 0, held: false, now: START };
  const next = <T>(list: (T | Error)[], n: number): T => {
    const item = list[Math.min(n, list.length) - 1];
    if (item === undefined || item instanceof Error) throw item ?? new Error('empty list');
    return item;
  };
  const ledger: Ledger = {
    rows: (key) => rows.filter((r) => r.key === key),
    add: (row) => void rows.push(row),
    lock: () => {
      if (seen.held) return null;
      seen.held = true;
      return () => void (seen.held = false);
    },
  };
  const clock = { now: () => seen.now, sleep: async (ms: number) => void (seen.now += ms) };
  const job: Job = {
    key: 'k',
    hash: 'h1',
    send: async () => next(sends, ++seen.sends),
    ...(answers && { check: async () => next(answers, ++seen.checks) }),
  };
  const run = (change: Partial<Job> = {}) => once({ ...job, ...change }, ledger, clock, LIMITS);
  return { run, seen, ledger, states: () => rows.map((r) => r.state) };
}

const row = (state: State, by: Row['by'] = 'tool', at = START, hash = 'h1'): Row => ({ key: 'k', hash, state, at, by });

test('a clear send is saved, and the next run sends nothing', async () => {
  const s = setup(['sent']);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'now' });
  assert.deepEqual(await s.run(), { status: 'sent', how: 'before' });
  assert.equal(s.seen.sends, 1);
  assert.deepEqual(s.states(), ['trying', 'sent']);
});

test('"trying" is saved before the send starts', async () => {
  const s = setup(['sent']);
  await s.run({ send: async () => (assert.deepEqual(s.states(), ['trying']), 'sent') });
});

test('unclear send, check says yes: no second send', async () => {
  const s = setup(['unknown'], ['yes']);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'found' });
  assert.equal(s.seen.sends, 1);
  assert.deepEqual(s.states(), ['trying', 'unknown', 'sent']);
});

test('unclear send, check says no after the settle time: sends again', async () => {
  const s = setup(['unknown', 'sent'], ['no']);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'now' });
  assert.equal(s.seen.sends, 2);
  assert.equal(s.seen.now, START + LIMITS.settleMs); // The early "no" did not count.
  assert.deepEqual(s.states(), ['trying', 'unknown', 'not-sent', 'trying', 'sent']);
});

test('a message that arrives late is found, not sent again', async () => {
  const s = setup(['unknown'], ['no', 'yes']);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'found' });
  assert.equal(s.seen.sends, 1);
});

test('a send that throws counts as unclear', async () => {
  const s = setup([new Error('boom')], ['yes']);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'found' });
  assert.deepEqual(s.states(), ['trying', 'unknown', 'sent']);
});

test('no check: a person decides, also on the next run', async () => {
  const s = setup(['unknown']);
  assert.deepEqual(await s.run(), { status: 'needs-person', why: 'no-check' });
  assert.deepEqual(await s.run(), { status: 'needs-person', why: 'no-check' });
  assert.equal(s.seen.sends, 1);
});

test('the check never answers: asked 3 times, then a person decides', async () => {
  const s = setup(['unknown'], ['unknown', new Error('network'), 'unknown']);
  assert.deepEqual(await s.run(), { status: 'needs-person', why: 'no-answer' });
  assert.equal(s.seen.checks, 3);
  assert.equal(s.seen.sends, 1);
});

test('the check answers on the second question', async () => {
  const s = setup(['unknown'], ['unknown', 'yes']);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'found' });
});

test('the limit of sends holds over several runs', async () => {
  const s = setup(['unknown'], ['no']);
  assert.deepEqual(await s.run(), { status: 'needs-person', why: 'too-many-sends' });
  assert.deepEqual(await s.run(), { status: 'needs-person', why: 'too-many-sends' });
  assert.equal(s.seen.sends, 3);
});

test('after a person says "not-sent" the count starts again', async () => {
  const s = setup(['sent'], ['no'], [row('trying'), row('trying'), row('trying'), row('not-sent', 'person')]);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'now' });
});

test('after a person says "sent" nothing is sent', async () => {
  const s = setup(['sent'], ['no'], [row('trying'), row('unknown'), row('sent', 'person')]);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'before' });
  assert.equal(s.seen.sends, 0);
});

test('the command never started: nothing sent, no retry, and a corrected command may run', async () => {
  const s = setup(['not-started', 'sent']);
  assert.deepEqual(await s.run(), { status: 'needs-person', why: 'not-started' });
  assert.equal(s.seen.sends, 1);
  assert.deepEqual(await s.run({ hash: 'h2' }), { status: 'sent', how: 'now' });
});

test('after a crash the next run asks first and waits timeout + settle before it believes "no"', async () => {
  const s = setup(['sent'], ['no'], [row('trying')]);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'now' });
  assert.equal(s.seen.now, START + LIMITS.timeoutMs + LIMITS.settleMs);
  assert.deepEqual(s.states(), ['trying', 'not-sent', 'trying', 'sent']);
});

test('the computer clock was set back a day: waits one normal wait, not a day', async () => {
  const s = setup(['sent'], ['no'], [row('unknown', 'tool', START + 86_400_000)]);
  assert.deepEqual(await s.run(), { status: 'sent', how: 'now' });
  assert.equal(s.seen.now, START + LIMITS.settleMs);
});

for (const state of ['trying', 'unknown', 'sent'] as const) {
  test(`same key with different content is refused after "${state}"`, async () => {
    const s = setup(['sent'], ['no'], [row(state, 'tool', START, 'other')]);
    assert.deepEqual(await s.run(), { status: 'refused', why: state === 'sent' ? 'sent-with-other-content' : 'unclear-with-other-content' });
    assert.equal(s.seen.sends, 0);
  });
}

test('a busy key is refused, and the lock is free after every run, also after an error', async () => {
  const s = setup(['sent']);
  const release = s.ledger.lock('k');
  assert.deepEqual(await s.run(), { status: 'refused', why: 'busy' });
  release?.();
  const full = { ...s.ledger, add: () => { throw new Error('disk full'); } };
  await assert.rejects(once({ key: 'k', hash: 'h1', send: async () => 'sent' }, full, { now: () => 0, sleep: async () => {} }));
  assert.equal(s.seen.held, false);
  await s.run();
  assert.equal(s.seen.held, false);
});

test('KNOWN LIMIT: a check that lies still gives a double', async () => {
  let mailbox = 0;
  const s = setup([], ['no']);
  await s.run({ send: async () => (++mailbox === 1 ? 'unknown' : 'sent') }); // The first one did arrive.
  assert.equal(mailbox, 2);
});
