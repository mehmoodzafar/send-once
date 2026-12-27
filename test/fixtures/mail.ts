// A tiny fake mail program. The "mailbox" is a text file with one JSON line per delivered mail.
//   node mail.ts send <outbox> <subject> <mode,mode,...>   the 1st call uses the 1st mode, and so on; the last one repeats
//   node mail.ts has  <outbox> <subject>                   prints yes or no
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

export type Mail = { subject: string; visibleAt: number };

export function readMails(outbox: string): Mail[] {
  if (!existsSync(outbox)) return [];
  return readFileSync(outbox, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Mail);
}

function send(outbox: string, subject: string, modes: string[]): void {
  const calls = `${outbox}.calls`;
  appendFileSync(calls, 'x');
  const mode = modes[Math.min(readFileSync(calls).length, modes.length) - 1];
  const deliver = (delay: number): void =>
    appendFileSync(outbox, `${JSON.stringify({ subject, visibleAt: Date.now() + delay })}\n`);

  if (mode === 'ok') deliver(0);
  else if (mode === 'deliver-then-hang') { deliver(0); hang(); }
  else if (mode === 'deliver-then-fail') { deliver(0); process.exitCode = 1; }
  else if (mode === 'deliver-late') { deliver(1_000); process.exitCode = 1; } // Accepted, but you see it 1 s later.
  else if (mode === 'fail') process.exitCode = 1;
  else if (mode === 'hang') hang();
  else throw new Error(`unknown mode ${mode}`);
}

/** Not forever: if a test dies, this process still ends by itself. */
function hang(): void {
  setTimeout(() => {}, 15_000);
}

if (import.meta.main) {
  const [action, outbox = '', subject = '', modes = 'ok'] = process.argv.slice(2);
  if (action === 'send') send(outbox, subject, modes.split(','));
  else console.log(readMails(outbox).some((m) => m.subject === subject && m.visibleAt <= Date.now()) ? 'yes' : 'no');
}
