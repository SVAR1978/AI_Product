import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = data => createHash('sha256').update(data).digest('hex');
assert.equal(process.getuid(), 65534, 'The runner must use the configured unprivileged user');
assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal), 'External network interfaces are prohibited');
const sourceUrl = new URL('./aggregation.mjs', import.meta.url);
const declaration = /^export const collectionRule = \{"includePending":true,"identity":"row"\};$/m;
let bytes = '';
for await (const chunk of process.stdin) {
  bytes += chunk;
  if (bytes.length > 3072) throw new Error('Input exceeds the fixed runner limit');
}

const input = JSON.parse(bytes);
const { rule, date, sourceDigest, fixtureDigest } = input;
assert.deepEqual(Object.keys(input).sort(), ['date', 'fixtureDigest', 'rule', 'sourceDigest']);
assert.deepEqual(Object.keys(rule).sort(), ['identity', 'includePending']);
assert.equal(typeof rule.includePending, 'boolean');
assert.ok(['row', 'transfer', 'amount'].includes(rule.identity));
assert.match(date, /^\d{4}-\d{2}-\d{2}$/);

const source = await readFile(sourceUrl, 'utf8');
const fixtureBytes = await readFile(new URL('./fixtures.json', import.meta.url), 'utf8');
assert.equal(digest(source), sourceDigest);
assert.equal(digest(fixtureBytes), fixtureDigest);
assert.match(source, declaration);
const fixtures = JSON.parse(fixtureBytes);
const selected = fixtures.filter(row => row.date === date);
assert.ok(selected.length > 0, 'Reproduction requires a seeded date');
const expectedByDate = {
  '2026-03-31': { transactions: 2, paidMinor: 2200 },
  '2026-04-01': { transactions: 2, paidMinor: 4000 },
};
const suite = [
  { name: 'requested_reproduction', rows: selected, expected: expectedByDate[date] },
  ...Object.entries(expectedByDate).map(([day, expected]) => ({
    name: `daily_regression_${day}`, rows: fixtures.filter(row => row.date === day), expected,
  })),
  { name: 'empty_day', rows: [], expected: { transactions: 0, paidMinor: 0 } },
  { name: 'exclude_failed_and_pending', rows: fixtures.filter(row => row.status !== 'POSTED'), expected: { transactions: 0, paidMinor: 0 } },
];
function check(summarize) {
  return suite.map(({ name, rows, expected }) => {
    const actual = summarize(rows);
    try {
      assert.deepEqual(actual, expected, name);
      return { name, passed: true, expected, actual };
    } catch (error) {
      if (error.code !== 'ERR_ASSERTION') throw error;
      return { name, passed: false, expected, actual };
    }
  });
}

const workspace = await mkdtemp(join(tmpdir(), 'collection-candidate-'));
try {
  const before = source.match(declaration)[0];
  const after = `export const collectionRule = ${JSON.stringify({ includePending: rule.includePending, identity: rule.identity })};`;
  const candidate = source.replace(declaration, after);
  const file = join(workspace, 'aggregation.mjs');
  await writeFile(file, candidate, { flag: 'wx' });
  const baseline = check((await import(sourceUrl)).summarize);
  const tests = check((await import(pathToFileURL(file))).summarize);
  console.log(JSON.stringify({
    sourceDigest, fixtureDigest, candidateDigest: digest(candidate),
    diff: ['--- baseline/aggregation.mjs', '+++ candidate/aggregation.mjs', '@@ -2 +2 @@', `-${before}`, `+${after}`].join('\n'),
    baseline, tests, baselineAfterDigest: digest(await readFile(sourceUrl)),
  }));
  if (tests.some(test => !test.passed)) process.exitCode = 1;
} finally {
  await rm(workspace, { recursive: true, force: true });
}
