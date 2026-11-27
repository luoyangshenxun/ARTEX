import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

const root = path.resolve('site/antigravity/analysis/v3');
const ledgerPath = path.join(root, 'cli-gateway-200-plus-verification.json');
const previous = fs.readFileSync(ledgerPath);
const ledger = JSON.parse(previous);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const commands = [];
function run(program, args) {
  const result = spawnSync(program, args, {encoding: 'utf8', maxBuffer: 4 * 1024 * 1024});
  const record = {command: [program, ...args], stdout: result.stdout ?? '', stderr: result.stderr ?? '', exit_status: result.status, error: result.error?.message ?? null};
  commands.push(record);
  assert.equal(result.status, 0, JSON.stringify(record));
  return record;
}
const checks = [];
const pass = (name, detail) => checks.push({name, status: 'passed', ...detail});
const roles = {};
for (const [name, prior] of Object.entries(ledger.roles_reopened)) {
  const body = fs.readFileSync(prior.path);
  roles[name] = {path: path.resolve(prior.path), bytes: body.length, sha256: hash(body)};
  assert.equal(roles[name].sha256, prior.sha256, `Historical role changed: ${name}`);
}
pass('historical_four_roles_reopened_and_unchanged', {count: Object.keys(roles).length});
const preserved = [
  ['cli-auth-transport-slim.md', 'a83ca69faa8f583593688ee5f8e3cf58e04cc0e17162a860d9ea72d07fe260a1'],
  ['cli-gateway-200-plus.md', '6c6457c83c0a9d5c729e17ba1b2aed795b0df7da65f5640e9778c2bdd8517d86'],
  ['cli-gateway-200-plus.config.example.json', 'b0400cbb977d8f0d1fcba3dd51a6ef5d853bb5819aaca907723f044244949c1d'],
];
for (const [file, expected] of preserved) assert.equal(hash(fs.readFileSync(path.join(root, file))), expected, file);
pass('previous_designs_preserved', {count: preserved.length});

run(process.execPath, [path.join(root, 'verify-cli-auth-transport.mjs')]);
const graph = JSON.parse(fs.readFileSync(path.join(root, 'cli-auth-transport-chain.json')));
const evidence = JSON.parse(fs.readFileSync(path.join(root, 'cli-auth-transport-interface-evidence.json')));
assert.equal(evidence.verified_direct_call_instructions, graph.functions.reduce((n, f) => n + f.calls.length, 0));
assert.equal(evidence.verified_functions, graph.functions.length);
pass('raw_byte_static_verification', {functions: evidence.verified_functions, direct_calls: evidence.verified_direct_call_instructions, unresolved_indirect_sites: evidence.unresolved_indirect_call_sites});
assert.equal(graph.portable_executable.is_dll, false);
assert.equal(graph.portable_executable.exports.length, 20);
pass('exe_export_table_not_misreported', {exports: 20});
assert.equal(evidence.hub_token_rpc_concrete_type_gate.concrete, '*codeassistclient.AntigravityHubAuthProvider');
pass('cli_provider_and_hub_token_rpc_distinguished');

const sources = JSON.parse(fs.readFileSync(path.join(root, 'cli-auth-transport-sources.json')));
for (const result of sources.results) {
  assert.equal(result.status, 'fulfilled');
  assert.equal(result.value.status, 200);
}
for (const result of sources.sdk.sources) {
  assert.equal(result.status, 'fulfilled');
  const file = result.value;
  const content = fs.readFileSync(path.join(sources.sdk.external_source_directory, ...file.path.split('/')));
  assert.equal(hash(content), file.sha256);
}
for (const result of sources.corrected_old_identifiers) {
  assert.equal(result.status, 'fulfilled');
  assert.equal(result.value.status, 404);
}
const sdkBody = fs.readFileSync(path.join(sources.sdk.external_source_directory, 'google/antigravity/connections/local/local_connection.py'), 'utf8');
const sdkLines = sdkBody.split('\n');
assert(sdkLines[1656].includes('subprocess.Popen'));
assert(sdkLines[1618].includes('websockets.connect'));
pass('pinned_official_sdk_source_and_subprocess_websocket_path', {commit: sources.sdk.commit, files: sources.sdk.sources.length, old_identifier_404s: sources.corrected_old_identifiers.length});

const markdownPath = path.join(root, 'cli-auth-transport-chain.md');
const markdownBytes = fs.readFileSync(markdownPath);
const markdown = new TextDecoder('utf-8', {fatal: true}).decode(markdownBytes);
assert(markdown.endsWith('\n'));
assert(!/[ \t]+$/m.test(markdown));
assert.equal((markdown.match(/^```/gm) ?? []).length % 2, 0);
const links = [...markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(m => m[1]).filter(link => !/^[a-z]+:\/\//i.test(link));
for (const link of links) assert(fs.existsSync(path.resolve(root, link)), link);
for (const value of ['278', '3,447', '341', '59897709', 'localharness', 'E5']) assert(markdown.includes(value), value);
pass('utf8_newline_fences_links_and_report_claims', {local_links: links.length});

const freshDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-cli-chain-rollback-'));
const rollbackCopy = path.join(freshDirectory, 'rollback-copy.md');
fs.copyFileSync(roles.MODIFIED_FILE.path, rollbackCopy);
const preRollbackHash = hash(fs.readFileSync(rollbackCopy));
const bash = 'C:/Program Files/Git/bin/bash.exe';
run(bash, [roles.ROLLBACK.path.replaceAll('\\', '/'), rollbackCopy.replaceAll('\\', '/')]);
const baselinePath = path.resolve('site/antigravity/analysis/macos/transaction/BASELINE_FILE.md');
const baselineHash = hash(fs.readFileSync(baselinePath));
const restoredHash = hash(fs.readFileSync(rollbackCopy));
assert.equal(restoredHash, baselineHash);
assert.equal(preRollbackHash, roles.MODIFIED_FILE.sha256);
pass('existing_rollback_executed_on_separate_modified_copy', {copy: rollbackCopy, before_sha256: preRollbackHash, restored_sha256: restoredHash, baseline_sha256: baselineHash});
const probes = [];
for (const [label, file, expected] of [
  ['BASELINE', baselinePath, ledger.report_probes.find(p => p.label === 'BASELINE').stdout],
  ['MODIFIED', roles.MODIFIED_FILE.path, ledger.report_probes.find(p => p.label === 'MODIFIED').stdout],
  ['ROLLBACK', rollbackCopy, ledger.report_probes.find(p => p.label === 'ROLLBACK').stdout],
]) {
  const record = run(process.execPath, [path.join(root, 'probe-report.mjs'), file, '--mode', 'fingerprint']);
  assert.equal(record.stdout, expected, label);
  assert.equal(record.stderr, '');
  probes.push({label, ...record});
}
pass('historical_baseline_modified_rollback_report_outputs_match');
const diffCheck = run('git', ['diff', '--check']);
pass('git_diff_check');

const fileNames = [
  'cli-auth-transport-chain.md', 'cli-auth-transport-chain.json',
  'cli-auth-transport-interface-evidence.json', 'cli-auth-transport-sources.json',
  'trace-cli-auth-transport.mjs', 'verify-cli-auth-transport.mjs',
  'verify-cli-auth-transport-delivery.mjs',
];
const artifacts = fileNames.map(name => {
  const file = path.join(root, name);
  const bytes = fs.readFileSync(file);
  if (name.endsWith('.json')) JSON.parse(bytes.toString('utf8'));
  return {path: file, bytes: bytes.length, sha256: hash(bytes)};
});
for (const [name, role] of Object.entries(roles)) assert.equal(hash(fs.readFileSync(role.path)), role.sha256, name);
const correctedErrors = [
  {exit_status: 1, source: 'Exploratory rg used v3/native-index.mjs and v3/verify-native.mjs that do not exist', correction: 'Used existing v2/native-index.mjs and the current pe-disasm tool; subsequent reads and verification succeeded'},
  {exit_status: 1, source: 'Inline Node exploratory regular expression had unmatched parenthesis', correction: 'Separated filters into a regular-expression array; corrected command exited 0'},
  {exit_status: 0, source: '21 raw.githubusercontent.com fetch promises rejected; direct diagnostic reported fetch failed / read ECONNRESET', correction: 'Fetched seven pinned files with the GitHub contents API, all HTTP 200 and hashes verified'},
  {exit_status: 1, source: 'Exploratory rg used absent antigravity-v3-report.md and native-refactor.md', correction: 'Searched existing Markdown and used antigravity-2.35.2-changes.md / v2 report for evidence-level definitions; corrected search exited 0'},
];
const supplement = {
  date: '2026-11-27',
  task: 'Verify and explore CLI authentication and transport extraction through the full static chain',
  previous_verification_sha256: hash(previous),
  active_object: graph.file,
  sample_sha256: graph.sha256,
  result: 'Static chain and selected interface dispatch resolved through OAuth refresh HTTP, request encoding, actual HTTP send, SSE and response conversion; standalone official bridge unproven',
  artifacts,
  checks,
  commands,
  report_probes: probes,
  roles_reopened: roles,
  corrected_errors: correctedErrors,
  git_diff_check: diffCheck,
  official_client_executed: false,
  authenticated_end_to_end_tested: false,
  runtime_hook_or_bridge_invoked: false,
  subway_source_refactored: false,
  runtime_resource_benchmark_performed: false,
  git_commit_or_push_performed: false,
  scope: 'Binary static verification and pinned source inspection. Report rollback probes verify historical documents only, not OAuth or generation runtime behavior.',
};
ledger.supplements ??= [];
ledger.supplements.push(supplement);
fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
const reopened = fs.readFileSync(ledgerPath);
assert.equal(JSON.parse(reopened).supplements.at(-1).sample_sha256, graph.sha256);
console.log(JSON.stringify({
  ledger: {path: ledgerPath, bytes: reopened.length, sha256: hash(reopened)},
  checks: checks.length, artifacts, report_probes: probes.map(p => ({label: p.label, stdout: p.stdout, stderr: p.stderr, exit_status: p.exit_status})),
  roles_reopened: roles, official_client_executed: false, authenticated_end_to_end_tested: false,
}));
