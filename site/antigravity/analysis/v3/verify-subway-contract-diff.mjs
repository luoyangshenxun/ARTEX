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
const diffPath = path.join(root, 'subway-contract-diff.json');
const reportPath = path.join(root, 'subway-contract-diff.md');
const subwayRoot = 'H:/orca/waysub/subway';
const subwayCommit = '4dce3453f9bdb169eb5d05163ad048698050568b';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const ledgerBefore = fs.readFileSync(ledgerPath);
const ledger = JSON.parse(ledgerBefore);
const commands = [];
const checks = [];
const run = (program, args, {cwd = workspace} = {}) => {
  const result = spawnSync(program, args, {cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true});
  const record = {
    command: [program, ...args], cwd, stdout: result.stdout ?? '', stderr: result.stderr ?? '',
    exit_status: result.status, error: result.error?.message ?? null,
  };
  commands.push(record);
  assert.equal(result.status, 0, JSON.stringify(record));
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

assert.equal(run('git', ['rev-parse', 'HEAD'], {cwd: subwayRoot}).stdout.trim(), subwayCommit);
assert.equal(run('git', ['status', '--porcelain'], {cwd: subwayRoot}).stdout, '');
pass('subway_source_bound_clean', {root: subwayRoot, commit: subwayCommit});

const contracts = {
  codec: artifact(path.join(root, 'cli-codec-continuation-contract.json')),
  retry: artifact(path.join(root, 'cli-retry-contract.json')),
};
const codec = JSON.parse(fs.readFileSync(contracts.codec.path));
const retry = JSON.parse(fs.readFileSync(contracts.retry.path));
assert.equal(codec.request_contract.inner_type.fields.ContinuationToken.type, '*[]uint8');
assert.equal(retry.resume.backoff.includes('5s'), true);
pass('official_contracts_reopened', contracts);

const pkg = 'backend/internal/pkg/antigravity/';
const svc = 'backend/internal/service/';
const anchors = [
  ['request_id_json', pkg + 'gemini_types.go', 8, 'json:"requestId"'],
  ['thought_signature_string', pkg + 'gemini_types.go', 36, 'ThoughtSignature string'],
  ['include_thoughts_not_omitempty', pkg + 'gemini_types.go', 81, 'json:"includeThoughts"`'],
  ['thinking_budget_only', pkg + 'gemini_types.go', 82, 'json:"thinkingBudget,omitempty"'],
  ['request_id_agent_uuid', pkg + 'request_transformer.go', 184, '"agent-" + uuid.New().String()'],
  ['user_agent_fixed', pkg + 'request_transformer.go', 185, 'UserAgent:   "antigravity"'],
  ['dummy_thought_signature', pkg + 'request_transformer.go', 483, '"skip_thought_signature_validator"'],
  ['stream_usage_replace_input', pkg + 'stream_transformer.go', 116, 'p.inputTokens = max(geminiResp.UsageMetadata.PromptTokenCount-cached, 0)'],
  ['stream_usage_replace_output', pkg + 'stream_transformer.go', 117, 'p.outputTokens = geminiResp.UsageMetadata.CandidatesTokenCount + geminiResp.UsageMetadata.ThoughtsTokenCount'],
  ['nonstream_usage_input', pkg + 'response_transformer.go', 292, 'usage.InputTokens = max(geminiResp.UsageMetadata.PromptTokenCount-cached, 0)'],
  ['stream_tool_id_fallback', pkg + 'stream_transformer.go', 379, 'toolID = fmt.Sprintf("%s-%s", fc.Name, generateRandomID())'],
  ['nonstream_tool_id_fallback', pkg + 'response_transformer.go', 134, 'toolID = fmt.Sprintf("%s-%s", part.FunctionCall.Name, generateRandomID())'],
  ['max_tokens_stop_reason', pkg + 'stream_transformer.go', 529, 'finishReason == "MAX_TOKENS"'],
  ['retry_status_codes', svc + 'antigravity_gateway_retry.go', 725, 'case 429, 500, 502, 503, 504, 529:'],
  ['retry_backoff', svc + 'antigravity_gateway_retry.go', 834, 'delay := antigravityRetryBaseDelay * time.Duration(1<<uint(attempt-1))'],
  ['retry_jitter', svc + 'antigravity_gateway_retry.go', 841, '0.2 * (r.Float64()*2 - 1)'],
  ['retry_max', svc + 'antigravity_gateway_service.go', 24, 'antigravityMaxRetries       = 3'],
  ['retry_max_delay', svc + 'antigravity_gateway_service.go', 26, 'antigravityRetryMaxDelay    = 16 * time.Second'],
  ['rate_limit_threshold', svc + 'antigravity_gateway_service.go', 32, 'antigravityRateLimitThreshold       = 7 * time.Second'],
  ['gemini_stream_usage_replace', svc + 'antigravity_gateway_streaming.go', 268, 'usage = u'],
  ['gemini_nonstream_usage_replace', svc + 'antigravity_gateway_streaming.go', 452, 'usage = u'],
  ['mid_stream_error_terminates', svc + 'antigravity_gateway_streaming.go', 244, 'sendErrorEvent("stream_read_error")'],
  ['thinking_level_model_mapping', svc + 'antigravity_gateway_claude.go', 56, 'geminiThinkingLevelFromClaudeThinking(claudeReq.Thinking)'],
].map(([id, file, line, text]) => {
  const lines = fs.readFileSync(path.join(subwayRoot, file), 'utf8').split(/\r?\n/);
  assert(lines[line - 1]?.includes(text), `${file}:${line} ${JSON.stringify(lines[line - 1])}`);
  return {id, file, line, text};
});
const files = [...new Set(anchors.map(anchor => anchor.file))].map(file => {
  const bytes = fs.readFileSync(path.join(subwayRoot, file));
  const blob = run('git', ['rev-parse', `${subwayCommit}:${file}`], {cwd: subwayRoot}).stdout.trim();
  return {file, bytes: bytes.length, sha256: hash(bytes), git_blob: blob};
});
pass('subway_line_anchors_rechecked', {anchors: anchors.length, files: files.length});

const absent = [];
for (const directory of [pkg, svc]) {
  for (const name of fs.readdirSync(path.join(subwayRoot, directory)).filter(n => n.endsWith('.go') && !n.endsWith('_test.go'))) {
    if (directory === svc && !name.startsWith('antigravity')) continue;
    const text = fs.readFileSync(path.join(subwayRoot, directory, name), 'utf8');
    assert(!/continuation/i.test(text), `${directory}${name} mentions continuation`);
    absent.push(directory + name);
  }
}
pass('no_antigravity_continuation_in_subway', {files_scanned: absent.length});

const findings = [
  {item: 'usage_snapshot_semantics', verdict: 'match', anchors: ['stream_usage_replace_input', 'gemini_stream_usage_replace', 'gemini_nonstream_usage_replace']},
  {item: 'input_cache_accounting', verdict: 'match_single_leg', anchors: ['stream_usage_replace_input', 'nonstream_usage_input']},
  {item: 'output_accounting', verdict: 'match_single_leg', anchors: ['stream_usage_replace_output']},
  {item: 'continuation', verdict: 'missing', anchors: [], evidence: 'no continuation in antigravity package or antigravity service files'},
  {item: 'max_tokens', verdict: 'different', anchors: ['max_tokens_stop_reason']},
  {item: 'mid_stream_error', verdict: 'missing_resume_safe_terminate', anchors: ['mid_stream_error_terminates']},
  {item: 'pre_stream_retry_statuses', verdict: 'different', anchors: ['retry_status_codes'], official: [408, 429, 500, 502, 503, 504]},
  {item: 'backoff', verdict: 'different_layer', anchors: ['retry_backoff', 'retry_jitter', 'retry_max', 'retry_max_delay']},
  {item: 'retry_info', verdict: 'different_policy', anchors: ['rate_limit_threshold']},
  {item: 'request_id', verdict: 'different', anchors: ['request_id_agent_uuid']},
  {item: 'user_agent', verdict: 'unverified', anchors: ['user_agent_fixed']},
  {item: 'json_naming', verdict: 'match', anchors: ['request_id_json', 'thought_signature_string']},
  {item: 'enum_encoding', verdict: 'not_triggered_on_claude_path', anchors: ['thinking_budget_only', 'thinking_level_model_mapping']},
  {item: 'default_fields', verdict: 'minor_difference', anchors: ['include_thoughts_not_omitempty']},
  {item: 'thought_signature', verdict: 'wire_compatible_with_placeholder', anchors: ['thought_signature_string', 'dummy_thought_signature']},
  {item: 'tool_id_fallback', verdict: 'different', anchors: ['stream_tool_id_fallback', 'nonstream_tool_id_fallback']},
];
const anchorIds = new Set(anchors.map(anchor => anchor.id));
for (const finding of findings) for (const id of finding.anchors) assert(anchorIds.has(id), id);
const diff = {
  date: '2026-11-27',
  subway: {root: subwayRoot, commit: subwayCommit, branch_note: 'waysub fork; production f314f5d7 not available', files},
  official: {sample_sha256: retry.sample.sha256, contracts},
  anchors, findings,
  subway_source_modified: false, subway_built_or_run: false, official_client_executed: false,
  open_items: [
    'response-side continuation token wire field',
    'official first-leg request retry loop',
    'C3 userAgent value',
    'Gemini native passthrough enum encoding',
    'production f314f5d7 versus waysub 4dce345',
  ],
};
fs.writeFileSync(diffPath, JSON.stringify(diff, null, 2) + '\n', 'utf8');
pass('machine_readable_diff_written', {findings: findings.length});

const report = new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(reportPath));
assert(report.endsWith('\n'));
assert(!/[ \t]+$/m.test(report));
assert.equal((report.match(/^```/gm) ?? []).length % 2, 0);
assert(report.includes(subwayCommit));
for (const anchor of anchors) {
  const short = anchor.file.replace(pkg, 'pkg/').replace(svc, 'service/');
  assert(report.includes(short) && new RegExp(`[:/–\x60]${anchor.line}(?!\d)`).test(report), `${short}:${anchor.line}`);
}
const links = [...report.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(match => match[1]).filter(link => !/^[a-z]+:\/\//i.test(link));
for (const link of links) {
  if (link === 'subway-contract-diff-results.json') continue;
  assert(fs.existsSync(path.resolve(root, link)), link);
}
pass('report_utf8_links_and_anchor_citations', {local_links: links.length});

const baselinePath = path.resolve(root, '../macos/transaction/BASELINE_FILE.md');
const rollbackDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-subway-rollback-'));
const rollbackCopy = path.join(rollbackDirectory, 'rollback-copy.md');
fs.copyFileSync(roles.MODIFIED_FILE.path, rollbackCopy);
run('C:/Program Files/Git/bin/bash.exe', [roles.ROLLBACK.path.replaceAll('\\', '/'), rollbackCopy.replaceAll('\\', '/')]);
assert.equal(artifact(rollbackCopy).sha256, artifact(baselinePath).sha256);
pass('historical_rollback_executed_on_separate_copy');
const probes = [];
for (const [label, file] of [['BASELINE', baselinePath], ['MODIFIED', roles.MODIFIED_FILE.path], ['ROLLBACK', rollbackCopy]]) {
  const probe = run(process.execPath, [path.join(root, 'probe-report.mjs'), file, '--mode', 'fingerprint']);
  assert.equal(probe.stdout, ledger.report_probes.find(item => item.label === label).stdout);
  probes.push({label, stdout: probe.stdout, stderr: probe.stderr, exit_status: probe.exit_status});
}
pass('historical_baseline_modified_rollback_outputs_repeated');

assert.equal(run('git', ['status', '--porcelain'], {cwd: subwayRoot}).stdout, '');
run('git', ['diff', '--check']);
pass('subway_still_clean_and_git_diff_check');
for (const role of Object.values(roles)) assert.equal(artifact(role.path).sha256, role.sha256);
const artifacts = [artifact(diffPath), artifact(reportPath), artifact(path.join(root, 'verify-subway-contract-diff.mjs'))];
const result = {
  date: '2026-11-27',
  task: 'Bind Subway source and compare request transformer, retry loop and usage accounting against the C3 codec and retry contracts',
  active_object: subwayRoot, subway_commit: subwayCommit,
  previous_verification_sha256: hash(ledgerBefore),
  commands, checks, artifacts, probes, roles_reopened: roles,
  official_client_executed: false, authenticated_end_to_end_tested: false,
  subway_source_refactored: false, subway_built_or_run: false, git_commit_or_push_performed: false,
  result: `Subway ${subwayCommit.slice(0, 7)} compared with C3 contracts through ${anchors.length} line anchors in ${files.length} files: usage snapshot semantics match; continuation and mid-stream resume missing; requestId, retry statuses and tool-ID fallback differ`,
  next_executable_action: 'Recover the response-side continuation token wire field in C3, then add continuationToken request/response support and a per-generation orchestrator to the CCPAClient prototype behind the existing usage snapshot path',
};
const resultPath = path.join(root, 'subway-contract-diff-results.json');
fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
ledger.supplements.push({
  date: result.date, task: result.task, active_object: subwayRoot, subway_commit: subwayCommit,
  result: result.result, previous_verification_sha256: result.previous_verification_sha256,
  artifacts: [...artifacts, artifact(resultPath)], roles_reopened: roles, report_probes: probes,
  official_client_executed: false, authenticated_end_to_end_tested: false,
  subway_source_refactored: false, git_commit_or_push_performed: false,
  continuation_checkpoint: {
    active_object: subwayRoot,
    last_confirmed_result: result.result,
    next_executable_action: result.next_executable_action,
    input_paths: [diffPath, resultPath, contracts.codec.path, contracts.retry.path],
    acceptance_event: 'Response continuation token field bound to C3 offsets and exercised by a local multi-leg fixture; no claim of official runtime compatibility',
  },
});
fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({result: result.result, checks: checks.length, anchors: anchors.length, files, ledger: artifact(ledgerPath)}, null, 2));
