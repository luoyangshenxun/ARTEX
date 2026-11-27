import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(root, '../../../..');
const ledgerPath = path.join(root, 'cli-gateway-200-plus-verification.json');
const contractPath = path.join(root, 'cli-continuation-stream.json');
const reportPath = path.join(root, 'cli-continuation-stream.md');
const pocDirectory = path.join(root, 'auth-transport-poc');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const ledgerBefore = fs.readFileSync(ledgerPath);
const ledger = JSON.parse(ledgerBefore);
const samplePath = path.resolve(workspace, 'site/antigravity/installer/Antigravity-CLI-1.5.18-windows-x64.exe');
const expectedSampleHash = 'a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d';
const sampleBytes = fs.readFileSync(samplePath);
assert.equal(hash(sampleBytes), expectedSampleHash);
const commands = [];
const checks = [];
const run = (program, args, {cwd = workspace, requireSuccess = true} = {}) => {
  const result = spawnSync(program, args, {cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true});
  const record = {
    command: [program, ...args], cwd, stdout: result.stdout ?? '', stderr: result.stderr ?? '',
    exit_status: result.status, error: result.error?.message ?? null,
  };
  commands.push(record);
  if (requireSuccess) assert.equal(result.status, 0, JSON.stringify(record));
  return record;
};
const artifact = file => {
  const bytes = fs.readFileSync(file);
  return {path: path.resolve(file), bytes: bytes.length, sha256: hash(bytes)};
};
const pass = (name, detail = {}) => checks.push({name, status: 'passed', ...detail});

const roles = {};
for (const [name, prior] of Object.entries(ledger.roles_reopened)) {
  roles[name] = artifact(prior.path);
  assert.equal(roles[name].sha256, prior.sha256, name);
}
pass('historical_four_roles_reopened_and_unchanged');
pass('bound_c3_sample_reopened', {sample_sha256: expectedSampleHash});

const allFunctions = JSON.parse(fs.readFileSync(path.join(root, 'C3-functions.json')));
const fnBySuffix = suffix => {
  const matches = allFunctions.filter(fn => fn.name.endsWith(suffix));
  assert.equal(matches.length, 1, suffix);
  return matches[0];
};
const directCall = (fromSuffix, offset, toSuffix) => {
  const from = fnBySuffix(fromSuffix);
  const to = fnBySuffix(toSuffix);
  assert(offset >= from.offset && offset < from.offset + from.size);
  assert.equal(sampleBytes[offset], 0xe8);
  const va = from.address + offset - from.offset;
  assert.equal(va + 5 + sampleBytes.readInt32LE(offset + 1), to.address, `${offset}`);
  return {from: from.name, instruction_offset: offset, target: to.name, target_offset: to.offset, opcode: 'E8'};
};
const calls = [
  directCall('codeassistclient.(*CodeAssistClient).openStreamGenerateContentWithOptions', 38879424, 'codeassistclient.(*CodeAssistClient).openCCPAContinuationStream'),
  directCall('codeassistclient.(*CodeAssistClient).openStreamGenerateContentWithOptions', 38879488, 'codeassistclient.(*CodeAssistClient).openCCPAContinuationStream'),
  directCall('codeassistclient.(*CodeAssistClient).openStreamGenerateContentWithOptions', 38879147, 'codeassistclient.(*CodeAssistClient).useAICodePredictionFlow'),
  directCall('ccpa.(*ccpaWireAdapter).processResponse', 30465184, 'continuation.(*Orchestrator).RecordCandidate'),
  directCall('ccpa.(*ccpaWireAdapter).processResponse', 30465317, 'ccpa.(*ccpaWireAdapter).applyUsageOutcome'),
  directCall('(*Orchestrator).evaluateDialError', 30380243, 'continuation.isContinuationBudgetExhaustedError'),
  directCall('(*Orchestrator).evaluateDialError', 30380359, 'continuation.(*Orchestrator).canResumeOnError'),
  directCall('(*Stream[go.shape.*uint8,go.shape.*uint8]).tryContinueStream', 30474755, 'continuation.(*Orchestrator).evaluateLegEnd'),
  directCall('(*Stream[go.shape.*uint8,go.shape.*uint8]).tryContinueStream', 30475374, 'continuation.sleepForMidStreamRetry'),
];
pass('direct_calls_decoded_from_raw_bytes', {count: calls.length});

const lines = new Map();
for (const file of ['C3-codec-continuation.disasm.txt', 'C3-retry-contract.disasm.txt']) {
  for (const line of fs.readFileSync(path.join(root, file), 'utf8').split('\n')) {
    const match = / file=(\d+) (.+)/.exec(line);
    if (match) lines.set(Number(match[1]), match[2].replace(/\s+(mem|target)=.*$/, '').trim());
  }
}
const instructions = [
  [30464913, /^mov esi, dword ptr \[rbx\+0x30\]$/, 'read Candidate.FinishReason'],
  [30464925, /^mov rdi, qword ptr \[rbx\+0x70\]$/, 'read Candidate.ContinuationToken data pointer'],
  [30464929, /^mov r8, qword ptr \[rbx\+0x78\]$/, 'read Candidate.ContinuationToken length'],
  [30465541, /^cmp dword ptr \[r15\+0x10\], 0x20d28dca$/, 'compare Part.Data type hash with Part_Text'],
  [30465600, /^cmp esi, 0x2$/, 'MAX_TOKENS maps to kind 2'],
  [30465613, /^cmp esi, 0x12$/, 'CONTINUATION maps to kind 1'],
  [30465730, /^mov edi, dword ptr \[rdx\+0x8\]$/, 'UsageMetadata.PromptTokenCount'],
  [30465740, /^mov edi, dword ptr \[rdx\+0x1c\]$/, 'UsageMetadata.CachedContentTokenCount'],
  [30465750, /^mov edi, dword ptr \[rdx\+0x18\]$/, 'UsageMetadata.ThoughtsTokenCount'],
  [30465760, /^mov edi, dword ptr \[rdx\+0xc\]$/, 'UsageMetadata.CandidatesTokenCount'],
  [30474927, /^test dl, dl$/, 'leg decision Continue gate'],
  [30474944, /^test r9b, r9b$/, 'mid-stream resume gate before log and sleep'],
  [30380374, /^inc qword ptr \[rdx\+0xb0\]$/, 'dial retry increments midStreamRetryCount only'],
].map(([offset, pattern, meaning]) => {
  const line = lines.get(offset);
  assert(line && pattern.test(line), `${offset}: ${line}`);
  return {offset, instruction: line, meaning};
});
pass('instruction_operands_rechecked', {count: instructions.length});

const enumValue = (offset, name, number) => {
  // EnumValueDescriptorProto entry: 0x12 len, 0x0a name_len name, 0x10 number.
  assert.equal(sampleBytes[offset], 0x12);
  assert.equal(sampleBytes[offset + 2], 0x0a);
  assert.equal(sampleBytes[offset + 3], name.length);
  assert.equal(sampleBytes.subarray(offset + 4, offset + 4 + name.length).toString('latin1'), name);
  assert.equal(sampleBytes[offset + 4 + name.length], 0x10);
  assert.equal(sampleBytes[offset + 5 + name.length], number);
  return {offset, name, number};
};
const descriptor = {
  continuation_token_field_name_offset: 82459350,
  values: [enumValue(82459464, 'MAX_TOKENS', 2), enumValue(82459765, 'CONTINUATION', 18), enumValue(82459454, 'STOP', 1)],
};
assert.equal(sampleBytes.subarray(82459350, 82459368).toString('latin1'), 'continuation_token');
assert.equal(sampleBytes.subarray(82459423 - 12, 82459423).includes(Buffer.from('FinishReason')), true);
pass('candidate_finish_reason_descriptor_decoded');
const message = 'Resuming stream generation from continuation checkpoint after mid-stream error (leg=%d, retry=%d/%d): %v';
assert.equal(sampleBytes.subarray(77380765, 77380765 + message.length).toString('utf8'), message);
assert.equal(sampleBytes.subarray(75368250, 75368267).toString('utf8'), 'personal_consumer');
pass('log_and_tier_literals_read');

const codecEvidence = JSON.parse(fs.readFileSync(path.join(root, 'cli-codec-continuation-evidence.json')));
const candidate = codecEvidence.types.find(type => type.name === '*content_go_proto.Candidate' && type.offset === 204169440);
const tokenField = candidate.fields.find(field => field.name === 'ContinuationToken');
assert.equal(tokenField.offset, 112);
assert.equal(tokenField.type.name, '*[]uint8');
assert.match(tokenField.tag, /bytes,15,opt,name=continuation_token,json=continuationToken/);
assert.equal(candidate.fields.find(field => field.name === 'FinishReason').offset, 48);
const usage = codecEvidence.types.find(type => type.name === '*prediction_service_go_proto.GenerateContentResponse_UsageMetadata');
assert.deepEqual(['PromptTokenCount', 'CandidatesTokenCount', 'ThoughtsTokenCount', 'CachedContentTokenCount'].map(n => usage.fields.find(f => f.name === n).offset), [8, 12, 24, 28]);
pass('runtime_type_fields_match_operands');

run('go', ['version'], {cwd: pocDirectory});
assert.equal(run('gofmt', ['-l', '.'], {cwd: pocDirectory}).stdout, '');
run('go', ['vet', './...'], {cwd: pocDirectory});
const tests = run('go', ['test', '-json', '-count=1', '-timeout=60s', './...'], {cwd: pocDirectory});
const events = tests.stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
assert.equal(events.filter(event => event.Action === 'fail').length, 0);
const passed = events.filter(event => event.Action === 'pass' && event.Test && !event.Test.includes('/')).map(event => event.Test);
const newTests = [
  'TestFinishReasonAndCandidateMapping', 'TestCloneRequestKeepsContextAndSetsToken',
  'TestServerContinuationSpansLegsWithCumulativeUsage', 'TestMidStreamCutResumesFromCheckpoint',
  'TestMidStreamCutAfterUncheckpointedOutputFails', 'TestContinuationLegDialRetryKeepsToken',
  'TestBudgetExhaustedOnContinuationLegEndsWithSyntheticMaxTokens', 'TestOutputBudgetLetsMaxTokensThrough',
];
for (const name of newTests) assert(passed.includes(name), name);
assert.equal(passed.length, 33);
pass('continuation_stream_fixture_tests', {passed: passed.length, new_tests: newTests.length});

const contract = {
  date: '2026-11-27',
  sample: {path: samplePath, sha256: expectedSampleHash},
  response_token: {
    message: 'content_go_proto.Candidate', field: 'ContinuationToken', proto_number: 15, json: 'continuationToken',
    go_type: '[]byte (protojson base64)', struct_offset: 112, read_from: 'Candidates[0] only',
  },
  finish_reason_kinds: {0: 'unset', 1: 'CONTINUATION (18)', 2: 'MAX_TOKENS (2)', 3: 'any other non-zero value'},
  has_content: 'any Part.Data member other than text, or non-empty text',
  usage_fields: {PromptTokens: 'promptTokenCount', CachedTokens: 'cachedContentTokenCount', ThoughtsTokens: 'thoughtsTokenCount', CandidatesTokens: 'candidatesTokenCount'},
  no_candidate_response: {blocked: 'HasContent with finish kind 3', usage_only: 'recorded only after a candidate in the same leg'},
  request_opt_in: 'none found; all non-AICode CCPA generation goes through openCCPAContinuationStream',
  leg_transition: {
    server_requested: 'no wait; clone request with token and a new requestId',
    mid_stream_resume: 'sleepForMidStreamRetry(midStreamRetryCount, midStreamRetryBaseBackoff, decision delay)',
    dial_error: 'budget exhausted -> synthetic MAX_TOKENS; resumable -> midStreamRetryCount++ and reopen with the same token',
  },
  descriptor, calls, instructions,
  fixture: [artifact(path.join(pocDirectory, 'continuation.go')), artifact(path.join(pocDirectory, 'continuation_test.go')), artifact(path.join(pocDirectory, 'retry.go'))],
  tests: newTests,
  assumptions: [
    'Mid-stream read failures map to an Unavailable mid-stream TransportError in the fixture.',
    'Continuation leg requestId format is not recovered; the fixture only requires a fresh ID per leg.',
    'replayUsageSnapshot for candidate-less responses is not implemented.',
  ],
};
fs.writeFileSync(contractPath, JSON.stringify(contract, null, 2) + '\n', 'utf8');
pass('machine_readable_contract_written');

const report = new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(reportPath));
assert(report.endsWith('\n'));
assert(!/[ \t]+$/m.test(report));
for (const offset of [30464925, 30465600, 30465613, 38879424, 38879488, 30474944, 30475374, 30380374, 82459350]) {
  assert(report.includes(String(offset)), `report cites ${offset}`);
}
for (const link of [...report.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(m => m[1])) {
  if (link !== 'cli-continuation-stream-results.json') assert(fs.existsSync(path.resolve(root, link)), link);
}
pass('report_utf8_links_and_offsets');

const baselinePath = path.resolve(root, '../macos/transaction/BASELINE_FILE.md');
const rollbackCopy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'artex-continuation-rollback-')), 'rollback-copy.md');
fs.copyFileSync(roles.MODIFIED_FILE.path, rollbackCopy);
run('C:/Program Files/Git/bin/bash.exe', [roles.ROLLBACK.path.replaceAll('\\', '/'), rollbackCopy.replaceAll('\\', '/')]);
assert.equal(artifact(rollbackCopy).sha256, artifact(baselinePath).sha256);
const probes = [];
for (const [label, file] of [['BASELINE', baselinePath], ['MODIFIED', roles.MODIFIED_FILE.path], ['ROLLBACK', rollbackCopy]]) {
  const probe = run(process.execPath, [path.join(root, 'probe-report.mjs'), file, '--mode', 'fingerprint']);
  assert.equal(probe.stdout, ledger.report_probes.find(item => item.label === label).stdout);
  probes.push({label, stdout: probe.stdout, stderr: probe.stderr, exit_status: probe.exit_status});
}
pass('historical_rollback_and_probes_repeated');
run('git', ['diff', '--check']);
for (const role of Object.values(roles)) assert.equal(artifact(role.path).sha256, role.sha256);
pass('git_diff_check_and_roles_unchanged');

const artifacts = [
  artifact(contractPath), artifact(reportPath), artifact(path.join(root, 'verify-cli-continuation-stream.mjs')),
  ...contract.fixture, artifact(path.join(pocDirectory, 'chain_test.go')),
];
const result = {
  date: '2026-11-27',
  task: 'Recover the C3 response continuation token field and exercise a multi-leg continuation stream in the local fixture',
  active_object: samplePath, sample_sha256: expectedSampleHash,
  previous_verification_sha256: hash(ledgerBefore),
  commands, checks, artifacts, probes, roles_reopened: roles,
  official_client_executed: false, authenticated_end_to_end_tested: false, local_fixture_end_to_end_tested: true,
  subway_source_refactored: false, git_commit_or_push_performed: false,
  result: `Response token bound to Candidate.ContinuationToken (field 15, +112); CONTINUATION=18 is finish kind 1; ${newTests.length} multi-leg fixture tests pass (${passed.length} total); no official runtime compatibility claim`,
  next_executable_action: 'Port the continuation stream into Subway as an opt-in path behind its existing usage snapshot, then validate server acceptance of continuationToken requests against a real upstream account',
};
const resultPath = path.join(root, 'cli-continuation-stream-results.json');
fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
ledger.supplements.push({
  date: result.date, task: result.task, active_object: samplePath, sample_sha256: expectedSampleHash,
  result: result.result, previous_verification_sha256: result.previous_verification_sha256,
  artifacts: [...artifacts, artifact(resultPath)], roles_reopened: roles, report_probes: probes,
  official_client_executed: false, authenticated_end_to_end_tested: false, local_fixture_end_to_end_tested: true,
  subway_source_refactored: false, git_commit_or_push_performed: false,
  continuation_checkpoint: {
    active_object: samplePath,
    last_confirmed_result: result.result,
    next_executable_action: result.next_executable_action,
    input_paths: [contractPath, resultPath],
    acceptance_event: 'Real upstream accepts a continuationToken leg, or the user decides to integrate without that validation',
  },
});
fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({result: result.result, checks: checks.length, calls: calls.length, instructions: instructions.length, tests: passed.length, ledger: artifact(ledgerPath)}, null, 2));
