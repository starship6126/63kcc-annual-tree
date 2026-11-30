// Focused admission-policy mutations; never use the active implementation tree.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const root = resolve(process.argv[2] || '');
const gitDir = execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, encoding: 'utf8' }).trim();
if (!gitDir.includes('/worktrees/')) throw new Error('A disposable linked worktree is required');
const file = join(root, 'lib/admission.ts');
const original = readFileSync(file, 'utf8');
const output = join(root, '.local/admission-mutation');
mkdirSync(output, { recursive: true });
const json = join(root, '.vitest/json/output.json');
const command = ['vitest', 'run', 'tests/admission.test.ts', 'tests/api.test.ts', '--reporter=json'];
// Start from a minimal environment; tests provide their own disposable secrets.
const env = { PATH: process.env.PATH || '', CI: 'true', NO_COLOR: '1' };

function run(name) {
  rmSync(json, { force: true });
  const result = spawnSync('npx', command, { cwd: root, env, encoding: 'utf8', timeout: 30000 });
  writeFileSync(join(output, `${name}.log`), `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(readFileSync(json, 'utf8'));
  const failed = report.testResults.flatMap(suite => suite.assertionResults || []).filter(test => test.status === 'failed');
  return { exitCode: result.status, tests: report.numTotalTests, failed: report.numFailedTests,
    assertionFailures: failed.length, example: failed[0]?.fullName || null };
}

const baseline = run('baseline');
if (baseline.exitCode !== 0 || baseline.tests === 0 || baseline.failed !== 0) throw new Error(`Baseline failed: ${JSON.stringify(baseline)}`);
const guard = 'if (codeHash && state.codes.some(code => code.hash === codeHash))';
const mutations = [
  ['valid-code-denied', guard, 'if (false)'],
  ['invalid-throttle-bypass', 'throttle(state, failureKey, now)', 'true'],
  ['success-resets-shared-failures', "return { kind: 'admitted', member:", "state.attempts = []; return { kind: 'admitted', member:"],
  ['expiry-guard-removed', 'assertAlive(state, now);', 'void now;'],
  ['unknown-formatted-code-bypasses-failures', guard, 'if (codeHash)'],
];
const results = [];
for (const [name, before, after] of mutations) {
  if (!original.includes(before)) throw new Error(`Missing mutation target: ${name}`);
  try {
    writeFileSync(file, original.replace(before, after));
    const evidence = run(name);
    const killed = evidence.exitCode !== 0 && evidence.assertionFailures > 0;
    results.push({ name, killed, ...evidence });
    process.stdout.write(`${name}: ${killed ? 'ASSERTION_KILLED' : 'SURVIVED/INFRA'} (${evidence.failed} tests)\n`);
  } finally { writeFileSync(file, original); }
}
const summary = { command: `npx ${command.join(' ')}`, baseline, executed: results.length,
  killed: results.filter(result => result.killed).length, survivorsOrInfrastructure: results.filter(result => !result.killed).length, results };
writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(JSON.stringify(summary) + '\n');
process.exitCode = summary.survivorsOrInfrastructure ? 1 : 0;
