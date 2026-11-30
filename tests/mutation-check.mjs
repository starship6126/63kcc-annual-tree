// A focused regression-sensitivity audit. This is not the pinned hard-qa engine.
// Only run inside a disposable linked worktree without production credentials.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const root = resolve(process.argv[2] || '');
const gitDir = execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, encoding: 'utf8' }).trim();
if (!gitDir.includes('/worktrees/')) throw new Error('A disposable linked worktree is required');
const output = join(root, '.local', 'mutation-evidence');
mkdirSync(output, { recursive: true });
const reportFile = join(root, '.vitest', 'json', 'output.json');
const command = ['vitest', 'run', '--reporter=json'];
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(BLOB_|SESSION_SECRET$|ADMIN_KEY$|CRON_SECRET$|VERCEL_)/.test(key)));

function run(label) {
  rmSync(reportFile, { force: true });
  const result = spawnSync('npx', command, { cwd: root, env: cleanEnv, encoding: 'utf8', timeout: 30000 });
  writeFileSync(join(output, `${label}.log`), `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  const failedAssertions = report.testResults.flatMap(file => file.assertionResults || []).filter(test => test.status === 'failed');
  return { exitCode: result.status, tests: report.numTotalTests, failures: report.numFailedTests,
    assertionFailures: failedAssertions.length, sample: failedAssertions[0]?.fullName || null };
}

const mutations = [
  ['open-boundary', 'lib/domain.ts', "now >= Date.parse(OPENS_AT)", "now > Date.parse(OPENS_AT)"],
  ['close-boundary', 'lib/domain.ts', "now >= Date.parse(CLOSES_AT)", "now > Date.parse(CLOSES_AT)"],
  ['retention-boundary', 'lib/domain.ts', "now >= expires", "now > expires"],
  ['private-recipient-guard', 'lib/domain.ts', "letter.recipientId !== memberId", "letter.recipientId === memberId"],
  ['hidden-letter-read', 'lib/domain.ts', "if (!letter || letter.hidden)", "if (!letter)"],
  ['edit-ownership', 'lib/domain.ts', "l.id === id && l.authorId === memberId", "l.id === id"],
  ['eligible-writer-required', 'lib/domain.ts', "state.participants.filter(p => firstLetter.has(p.id))", "state.participants"],
  ['hidden-draw-exclusion', 'lib/domain.ts', "if (!l.hidden && !firstLetter.has(l.authorId))", "if (!firstLetter.has(l.authorId))"],
  ['three-winners', 'lib/domain.ts', "winners: shuffled.slice(0, 3)", "winners: shuffled.slice(0, 4)"],
  ['draw-idempotency', 'lib/domain.ts', "if (state.draw) return state.draw;", "if (false && state.draw) return state.draw;"],
  ['ornament-body-leak', 'lib/domain.ts', "ornaments: letters.map(l => ({ id: l.id, ornament: l.ornament }))", "ornaments: letters.map(l => ({ id: l.id, ornament: l.ornament, body: l.body }))"],
  ['session-role', 'lib/security.ts', "data.role === role &&", "true &&"],
  ['session-expiry-boundary', 'lib/security.ts', "data.exp > now", "data.exp >= now"],
  ['session-signature', 'lib/security.ts', "!equal(signature, digest(payload))", "false"],
  ['blob-etag-write', 'lib/store.ts', "ifMatch: etag", "ifMatch: 'wrong-etag'"],
  ['cas-retry', 'lib/store.ts', "if (!conflict(error) || attempt === 7) throw error;", "if (true) throw error;"],
  ['transaction-purge', 'lib/store.ts', "purgeExpired(state, now);", "void state;"],
];
const baseline = run('baseline');
if (baseline.exitCode !== 0 || baseline.tests === 0 || baseline.failures !== 0) throw new Error(`Baseline failed: ${JSON.stringify(baseline)}`);
const results = [];
for (const [name, relative, before, after] of mutations) {
  const file = join(root, relative);
  const original = readFileSync(file, 'utf8');
  if (!original.includes(before)) throw new Error(`Mutation target missing: ${name}`);
  try {
    writeFileSync(file, original.replace(before, after));
    const evidence = run(name);
    const killed = evidence.exitCode !== 0 && evidence.assertionFailures > 0;
    results.push({ name, file: relative, killed, ...evidence });
    process.stdout.write(`${name}: ${killed ? 'KILLED' : 'SURVIVED/INFRA'} (${evidence.failures} failing tests)\n`);
  } finally { writeFileSync(file, original); }
}
const summary = { command: 'npx vitest run --reporter=json', baseline, executed: results.length,
  killed: results.filter(r => r.killed).length, survivorsOrInfrastructure: results.filter(r => !r.killed).length, results };
writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify({ baseline, executed: summary.executed, killed: summary.killed, survivorsOrInfrastructure: summary.survivorsOrInfrastructure }) + '\n');
process.exitCode = summary.survivorsOrInfrastructure ? 1 : 0;
