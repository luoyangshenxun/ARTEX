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
const evidencePath = path.join(root, 'cli-retry-contract-evidence.json');
const contractPath = path.join(root, 'cli-retry-contract.json');
const reportPath = path.join(root, 'cli-retry-contract.md');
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
const run = (program, args, {cwd = workspace, maxBuffer = 64 * 1024 * 1024, requireSuccess = true} = {}) => {
  const result = spawnSync(program, args, {cwd, encoding: 'utf8', maxBuffer, windowsHide: true});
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

run(process.execPath, [path.join(root, 'trace-cli-retry-contract.mjs')], {maxBuffer: 4 * 1024 * 1024});
const evidence = JSON.parse(fs.readFileSync(evidencePath));
assert.equal(evidence.sha256, expectedSampleHash);
assert.equal(evidence.official_client_executed, false);
assert.equal(evidence.functions.length, 74);
assert.equal(evidence.verified_direct_calls, 555);
for (const fn of evidence.functions) assert.equal(hash(sampleBytes.subarray(fn.offset, fn.offset + fn.size)), fn.sha256, fn.name);
pass('retry_trace_rebuilt_from_raw_bytes', {
  functions: evidence.functions.length, verified_direct_calls: evidence.verified_direct_calls, indirect_sites: evidence.indirect_sites,
});

const functionBySuffix = suffix => {
  const matches = evidence.functions.filter(fn => fn.name.endsWith(suffix));
  assert.equal(matches.length, 1, suffix);
  return matches[0];
};
const edge = (fnSuffix, instructionOffset, targetSuffix, targetOffset) => {
  const fn = functionBySuffix(fnSuffix);
  const call = fn.calls.find(item => item.instruction_offset === instructionOffset);
  assert(call, `${fn.name} @ ${instructionOffset}`);
  assert(call.target.endsWith(targetSuffix), `${call.target} does not end with ${targetSuffix}`);
  assert.equal(call.target_offset, targetOffset);
  assert.equal(sampleBytes[instructionOffset], 0xe8);
  const instructionVA = fn.address + instructionOffset - fn.offset;
  assert.equal(instructionVA + 5 + sampleBytes.readInt32LE(instructionOffset + 1), call.target_address);
  return {from: fn.name, instruction_offset: instructionOffset, target: call.target, target_offset: targetOffset, opcode: 'E8'};
};
const stream = '(*Stream[go.shape.*uint8,go.shape.*uint8])';
const anchors = [
  edge(`${stream}.tryContinueStream`, 30474755, '(*Orchestrator).evaluateLegEnd', 30378912),
  edge(`${stream}.tryContinueStream`, 30475374, 'continuation.sleepForMidStreamRetry', 30380736),
  edge(`${stream}.openNextContinuationLeg`, 30473754, '(*Orchestrator).evaluateDialError', 30380160),
  edge(`${stream}.openNextContinuationLeg`, 30474257, 'continuation.sleepForMidStreamRetry', 30380736),
  edge('(*Orchestrator).evaluateLegEnd', 30379620, 'continuation.isContinuationBudgetExhaustedError', 30381376),
  edge('(*Orchestrator).evaluateLegEnd', 30379766, '(*Orchestrator).canResumeOnError', 30378464),
  edge('(*Orchestrator).canResumeOnError', 30378729, 'transports.IsResourceExhaustedError', 22165984),
  edge(`${stream}.tryContinueStream.func1`, 30470028, `${stream}.classifyTransportRetryError`, 30472448),
  edge(`${stream}.openNextContinuationLeg.func1`, 30469932, `${stream}.classifyTransportRetryError`, 30472448),
  edge(`${stream}.classifyTransportRetryError`, 30472521, 'transports.IsResourceExhaustedError', 22165984),
  edge(`${stream}.classifyTransportRetryError`, 30472619, 'transports.ExtractRetryDelay', 22166400),
  edge('codeassistclient.(*ccpaHTTPTransport).ClassifyTransportError', 38876585, 'transports.WithCapacityRetryAllowed', 22165728),
  edge('codeassistclient.(*ccpaHTTPTransport).ClassifyTransportError', 38876608, 'ccpahttp.(*Transport).ClassifyTransportError', 30500512),
  edge('ccpahttp.(*Transport).ClassifyTransportError', 30500622, 'utils.ClassifyAPIErrorStrictMidStream', 25556800),
  edge('utils.ClassifyAPIErrorStrictMidStream', 25556866, 'utils.isRetryableAPIError', 25557888),
  edge('utils.isRetryableAPIError', 25566136, 'utils.isMidStreamError', 25549120),
  edge('utils.isRetryableAPIError', 25566176, 'transports.ClassifyTransportStatus', 22166976),
  edge('transports.ClassifyTransportStatus', 22167042, 'transports.classifyTransportStatus', 22167776),
  edge('transports.ClassifyTransportStatus', 22167266, 'transports.applyRetryDelay', 22168832),
  edge('transports.classifyTransportStatus', 22168111, 'transports.AllowsRateLimitExceededHTTPStatus', 22166624),
  edge('transports.classifyTransportStatus', 22168160, 'transports.hasErrorInfoReason', 22171008),
  edge('transports.applyRetryDelay', 22168914, 'transports.ExtractRetryDelay', 22166400),
];
pass('direct_call_anchors_rechecked', {count: anchors.length});
assert.equal(evidence.transport_table.concrete, '*codeassistclient.ccpaHTTPTransport');
assert.deepEqual(evidence.transport_table.methods.map(m => [m.name, m.slot, m.offset]),
  [['ClassifyTransportError', 24, 38876512], ['Stream', 32, 38875392], ['Unary', 40, 38876000]]);
pass('proto_transport_interface_table', {offset: evidence.transport_table.offset});

const disassembly = fs.readFileSync(evidence.disassembly.path, 'utf8');
assert.equal(hash(Buffer.from(disassembly)), evidence.disassembly.sha256);
const instructionLines = new Map();
for (const line of disassembly.split('\n')) {
  const match = / file=(\d+) (.+)/.exec(line);
  if (match) instructionLines.set(Number(match[1]), match[2].replace(/\s+(mem|target)=.*$/, '').trim());
}
const instructions = [
  [30378502, /^cmp byte ptr \[rax\+0xdc\], 0x0$/, 'reject resume with hasUncheckpointedChunks'],
  [30378511, /^cmp qword ptr \[rax\+0x8\], 0x0$/, 'reject resume without latestContinuationToken'],
  [30378560, /^cmp qword ptr \[rax\+0xa0\], rdx$/, 'continuationCount against maxContinuationAttempts'],
  [30378576, /^cmp qword ptr \[rax\+0xa8\], rdx$/, 'maxMidStreamRetries against midStreamRetryCount'],
  [30378767, /^mov rcx, 0xdf8475800$/, '60 second resume delay ceiling'],
  [30379296, /^cmp r9, r10$/, 'initialMaxOutputTokens against used output tokens'],
  [30379309, /^add r9, qword ptr \[rax\+0x38\]$/, 'MAX_TOKENS continuation carries full leg thinking tokens'],
  [30379790, /^inc qword ptr \[rdx\+0xb0\]$/, 'increment midStreamRetryCount on resume'],
  [30379877, /^mov r9, qword ptr \[rdx\+0x48\]$/, 'mid-stream resume carries checkpoint thinking tokens'],
  [30381575, /^cmp ecx, 0xb$/, 'budget error requires InvalidArgument or OutOfRange'],
  [30377752, /^movq qword ptr \[rax\+0xb0\], xmm15$/, 'new checkpoint token resets midStreamRetryCount'],
  [30378053, /^mov qword ptr \[rax\+0x18\], rbx$/, 'pin first-leg input tokens'],
  [30378396, /^mov byte ptr \[rax\+0xdb\], 0x1$/, 'suppress continuable MAX_TOKENS finish reason'],
  [30380879, /^cmp rcx, 0x6$/, 'backoff shift ceiling'],
  [30380895, /^mov rdx, 0x12a05f200$/, '5 second backoff ceiling'],
  [22166930, /^cmp eax, 0xd$/, 'strict mode excludes Internal from rate-limit statuses'],
  [22167953, /^cmp rcx, 0x64$/, 'HTTP 4xx window'],
  [22168923, /^mov rdx, 0x37e11d6000$/, '240 second RetryInfo ceiling'],
  [30500590, /^movzx edx, byte ptr \[rax\+0x78\]$/, 'transport config flag passed as strict'],
  [25556861, /^mov edi, 0x1$/, 'ClassifyAPIErrorStrictMidStream fixes strictMidStream'],
].map(([offset, pattern, meaning]) => {
  const line = instructionLines.get(offset);
  assert(line && pattern.test(line), `${offset}: ${line}`);
  const fn = evidence.functions.find(fn => offset >= fn.offset && offset < fn.offset + fn.size);
  assert(fn, String(offset));
  const next = [...instructionLines.keys()].filter(at => at > offset && at < fn.offset + fn.size).sort((a, b) => a - b)[0];
  assert(next && next - offset <= 15);
  return {offset, function: fn.name, instruction: line, hex: sampleBytes.subarray(offset, next).toString('hex'), meaning};
});
pass('selected_instruction_operands_and_raw_bytes_recorded', {count: instructions.length});

const stringAt = (offset, value) => {
  assert.equal(sampleBytes.subarray(offset, offset + Buffer.byteLength(value)).toString('utf8'), value);
  return {offset, bytes: Buffer.byteLength(value), value};
};
const reasons = {
  stream_interrupted: stringAt(77203562, 'The stream was interrupted. Please continue the task you were working on.'),
  deadline: stringAt(77478488, "Shorten your output to avoid hitting the context deadline timeout again. If you've failed multiple times, generate an even shorter output."),
  overloaded: stringAt(77242963, 'The model API is currently overloaded and may experience intermittent errors.'),
  internal: stringAt(76581225, 'The model encountered an internal error.'),
  unreachable: stringAt(76423366, 'The model is currently unreachable.'),
  rate_limit_reason: stringAt(75531183, 'RATE_LIMIT_EXCEEDED'),
};
const markers = {
  hard_quota: [[74373888, 'per day'], [74241118, 'daily'], [75198624, 'billing account'], [75917473, 'individual quota reached']].map(([o, v]) => stringAt(o, v)),
  plain_text_502: ['502 bad gateway', '502: bad gateway', 'http 502', 'status 502', 'code 502)', 'code: 502'],
  budget_exhausted: evidence.budget_error_literals.map(item => stringAt(item.offset, item.value)),
  gemini_quota: ['resource_exhausted', 'resourceexhausted'],
};
pass('reason_and_marker_strings_read_from_sample', {reasons: Object.keys(reasons).length});

const codecEvidence = JSON.parse(fs.readFileSync(path.join(root, 'cli-codec-continuation-evidence.json')));
const typeFields = name => {
  const type = codecEvidence.types.find(type => type.name === name);
  assert(type, name);
  return Object.fromEntries(type.fields.map(field => [field.name, {offset: field.offset, type: field.type.name}]));
};
const orchestrator = typeFields('*continuation.Orchestrator');
const leg = typeFields('*continuation.legState');
for (const [field, offset] of Object.entries({
  latestContinuationToken: 0, priorLegsThinkingTokens: 0x28, leg: 0x38, continuationCount: 0xa0, maxMidStreamRetries: 0xa8,
  midStreamRetryCount: 0xb0, initialMaxOutputTokens: 0xc0, lastMidStreamErr: 0xc8, suppressedMaxTokensReason: 0xdb,
  hasUncheckpointedChunks: 0xdc, resumingFromMidStreamError: 0xdd,
})) assert.equal(orchestrator[field].offset, offset, field);
assert.equal(leg.checkpointThinkingTokens.offset, 0x10);
pass('orchestrator_field_offsets_match_instruction_operands');

run('go', ['version'], {cwd: pocDirectory});
run('gofmt', ['-l', '.'], {cwd: pocDirectory});
assert.equal(commands.at(-1).stdout, '');
run('go', ['vet', './...'], {cwd: pocDirectory});
const tests = run('go', ['test', '-json', '-count=1', '-timeout=45s', './...'], {cwd: pocDirectory});
const testEvents = tests.stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
const passed = testEvents.filter(event => event.Action === 'pass' && event.Test && !event.Test.includes('/')).map(event => event.Test);
assert.equal(testEvents.filter(event => event.Action === 'fail').length, 0);
const retryTests = [
  'TestHTTPStatusCanonicalCodes', 'TestTransportStatusClassification', 'TestQuotaAndBudgetMessages',
  'TestStreamRetryClassifierRejectsQuotaAndTakesLargestDelay', 'TestMidStreamBackoffBounds',
  'TestMidStreamResumeCountsOnlyCheckpointedUsage', 'TestUncheckpointedOutputIsNotResumed', 'TestResumeRejections',
  'TestEOFOnResumedLegWithoutCandidateResurfacesError', 'TestMaxTokensContinuationAndSuppression',
  'TestOutputBudgetStopsContinuation', 'TestBudgetExhaustedAfterContinuationEmitsSyntheticMaxTokens',
];
for (const name of retryTests) assert(passed.includes(name), name);
assert(passed.length >= 25, String(passed.length));
const race = run('go', ['test', '-race', '-count=1', '-timeout=45s', './...'], {cwd: pocDirectory, requireSuccess: false});
pass('isolated_retry_usage_fixture_tests', {passed: passed.length, retry_tests: retryTests.length, race_exit_status: race.exit_status});

const contract = {
  date: '2026-11-27',
  sample: {path: samplePath, sha256: expectedSampleHash},
  evidence: artifact(evidencePath),
  classifier_chain: anchors.map(anchor => `${anchor.from.split('/').pop()} -> ${anchor.target.split('/').pop()}`),
  classifier_arguments: {
    strict: 'ccpahttp transport config byte +0x78 (0 when config is nil), FILE 30500590',
    strict_mid_stream: 'constant 1 from ClassifyAPIErrorStrictMidStream, FILE 25556861',
    assume_mid_stream: 'cortex utils.isMidStreamError(err) result, CALL 25566136',
    naming: 'inferred from caller symbols and branch use',
  },
  http_status_codes: {400: 3, 401: 16, 403: 7, 404: 5, 408: 4, 409: 10, 412: 9, 429: 8, 499: 1, 500: 13, 501: 12, 502: 14, 503: 14, 504: 4, other: 2},
  transport_status: {
    terminal_http_4xx_except: [408, 429],
    rate_limit_allowed_codes: [4, 8, 14], rate_limit_allowed_non_strict_only: [13],
    by_code: {4: 'deadline', 8: 'overloaded', 13: 'internal unless strict', 14: 'unreachable'},
    mid_stream_codes: [4, 8, 13, 14],
    reasons, retry_info_ceiling_seconds: 240,
  },
  resume: {
    requires: [
      '!hasUncheckpointedChunks', 'len(latestContinuationToken) > 0', 'no finish reason or suppressedMaxTokensReason',
      'maxContinuationAttempts > 0', 'continuationCount <= maxContinuationAttempts', 'midStreamRetryCount < maxMidStreamRetries',
      'ctx.Err() == nil', 'err is not io.EOF or context.Canceled', 'not ResourceExhausted', 'classifier retryable', 'delay <= 60s',
    ],
    delay: 'max(transport classification delay, RetryInfo delay)',
    backoff: 'd = min(base << clamp(attempt-1, 0, 6), 5s); d = d/2 + rand[0, d/2); wait = max(d, classifier delay)',
    token_carry_on_mid_stream_resume: 'checkpointThinkingTokens / checkpointResponseTokens',
    token_carry_on_max_tokens_continuation: 'leg thinkingTokens / responseTokens',
    retry_count_reset: 'new continuation token different from latestContinuationToken',
    empty_resumed_leg_eof: 'returns lastMidStreamErr or io.ErrUnexpectedEOF',
    budget_exhausted: {codes: [3, 11], markers: markers.budget_exhausted, applies_after: 'continuationCount > 0 or resumingFromMidStreamError', result: 'synthetic MAX_TOKENS end'},
  },
  usage: {
    snapshot_is_cumulative: true,
    input: 'max(prompt - cached, 0) from the first leg, reused by later legs',
    output: 'prior legs + current leg thinking/response tokens',
    total: 'output + input + cache',
    suppress_finish_reason: 'continuable finish kind 1 or 2 below initialMaxOutputTokens',
  },
  markers,
  orchestrator_fields: orchestrator, leg_fields: leg,
  anchors, instructions,
  fixture: {
    path: [artifact(path.join(pocDirectory, 'retry.go')), artifact(path.join(pocDirectory, 'retry_test.go'))],
    tests: retryTests,
  },
  implementation_status: {isolated_fixture_added: true, official_client_executed: false, subway_source_refactored: false},
  limitations: [
    'Static machine-code reconstruction, not a runtime capture.',
    'cortex utils.isRetryableAPIError (10080 bytes) is recorded by direct calls and literals only; its branch order is not reconstructed or implemented.',
    'Fixture parameter names for ClassifyTransportStatus are inferred.',
    'FinishReasonKind values 1 and 2 are not mapped to proto enum names in this round.',
    'Fixture tests prove agreement with these recorded rules, not official runtime compatibility.',
  ],
};
fs.writeFileSync(contractPath, JSON.stringify(contract, null, 2) + '\n', 'utf8');
pass('machine_readable_retry_contract_written', {anchors: anchors.length, instructions: instructions.length});

const report = new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(reportPath));
assert(report.endsWith('\n'));
assert(!/[ \t]+$/m.test(report));
assert.equal((report.match(/^```/gm) ?? []).length % 2, 0);
const links = [...report.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(match => match[1]).filter(link => !/^[a-z]+:\/\//i.test(link));
for (const link of links) {
  if (link === 'cli-retry-contract-results.json') continue;
  assert(fs.existsSync(path.resolve(root, link)), link);
}
for (const offset of [30378767, 22168923, 30380895, 30379790, 30379877, 30377752, 30378396, 30381575, 25566176, 30500622]) {
  assert(report.includes(`${offset}`), `report cites ${offset}`);
}
pass('report_utf8_fences_links_and_offsets', {local_links: links.length});

const baselinePath = path.resolve(root, '../macos/transaction/BASELINE_FILE.md');
const rollbackDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-retry-rollback-'));
const rollbackCopy = path.join(rollbackDirectory, 'rollback-copy.md');
fs.copyFileSync(roles.MODIFIED_FILE.path, rollbackCopy);
assert.equal(artifact(rollbackCopy).sha256, roles.MODIFIED_FILE.sha256);
run('C:/Program Files/Git/bin/bash.exe', [roles.ROLLBACK.path.replaceAll('\\', '/'), rollbackCopy.replaceAll('\\', '/')]);
assert.equal(artifact(rollbackCopy).sha256, artifact(baselinePath).sha256);
pass('historical_rollback_executed_on_separate_copy');
const probes = [];
for (const [label, file] of [['BASELINE', baselinePath], ['MODIFIED', roles.MODIFIED_FILE.path], ['ROLLBACK', rollbackCopy]]) {
  const probe = run(process.execPath, [path.join(root, 'probe-report.mjs'), file, '--mode', 'fingerprint']);
  assert.equal(probe.stderr, '');
  assert.equal(probe.stdout, ledger.report_probes.find(item => item.label === label).stdout);
  probes.push({label, stdout: probe.stdout, stderr: probe.stderr, exit_status: probe.exit_status});
}
pass('historical_baseline_modified_rollback_outputs_repeated');

const artifacts = [
  artifact(evidencePath), artifact(contractPath), artifact(reportPath),
  artifact(path.join(root, 'C3-retry-contract.disasm.txt')),
  artifact(path.join(root, 'trace-cli-retry-contract.mjs')),
  artifact(path.join(root, 'verify-cli-retry-contract-delivery.mjs')),
  artifact(path.join(pocDirectory, 'retry.go')), artifact(path.join(pocDirectory, 'retry_test.go')),
];
run('git', ['diff', '--check']);
pass('git_diff_check');
for (const role of Object.values(roles)) assert.equal(artifact(role.path).sha256, role.sha256);
assert.equal(artifact(samplePath).sha256, expectedSampleHash);
const result = {
  date: '2026-11-27',
  task: 'Resolve C3 continuation error-classifier bindings and test recovered token/usage boundary rules in an isolated fixture',
  active_object: samplePath,
  sample_sha256: expectedSampleHash,
  previous_verification_sha256: hash(ledgerBefore),
  commands, checks, artifacts, probes, roles_reopened: roles,
  contract: artifact(contractPath),
  official_client_executed: false,
  authenticated_end_to_end_tested: false,
  local_fixture_tested: true,
  runtime_hook_or_bridge_invoked: false,
  subway_source_refactored: false,
  runtime_resource_benchmark_performed: false,
  git_commit_or_push_performed: false,
  result: `C3 retry classifier chain bound through ${anchors.length} direct-call anchors in ${evidence.functions.length} functions (${evidence.verified_direct_calls} direct CALLs); ${retryTests.length} isolated retry/usage fixture tests pass; no official runtime compatibility claim`,
  next_executable_action: 'Bind actual Subway source root and compare its request transformer, retry loop and usage accounting field by field against cli-codec-continuation-contract.json and cli-retry-contract.json; reconstruct cortex utils.isRetryableAPIError branch order only if the adapter needs it',
  corrected_errors: [
    {exit_status: 0, source: 'Fixture first named the second ClassifyTransportStatus flag byCodeOnly', correction: 'Traced the caller: ClassifyAPIErrorStrictMidStream passes constant 1 (FILE 25556861); renamed to strictMidStream and bound tests to the production argument order'},
  ],
};
const resultPath = path.join(root, 'cli-retry-contract-results.json');
fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
const resultArtifact = artifact(resultPath);
ledger.supplements ??= [];
ledger.supplements.push({
  date: result.date, task: result.task, active_object: samplePath, sample_sha256: expectedSampleHash,
  result: result.result, previous_verification_sha256: result.previous_verification_sha256,
  artifacts: [...artifacts, resultArtifact], roles_reopened: roles, report_probes: probes,
  contract: result.contract, official_client_executed: false, authenticated_end_to_end_tested: false,
  local_fixture_end_to_end_tested: true, subway_source_refactored: false,
  runtime_resource_benchmark_performed: false, git_commit_or_push_performed: false,
  continuation_checkpoint: {
    active_object: samplePath,
    last_confirmed_result: result.result,
    next_executable_action: result.next_executable_action,
    input_paths: [evidencePath, contractPath, resultPath],
    acceptance_event: 'Subway source bound and diffed against the recovered codec and retry contracts; no claim of official runtime compatibility',
  },
});
fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
assert.equal(JSON.parse(fs.readFileSync(ledgerPath, 'utf8')).supplements.at(-1).contract.sha256, result.contract.sha256);
console.log(JSON.stringify({
  result: result.result, artifacts: [...artifacts, resultArtifact], checks: checks.length,
  anchors: anchors.length, instructions: instructions.length, tests: passed.length,
  probes, ledger: artifact(ledgerPath),
}, null, 2));
