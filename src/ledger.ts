// The ledger: what was tried, and what we know about it. Stored in SQLite, which is built into Node.

import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Ledger, Row, State } from './once.ts';

// Node prints "SQLite is an experimental feature" when this module loads. We hide that one line and nothing else.
const realWarning = process.emitWarning;
process.emitWarning = (warning: string | Error): void => {
  if (!String(warning).startsWith('SQLite is an experimental')) realWarning(warning);
};
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
process.emitWarning = realWarning;

const SQLITE_BUSY = 5;

// The triggers make the table append-only: SQLite itself refuses to change or delete a row.
const TABLE = `
  BEGIN IMMEDIATE;
  CREATE TABLE IF NOT EXISTS rows (
    id    INTEGER PRIMARY KEY,
    key   TEXT NOT NULL,
    hash  TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('trying', 'sent', 'not-sent', 'unknown')),
    at    INTEGER NOT NULL,
    by    TEXT NOT NULL CHECK (by IN ('tool', 'person'))
  );
  CREATE TRIGGER IF NOT EXISTS no_update BEFORE UPDATE ON rows BEGIN SELECT RAISE(ABORT, 'rows are never changed'); END;
  CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON rows BEGIN SELECT RAISE(ABORT, 'rows are never deleted'); END;
  COMMIT;`;

export type FileLedger = Ledger & {
  /** All rows of all keys, oldest first. */
  list(): Row[];
  /** A person says what happened, or corrects an earlier answer. "nothing-to-settle" = this would change nothing. */
  settle(key: string, state: 'sent' | 'not-sent', at: number): 'done' | 'busy' | 'nothing-to-settle';
  close(): void;
};

export function openLedger(dir: string): FileLedger {
  mkdirSync(join(dir, 'locks'), { recursive: true });
  // Two runs with different keys may write at the same moment. Then one waits, up to 5 seconds.
  const db = new DatabaseSync(join(dir, 'ledger.sqlite'), { timeout: 5_000 });
  // FULL can still lose the last row in a power cut. EXTRA is FULL plus one more disk sync that closes this gap.
  db.exec('PRAGMA synchronous = EXTRA');
  db.exec(TABLE);

  const ledger: FileLedger = {
    rows: (key) => db.prepare('SELECT * FROM rows WHERE key = ? ORDER BY id').all(key).map(toRow),
    list: () => db.prepare('SELECT * FROM rows ORDER BY id').all().map(toRow),
    add(row) {
      db.prepare('INSERT INTO rows (key, hash, state, at, by) VALUES (?, ?, ?, ?, ?)')
        .run(row.key, row.hash, row.state, row.at, row.by);
    },
    lock: (key) => lockFile(join(dir, 'locks', `${createHash('sha256').update(key).digest('hex')}.sqlite`)),
    settle(key, state, at) {
      const release = ledger.lock(key);
      if (!release) return 'busy';
      try {
        const last = ledger.rows(key).at(-1);
        // Saying "not-sent" after the tool said it does change something: it allows more tries after the limit.
        const same = last?.state === state && !(state === 'not-sent' && last.by === 'tool');
        if (!last || same) return 'nothing-to-settle';
        ledger.add({ key, hash: last.hash, state, at, by: 'person' });
        return 'done';
      } finally {
        release();
      }
    },
    close: () => db.close(),
  };
  return ledger;
}

/**
 * The lock is an open transaction on a small file of its own. If our process dies, the operating system frees it,
 * so there are no old locks to clean up. It is not in the ledger file, because an open transaction there
 * would keep "trying" from being saved before the send.
 */
function lockFile(path: string): (() => void) | null {
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return null;
    throw error;
  }
  // Closing ends the transaction. The file stays: deleting it could break the lock of a run that just started.
  return () => db.close();
}

/** The casts are safe because the table itself allows only these words. */
function toRow(r: Record<string, unknown>): Row {
  return { key: String(r.key), hash: String(r.hash), state: r.state as State, at: Number(r.at), by: r.by as Row['by'] };
}
