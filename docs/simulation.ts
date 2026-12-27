// The fake mailbox and the bad connection behind the page. No DOM and no real time, so every run gives the same
// steps. The right side runs the real rules from src/once.ts. Only the mail service and the clock are fake.

import { once } from '../src/once.ts';
import type { Answer, Attempt, Clock, Ledger, Row, State } from '../src/once.ts';

/** What the connection does with one send. Times are in ms after the send starts. null = never arrives. */
type Fate = { arrivesAfter: number | null; endsAfter: number; ends: Attempt | 'crash' };

const WORKS: Fate = { arrivesAfter: 1_000, endsAfter: 2_000, ends: 'sent' };
const ANSWER_LOST: Fate = { arrivesAfter: 1_000, endsAfter: 60_000, ends: 'unknown' };
const LATE: Fate = { arrivesAfter: 66_000, endsAfter: 60_000, ends: 'unknown' };
const MAIL_LOST: Fate = { arrivesAfter: null, endsAfter: 60_000, ends: 'unknown' };
const CRASH: Fate = { arrivesAfter: 1_000, endsAfter: 5_000, ends: 'crash' };

export type Case = {
  id: string;
  name: string;
  story: string;
  /** What happens to send number n. The first send is 1. */
  fate(n: number): Fate;
  /** Can the mailbox answer "is it there?" */
  checkWorks: boolean;
};

export const CASES: Case[] = [
  {
    id: 'answer-lost',
    name: 'Answer is lost',
    story: 'Every mail arrives after 1 second. The OK never comes back.',
    fate: () => ANSWER_LOST,
    checkWorks: true,
  },
  {
    id: 'late',
    name: 'Mail is late',
    story: 'Every mail arrives after 66 seconds. The mail command stops waiting after 60.',
    fate: () => LATE,
    checkWorks: true,
  },
  {
    id: 'crash',
    name: 'App crashes',
    story: 'The first mail arrives, then the app crashes. It starts again 10 seconds later, and the connection works.',
    fate: (n) => (n === 1 ? CRASH : WORKS),
    checkWorks: true,
  },
  {
    id: 'never-arrives',
    name: 'First mail never arrives',
    story: 'The first mail is really lost. After that the connection works again.',
    fate: (n) => (n === 1 ? MAIL_LOST : WORKS),
    checkWorks: true,
  },
  {
    id: 'silent-check',
    name: 'Check gives no answer',
    story: 'Every mail arrives, but the OK is lost. The mailbox does not answer questions either.',
    fate: () => ANSWER_LOST,
    checkWorks: false,
  },
];

/** One thing that happened. "at" is simulated time in ms. */
export type Step =
  | { kind: 'mail'; at: number }
  | { kind: 'note'; at: number; text: string }
  | { kind: 'row'; at: number; state: State; text: string }
  | { kind: 'end'; at: number; text: string; needsPerson: boolean };

/** What the visitor can see after a run: the new steps in time order, and all copies in the inbox. */
export type Run = { steps: Step[]; copies: number; needsPerson: boolean };

const CRASHED = Symbol('crashed');

/** A clock, a mailbox and a mail command. Each side of the page gets its own. */
class World {
  time = 0;
  arrivals: number[] = [];
  steps: Step[] = [];
  /** Did the last send come back with an OK? */
  gotOk = false;
  readonly clock: Clock = {
    now: () => this.time,
    sleep: async (ms) => void (this.time += ms),
  };
  private readonly scenario: Case;
  private sends = 0;
  private crash: () => void = () => {};

  constructor(scenario: Case) {
    this.scenario = scenario;
  }

  note(text: string): void {
    this.steps.push({ kind: 'note', at: this.time, text });
  }

  async send(): Promise<Attempt> {
    this.sends += 1;
    const fate = this.scenario.fate(this.sends);
    if (fate.arrivesAfter !== null) {
      const at = this.time + fate.arrivesAfter;
      this.arrivals.push(at);
      this.steps.push({ kind: 'mail', at });
    }
    this.time += fate.endsAfter;
    this.gotOk = fate.ends === 'sent';
    if (fate.ends !== 'crash') return fate.ends;
    this.crash();
    return new Promise<never>(() => {}); // A crashed app never gets an answer.
  }

  async check(): Promise<Answer> {
    if (!this.scenario.checkWorks) {
      this.time += 5_000;
      this.note('Asks the mailbox: is it there? No answer.');
      return 'unknown';
    }
    const there = this.arrivals.some((at) => at <= this.time);
    this.note(`Asks the mailbox: is it there? ${there ? 'Yes.' : 'No.'}`);
    return there ? 'yes' : 'no';
  }

  /** Runs the app. After a crash it starts the same app again, 10 seconds later. */
  async run<T>(app: () => Promise<T>, onRestart: () => void): Promise<T> {
    for (;;) {
      const crashed = new Promise<typeof CRASHED>((resolve) => (this.crash = () => resolve(CRASHED)));
      const result = await Promise.race([app(), crashed]);
      if (result !== CRASHED) return result;
      this.time += 10_000;
      onRestart();
    }
  }

  /** Closes a run and hands over its steps, oldest first. */
  finish(text: string, needsPerson: boolean): Run {
    this.steps.push({ kind: 'end', at: this.time, text, needsPerson });
    const steps = this.steps.sort((a, b) => a.at - b.at);
    this.steps = [];
    return { steps, copies: this.arrivals.length, needsPerson };
  }
}

export const MAX_TRIES = 5;

/** Left side: a normal retry loop. No OK means wait 2 seconds and send again, 5 tries at most. */
export async function runRetryLoop(scenario: Case): Promise<Run> {
  const world = new World(scenario);
  const gotOk = await world.run(
    async () => {
      for (let n = 1; n <= MAX_TRIES; n += 1) {
        if ((await world.send()) === 'sent') {
          world.note(`Try ${n}: got an OK.`);
          return true;
        }
        world.note(`Try ${n}: no OK after 60 seconds.`);
        if (n < MAX_TRIES) await world.clock.sleep(2_000);
      }
      return false;
    },
    () => world.note('The app crashed and starts again. It remembers nothing.'),
  );
  return world.finish(gotOk ? 'Done.' : `Gives up after ${MAX_TRIES} tries. It thinks no mail was sent.`, false);
}

/** Right side: the real once() with a ledger in memory. */
export class SendOnce {
  readonly rows: Row[] = [];
  private readonly world: World;
  private locked = false;

  constructor(scenario: Case) {
    this.world = new World(scenario);
  }

  async run(): Promise<Run> {
    const { world } = this;
    const ledger: Ledger = {
      rows: () => [...this.rows],
      add: (row) => this.add(row),
      lock: () => {
        if (this.locked) return null;
        this.locked = true;
        return () => void (this.locked = false);
      },
    };
    const job = { key: 'invoice-1042', hash: 'fake-hash', send: () => world.send(), check: () => world.check() };
    const result = await world.run(
      () => once(job, ledger, world.clock),
      () => {
        this.locked = false; // The lock ends with the crashed app. The ledger stays.
        world.note('The app crashed and starts again. It reads the ledger.');
      },
    );
    if (result.status === 'sent') return world.finish('Done.', false);
    return world.finish('Stops. It does not know, so it asks a person.', true);
  }

  /** The visitor acts as the person, 5 minutes later: one ledger row, then the same command again. */
  async personSays(arrived: boolean): Promise<Run> {
    this.world.time += 300_000;
    const state = arrived ? 'sent' : 'not-sent';
    this.add({ key: 'invoice-1042', hash: 'fake-hash', state, at: this.world.time, by: 'person' });
    return this.run();
  }

  private add(row: Row): void {
    const text = rowText(row, this.world.gotOk);
    this.rows.push(row);
    this.world.steps.push({ kind: 'row', at: row.at, state: row.state, text });
  }
}

/** A ledger row in plain words. */
function rowText(row: Row, gotOk: boolean): string {
  if (row.by === 'person') return row.state === 'sent' ? 'A person says: it arrived.' : 'A person says: it did not arrive.';
  if (row.state === 'trying') return 'Writes this down first, then sends.';
  if (row.state === 'unknown') return 'No OK after 60 seconds. It may be there.';
  if (row.state === 'not-sent') return 'Still not there after 10 more seconds. It may send again.';
  return gotOk ? 'The mail service said OK.' : 'It is there. No second send.';
}
