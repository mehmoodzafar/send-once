import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TestContext } from 'node:test';
import { readMails } from './fixtures/mail.ts';

export const NODE = process.execPath;
const CLI = resolve(import.meta.dirname, '../src/cli.ts');
const MAIL = resolve(import.meta.dirname, 'fixtures/mail.ts');

/** A new empty folder for one test, with a fake mailbox and a ledger in it. */
export function workspace(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'send-once-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const outbox = join(folder, 'outbox.txt');
  return {
    folder,
    dir: join(folder, 'ledger'),
    mail: (modes: string, subject = 'hello') => [NODE, MAIL, 'send', outbox, subject, modes],
    check: `"${NODE}" "${MAIL}" has "${outbox}" hello`,
    copies: () => readMails(outbox).length,
  };
}

export function startCli(args: string[]): ChildProcess {
  return spawn(NODE, [CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
}

export async function cli(...args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  const child = startCli(args);
  let out = '';
  let err = '';
  child.stdout?.on('data', (d) => (out += d));
  child.stderr?.on('data', (d) => (err += d));
  const code = await new Promise<number | null>((done) => child.on('close', done));
  return { code, out, err };
}

/** Looks again and again until it is true. This is safer than one fixed sleep on a slow computer. */
export async function until(what: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((done) => setTimeout(done, 25));
  }
}
