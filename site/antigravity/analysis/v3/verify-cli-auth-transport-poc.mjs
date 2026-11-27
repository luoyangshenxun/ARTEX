import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(root, '../../../..');
const moduleDirectory = path.join(root, 'auth-transport-poc');
const ledgerPath = path.join(root, 'cli-gateway-200-plus-verification.json');
const resultPath = path.join(root, 'cli-auth-transport-poc-results.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const previousBytes = fs.readFileSync(ledgerPath);
const ledger = JSON.parse(previousBytes);
const samplePath = path.resolve(workspace, 'site/antigravity/installer/Antigravity-CLI-1.5.18-windows-x64.exe');
const expectedSampleHash = 'a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d';
const commands = [];
const checks = [];
const environment = {GO111MODULE: 'on', GOPROXY: 'off', GOSUMDB: 'off'};
const pass = (name, detail = {}) => checks.push({name, status: 'passed', ...detail});

function artifact(file) {
  const body = fs.readFileSync(file);
  return {path: path.resolve(file), bytes: body.length, sha256: hash(body)};
}

async function run(program, args, {cwd = moduleDirectory, requireSuccess = true} = {}) {
  const record = {command: [program, ...args], cwd, environment, stdout: '', stderr: '', exit_status: null, signal: null, error: null};
  commands.push(record);
  await new Promise(resolve => {
    const child = spawn(program, args, {cwd, env: {...process.env, ...environment}, windowsHide: true});
    child.stdout?.on('data', bytes => { record.stdout += bytes.toString('utf8'); });
    child.stderr?.on('data', bytes => { record.stderr += bytes.toString('utf8'); });
    child.on('error', error => { record.error = error.message; });
    child.on('close', (code, signal) => {
      record.exit_status = code;
      record.signal = signal;
      resolve();
    });
  });
  if (requireSuccess) assert.equal(record.exit_status, 0, JSON.stringify(record));
  return record;
}

const preserved = [
  ['cli-auth-transport-chain.md', '38b32fa692b23db5277ad5b9e0b66d987c618c029d5d825564718f27fb691a47'],
  ['cli-auth-transport-chain.json', '9cf4e2f66352f1385f15ba38820648aeaa44f825e4411832b0646efc9dd47ab3'],
  ['cli-auth-transport-interface-evidence.json', '9812948c1e3cabda2bf01e398f1a2059d642b862a78651bd471a76f909626fc7'],
  ['cli-auth-transport-sources.json', 'b81128da1b20620d37c5d6e2c695828f82686bcda8ccc785802e47a4a0f2b23c'],
  ['cli-auth-transport-slim.md', 'a83ca69faa8f583593688ee5f8e3cf58e04cc0e17162a860d9ea72d07fe260a1'],
  ['cli-gateway-200-plus.md', '6c6457c83c0a9d5c729e17ba1b2aed795b0df7da65f5640e9778c2bdd8517d86'],
  ['cli-gateway-200-plus.config.example.json', 'b0400cbb977d8f0d1fcba3dd51a6ef5d853bb5819aaca907723f044244949c1d'],
];
const reportProbes = [];
const roles = {};
let evidence = {
  date: '2026-11-27',
  task: 'Continue the bound C3 extraction investigation with an isolated local auth and transport architecture experiment',
  active_object: samplePath,
  expected_sample_sha256: expectedSampleHash,
  previous_verification_sha256: hash(previousBytes),
  environment,
  commands,
  checks,
  report_probes: reportProbes,
  roles_reopened: roles,
  official_client_executed: false,
  authenticated_official_end_to_end_tested: false,
  official_code_linked_or_hooked: false,
  real_credentials_used: false,
  subway_source_refactored: false,
  runtime_resource_benchmark_performed: false,
  distributed_refresh_tested: false,
  durable_credential_storage_tested: false,
  git_commit_or_push_performed: false,
};

try {
  assert.equal(artifact(samplePath).sha256, expectedSampleHash);
  for (const [file, expected] of preserved) assert.equal(artifact(path.join(root, file)).sha256, expected, file);
  pass('bound_sample_and_previous_designs_unchanged', {preserved_reports: preserved.length});
  for (const [name, prior] of Object.entries(ledger.roles_reopened)) {
    roles[name] = artifact(prior.path);
    assert.equal(roles[name].sha256, prior.sha256, name);
  }
  assert.equal(Object.keys(roles).length, 4);
  pass('historical_four_roles_reopened_and_unchanged');

  const setupChecks = await Promise.allSettled([
    run('go', ['version']),
    run('go', ['env', 'CGO_ENABLED', 'GO111MODULE', 'GOPROXY', 'GOSUMDB']),
    run('gofmt', ['-l', 'auth.go', 'transport.go', 'chain_test.go']),
  ]);
  for (const result of setupChecks) if (result.status === 'rejected') throw result.reason;
  assert.equal(setupChecks[2].value.stdout, '');
  pass('go_files_formatted_and_module_mode_explicit');

  const tests = await run('go', ['test', '-json', '-count=1', '-timeout=45s', './...']);
  const events = tests.stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  assert(!events.some(event => event.Action === 'fail'));
  const passed = events.filter(event => event.Action === 'pass' && event.Test).map(event => event.Test);
  const topLevel = passed.filter(test => !test.includes('/'));
  const subtests = passed.filter(test => test.includes('/'));
  assert.equal(topLevel.length, 13);
  assert.equal(subtests.length, 7);
  const observations = events.filter(event => event.Action === 'output' && event.Output?.includes('OBSERVED '));
  assert.equal(observations.length, 17);
  assert(observations.some(event => event.Output.includes('local_concurrency=32 generated=32 refresh_A=1 refresh_B=1')));
  assert(observations.some(event => event.Output.includes('canceled_refresh_persisted=false next_refresh_completed=true')));
  pass('loopback_auth_refresh_route_generation_sse_and_failure_tests', {top_level_tests: topLevel.length, subtests: subtests.length});
  evidence.test_results = {top_level_tests: topLevel, subtests, observations, scope: 'Synthetic literal-loopback HTTP endpoints, two account fixtures, in-memory CAS store; no official client, upstream or credential'};

  await run('go', ['vet', './...']);
  pass('go_vet');
  const race = await run('go', ['test', '-race', '-count=1', '-timeout=45s', './...'], {requireSuccess: false});
  if (race.exit_status === 0) {
    evidence.race_detector = {status: 'passed'};
    pass('go_race_detector');
  } else {
    assert(/-race requires cgo|requires cgo|C compiler|gcc/i.test(race.stderr + race.stdout), 'Unexpected race-test failure must be investigated');
    evidence.race_detector = {status: 'unavailable', reason: (race.stderr + race.stdout).trim(), exit_status: race.exit_status};
    checks.push({name: 'go_race_detector', status: 'not_run_to_completion', reason: evidence.race_detector.reason});
  }

  const markdownPath = path.join(root, 'cli-auth-transport-poc.md');
  const markdown = new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(markdownPath));
  assert(markdown.endsWith('\n'));
  assert(!/[ \t]+$/m.test(markdown));
  assert.equal((markdown.match(/^```/gm) ?? []).length % 2, 0);
  const links = [...markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(match => match[1]).filter(link => !/^[a-z]+:\/\//i.test(link));
  // The results file is created at the end of this run.
  for (const link of links) if (link !== path.basename(resultPath)) assert(fs.existsSync(path.resolve(root, link)), link);
  pass('report_utf8_newline_fences_and_local_links', {local_links: links.length});

  const freshDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-cli-auth-poc-rollback-'));
  const rollbackCopy = path.join(freshDirectory, 'rollback-copy.md');
  fs.copyFileSync(roles.MODIFIED_FILE.path, rollbackCopy);
  const beforeRollback = artifact(rollbackCopy);
  const baselinePath = path.resolve(root, '../macos/transaction/BASELINE_FILE.md');
  await run('C:/Program Files/Git/bin/bash.exe', [roles.ROLLBACK.path.replaceAll('\\', '/'), rollbackCopy.replaceAll('\\', '/')], {cwd: workspace});
  assert.equal(artifact(rollbackCopy).sha256, artifact(baselinePath).sha256);
  assert.equal(beforeRollback.sha256, roles.MODIFIED_FILE.sha256);
  pass('historical_rollback_executed_on_separate_copy', {copy: rollbackCopy, before_sha256: beforeRollback.sha256, restored_sha256: artifact(rollbackCopy).sha256});
  for (const [label, file] of [['BASELINE', baselinePath], ['MODIFIED', roles.MODIFIED_FILE.path], ['ROLLBACK', rollbackCopy]]) {
    const record = await run(process.execPath, [path.join(root, 'probe-report.mjs'), file, '--mode', 'fingerprint'], {cwd: workspace});
    assert.equal(record.stdout, ledger.report_probes.find(probe => probe.label === label).stdout, label);
    assert.equal(record.stderr, '');
    reportProbes.push({label, ...record});
  }
  pass('historical_report_baseline_modified_rollback_outputs_match');

  await run('git', ['diff', '--check'], {cwd: workspace});
  pass('git_diff_check');
  const fileNames = [
    'auth-transport-poc/go.mod', 'auth-transport-poc/auth.go',
    'auth-transport-poc/transport.go', 'auth-transport-poc/chain_test.go',
    'cli-auth-transport-poc.md', 'verify-cli-auth-transport-poc.mjs',
  ];
  evidence.artifacts = fileNames.map(name => artifact(path.join(root, name)));
  evidence.sample_reopened = artifact(samplePath);
  assert.equal(evidence.sample_reopened.sha256, expectedSampleHash);
  for (const [name, role] of Object.entries(roles)) assert.equal(artifact(role.path).sha256, role.sha256, name);
  for (const [file, expected] of preserved) assert.equal(artifact(path.join(root, file)).sha256, expected, file);
  pass('bound_sample_four_roles_and_new_artifacts_reopened_at_end');
  evidence.result = 'Local-only own-Go auth and transport boundary exercised end to end against synthetic HTTP fixtures; official protocol compatibility, durable storage and capacity remain unverified';
  evidence.status = 'local_tests_passed_with_race_detector_unavailable';
  if (evidence.race_detector.status === 'passed') evidence.status = 'local_tests_passed';
  evidence.scope = 'Supplemental local architecture behavior. Historical report probes do not test OAuth or generation. A 32-caller correctness fixture is not a capacity benchmark.';
  evidence.corrected_errors = [
    {exit_status: 1, source: 'where.exe gcc could not find a compiler in PATH', correction: 'Recorded actual go test -race result; no compiler installed or environment-wide settings changed'},
    {exit_status: 1, source: 'Exploratory node -e command lost string quotes through Windows PowerShell native argument parsing', correction: 'Read the ledger through this checked-in JavaScript file; no shell-built JavaScript is used by the verifier'},
  ];
  evidence.continuation_checkpoint = {
    active_object: samplePath,
    last_confirmed_result: evidence.result,
    next_executable_action: 'Inspect the bound C3 request builder, codec and response converter for continuation, thought-signature and usage boundaries; extend static evidence before any official compatibility claim',
    input_paths: [
      path.join(root, 'cli-auth-transport-chain.json'),
      path.join(root, 'cli-auth-transport-interface-evidence.json'),
      path.join(root, 'cli-auth-transport-poc-results.json'),
    ],
    acceptance_event: 'A new source-offset-backed codec/continuation contract, with independently checked direct call bytes and fixture coverage of any newly implemented transform',
  };
  fs.writeFileSync(resultPath, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  const resultArtifact = artifact(resultPath);
  assert.equal(JSON.parse(fs.readFileSync(resultPath, 'utf8')).status, evidence.status);
  ledger.supplements ??= [];
  ledger.supplements.push({
    date: evidence.date, task: evidence.task, active_object: samplePath,
    sample_sha256: expectedSampleHash, result: evidence.result,
    previous_verification_sha256: evidence.previous_verification_sha256,
    artifacts: [...evidence.artifacts, resultArtifact],
    roles_reopened: roles, report_probes: reportProbes,
    verification_record: resultArtifact,
    official_client_executed: false, authenticated_end_to_end_tested: false,
    local_fixture_end_to_end_tested: true,
    subway_source_refactored: false, runtime_resource_benchmark_performed: false,
    git_commit_or_push_performed: false,
    continuation_checkpoint: evidence.continuation_checkpoint,
  });
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
  assert.equal(JSON.parse(fs.readFileSync(ledgerPath, 'utf8')).supplements.at(-1).verification_record.sha256, resultArtifact.sha256);
  console.log(JSON.stringify({
    status: evidence.status,
    test_counts: {top_level: topLevel.length, subtests: subtests.length},
    observations: observations.map(event => event.Output.trim()),
    race_detector: evidence.race_detector,
    artifacts: evidence.artifacts, result: resultArtifact, ledger: artifact(ledgerPath),
    report_probes: reportProbes.map(({label, stdout, stderr, exit_status}) => ({label, stdout, stderr, exit_status})),
    roles_reopened: roles,
  }, null, 2));
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error.stack;
  fs.writeFileSync(resultPath, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  console.error(error.stack);
  process.exitCode = 1;
}
