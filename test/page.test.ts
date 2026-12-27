import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from '../docs/build.ts';
import { fileFor } from '../docs/serve.ts';
import { CASES, SendOnce, runRetryLoop } from '../docs/simulation.ts';

const EXPECTED: Record<string, { loop: number; once: number; asks: boolean; ledger: string[] }> = {
  'answer-lost': { loop: 5, once: 1, asks: false, ledger: ['trying', 'unknown', 'sent'] },
  late: { loop: 5, once: 1, asks: false, ledger: ['trying', 'unknown', 'sent'] },
  'never-arrives': { loop: 1, once: 1, asks: false, ledger: ['trying', 'unknown', 'not-sent', 'trying', 'sent'] },
  'silent-check': { loop: 5, once: 1, asks: true, ledger: ['trying', 'unknown'] },
  crash: { loop: 2, once: 1, asks: false, ledger: ['trying', 'sent'] },
};

test('every case on the page has an expected result', () => {
  assert.deepEqual(CASES.map((c) => c.id).sort(), Object.keys(EXPECTED).sort());
});

for (const scenario of CASES) {
  test(`page case: ${scenario.name}`, async () => {
    const expected = EXPECTED[scenario.id];
    assert.ok(expected);
    const loop = await runRetryLoop(scenario);
    const sendOnce = new SendOnce(scenario);
    const once = await sendOnce.run();

    assert.equal(loop.copies, expected.loop);
    assert.equal(once.copies, expected.once);
    assert.equal(once.needsPerson, expected.asks);
    assert.deepEqual(sendOnce.rows.map((row) => row.state), expected.ledger);
    for (const run of [loop, once]) {
      assert.equal(run.steps.filter((step) => step.kind === 'mail').length, run.copies);
      const times = run.steps.map((step) => step.at);
      assert.deepEqual(times, times.toSorted((a, b) => a - b));
    }
    assert.deepEqual(await runRetryLoop(scenario), loop, 'the same case gives the same steps');
  });
}

async function silent(): Promise<SendOnce> {
  const scenario = CASES.find((c) => c.id === 'silent-check');
  assert.ok(scenario);
  const sendOnce = new SendOnce(scenario);
  await sendOnce.run();
  return sendOnce;
}

test('a person says it arrived: no new send', async () => {
  const sendOnce = await silent();
  const run = await sendOnce.personSays(true);
  assert.equal(run.copies, 1);
  assert.equal(run.needsPerson, false);
  assert.deepEqual(sendOnce.rows.map((row) => row.by), ['tool', 'tool', 'person']);
});

test('a person says it did not arrive: one new send, then it asks again', async () => {
  const sendOnce = await silent();
  const run = await sendOnce.personSays(false);
  assert.equal(run.copies, 2);
  assert.equal(run.needsPerson, true);
  assert.deepEqual(sendOnce.rows.map((row) => row.state), ['trying', 'unknown', 'not-sent', 'trying', 'unknown']);
});

test('docs/js is a fresh build of the TypeScript files', () => {
  for (const [name, content] of build()) {
    const committed = readFileSync(new URL(`../docs/js/${name}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    assert.equal(committed, content, `docs/js/${name} is old. Run: npm run build:page`);
  }
});

test('the page server only gives files inside docs', () => {
  assert.ok(fileFor('/')?.endsWith('index.html'));
  assert.ok(fileFor('/js/once.js?x=1')?.endsWith('once.js'));
  for (const path of ['/../package.json', '/../docs-secret/a.js', '/%2e%2e/%2e%2e/a.js', '/..%5c..%5ca.js', '/%', '/build.ts']) {
    assert.equal(fileFor(path), null, path);
  }
});
