// The same broken mail program, two ways to call it. Only fakes: no mail leaves this computer.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { send } from '../src/command.ts';
import { readMails } from '../test/fixtures/mail.ts';

const NODE = process.execPath;
const MAIL = resolve(import.meta.dirname, '../test/fixtures/mail.ts');
const CLI = resolve(import.meta.dirname, '../src/cli.ts');
const TIMEOUT = 1_200;
// Two times the mail goes out, but the program hangs and never says so. The third time all is fine.
const MODES = 'deliver-then-hang,deliver-then-hang,ok';

const folder = mkdtempSync(join(tmpdir(), 'send-once-demo-'));
const boxA = join(folder, 'a.txt');
const boxB = join(folder, 'b.txt');

console.log('A mail program that delivers the mail, but gives no answer the first two times.\n');

console.log('1) A normal retry loop: "no answer, so try again"');
for (let i = 1; i <= 5; i++) {
  const answer = await send([NODE, MAIL, 'send', boxA, 'hello', MODES], 'demo', TIMEOUT, 1);
  console.log(`   try ${i}: ${answer === 'sent' ? 'ok' : 'timeout'}`);
  if (answer === 'sent') break;
}
console.log(`   Copies in the inbox: ${readMails(boxA).length}\n`);

console.log('2) The same mail program with send-once: "no answer, so look first"');
const dir = join(folder, 'ledger');
const check = `"${NODE}" "${MAIL}" has "${boxB}" hello`;
const run = spawnSync(NODE, [CLI, '--key', 'hello-mail', '--check', check, '--timeout', `${TIMEOUT}ms`, '--dir', dir,
  '--', NODE, MAIL, 'send', boxB, 'hello', MODES], { encoding: 'utf8' });
console.log(`   ${run.stderr.trim()}`);
console.log(`   Copies in the inbox: ${readMails(boxB).length}\n`);

console.log('What the ledger of send-once says:');
const log = spawnSync(NODE, [CLI, 'log', '--dir', dir], { encoding: 'utf8' });
console.log(log.stdout.trimEnd().replace(/^/gm, '   '));

// The automatic run on GitHub must fail if the demo stops showing the truth.
if (run.status !== 0 || readMails(boxB).length !== 1) process.exitCode = 1;
rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
