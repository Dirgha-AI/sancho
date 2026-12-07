#!/usr/bin/env node
/**
 * Finale readiness gate - Scaler x Wispr Flow, 13 December 2026, Bengaluru.
 *
 * Runs every check the finale demo depends on and prints one PASS/FAIL line
 * each. Exit 0 only when all pass. It does not need the network: the demo
 * path is offline by design, and the WisprFlow adapter is tested against a
 * stub fetch.
 *
 *   node scripts/finale-check.mjs
 *
 * What it does NOT cover, stated plainly: a live microphone, the venue
 * network, the WisprFlow production key, the Android device matrix, or the
 * backup video. Those are in docs/finale-runbook.md.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const label = ok ? 'PASS' : 'FAIL';
  console.log(`[${label}] ${name}${detail ? ` - ${detail}` : ''}`);
}

function run(name, command, args, cwd = ROOT) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32', timeout: 15 * 60 * 1000 });
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-3).join(' | ');
  record(name, r.status === 0, r.status === 0 ? tail.slice(0, 160) : `exit ${r.status}: ${tail.slice(0, 300)}`);
  return r.status === 0;
}

function check(name, ok, detail) {
  record(name, Boolean(ok), detail);
}

// 1. The judge-facing proof: offline demo, zero network, receipt verifies.
run('offline demo (0 network, receipt verifies)', 'node', ['scripts/demo-offline.mjs']);

// 2. The voice provider port used in the finale.
run('WisprFlow + config tests', 'npx', ['vitest', 'run', 'test/wisprflow.test.ts', 'test/config.test.ts'], join(ROOT, 'apps', 'api'));

// 3. The web app builds.
run('web build', 'npm', ['run', 'build', '--workspace', 'apps/web']);

// 4. The two notices the finale must show.
const webSources = [
  join(ROOT, 'apps', 'web', 'src', 'intake', 'pathways.ts'),
];
check(
  'non-diagnostic notice present',
  webSources.every((p) => existsSync(p) && /not a diagnosis or prescription/i.test(readFileSync(p, 'utf8'))),
  'intake pathways carry "not a diagnosis or prescription"',
);
check(
  'synthetic data labelled',
  existsSync(join(ROOT, 'apps', 'web', 'src', 'intake', 'pathways.ts')) &&
    /Synthetic Demo/i.test(readFileSync(join(ROOT, 'apps', 'web', 'src', 'intake', 'pathways.ts'), 'utf8')),
  'demo subject is marked synthetic',
);

// 5. Backup assets that must exist on the demo machine.
for (const asset of [
  join(ROOT, 'docs', 'finale-runbook.md'),
  join(ROOT, 'scripts', 'demo-offline.mjs'),
]) {
  check(`asset present: ${asset.replace(ROOT, '.')}`, existsSync(asset));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) {
  console.log('Finale gate: NOT READY');
  process.exit(1);
}
console.log('Finale gate: READY (human items remain - see docs/finale-runbook.md)');
