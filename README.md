# send-once

Stops an AI agent from sending the same email twice when the first try gave no clear answer.

## Why

On 25 December 2026, on slow internet after a power cut, a retry loop written by my AI agent put 41 extra copies of emails in my own inbox.
The mail command said "timeout", but Gmail had already accepted the mail.
The rule I learned: **no answer is not a no**.

The fix that day was a small Python script. This is a cleaner TypeScript version of the idea, for any command an agent runs.
It has not been used on real emails yet. All tests use a fake mail program.

## See it

You need Node 24 or newer.

```
npm install
npm run demo
```

The demo runs a normal retry loop and send-once against the same broken fake mail program.
The loop leaves 3 copies in the inbox. send-once leaves 1.
See it in the browser: https://mehmoodzafar.github.io/send-once/ (the files are in `docs/`).

## Use it

It is not on npm. Run `npm link` in this folder once, then:

```
send-once --key invoice-1042 --check "node is-it-sent.js" -- node send-mail.js invoice-1042
```

- `--key` is the name of this one message. Same message, same key, on every try.
- `--check` is your own command, in quotes, that looks in the real place, for example the Sent folder. Its last line must be `yes` or `no`. Anything else, an error, or no answer in 30 seconds counts as "I do not know". It is asked 3 times.
- After `--` comes the send command. Windows PowerShell removes the `--`; that is fine. The command gets no typed or piped input. Put the text in a file and add `--content <file>`, so that send-once sees when the text changed.
- Both commands get the key as `SEND_ONCE_KEY`.
- More options: `send-once --help`.

Example for the `CLAUDE.md` or `AGENTS.md` of an agent:

```
Send every email with: send-once --key <type>-<id> --check "node is-it-sent.js" -- node send-mail.js <id>
Never run send-mail.js without send-once. Never change the key to get past an error.
Exit code 3 or 4: stop and show me the text. Do not run "settle" yourself.
```

## How it works

Before each send, it writes "trying" in a small local file (the ledger). After an unclear send it asks the check first.
Only a clear "no" after the settle time allows another send.

| Last state | What the next run does |
|---|---|
| none | sends |
| `trying` (the run was killed in the middle) | asks the check first |
| `unknown` (timeout or error) | asks the check first |
| `not-sent` | sends, up to `--max-sends` |
| `sent` | sends nothing |

| Exit code | Meaning |
|---|---|
| 0 | sent: now, before, or found by the check |
| 1 | send-once itself failed. Run the same line again |
| 3 | a person must decide. The text shows what to run |
| 4 | same key, but different command or content. Nothing was sent now |
| 5 | another run is busy with this key |
| 64 | wrong usage |

The ledger keeps the key, a hash, the state and the time. It never keeps the command, because that can hold secrets.

## What it cannot do

- It is not "exactly once" by magic. If the check is wrong, or the mail shows up later than the settle time, a double is still possible.
- It cannot see a person or a program that sends without it.
- It cannot fix wrong keys. Two keys for one message are two messages.
- Two computers do not share a ledger. Two folders do not either: run it from the same folder, or set `--dir`.
- If send-once itself is killed, the command it started may go on. The next run waits for `--timeout` plus `--settle` before it believes a "no". So keep the same `--timeout`.
- It needs its ledger. If `.send-once` is deleted or emptied, it forgets everything and sends again.
- It believes the computer clock. If the clock jumps forward in the middle, it may believe a "no" too early.
- It believes exit code 0. If your command says 0 but did not send, send-once says "sent".
- On Windows it cannot start `.cmd` files like `npm` directly. Use `node <script>`, the `.exe`, or `cmd /c name.cmd` (no spaces in the path).

## Other tools

If your service has idempotency keys, like Stripe, use them. They are better, because the service itself stops the double.
There are also npm packages for this problem, such as `deduplex`.
send-once is for commands whose service has no idempotency key.

## Files

- `src/once.ts`: the rules. No files, no processes.
- `src/ledger.ts`: the ledger and the lock, on the SQLite that is built into Node.
- `src/command.ts`: runs the send and the check.
- `src/cli.ts`: options, texts and exit codes.

No runtime dependencies. `npm test` runs the tests, `npm run typecheck` checks the types.

Built with Claude Code. Self-made project. MIT license.
