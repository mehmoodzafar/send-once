// The real ledger file and the real lock, with real processes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once as event } from 'node:events';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openLedger } from '../src/ledger.ts';
import type { State } from '../src/once.ts';
import { cli, NODE, startCli, until, workspace } from './helpers.ts';

const row = (key: string, state: State, at = 1) => ({ key, hash: 'h', state, at, by: 'tool' as const });

test('rows come back in order, per key, also after opening again', (t) => {
  const { dir } = workspace(t);
  const first = openLedger(dir);
  first.add(row('a', 'trying'));
  first.add(row('b', 'trying'));
  first.add(row('a', 'sent', 2));
  first.close();
  const second = openLedger(dir);
  assert.deepEqual(second.rows('a'), [row('a', 'trying'), row('a', 'sent', 2)]);
  assert.equal(second.list().length, 3);
  second.close();
});

test('SQLite refuses to change or delete a row', (t) => {
  const { dir } = workspace(t);
  const ledger = openLedger(dir);
  ledger.add(row('a', 'sent'));
  ledger.close();
  const db = new DatabaseSync(join(dir, 'ledger.sqlite'));
  assert.throws(() => db.exec("UPDATE rows SET state = 'not-sent'"), /never changed/);
  assert.throws(() => db.exec('DELETE FROM rows'), /never deleted/);
  db.close();
});

test('settle: only when it changes something, and only when nobody holds the key', (t) => {
  const { dir } = workspace(t);
  const ledger = openLedger(dir);
  assert.equal(ledger.settle('a', 'sent', 5), 'nothing-to-settle');
  ledger.add(row('a', 'unknown'));
  const release = ledger.lock('a');
  assert.equal(ledger.settle('a', 'sent', 5), 'busy');
  release?.();
  assert.equal(ledger.settle('a', 'sent', 5), 'done');
  assert.deepEqual(ledger.rows('a').at(-1), { key: 'a', hash: 'h', state: 'sent', at: 5, by: 'person' });
  assert.equal(ledger.settle('a', 'sent', 6), 'nothing-to-settle');
  // A person can correct a wrong answer.
  assert.equal(ledger.settle('a', 'not-sent', 7), 'done');
  assert.equal(ledger.settle('a', 'sent', 8), 'done');
  ledger.close();
});

test('the lock of a killed process is free again; other keys were never blocked', async (t) => {
  const { dir } = workspace(t);
  const holder = spawn(NODE, [resolve(import.meta.dirname, 'fixtures/hold-lock.ts'), dir, 'a'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [said] = await event(holder.stdout, 'data');
  assert.equal(String(said).trim(), 'locked');
  const ledger = openLedger(dir);
  assert.equal(ledger.lock('a'), null);
  ledger.lock('b')?.();
  assert.equal((await cli('--key', 'a', '--dir', dir, '--', NODE, '-e', '0')).code, 5);

  holder.kill('SIGKILL');
  await event(holder, 'exit');
  let release: (() => void) | null = null;
  await until(() => (release = ledger.lock('a')) !== null);
  (release as (() => void) | null)?.();
  ledger.close();
});

test('four processes with the same key at the same time: exactly one send', async (t) => {
  const w = workspace(t);
  const args = ['--key', 'a', '--dir', w.dir, '--check', w.check, '--', ...w.mail('ok')];
  const ends = await Promise.all([1, 2, 3, 4].map(() => cli(...args)));
  assert.equal(w.copies(), 1);
  // Each one says "sent" (now or before) or "busy". Nobody fails.
  for (const end of ends) assert.ok(end.code === 0 || end.code === 5, end.err);
  assert.equal(ends.filter((e) => e.err.includes('a: sent.')).length, 1);
});

test('killed in the middle of a send: the next run asks first and finds it', async (t) => {
  const w = workspace(t);
  const args = ['--key', 'a', '--dir', w.dir, '--check', w.check, '--', ...w.mail('deliver-then-hang')];
  const run = startCli(args);
  await until(() => w.copies() === 1);
  run.kill('SIGKILL');
  await event(run, 'exit');

  const ledger = openLedger(w.dir);
  assert.deepEqual(ledger.rows('a').map((r) => r.state), ['trying']);
  ledger.close();
  const next = await cli(...args);
  assert.equal(next.code, 0, next.err);
  assert.match(next.err, /the check found it/);
  assert.equal(w.copies(), 1);
});
