// The real command line against a fake mail program.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { check, send } from '../src/command.ts';
import { cli, NODE, workspace } from './helpers.ts';

// Long enough for the fake mail program to start and deliver on a busy computer, before it is stopped.
const TIMEOUT = 2_500;

// A few at a time: each test starts its own processes in its own folder, and most of the time is waiting.
describe('cli', { concurrency: 4 }, () => {
  test('HEADLINE: a retry loop gives 3 copies, send-once gives 1', async (t) => {
    const modes = 'deliver-then-hang,deliver-then-hang,ok';
    const naive = workspace(t);
    const [program = '', ...args] = naive.mail(modes);
    for (let i = 0; i < 5; i++) {
      if ((await send([program, ...args], 'x', TIMEOUT, 2)) === 'sent') break;
    }
    assert.equal(naive.copies(), 3);

    const w = workspace(t);
    const run = () => cli('--key', 'a', '--dir', w.dir, '--check', w.check, '--timeout', `${TIMEOUT}ms`, '--', ...w.mail(modes));
    for (let i = 0; i < 3; i++) assert.equal((await run()).code, 0); // The agent may even call it again and again.
    assert.equal(w.copies(), 1);
  });

  test('delivered, then exit 1: found, not sent again', async (t) => {
    const w = workspace(t);
    const end = await cli('--key', 'a', '--dir', w.dir, '--check', w.check, '--', ...w.mail('deliver-then-fail'));
    assert.equal(end.code, 0, end.err);
    assert.equal(w.copies(), 1);
  });

  test('delivered late: the first "no" is not believed', async (t) => {
    const w = workspace(t);
    const end = await cli('--key', 'a', '--dir', w.dir, '--check', w.check, '--settle', '4s', '--', ...w.mail('deliver-late'));
    assert.equal(end.code, 0, end.err);
    assert.equal(w.copies(), 1);
  });

  test('really failed: sent again after a clear "no"', async (t) => {
    const w = workspace(t);
    const end = await cli('--key', 'a', '--dir', w.dir, '--check', w.check, '--settle', '50ms', '--', ...w.mail('fail,ok'));
    assert.equal(end.code, 0, end.err);
    assert.equal(w.copies(), 1);
  });

  test('always fails: stops at --max-sends, and a person can allow more', async (t) => {
    const w = workspace(t);
    const run = () => cli('--key', 'a', '--dir', w.dir, '--check', w.check, '--settle', '0s', '--max-sends', '2', '--', ...w.mail('fail,fail,ok'));
    assert.equal((await run()).code, 3);
    assert.equal((await cli('settle', 'a', 'not-sent', '--dir', w.dir)).code, 0);
    assert.equal((await run()).code, 0);
    assert.equal(w.copies(), 1);
  });

  test('no check: exit 3 with two settle commands that work when copied', async (t) => {
    const w = workspace(t);
    const run = () => cli('--key', 'a', '--dir', w.dir, '--', ...w.mail('deliver-then-fail'));
    const end = await run();
    assert.equal(end.code, 3);
    assert.match(end.err, /Do not run the command by hand before you look/);
    assert.match(end.err, /settle a not-sent/);
    const line = /node ".*settle a sent.*/.exec(end.err)?.[0] ?? '';
    assert.equal(spawnSync(line, { shell: true }).status, 0);
    const again = await run();
    assert.equal(again.code, 0);
    assert.match(again.err, /already sent/);
    assert.equal(w.copies(), 1);
    assert.equal((await cli('settle', 'a', 'sent', '--dir', w.dir)).code, 64); // Already saved as sent.
  });

  test('a check that gives no answer: exit 3, one send only', async (t) => {
    const w = workspace(t);
    const end = await cli('--key', 'a', '--dir', w.dir, '--check', 'exit 1', '--', ...w.mail('deliver-then-fail'));
    assert.equal(end.code, 3);
    assert.match(end.err, /could not say yes or no/);
    assert.equal(w.copies(), 1);
  });

  test('a command that does not exist: exit 3, "nothing was sent"', async (t) => {
    const w = workspace(t);
    const end = await cli('--key', 'a', '--dir', w.dir, '--', 'no-such-program-here');
    assert.equal(end.code, 3);
    assert.match(end.err, /nothing was sent/);
  });

  test('same key: other argument or other file content is refused with 4', async (t) => {
    const w = workspace(t);
    const body = join(w.folder, 'body.txt');
    const run = (subject: string) => cli('--key', 'a', '--dir', w.dir, '--content', body, '--', ...w.mail('ok', subject));
    writeFileSync(body, 'one');
    assert.equal((await run('hello')).code, 0);
    const other = await run('hello!');
    assert.equal(other.code, 4);
    assert.match(other.err, /already sent/);
    assert.doesNotMatch(other.err, /settle/); // It was sent. Do not offer a way to send it again.
    writeFileSync(body, 'two');
    assert.equal((await run('hello')).code, 4);
    assert.equal(w.copies(), 1);
  });

  test('works without "--", because Windows PowerShell removes it', async (t) => {
    const w = workspace(t);
    assert.equal((await cli('--key', 'a', '--json', `--dir=${w.dir}`, ...w.mail('ok'))).code, 0);
    assert.equal(w.copies(), 1);
  });

  test('unclear try, then the command is changed: exit 4 with a way out', async (t) => {
    const w = workspace(t);
    const run = (subject: string) => cli('--key', 'a', '--dir', w.dir, '--', ...w.mail('deliver-then-fail', subject));
    assert.equal((await run('one')).code, 3);
    const end = await run('two');
    assert.equal(end.code, 4);
    assert.match(end.err, /settle a sent/);
    assert.equal(w.copies(), 1);
  });

  test('--json: one object on stdout, the output of the command on stderr', async (t) => {
    const w = workspace(t);
    const end = await cli('--key', 'a', '--dir', w.dir, '--json', '--', NODE, '-e', 'console.log(process.env.SEND_ONCE_KEY + "-noise")');
    assert.deepEqual(JSON.parse(end.out), { key: 'a', status: 'sent', how: 'now', exit: 0, text: 'a: sent.' });
    assert.equal(end.err.trim(), 'a-noise'); // Also proves: the key is in the environment, and there is no SQLite warning.
  });

  test('the ledger never holds the command; log shows the rows', async (t) => {
    const w = workspace(t);
    await cli('--key', 'a', '--dir', w.dir, '--', NODE, '-e', '0', 'secret-token');
    assert.equal(readFileSync(join(w.dir, 'ledger.sqlite')).includes('secret-token'), false);
    assert.match((await cli('log', '--dir', w.dir)).out, /trying .*\n.*sent /);
    const { rows } = JSON.parse((await cli('log', '--key', 'a', '--json', '--dir', w.dir)).out) as { rows: { state: string }[] };
    assert.deepEqual(rows.map((r) => r.state), ['trying', 'sent']);
  });

  test('wrong usage: exit 64 and nothing runs', async (t) => {
    const w = workspace(t);
    const wrong = [
      ['--dir', w.dir, '--', ...w.mail('ok')],
      ['--key', 'two words', '--dir', w.dir, '--', ...w.mail('ok')],
      ['--key', 'a', '--dir', w.dir],
      ['--key', 'a', '--dir', w.dir, '--timeout', '30d', '--', ...w.mail('ok')],
      ['--key', 'a', '--dir', w.dir, '--chek', 'x', '--', ...w.mail('ok')],
      ['--key', 'a', '--dir', w.dir, '--content', 'no-such-file', '--', ...w.mail('ok')],
      ['--key', 'a', '--dir', w.dir, '--check', 'node', 'x.js', '--', ...w.mail('ok')], // --check without quotes
      ['settle', 'a', 'maybe', '--dir', w.dir],
    ];
    for (const args of wrong) assert.equal((await cli(...args)).code, 64, args.join(' '));
    assert.equal(w.copies(), 0);
  });

  test('the check: only exit 0 with yes or no as the last line is an answer', async () => {
    const js = (code: string) => check(`"${NODE}" -e "${code}"`, 'k');
    assert.equal(await js("console.log('looking...'); console.log('YES'); console.log()"), 'yes');
    assert.equal(await js("console.log('No')"), 'no');
    assert.equal(await js("console.log('no'); process.exit(1)"), 'unknown');
    assert.equal(await js("console.log('no mail found')"), 'unknown');
    assert.equal(await js('0'), 'unknown');
    assert.equal(await check(`"${NODE}" -e "console.log('no'); setTimeout(() => {}, 15000)"`, 'k', 1_000), 'unknown');
  });

  test('a timeout stops the command and the processes it started', async (t) => {
    const w = workspace(t);
    const file = join(w.folder, 'alive.txt');
    const child = `setInterval(() => require('fs').writeFileSync(${JSON.stringify(file)}, String(Date.now())), 50); setTimeout(process.exit, 15000)`;
    const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' }); setTimeout(() => {}, 15000)`;
    assert.equal(await send([NODE, '-e', parent], 'k', TIMEOUT, 2), 'unknown');
    const last = readFileSync(file, 'utf8');
    await new Promise((done) => setTimeout(done, 700));
    assert.equal(readFileSync(file, 'utf8'), last); // It wrote every 50 ms. Now it is silent.
  });
});
