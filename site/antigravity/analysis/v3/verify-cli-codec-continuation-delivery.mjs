import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(root, '../../../..');
const ledgerPath = path.join(root, 'cli-gateway-200-plus-verification.json');
const evidencePath = path.join(root, 'cli-codec-continuation-evidence.json');
const contractPath = path.join(root, 'cli-codec-continuation-contract.json');
const reportPath = path.join(root, 'cli-codec-continuation.md');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const ledgerBefore = fs.readFileSync(ledgerPath);
const ledger = JSON.parse(ledgerBefore);
const samplePath = path.resolve(workspace, 'site/antigravity/installer/Antigravity-CLI-1.5.18-windows-x64.exe');
const expectedSampleHash = 'a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d';
const sampleBytes = fs.readFileSync(samplePath);
assert.equal(hash(sampleBytes), expectedSampleHash);
const commands = [];
const checks = [];
const run = (program, args, {cwd = workspace, maxBuffer = 64 * 1024 * 1024} = {}) => {
  const result = spawnSync(program, args, {cwd, encoding: 'utf8', maxBuffer, windowsHide: true});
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
assert.equal(artifact(samplePath).sha256, expectedSampleHash);
pass('bound_c3_sample_reopened', {sample_sha256: expectedSampleHash});

run(process.execPath, [path.join(root, 'trace-cli-codec-continuation.mjs')], {maxBuffer: 4 * 1024 * 1024});
const evidence = JSON.parse(fs.readFileSync(evidencePath));
assert.equal(evidence.sha256, expectedSampleHash);
assert.equal(evidence.official_client_executed, false);
assert.equal(evidence.functions.length, 79);
assert.equal(evidence.verified_direct_call_instructions, 935);
pass('codec_continuation_trace_rebuilt_from_raw_bytes', {
  functions: evidence.functions.length,
  verified_direct_call_instructions: evidence.verified_direct_call_instructions,
  unresolved_indirect_call_sites: evidence.unresolved_indirect_call_sites,
});

const functionBySuffix = suffix => {
  const matches = evidence.functions.filter(fn => fn.name.endsWith(suffix));
  assert.equal(matches.length, 1, suffix);
  return matches[0];
};
const edge = (fn, instructionOffset, targetSuffix, targetOffset) => {
  const call = fn.calls.find(item => item.instruction_offset === instructionOffset);
  assert(call, `${fn.name} @ ${instructionOffset}`);
  assert(call.target.endsWith(targetSuffix), `${call.target} does not end with ${targetSuffix}`);
  assert.equal(call.target_offset, targetOffset);
  assert.equal(sampleBytes[instructionOffset], 0xe8);
  const instructionVA = fn.address + instructionOffset - fn.offset;
  assert.equal(instructionVA + 5 + sampleBytes.readInt32LE(instructionOffset + 1), call.target_address);
  return {instruction_offset: instructionOffset, target: call.target, target_offset: targetOffset, opcode: 'E8'};
};
const anchors = [
  edge(functionBySuffix('ccpa.BuildRequest'), 30423575, '.processToolCalls', 30433088),
  edge(functionBySuffix('ccpa.BuildRequest'), 30424075, '.processToolMessages', 30434848),
  edge(functionBySuffix('ccpa.BuildRequest'), 30428141, '.attachMasterMessageThoughtSignature', 30434400),
  edge(functionBySuffix('ccpa.processToolCalls'), 30433433, 'encoding/json/v2.Unmarshal', 2311328),
  edge(functionBySuffix('ccpa.processToolMessages'), 30435140, '.buildStructuredFunctionResponsePart', 30443712),
  edge(functionBySuffix('ccpa.processToolMessages'), 30435158, '.buildStringFunctionResponsePart', 30438784),
  edge(functionBySuffix('ccpa.cloneCCPARequestWithContinuationToken'), 30464309, 'protobuf/v2/proto/proto.Clone', 2800544),
  edge(functionBySuffix('ccpa.cloneCCPARequestWithContinuationToken'), 30464139, '.CopyReflectFieldsExcept', 30376768),
  edge(functionBySuffix('ccpa.cloneCCPARequestWithContinuationToken'), 30464626, '.CopyReflectFieldsExcept', 30376768),
  edge(functionBySuffix('ccpa.(*ccpaWireAdapter).processResponse'), 30465184, '.(*Orchestrator).RecordCandidate', 30377280),
  edge(functionBySuffix('ccpa.(*ccpaWireAdapter).processResponse'), 30465317, '.(*ccpaWireAdapter).applyUsageOutcome', 30466208),
  edge(functionBySuffix('ccpa.(*ccpaWireAdapter).processResponse'), 30465480, '.(*ccpaWireAdapter).replayUsageSnapshot', 30467968),
  edge(functionBySuffix('ccpa.(*ResponseStream).receiveLocked'), 30418633, 'ccpa.ConvertResponse', 30445440),
  edge(functionBySuffix('ccpahttp.MarshalRequest'), 30482432, 'protojson/protojson.MarshalOptions.marshal', 3042784),
  edge(functionBySuffix('codeassistclient.(*CodeAssistClient).openCCPAContinuationStream'), 38880077, '.newCCPAHTTPTransport', 38874752),
  edge(functionBySuffix('codeassistclient.(*CodeAssistClient).openCCPAContinuationStream'), 38880684, 'continuation.NewStream[go.shape.*uint8,go.shape.*uint8]', 30470208),
  edge(functionBySuffix('continuation.(*Stream[go.shape.*uint8,go.shape.*uint8]).Recv'), 30479462, '.recvHoldLastChunk', 30475744),
  edge(functionBySuffix('continuation.(*Stream[go.shape.*uint8,go.shape.*uint8]).Recv'), 30479473, '.recvDirect', 30478496),
  edge(functionBySuffix('continuation.(*Stream[go.shape.*uint8,go.shape.*uint8]).tryContinueStream'), 30475649, '.openNextContinuationLeg', 30472736),
  edge(functionBySuffix('ccpa.ConvertResponse'), 30448431, 'uuid.NewRandom', 10467968),
];
pass('direct_call_anchors_rechecked', {count: anchors.length});

const typeByName = (name, expectedOffset) => {
  const matches = evidence.types.filter(type => type.name === name && (expectedOffset === undefined || type.offset === expectedOffset));
  assert.equal(matches.length, 1, name);
  return matches[0];
};
const fields = (name, expected, expectedOffset) => {
  const type = typeByName(name, expectedOffset);
  const actual = {};
  for (const field of expected) {
    const found = type.fields.find(item => item.name === field);
    assert(found, `${name}.${field}`);
    actual[field] = {offset: found.offset, type: found.type.name, tag: found.tag};
  }
  return {name, offset: type.offset, size: type.size, fields: actual};
};
const index = JSON.parse(fs.readFileSync(path.join(root, 'C3-native-index.json')));
const allFunctions = JSON.parse(fs.readFileSync(path.join(root, 'C3-functions.json')));
const offsetForAddress = address => {
  const section = index.sections.find(s => s.offset && address >= s.address && address < s.address + s.bytes);
  assert(section, `Unmapped virtual address: ${address}`);
  return section.offset + address - section.address;
};
const addressForOffset = offset => {
  const section = index.sections.find(s => s.offset && offset >= s.offset && offset < s.offset + s.bytes);
  assert(section, `Unmapped file offset: ${offset}`);
  return section.address + offset - section.offset;
};
const pointerTarget = field => {
  assert.equal(field.type.kind, 22, field.name);
  const address = Number(sampleBytes.readBigUInt64LE(field.type.offset + 48));
  const target = evidence.types.find(type => type.address === address);
  assert(target, `Missing pointed-to struct: ${field.name}`);
  return {field: field.name, pointer_type_offset: field.type.offset, pointer_type_address: field.type.address, struct_address: address, struct_offset: target.offset, struct_name: target.name};
};
const outerRequest = typeByName('*v1internal_prediction_service_go_proto.GenerateContentRequest');
const outerResponse = typeByName('*v1internal_prediction_service_go_proto.GenerateContentResponse');
const requestTarget = pointerTarget(outerRequest.fields.find(field => field.name === 'Request'));
const responseTarget = pointerTarget(outerResponse.fields.find(field => field.name === 'Response'));
const innerResponse = typeByName(responseTarget.struct_name, responseTarget.struct_offset);
const usageTarget = pointerTarget(innerResponse.fields.find(field => field.name === 'UsageMetadata'));
assert.equal(requestTarget.struct_offset, 204841736);
const stringAt = (offset, value) => {
  const bytes = Buffer.from(value, 'utf8');
  assert(sampleBytes.subarray(offset, offset + bytes.length).equals(bytes), value);
  return {offset, bytes: bytes.length, value};
};
const innerExclusions = [
  stringAt(74469366, 'contents'), stringAt(74240083, 'tools'),
  stringAt(75453833, 'system_instruction'), stringAt(75373690, 'generation_config'),
  stringAt(75453851, 'continuation_token'),
];
const outerExclusions = [stringAt(74671962, 'request_id'), stringAt(74373881, 'request')];
// For LEA RIP+disp32, independently apply the SIGNED displacement. The tool's
// pretty-printed memory preview treats a negative displacement as unsigned.
const ripTarget = instructionOffset => {
  assert.equal(sampleBytes[instructionOffset], 0x48);
  assert.equal(sampleBytes[instructionOffset + 1], 0x8d);
  assert.equal(sampleBytes[instructionOffset + 2] & 0xc7, 0x05);
  const address = addressForOffset(instructionOffset) + 7 + sampleBytes.readInt32LE(instructionOffset + 3);
  return {instruction_offset: instructionOffset, instruction_hex: sampleBytes.subarray(instructionOffset, instructionOffset + 7).toString('hex'), target_address: address, target_offset: offsetForAddress(address), signed_disp32: sampleBytes.readInt32LE(instructionOffset + 3)};
};
const callbackBindings = [ripTarget(38880152), ripTarget(38880231), ripTarget(38880468)];
assert.equal(callbackBindings[0].target_offset, 30482080);
assert.equal(callbackBindings[1].target_offset, 30482176);
const cloneFunctionAddress = Number(sampleBytes.readBigUInt64LE(callbackBindings[2].target_offset));
const cloneFunction = allFunctions.find(fn => fn.address === cloneFunctionAddress);
assert.equal(cloneFunction.offset, 30463616);
callbackBindings[2].function_value = {offset: cloneFunction.offset, name: cloneFunction.name};
pass('type_pointer_chains_and_signed_rip_callback_bindings', {type_chains: 3, callback_bindings: 3});
const disassembly = fs.readFileSync(evidence.disassembly.path, 'utf8');
assert.equal(hash(Buffer.from(disassembly)), evidence.disassembly.sha256);
const instructionLines = new Map();
for (const line of disassembly.split('\n')) {
  const match = / file=(\d+) (.+)/.exec(line);
  if (match) instructionLines.set(Number(match[1]), match[2].trim());
}
const instructions = [
  [30463902, /^mov qword ptr \[rax\+0x110\], rcx/, 'store inner continuation token bytes'],
  [30464472, /^mov qword ptr \[rax\+0x18\], rcx/, 'store the next outer request ID'],
  [30435050, /^mov r8, qword ptr \[r11\+0x70\]/, 'lookup tool result by ChatMessagePrompt.ToolCallId'],
  [30433795, /^mov r8, qword ptr \[rdx\+0x68\]/, 'read ChatToolCall.ThinkingSignature bytes'],
  [30433850, /^mov qword ptr \[rax\+0x30\], r8/, 'write master Part.ThoughtSignature bytes'],
  [30448596, /^mov rsi, qword ptr \[r12\+0x30\]/, 'read response Part.ThoughtSignature'],
  [30448854, /^mov qword ptr \[rax\+0x68\], r10/, 'write ChatToolCall.ThinkingSignature'],
  [30482380, /^mov byte ptr \[rsp\+0x72\], 0x1/, 'set MarshalOptions.UseEnumNumbers'],
  [38880558, /^mov qword ptr \[rax\+0x8\], 0x20/, 'set max continuation attempts to 32 in this constructor'],
  [38880566, /^mov qword ptr \[rax\+0x10\], 0x3/, 'set max mid-stream retries to 3 in this constructor'],
  [30472845, /^call rax/, 'invoke configured next-request-ID callback'],
  [30473456, /^call r10/, 'invoke clone request with continuation token callback'],
  [30378053, /^mov qword ptr \[rax\+0x18\], rbx/, 'pin first-leg input token count'],
  [30378060, /^mov qword ptr \[rax\+0x20\], rdx/, 'pin first-leg cache count'],
  [30378111, /^add rdx, qword ptr \[rax\+0x28\]/, 'combine current and previous thinking tokens'],
  [30378124, /^add rbx, qword ptr \[rax\+0x30\]/, 'combine current and previous response tokens'],
].map(([offset, pattern, meaning]) => {
  const line = instructionLines.get(offset);
  assert(line && pattern.test(line), `${offset}: ${line}`);
  const fn = evidence.functions.find(fn => offset >= fn.offset && offset < fn.offset + fn.size);
  assert(fn);
  const next = [...instructionLines.keys()].filter(at => at > offset && at < fn.offset + fn.size).sort((a, b) => a - b)[0];
  assert(next && next - offset <= 15);
  return {offset, function: fn.name, instruction: line, hex: sampleBytes.subarray(offset, next).toString('hex'), meaning};
});
pass('selected_instruction_operands_and_raw_bytes_recorded', {count: instructions.length});
const partType = typeByName('*content_go_proto.Part', 204169896);
assert.equal(partType.fields.find(field => field.name === 'ThoughtSignature').offset, 48);
const contract = {
  date: '2026-11-27',
  sample: {label: 'C3', path: evidence.file, bytes: evidence.bytes, sha256: evidence.sha256, official_client_executed: false},
  evidence: {
    level: 'E2/E3',
    raw_byte_direct_call_count: evidence.verified_direct_call_instructions,
    unresolved_indirect_call_sites: evidence.unresolved_indirect_call_sites,
    disassembly: evidence.disassembly,
  },
  request_contract: {
    wrapper_type: fields('*v1internal_prediction_service_go_proto.GenerateContentRequest', ['Project', 'RequestId', 'Request', 'Model', 'UserPromptId', 'UserAgent', 'RequestType', 'EnabledCreditTypes']),
    inner_type: fields(requestTarget.struct_name, ['Model', 'Contents', 'Tools', 'SystemInstruction', 'GenerationConfig', 'SessionId', 'ContinuationToken'], requestTarget.struct_offset),
    type_pointer_chains: [requestTarget, responseTarget, usageTarget],
    serialization: {
      function: 'google3/third_party/jetski/model_api/transports/ccpahttp/ccpahttp.MarshalRequest', file_offset: 30482240, call_offset: 30482432,
      encoder: 'protojson.MarshalOptions.marshal',
      options_type: fields('*protojson.MarshalOptions', ['UseProtoNames', 'UseEnumNumbers', 'EmitUnpopulated', 'EmitDefaultValues']),
      use_proto_names: {value: false, level: 'E2/E3', reason: '48-byte options struct zeroed at FILE 30482271/30482275/30482280; only UseEnumNumbers byte is conditionally set at FILE 30482380'},
      use_enum_numbers: {condition: 'thinkingLevel > 4', level: 'E2/E3', compare_offsets: [30482360, 30482368, 30482374], write_offset: 30482380},
      wire_encoding_observed: false,
    },
  },
  tool_contract: {
    tool_call_type: fields('*codeium_common_go_proto.ChatToolCall', ['Id', 'ArgumentsJson', 'ThoughtSignature', 'ThinkingSignature', 'OriginalArgumentsJson', 'OriginalName', 'FunctionCallParts']),
    message_prompt_type: fields('*chat_go_proto.ChatMessagePrompt', ['MessageId', 'ToolCalls', 'ToolCallId', 'Signature', 'ThinkingSignature', 'ProviderAssignedMessageId']),
    wire_part_type: fields('*content_go_proto.Part', ['Thought', 'ThoughtSignature'], partType.offset),
    signature_roundtrip: {
      request: {from: 'ChatToolCall.ThinkingSignature []byte @104', to: 'master Part.ThoughtSignature []byte @48', read_offset: 30433795, write_offset: 30433850},
      response: {from: 'master Part.ThoughtSignature []byte @48', to: 'ChatToolCall.ThinkingSignature []byte @104', read_offset: 30448596, write_offset: 30448854},
      message_signature_fallback: {symbol: 'attachMasterMessageThoughtSignature', file_offset: 30434400, condition: 'request config boolean and nonempty message signature slice', call_offset: 30428141, preserves_existing_part_signature: true, status: 'conditional branch, not an unconditional identity prompt'},
      absent_response_tool_id: {behavior: 'generates a random UUID if the function call ID is empty', call_offset: 30448431},
      tool_result_lookup: {key: 'ChatMessagePrompt.ToolCallId', load_offset: 30435050, map_lookup_offset: 30435082},
    },
    build_symbols: [
      {symbol: 'ccpa.processToolCalls', file_offset: 30433088, behavior: 'JSON-decodes function call arguments and creates a function-call part'},
      {symbol: 'ccpa.processToolMessages', file_offset: 30434848, behavior: 'looks up tool results and builds structured or string function-response parts'},
      {symbol: 'ccpa.attachMasterMessageThoughtSignature', file_offset: 30434400, behavior: 'dedicated signature attachment helper called by BuildRequest'},
    ],
  },
  continuation_contract: {
    config: fields('*continuation.Config', ['InitialMaxOutputTokens', 'MaxContinuationAttempts', 'MaxMidStreamRetries', 'MidStreamRetryBaseBackoff']),
    orchestrator: fields('*continuation.Orchestrator', ['latestContinuationToken', 'priorLegsThinkingTokens', 'priorLegsResponseTokens', 'lastUsage', 'maxContinuationAttempts', 'continuationCount', 'maxMidStreamRetries', 'midStreamRetryCount', 'hasUncheckpointedChunks', 'resumingFromMidStreamError']),
    stream: {
      open_symbol: {name: 'codeassistclient.(*CodeAssistClient).openCCPAContinuationStream', file_offset: 38880000},
      new_stream_call: {file_offset: 38880684, target_offset: 30470208},
      request_clone: {
        name: 'ccpa.cloneCCPARequestWithContinuationToken', file_offset: 30463616,
        inner_continuation_field_offset: 272,
        outer_continuation_field: null,
        inner_reflection_exclusions: innerExclusions,
        outer_reflection_exclusions: outerExclusions,
        token_slice_store_offset: 30463902,
        request_id_store_offset: 30464472,
        contents_tools_system_instruction_copy_offsets: [30464204, 30464253, 30464286],
        generation_config_clone_call_offset: 30464309,
        preserves_original_contents_tools_and_system_instruction: true,
      },
      callback_bindings: callbackBindings,
      c3_constructor_config: {
        max_continuation_attempts: {value: 32, instruction_offset: 38880558},
        max_mid_stream_retries: {value: 3, instruction_offset: 38880566},
        hold_last_chunk_for_eof: {
          value: false, level: 'E2/E4',
          reason: 'StreamConfig.HoldLastChunkForEOF and both EOF hooks are zero-initialized and unassigned here; NewStream computes hold from their OR at FILE 30470513..30470554',
          generic_hold_condition: 'HoldLastChunkForEOF || OnLegEndChunk != nil || OnTrailingEOF != nil',
        },
      },
      next_request_id_callback: {indirect_call_offset: 30472845, meaning: 'new continuation leg requests a new ID from the configured callback; callback implementation unresolved'},
      receive_dispatch: [
        {file_offset: 30479462, target: 'recvHoldLastChunk', meaning: 'hold final chunk while a continuation leg is evaluated'},
        {file_offset: 30479473, target: 'recvDirect', meaning: 'direct receive when hold mode is disabled'},
      ],
      retry_policy_symbols: [
        {name: 'continuation.(*Stream).tryContinueStream', file_offset: 30474592},
        {name: 'continuation.(*Stream).openNextContinuationLeg', file_offset: 30472736},
        {name: 'continuation.(*Orchestrator).canResumeOnError', file_offset: 30378464},
      ],
    },
  },
  usage_contract: {
    response_stream: fields('*ccpa.ResponseStream', ['sentInitialUsage', 'lastResponseID', 'msg', 'err', 'done']),
    adapter: fields('*ccpa.ccpaWireAdapter', ['lastPromptTokensDetails', 'lastCacheTokensDetails', 'lastToolUsePromptTokensDetails', 'lastCandidatesTokensDetails']),
    usage_metadata: fields(usageTarget.struct_name, ['PromptTokenCount', 'CandidatesTokenCount', 'TotalTokenCount', 'ToolUsePromptTokenCount', 'ThoughtsTokenCount', 'CachedContentTokenCount'], usageTarget.struct_offset),
    usage_snapshot: fields('*continuation.UsageSnapshot', ['InputTokens', 'CacheReadTokens', 'PinnedPromptTokenCount', 'PinnedCachedContentTokenCount', 'ThinkingOutputTokens', 'ResponseOutputTokens', 'OutputTokens', 'TotalTokenCount', 'CapturedInitialDetails', 'ReuseInitialDetails']),
    accounting_rules: {
      level: 'E2/E3',
      function: {name: 'continuation.(*Orchestrator).RecordCandidate', file_offset: 30377280},
      first_leg_prompt: 'InputTokens=max(PromptTokenCount-CachedContentTokenCount,0); CacheReadTokens=max(CachedContentTokenCount,0)',
      later_legs: 'Pin initial input/cache counts when available; add current leg thinking/response counts to completed-leg counts',
      snapshot_updates: [30378053, 30378060, 30378111, 30378124, 30378145, 30378193],
      limitation: 'These are normalized stream snapshots, not additive per-event billing deltas; int32 overflow behavior and all abnormal branches are not modeled',
    },
    response_symbols: [
      {name: 'ccpa.(*ccpaWireAdapter).processResponse', file_offset: 30464736, behavior: 'records candidate, applies usage outcome and can replay a usage snapshot'},
      {name: 'ccpa.(*ccpaWireAdapter).applyUsageOutcome', file_offset: 30466208},
      {name: 'ccpa.(*ccpaWireAdapter).replayUsageSnapshot', file_offset: 30467968},
      {name: 'ccpa.(*ResponseStream).receiveLocked', file_offset: 30418464, behavior: 'converts the protocol response before exposing a response chunk'},
    ],
  },
  anchors, instructions,
  implementation_status: {new_official_codec_implemented: false, local_fixture_added_for_new_official_transform: false},
  limitations: [
    'Static type and direct-call evidence is not a runtime capture.',
    'The wrapper and inner message type offsets come from the bound C3 binary; no official request body was sent.',
    'Continuation retry predicates and callback targets include unresolved indirect calls; only direct edges are claimed.',
    'No new official codec or continuation transform was implemented in this round, so no fixture is presented as official compatibility evidence.',
  ],
};
fs.writeFileSync(contractPath, JSON.stringify(contract, null, 2) + '\n', 'utf8');
pass('machine_readable_codec_continuation_contract_written', {anchors: anchors.length});

const report = new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(reportPath));
assert(report.endsWith('\n'));
assert(!/[ \t]+$/m.test(report));
assert.equal((report.match(/^```/gm) ?? []).length % 2, 0);
const links = [...report.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(match => match[1]).filter(link => !/^[a-z]+:\/\//i.test(link));
for (const link of links) {
  if (link === 'cli-codec-continuation-results.json') continue;
  assert(fs.existsSync(path.resolve(root, link)), link);
}
pass('report_utf8_fences_and_local_links', {local_links: links.length});

const baselinePath = path.resolve(root, '../macos/transaction/BASELINE_FILE.md');
const rollbackDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-codec-rollback-'));
const rollbackCopy = path.join(rollbackDirectory, 'rollback-copy.md');
fs.copyFileSync(roles.MODIFIED_FILE.path, rollbackCopy);
const beforeRollback = artifact(rollbackCopy);
run('C:/Program Files/Git/bin/bash.exe', [roles.ROLLBACK.path.replaceAll('\\', '/'), rollbackCopy.replaceAll('\\', '/')]);
assert.equal(artifact(rollbackCopy).sha256, artifact(baselinePath).sha256);
assert.equal(beforeRollback.sha256, roles.MODIFIED_FILE.sha256);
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
  artifact(path.join(root, 'trace-cli-codec-continuation.mjs')),
  artifact(path.join(root, 'verify-cli-codec-continuation-delivery.mjs')),
];
run('git', ['diff', '--check']);
pass('git_diff_check');
for (const role of Object.values(roles)) assert.equal(artifact(role.path).sha256, role.sha256);
assert.equal(artifact(samplePath).sha256, expectedSampleHash);
const result = {
  date: '2026-11-27',
  task: 'Continue C3 static analysis through codec, continuation, thought-signature and usage boundaries',
  active_object: samplePath,
  sample_sha256: expectedSampleHash,
  previous_verification_sha256: hash(ledgerBefore),
  commands, checks, artifacts, probes, roles_reopened: roles,
  contract: artifact(contractPath),
  official_client_executed: false,
  authenticated_end_to_end_tested: false,
  runtime_hook_or_bridge_invoked: false,
  subway_source_refactored: false,
  runtime_resource_benchmark_performed: false,
  git_commit_or_push_performed: false,
  result: 'C3 codec and continuation contract reconstructed from 79 functions, 935 direct CALL instructions and runtime type fields; no official runtime compatibility claim',
  next_executable_action: 'On the same C3 sample, resolve continuation error-classifier callbacks and test captured token and usage boundary rules in an isolated fixture; bind actual Subway source before any production adapter change',
  corrected_errors: [
    {exit_status: 1, source: 'First delivery verifier compared a Go generic NewStream name with a non-generic suffix', correction: 'Matched the exact generic symbol including type arguments and rechecked the direct CALL target'},
    {exit_status: null, source: 'Initial draft used a single name for duplicated protobuf types and a linear Mermaid graph for callback edges', correction: 'Resolved request/response/usage struct pointers by raw type descriptors; corrected graph ordering and dotted callback edges before delivery'},
    {exit_status: 0, source: 'Disassembler pretty-printed negative RIP displacements as unsigned, producing an unmapped memory-preview address', correction: 'Decoded signed int32 displacements directly; validated callbacks at 30482080/30482176 and clone function value at 205911392'},
  ],
};
const resultPath = path.join(root, 'cli-codec-continuation-results.json');
fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
const resultArtifact = artifact(resultPath);
ledger.supplements ??= [];
ledger.supplements.push({
  date: result.date, task: result.task, active_object: samplePath, sample_sha256: expectedSampleHash,
  result: result.result, previous_verification_sha256: result.previous_verification_sha256,
  artifacts: [...artifacts, resultArtifact], roles_reopened: roles, report_probes: probes,
  contract: result.contract, official_client_executed: false, authenticated_end_to_end_tested: false,
  local_fixture_end_to_end_tested: false, subway_source_refactored: false,
  runtime_resource_benchmark_performed: false, git_commit_or_push_performed: false,
  continuation_checkpoint: {
    active_object: samplePath,
    last_confirmed_result: result.result,
    next_executable_action: result.next_executable_action,
    input_paths: [evidencePath, contractPath, resultPath],
    acceptance_event: 'Source-offset-backed continuation classifier bindings and local fixtures for the recovered token/usage boundaries; no claim of official runtime compatibility',
  },
});
fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
assert.equal(JSON.parse(fs.readFileSync(ledgerPath, 'utf8')).supplements.at(-1).contract.sha256, result.contract.sha256);
console.log(JSON.stringify({
  result: result.result, artifacts: [...artifacts, resultArtifact], checks: checks.length,
  anchors: anchors.length, functions: evidence.functions.length, direct_calls: evidence.verified_direct_call_instructions,
  probes, roles_reopened: roles, ledger: artifact(ledgerPath),
}, null, 2));
