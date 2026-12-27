#!/usr/bin/env node
// The command line: reads the options, calls the rules in once.ts, and says the result in plain words.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { check, send } from './command.ts';
import { openLedger } from './ledger.ts';
import { DEFAULTS, once, type Clock, type Job, type Limits, type Result } from './once.ts';

const USAGE = `send-once --key <name> [--check "<command>"] [--content <file>]... [--timeout 60s] [--settle 10s]
          [--max-sends 3] [--dir .send-once] [--json] [--] <command> [args...]
send-once log [--key <name>] [--dir .send-once] [--json]
send-once settle <key> sent|not-sent [--dir .send-once]

--check must print yes or no as its last line: is the message there?
Exit codes: 0 sent, 1 send-once failed, 3 a person must decide, 4 same key but different content, 5 busy, 64 wrong usage`;

const EXIT = { sent: 0, failed: 1, person: 3, differentContent: 4, busy: 5, usage: 64 };
const DAY = 24 * 60 * 60 * 1000;
const dir = { type: 'string', default: '.send-once' } as const;
const json = { type: 'boolean', default: false } as const;

class UsageError extends Error {}

const clock: Clock = {
  now: Date.now,
  // Node fires a timer of more than 24 days at once, so a wrong computer clock must not give us one.
  sleep: (ms) => new Promise((done) => setTimeout(done, Math.min(ms, 2 * DAY))),
};

async function sendCommand(args: string[]): Promise<number> {
  const split = optionsEnd(args);
  const argv = args.slice(args[split] === '--' ? split + 1 : split);
  if (argv.length === 0) throw new UsageError('Put the send command at the end.');
  // For example --check node x.js -- node send.js. Without this, "x.js" would run as the send command.
  if (args[split] !== '--' && argv.includes('--')) {
    throw new UsageError(`"${argv[0]}" is in the wrong place. Put the --check command in quotes, and -- right before the send command.`);
  }
  const { values } = parseArgs({
    args: args.slice(0, split),
    options: {
      key: { type: 'string' },
      check: { type: 'string' },
      content: { type: 'string', multiple: true, default: [] },
      timeout: { type: 'string', default: `${DEFAULTS.timeoutMs}ms` },
      settle: { type: 'string', default: `${DEFAULTS.settleMs}ms` },
      'max-sends': { type: 'string', default: `${DEFAULTS.maxSends}` },
      dir,
      json,
    },
  });
  const key = goodKey(values.key);
  const limits: Limits = {
    timeoutMs: duration(values.timeout, '--timeout', 1),
    settleMs: duration(values.settle, '--settle', 0),
    asks: DEFAULTS.asks,
    maxSends: Number(values['max-sends']),
  };
  if (!Number.isInteger(limits.maxSends) || limits.maxSends < 1) throw new UsageError('--max-sends must be 1 or more.');
  const checkCommand = values.check;
  const job: Job = {
    key,
    hash: fingerprint(argv, values.content),
    send: () => send(argv, key, limits.timeoutMs, values.json ? 2 : 1),
    ...(checkCommand === undefined ? {} : { check: () => check(checkCommand, key) }),
  };

  const result = await once(job, openLedger(values.dir), clock, limits);
  const { exit, text } = explain(key, result, limits, values.dir);
  if (values.json) console.log(JSON.stringify({ key, ...result, exit, text }));
  else console.error(text);
  return exit;
}

/** Where our own options end and the send command starts. We cannot rely on "--": Windows PowerShell removes it. */
function optionsEnd(args: string[]): number {
  let i = 0;
  while (args[i]?.startsWith('--') && args[i] !== '--') i += args[i] === '--json' || args[i]?.includes('=') ? 1 : 2;
  return i;
}

function logCommand(args: string[]): number {
  const { values } = parseArgs({ args, options: { key: { type: 'string' }, dir, json } });
  const ledger = openLedger(values.dir);
  const rows = values.key === undefined ? ledger.list() : ledger.rows(values.key);
  if (values.json) console.log(JSON.stringify({ rows }));
  else if (rows.length === 0) console.log('No rows.');
  else for (const r of rows) console.log(`${new Date(r.at).toISOString()}  ${r.state.padEnd(8)}  ${r.by.padEnd(6)}  ${r.key}`);
  return 0;
}

function settleCommand(args: string[]): number {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { dir } });
  const [name, state, ...rest] = positionals;
  if ((state !== 'sent' && state !== 'not-sent') || rest.length > 0) throw new UsageError('Say: settle <key> sent|not-sent');
  const key = goodKey(name);
  const done = openLedger(values.dir).settle(key, state, clock.now());
  if (done === 'busy') return say(EXIT.busy, `${key}: a run is still busy with this key. Try again when it is done.`);
  if (done === 'nothing-to-settle') return say(EXIT.usage, `${key}: there is nothing to settle for this key. Nothing changed.`);
  return say(0, `${key}: saved as ${state}.${state === 'not-sent' ? ' The next run may send it again.' : ''}`);
}

/** Every part gets its kind and length in front, so that ["ab", "c"] and ["a", "bc"] are not the same. */
function fingerprint(argv: string[], files: string[]): string {
  const hash = createHash('sha256');
  const add = (kind: string, part: Buffer): void => void hash.update(`${kind}:${part.length}:`).update(part);
  for (const arg of argv) add('arg', Buffer.from(arg));
  for (const file of files) {
    try {
      add('file', readFileSync(file));
    } catch {
      throw new UsageError(`Cannot read the --content file ${file}. Nothing was sent.`);
    }
  }
  return hash.digest('hex');
}

/** Simple characters only, because we print the key inside commands that a person will copy. */
function goodKey(key: string | undefined): string {
  if (key !== undefined && /^\w[\w.:@/+-]{0,199}$/.test(key)) return key;
  throw new UsageError('A key is needed. Use letters, digits and . _ : @ / + - without spaces, for example invoice-1042.');
}

function duration(text: string, name: string, least: number): number {
  const [, number, unit] = /^(\d+)(ms|s|m)$/.exec(text) ?? [];
  const ms = Number(number) * (unit === 'm' ? 60_000 : unit === 's' ? 1_000 : 1);
  if (ms >= least && ms <= DAY) return ms;
  throw new UsageError(`${name} must look like 500ms, 60s or 2m, and be at most one day.`);
}

function explain(key: string, result: Result, limits: Limits, folder: string): { exit: number; text: string } {
  if (result.status === 'sent') {
    const how = { now: 'sent.', before: 'was already sent. Nothing sent now.', found: 'the check found it. It is sent.' };
    return { exit: EXIT.sent, text: `${key}: ${how[result.how]}` };
  }
  if (result.why === 'busy') return { exit: EXIT.busy, text: `${key}: another run is busy with this key. This run sent nothing.` };
  const why = {
    'sent-with-other-content': `A message with this key was already sent, with a different command or content.
Nothing was sent now. A really new message needs a new key. Only a person decides that.`,
    'unclear-with-other-content': `The command or content has changed, but an earlier try with this key is still unclear.
It may be sent or not. Nothing was sent now.`,
    'not-started': `The command could not be started, so nothing was sent. Fix the command and run this again.
On Windows, .cmd files (npm, npx and similar) cannot be started directly. Use "node <script>", the .exe, or "cmd /c <name>.cmd".`,
    'no-check': 'A try ended without a clear answer. It may be sent or not. There is no --check to find out.',
    'no-answer': 'A try ended without a clear answer. It may be sent or not. The check could not say yes or no.',
    'too-many-sends': `The limit of ${limits.maxSends} tries is reached, and nothing shows that it was sent.`,
  };
  const text = `${key}: ${why[result.why]}`;
  if (result.why === 'sent-with-other-content') return { exit: EXIT.differentContent, text };
  if (result.why === 'not-started') return { exit: EXIT.person, text };
  // Full paths, so that these commands work from any folder.
  const settle = (state: string) => `node "${fileURLToPath(import.meta.url)}" settle ${key} ${state} --dir "${resolve(folder)}"`;
  return { exit: result.why === 'unclear-with-other-content' ? EXIT.differentContent : EXIT.person, text: `${text}
A person must decide. Do not run the command by hand before you look.
Look in the place where the message should be. Then run one of these:
  It is there:      ${settle('sent')}
  It is not there:  ${settle('not-sent')}` };
}

function say(exit: number, text: string): number {
  console.error(text);
  return exit;
}

try {
  const args = process.argv.slice(2);
  if (args[0] === undefined || args[0] === '--help') console.log(USAGE);
  else if (args[0] === 'log') process.exitCode = logCommand(args.slice(1));
  else if (args[0] === 'settle') process.exitCode = settleCommand(args.slice(1));
  else process.exitCode = await sendCommand(args);
} catch (error) {
  const { code, message } = error as NodeJS.ErrnoException;
  const usage = error instanceof UsageError || code?.startsWith('ERR_PARSE_ARGS');
  const text = usage
    ? `${message}\n\n${USAGE}`
    : `send-once itself failed: ${message}\nRun the same send-once line again. It reads the ledger first.
If this comes back, stop. Look in the mailbox before anything is sent again.`;
  process.exitCode = say(usage ? EXIT.usage : EXIT.failed, text);
}
