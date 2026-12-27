// Takes the lock of one key and keeps it until somebody stops this process. Args: <ledger folder> <key>
import { openLedger } from '../../src/ledger.ts';

const [dir = '', key = ''] = process.argv.slice(2);
console.log(openLedger(dir).lock(key) ? 'locked' : 'busy');
setTimeout(() => {}, 15_000);
