// Runs the send command and the check command, and turns what happened into one of three honest answers.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import type { Answer, Attempt } from './once.ts';

const WINDOWS = process.platform === 'win32';

type Ended = { started: boolean; code: number | null; output: string };

/** `out` is where the command's normal output goes: 1 = stdout, 2 = stderr. */
export async function send(argv: string[], key: string, timeoutMs: number, out: 1 | 2): Promise<Attempt> {
  const [program = '', ...args] = argv;
  // No input is passed on: a second try would find it empty and could send an empty message.
  const ended = await run(() => spawn(program, args, { ...options(key), stdio: ['ignore', out, 2] }), timeoutMs);
  if (!ended.started) return 'not-started';
  // Only 0 is clear. An error or a timeout can also come after the message was accepted.
  return ended.code === 0 ? 'sent' : 'unknown';
}

/**
 * The check must print yes or no as its last line. The exit code alone is not enough:
 * `mail-list | grep -q x` ends with 1 for "not there" and also for "the list failed".
 * Reading the second one as "no" is exactly how double messages happen.
 */
export async function check(command: string, key: string, timeoutMs = 30_000): Promise<Answer> {
  const ended = await run(
    () => spawn(command, { ...options(key), shell: true, stdio: ['ignore', 'pipe', 2] }),
    timeoutMs,
  );
  if (ended.code !== 0) return 'unknown';
  const last = ended.output.trim().split('\n').at(-1)?.trim().toLowerCase();
  return last === 'yes' || last === 'no' ? last : 'unknown';
}

function options(key: string) {
  return {
    // A service that knows idempotency keys can use this one.
    env: { ...process.env, SEND_ONCE_KEY: key },
    windowsHide: true,
    // Outside Windows this gives the command its own process group, so that we can stop all of it.
    detached: !WINDOWS,
  };
}

/** Waits for the end, or stops the command after the timeout. A stopped command has code null. */
async function run(start: () => ChildProcess, timeoutMs: number): Promise<Ended> {
  let child: ChildProcess;
  try {
    child = start();
  } catch {
    return { started: false, code: null, output: '' }; // Some start errors are thrown,
  }
  child.on('error', () => {}); // and some come as an event. In both cases there is no pid.
  const pid = child.pid;
  if (pid === undefined) return { started: false, code: null, output: '' };

  let output = '';
  child.stdout?.setEncoding('utf8').on('data', (text: string) => (output += text));
  return new Promise((resolve) => {
    const timer = setTimeout(async () => {
      await stopTree(pid);
      child.stdout?.destroy();
      child.unref(); // If it could not be stopped, do not wait for it forever.
      resolve({ started: true, code: null, output });
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ started: true, code, output });
    });
  });
}

/** Stops the command and the processes under it, so that an old try cannot send later.
 *  A program that cuts itself loose on purpose is not stopped. */
async function stopTree(pid: number): Promise<void> {
  if (WINDOWS) {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/T', '/F', '/PID', String(pid)], { timeout: 10_000, windowsHide: true }, () => resolve());
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL'); // Minus = the whole process group.
  } catch {
    // It ended by itself in the meantime.
  }
}
